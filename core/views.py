import json
import logging
import mimetypes
import random
import re
from json import JSONDecodeError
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

from .forms import RegistrationForm
from .models import (
    AlbumTrack,
    MysteryPack,
    OpenedPhoto,
    Pack,
    PackPhoto,
    Reward,
    UserPhoto,
    UserProgress,
    UserReward,
    UserTask,
)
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
    return render(request, "registration/register.html", {"form": form})


class SkillUpLoginView(LoginView):
    template_name = "registration/login.html"
    authentication_form = AuthenticationForm
    redirect_authenticated_user = True


@require_POST
def logout_view(request):
    logout(request)
    return redirect("login")


@login_required
def home(request):
    return render(request, "core/home.html")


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


def _progress_payload(progress):
    tasks = UserTask.objects.filter(user=progress.user)
    return {
        "xp": progress.xp,
        "initialized": progress.initialized,
        "tasks": [
            {"id": task.pk, "name": task.name, "xp": task.xp, "done": task.is_done}
            for task in tasks
        ],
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

    with transaction.atomic():
        progress, _ = UserProgress.objects.get_or_create(user=request.user)
        progress = UserProgress.objects.select_for_update().get(pk=progress.pk)
        if not progress.initialized:
            UserTask.objects.bulk_create([
                UserTask(
                    user=request.user,
                    name=task["name"].strip(),
                    xp=task["xp"],
                    is_done=task["done"],
                )
                for task in tasks
            ])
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
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
        return JsonResponse({"error": "Назва завдання має містити від 1 до 60 символів."}, status=400)
    if type(xp) is not int or xp not in (50, 100, 150):
        return JsonResponse({"error": "Нагорода за завдання має бути 50, 100 або 150 XP."}, status=400)
    progress, _ = UserProgress.objects.get_or_create(user=request.user)
    if not progress.initialized:
        return JsonResponse({"error": "Спочатку завантаж свій прогрес."}, status=409)
    task = UserTask.objects.create(user=request.user, name=name.strip(), xp=xp)
    return JsonResponse({
        "task": {"id": task.pk, "name": task.name, "xp": task.xp, "done": task.is_done},
        "xp": progress.xp,
    }, status=201)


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
        task.is_done = not task.is_done
        if task.is_done:
            progress.xp += task.xp
        else:
            progress.xp = max(0, progress.xp - task.xp)
        task.save(update_fields=["is_done"])
        progress.save(update_fields=["xp", "updated_at"])
    return JsonResponse(_progress_payload(progress))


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
