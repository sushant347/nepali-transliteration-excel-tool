from django.urls import path

from .views import (
    export_excel,
    health_check,
    import_excel,
    translate_english_text,
    transliterate_text,
)

urlpatterns = [
    path("health/", health_check, name="health-check"),
    path("transliterate/", transliterate_text, name="transliterate-text"),
    path("translate/", translate_english_text, name="translate-english-text"),
    path("export-excel/", export_excel, name="export-excel"),
    path("import-excel/", import_excel, name="import-excel"),
]
