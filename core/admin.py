from django import forms
from django.contrib import admin
from django.contrib import messages
from django.core.exceptions import PermissionDenied
from django.db.models import Count
from django.http import HttpResponseRedirect
from django.shortcuts import get_object_or_404
from django.template.response import TemplateResponse
from django.urls import path, reverse
from django.utils.html import format_html

from .forms import MysteryPackAdminForm, PackAdminForm
from .models import (
    AlbumTrack,
    ComputerCase,
    CoolingSystem,
    GraphicsCard,
    MemoryModule,
    Motherboard,
    MysteryPack,
    OpenedPhoto,
    Pack,
    PackPhoto,
    PackReward,
    PowerSupply,
    Processor,
    Reward,
    StorageDrive,
    TaskCompletion,
    UserPhoto,
    UserProgress,
    UserReward,
    UserTask,
)


class ComputerComponentAdmin(admin.ModelAdmin):
    list_display = ("name", "brand", "model_number", "price", "stock")
    search_fields = ("name", "brand", "model_number")


@admin.register(Processor)
class ProcessorAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("socket", "cores")


@admin.register(GraphicsCard)
class GraphicsCardAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("chipset", "memory_gb")


@admin.register(Motherboard)
class MotherboardAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("socket", "chipset")


@admin.register(MemoryModule)
class MemoryModuleAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("capacity_gb", "memory_type", "speed_mhz")


@admin.register(StorageDrive)
class StorageDriveAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("capacity_gb", "drive_type")


@admin.register(PowerSupply)
class PowerSupplyAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("wattage", "efficiency_rating")


@admin.register(ComputerCase)
class ComputerCaseAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("form_factor", "max_gpu_length_mm")


@admin.register(CoolingSystem)
class CoolingSystemAdmin(ComputerComponentAdmin):
    list_display = ComputerComponentAdmin.list_display + ("cooling_type",)


class PackPhotoInline(admin.TabularInline):
    model = PackPhoto
    extra = 1
    can_delete = False
    fields = ("image", "caption", "image_preview", "track_count", "manage_tracks_link", "delete_photo_button")
    readonly_fields = ("image_preview", "track_count", "manage_tracks_link", "delete_photo_button")

    @admin.display(description="Превʼю")
    def image_preview(self, obj):
        if not obj.pk or not obj.image:
            return "—"
        return format_html(
            '<img src="{}" width="64" height="64" style="object-fit:cover;border-radius:6px">',
            obj.image.url,
        )

    @admin.display(description="Дії")
    def delete_photo_button(self, obj):
        if not obj.pk:
            return "—"
        return format_html(
            '<a class="pack-photo-delete-link" href="{}">Видалити фото</a>',
            reverse(
                "admin:core_pack_delete_photo",
                kwargs={"pack_id": obj.pack_id, "photo_id": obj.pk},
            ),
        )

    @admin.display(description="Треки")
    def track_count(self, obj):
        return obj.tracks.count() if obj.pk else 0

    @admin.display(description="Музика")
    def manage_tracks_link(self, obj):
        if not obj.pk:
            return format_html(
                '<span class="pack-photo-track-hint">Спочатку збережіть пластинку</span>'
            )
        return format_html(
            '<a class="pack-photo-track-link" href="{}">Керувати треками →</a>',
            reverse("admin:core_packphoto_change", args=[obj.pk]),
        )


class AlbumTrackPositionFormMixin:
    def set_position_help_text(self):
        self.fields["position"].help_text = (
            "Вкажіть номер треку. Якщо номери збігаються, порядок визначається датою додавання."
        )


