import json
import logging
import mimetypes
import random
import re
from datetime import date, datetime, time
from json import JSONDecodeError
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request as UrlRequest, urlopen

from django.contrib.auth import login, logout
from django.contrib.auth.decorators import login_required
from django.contrib.auth.forms import AuthenticationForm
from django.contrib.auth.views import LoginView
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.files.storage import default_storage
from django.db import transaction
from django.http import FileResponse, HttpResponse, JsonResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.views.decorators.http import require_GET, require_http_methods, require_POST
from django.db.models import Count, Q
from django.utils import timezone

from .forms import AccountProfileForm, RegistrationForm
from .languages import (
    DEFAULT_LANGUAGE,
    LANGUAGES,
    detect_language_from_header,
    is_rtl,
    normalize_language,
)
from .models import (
    AlbumTrack,
    MysteryPack,
    OpenedPhoto,
    Pack,
    PackPhoto,
    Reward,
    TaskCompletion,
    UserPhoto,
    UserProgress,
    UserReward,
    UserSettings,
    UserTask,
)
from .themes import ACCENT_PATTERN, DEFAULT_THEME, THEMES, THEME_CODES
from .validators import validate_profile_image


logger = logging.getLogger(__name__)


def register_view(request):
    if request.user.is_authenticated:
        return redirect("home")
    form = RegistrationForm(request.POST or None)
    if request.method == "POST" and form.is_valid():
        user = form.save()
        login(request, user)
        return redirect("home")
    return render(request, "registration/register.html", {
        "form": form,
        "ui_available_languages": _available_locales(),
    })


class SkillUpLoginView(LoginView):
    template_name = "registration/login.html"
    authentication_form = AuthenticationForm
    redirect_authenticated_user = True

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        context["ui_available_languages"] = _available_locales()
        return context


@require_POST
def logout_view(request):
    logout(request)
    return redirect("login")


def _available_locales():
    locale_dir = Path(settings.BASE_DIR) / "static" / "core" / "i18n"
    try:
        found = {path.stem for path in locale_dir.glob("*.json")}
    except OSError:
        found = set()
    return sorted(found | {"en", "uk"})


def _safe_accent(value):
    if isinstance(value, str) and re.fullmatch(ACCENT_PATTERN, value.strip()):
        return value.strip().lower()
    return ""


@login_required
def home(request):
    preferences, _ = UserSettings.objects.get_or_create(user=request.user)
    theme = preferences.theme if preferences.theme in THEME_CODES else DEFAULT_THEME
    accent = _safe_accent(preferences.accent_color)
    saved_language = normalize_language(preferences.language)
    if saved_language:
        language = saved_language
    else:
        language = detect_language_from_header(
            request.META.get("HTTP_ACCEPT_LANGUAGE", ""),
            fallback="uk",
        )
    context = {
        "ui_theme": theme,
        "ui_accent": accent,
        "ui_language": language,
        "ui_dir": "rtl" if is_rtl(language) else "ltr",
        "ui_themes": THEMES,
        "ui_languages": [lang for lang in LANGUAGES if lang["code"] in _available_locales()],
        "ui_available_languages": _available_locales(),
        "ui_preferences": {
            "theme": theme,
            "accent_color": accent,
            "language": saved_language or "",
            "appearance": preferences.appearance,
        },
    }
    return render(request, "core/home.html", context)


def _user_settings_payload(user, preferences):
    return {
        "profile": {
            "first_name": user.first_name,
            "last_name": user.last_name,
            "email": user.email,
        },
        "preferences": {
            "interests": preferences.interests,
            "weekly_summary": preferences.weekly_summary,
            "study_reminders": preferences.study_reminders,
            "appearance": preferences.appearance,
            "theme": preferences.theme if preferences.theme in THEME_CODES else DEFAULT_THEME,
            "accent_color": _safe_accent(preferences.accent_color),
            "language": normalize_language(preferences.language) or "",
        },
    }


def _apply_optional_ui_preferences(payload, preferences):
    """Validate and apply theme/accent/language fields when provided.

    Returns an error JSON response on invalid input, otherwise ``None``.
    """
    if "theme" in payload:
        theme = payload.get("theme")
        if not isinstance(theme, str) or theme not in THEME_CODES:
            return JsonResponse({"error": "Обери доступну тему оформлення."}, status=400)
        preferences.theme = theme

    if "accent_color" in payload:
        accent = payload.get("accent_color")
        if accent is None:
            accent = ""
        if not isinstance(accent, str):
            return JsonResponse({"error": "Обери коректний акцентний колір."}, status=400)
        accent = accent.strip()
        if accent and not re.fullmatch(ACCENT_PATTERN, accent):
            return JsonResponse({"error": "Акцентний колір має бути у форматі #RRGGBB."}, status=400)
        preferences.accent_color = accent.lower()

    if "language" in payload:
        language = payload.get("language")
        if language is None:
            language = ""
        if not isinstance(language, str):
            return JsonResponse({"error": "Обери доступну мову."}, status=400)
        language = language.strip()
        if language:
            normalized = normalize_language(language)
            if not normalized:
                return JsonResponse({"error": "Обери доступну мову."}, status=400)
            preferences.language = normalized
        else:
            preferences.language = ""

    return None


