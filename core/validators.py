from pathlib import Path

from django.core.exceptions import ValidationError
from PIL import Image, UnidentifiedImageError


MAX_PROFILE_IMAGE_SIZE = 8 * 1024 * 1024
ALLOWED_IMAGE_FORMATS = {
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".png": "PNG",
    ".webp": "WEBP",
}


def validate_profile_image(upload):
    extension = Path(upload.name).suffix.lower()
    expected_format = ALLOWED_IMAGE_FORMATS.get(extension)
    if not expected_format:
        raise ValidationError("Підтримуються лише JPG, PNG та WEBP.")
    if upload.size > MAX_PROFILE_IMAGE_SIZE:
        raise ValidationError("Розмір зображення має бути не більшим за 8 МБ.")

    try:
        with Image.open(upload) as image:
            if image.format != expected_format:
                raise ValidationError("Формат файлу не відповідає його розширенню.")
            if image.width * image.height > 20_000_000:
                raise ValidationError("Зображення має надто велику роздільність.")
            image.verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise ValidationError("Файл не є коректним зображенням.") from error
    finally:
        upload.seek(0)
