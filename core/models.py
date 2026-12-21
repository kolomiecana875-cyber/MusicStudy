import uuid
import random
from pathlib import Path

from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import FileExtensionValidator, MaxValueValidator, MinValueValidator
from django.db import models, transaction
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.utils import timezone

from .validators import validate_profile_image


def profile_photo_upload_to(instance, filename):
    extension = Path(filename).suffix.lower()
    return f"profile_photos/{instance.user_id}/{uuid.uuid4().hex}{extension}"


def reward_image_upload_to(instance, filename):
    extension = Path(filename).suffix.lower()
    return f"rewards/{uuid.uuid4().hex}{extension}"


def album_track_upload_to(instance, filename):
    extension = Path(filename).suffix.lower()
    if instance.reward_id:
        parent = f"reward_{instance.reward_id}"
    else:
        parent = f"photo_{instance.pack_photo_id}"
    return f"album_tracks/{parent}/{uuid.uuid4().hex}{extension}"


def pack_cover_upload_to(instance, filename):
    extension = Path(filename).suffix.lower()
    return f"packs/{uuid.uuid4().hex}{extension}"


def component_image_upload_to(instance, filename):
    extension = Path(filename).suffix.lower()
    return f"components/{uuid.uuid4().hex}{extension}"


class ComputerComponent(models.Model):
    name = models.CharField(max_length=160)
    brand = models.CharField(max_length=100)
    model_number = models.CharField(max_length=120, blank=True)
    description = models.TextField(blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    stock = models.PositiveIntegerField(default=0)
    image = models.ImageField(
        upload_to=component_image_upload_to,
        validators=[validate_profile_image],
        blank=True,
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        abstract = True
        ordering = ["brand", "name"]

    def __str__(self):
        return f"{self.brand} {self.name}"


class Processor(ComputerComponent):
    socket = models.CharField(max_length=40)
    cores = models.PositiveSmallIntegerField()
    threads = models.PositiveSmallIntegerField()
    base_frequency_ghz = models.DecimalField(max_digits=4, decimal_places=2)


class GraphicsCard(ComputerComponent):
    chipset = models.CharField(max_length=100)
    memory_gb = models.PositiveSmallIntegerField()
    memory_type = models.CharField(max_length=30, blank=True)


class Motherboard(ComputerComponent):
    socket = models.CharField(max_length=40)
    chipset = models.CharField(max_length=100)
    form_factor = models.CharField(max_length=40)


class MemoryModule(ComputerComponent):
    capacity_gb = models.PositiveSmallIntegerField()
    memory_type = models.CharField(max_length=20)
    speed_mhz = models.PositiveSmallIntegerField()


class StorageDrive(ComputerComponent):
    capacity_gb = models.PositiveIntegerField()
    drive_type = models.CharField(max_length=30)
    interface = models.CharField(max_length=40)


class PowerSupply(ComputerComponent):
    wattage = models.PositiveSmallIntegerField()
    efficiency_rating = models.CharField(max_length=30, blank=True)


class ComputerCase(ComputerComponent):
    form_factor = models.CharField(max_length=40)
    max_gpu_length_mm = models.PositiveSmallIntegerField(null=True, blank=True)


class CoolingSystem(ComputerComponent):
    cooling_type = models.CharField(max_length=30)
    supported_sockets = models.CharField(max_length=200, blank=True)


class Pack(models.Model):
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    cover = models.ImageField(
        upload_to=pack_cover_upload_to,
        validators=[validate_profile_image],
        blank=True,
    )
    cost_xp = models.PositiveIntegerField(default=100)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        old_cover_name = None
        if self.pk:
            old_cover_name = Pack.objects.filter(pk=self.pk).values_list("cover", flat=True).first()
        super().save(*args, **kwargs)
        if old_cover_name and old_cover_name != self.cover.name:
            self.cover.storage.delete(old_cover_name)

    def delete(self, *args, **kwargs):
        cover_name = self.cover.name if self.cover else None
        super().delete(*args, **kwargs)
        if cover_name:
            self.cover.storage.delete(cover_name)


class PackPhoto(models.Model):
    pack = models.ForeignKey(Pack, on_delete=models.CASCADE, related_name="photos")
    image = models.ImageField(
        upload_to=reward_image_upload_to,
        validators=[validate_profile_image],
    )
    caption = models.CharField(max_length=160, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["pk"]

    def __str__(self):
        return self.caption or f"Фото #{self.pk}"

    def save(self, *args, **kwargs):
        old_image_name = None
        if self.pk:
            old_image_name = PackPhoto.objects.filter(pk=self.pk).values_list("image", flat=True).first()
        super().save(*args, **kwargs)
        if old_image_name and old_image_name != self.image.name:
            self.image.storage.delete(old_image_name)

    def delete(self, *args, **kwargs):
        image_name = self.image.name if self.image else None
        super().delete(*args, **kwargs)
        if image_name:
            self.image.storage.delete(image_name)


class AlbumTrack(models.Model):
    reward = models.ForeignKey(
        "Reward",
        on_delete=models.CASCADE,
        related_name="tracks",
        null=True,
        blank=True,
    )
    pack_photo = models.ForeignKey(
        PackPhoto,
        on_delete=models.CASCADE,
        related_name="tracks",
        null=True,
        blank=True,
    )
    title = models.CharField("Назва треку", max_length=160)
    artist = models.CharField("Виконавець", max_length=160, blank=True)
    audio_file = models.FileField(
        "Аудіофайл",
        upload_to=album_track_upload_to,
        validators=[FileExtensionValidator(["mp3", "m4a", "aac", "ogg", "wav", "webm", "flac"])],
        blank=True,
    )
    position = models.PositiveIntegerField(
        "Номер треку",
        default=1,
        help_text="Плеєр відтворює треки за номером: 1, 2, 3…",
    )

    class Meta:
        verbose_name = "Трек альбому"
        verbose_name_plural = "Треки альбому"
        ordering = ["position", "pk"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(reward__isnull=False, pack_photo__isnull=True)
                    | models.Q(reward__isnull=True, pack_photo__isnull=False)
                ),
                name="album_track_exactly_one_parent",
            ),
        ]

    def __str__(self):
        return f"{self.position + 1}. {self.title}"

    def clean(self):
        super().clean()
        if bool(self.reward_id) == bool(self.pack_photo_id):
            raise ValidationError("Трек має належати рівно одному альбому або фото платівки.")

    def save(self, *args, **kwargs):
        old_audio_name = None
        if self.pk:
            old_audio_name = AlbumTrack.objects.filter(pk=self.pk).values_list("audio_file", flat=True).first()
        super().save(*args, **kwargs)
        if old_audio_name and old_audio_name != self.audio_file.name:
            self.audio_file.storage.delete(old_audio_name)


@receiver(post_delete, sender=AlbumTrack)
def delete_album_track_audio(sender, instance, **kwargs):
    if instance.audio_file:
        instance.audio_file.storage.delete(instance.audio_file.name)


class OpenedPhoto(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="opened_pack_photos",
        null=True,
        blank=True,
    )
    session_key = models.CharField(max_length=64, blank=True)
    pack = models.ForeignKey(Pack, on_delete=models.CASCADE, related_name="opened_photos")
    photo = models.ForeignKey(PackPhoto, on_delete=models.CASCADE, related_name="opened_by")
    opened_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["user", "pack", "photo"],
                name="unique_opened_photo_per_user",
            ),
            models.UniqueConstraint(
                fields=["session_key", "pack", "photo"],
                condition=models.Q(session_key__gt=""),
                name="unique_opened_photo_per_session",
            ),
        ]
        ordering = ["-opened_at"]

    def __str__(self):
        owner = self.user_id or self.session_key or "unknown"
        return f"{self.photo_id} opened by {owner}"


