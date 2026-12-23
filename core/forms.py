import json

from django import forms
from django.contrib.auth.forms import UserCreationForm
from django.contrib.auth.models import User
from django.core.exceptions import ValidationError

from .models import MysteryPack, Pack
from .validators import validate_profile_image


class MultipleFileInput(forms.ClearableFileInput):
    allow_multiple_selected = True


class MultipleFileField(forms.FileField):
    widget = MultipleFileInput

    def clean(self, data, initial=None):
        if not data:
            return []
        files = data if isinstance(data, (list, tuple)) else [data]
        return [super(MultipleFileField, self).clean(file, initial) for file in files]


class PackAdminForm(forms.ModelForm):
    bulk_photos = MultipleFileField(
        required=False,
        label="Додати багато фото одразу",
        help_text="Виберіть у папці одразу 100 або більше фото. Назва підпису підставиться з імені файла.",
    )

    class Meta:
        model = Pack
        fields = ("name", "cover", "description", "cost_xp", "is_active")
        labels = {
            "name": "Назва паку",
            "cover": "Обкладинка паку",
            "description": "Опис",
            "cost_xp": "Ціна в XP",
            "is_active": "Активний",
        }

    def clean_bulk_photos(self):
        photos = self.cleaned_data["bulk_photos"]
        for photo in photos:
            validate_profile_image(photo)
        return photos


class MysteryPackAdminForm(forms.ModelForm):
    contents_images = MultipleFileField(
        required=False,
        label="Фото платівок (можна вибрати багато)",
        help_text=(
            "Натисніть «Обрати файл», виділіть одразу всі потрібні фото (Ctrl+A) і відкрийте їх. "
            "Назва підставиться з імені файла. Перевірте назву та заповніть виконавця для кожного фото, "
            "потім натисніть «Зберегти»."
        ),
    )
    contents_metadata = forms.CharField(
        required=False,
        widget=forms.HiddenInput,
    )

    class Meta:
        model = MysteryPack
        fields = ("name", "description", "cover", "cost_xp", "is_active")
        labels = {
            "name": "Назва паку",
            "description": "Опис",
            "cover": "Обкладинка паку",
            "cost_xp": "Ціна в XP",
            "is_active": "Показувати пак на сайті",
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["cover"].required = not bool(self.instance.pk and self.instance.cover)

    def clean_contents_images(self):
        images = self.cleaned_data["contents_images"]
        for image in images:
            validate_profile_image(image)
        return images

    def clean(self):
        cleaned_data = super().clean()
        images = cleaned_data.get("contents_images", [])
        raw_metadata = cleaned_data.get("contents_metadata", "")
        if not images:
            cleaned_data["contents_metadata"] = []
            return cleaned_data
        if not raw_metadata:
            self.add_error("contents_metadata", "Вкажіть назву й виконавця для кожного вибраного фото.")
            return cleaned_data

        try:
            metadata = json.loads(raw_metadata)
        except json.JSONDecodeError:
            self.add_error("contents_metadata", "Не вдалося прочитати назви платівок. Оберіть фото ще раз.")
            return cleaned_data
        if not isinstance(metadata, list) or len(metadata) != len(images):
            self.add_error("contents_metadata", "Перевірте назву та виконавця для кожного фото.")
            return cleaned_data

        for item in metadata:
            if not isinstance(item, dict):
                self.add_error("contents_metadata", "Перевірте дані для кожного фото.")
                return cleaned_data
            name = item.get("name")
            artist = item.get("artist")
            if (
                not isinstance(name, str)
                or not name.strip()
                or len(name.strip()) > 160
                or not isinstance(artist, str)
                or not artist.strip()
                or len(artist.strip()) > 160
            ):
                self.add_error("contents_metadata", "Для кожного фото вкажіть назву альбому та виконавця.")
                return cleaned_data

        cleaned_data["contents_metadata"] = metadata
        return cleaned_data


class RegistrationForm(UserCreationForm):
    class Meta(UserCreationForm.Meta):
        model = User
        fields = ("username", "email")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Keep typed password values visible when validation fails.
        if "password1" in self.fields:
            self.fields["password1"].widget.render_value = True
        if "password2" in self.fields:
            self.fields["password2"].widget.render_value = True
        if "email" in self.fields:
            self.fields["email"].required = True

    def clean_email(self):
        email = self.cleaned_data.get("email")
        if email and User.objects.filter(email__iexact=email).exists():
            raise ValidationError("A user with this email already exists.")
        return email


class AccountProfileForm(forms.ModelForm):
    class Meta:
        model = User
        fields = ("first_name", "last_name", "email")