@login_required
@require_http_methods(["GET", "POST"])
def user_settings(request):
    if request.method == "GET":
        preferences, _ = UserSettings.objects.get_or_create(user=request.user)
        return JsonResponse(_user_settings_payload(request.user, preferences))

    payload, error = _json_body(request)
    if error:
        return error
    if not isinstance(payload, dict):
        return JsonResponse({"error": "Некоректні дані налаштувань."}, status=400)

    profile_form = AccountProfileForm(payload, instance=request.user)
    if not profile_form.is_valid():
        return JsonResponse({
            "error": "Перевір ім’я, прізвище та електронну пошту.",
            "fields": profile_form.errors.get_json_data(),
        }, status=400)

    interests = payload.get("interests")
    if not isinstance(interests, list) or len(interests) > 30:
        return JsonResponse({"error": "Вкажи не більше 30 інтересів."}, status=400)
    normalized_interests = []
    seen_interests = set()
    for interest in interests:
        if not isinstance(interest, str) or not interest.strip() or len(interest.strip()) > 60:
            return JsonResponse({"error": "Кожен інтерес має містити від 1 до 60 символів."}, status=400)
        interest = interest.strip()
        if interest.casefold() not in seen_interests:
            normalized_interests.append(interest)
            seen_interests.add(interest.casefold())

    weekly_summary = payload.get("weekly_summary")
    study_reminders = payload.get("study_reminders")
    if type(weekly_summary) is not bool or type(study_reminders) is not bool:
        return JsonResponse({"error": "Перевір налаштування сповіщень."}, status=400)

    appearance = payload.get("appearance")
    if not isinstance(appearance, str) or appearance not in dict(UserSettings.APPEARANCE_CHOICES):
        return JsonResponse({"error": "Обери доступний стиль оформлення."}, status=400)

    stored_preferences, _ = UserSettings.objects.get_or_create(user=request.user)
    pending_preferences = UserSettings(
        user=request.user,
        theme=stored_preferences.theme,
        accent_color=stored_preferences.accent_color,
        language=stored_preferences.language,
    )
    preferences_error = _apply_optional_ui_preferences(payload, pending_preferences)
    if preferences_error:
        return preferences_error

    with transaction.atomic():
        user = profile_form.save()
        preferences, _ = UserSettings.objects.select_for_update().get_or_create(user=user)
        preferences.interests = normalized_interests
        preferences.weekly_summary = weekly_summary
        preferences.study_reminders = study_reminders
        preferences.appearance = appearance
        preferences.theme = pending_preferences.theme if pending_preferences.theme in THEME_CODES else DEFAULT_THEME
        preferences.accent_color = pending_preferences.accent_color
        preferences.language = pending_preferences.language
        preferences.save()
    return JsonResponse(_user_settings_payload(user, preferences))


@login_required
@require_POST
def user_preferences(request):
    """Lightweight endpoint for instant theme / accent / language persistence."""
    payload, error = _json_body(request)
    if error:
        return error
    if not isinstance(payload, dict):
        return JsonResponse({"error": "Некоректні дані налаштувань."}, status=400)
    if not any(key in payload for key in ("theme", "accent_color", "language", "appearance")):
        return JsonResponse({"error": "Немає налаштувань для збереження."}, status=400)

    stored = UserSettings.objects.filter(user=request.user).first()
    pending = UserSettings(
        user=request.user,
        appearance=stored.appearance if stored else "violet",
        theme=stored.theme if stored else DEFAULT_THEME,
        accent_color=stored.accent_color if stored else "",
        language=stored.language if stored else "",
    )
    if "appearance" in payload:
        appearance = payload.get("appearance")
        if not isinstance(appearance, str) or appearance not in dict(UserSettings.APPEARANCE_CHOICES):
            return JsonResponse({"error": "Обери доступний стиль оформлення."}, status=400)
        pending.appearance = appearance
    preferences_error = _apply_optional_ui_preferences(payload, pending)
    if preferences_error:
        return preferences_error

    with transaction.atomic():
        preferences, _ = UserSettings.objects.select_for_update().get_or_create(user=request.user)
        preferences.appearance = pending.appearance
        preferences.theme = pending.theme if pending.theme in THEME_CODES else DEFAULT_THEME
        preferences.accent_color = pending.accent_color
        preferences.language = pending.language
        preferences.save()

    return JsonResponse({
        "preferences": {
            "appearance": preferences.appearance,
            "theme": preferences.theme if preferences.theme in THEME_CODES else DEFAULT_THEME,
            "accent_color": _safe_accent(preferences.accent_color),
            "language": normalize_language(preferences.language) or "",
        }
    })


