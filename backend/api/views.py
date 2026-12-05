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


def _set_word_cell_background(cell, hex_color):
    if not hex_color:
        return
    tc_pr = cell._tc.get_or_add_tcPr()
    existing = tc_pr.find(qn("w:shd"))
    if existing is not None:
        tc_pr.remove(existing)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


def _get_word_cell_background(cell):
    try:
        tc_pr = cell._tc.tcPr
        if tc_pr is None:
            return None
        shd = tc_pr.find(qn("w:shd"))
        if shd is None:
            return None
        fill = _normalize_hex_color(shd.get(qn("w:fill")))
        if fill and fill != "FFFFFF":
            return f"#{fill.lower()}"
    except Exception:
        return None
    return None


def _set_word_run_font(run, font_name):
    if not font_name:
        return
    run.font.name = font_name
    r_pr = run._element.get_or_add_rPr()
    r_fonts = r_pr.get_or_add_rFonts()
    r_fonts.set(qn("w:ascii"), font_name)
    r_fonts.set(qn("w:hAnsi"), font_name)
    r_fonts.set(qn("w:eastAsia"), font_name)


def _get_word_run_font_name(run, paragraph=None):
    candidates = [
        getattr(getattr(run, "font", None), "name", None),
        getattr(getattr(getattr(run, "style", None), "font", None), "name", None),
        getattr(getattr(getattr(paragraph, "style", None), "font", None), "name", None),
    ]
    try:
        r_fonts = run._element.rPr.rFonts if run._element.rPr is not None else None
        if r_fonts is not None:
            candidates.extend([
                r_fonts.get(qn("w:ascii")),
                r_fonts.get(qn("w:hAnsi")),
                r_fonts.get(qn("w:cs")),
                r_fonts.get(qn("w:eastAsia")),
            ])
    except Exception:
        pass
    for candidate in candidates:
        if candidate:
            return str(candidate)
    return ""


def _apply_word_page_setup(document):
    if not document.sections:
        return
    section = document.sections[0]
    section.page_width = Mm(210)
    section.page_height = Mm(297)
    margin = Mm(25.4)
    section.top_margin = margin
    section.bottom_margin = margin
    section.left_margin = margin
    section.right_margin = margin


def _apply_word_defaults(document, font_name=None):
    base_font = font_name or "Calibri"
    try:
        style = document.styles["Normal"]
        style.font.name = base_font
        style.font.size = Pt(11)
        r_pr = style._element.get_or_add_rPr()
        r_fonts = r_pr.get_or_add_rFonts()
        r_fonts.set(qn("w:ascii"), base_font)
        r_fonts.set(qn("w:hAnsi"), base_font)
        r_fonts.set(qn("w:eastAsia"), base_font)
    except Exception:
        return


def _paragraph_has_page_break(paragraph):
    try:
        for br in paragraph._element.findall(".//w:br", paragraph._element.nsmap):
            if br.get(qn("w:type")) == "page":
                return True
    except Exception:
        return False
    return False


def _parse_text_align(style_value):
    if not style_value:
        return "left"
    for part in str(style_value).split(";"):
        if ":" not in part:
            continue
        key, value = part.split(":", 1)
        if key.strip().lower() == "text-align":
            return value.strip().lower()
    return "left"


def _get_style_value(style_value, key):
    if not style_value:
        return None
    for part in str(style_value).split(";"):
        if ":" not in part:
            continue
        name, value = part.split(":", 1)
        if name.strip().lower() == key:
            return value.strip().lower()
    return None


def _alignment_from_css(value):
    align = (value or "left").lower()
    if align == "center":
        return WD_ALIGN_PARAGRAPH.CENTER
    if align == "right":
        return WD_ALIGN_PARAGRAPH.RIGHT
    if align == "justify":
        return WD_ALIGN_PARAGRAPH.JUSTIFY
    return WD_ALIGN_PARAGRAPH.LEFT


def _alignment_to_css(value):
    if value == WD_ALIGN_PARAGRAPH.CENTER:
        return "center"
    if value == WD_ALIGN_PARAGRAPH.RIGHT:
        return "right"
    if value == WD_ALIGN_PARAGRAPH.JUSTIFY:
        return "justify"
    return "left"


def _get_raw_style_value(style_value, key):
    if not style_value:
        return None
    for part in str(style_value).split(";"):
        if ":" not in part:
            continue
        name, value = part.split(":", 1)
        if name.strip().lower() == key:
            return value.strip()
    return None