class Reward(models.Model):
    RARITY_CHOICES = [
        ("common", "Common"),
        ("rare", "Rare"),
        ("epic", "Epic"),
        ("legendary", "Legendary"),
    ]

    name = models.CharField(max_length=160)
    artist = models.CharField(max_length=160, blank=True)
    description = models.TextField(blank=True)
    rarity = models.CharField(max_length=12, choices=RARITY_CHOICES, default="common")
    image = models.ImageField(
        upload_to=reward_image_upload_to,
        validators=[validate_profile_image],
        blank=True,
    )
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        old_image_name = None
        if self.pk:
            old_image_name = Reward.objects.filter(pk=self.pk).values_list("image", flat=True).first()
        super().save(*args, **kwargs)
        if old_image_name and old_image_name != self.image.name:
            self.image.storage.delete(old_image_name)

    def delete(self, *args, **kwargs):
        image_name = self.image.name if self.image else None
        super().delete(*args, **kwargs)
        if image_name:
            self.image.storage.delete(image_name)


class MysteryPack(models.Model):
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    cover = models.ImageField(
        upload_to=pack_cover_upload_to,
        validators=[validate_profile_image],
        blank=True,
    )
    cost_xp = models.PositiveIntegerField(default=100)
    is_active = models.BooleanField(default=True)
    rewards = models.ManyToManyField(Reward, through="PackReward", related_name="packs")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["cost_xp", "name"]

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        old_cover_name = None
        if self.pk:
            old_cover_name = MysteryPack.objects.filter(pk=self.pk).values_list("cover", flat=True).first()
        super().save(*args, **kwargs)
        if old_cover_name and old_cover_name != self.cover.name:
            self.cover.storage.delete(old_cover_name)

    def delete(self, *args, **kwargs):
        cover_name = self.cover.name if self.cover else None
        super().delete(*args, **kwargs)
        if cover_name:
            self.cover.storage.delete(cover_name)

    def available_entries_for(self, user, lock=False):
        entries = (
            self.pack_rewards
            .filter(reward__is_active=True)
            .exclude(
                reward_id__in=UserReward.objects.filter(user=user, pack=self).values("reward_id")
            )
            .select_related("reward")
            .order_by("pk")
        )
        return entries.select_for_update() if lock else entries

    def draw_reward(self, user, entries=None):
        with transaction.atomic():
            if not self.is_active:
                raise ValidationError("Цей Mystery Pack вимкнений.")
            if entries is None:
                entries = list(self.available_entries_for(user, lock=True))
            if not entries:
                raise ValidationError(
                    "You've collected them all! ♡",
                    code="all_rewards_collected",
                )
            selected = random.choice(entries)
            return UserReward.objects.create(user=user, pack=self, reward=selected.reward)


