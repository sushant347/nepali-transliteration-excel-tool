from io import BytesIO
from datetime import datetime
from copy import copy
from html import escape
from zipfile import ZIP_DEFLATED, ZipFile
from xml.etree import ElementTree

from django.http import HttpResponse
from bs4 import BeautifulSoup, NavigableString, Tag
from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, Mm
from openpyxl import Workbook
from openpyxl import load_workbook
from openpyxl.styles import Alignment, Border, Font, Side, PatternFill
from openpyxl.utils import column_index_from_string, get_column_letter
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response

from .utils import (
    build_sentence_suggestions,
    roman_to_nepali,
    translate_english_to_nepali,
)


# ---------------------------------------------------------------------------
# Border helpers
# ---------------------------------------------------------------------------

def _build_border(border_width):
    """
    Accept named style strings ("none", "thin", "medium", "thick")
    or legacy integers (0=none, 1=thin, 2=medium, 3+=thick).
    Returns an openpyxl Border or None (None means 'keep default grid lines').
    """
    if isinstance(border_width, (int, float)):
        try:
            w = int(border_width)
        except (TypeError, ValueError):
            w = 1
        if w <= 0:
            return None          # no border
        style_name = "thick" if w >= 3 else ("medium" if w == 2 else "thin")
    else:
        style_name = str(border_width).strip().lower() if border_width else "thin"
        if style_name == "none":
            return None          # no border

    valid_styles = {
        "thin", "medium", "thick", "dashed", "dotted", "double",
        "hair", "mediumDashed", "dashDot", "mediumDashDot",
        "dashDotDot", "mediumDashDotDot", "slantDashDot",
    }
    if style_name not in valid_styles:
        style_name = "thin"

    # Excel-standard colors: thin = black, heavier = dark
    color_map = {"thin": "000000", "medium": "2B3440", "thick": "2B3440"}
    color = color_map.get(style_name, "000000")
    side = Side(style=style_name, color=color)
    return Border(left=side, right=side, top=side, bottom=side)


def _no_border():
    """Return a Border that explicitly removes all borders from a cell."""
    empty = Side(style=None)
    return Border(left=empty, right=empty, top=empty, bottom=empty)


def _normalize_hex_color(value):
    if not value:
        return None
    hex_color = str(value).strip().replace("#", "").upper()
    if len(hex_color) == 8 and hex_color.startswith("FF"):
        hex_color = hex_color[2:]
    if len(hex_color) != 6:
        return None
    return hex_color


def _strip_excel_creation_timestamps(workbook_bytes):
    """Remove package-level created/modified dates without touching cell data."""
    source = BytesIO(workbook_bytes)
    cleaned = BytesIO()
    with ZipFile(source, "r") as original, ZipFile(cleaned, "w", ZIP_DEFLATED) as output:
        for item in original.infolist():
            content = original.read(item.filename)
            if item.filename == "docProps/core.xml":
                root = ElementTree.fromstring(content)
                for namespace, name in (
                    ("http://purl.org/dc/terms/", "created"),
                    ("http://purl.org/dc/terms/", "modified"),
                    ("http://schemas.openxmlformats.org/package/2006/metadata/core-properties", "lastPrinted"),
                ):
                    element = root.find(f"{{{namespace}}}{name}")
                    if element is not None:
                        root.remove(element)
                content = ElementTree.tostring(root, encoding="utf-8", xml_declaration=True)
            output.writestr(item, content)
    return cleaned.getvalue()