def _parse_font_size_pt(raw_value):
    if not raw_value:
        return None
    cleaned = str(raw_value).strip().lower()
    try:
        if cleaned.endswith("pt"):
            size = float(cleaned[:-2].strip())
        elif cleaned.endswith("px"):
            size = float(cleaned[:-2].strip()) * 0.75
        else:
            size = float(cleaned)
        if 1 <= size <= 400:
            return round(size, 1)
    except ValueError:
        return None
    return None


def _clean_font_family(raw_value):
    if not raw_value:
        return None
    primary = str(raw_value).split(",")[0].strip().strip("'\"")
    return primary or None


def _parse_css_color_hex(raw_value):
    if not raw_value:
        return None
    cleaned = str(raw_value).strip()
    hex_direct = _normalize_hex_color(cleaned)
    if hex_direct:
        return hex_direct
    if cleaned.startswith("#") and len(cleaned) == 4:
        expanded = "".join(ch * 2 for ch in cleaned[1:])
        return _normalize_hex_color(expanded)
    if cleaned.lower().startswith("rgb(") and cleaned.endswith(")"):
        parts = [p.strip() for p in cleaned[4:-1].split(",")]
        if len(parts) == 3:
            try:
                r, g, b = (max(0, min(255, int(float(p)))) for p in parts)
                return f"{r:02X}{g:02X}{b:02X}"
            except ValueError:
                return None
    return None


def _append_html_node(paragraph, node, style, font_name=None):
    if isinstance(node, NavigableString):
        text = str(node).replace("\xa0", " ")
        if not text:
            return
        run = paragraph.add_run(text)
        run.bold = style.get("bold", False)
        run.italic = style.get("italic", False)
        run.underline = style.get("underline", False)
        if style.get("strike"):
            run.font.strike = True
        if style.get("font_size_pt"):
            run.font.size = Pt(style["font_size_pt"])
        effective_font = style.get("font_name") or font_name
        if effective_font:
            _set_word_run_font(run, effective_font)
        return

    if not isinstance(node, Tag):
        return

    tag = node.name.lower()
    if tag == "br":
        paragraph.add_run().add_break()
        return

    next_style = dict(style)
    style_attr = node.get("style") if isinstance(node, Tag) else None
    if style_attr:
        weight = _get_style_value(style_attr, "font-weight")
        if weight and (weight == "bold" or (weight.isdigit() and int(weight) >= 600)):
            next_style["bold"] = True
        font_style = _get_style_value(style_attr, "font-style")
        if font_style == "italic":
            next_style["italic"] = True
        decoration = _get_style_value(style_attr, "text-decoration")
        if decoration:
            if "underline" in decoration:
                next_style["underline"] = True
            if "line-through" in decoration:
                next_style["strike"] = True
        parsed_size = _parse_font_size_pt(_get_style_value(style_attr, "font-size"))
        if parsed_size:
            next_style["font_size_pt"] = parsed_size
        parsed_family = _clean_font_family(_get_raw_style_value(style_attr, "font-family"))
        if parsed_family:
            next_style["font_name"] = parsed_family
    if tag == "font" and node.get("face"):
        parsed_face = _clean_font_family(node.get("face"))
        if parsed_face:
            next_style["font_name"] = parsed_face
    if tag in {"strong", "b"}:
        next_style["bold"] = True
    if tag in {"em", "i"}:
        next_style["italic"] = True
    if tag == "u":
        next_style["underline"] = True
    if tag in {"s", "strike", "del"}:
        next_style["strike"] = True

    for child in node.children:
        _append_html_node(paragraph, child, next_style, font_name)


def _node_has_page_break(node):
    if not isinstance(node, Tag):
        return False
    classes = node.get("class") or []
    if any(cls in classes for cls in ("word-page-break", "manual-page-break", "auto-page-break")):
        return True
    style = str(node.get("style") or "").lower()
    if "page-break-before" in style and "always" in style:
        return True
    if "break-before" in style and "page" in style:
        return True
    return False


