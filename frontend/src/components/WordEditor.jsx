import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as preetiUnicode from "preeti-unicode";

import { exportWordDoc, importWordDoc, translateEnglishText, transliterateText } from "../services/api";
import { downloadBlobFile } from "../utils/download";
import LanguageModeControl from "./LanguageModeControl";

/* =====================================================================
   CONSTANTS
   ===================================================================== */
const MAX_SUGGESTIONS = 5;
const A4_WIDTH_PX     = 794;
const A4_HEIGHT_PX    = 1123;
const A4_MARGIN_PX    = 96;
// The visual gap between two pages (just the gray strip, not the white margins):
const PAGE_GAP_STRIP  = 32;
// Full page-break div height = bottom-margin + gray-gap + top-margin:
const PAGE_BREAK_H    = A4_MARGIN_PX + PAGE_GAP_STRIP + A4_MARGIN_PX; // = 224px
// Content height per page (excludes both margins, because the first page's
// top margin comes from the paper's padding-top, and every subsequent page's
// top margin is baked into the page-break div):
const A4_CONTENT_H    = A4_HEIGHT_PX - A4_MARGIN_PX * 2; // = 931px
// Used only for page-number estimation when there are no explicit break nodes:
const PAGE_STEP_PX    = A4_CONTENT_H + PAGE_BREAK_H;     // = 1155px

const FONT_FAMILIES = [
  { label: "Calibri",               value: "Calibri, Carlito, sans-serif" },
  { label: "Times New Roman",       value: "'Times New Roman', Times, serif" },
  { label: "Arial",                 value: "Arial, Helvetica, sans-serif" },
  { label: "Noto Serif Devanagari", value: "'Noto Serif Devanagari', serif" },
  { label: "Carlito",               value: "Carlito, sans-serif" },
  { label: "Georgia",               value: "Georgia, serif" },
  { label: "Courier New",           value: "'Courier New', Courier, monospace" },
];

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const WORD_DRAFT_KEY = "lipiai.wordDraft.v1";

function serializeWordDraft(editor) {
  if (!editor) return "";
  const clone = editor.cloneNode(true);
  clone.querySelectorAll(".auto-page-break,.page-tail,.table-col-resizer,.table-row-resizer,.table-corner-select")
    .forEach((node) => node.remove());
  clone.querySelectorAll("[data-table-select-all],[data-col-resize],[data-row-resize]")
    .forEach((node) => {
      node.removeAttribute("data-table-select-all");
      node.removeAttribute("data-col-resize");
      node.removeAttribute("data-row-resize");
    });
  return clone.innerHTML;
}

function saveWordDraft(editor, importedFile, fontFamily) {
  const html = serializeWordDraft(editor);
  if (!html.trim()) return;
  localStorage.setItem(WORD_DRAFT_KEY, JSON.stringify({
    version: 1,
    savedAt: new Date().toISOString(),
    html,
    importedFile: importedFile || "",
    fontFamily: fontFamily || FONT_FAMILIES[0].value,
  }));
}

/* =====================================================================
   PREETI CONVERTER
   ===================================================================== */
function getPreetiConverter() {
  if (preetiUnicode && typeof preetiUnicode.unicodeToPreeti === "function") return preetiUnicode;
  if (preetiUnicode?.default && typeof preetiUnicode.default.unicodeToPreeti === "function") return preetiUnicode.default;
  const ctor = preetiUnicode.fontConvertor || preetiUnicode.default || preetiUnicode;
  if (typeof ctor === "function") {
    try { return new ctor(); } catch (_) { /* ignore */ }
  }
  return preetiUnicode;
}

function convertUnicodeToPreeti(value, converter) {
  if (!converter) return value;
  let input = String(value ?? "");
  input = input.replace(/\u093E\u0947/g, "\u094B").replace(/\u093E\u0948/g, "\u094C")
               .replace(/\u0947\u093E/g, "\u094B").replace(/\u0948\u093E/g, "\u094C");
  if (typeof converter.unicodeToPreeti === "function") return converter.unicodeToPreeti(input);
  if (typeof converter.convertToPreeti === "function")  return converter.convertToPreeti(input);
  return input;
}

