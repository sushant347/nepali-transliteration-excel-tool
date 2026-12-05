from django.urls import path

from .views import (
    health_check,
    translate_english_text,
    transliterate_text,
)

urlpatterns = [
    path("health/", health_check, name="health-check"),
    path("transliterate/", transliterate_text, name="transliterate-text"),
    path("translate/", translate_english_text, name="translate-english-text"),
]