def _html_to_word_document(html, font_name=None):
    document = Document()
    _apply_word_page_setup(document)
    _apply_word_defaults(document, font_name=font_name)
    soup = BeautifulSoup(html or "", "html.parser")
    container = soup.body or soup

    def add_paragraph_to(doc_container):
        if hasattr(doc_container, "paragraphs") and len(doc_container.paragraphs) == 1:
            p = doc_container.paragraphs[0]
            if not p.text and not p.runs and p._element.getprevious() is None:
                return p
        return doc_container.add_paragraph()

    def process_container(container_node, doc_container):
        nodes = [
            node
            for node in container_node.contents
            if not (isinstance(node, NavigableString) and not str(node).strip())
        ]

        if not nodes and hasattr(doc_container, "add_paragraph"):
            return

        heading_map = {"h1": "Heading 1", "h2": "Heading 2", "h3": "Heading 3"}

        for node in nodes:
            if isinstance(node, NavigableString):
                add_paragraph_to(doc_container).add_run(str(node).strip())
                continue

            if not isinstance(node, Tag):
                continue

            tag = node.name.lower()
            if tag == "br":
                add_paragraph_to(doc_container)
                continue

            if _node_has_page_break(node):
                paragraph = add_paragraph_to(doc_container)
                paragraph.add_run().add_break(WD_BREAK.PAGE)
                continue

            if tag == "table":
                rows = node.find_all("tr", recursive=False)
                if not rows:
                    tbody = node.find("tbody", recursive=False)
                    if tbody:
                        rows = tbody.find_all("tr", recursive=False)
                if not rows:
                    continue

                # Lay out row/column spans before creating the Word table so
                # imported DOCX merges survive a Word → HTML → Word round trip.
                occupied = set()
                placements = []
                num_cols = 0
                for row_idx, row_node in enumerate(rows):
                    col_idx = 0
                    for cell_node in row_node.find_all(["td", "th"], recursive=False):
                        while (row_idx, col_idx) in occupied and col_idx < 63:
                            col_idx += 1
                        if col_idx >= 63:
                            break
                        try:
                            col_span = max(1, min(63 - col_idx, int(cell_node.get("colspan", 1))))
                        except (TypeError, ValueError):
                            col_span = 1
                        try:
                            row_span = max(1, min(len(rows) - row_idx, int(cell_node.get("rowspan", 1))))
                        except (TypeError, ValueError):
                            row_span = 1
                        placements.append((row_idx, col_idx, row_span, col_span, cell_node))
                        for covered_row in range(row_idx, row_idx + row_span):
                            for covered_col in range(col_idx, col_idx + col_span):
                                occupied.add((covered_row, covered_col))
                        col_idx += col_span
                        num_cols = max(num_cols, col_idx)

                if not placements:
                    continue
                table = doc_container.add_table(rows=len(rows), cols=max(1, num_cols))
                table.style = "Table Grid"
                for row_idx, col_idx, row_span, col_span, cell_node in placements:
                    word_cell = table.cell(row_idx, col_idx)
                    if row_span > 1 or col_span > 1:
                        word_cell = word_cell.merge(table.cell(row_idx + row_span - 1, col_idx + col_span - 1))
                    cell_bg = _parse_css_color_hex(
                        _get_raw_style_value(cell_node.get("style"), "background-color") or cell_node.get("bgcolor")
                    )
                    if cell_bg:
                        _set_word_cell_background(word_cell, cell_bg)
                    process_container(cell_node, word_cell)
                continue

            if tag in {"ul", "ol"}:
                list_style = "List Number" if tag == "ol" else "List Bullet"
                for item in node.find_all("li", recursive=False):
                    paragraph = add_paragraph_to(doc_container)
                    paragraph.style = list_style
                    paragraph.alignment = _alignment_from_css(_parse_text_align(item.get("style")))
                    for child in item.children:
                        if isinstance(child, Tag) and child.name.lower() in {"ul", "ol"}:
                            process_container(child, doc_container)
                        else:
                            _append_html_node(paragraph, child, {"bold": False, "italic": False, "underline": False}, font_name)
                continue

            if tag in {"div", "span"} and node.find(["table", "p", "div", "h1", "h2", "h3"], recursive=False):
                process_container(node, doc_container)
                continue

            if tag in heading_map:
                paragraph = add_paragraph_to(doc_container)
                paragraph.style = heading_map[tag]
                paragraph.alignment = _alignment_from_css(_parse_text_align(node.get("style")))
                for child in node.children:
                    _append_html_node(paragraph, child, {"bold": False, "italic": False, "underline": False}, font_name)
                continue

            paragraph = add_paragraph_to(doc_container)
            paragraph.alignment = _alignment_from_css(_parse_text_align(node.get("style")))
            for child in node.children:
                _append_html_node(paragraph, child, {"bold": False, "italic": False, "underline": False}, font_name)

    if len(document.paragraphs) == 1 and not document.paragraphs[0].text:
        p = document.paragraphs[0]._element
        p.getparent().remove(p)

    process_container(container, document)
    return document