class PackReward(models.Model):
    pack = models.ForeignKey(MysteryPack, on_delete=models.CASCADE, related_name="pack_rewards")
    reward = models.ForeignKey(Reward, on_delete=models.PROTECT, related_name="pack_entries")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["pack", "reward"], name="unique_reward_per_pack"),
        ]
        ordering = ["reward__name"]

    def __str__(self):
        return f"{self.reward} in {self.pack}"


class UserProgress(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="skillup_progress",
    )
    xp = models.PositiveIntegerField(default=200)
    initialized = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.user} — {self.xp} XP"


class UserTask(models.Model):
    XP_CHOICES = [(50, "50 XP"), (100, "100 XP"), (150, "150 XP")]
    PRIORITY_HIGH = "high"
    PRIORITY_MEDIUM = "medium"
    PRIORITY_LOW = "low"
    PRIORITY_CHOICES = [
        (PRIORITY_HIGH, "High Priority"),
        (PRIORITY_MEDIUM, "Medium Priority"),
        (PRIORITY_LOW, "Low Priority"),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="skillup_tasks",
    )
    name = models.CharField(max_length=60)
    xp = models.PositiveSmallIntegerField(choices=XP_CHOICES)
    priority = models.CharField(
        max_length=8,
        choices=PRIORITY_CHOICES,
        default=PRIORITY_MEDIUM,
    )
    is_done = models.BooleanField(default=False)
    completed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "pk"]

    def __str__(self):
        return self.name


class TaskCompletion(models.Model):
    """Historical record of a completed task, used by the activity calendar."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="task_completions",
    )
    task = models.ForeignKey(
        UserTask,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="completions",
    )
    task_name = models.CharField(max_length=60)
    xp = models.PositiveSmallIntegerField()
    priority = models.CharField(
        max_length=8,
        choices=UserTask.PRIORITY_CHOICES,
        default=UserTask.PRIORITY_MEDIUM,
    )
    completed_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["completed_at", "pk"]

    def __str__(self):
        return f"{self.task_name} — {self.user}"


class UserReward(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="rewards")
    pack = models.ForeignKey(MysteryPack, on_delete=models.SET_NULL, null=True, blank=True)
    reward = models.ForeignKey(Reward, on_delete=models.PROTECT, related_name="awarded_to")
    awarded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-awarded_at"]
        constraints = [
            models.UniqueConstraint(
                fields=["user", "pack", "reward"],
                name="unique_user_pack_reward",
            ),
        ]

    def __str__(self):
        return f"{self.reward} awarded to {self.user}"


class UserPhoto(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="skillup_photo",
    )
    image = models.ImageField(
        upload_to=profile_photo_upload_to,
        validators=[validate_profile_image],
    )
    position_x = models.PositiveSmallIntegerField(
        default=50,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    position_y = models.PositiveSmallIntegerField(
        default=50,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Personal photo for {self.user}"


class UserSettings(models.Model):
    APPEARANCE_CHOICES = [
        ("violet", "Фіолетова ніч"),
        ("indigo", "Індиго"),
    ]
    THEME_CHOICES = [
        ("midnight", "Midnight Purple"),
        ("pure-black", "Pure Black"),
        ("dark-blue", "Dark Blue"),
        ("ocean", "Ocean"),
        ("rose", "Rose"),
        ("lavender", "Lavender"),
        ("emerald", "Emerald"),
        ("sunset", "Sunset"),
        ("cherry", "Cherry"),
        ("light", "Light Mode"),
    ]

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="skillup_settings",
    )
    interests = models.JSONField(default=list, blank=True)
    weekly_summary = models.BooleanField(default=False)
    study_reminders = models.BooleanField(default=False)
    appearance = models.CharField(max_length=16, choices=APPEARANCE_CHOICES, default="violet")
    theme = models.CharField(max_length=24, choices=THEME_CHOICES, default="midnight")
    accent_color = models.CharField(max_length=7, blank=True, default="")
    language = models.CharField(max_length=12, blank=True, default="")

    def __str__(self):
        return f"Settings for {self.user}"