@login_required
@require_POST
def music_chat(request):
    content_length = request.META.get("CONTENT_LENGTH")
    if content_length and content_length.isdigit() and int(content_length) > 20000:
        return JsonResponse({"error": "Повідомлення завелике. Скороти його та спробуй ще раз."}, status=413)
    if len(request.body) > 20000:
        return JsonResponse({"error": "Повідомлення завелике. Скороти його та спробуй ще раз."}, status=413)

    payload, error = _json_body(request)
    if error:
        return error
    messages = payload.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= 12:
        return JsonResponse({"error": "Надішли від 1 до 12 повідомлень чату."}, status=400)

    validated_messages = []
    total_characters = 0
    for message in messages:
        if not isinstance(message, dict):
            return JsonResponse({"error": "Повідомлення мають некоректний формат."}, status=400)
        role = message.get("role")
        content = message.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str) or not content.strip() or len(content) > 1500:
            return JsonResponse({"error": "Перевір текст повідомлень і спробуй ще раз."}, status=400)
        total_characters += len(content)
        validated_messages.append({"role": role, "content": content.strip()})

    if total_characters > 8000 or validated_messages[-1]["role"] != "user":
        return JsonResponse({"error": "Історія чату завелика або останнє повідомлення порожнє."}, status=400)

    try:
        key_file = settings.BASE_DIR / "openrouter_key.txt"
        api_key = next(
            (
                line.strip()
                for line in key_file.read_text(encoding="utf-8").splitlines()
                if line.strip() and not line.lstrip().startswith("#")
            ),
            "",
        )
    except FileNotFoundError:
        api_key = ""
    except OSError:
        logger.exception("Could not read the local OpenRouter key file.")
        return JsonResponse({"error": "Не вдалося прочитати openrouter_key.txt на сервері."}, status=500)

    if not api_key:
        return JsonResponse({
            "error": "Додай новий OpenRouter API-ключ у openrouter_key.txt і перезапусти сервер.",
        }, status=503)

    provider_payload = {
        "model": "openai/gpt-4o-mini",
        "messages": [
            {
                "role": "system",
                "content": (
                    "Ти — музичний помічник MusicStudy, який допомагає знаходити музику під конкретний запит. "
                    "Відповідай українською, доброзичливо й конкретно. Підбирай треки, виконавців, альбоми "
                    "та ідеї плейлистів за настроєм, жанром, темпом/енергією, вокалом чи інструменталом, "
                    "ситуацією та вайбом: фокус, навчання, робота, драйв, релакс, вечірка, прогулянка або "
                    "меланхолія. Для зрозумілого запиту запропонуй 3–5 позицій у форматі «трек — виконавець» "
                    "і коротко поясни, чому кожна пасує. Якщо бракує важливої деталі, постав одне коротке "
                    "уточнення; за потреби запропонуй невеликий вибір настроїв. Не вигадуй назви треків, "
                    "виконавців чи альбомів і не стверджуй, що музика доступна на конкретній платформі, "
                    "якщо цього не можеш перевірити. Не відтворюй тексти пісень."
                ),
            },
            *validated_messages,
        ],
        "temperature": 0.5,
        "max_tokens": 700,
    }
    outbound_request = UrlRequest(
        "https://openrouter.ai/api/v1/chat/completions",
        data=json.dumps(provider_payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "HTTP-Referer": "http://127.0.0.1:8000",
            "X-Title": "MusicStudy",
        },
        method="POST",
    )

    try:
        with urlopen(outbound_request, timeout=30) as response:
            raw_response = response.read(65537)
        if len(raw_response) > 65536:
            return JsonResponse({"error": "Відповідь помічника завелика. Спробуй коротше запитання."}, status=502)
        provider_response = json.loads(raw_response)
    except HTTPError as error:
        logger.warning("OpenRouter returned HTTP %s.", error.code)
        return JsonResponse({"error": f"OpenRouter повернув помилку (HTTP {error.code})."}, status=502)
    except (URLError, TimeoutError, OSError):
        logger.exception("Could not reach OpenRouter.")
        return JsonResponse({"error": "Не вдалося з’єднатися з OpenRouter. Перевір інтернет і спробуй ще раз."}, status=502)
    except (JSONDecodeError, UnicodeDecodeError):
        logger.exception("OpenRouter returned an invalid response.")
        return JsonResponse({"error": "OpenRouter повернув некоректну відповідь. Спробуй ще раз."}, status=502)

    choices = provider_response.get("choices") if isinstance(provider_response, dict) else None
    first_choice = choices[0] if isinstance(choices, list) and choices else None
    assistant_message = first_choice.get("message") if isinstance(first_choice, dict) else None
    answer = assistant_message.get("content") if isinstance(assistant_message, dict) else None
    if not isinstance(answer, str) or not answer.strip():
        logger.warning("OpenRouter response did not contain assistant text.")
        return JsonResponse({"error": "Помічник не повернув текстову відповідь. Спробуй ще раз."}, status=502)

    return JsonResponse({"reply": answer.strip()})