def _paragraph_to_html(paragraph):
    style_name = (paragraph.style.name or "").lower() if getattr(paragraph, "style", None) else ""
    tag = "p"
    if style_name.startswith("heading 1"):
        tag = "h1"
    elif style_name.startswith("heading 2"):
        tag = "h2"
    elif style_name.startswith("heading 3"):
        tag = "h3"

    list_tag = None
    if style_name.startswith("list bullet"):
        list_tag = "ul"
    elif style_name.startswith("list number"):
        list_tag = "ol"

    alignment = _alignment_to_css(paragraph.alignment)
    style_attr = ""
    if alignment and alignment != "left":
        style_attr = f' style="text-align:{alignment}"'

    runs_html = []
    for run in paragraph.runs:
        text = run.text
        if not text:
            continue
        segment = escape(text).replace("\n", "<br/>")
        if run.bold:
            segment = f"<strong>{segment}</strong>"
        if run.italic:
            segment = f"<em>{segment}</em>"
        if run.underline:
            segment = f"<u>{segment}</u>"
        if run.font and run.font.strike:
            segment = f"<s>{segment}</s>"
        styles = []
        font_name = _get_word_run_font_name(run, paragraph)
        if font_name:
            styles.append(f"font-family: {escape(font_name, quote=True)}")
        if run.font and run.font.size and run.font.size.pt:
            styles.append(f"font-size: {run.font.size.pt}pt")
        if styles:
            segment = f'<span style="{"; ".join(styles)};">{segment}</span>'
        runs_html.append(segment)

    content = "".join(runs_html) if runs_html else "&nbsp;"
    paragraph_html = f"<{tag}{style_attr}>{content}</{tag}>"
    if list_tag:
        return f"<{list_tag}><li>{content}</li></{list_tag}>"
    return paragraph_html


def _process_block_content(element, parent):
    """
    Recursively processes block-level content (paragraphs, tables, content controls)
    and returns a list of HTML strings.
    """
    from docx.oxml.text.paragraph import CT_P
    from docx.oxml.table import CT_Tbl
    from docx.text.paragraph import Paragraph
    from docx.table import Table

    html_blocks = []
    if not hasattr(element, 'iterchildren'):
        return html_blocks

    for child in element.iterchildren():
        if isinstance(child, CT_P):
            paragraph = Paragraph(child, parent)
            if _paragraph_has_page_break(paragraph):
                html_blocks.append('<div class="word-page-break manual-page-break"></div>')
                continue
            html_blocks.append(_paragraph_to_html(paragraph))
        elif isinstance(child, CT_Tbl):
            html_blocks.append(_table_to_html(Table(child, parent)))
        elif child.tag.endswith('}sdt'):
            sdt_content = child.find(qn('w:sdtContent'))
            if sdt_content is not None:
                html_blocks.extend(_process_block_content(sdt_content, parent))
    return html_blocks


def _table_to_html(table):
    from docx.oxml.text.paragraph import CT_P
    from docx.oxml.table import CT_Tbl
    from docx.text.paragraph import Paragraph
    from docx.table import Table

    html = ["<table border='1'>"]
    visited = {}
    
    for row_idx, row in enumerate(table.rows):
        html.append("<tr>")
        for col_idx, cell in enumerate(row.cells):
            if (row_idx, col_idx) in visited:
                continue
            
            colspan = 1
            while col_idx + colspan < len(row.cells) and row.cells[col_idx + colspan]._tc is cell._tc:
                colspan += 1
                
            rowspan = 1
            while row_idx + rowspan < len(table.rows) and table.rows[row_idx + rowspan].cells[col_idx]._tc is cell._tc:
                rowspan += 1
                
            for r in range(rowspan):
                for c in range(colspan):
                    visited[(row_idx + r, col_idx + c)] = True
            
            cell_html_blocks = _process_block_content(cell._tc, cell)
            content = "".join(cell_html_blocks) if cell_html_blocks else "&nbsp;"
            
            attrs = []
            if colspan > 1:
                attrs.append(f"colspan='{colspan}'")
            if rowspan > 1:
                attrs.append(f"rowspan='{rowspan}'")
            cell_bg = _get_word_cell_background(cell)
            if cell_bg:
                attrs.append(f"style='background-color:{cell_bg}'")
                
            attr_str = " " + " ".join(attrs) if attrs else ""
            html.append(f"<td{attr_str}>{content}</td>")
        html.append("</tr>")
    html.append("</table>")
    return "".join(html)


def _word_document_to_html(document):
    blocks = _process_block_content(document.element.body, document)
    return "".join(blocks)


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------

@api_view(["GET"])
def health_check(_request):
    return Response({"status": "ok"})


@api_view(["GET"])
def transliterate_text(request):
    text = request.query_params.get("text", "")
    transliterated = roman_to_nepali(text)
    suggestions = build_sentence_suggestions(text, transliterated)
    return Response(
        {"input": text, "result": transliterated, "suggestions": suggestions},
        status=status.HTTP_200_OK,
    )