function convertPreetiToUnicode(value, converter) {
  if (!converter) return value;
  const input = String(value ?? "");
  if (/[\u0900-\u097F]/.test(input)) return input;
  let output = input;
  const originalLog = console.log;
  try {
    console.log = () => {};
    if (typeof converter.preetiToUnicode === "function") output = converter.preetiToUnicode(input);
    else if (typeof converter.convertToUnicode === "function") output = converter.convertToUnicode(input);
  } finally {
    console.log = originalLog;
  }
  output = output
    .replace(/\u093E\u0947/g, "\u094B")
    .replace(/\u093E\u0948/g, "\u094C")
    .replace(/\u0947\u093E/g, "\u094B")
    .replace(/\u0948\u093E/g, "\u094C");
  return /[\u0900-\u097F]/.test(output) ? output : input;
}

function transformHtmlText(html, transform) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html || "", "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) { node.nodeValue = transform(node.nodeValue); node = walker.nextNode(); }
  return doc.body.innerHTML;
}

/* =====================================================================
   DOM / CARET HELPERS
   ===================================================================== */
function getCaretRangeFromPoint(x, y) {
  if (typeof document.caretRangeFromPoint === "function") return document.caretRangeFromPoint(x, y);
  if (typeof document.caretPositionFromPoint === "function") {
    const pos = document.caretPositionFromPoint(x, y);
    if (!pos) return null;
    const r = document.createRange(); r.setStart(pos.offsetNode, pos.offset); r.collapse(true); return r;
  }
  return null;
}

function setPageBreakFill(el, fillHeight = 0) {
  if (!el) return;
  const fill = Math.max(0, Math.round(fillHeight));
  el.style.setProperty("--break-fill", `${fill}px`);
}

function createPageBreakNode({ auto = true, pageNumber = null, fillHeight = 0 } = {}) {
  const el = document.createElement("div");
  el.className = ["word-page-break", auto ? "auto-page-break" : ""].filter(Boolean).join(" ");
  el.style.pageBreakBefore = "always";
  el.style.breakBefore = "page";
  el.contentEditable = "false";
  setPageBreakFill(el, fillHeight);
  if (pageNumber) el.dataset.pageLabel = `— Page ${pageNumber} —`;
  return el;
}

function ensurePageAnchorAfter(node) {
  if (!node || !node.parentNode) return null;
  const next = node.nextSibling;
  if (next && next.nodeType === Node.ELEMENT_NODE) return next;
  const spacer = document.createElement("p");
  spacer.className = "page-anchor";
  spacer.innerHTML = "<br/>";
  node.parentNode.appendChild(spacer);
  return spacer;
}

function isRomanQuery(value) {
  const t = String(value || "").trim();
  if (!t || /[^\x00-\x7F]/.test(t)) return false;
  return /[A-Za-z]/.test(t);
}

function extractLastWord(value) {
  const t = String(value || "").trim();
  return t ? (t.split(/\s+/).at(-1) || "") : "";
}

function isDevanagari(value) { return /[\u0900-\u097F]/.test(String(value || "")); }

function findTextNode(node, preferLast = false) {
  if (!node) return null;
  if (node.nodeType === Node.TEXT_NODE) return node;
  const children = preferLast ? [...node.childNodes].reverse() : [...(node.childNodes || [])];
  for (const c of children) { const f = findTextNode(c, preferLast); if (f) return f; }
  return null;
}

function resolveTextNode(container, offset) {
  if (!container) return null;
  if (container.nodeType === Node.TEXT_NODE) return { node: container, offset };
  const child = container.childNodes?.[offset - 1] || container.childNodes?.[offset];
  const fromChild = findTextNode(child, true);
  if (fromChild) return { node: fromChild, offset: fromChild.textContent?.length || 0 };
  const fromPrev = findTextNode(container.previousSibling, true);
  if (fromPrev) return { node: fromPrev, offset: fromPrev.textContent?.length || 0 };
  return null;
}

function getPrevTextNode(root, node) {
  if (!root || !node) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let prev = null; let cur = walker.nextNode();
  while (cur) { if (cur === node) return prev; prev = cur; cur = walker.nextNode(); }
  return null;
}

