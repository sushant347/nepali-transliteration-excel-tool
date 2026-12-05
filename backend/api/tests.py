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

    def test_export_excel_returns_xlsx_file(self):
        payload = {
            "cells": [
                {
                    "row": 0,
                    "col": 0,
                    "nepali": "नमस्ते",
                    "style": {"bold": True}
                }
            ]
        }

        response = self.client.post("/api/export-excel/", payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response["Content-Type"],
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        self.assertIn("attachment; filename=", response["Content-Disposition"])
        self.assertTrue(response.content.startswith(b"PK"))
        self.assertIn('filename="nepali_translations.xlsx"', response["Content-Disposition"])

        workbook = load_workbook(BytesIO(response.content))
        sheet = workbook.active
        self.assertEqual(sheet["A1"].value, "नमस्ते")
        self.assertEqual((sheet.max_row, sheet.max_column), (1, 1))
        with ZipFile(BytesIO(response.content)) as archive:
            core_properties = fromstring(archive.read("docProps/core.xml"))
        self.assertIsNone(core_properties.find("{http://purl.org/dc/terms/}created"))
        self.assertIsNone(core_properties.find("{http://purl.org/dc/terms/}modified"))

    def test_export_excel_requires_non_empty_rows(self):
        response = self.client.post("/api/export-excel/", {"rows": []}, format="json")

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data["detail"], "cells or rows must be a non-empty list.")

    def test_export_excel_keeps_formula_like_text_literal(self):
        payload = {
            "cells": [{"row": 0, "col": 0, "nepali": '=HYPERLINK("https://example.com")'}]
        }
        response = self.client.post("/api/export-excel/", payload, format="json")

        workbook = load_workbook(BytesIO(response.content), data_only=False)
        cell = workbook.active["A1"]
        self.assertEqual(cell.value, '=HYPERLINK("https://example.com")')
        self.assertEqual(cell.data_type, "s")

    def test_export_excel_preserves_style_on_blank_cells(self):
        payload = {
            "cells": [{
                "row": 1,
                "col": 1,
                "nepali": "",
                "style": {
                    "bold": True,
                    "align": "right",
                    "borderWidth": "thin",
                    "backgroundColor": "#ffff00",
                },
            }]
        }
        response = self.client.post("/api/export-excel/", payload, format="json")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        cell = load_workbook(BytesIO(response.content)).active["B2"]
        self.assertIsNone(cell.value)
        self.assertTrue(cell.font.bold)
        self.assertEqual(cell.alignment.horizontal, "right")
        self.assertEqual(cell.border.bottom.style, "thin")
        self.assertEqual(cell.fill.fgColor.rgb, "FFFFFF00")

    def test_import_excel_preserves_blank_cell_style_and_merges(self):
        workbook = Workbook()
        sheet = workbook.active
        cell = sheet["B2"]
        cell.font = Font(bold=True)
        cell.fill = PatternFill(fill_type="solid", fgColor="FFFFFF00")
        cell.border = Border(bottom=Side(style="thin"))
        cell.alignment = Alignment(horizontal="right")
        sheet["C3"] = "शीर्षक"
        sheet.merge_cells("C3:D3")
        sheet.column_dimensions["B"].width = 20
        stream = BytesIO()
        workbook.save(stream)
        upload = SimpleUploadedFile("styled.xlsx", stream.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")

        response = self.client.post("/api/import-excel/", {"file": upload}, format="multipart")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        blank_cell = next(cell for cell in response.data["cells"] if cell["row"] == 1 and cell["col"] == 1)
        self.assertIsNone(blank_cell["value"])
        self.assertEqual(blank_cell["style"], {
            "bold": True,
            "italic": False,
            "underline": False,
            "heading": "normal",
            "align": "right",
            "borderWidth": "thin",
            "backgroundColor": "#ffff00",
        })
        self.assertEqual(response.data["merges"], [{"startRow": 2, "endRow": 2, "startCol": 2, "endCol": 3}])
        self.assertEqual(response.data["colWidths"][1], 152)

    def test_import_excel_rejects_legacy_and_invalid_files(self):
        legacy = SimpleUploadedFile("old.xls", b"legacy", content_type="application/vnd.ms-excel")
        response = self.client.post("/api/import-excel/", {"file": legacy}, format="multipart")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Only .xlsx", response.data["detail"])

        invalid = SimpleUploadedFile("broken.xlsx", b"not a workbook", content_type="application/octet-stream")
        response = self.client.post("/api/import-excel/", {"file": invalid}, format="multipart")
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("could not be read", response.data["detail"])

    def test_excel_export_import_round_trip_preserves_supported_layout(self):
        payload = {
            "cells": [
                {"row": 0, "col": 0, "nepali": "नमस्ते", "style": {"bold": True}},
                {"row": 0, "col": 1, "nepali": "=SUM(1,2)", "style": {}},
                {
                    "row": 1,
                    "col": 1,
                    "nepali": "",
                    "style": {
                        "bold": True,
                        "align": "right",
                        "borderWidth": "thin",
                        "backgroundColor": "#ffff00",
                    },
                },
                {"row": 2, "col": 2, "nepali": "शीर्षक", "style": {"bold": True}},
            ],
            "merges": [{"startRow": 2, "endRow": 2, "startCol": 2, "endCol": 3}],
            "colWidths": {"1": 20},
        }
        exported = self.client.post("/api/export-excel/", payload, format="json")
        self.assertEqual(exported.status_code, status.HTTP_200_OK)
        upload = SimpleUploadedFile(
            "round-trip.xlsx",
            exported.content,
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )

        imported = self.client.post("/api/import-excel/", {"file": upload}, format="multipart")

        self.assertEqual(imported.status_code, status.HTTP_200_OK)
        values = {(cell["row"], cell["col"]): cell for cell in imported.data["cells"]}
        self.assertEqual(values[(0, 0)]["value"], "नमस्ते")
        self.assertEqual(values[(0, 1)]["value"], "=SUM(1,2)")
        self.assertEqual(values[(1, 1)]["value"], None)
        self.assertEqual(values[(1, 1)]["style"]["backgroundColor"], "#ffff00")
        self.assertTrue(values[(1, 1)]["style"]["bold"])
        self.assertEqual(imported.data["merges"], [{"startRow": 2, "endRow": 2, "startCol": 2, "endCol": 3}])
        self.assertEqual(imported.data["colWidths"][1], 152)

    def test_import_excel_reads_the_first_named_worksheet(self):
        workbook = Workbook()
        first = workbook.active
        first.title = "Cover"
        first["A1"] = "पहिलो"
        second = workbook.create_sheet("Details")
        second["A1"] = "दोस्रो"
        stream = BytesIO()
        workbook.save(stream)
        upload = SimpleUploadedFile("multiple-sheets.xlsx", stream.getvalue())

        response = self.client.post("/api/import-excel/", {"file": upload}, format="multipart")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        values = [cell["value"] for cell in response.data["cells"]]
        self.assertEqual(values, ["पहिलो"])

    def test_docx_export_import_round_trip_preserves_supported_content(self):
        html = (
            '<h1>नेपाली शीर्षक</h1>'
            '<p style="text-align:center"><strong>नमस्ते</strong> '
            '<em>संसार</em> <u>स्वागत</u></p>'
            '<ul><li><strong>बुँदा</strong></li></ul><ol><li>पहिलो चरण</li></ol>'
            '<div class="word-page-break manual-page-break"></div>'
            '<table><tr><td>एक</td><td>दुई</td></tr></table>'
            '<table><tr><td rowspan="2">मर्ज गरिएको</td><td>एक</td></tr><tr><td>दुई</td></tr></table>'
        )
        exported = self.client.post(
            "/api/export-word-doc/", {"html": html, "fontName": "Mangal"}, format="json"
        )
        self.assertEqual(exported.status_code, status.HTTP_200_OK)
        self.assertEqual(
            exported["Content-Type"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        self.assertTrue(exported.content.startswith(b"PK"))

        upload = SimpleUploadedFile(
            "round-trip.docx",
            exported.content,
            content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        imported = self.client.post("/api/import-word/", {"file": upload}, format="multipart")

        self.assertEqual(imported.status_code, status.HTTP_200_OK)
        result = imported.data["html"]
        parsed = BeautifulSoup(result, "html.parser")
        self.assertEqual(parsed.h1.get_text(), "नेपाली शीर्षक")
        self.assertEqual(parsed.find("strong").get_text(), "नमस्ते")
        self.assertEqual(parsed.find("em").get_text(), "संसार")
        self.assertEqual(parsed.find("u").get_text(), "स्वागत")
        self.assertEqual(parsed.find("p")["style"], "text-align:center")
        self.assertEqual(parsed.select_one("ul li strong").get_text(), "बुँदा")
        self.assertEqual(parsed.select_one("ol li").get_text(), "पहिलो चरण")
        self.assertIsNotNone(parsed.select_one(".manual-page-break"))
        simple_table_cells = parsed.select("table")[0].select("td")
        self.assertEqual(
            [cell.get_text().replace("\xa0", "").strip() for cell in simple_table_cells],
            ["एक", "दुई"],
        )
        merged_cells = parsed.select("table")[1].select("td")
        self.assertEqual(merged_cells[0].get("rowspan"), "2")
        self.assertEqual(merged_cells[0].get_text().replace("\xa0", "").strip(), "मर्ज गरिएको")

    def test_import_word_rejects_non_docx_and_corrupt_uploads(self):
        non_docx = SimpleUploadedFile("legacy.doc", b"not a docx")
        rejected_type = self.client.post("/api/import-word/", {"file": non_docx}, format="multipart")
        self.assertEqual(rejected_type.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Only .docx", rejected_type.data["detail"])

        corrupt = SimpleUploadedFile("broken.docx", b"not a zip archive")
        rejected_content = self.client.post("/api/import-word/", {"file": corrupt}, format="multipart")
        self.assertEqual(rejected_content.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Unable to read Word document", rejected_content.data["detail"])

    def test_import_word_rejects_oversized_upload(self):
        oversized = SimpleUploadedFile("large.docx", b"x" * (12 * 1024 * 1024 + 1))
        response = self.client.post("/api/import-word/", {"file": oversized}, format="multipart")

        self.assertEqual(response.status_code, status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        self.assertIn("12 MB", response.data["detail"])

    def test_cors_allows_electron_file_origin_and_exposes_content_disposition(self):
        preflight = self.client.options(
            "/api/export-excel/",
            HTTP_ORIGIN="null",
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS="content-type",
        )
        self.assertEqual(preflight.status_code, status.HTTP_200_OK)
        self.assertEqual(preflight.headers.get("Access-Control-Allow-Origin"), "null")

        exported = self.client.post(
            "/api/export-excel/",
            {"cells": [{"row": 0, "col": 0, "nepali": "नमस्ते"}]},
            format="json",
            HTTP_ORIGIN="null",
        )
        self.assertEqual(exported.status_code, status.HTTP_200_OK)
        self.assertEqual(exported.headers.get("Access-Control-Allow-Origin"), "null")
        self.assertIn(
            "Content-Disposition",
            exported.headers.get("Access-Control-Expose-Headers", ""),
        )

    def test_docx_round_trip_preserves_strike_font_size_and_cell_background(self):
        html = (
            '<p><span style="font-size: 18pt; font-family: Georgia;"><s>रद्द</s> शीर्षक</span></p>'
            '<table><tr><td style="background-color: #ffff00;"><p>रंगीन कोष</p></td></tr></table>'
        )
        exported = self.client.post("/api/export-word-doc/", {"html": html}, format="json")
        self.assertEqual(exported.status_code, status.HTTP_200_OK)

        upload = SimpleUploadedFile(
            "styled-doc.docx",
            exported.content,
            content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        imported = self.client.post("/api/import-word/", {"file": upload}, format="multipart")
        self.assertEqual(imported.status_code, status.HTTP_200_OK)

        parsed = BeautifulSoup(imported.data["html"], "html.parser")
        self.assertIsNotNone(parsed.find("s"))
        self.assertEqual(parsed.find("s").get_text(), "रद्द")
        self.assertIn("font-size: 18.0pt", imported.data["html"])
        self.assertIn("font-family: Georgia", imported.data["html"])
        td = parsed.select_one("table td")
        self.assertIsNotNone(td)
        self.assertIn("background-color:#ffff00", td.get("style", ""))