@api_view(["GET"])
def translate_english_text(request):
    text = request.query_params.get("text", "")
    result, untranslated, translated_count = translate_english_to_nepali(text)
    suggestions = [result] if translated_count else []
    return Response(
        {
            "input": text,
            "result": result,
            "suggestions": suggestions,
            "untranslated": untranslated,
            "translatedCount": translated_count,
            "mode": "translate",
        },
        status=status.HTTP_200_OK,
    )


@api_view(["POST"])
def export_excel(request):
    cells_payload    = request.data.get("cells", [])
    merges           = request.data.get("merges", [])
    col_widths_raw   = request.data.get("colWidths", {})   # { "0": 20, ... } – Excel chars
    row_heights_raw  = request.data.get("rowHeights", {})  # { "0": 21, ... } – Excel points

    # Legacy fallback: flat rows list
    rows_legacy = request.data.get("rows", [])

    if (not isinstance(cells_payload, list) or not cells_payload) and \
       (not isinstance(rows_legacy, list) or not rows_legacy):
        return Response(
            {"detail": "cells or rows must be a non-empty list."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # -------------------------------------------------------------------
    # Normalise cells from the full-grid payload
    # -------------------------------------------------------------------
    normalized_cells = []
    if isinstance(cells_payload, list) and cells_payload:
        for cell in cells_payload:
            if not isinstance(cell, dict):
                continue
            try:
                row_index = int(cell.get("row"))
                col_index = int(cell.get("col"))
            except (TypeError, ValueError):
                continue
            if row_index < 0 or col_index < 0:
                continue

            # Text may be empty (blank cell that still needs a border)
            nepali_text = str(cell.get("nepali", cell.get("value", ""))).strip()
            style = cell.get("style", {})
            if not isinstance(style, dict):
                style = {}

            normalized_cells.append({
                "row":       row_index,
                "col":       col_index,
                "text":      nepali_text,          # may be ""
                "border":    style.get("borderWidth", "thin"),
                "align":     style.get("align", "left"),
                "bold":      bool(style.get("bold", False)),
                "italic":    bool(style.get("italic", False)),
                "underline": bool(style.get("underline", False)),
                "fontSize":  int(style.get("fontSize", 11)),
                "wrapText":  bool(style.get("wrapText", False)),
                "fontName":  style.get("fontName", "Mangal"),
                "backgroundColor": style.get("backgroundColor"),})

    # Legacy rows path (only used when cells_payload is empty)
    normalized_rows = []
    if not normalized_cells and isinstance(rows_legacy, list):
        for row in rows_legacy:
            if not isinstance(row, dict):
                continue
            nepali_text = str(row.get("nepali", "")).strip()
            if nepali_text:
                normalized_rows.append([nepali_text])

    if not normalized_cells and not normalized_rows:
        return Response(
            {"detail": "No valid rows were found in request body."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # -------------------------------------------------------------------
    # Build workbook
    # -------------------------------------------------------------------
    output   = BytesIO()
    workbook = Workbook()
    
    # Remove default properties to ensure a clean file
    workbook.properties.creator = ""
    workbook.properties.lastModifiedBy = ""
    workbook.properties.title = ""
    workbook.properties.subject = ""
    workbook.properties.description = ""
    
    sheet    = workbook.active
    sheet.title = "Sheet1"

    if normalized_cells:
        for c in normalized_cells:
            xl_cell = sheet.cell(
                row=c["row"] + 1,
                column=c["col"] + 1,
                # Pass None for empty text so Excel cell stays blank
                value=c["text"] if c["text"] else None,
            )

            # --- Font ---
            underline_style = "single" if c["underline"] else None
            xl_cell.font = Font(
                name=c["fontName"],
                size=c["fontSize"],
                bold=c["bold"],
                italic=c["italic"],
                underline=underline_style,
            )

            # --- Border ---
            border_obj = _build_border(c["border"])
            xl_cell.border = border_obj if border_obj is not None else _no_border()

            # --- Alignment ---
            h_align = c["align"] if c["align"] in {"left", "center", "right"} else "left"
            xl_cell.alignment = Alignment(
                horizontal=h_align,
                vertical="center",
                wrap_text=c["wrapText"],
            )

            # --- Fill (Background Color) ---
            bg_color = c.get("backgroundColor")
            if bg_color:
                hex_color = str(bg_color).replace("#", "").upper()
                if len(hex_color) == 6:
                    hex_color = "FF" + hex_color
                xl_cell.fill = PatternFill(patternType="solid", fgColor=hex_color)
    else:
        for row in normalized_rows:
            sheet.append(row)

    # The editor evaluates its limited arithmetic expressions before export.
    # Preserve any remaining leading '=' as literal text so Excel never runs
    # formulas embedded in user content when the workbook is opened.
    for worksheet_row in sheet.iter_rows():
        for xl_cell in worksheet_row:
            if isinstance(xl_cell.value, str) and xl_cell.value.startswith("="):
                xl_cell.data_type = "s"

    # -------------------------------------------------------------------
    # Merged ranges
    # (Must be applied AFTER writing cells so openpyxl doesn't wipe them)
    # -------------------------------------------------------------------
    if isinstance(merges, list):
        for merge in merges:
            if not isinstance(merge, dict):
                continue
            try:
                start_row = int(merge.get("startRow")) + 1
                end_row   = int(merge.get("endRow"))   + 1
                start_col = int(merge.get("startCol")) + 1
                end_col   = int(merge.get("endCol"))   + 1
            except (TypeError, ValueError):
                continue
            if start_row <= 0 or start_col <= 0 or end_row < start_row or end_col < start_col:
                continue

            sheet.merge_cells(
                start_row=start_row,
                start_column=start_col,
                end_row=end_row,
                end_column=end_col,
            )

            # Re-apply alignment and borders to perfectly match the UI
            tl = sheet.cell(row=start_row, column=start_col)
            existing = tl.alignment
            tl.alignment = Alignment(
                horizontal=existing.horizontal or "left",
                vertical="center",
                wrap_text=True,
            )

            # OpenPyXL requires borders to be applied to ALL cells in a merged range 
            # otherwise the right/bottom borders of the merge will be missing!
            if tl.border or tl.fill:
                for r in range(start_row, end_row + 1):
                    for c in range(start_col, end_col + 1):
                        cell = sheet.cell(row=r, column=c)
                        if tl.border:
                            cell.border = copy(tl.border)
                        if tl.fill:
                            cell.fill = copy(tl.fill)

    # -------------------------------------------------------------------
    # Column widths  (Excel character units)
    # -------------------------------------------------------------------
    if isinstance(col_widths_raw, dict):
        for col_str, width in col_widths_raw.items():
            try:
                col_idx    = int(col_str) + 1          # openpyxl is 1-based
                col_letter = get_column_letter(col_idx)
                sheet.column_dimensions[col_letter].width = float(width)
            except (TypeError, ValueError):
                continue

    # -------------------------------------------------------------------
    # Row heights  (Excel point units)
    # -------------------------------------------------------------------
    if isinstance(row_heights_raw, dict):
        for row_str, height in row_heights_raw.items():
            try:
                row_idx = int(row_str) + 1             # openpyxl is 1-based
                sheet.row_dimensions[row_idx].height = float(height)
            except (TypeError, ValueError):
                continue

    # -------------------------------------------------------------------
    # Save & respond
    # -------------------------------------------------------------------
    workbook.save(output)
    output.seek(0)

    filename = "nepali_translations.xlsx"

    response = HttpResponse(
        _strip_excel_creation_timestamps(output.getvalue()),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["POST"])
@parser_classes([MultiPartParser, FormParser])
def import_excel(request):
    uploaded_file = request.FILES.get("file")
    if not uploaded_file:
        return Response({"detail": "Choose an .xlsx workbook to import."}, status=status.HTTP_400_BAD_REQUEST)
    if not uploaded_file.name.lower().endswith(".xlsx"):
        return Response({"detail": "Only .xlsx workbooks are supported. Save legacy .xls files as .xlsx first."}, status=status.HTTP_400_BAD_REQUEST)
    if uploaded_file.size > 12 * 1024 * 1024:
        return Response({"detail": "The workbook is larger than the 12 MB import limit."}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    file_bytes = uploaded_file.read()
    try:
        with ZipFile(BytesIO(file_bytes)) as archive:
            workbook_parts = set(archive.namelist())
            expanded_size = sum(part.file_size for part in archive.infolist())
            if "[Content_Types].xml" not in workbook_parts or "xl/workbook.xml" not in workbook_parts:
                raise ValueError("Missing XLSX workbook parts")
            if expanded_size > 64 * 1024 * 1024:
                return Response({"detail": "The uncompressed workbook is larger than the 64 MB safety limit."}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        workbook = load_workbook(BytesIO(file_bytes), data_only=True, read_only=False)
    except Exception:
        return Response({"detail": "This file could not be read as an Excel workbook. Check the file and try again."}, status=status.HTTP_400_BAD_REQUEST)

    if not workbook.worksheets:
        return Response({"detail": "This workbook has no readable worksheet."}, status=status.HTTP_400_BAD_REQUEST)

    sheet = workbook.worksheets[0]
    max_row = max(sheet.max_row, 1)
    max_col = max(sheet.max_column, 1)
    if max_row * max_col > 250_000:
        return Response({"detail": "This worksheet is too large to import (maximum 250,000 cells)."}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    def color_hex(color):
        if not color or color.type != "rgb" or not isinstance(color.rgb, str):
            return None
        return f"#{color.rgb[-6:].lower()}"

    def border_width(cell):
        styles = [
            getattr(cell.border, side).style
            for side in ("left", "right", "top", "bottom")
            if getattr(cell.border, side) and getattr(cell.border, side).style
        ]
        if "thick" in styles:
            return "thick"
        if any(style.startswith("medium") or style == "double" for style in styles):
            return "medium"
        return "thin" if styles else "none"

    cells = []
    for row in sheet.iter_rows(min_row=1, max_row=max_row, min_col=1, max_col=max_col):
        for cell in row:
            value = cell.value
            if value is not None and not isinstance(value, (str, int, float, bool)):
                value = value.isoformat() if hasattr(value, "isoformat") else str(value)
            style = None
            if cell.has_style:
                fill = color_hex(cell.fill.fgColor) if cell.fill.fill_type == "solid" else None
                style = {
                    "bold": bool(cell.font.bold),
                    "italic": bool(cell.font.italic),
                    "underline": bool(cell.font.underline),
                    "heading": "h1" if cell.font.sz and cell.font.sz >= 18 else "h2" if cell.font.sz and cell.font.sz >= 15 else "h3" if cell.font.sz and cell.font.sz >= 13 else "normal",
                    "align": cell.alignment.horizontal if cell.alignment.horizontal in {"center", "right"} else "left",
                    "borderWidth": border_width(cell),
                    "backgroundColor": fill,
                }
            if value is not None or style:
                cells.append({"row": cell.row - 1, "col": cell.column - 1, "value": value, "style": style})

    merges = []
    for merged_range in sheet.merged_cells.ranges:
        min_col, min_row, max_col, max_row = merged_range.bounds
        merges.append({"startRow": min_row - 1, "endRow": max_row - 1, "startCol": min_col - 1, "endCol": max_col - 1})

    col_widths = {
        column_index_from_string(letter) - 1: round(dimension.width * 7.59)
        for letter, dimension in sheet.column_dimensions.items()
        if dimension.customWidth and dimension.width
    }

    return Response({
        "cells": cells,
        "merges": merges,
        "rowCount": max_row,
        "colCount": max_col,
        "colWidths": col_widths,
    })


@api_view(["POST"])
def export_word(request):
    cells_payload = request.data.get("cells", [])
    merges = request.data.get("merges", [])

    # Legacy fallback: flat rows list
    rows_legacy = request.data.get("rows", [])

    if (not isinstance(cells_payload, list) or not cells_payload) and \
       (not isinstance(rows_legacy, list) or not rows_legacy):
        return Response(
            {"detail": "cells or rows must be a non-empty list."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    normalized_cells = []
    if isinstance(cells_payload, list) and cells_payload:
        for cell in cells_payload:
            if not isinstance(cell, dict):
                continue
            try:
                row_index = int(cell.get("row"))
                col_index = int(cell.get("col"))
            except (TypeError, ValueError):
                continue
            if row_index < 0 or col_index < 0:
                continue

            nepali_text = str(cell.get("nepali", cell.get("value", ""))).strip()
            style = cell.get("style", {})
            if not isinstance(style, dict):
                style = {}

            normalized_cells.append({
                "row": row_index,
                "col": col_index,
                "text": nepali_text,
                "align": style.get("align", "left"),
                "bold": bool(style.get("bold", False)),
                "italic": bool(style.get("italic", False)),
                "underline": bool(style.get("underline", False)),
                "fontSize": int(style.get("fontSize", 11)),
                "fontName": style.get("fontName", "Mangal"),
                "backgroundColor": style.get("backgroundColor"),
            })

    normalized_rows = []
    if not normalized_cells and isinstance(rows_legacy, list):
        for row in rows_legacy:
            if not isinstance(row, dict):
                continue
            nepali_text = str(row.get("nepali", "")).strip()
            if nepali_text:
                normalized_rows.append([nepali_text])

    if not normalized_cells and not normalized_rows:
        return Response(
            {"detail": "No valid rows were found in request body."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    output = BytesIO()
    document = Document()
    _apply_word_page_setup(document)
    _apply_word_defaults(document)

    if normalized_cells:
        max_row = max(cell["row"] for cell in normalized_cells)
        max_col = max(cell["col"] for cell in normalized_cells)

        merge_ranges = []
        if isinstance(merges, list):
            for merge in merges:
                if not isinstance(merge, dict):
                    continue
                try:
                    start_row = int(merge.get("startRow"))
                    end_row = int(merge.get("endRow"))
                    start_col = int(merge.get("startCol"))
                    end_col = int(merge.get("endCol"))
                except (TypeError, ValueError):
                    continue
                if start_row < 0 or start_col < 0 or end_row < start_row or end_col < start_col:
                    continue
                merge_ranges.append((start_row, start_col, end_row, end_col))
                max_row = max(max_row, end_row)
                max_col = max(max_col, end_col)

        table = document.add_table(rows=max_row + 1, cols=max_col + 1)
        table.style = "Table Grid"

        covered_set = set()
        for start_row, start_col, end_row, end_col in merge_ranges:
            for r in range(start_row, end_row + 1):
                for c in range(start_col, end_col + 1):
                    if r != start_row or c != start_col:
                        covered_set.add((r, c))

        align_map = {
            "left": WD_ALIGN_PARAGRAPH.LEFT,
            "center": WD_ALIGN_PARAGRAPH.CENTER,
            "right": WD_ALIGN_PARAGRAPH.RIGHT,
        }

        for cell in normalized_cells:
            row = cell["row"]
            col = cell["col"]
            if (row, col) in covered_set:
                continue

            word_cell = table.cell(row, col)
            word_cell.text = ""
            word_cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER

            paragraph = word_cell.paragraphs[0] if word_cell.paragraphs else word_cell.add_paragraph()
            paragraph.alignment = align_map.get(cell.get("align"), WD_ALIGN_PARAGRAPH.LEFT)

            if cell["text"]:
                run = paragraph.add_run(cell["text"])
                run.bold = cell["bold"]
                run.italic = cell["italic"]
                run.underline = cell["underline"]
                run.font.size = Pt(cell["fontSize"])
                _set_word_run_font(run, cell["fontName"])

            hex_color = _normalize_hex_color(cell.get("backgroundColor"))
            if hex_color:
                _set_word_cell_background(word_cell, hex_color)

        for start_row, start_col, end_row, end_col in merge_ranges:
            if start_row > max_row or start_col > max_col:
                continue
            table.cell(start_row, start_col).merge(table.cell(end_row, end_col))
    else:
        table = document.add_table(rows=len(normalized_rows), cols=1)
        table.style = "Table Grid"
        for idx, row in enumerate(normalized_rows):
            table.cell(idx, 0).text = row[0]

    document.save(output)
    output.seek(0)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"nepali_translations_{timestamp}.docx"

    response = HttpResponse(
        output.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["POST"])
def export_word_doc(request):
    html = request.data.get("html", "")
    font_name = request.data.get("fontName") or None
    if not isinstance(html, str) or not html.strip():
        return Response(
            {"detail": "html must be a non-empty string."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    output = BytesIO()
    document = _html_to_word_document(html, font_name=font_name)
    document.save(output)
    output.seek(0)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    filename = f"nepali_translations_{timestamp}.docx"

    response = HttpResponse(
        output.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["POST"])
def import_word(request):
    file = request.FILES.get("file")
    if not file:
        return Response(
            {"detail": "file is required."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    if not file.name.lower().endswith(".docx"):
        return Response(
            {"detail": "Only .docx documents are supported."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    if file.size > 12 * 1024 * 1024:
        return Response(
            {"detail": "The document is larger than the 12 MB import limit."},
            status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        )

    try:
        file_bytes = file.read()
        with ZipFile(BytesIO(file_bytes)) as archive:
            parts = archive.infolist()
            part_names = {part.filename for part in parts}
            if "[Content_Types].xml" not in part_names or "word/document.xml" not in part_names:
                raise ValueError("Missing DOCX document parts")
            if len(parts) > 10_000:
                return Response(
                    {"detail": "The document contains too many internal files."},
                    status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                )
            if sum(part.file_size for part in parts) > 64 * 1024 * 1024:
                return Response(
                    {"detail": "The uncompressed document is larger than the 64 MB safety limit."},
                    status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                )
        document = Document(BytesIO(file_bytes))
        html = _word_document_to_html(document)
    except Exception:
        return Response(
            {"detail": "Unable to read Word document. It may be corrupt or in an unsupported format."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    return Response({"html": html}, status=status.HTTP_200_OK)