function readRomanWordBeforeCaret(root, range) {
  const resolved = resolveTextNode(range.startContainer, range.startOffset);
  if (!resolved?.node) return "";
  let node = resolved.node; let index = resolved.offset - 1; const chars = []; const wc = /[A-Za-z0-9]/;
  while (node) {
    const text = node.textContent || "";
    for (let i = index; i >= 0; i--) { if (wc.test(text[i])) chars.push(text[i]); else return chars.reverse().join(""); }
    node = getPrevTextNode(root, node);
    if (!node) break;
    index = (node.textContent || "").length - 1;
  }
  return chars.reverse().join("");
}

function deleteCharsBeforeCaret(root, count) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || count <= 0) return false;
  const resolved = resolveTextNode(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
  if (!resolved?.node) return false;
  let remaining = count; let node = resolved.node; let offset = resolved.offset;
  let startNode = resolved.node; let startOffset = resolved.offset;
  const endNode = resolved.node; const endOffset = resolved.offset;
  while (node && remaining > 0) {
    const take = Math.min(remaining, offset); offset -= take; remaining -= take;
    startNode = node; startOffset = offset;
    if (remaining === 0) break;
    node = getPrevTextNode(root, node);
    if (!node) break;
    offset = (node.textContent || "").length;
  }
  const del = document.createRange(); del.setStart(startNode, startOffset); del.setEnd(endNode, endOffset); del.deleteContents();
  const next = document.createRange(); next.setStart(startNode, startOffset); next.collapse(true);
  sel.removeAllRanges(); sel.addRange(next);
  return true;
}

/* =====================================================================
   TABLE HELPERS
   ===================================================================== */

/**
 * normalizeImportedHtml
 *
 * Aggressively cleans HTML that came from the docx→html converter so that
 * everything fits inside the 602px content column of an A4 page.
 *
 * Key operations:
 *  1. Convert Preeti font-family text (legacy Nepali encoding) to Unicode
 *  2. Remove every fixed pixel / pt / cm / mm width from ALL elements so
 *     the browser can reflow content freely
 *  3. Remove col/colgroup width overrides that docx converters inject
 *  4. Remove absolute / fixed positioning (converted to relative)
 *  5. Make every table responsive: width:100%, table-layout:fixed
 *  6. Reset all cell widths / min-widths so columns share space evenly
 *  7. Constrain images to 100%
 *  8. Remove phantom empty columns at the right edge of tables
 */