def _photo_response(photo):
    if not photo or not photo.image:
        return JsonResponse({"image": None, "x": 50, "y": 50})
    return JsonResponse({
        "image": reverse("profile-photo-image"),
        "x": photo.position_x,
        "y": photo.position_y,
    })


def _parse_position(value):
    try:
        position = int(value)
    except (TypeError, ValueError) as error:
        raise ValueError("Позиція має бути числом від 0 до 100.") from error
    if not 0 <= position <= 100:
        raise ValueError("Позиція має бути числом від 0 до 100.")
    return position


@login_required
@require_http_methods(["GET", "POST", "DELETE"])
def profile_photo(request):
    photo = UserPhoto.objects.filter(user=request.user).first()
    if request.method == "GET":
        return _photo_response(photo)

    if request.method == "DELETE":
        if photo:
            old_name = photo.image.name if photo.image else None
            photo.delete()
            if old_name:
                default_storage.delete(old_name)
        return JsonResponse({"deleted": True})

    if request.content_type == "application/json":
        try:
            payload = json.loads(request.body)
        except JSONDecodeError:
            return JsonResponse({"error": "Некоректний JSON."}, status=400)
        if not isinstance(payload, dict):
            return JsonResponse({"error": "Очікуються параметри зображення."}, status=400)
        try:
            x = _parse_position(payload.get("x"))
            y = _parse_position(payload.get("y"))
        except ValueError as error:
            return JsonResponse({"error": str(error)}, status=400)
        if not photo or not photo.image:
            return JsonResponse({"error": "Спочатку завантаж зображення."}, status=404)
        photo.position_x = x
        photo.position_y = y
        photo.save(update_fields=["position_x", "position_y", "updated_at"])
        return _photo_response(photo)

    upload = request.FILES.get("image")
    if not upload:
        return JsonResponse({"error": "Вибери зображення для завантаження."}, status=400)
    try:
        validate_profile_image(upload)
        x = _parse_position(request.POST.get("x", 50))
        y = _parse_position(request.POST.get("y", 50))
    except ValidationError as error:
        return JsonResponse({"error": error.messages[0]}, status=400)
    except ValueError as error:
        return JsonResponse({"error": str(error)}, status=400)

    if not photo:
        photo = UserPhoto(user=request.user)
    old_name = photo.image.name if photo.image else None
    photo.image = upload
    photo.position_x = x
    photo.position_y = y
    photo.save()
    if old_name and old_name != photo.image.name:
        default_storage.delete(old_name)
    return _photo_response(photo)


