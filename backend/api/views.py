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
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_color)
    tc_pr.append(shd)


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


def _append_html_node(paragraph, node, style, font_name=None):
    if isinstance(node, NavigableString):
        text = str(node).replace("\xa0", " ")
        if not text:
            return
        run = paragraph.add_run(text)
        run.bold = style.get("bold", False)
        run.italic = style.get("italic", False)
        run.underline = style.get("underline", False)
        if font_name:
            _set_word_run_font(run, font_name)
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
        if decoration and "underline" in decoration:
            next_style["underline"] = True
    if tag in {"strong", "b"}:
        next_style["bold"] = True
    if tag in {"em", "i"}:
        next_style["italic"] = True
    if tag == "u":
        next_style["underline"] = True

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