function normalizeImportedHtml(rawHtml, converter = null) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml || "", "text/html");
  const shouldConvertPreeti = Boolean(converter);

  function stripFixedDimensions(el) {
    const s = el.style;
    if (!s) return;
    ["width", "min-width", "max-width"].forEach((p) => {
      const v = s.getPropertyValue(p);
      if (/\d+(px|pt|cm|mm|in|pc)/i.test(v)) s.removeProperty(p);
    });
    ["height", "min-height", "max-height"].forEach((p) => {
      const v = s.getPropertyValue(p);
      if (/\d+(px|pt|cm|mm|in|pc)/i.test(v)) s.removeProperty(p);
    });
  }

  doc.querySelectorAll("*").forEach((el) => {
    const s = el.getAttribute("style") || "";
    const alreadyConverted = el.parentElement?.closest?.("[data-preeti-converted='1']");
    if (shouldConvertPreeti && !alreadyConverted && /font-family\s*:\s*[^;]*preeti/i.test(s)) {
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        node.nodeValue = convertPreetiToUnicode(node.nodeValue, converter);
        node = walker.nextNode();
      }
      el.setAttribute("data-preeti-converted", "1");
      const cleaned = s
        .replace(/font-family\s*:\s*[^;]+;?/gi, "")
        .replace(/\s{2,}/g, " ")
        .trim();
      if (cleaned) el.setAttribute("style", cleaned);
      else el.removeAttribute("style");
    }

    if (shouldConvertPreeti && !alreadyConverted && /preeti/i.test(el.getAttribute("face") || "")) {
      const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        node.nodeValue = convertPreetiToUnicode(node.nodeValue, converter);
        node = walker.nextNode();
      }
      el.setAttribute("data-preeti-converted", "1");
      el.removeAttribute("face");
    }

    stripFixedDimensions(el);
    const pos = el.style.position;
    if (pos === "absolute" || pos === "fixed") {
      el.style.position = "relative";
      el.style.left  = "";
      el.style.right  = "";
      el.style.top    = "";
      el.style.bottom = "";
    }

    if (el.tagName === "IMG") {
      el.removeAttribute("width");
      el.removeAttribute("height");
      el.style.maxWidth = "100%";
      el.style.width = "auto";
      el.style.height = "auto";
      el.style.display = "block";
    }
  });

  doc.querySelectorAll("[data-preeti-converted]").forEach((el) => el.removeAttribute("data-preeti-converted"));

  doc.querySelectorAll("table").forEach((table) => {
    table.removeAttribute("width");
    table.style.borderCollapse = "collapse";
    table.style.width          = "100%";
    table.style.maxWidth       = "100%";
    table.style.tableLayout    = "fixed";
    table.style.removeProperty("min-width");

    // Remove colgroup / col width overrides (a major cause of overflow)
    table.querySelectorAll("col,colgroup").forEach((c) => {
      c.removeAttribute("width");
      c.removeAttribute("style");
      if (c.tagName === "COL") { c.style.width = "auto"; }
    });

    Array.from(table.rows).forEach((row) => {
      row.removeAttribute("height");

      Array.from(row.cells).forEach((cell) => {
        cell.removeAttribute("width");
        cell.removeAttribute("height");
        cell.style.wordBreak    = "break-word";
        cell.style.overflowWrap = "break-word";
        cell.style.whiteSpace   = "normal";
        cell.style.verticalAlign = cell.style.verticalAlign || "top";
        if (!cell.style.padding)  cell.style.padding = "5px 9px";
        if (!cell.style.border)   cell.style.border  = "1px solid #c4cdd6";
      });
    });
  });

  doc.querySelectorAll("div,span").forEach((el) => {
    if (
      !el.children.length &&
      !(el.textContent || "").trim() &&
      el.getAttribute("style") &&
      /width\s*:\s*0/i.test(el.getAttribute("style"))
    ) el.remove();
  });

  return doc.body.innerHTML;
}

function getCellIndexInRow(cell) {
  return Array.from(cell.parentElement?.cells || []).indexOf(cell);
}

function clearTableSelection(table) {
  table.querySelectorAll(".table-col-selected,.table-row-selected,.table-all-selected")
    .forEach((c) => c.classList.remove("table-col-selected", "table-row-selected", "table-all-selected"));
}

function clearAllTableSelections(root) {
  root?.querySelectorAll("table").forEach(clearTableSelection);
}

function getActiveCellFromSel() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const a = sel.anchorNode;
  if (!a) return null;
  const el = a.nodeType === Node.ELEMENT_NODE ? a : a.parentElement;
  return el?.closest("td,th") || null;
}

function placeCaretAtStart(el) {
  const sel = window.getSelection();
  if (!sel || !el) return;
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(true);
  sel.removeAllRanges(); sel.addRange(r);
}

function placeCaretAtEnd(el) {
  const sel = window.getSelection();
  if (!sel || !el) return;
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
  sel.removeAllRanges(); sel.addRange(r);
}

function clearCellKeepControls(cell) {
  const pres = Array.from(cell.querySelectorAll(".table-col-resizer,.table-row-resizer,.table-corner-select"));
  cell.innerHTML = ""; cell.appendChild(document.createTextNode("\u00a0"));
  pres.forEach((n) => cell.appendChild(n));
}

function closestEditableBlock(node, root) {
  const start = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const block = start?.closest?.("li,p,div,h1,h2,h3,h4,h5,h6,blockquote,td,th");
  if (!block || block === root || !root?.contains(block) || block.classList?.contains("word-page-break")) return null;
  return block;
}

function getSelectedBlocks(root) {
  const sel = window.getSelection();
  if (!root || !sel || sel.rangeCount === 0) return [];
  const range = sel.getRangeAt(0);
  if (range.collapsed) {
    const block = closestEditableBlock(range.startContainer, root);
    return block ? [block] : [];
  }
  const blocks = [];
  root.querySelectorAll("li,p,div,h1,h2,h3,h4,h5,h6,blockquote,td,th").forEach((block) => {
    if (block.classList?.contains("word-page-break")) return;
    if (range.intersectsNode(block)) blocks.push(block);
  });
  if (blocks.length > 0) return blocks;
  const block = closestEditableBlock(range.startContainer, root);
  return block ? [block] : [];
}