class AlbumTrackAdminForm(AlbumTrackPositionFormMixin, forms.ModelForm):
    album = forms.ChoiceField(
        label="Пластинка",
        choices=(),
        required=True,
        help_text="Оберіть одну пластинку, до якої належатиме цей трек.",
    )

    class Meta:
        model = AlbumTrack
        fields = ("title", "artist", "position", "audio_file")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        album_choices = [("", "Оберіть пластинку")]
        album_choices.extend(
            (
                f"photo:{photo.pk}",
                f"Фото платівки — {photo.caption or f'#{photo.pk}'} · пак: {photo.pack.name}",
            )
            for photo in PackPhoto.objects.select_related("pack").order_by("pack__name", "pk")
        )
        album_choices.extend(
            (
                f"reward:{reward.pk}",
                f"Нагорода — {reward.name} · {reward.artist}" if reward.artist else f"Нагорода — {reward.name}",
            )
            for reward in Reward.objects.order_by("name", "pk")
        )
        self.fields["album"].choices = album_choices

        if self.instance.pk:
            if self.instance.pack_photo_id:
                self.initial["album"] = f"photo:{self.instance.pack_photo_id}"
            elif self.instance.reward_id:
                self.initial["album"] = f"reward:{self.instance.reward_id}"
        self.set_position_help_text()

    def clean(self):
        cleaned_data = super().clean()
        selected_album = cleaned_data.get("album")
        if selected_album:
            album_type, album_id = selected_album.split(":", 1)
            self.instance.pack_photo_id = int(album_id) if album_type == "photo" else None
            self.instance.reward_id = int(album_id) if album_type == "reward" else None
        return cleaned_data


class AlbumTrackInlineForm(AlbumTrackPositionFormMixin, forms.ModelForm):
    class Meta:
        model = AlbumTrack
        fields = "__all__"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.set_position_help_text()


class AlbumTrackInline(admin.TabularInline):
    model = AlbumTrack
    form = AlbumTrackInlineForm
    extra = 1
    max_num = None
    can_delete = False
    fields = ("position", "title", "artist", "audio_file")
    readonly_fields = ("delete_track_button",)
    ordering = ("position", "pk")
    verbose_name = "Трек"
    verbose_name_plural = "Треки альбому"

    def get_fields(self, request, obj=None):
        fields = list(super().get_fields(request, obj))
        if self.has_delete_permission(request, obj):
            fields.append("delete_track_button")
        return fields

    @admin.display(description="Дія")
    def delete_track_button(self, obj):
        if not obj.pk:
            return "—"
        return format_html(
            '<button type="submit" class="album-track-delete-link" formaction="{}" '
            'formmethod="post" formnovalidate onclick="return confirm(\'Видалити цю пісню?\')">'
            "Видалити пісню</button>",
            reverse("admin:core_albumtrack_delete_from_album", args=[obj.pk]),
        )


class RewardTrackInline(AlbumTrackInline):
    fk_name = "reward"


class PackPhotoTrackInline(AlbumTrackInline):
    fk_name = "pack_photo"