@login_required
def profile_photo_image(request):
    photo = UserPhoto.objects.filter(user=request.user).first()
    if not photo or not photo.image:
        return JsonResponse({"error": "Зображення не знайдено."}, status=404)
    content_type = mimetypes.guess_type(photo.image.name)[0] or "application/octet-stream"
    response = FileResponse(photo.image.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


LEVEL_XP_STEP = 500
VALID_TASK_PRIORITIES = {choice for choice, _ in UserTask.PRIORITY_CHOICES}


def _level_for_xp(xp):
    return xp // LEVEL_XP_STEP + 1


def _task_payload(task):
    return {
        "id": task.pk,
        "name": task.name,
        "xp": task.xp,
        "done": task.is_done,
        "priority": task.priority,
        "completed_at": task.completed_at.isoformat() if task.completed_at else None,
    }


def _progress_payload(progress):
    tasks = UserTask.objects.filter(user=progress.user)
    return {
        "xp": progress.xp,
        "level": _level_for_xp(progress.xp),
        "initialized": progress.initialized,
        "tasks": [_task_payload(task) for task in tasks],
    }


def _json_body(request):
    try:
        payload = json.loads(request.body)
    except JSONDecodeError:
        return None, JsonResponse({"error": "Некоректний JSON."}, status=400)
    if not isinstance(payload, dict):
        return None, JsonResponse({"error": "Очікуються параметри у форматі JSON."}, status=400)
    return payload, None


def _album_track_payloads(tracks, default_artist=""):
    return [
        {
            "id": track.pk,
            "title": track.title,
            "artist": track.artist or default_artist,
            "audio_url": reverse("album-track-audio", args=[track.pk]) if track.audio_file else None,
        }
        for track in tracks
    ]


@login_required
@require_GET
def user_progress(request):
    progress, _ = UserProgress.objects.get_or_create(user=request.user)
    return JsonResponse(_progress_payload(progress))


@login_required
@require_POST
def initialize_user_progress(request):
    payload, error = _json_body(request)
    if error:
        return error
    xp = payload.get("xp")
    tasks = payload.get("tasks")
    if type(xp) is not int or not 0 <= xp <= 2147483647:
        return JsonResponse({"error": "Некоректне значення початкового XP."}, status=400)
    if not isinstance(tasks, list) or len(tasks) > 100:
        return JsonResponse({"error": "Список завдань має містити не більше 100 записів."}, status=400)
    for task in tasks:
        if (
            not isinstance(task, dict)
            or not isinstance(task.get("name"), str)
            or not task["name"].strip()
            or len(task["name"].strip()) > 60
            or type(task.get("xp")) is not int
            or task["xp"] not in (50, 100, 150)
            or not isinstance(task.get("done"), bool)
        ):
            return JsonResponse({"error": "Одне або кілька завдань мають некоректні дані."}, status=400)
        if task.get("priority", UserTask.PRIORITY_MEDIUM) not in VALID_TASK_PRIORITIES:
            return JsonResponse({"error": "Некоректний пріоритет завдання."}, status=400)

    with transaction.atomic():
        progress, _ = UserProgress.objects.get_or_create(user=request.user)
        progress = UserProgress.objects.select_for_update().get(pk=progress.pk)
        if not progress.initialized:
            initialized_at = timezone.now()
            for task in tasks:
                priority = task.get("priority", UserTask.PRIORITY_MEDIUM)
                created_task = UserTask.objects.create(
                    user=request.user,
                    name=task["name"].strip(),
                    xp=task["xp"],
                    priority=priority,
                    is_done=task["done"],
                    completed_at=initialized_at if task["done"] else None,
                )
                if task["done"]:
                    TaskCompletion.objects.create(
                        user=request.user,
                        task=created_task,
                        task_name=created_task.name,
                        xp=created_task.xp,
                        priority=priority,
                        completed_at=initialized_at,
                    )
            progress.xp = xp
            progress.initialized = True
            progress.save(update_fields=["xp", "initialized", "updated_at"])
    return JsonResponse(_progress_payload(progress))


@login_required
@require_POST
def create_user_task(request):
    payload, error = _json_body(request)
    if error:
        return error
    name = payload.get("name")
    xp = payload.get("xp")
    priority = payload.get("priority", UserTask.PRIORITY_MEDIUM)
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
        return JsonResponse({"error": "Назва завдання має містити від 1 до 60 символів."}, status=400)
    if type(xp) is not int or xp not in (50, 100, 150):
        return JsonResponse({"error": "Нагорода за завдання має бути 50, 100 або 150 XP."}, status=400)
    if priority not in VALID_TASK_PRIORITIES:
        return JsonResponse({"error": "Некоректний пріоритет завдання."}, status=400)
    progress, _ = UserProgress.objects.get_or_create(user=request.user)
    if not progress.initialized:
        return JsonResponse({"error": "Спочатку завантаж свій прогрес."}, status=409)
    task = UserTask.objects.create(
        user=request.user,
        name=name.strip(),
        xp=xp,
        priority=priority,
    )
    return JsonResponse({
        "task": _task_payload(task),
        "xp": progress.xp,
    }, status=201)


@login_required
@require_POST
def update_user_task_priority(request, task_id):
    payload, error = _json_body(request)
    if error:
        return error
    priority = payload.get("priority")
    if priority not in VALID_TASK_PRIORITIES:
        return JsonResponse({"error": "Некоректний пріоритет завдання."}, status=400)
    task = get_object_or_404(UserTask, pk=task_id, user=request.user)
    if task.priority != priority:
        task.priority = priority
        task.save(update_fields=["priority"])
    progress, _ = UserProgress.objects.get_or_create(user=request.user)
    return JsonResponse(_progress_payload(progress))


@login_required
@require_POST
def toggle_user_task(request, task_id):
    with transaction.atomic():
        task = get_object_or_404(
            UserTask.objects.select_for_update(),
            pk=task_id,
            user=request.user,
        )
        progress, _ = UserProgress.objects.get_or_create(user=request.user)
        progress = UserProgress.objects.select_for_update().get(pk=progress.pk)
        if not progress.initialized:
            return JsonResponse({"error": "Спочатку завантаж свій прогрес."}, status=409)
        level_before = _level_for_xp(progress.xp)
        if task.is_done:
            task.is_done = False
            task.completed_at = None
            progress.xp = max(0, progress.xp - task.xp)
            completion = task.completions.order_by("-completed_at", "-pk").first()
            if completion:
                completion.delete()
        else:
            completed_at = timezone.now()
            task.is_done = True
            task.completed_at = completed_at
            progress.xp += task.xp
            TaskCompletion.objects.create(
                user=request.user,
                task=task,
                task_name=task.name,
                xp=task.xp,
                priority=task.priority,
                completed_at=completed_at,
            )
        task.save(update_fields=["is_done", "completed_at"])
        progress.save(update_fields=["xp", "updated_at"])
        level_after = _level_for_xp(progress.xp)
    payload = _progress_payload(progress)
    payload["level_up"] = (
        {
            "from": level_before,
            "to": level_after,
            "gained": level_after - level_before,
        }
        if level_after > level_before
        else None
    )
    return JsonResponse(payload)


@login_required
@require_GET
def task_calendar(request):
    today = timezone.localdate()
    year_param = request.GET.get("year")
    month_param = request.GET.get("month")
    if year_param is None and month_param is None:
        year, month = today.year, today.month
    else:
        try:
            year = int(year_param)
            month = int(month_param)
        except (TypeError, ValueError):
            return JsonResponse({"error": "Некоректний місяць або рік."}, status=400)
        if not (2000 <= year <= 2100 and 1 <= month <= 12):
            return JsonResponse({"error": "Некоректний місяць або рік."}, status=400)

    month_start_date = date(year, month, 1)
    next_month_date = (
        date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    )
    current_tz = timezone.get_current_timezone()
    month_start = timezone.make_aware(datetime.combine(month_start_date, time.min), current_tz)
    month_end = timezone.make_aware(datetime.combine(next_month_date, time.min), current_tz)
    completions = TaskCompletion.objects.filter(
        user=request.user,
        completed_at__gte=month_start,
        completed_at__lt=month_end,
    ).order_by("completed_at", "pk")

    days_by_date = {}
    total_count = 0
    total_xp = 0
    for completion in completions:
        local_completed_at = timezone.localtime(completion.completed_at)
        date_key = local_completed_at.date().isoformat()
        bucket = days_by_date.setdefault(
            date_key,
            {"date": date_key, "count": 0, "xp": 0, "tasks": []},
        )
        bucket["count"] += 1
        bucket["xp"] += completion.xp
        bucket["tasks"].append({
            "id": completion.pk,
            "name": completion.task_name,
            "xp": completion.xp,
            "priority": completion.priority,
            "completed_at": local_completed_at.isoformat(),
        })
        total_count += 1
        total_xp += completion.xp

    days = [days_by_date[key] for key in sorted(days_by_date)]
    return JsonResponse({
        "year": year,
        "month": month,
        "today": today.isoformat(),
        "days": days,
        "stats": {
            "completed_count": total_count,
            "active_days": len(days),
            "xp_earned": total_xp,
            "best_day_count": max((day["count"] for day in days), default=0),
        },
    })


@login_required
@require_http_methods(["DELETE"])
def delete_user_task(request, task_id):
    task = get_object_or_404(UserTask, pk=task_id, user=request.user)
    task.delete()
    return JsonResponse({"deleted": True})


@login_required
@require_GET
def packs(request):
    packs = Pack.objects.filter(is_active=True).prefetch_related("photos")
    result = []
    for pack in packs:
        total_count = pack.photos.count()
        collected_count = OpenedPhoto.objects.filter(
            user=request.user,
            pack=pack,
        ).count()
        collected_count = min(collected_count, total_count)
        percentage = round(collected_count * 100 / total_count) if total_count else 0
        result.append({
            "id": pack.pk,
            "name": pack.name,
            "description": pack.description,
            "cost_xp": pack.cost_xp,
            "total_count": total_count,
            "collected_count": collected_count,
            "remaining_count": max(total_count - collected_count, 0),
            "percentage": percentage,
            "complete": total_count > 0 and collected_count >= total_count,
            "progress_label": f"{collected_count}/{total_count} collected",
            "cover": reverse("pack-image", args=[pack.pk]) if pack.cover else None,
            "open_url": reverse("pack-open", args=[pack.pk]),
        })
    return JsonResponse({"packs": result})


@login_required
@require_POST
def open_pack(request, pack_id):
    with transaction.atomic():
        pack = get_object_or_404(Pack.objects.select_for_update(), pk=pack_id, is_active=True)
        progress, _ = UserProgress.objects.get_or_create(user=request.user)
        progress = UserProgress.objects.select_for_update().get(pk=progress.pk)
        if not progress.initialized:
            return JsonResponse({"error": "Спочатку завантаж свій прогрес."}, status=409)

        total_count = pack.photos.count()
        if total_count == 0:
            return JsonResponse({"error": "До цього паку ще не додано фото."}, status=400)

        opened_photo_ids = OpenedPhoto.objects.filter(
            user=request.user,
            pack=pack,
        ).values("photo_id")
        available = list(pack.photos.exclude(pk__in=opened_photo_ids).select_for_update())
        if not available:
            return JsonResponse({
                "error": "You've collected them all! ♡",
                "complete": True,
                "collected_count": total_count,
                "total_count": total_count,
                "remaining_count": 0,
                "percentage": 100,
                "progress_label": f"{total_count}/{total_count} collected",
                "xp": progress.xp,
            }, status=409)

        if progress.xp < pack.cost_xp:
            return JsonResponse({"error": "Недостатньо XP для відкриття паку."}, status=400)

        selected = random.choice(available)
        OpenedPhoto.objects.create(user=request.user, pack=pack, photo=selected)
        progress.xp -= pack.cost_xp
        progress.save(update_fields=["xp", "updated_at"])
        collected_count = total_count - len(available) + 1
        remaining_count = max(total_count - collected_count, 0)

    return JsonResponse({
        "opened_photo_id": selected.pk,
        "xp": progress.xp,
        "collected_count": collected_count,
        "remaining_count": remaining_count,
        "total_count": total_count,
        "percentage": round(collected_count * 100 / total_count),
        "complete": remaining_count == 0,
        "progress_label": f"{collected_count}/{total_count} collected",
        "photo": {
            "id": selected.pk,
            "name": selected.caption,
            "caption": selected.caption,
            "image": reverse("pack-photo-image", args=[selected.pk]),
            "tracks": _album_track_payloads(selected.tracks.all()),
        },
    })


@login_required
@require_GET
def pack_image(request, pack_id):
    pack = get_object_or_404(Pack, pk=pack_id)
    if not pack.cover:
        return JsonResponse({"error": "Обкладинку паку не знайдено."}, status=404)
    content_type = mimetypes.guess_type(pack.cover.name)[0] or "application/octet-stream"
    response = FileResponse(pack.cover.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@login_required
@require_GET
def pack_photo_image(request, photo_id):
    photo = get_object_or_404(PackPhoto, pk=photo_id)
    content_type = mimetypes.guess_type(photo.image.name)[0] or "application/octet-stream"
    response = FileResponse(photo.image.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@login_required
@require_GET
def album_track_audio(request, track_id):
    track = get_object_or_404(
        AlbumTrack.objects.select_related("reward", "pack_photo"),
        pk=track_id,
    )
    if track.reward_id:
        is_collected = UserReward.objects.filter(
            user=request.user,
            reward_id=track.reward_id,
        ).exists()
    else:
        is_collected = OpenedPhoto.objects.filter(
            user=request.user,
            photo_id=track.pack_photo_id,
        ).exists()
    if not is_collected or not track.audio_file:
        return JsonResponse({"error": "Аудіофайл недоступний у твоїй колекції."}, status=404)

    content_type = mimetypes.guess_type(track.audio_file.name)[0] or "application/octet-stream"
    file_size = track.audio_file.size
    requested_range = request.headers.get("Range", "").strip()
    range_match = re.fullmatch(r"bytes=(\d*)-(\d*)", requested_range, re.IGNORECASE)
    byte_range = None
    unsatisfiable_range = False

    if range_match:
        range_start, range_end = range_match.groups()
        if range_start:
            start = int(range_start)
            end = min(int(range_end), file_size - 1) if range_end else file_size - 1
            if start >= file_size or end < start:
                unsatisfiable_range = True
            else:
                byte_range = (start, end)
        elif range_end:
            suffix_length = int(range_end)
            if suffix_length == 0 or file_size == 0:
                unsatisfiable_range = True
            else:
                byte_range = (max(0, file_size - suffix_length), file_size - 1)

    if unsatisfiable_range:
        response = HttpResponse(status=416)
        response["Content-Range"] = f"bytes */{file_size}"
    elif byte_range:
        start, end = byte_range
        length = end - start + 1
        audio_file = track.audio_file.open("rb")
        audio_file.seek(start)

        def stream_range():
            remaining = length
            try:
                while remaining:
                    chunk = audio_file.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk
            finally:
                audio_file.close()

        response = StreamingHttpResponse(
            stream_range(),
            status=206,
            content_type=content_type,
        )
        response["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        response["Content-Length"] = str(length)
    else:
        response = FileResponse(track.audio_file.open("rb"), content_type=content_type)

    response["Accept-Ranges"] = "bytes"
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@login_required
@require_GET
def opened_pack_photos(request):
    opened = (
        OpenedPhoto.objects.filter(user=request.user)
        .select_related("pack", "photo")
        .prefetch_related("photo__tracks")
        .order_by("-opened_at")
    )
    return JsonResponse({
        "photos": [
            {
                "id": item.photo_id,
                "name": item.photo.caption,
                "caption": item.photo.caption,
                "pack_id": item.pack_id,
                "pack_name": item.pack.name,
                "image": reverse("pack-photo-image", args=[item.photo_id]),
                "tracks": _album_track_payloads(item.photo.tracks.all()),
            }
            for item in opened
        ]
    })


@login_required
@require_GET
def mystery_packs(request):
    packs = list(MysteryPack.objects.filter(is_active=True).annotate(
        reward_count=Count("pack_rewards", filter=Q(pack_rewards__reward__is_active=True))
    ))
    return JsonResponse({
        "packs": [
            {
                "id": pack.pk,
                "name": pack.name,
                "description": pack.description,
                "cost_xp": pack.cost_xp,
                **_mystery_pack_progress(pack, request.user, pack.reward_count),
                "cover": reverse("mystery-pack-image", args=[pack.pk]) if pack.cover else None,
                "open_url": reverse("mystery-pack-draw", args=[pack.pk]),
            }
            for pack in packs
            if pack.reward_count
        ]
    })


def _mystery_pack_progress(pack, user, total_count=None):
    active_entries = pack.pack_rewards.filter(reward__is_active=True)
    if total_count is None:
        total_count = active_entries.count()
    collected_count = UserReward.objects.filter(
        user=user,
        pack=pack,
        reward_id__in=active_entries.values("reward_id"),
    ).count()
    percentage = round(collected_count * 100 / total_count) if total_count else 0
    return {
        "total_count": total_count,
        "collected_count": collected_count,
        "remaining_count": max(total_count - collected_count, 0),
        "percentage": percentage,
        "complete": total_count > 0 and collected_count >= total_count,
        "progress_label": f"{collected_count}/{total_count} collected",
    }


@login_required
@require_POST
def draw_mystery_pack(request, pack_id):
    with transaction.atomic():
        pack = get_object_or_404(
            MysteryPack.objects.select_for_update(),
            pk=pack_id,
            is_active=True,
        )
        progress, _ = UserProgress.objects.get_or_create(user=request.user)
        progress = UserProgress.objects.select_for_update().get(pk=progress.pk)
        if not progress.initialized:
            return JsonResponse({"error": "Спочатку завантаж свій прогрес."}, status=409)
        total_count = pack.pack_rewards.filter(reward__is_active=True).count()
        if total_count == 0:
            return JsonResponse({"error": "До цього Mystery Pack ще не додано активних платівок."}, status=400)
        entries = list(pack.available_entries_for(request.user, lock=True))
        collected_count = total_count - len(entries)
        if not entries:
            return JsonResponse({
                "error": "You've collected them all! ♡",
                "complete": True,
                "collected_count": total_count,
                "total_count": total_count,
                "remaining_count": 0,
                "percentage": 100,
                "progress_label": f"{total_count}/{total_count} collected",
                "xp": progress.xp,
            }, status=409)
        if progress.xp < pack.cost_xp:
            return JsonResponse({"error": "Недостатньо XP для відкриття паку."}, status=400)
        try:
            earned = pack.draw_reward(request.user, entries=entries)
        except ValidationError as error:
            return JsonResponse({"error": error.messages[0]}, status=400)
        progress.xp -= pack.cost_xp
        progress.save(update_fields=["xp", "updated_at"])
        updated_collection = {
            "total_count": total_count,
            "collected_count": collected_count + 1,
            "remaining_count": len(entries) - 1,
            "percentage": round((collected_count + 1) * 100 / total_count),
            "complete": collected_count + 1 == total_count,
            "progress_label": f"{collected_count + 1}/{total_count} collected",
        }
    reward = earned.reward
    return JsonResponse({
        "user_reward_id": earned.pk,
        "xp": progress.xp,
        **updated_collection,
        "reward": {
            "id": reward.pk,
            "name": reward.name,
            "artist": reward.artist,
            "description": reward.description,
            "rarity": reward.rarity,
            "image": reverse("reward-image", args=[reward.pk]) if reward.image else None,
            "tracks": _album_track_payloads(reward.tracks.all(), reward.artist),
        },
    })


@login_required
@require_GET
def user_rewards(request):
    rewards = (
        UserReward.objects.filter(user=request.user)
        .select_related("reward")
        .prefetch_related("reward__tracks")
    )
    return JsonResponse({
        "rewards": [
            {
                "user_reward_id": earned.pk,
                "id": earned.reward_id,
                "name": earned.reward.name,
                "artist": earned.reward.artist,
                "description": earned.reward.description,
                "rarity": earned.reward.rarity,
                "pack_id": earned.pack_id,
                "pack_name": earned.pack.name if earned.pack_id else "",
                "image": reverse("reward-image", args=[earned.reward_id]) if earned.reward.image else None,
                "tracks": _album_track_payloads(earned.reward.tracks.all(), earned.reward.artist),
            }
            for earned in rewards
        ]
    })


@login_required
def mystery_pack_image(request, pack_id):
    pack = get_object_or_404(MysteryPack, pk=pack_id)
    if not pack.cover:
        return JsonResponse({"error": "Обкладинку паку не знайдено."}, status=404)
    content_type = mimetypes.guess_type(pack.cover.name)[0] or "application/octet-stream"
    response = FileResponse(pack.cover.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@login_required
def reward_image(request, reward_id):
    reward = get_object_or_404(Reward, pk=reward_id)
    if not reward.image:
        return JsonResponse({"error": "Фото платівки не знайдено."}, status=404)
    content_type = mimetypes.guess_type(reward.image.name)[0] or "application/octet-stream"
    response = FileResponse(reward.image.open("rb"), content_type=content_type)
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response