function ensureEditableParagraph(root) {
  if (!root) return null;
  const sel = window.getSelection();
  if (sel?.rangeCount) {
    const block = closestEditableBlock(sel.getRangeAt(0).startContainer, root);
    if (block) return block;
  }
  const p = document.createElement("p");
  p.innerHTML = "<br/>";
  root.appendChild(p);
  placeCaretAtStart(p);
  return p;
}

function replaceBlockWithListItem(block, ordered = false) {
  if (!block || block.closest("li")) return null;
  const list = document.createElement(ordered ? "ol" : "ul");
  const item = document.createElement("li");
  item.innerHTML = block.innerHTML && block.innerHTML !== "<br>" ? block.innerHTML : "<br/>";
  list.appendChild(item);
  block.replaceWith(list);
  placeCaretAtEnd(item);
  return list;
}

function unwrapListItem(item) {
  if (!item) return null;
  const list = item.parentElement;
  const p = document.createElement("p");
  p.innerHTML = item.innerHTML || "<br/>";
  list.parentNode.insertBefore(p, list);
  item.remove();
  if (!list.children.length) list.remove();
  placeCaretAtEnd(p);
  return p;
}

function clampParagraphMargins(block) {
  if (!block) return;
  const left = parseFloat(block.style.marginLeft || "0") || 0;
  const right = parseFloat(block.style.marginRight || "0") || 0;
  const maxSingleMargin = 288;
  const maxCombinedMargin = 520;
  let nextLeft = Math.min(Math.max(0, left), maxSingleMargin);
  let nextRight = Math.min(Math.max(0, right), maxSingleMargin);
  const combined = nextLeft + nextRight;
  if (combined > maxCombinedMargin) {
    const scale = maxCombinedMargin / combined;
    nextLeft = Math.round(nextLeft * scale);
    nextRight = Math.round(nextRight * scale);
  }
  block.style.marginLeft = nextLeft ? `${nextLeft}px` : "";
  block.style.marginRight = nextRight ? `${nextRight}px` : "";
}

function normalizeEditableMargins(root) {
  if (!root) return;
  root.querySelectorAll("p,div,h1,h2,h3,h4,h5,h6,blockquote,li").forEach(clampParagraphMargins);
}

function selectionBelongsTo(root) {
  const sel = window.getSelection();
  if (!root || !sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  return root.contains(range.commonAncestorContainer);
}

function selectionHtmlAndText(root) {
  const sel = window.getSelection();
  if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed || !selectionBelongsTo(root)) return null;
  const range = sel.getRangeAt(0).cloneRange();
  const wrap = document.createElement("div");
  wrap.appendChild(range.cloneContents());
  return { html: wrap.innerHTML, text: sel.toString(), range };
}

/* =====================================================================
   TABLE GRID PICKER — MS-Word-style hover grid
   ===================================================================== */
function TableGridPicker({ onInsert }) {
  const [hovered, setHovered] = useState({ rows: 0, cols: 0 });
  const GRID = 10;

  return (
    <div className="table-grid-picker">
      <div className="tgp-label">
        {hovered.rows > 0
          ? `${hovered.rows} × ${hovered.cols} Table`
          : "Insert Table"}
      </div>
      <div className="tgp-grid">
        {Array.from({ length: GRID }, (_, r) =>
          Array.from({ length: GRID }, (_, c) => (
            <div
              key={`${r}-${c}`}
              className={`tgp-cell ${r < hovered.rows && c < hovered.cols ? "active" : ""}`}
              onMouseEnter={() => setHovered({ rows: r + 1, cols: c + 1 })}
              onClick={() => onInsert(hovered.rows, hovered.cols)}
            />
          ))
        )}
      </div>
    </div>
  );
}

/* =====================================================================
   MAIN COMPONENT
   ===================================================================== */

function WordEditor() {
  return <main className="word-page" />;
}

export default WordEditor;