@admin.register(Pack)
class PackAdmin(admin.ModelAdmin):
    form = PackAdminForm
    inlines = (PackPhotoInline,)
    list_display = (
        "name",
        "delete_link",
        "cover_thumbnail",
        "photo_count",
        "cost_xp",
        "is_active",
    )
    actions = ("delete_selected",)
    readonly_fields = ("photo_count",)
    search_fields = ("name",)
    fields = ("name", "cover", "description", "cost_xp", "is_active", "bulk_photos", "photo_count")

    class Media:
        js = ("core/js/mysterypack-admin.js",)

    def get_urls(self):
        custom_urls = [
            path(
                "<int:pack_id>/photo/<int:photo_id>/delete/",
                self.admin_site.admin_view(self.delete_pack_photo_view),
                name="core_pack_delete_photo",
            ),
        ]
        return custom_urls + super().get_urls()

    def delete_pack_photo_view(self, request, pack_id, photo_id):
        pack = get_object_or_404(Pack, pk=pack_id)
        photo = get_object_or_404(PackPhoto, pk=photo_id, pack=pack)
        change_url = reverse("admin:core_pack_change", args=[pack.pk])
        if request.method == "POST":
            caption = photo.caption or "Фото"
            photo.delete()
            self.message_user(request, f"«{caption}» видалено з паку.", messages.SUCCESS)
            return HttpResponseRedirect(change_url)

        context = {
            **self.admin_site.each_context(request),
            "opts": self.model._meta,
            "title": "Підтвердження видалення фото",
            "pack": pack,
            "photo": photo,
            "cancel_url": change_url,
        }
        return TemplateResponse(
            request,
            "admin/core/pack/delete_photo_confirmation.html",
            context,
        )

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        photos = form.cleaned_data.get("bulk_photos", [])
        for photo in photos:
            caption = photo.name.rsplit(".", 1)[0][:160]
            PackPhoto.objects.create(pack=obj, image=photo, caption=caption)
        if photos:
            self.message_user(request, f"Додано фото до паку: {len(photos)}.", messages.SUCCESS)

    def response_add(self, request, obj, post_url_continue=None):
        if obj.photos.exists():
            self.message_user(
                request,
                "Пак створено. Відкрийте «Керувати треками» навпроти потрібної пластинки.",
                messages.SUCCESS,
            )
            return HttpResponseRedirect(reverse("admin:core_pack_change", args=[obj.pk]))
        return super().response_add(request, obj, post_url_continue)

    def delete_model(self, request, obj):
        self._delete_pack_files(obj)
        super().delete_model(request, obj)

    def delete_queryset(self, request, queryset):
        for pack in queryset:
            self._delete_pack_files(pack)
        super().delete_queryset(request, queryset)

    @staticmethod
    def _delete_pack_files(pack):
        cover_name = pack.cover.name if pack.cover else None
        photo_names = list(pack.photos.exclude(image="").values_list("image", flat=True))
        if cover_name:
            pack.cover.storage.delete(cover_name)
        for photo_name in photo_names:
            if photo_name:
                pack.photos.model._meta.get_field("image").storage.delete(photo_name)

    @admin.display(description="Фото всередині")
    def photo_count(self, obj):
        return obj.photos.count() if obj.pk else 0

    @admin.display(description="Обкладинка")
    def cover_thumbnail(self, obj):
        if not obj.cover:
            return "—"
        return format_html(
            '<img src="{}" width="48" height="48" style="object-fit:cover;border-radius:6px">',
            obj.cover.url,
        )

    @admin.display(description="Видалення")
    def delete_link(self, obj):
        return format_html(
            '<a class="pack-delete-link" href="{}">Видалити пак</a>',
            reverse("admin:core_pack_delete", args=[obj.pk]),
        )


@admin.register(PackPhoto)
class PackPhotoAdmin(admin.ModelAdmin):
    inlines = (PackPhotoTrackInline,)
    list_display = ("image_preview", "caption", "pack", "track_management_link")
    list_filter = ("pack",)
    search_fields = ("caption", "pack__name")
    fields = ("pack", "image", "caption")

    def get_queryset(self, request):
        return super().get_queryset(request).annotate(_track_count=Count("tracks"))

    def response_add(self, request, obj, post_url_continue=None):
        self.message_user(
            request,
            "Пластинку збережено. Тепер додайте треки в блоці «Треки альбому» нижче.",
            messages.SUCCESS,
        )
        return HttpResponseRedirect(reverse("admin:core_packphoto_change", args=[obj.pk]))

    @admin.display(description="Фото")
    def image_preview(self, obj):
        if not obj.image:
            return "—"
        return format_html(
            '<img src="{}" width="48" height="48" style="object-fit:cover;border-radius:6px">',
            obj.image.url,
        )

    @admin.display(description="Музика")
    def track_management_link(self, obj):
        count = getattr(obj, "_track_count", None)
        if count is None:
            count = obj.tracks.count()
        label = f"{count} треків · Керувати"
        return format_html(
            '<a class="pack-photo-track-link" href="{}">{}</a>',
            reverse("admin:core_packphoto_change", args=[obj.pk]),
            label,
        )


