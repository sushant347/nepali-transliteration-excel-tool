from django.urls import path

from .views import (
    export_excel,
    export_word,
    export_word_doc,
    health_check,
    import_excel,
    import_word,
    translate_english_text,
    transliterate_text,
)

urlpatterns = [
    path("health/", health_check, name="health-check"),
    path("transliterate/", transliterate_text, name="transliterate-text"),
    path("translate/", translate_english_text, name="translate-english-text"),
    path("export-excel/", export_excel, name="export-excel"),
    path("import-excel/", import_excel, name="import-excel"),
    path("export-word/", export_word, name="export-word"),
    path("export-word-doc/", export_word_doc, name="export-word-doc"),
    path("import-word/", import_word, name="import-word"),
]
