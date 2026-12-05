from io import BytesIO
from zipfile import ZipFile
from xml.etree.ElementTree import fromstring

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from rest_framework.test import APITestCase
from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework import status
from bs4 import BeautifulSoup


class TranslationApiTests(APITestCase):
    def test_health_check(self):
        response = self.client.get("/api/health/")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data, {"status": "ok"})

    def test_transliterate_returns_result_and_suggestions(self):
        response = self.client.get("/api/transliterate/", {"text": "namaste"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["input"], "namaste")
        self.assertEqual(response.data["result"], "नमस्ते")
        self.assertGreater(len(response.data["suggestions"]), 0)
        self.assertIn("नमस्ते", response.data["suggestions"])

    def test_transliterate_mode_uses_pronunciation_not_english_meaning(self):
        response = self.client.get("/api/transliterate/", {"text": "sushant school"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["result"], "सुशान्त स्कूल")
        self.assertIn("सुशान्त स्कूल", response.data["suggestions"])

    def test_roman_mode_sound_differs_from_english_dictionary_meaning(self):
        roman_response = self.client.get("/api/transliterate/", {"text": "cat"})
        english_response = self.client.get("/api/translate/", {"text": "cat"})

        self.assertEqual(roman_response.data["result"], "क्याट")
        self.assertEqual(english_response.data["result"], "बिरालो")

    def test_english_translation_uses_meanings_instead_of_sounds(self):
        for source, expected in (
            ("school", "विद्यालय"),
            ("cat", "बिरालो"),
            ("green", "हरियो"),
            ("a cat and a dog", "एक बिरालो र एक कुकुर"),
        ):
            with self.subTest(source=source):
                response = self.client.get("/api/translate/", {"text": source})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertEqual(response.data["result"], expected)
                self.assertEqual(response.data["untranslated"], [])

    def test_english_translation_keeps_unknown_words_and_reports_them(self):
        response = self.client.get("/api/translate/", {"text": "I love robots!"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["result"], "म माया robots!")
        self.assertEqual(response.data["untranslated"], ["robots"])
        self.assertEqual(response.data["suggestions"], ["म माया robots!"])

    def test_translates_common_english_phrases_as_a_unit(self):
        for source, expected in (
            ("good morning", "शुभ प्रभात"),
            ("Good Morning!", "शुभ प्रभात!"),
            ("I love Nepal", "म नेपाललाई माया गर्छु"),
            ("Hello, Nepal!", "नमस्ते, नेपाल!"),
            ("मेरो home", "मेरो घर"),
        ):
            with self.subTest(source=source):
                response = self.client.get("/api/translate/", {"text": source})
                self.assertEqual(response.status_code, status.HTTP_200_OK)
                self.assertEqual(response.data["result"], expected)
                self.assertEqual(response.data["suggestions"], [expected])

    def test_transliterate_uses_project_details_dictionary(self):
        response = self.client.get("/api/transliterate/", {"text": "Butwal"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["result"], "बुटवल")
        self.assertEqual(response.data["suggestions"], ["बुटवल"])

    def test_transliterate_preserves_punctuation_on_exact_dictionary_match(self):
        response = self.client.get("/api/transliterate/", {"text": "Butwal!"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["suggestions"], ["बुटवल!"])

    def test_transliterate_uses_multiword_phrase_dictionary(self):
        response = self.client.get("/api/transliterate/", {"text": "New York"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["result"], "न्युयोर्क")
        self.assertIn("न्युयोर्क", response.data["suggestions"])

    def test_transliterate_returns_nepali_script(self):
        response = self.client.get("/api/transliterate/", {"text": "ab1"})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["result"], "अब१")
        self.assertNotRegex(response.data["result"], r"[A-Za-z]")
        for suggestion in response.data["suggestions"]:
            self.assertNotRegex(suggestion, r"[A-Za-z]")