@admin.register(AlbumTrack)
class AlbumTrackAdmin(admin.ModelAdmin):
    form = AlbumTrackAdminForm
    list_display = ("title", "artist", "parent_album", "position", "has_audio", "delete_track_button")
    list_filter = ("pack_photo__pack", "reward")
    search_fields = (
        "title",
        "artist",
        "pack_photo__caption",
        "pack_photo__pack__name",
        "reward__name",
    )
    fields = ("album", "title", "artist", "position", "audio_file")
    ordering = ("position", "pk")

    def get_urls(self):
        custom_urls = [
            path(
                "<int:track_id>/delete-from-album/",
                self.admin_site.admin_view(self.delete_from_album_view),
                name="core_albumtrack_delete_from_album",
            ),
        ]
        return custom_urls + super().get_urls()

    def get_list_display(self, request):
        fields = list(super().get_list_display(request))
        if not self.has_delete_permission(request):
            fields.remove("delete_track_button")
        return fields

    def delete_from_album_view(self, request, track_id):
        track = get_object_or_404(
            self.get_queryset(request),
            pk=track_id,
        )
        if not self.has_delete_permission(request, track):
            raise PermissionDenied

        if track.pack_photo_id:
            album = track.pack_photo
            album_label = album.caption or f"{album.pack.name} — пластинка #{album.pk}"
            cancel_url = reverse("admin:core_packphoto_change", args=[album.pk])
        elif track.reward_id:
            album = track.reward
            album_label = album.name
            cancel_url = reverse("admin:core_reward_change", args=[album.pk])
        else:
            raise PermissionDenied

        if request.method == "POST":
            title = track.title
            track.delete()
            self.message_user(request, f"Пісню «{title}» видалено.", messages.SUCCESS)
            return HttpResponseRedirect(cancel_url)

        context = {
            **self.admin_site.each_context(request),
            "opts": self.model._meta,
            "title": "Підтвердження видалення пісні",
            "track": track,
            "album_label": album_label,
            "cancel_url": cancel_url,
        }
        return TemplateResponse(
            request,
            "admin/core/albumtrack/delete_confirmation.html",
            context,
        )

    def get_queryset(self, request):
        return super().get_queryset(request).select_related(
            "pack_photo__pack",
            "reward",
        )

    @admin.display(description="Платівка", ordering="pack_photo__caption")
    def parent_album(self, obj):
        if obj.pack_photo_id:
            photo = obj.pack_photo
            label = photo.caption or f"{photo.pack.name} — пластинка #{photo.pk}"
            url = reverse("admin:core_packphoto_change", args=[photo.pk])
        elif obj.reward_id:
            label = obj.reward.name
            url = reverse("admin:core_reward_change", args=[obj.reward_id])
        else:
            return "—"
        return format_html('<a href="{}">{}</a>', url, label)

    @admin.display(boolean=True, description="Аудіо")
    def has_audio(self, obj):
        return bool(obj.audio_file)

    @admin.display(description="Дія")
    def delete_track_button(self, obj):
        return format_html(
            '<button type="submit" class="album-track-delete-link" formaction="{}" '
            'formmethod="post" formnovalidate onclick="return confirm(\'Видалити цю пісню?\')">'
            "Видалити пісню</button>",
            reverse("admin:core_albumtrack_delete_from_album", args=[obj.pk]),
        )


class PackScopeFilter(admin.SimpleListFilter):
    title = "Mystery Pack"
    parameter_name = "pack"

    def lookups(self, request, model_admin):
        return list(MysteryPack.objects.order_by("name").values_list("pk", "name"))

    def has_output(self):
        return False

    def queryset(self, request, queryset):
        pack_id = self.value()
        if pack_id and pack_id.isdecimal():
            return queryset.filter(pack_entries__pack_id=int(pack_id)).distinct()
        return queryset


@admin.register(Reward)
class RewardAdmin(admin.ModelAdmin):
    inlines = (RewardTrackInline,)
    list_display = ("thumbnail", "name", "artist", "packs_list")
    list_filter = (PackScopeFilter,)
    search_fields = ("name", "artist")
    fields = ("name", "artist", "image")
    actions = None

    def get_queryset(self, request):
        return super().get_queryset(request).prefetch_related("packs")

    @admin.display(description="Обкладинка")
    def thumbnail(self, obj):
        if not obj.image:
            return "—"
        image_url = reverse("reward-image", args=[obj.pk])
        return format_html('<img src="{}" width="48" height="48" style="object-fit:cover;border-radius:6px">', image_url)

    @admin.display(description="Mystery Packs")
    def packs_list(self, obj):
        return ", ".join(pack.name for pack in obj.packs.all()) or "—"


@admin.register(MysteryPack)
class MysteryPackAdmin(admin.ModelAdmin):
    form = MysteryPackAdminForm
    change_form_template = "admin/core/mysterypack/change_form.html"
    list_display = ("name", "cover_thumbnail", "cost_xp", "is_active", "reward_count")
    actions = None
    search_fields = ("name",)
    readonly_fields = ("contents_summary",)

    class Media:
        js = ("core/js/mysterypack-admin.js",)

    def get_fieldsets(self, request, obj=None):
        appearance = ("Крок 1 — вигляд паку", {
            "fields": ("name", "description", "cover", "cost_xp", "is_active"),
        })
        if obj is None:
            return (appearance,)
        contents = ("Крок 2 — додайте платівки", {
            "fields": ("contents_images", "contents_metadata", "contents_summary"),
        })
        return appearance, contents

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        images = form.cleaned_data.get("contents_images", []) if change else []
        metadata = form.cleaned_data.get("contents_metadata", []) if change else []
        for image, record in zip(images, metadata):
            reward = Reward.objects.create(
                name=record["name"].strip(),
                artist=record["artist"].strip(),
                image=image,
            )
            PackReward.objects.create(pack=obj, reward=reward)
        if images:
            self.message_user(request, f"До паку додано платівок: {len(images)}.", messages.SUCCESS)

    def response_add(self, request, obj, post_url_continue=None):
        self.message_user(
            request,
            "Вигляд паку збережено. Тепер додайте платівки в секції Contents.",
            messages.SUCCESS,
        )
        return HttpResponseRedirect(reverse("admin:core_mysterypack_change", args=[obj.pk]))

    @admin.display(description="Платівок")
    def reward_count(self, obj):
        return obj.pack_rewards.count()

    @admin.display(description="Уже в паку")
    def contents_summary(self, obj):
        if not obj:
            return "Після збереження паку тут будуть його платівки."
        count = obj.pack_rewards.count()
        albums_url = f"{reverse('admin:core_reward_changelist')}?pack={obj.pk}"
        return format_html(
            '<div class="pack-admin-actions"><strong>Платівок у паку: {}</strong>'
            '<a href="{}">Переглянути / змінити назви та виконавців</a></div>',
            count,
            albums_url,
        )

    @admin.display(description="Обкладинка")
    def cover_thumbnail(self, obj):
        if not obj.cover:
            return "—"
        return format_html(
            '<img src="{}" width="48" height="48" style="object-fit:cover;border-radius:6px">',
            reverse("mystery-pack-image", args=[obj.pk]),
        )


admin.site.site_header = "MusicStudy — керування сайтом"
admin.site.site_title = "MusicStudy"
admin.site.index_title = "Адмін-панель"


@admin.register(UserReward)
class UserRewardAdmin(admin.ModelAdmin):
    list_display = ("user", "reward", "pack", "awarded_at")
    list_filter = ("awarded_at",)
    search_fields = ("user__username", "reward__name")


@admin.register(UserPhoto)
class UserPhotoAdmin(admin.ModelAdmin):
    list_display = ("user", "updated_at")
    search_fields = ("user__username",)


@admin.register(UserProgress)
class UserProgressAdmin(admin.ModelAdmin):
    list_display = ("user", "xp", "initialized", "updated_at")
    search_fields = ("user__username",)


@admin.register(UserTask)
class UserTaskAdmin(admin.ModelAdmin):
    list_display = ("name", "user", "xp", "priority", "is_done", "completed_at", "created_at")
    list_filter = ("is_done", "priority")
    search_fields = ("name", "user__username")


@admin.register(TaskCompletion)
class TaskCompletionAdmin(admin.ModelAdmin):
    list_display = ("task_name", "user", "xp", "priority", "completed_at")
    list_filter = ("priority", "completed_at")
    search_fields = ("task_name", "user__username")
    date_hierarchy = "completed_at"
