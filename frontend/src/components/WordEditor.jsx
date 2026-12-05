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

function hasExportableWordContent(serializedHtml) {
  if (!serializedHtml) return false;
  const holder = document.createElement("div");
  holder.innerHTML = serializedHtml;
  if (holder.querySelector("table, img, hr, .manual-page-break")) return true;
  const text = (holder.textContent || "").replace(/\u00a0/g, " ").trim();
  return text.length > 0;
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

function readEnglishPhraseBeforeCaret(root, range) {
  const resolved = resolveTextNode(range.startContainer, range.startOffset);
  if (!resolved?.node) return "";
  const activeBlock = closestEditableBlock(resolved.node, root);
  let node = resolved.node;
  let index = resolved.offset - 1;
  const chars = [];
  const allowed = /[A-Za-z0-9'’ ]/;
  while (node && chars.length < 80) {
    if (activeBlock && !activeBlock.contains(node)) break;
    const text = node.textContent || "";
    for (let i = index; i >= 0; i--) {
      if (allowed.test(text[i])) {
        chars.push(text[i]);
      } else {
        const raw = chars.reverse().join("").replace(/^\s+/, "");
        return /[A-Za-z0-9]$/.test(raw) ? raw : "";
      }
    }
    node = getPrevTextNode(root, node);
    if (!node) break;
    index = (node.textContent || "").length - 1;
  }
  const raw = chars.reverse().join("").replace(/^\s+/, "");
  return /[A-Za-z0-9]$/.test(raw) ? raw : "";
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
function WordEditor({ onNavigate }) {
  const editorRef     = useRef(null);
  const docAreaRef    = useRef(null);
  const importRef     = useRef(null);
  const requestIdRef  = useRef(0);
  const queryCtxRef   = useRef(null);
  const debounceRef   = useRef(null);
  const draftTimerRef = useRef(null);
  const selectionRef  = useRef(null);
  const resizeRef     = useRef(null);
  const tableDragRef  = useRef(null);
  const autoPagingRef = useRef(false);
  const pagingTimerRef = useRef(null);
  const tableButtonRef = useRef(null);

  const preetiConverter = useMemo(() => getPreetiConverter(), []);

  /* ---- UI state ---- */
  const [suggestions,      setSuggestions]      = useState([]);
  const [activeIdx,        setActiveIdx]        = useState(0);
  const [loading,          setLoading]          = useState(false);
  const [notice,           setNotice]           = useState("Type Roman Nepali, or choose English translation.");
  const [inputMode,        setInputMode]        = useState("transliterate");
  const [exporting,        setExporting]        = useState(false);
  const [importedFile,     setImportedFile]     = useState("");
  const [popover,          setPopover]          = useState({ top: 0, left: 0, visible: false });
  const [fontSize,         setFontSize]         = useState(11);
  const [fontFamily,       setFontFamily]       = useState(FONT_FAMILIES[0].value);
  const [exportPreeti,     setExportPreeti]     = useState(false);
  const [importPreetiView, setImportPreetiView] = useState(false);
  const [currentPage,      setCurrentPage]      = useState(1);
  const [totalPages,       setTotalPages]       = useState(1);
  const [wordCount,        setWordCount]        = useState(0);
  const [zoom,             setZoom]             = useState(100);
  const [showTablePicker,  setShowTablePicker]  = useState(false);
  const [tablePickerPos,   setTablePickerPos]   = useState({ top: 0, left: 0 });
  const [recoveryDraft,    setRecoveryDraft]    = useState(null);
  const pendingDraftRef = useRef(false);

  /* ===================================================================
     PAGINATION
     =================================================================== */
  const updatePageState = useCallback((selOverride = null) => {
    const editor = editorRef.current;
    if (!editor) return;
    const breaks = Array.from(editor.querySelectorAll(".word-page-break"));
    // Total pages = number of break divs + 1 (at minimum)
    const next = Math.max(1, breaks.length + 1);
    setTotalPages(next);

    const sel = selOverride || window.getSelection();
    const edRect = editor.getBoundingClientRect();
    const scale = editor.offsetWidth > 0 ? (edRect.width / editor.offsetWidth) || 1 : 1;
    let caretTop = 0;
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0).cloneRange(); range.collapse(true);
      const rect   = range.getBoundingClientRect?.();
      caretTop = rect && Number.isFinite(rect.top)
        ? (rect.top - edRect.top) / scale + editor.scrollTop
        : editor.scrollHeight;
    } else {
      caretTop = editor.scrollHeight;
    }

    // Find which page the caret is on by counting how many breaks are above it
    let pageIdx = 0;
    for (let i = 0; i < breaks.length; i++) {
      const bTop = (breaks[i].getBoundingClientRect().top - edRect.top) / scale
        + editor.scrollTop;
      // The caret is past the BEGINNING of the break div → it's on the next page
      if (caretTop > bTop + A4_MARGIN_PX) pageIdx = i + 1;
      else break;
    }
    setCurrentPage(pageIdx + 1);

    // word count
    const rawText = (editor.innerText || editor.textContent || "").replace(/\u00a0/g, " ");
    setWordCount(rawText.trim() ? rawText.trim().split(/\s+/).filter(Boolean).length : 0);
  }, []);

  const repaginateToA4 = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || autoPagingRef.current) return;
    autoPagingRef.current = true;
    try {
      editor.querySelectorAll(".page-tail").forEach((n) => n.remove());
      editor.querySelectorAll(".auto-page-break").forEach((n) => n.remove());

      let pageTop = A4_MARGIN_PX;
      let insertedCount = 0;
      const blocks = Array.from(editor.children);

      for (const block of blocks) {
        if (!block.parentNode || block.classList?.contains("page-tail")) continue;
        const edRect = editor.getBoundingClientRect();
        const scale = editor.offsetWidth > 0 ? (edRect.width / editor.offsetWidth) || 1 : 1;

        if (block.classList?.contains("word-page-break")) {
          const blockTop = (block.getBoundingClientRect().top - edRect.top) / scale;
          const fillHeight = Math.max(0, pageTop + A4_CONTENT_H - blockTop);
          setPageBreakFill(block, fillHeight);
          pageTop = blockTop + fillHeight + PAGE_BREAK_H;
          continue;
        }

        let rect = block.getBoundingClientRect();
        let blockTop = (rect.top - edRect.top) / scale;
        let blockBot = (rect.bottom - edRect.top) / scale;
        let blockH = blockBot - blockTop;
        let pageBottom = pageTop + A4_CONTENT_H;

        if (blockBot <= pageBottom + 1) continue;

        if (blockH > A4_CONTENT_H && blockTop <= pageTop + 2) {
          pageTop = blockBot;
          continue;
        }

        const brk = createPageBreakNode({ auto: true, fillHeight: Math.max(0, pageBottom - blockTop) });
        editor.insertBefore(brk, block);
        insertedCount += 1;
        if (insertedCount > 500) break;

        const nextEdRect = editor.getBoundingClientRect();
        const nextScale = editor.offsetWidth > 0 ? (nextEdRect.width / editor.offsetWidth) || 1 : 1;
        const brkTop = (brk.getBoundingClientRect().top - nextEdRect.top) / nextScale;
        pageTop = brkTop + Math.max(0, pageBottom - blockTop) + PAGE_BREAK_H;

        rect = block.getBoundingClientRect();
        blockTop = (rect.top - nextEdRect.top) / nextScale;
        blockBot = (rect.bottom - nextEdRect.top) / nextScale;
        blockH = blockBot - blockTop;
        pageBottom = pageTop + A4_CONTENT_H;

        if (blockH > A4_CONTENT_H && blockTop <= pageTop + 2) {
          pageTop = blockBot;
        }
      }

      editor.querySelectorAll(".auto-page-break").forEach((brk) => {
        let next = brk.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && !next.textContent?.trim()) {
          next = next.nextSibling;
        }
        if (!next) { brk.remove(); return; }
        if (next.nodeType === Node.ELEMENT_NODE && next.classList.contains("word-page-break")) {
          brk.remove();
        }
      });

      const tail = document.createElement("p");
      tail.className = "page-tail";
      tail.innerHTML = "<br/>";
      editor.appendChild(tail);
    } finally {
      autoPagingRef.current = false;
    }
  }, []);

  const scheduleRepaginate = useCallback((delay = 120) => {
    if (pagingTimerRef.current) clearTimeout(pagingTimerRef.current);
    pagingTimerRef.current = setTimeout(() => {
      pagingTimerRef.current = null;
      repaginateToA4();
      updatePageState();
    }, delay);
  }, [repaginateToA4, updatePageState]);

  /* ===================================================================
     TABLE DECORATION
     =================================================================== */
  const decorateTables = useCallback(() => {
    const root = editorRef.current;
    if (!root) return;
    root.querySelectorAll("table").forEach((table) => {
      Array.from(table.rows).forEach((row, rowIdx) => {
        Array.from(row.cells).forEach((cell, colIdx) => {
          if (rowIdx === 0 && !cell.querySelector(".table-col-resizer")) {
            const r = document.createElement("span");
            r.className = "table-col-resizer"; r.contentEditable = "false"; r.dataset.colResize = "1";
            cell.appendChild(r);
          }
          if (colIdx === 0 && !cell.querySelector(".table-row-resizer")) {
            const r = document.createElement("span");
            r.className = "table-row-resizer"; r.contentEditable = "false"; r.dataset.rowResize = "1";
            cell.appendChild(r);
          }
        });
      });
      const corner = table.rows[0]?.cells?.[0];
      if (corner && !corner.querySelector(".table-corner-select")) {
        const btn = document.createElement("button");
        btn.type = "button"; btn.className = "table-corner-select"; btn.contentEditable = "false";
        btn.dataset.tableSelectAll = "1"; btn.title = "Select whole table"; btn.innerHTML = "⊞";
        corner.appendChild(btn);
      }
    });
  }, []);

  /* ===================================================================
     EFFECTS
     =================================================================== */
  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (pagingTimerRef.current) clearTimeout(pagingTimerRef.current);
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    window.triggerExport = null;
  }, []);

  useEffect(() => {
    window.isAppDirty = false;
    try {
      const saved = JSON.parse(localStorage.getItem(WORD_DRAFT_KEY) || "null");
      if (saved?.version === 1 && typeof saved.html === "string" && saved.html.trim()) {
        pendingDraftRef.current = true;
        setRecoveryDraft(saved);
      }
    } catch {
      localStorage.removeItem(WORD_DRAFT_KEY);
    }
  }, []);

  useEffect(() => {
    const onResize = () => { scheduleRepaginate(80); updatePageState(); };
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [scheduleRepaginate, updatePageState]);

  useEffect(() => {
    const onSel = () => {
      const editor = editorRef.current;
      const sel = window.getSelection();
      if (!editor || !sel || sel.rangeCount === 0) return;
      const node = sel.anchorNode;
      if (!node) return;
      const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      if (!el || !editor.contains(el)) return;
      const px = parseFloat(window.getComputedStyle(el).fontSize || "0");
      if (Number.isFinite(px) && px > 0) setFontSize(Math.max(1, Math.round(px * 0.75)));
      updatePageState(sel);
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, [updatePageState]);

  useEffect(() => {
    const onMove = (e) => {
      const drag = tableDragRef.current;
      if (drag) { e.preventDefault(); drag.table.style.marginLeft = `${drag.startLeft + e.clientX - drag.startX}px`; return; }
      const state = resizeRef.current;
      if (!state) return;
      e.preventDefault();
      if (state.type === "col") {
        const w = Math.max(40, state.initial + e.clientX - state.start);
        state.cells.forEach((c) => { c.style.width = `${w}px`; c.style.minWidth = `${w}px`; });
      } else if (state.type === "row") {
        state.row.style.height = `${Math.max(24, state.initial + e.clientY - state.start)}px`;
      }
    };
    const onUp = () => {
      if (tableDragRef.current) { tableDragRef.current = null; document.body.style.cursor = ""; return; }
      if (resizeRef.current) { resizeRef.current = null; document.body.style.cursor = ""; setNotice("Table resized."); }
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    return () => { document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
  }, []);

  // Close table picker on outside click
  useEffect(() => {
    if (!showTablePicker) return;
    const close = (e) => {
      if (!e.target.closest(".table-picker-wrap") && !e.target.closest(".table-picker-popover")) {
        setShowTablePicker(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [showTablePicker]);

  /* ===================================================================
     SUGGESTION HELPERS
     =================================================================== */
  const clearSuggestions = useCallback(() => {
    setSuggestions([]); setActiveIdx(0); setLoading(false);
    setPopover((p) => ({ ...p, visible: false }));
  }, []);

  const storeSelection = useCallback(() => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) selectionRef.current = sel.getRangeAt(0).cloneRange();
  }, []);

  const restoreSelection = useCallback(() => {
    const range = selectionRef.current;
    if (!range) return;
    const sel = window.getSelection();
    if (!sel) return;
    sel.removeAllRanges(); sel.addRange(range);
  }, []);

  const refreshEditorState = useCallback(() => {
    normalizeEditableMargins(editorRef.current);
    decorateTables();
    repaginateToA4();
    updatePageState();
    storeSelection();
  }, [decorateTables, repaginateToA4, storeSelection, updatePageState]);

  const updatePopover = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0).cloneRange();
    if (!range.collapsed) return;
    let rect = range.getBoundingClientRect?.();
    const clientRects = range.getClientRects?.();
    if ((!rect || rect.width === 0) && clientRects && clientRects.length > 0) rect = clientRects[0];
    const wrapRect = docAreaRef.current?.getBoundingClientRect();
    if (!wrapRect || !rect) return;
    setPopover({
      top:  rect.bottom - wrapRect.top  + (docAreaRef.current?.scrollTop  || 0) + 6,
      left: rect.left   - wrapRect.left + (docAreaRef.current?.scrollLeft || 0),
      visible: true,
    });
  }, []);

  const getCaretContext = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return null;
    const range = sel.getRangeAt(0);
    if (!range.collapsed) return null;
    const query = inputMode === "translate"
      ? readEnglishPhraseBeforeCaret(editorRef.current, range)
      : readRomanWordBeforeCaret(editorRef.current, range);
    if (!query || !isRomanQuery(query)) return null;
    return { query };
  }, [inputMode]);

  const applySuggestion = useCallback((value) => {
    const ctx = queryCtxRef.current;
    if (!ctx || !editorRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    deleteCharsBeforeCaret(editorRef.current, String(ctx.query || "").length);
    const range = sel.getRangeAt(0);
    const textNode = document.createTextNode(`${value} `);
    range.insertNode(textNode);
    const next = document.createRange(); next.setStartAfter(textNode); next.collapse(true);
    sel.removeAllRanges(); sel.addRange(next);
    window.isAppDirty = true;
    updatePageState();
    scheduleRepaginate();
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      if (pendingDraftRef.current) return;
      try { saveWordDraft(editorRef.current, importedFile, fontFamily); } catch { /* ignore */ }
    }, 300);
    clearSuggestions();
    setNotice("Suggestion applied ✓");
    editorRef.current?.focus();
  }, [clearSuggestions, fontFamily, importedFile, scheduleRepaginate, updatePageState]);

  /* ===================================================================
     FORMAT HELPERS
     =================================================================== */
  const runEditorCommand = useCallback((command, value = null) => {
    const editor = editorRef.current;
    if (!editor) return false;
    editor.focus();
    restoreSelection();
    const ok = document.execCommand(command, false, value);
    refreshEditorState();
    return ok;
  }, [refreshEditorState, restoreSelection]);

  const handleFormat = useCallback((command, value = null) => {
    runEditorCommand(command, value);
  }, [runEditorCommand]);

  const handleList = useCallback((ordered = false) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    restoreSelection();
    const block = ensureEditableParagraph(editor);
    const item = closestEditableBlock(window.getSelection()?.anchorNode, editor)?.closest("li");

    if (item) {
      unwrapListItem(item);
    } else if (block) {
      replaceBlockWithListItem(block, ordered);
    } else {
      document.execCommand(ordered ? "insertOrderedList" : "insertUnorderedList");
    }

    normalizeEditableMargins(editor);
    updatePageState();
    storeSelection();
    setNotice(ordered ? "Numbered list updated." : "Bullet list updated.");
  }, [restoreSelection, storeSelection, updatePageState]);

  const handleHistory = useCallback((command) => {
    runEditorCommand(command);
    setNotice(command === "undo" ? "Undo applied." : "Redo applied.");
  }, [runEditorCommand]);

  const handleClipboard = useCallback(async (action) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    restoreSelection();
    const payload = selectionHtmlAndText(editor);
    if (!payload) {
      document.execCommand(action);
      refreshEditorState();
      return;
    }

    let copied = false;
    try {
      if (navigator.clipboard?.write && window.ClipboardItem) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([payload.html], { type: "text/html" }),
            "text/plain": new Blob([payload.text], { type: "text/plain" }),
          }),
        ]);
        copied = true;
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload.text);
        copied = true;
      }
    } catch (_) {
      copied = false;
    }

    if (!copied) copied = document.execCommand("copy");
    if (action === "cut" && copied) {
      payload.range.deleteContents();
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(payload.range);
      refreshEditorState();
    }
    setNotice(action === "cut" ? "Cut to clipboard." : "Copied to clipboard.");
  }, [refreshEditorState, restoreSelection]);

  const adjustBlockMargin = useCallback((side, delta) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    restoreSelection();
    ensureEditableParagraph(editor);

    const selectedListItem = closestEditableBlock(window.getSelection()?.anchorNode, editor)?.closest("li");
    if (selectedListItem && side === "left") {
      runEditorCommand(delta > 0 ? "indent" : "outdent");
      return;
    }

    const blocks = getSelectedBlocks(editor);
    if (blocks.length === 0) {
      runEditorCommand(side === "left" ? (delta > 0 ? "indent" : "outdent") : "justifyFull");
      return;
    }

    blocks.forEach((block) => {
      const prop = side === "left" ? "marginLeft" : "marginRight";
      const current = parseFloat(block.style[prop] || "0") || 0;
      block.style[prop] = `${Math.max(0, Math.min(288, current + delta))}px`;
      clampParagraphMargins(block);
    });
    normalizeEditableMargins(editor);
    repaginateToA4();
    updatePageState();
    storeSelection();
    setNotice(side === "left" ? "Left margin adjusted." : "Right margin adjusted.");
  }, [repaginateToA4, restoreSelection, runEditorCommand, storeSelection, updatePageState]);

  const handleFontSize = useCallback((val) => {
    const size = Number(val);
    if (!size || size < 1 || size > 400) return;
    setFontSize(size);
    editorRef.current?.focus();
    restoreSelection();
    document.execCommand("fontSize", false, "7");
    editorRef.current?.querySelectorAll('font[size="7"]').forEach((f) => {
      f.removeAttribute("size"); f.style.fontSize = `${size}pt`;
    });
    refreshEditorState();
  }, [refreshEditorState, restoreSelection]);

  const handleFontFamily = useCallback((val) => {
    setFontFamily(val);
    editorRef.current?.focus();
    restoreSelection();
    document.execCommand("fontName", false, val.split(",")[0].replace(/['"]/g, "").trim());
    refreshEditorState();
  }, [refreshEditorState, restoreSelection]);

  /* ===================================================================
     TABLE INSERT (MS Word style grid picker)
     =================================================================== */
  const handleInsertTable = useCallback((rows, cols) => {
    setShowTablePicker(false);
    editorRef.current?.focus();
    restoreSelection();
    if (!rows || !cols) return;
    let html = `<table style="border-collapse:collapse;width:100%;max-width:100%;table-layout:fixed;margin:8px 0 16px;"><tbody>`;
    for (let r = 0; r < rows; r++) {
      html += "<tr>";
      for (let c = 0; c < cols; c++) {
        html += `<td style="border:1px solid #bfccd8;padding:6px 10px;vertical-align:top;word-break:break-word;">&nbsp;</td>`;
      }
      html += "</tr>";
    }
    html += "</tbody></table><p><br></p>";
    document.execCommand("insertHTML", false, html);
    requestAnimationFrame(() => refreshEditorState());
    setNotice(`Table ${rows}×${cols} inserted. Shift+click header to add, Alt+click to delete.`);
  }, [restoreSelection, refreshEditorState]);

  /* ===================================================================
     HIGHLIGHT
     =================================================================== */
  const applyHighlight = useCallback((color) => {
    editorRef.current?.focus();
    restoreSelection();
    const root = editorRef.current;
    if (!root) return;
    const sel = root.querySelectorAll(".table-col-selected,.table-row-selected,.table-all-selected");
    if (sel.length > 0) {
      sel.forEach((c) => { c.style.backgroundColor = color === "transparent" ? "" : color; });
      setNotice("Fill applied to selected cells."); return;
    }
    const cell = getActiveCellFromSel();
    if (cell) { cell.style.backgroundColor = color === "transparent" ? "" : color; setNotice("Fill applied."); return; }
    if (!document.execCommand("hiliteColor", false, color)) document.execCommand("backColor", false, color);
  }, [restoreSelection]);

  /* ===================================================================
     PRINT / EXPORT / IMPORT
     =================================================================== */
  const handlePrint = useCallback(() => {
    const old = document.title;
    document.title = importedFile || "Document";
    window.print();
    setTimeout(() => { document.title = old; }, 300);
  }, [importedFile]);

  const handleExport = useCallback(async () => {
    if (exporting) return false;
    repaginateToA4(); updatePageState();
    const rawHtml = serializeWordDraft(editorRef.current);
    if (!hasExportableWordContent(rawHtml)) { setNotice("Add content before exporting."); return false; }
    setExporting(true);
    try {
      let html = rawHtml; let fontName = "";
      if (exportPreeti) {
        html = transformHtmlText(rawHtml, (t) => convertUnicodeToPreeti(t, preetiConverter));
        fontName = "Preeti";
      }
      const { blob, fileName } = await exportWordDoc({ html, fontName });
      downloadBlobFile(blob, fileName);
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      try { localStorage.removeItem(WORD_DRAFT_KEY); } catch { /* Keep the exported file even if draft cleanup is unavailable. */ }
      window.isAppDirty = false;
      setNotice("Exported successfully ✓");
      return true;
    } catch (error) {
      setNotice(`Export failed: ${error?.message || "Check backend server."}`);
      return false;
    } finally {
      setExporting(false);
    }
  }, [exporting, exportPreeti, preetiConverter, repaginateToA4, updatePageState]);

  window.triggerExport = handleExport;

  const handleImport = useCallback(async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setImportedFile(file.name || "");
      setNotice(`Importing "${file.name}"…`);
      const data = await importWordDoc(file);

      if (editorRef.current) {
        const html = importPreetiView
          ? normalizeImportedHtml(data.html || "", preetiConverter)
          : data.html || "";

        if (importPreetiView) {
          editorRef.current.innerHTML =
            `<div style="word-break:break-word;overflow-wrap:break-word;">${html}</div><p><br/></p>`;
        } else {
          editorRef.current.innerHTML = html + "<p><br/></p>";
        }

        editorRef.current.focus();
        clearSuggestions();
        const first = editorRef.current.querySelector(
          ":scope > p, :scope > div:not(.word-page-break), :scope > h1, :scope > h2"
        ) || editorRef.current;
        if (first) placeCaretAtStart(first);
        scheduleRepaginate(80);
        setCurrentPage(1);
        setTotalPages(Math.max(1, editorRef.current.querySelectorAll(".word-page-break").length + 1));
        updatePageState();
        window.isAppDirty = true;
        pendingDraftRef.current = false;
        try { saveWordDraft(editorRef.current, file.name || "", fontFamily); } catch { /* Editing remains available if local storage is full. */ }
        setNotice(`"${file.name}" imported — done ✓`);
      }

    } catch (err) {
      console.error("Import error:", err);
      setImportedFile("");
      setNotice(`Import failed: ${err?.message || "Check the .docx file and backend server."}`);
    } finally {
      event.target.value = "";
    }
  }, [importPreetiView, preetiConverter, clearSuggestions, scheduleRepaginate, fontFamily]);

  /* ===================================================================
     KEYBOARD HANDLER
     =================================================================== */
  const handleKeyDown = useCallback((event) => {
    // Block typing in Preeti spans
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const anchor = window.getSelection()?.anchorNode;
      const el = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
      if (el?.closest("[style*='Preeti'],[style*='preeti']")) {
        event.preventDefault();
        document.execCommand("insertHTML", false, `<span style="font-family:Calibri,sans-serif;">${event.key}</span>`);
        return;
      }
    }

    // Suggestions navigation
    if (suggestions.length > 0) {
      if (event.key === "ArrowDown")  { event.preventDefault(); setActiveIdx((i) => (i + 1) % suggestions.length); return; }
      if (event.key === "ArrowUp")    { event.preventDefault(); setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length); return; }
      if (event.key === "Enter")      { event.preventDefault(); applySuggestion(suggestions[activeIdx] || suggestions[0]); return; }
      if (event.key === "Escape")     { event.preventDefault(); clearSuggestions(); return; }
      const n = parseInt(event.key, 10);
      if (n >= 1 && n <= suggestions.length && !event.ctrlKey && !event.metaKey) { event.preventDefault(); applySuggestion(suggestions[n - 1]); return; }
    }

    // Ctrl shortcuts
    if (event.ctrlKey || event.metaKey) {
      switch (event.key.toLowerCase()) {
        case "s": event.preventDefault(); handleExport(); return;
        case "b": event.preventDefault(); handleFormat("bold"); return;
        case "i": event.preventDefault(); handleFormat("italic"); return;
        case "u": event.preventDefault(); handleFormat("underline"); return;
        case "x": event.preventDefault(); handleClipboard("cut"); return;
        case "c": event.preventDefault(); handleClipboard("copy"); return;
        case "z": event.preventDefault(); handleHistory(event.shiftKey ? "redo" : "undo"); return;
        case "y": event.preventDefault(); handleHistory("redo"); return;
        case "a": {
          event.preventDefault();
          const s = window.getSelection(); const r = document.createRange();
          r.selectNodeContents(editorRef.current); s.removeAllRanges(); s.addRange(r); return;
        }
        default: break;
      }
    }

    // Table keys
    const anchor = window.getSelection()?.anchorNode;
    const anchorEl = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
    const table = anchorEl?.closest("table");
    if (!table) return;

    const selAll  = table.querySelectorAll(".table-all-selected");
    const selCols = table.querySelectorAll(".table-col-selected");
    const selRows = table.querySelectorAll(".table-row-selected");

    if (event.key === "Delete") {
      if (selAll.length  > 0) { event.preventDefault(); table.remove(); setNotice("Table deleted."); return; }
      if (selCols.length > 0) {
        event.preventDefault();
        const idxs = [...new Set(Array.from(selCols).map(getCellIndexInRow).filter((i) => i >= 0))].sort((a, b) => b - a);
        idxs.forEach((ci) => Array.from(table.rows).forEach((row) => { if (row.cells[ci]) row.deleteCell(ci); }));
        decorateTables(); setNotice("Column(s) deleted."); return;
      }
      if (selRows.length > 0) {
        event.preventDefault();
        const uniqueRows = [...new Set(Array.from(selRows).map((c) => c.parentElement).filter(Boolean))].sort((a, b) => b.rowIndex - a.rowIndex);
        uniqueRows.forEach((row) => row.parentElement?.removeChild(row));
        if (table.rows.length === 0) table.remove(); else decorateTables();
        setNotice("Row(s) deleted."); return;
      }
    }

    if (event.key === "Backspace" && (selAll.length || selCols.length || selRows.length)) {
      event.preventDefault();
      const targets = selAll.length > 0 ? Array.from(selAll) : selCols.length > 0 ? Array.from(selCols) : Array.from(selRows);
      targets.forEach(clearCellKeepControls);
      decorateTables(); setNotice("Cell data cleared."); return;
    }

    if (event.key === "Enter") {
      const cell = anchorEl?.closest("td,th");
      const row  = cell?.parentElement;
      if (!cell || !row) return;
      const colIdx = getCellIndexInRow(cell);
      if (row.rowIndex === table.rows.length - 1 && colIdx === row.cells.length - 1) {
        event.preventDefault();
        const newRow = table.insertRow(table.rows.length);
        for (let i = 0; i < row.cells.length; i++) {
          const nc = newRow.insertCell();
          nc.innerHTML = "&nbsp;";
          nc.style.cssText = "border:1px solid #bfccd8;padding:6px 10px;vertical-align:top;word-break:break-word;";
        }
        decorateTables(); placeCaretAtStart(newRow.cells[0]); setNotice("New row added.");
      }
    }
  }, [suggestions, activeIdx, applySuggestion, clearSuggestions, handleExport, handleFormat, handleClipboard, handleHistory, decorateTables]);

  /* ===================================================================
     INPUT HANDLER
     =================================================================== */
  const handleInput = useCallback((markDirty = true) => {
    normalizeEditableMargins(editorRef.current);
    updatePageState();
    scheduleRepaginate();
    if (markDirty) {
      window.isAppDirty = true;
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        if (pendingDraftRef.current) return;
        try {
          saveWordDraft(editorRef.current, importedFile, fontFamily);
        } catch {
          setNotice("Draft could not be saved locally. Export your document to keep a copy.");
        }
      }, 500);
    }
    const ctx = getCaretContext();
    if (!ctx) { clearSuggestions(); return; }
    queryCtxRef.current = ctx;
    updatePopover();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const reqId = ++requestIdRef.current;
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        const data = inputMode === "translate"
          ? await translateEnglishText(ctx.query.trim())
          : await transliterateText(ctx.query.trim());
        if (reqId !== requestIdRef.current) return;
        const uniq = [];
        const add = (val) => {
          const w = inputMode === "translate" ? String(val || "").trim() : extractLastWord(val);
          if (w && isDevanagari(w) && !uniq.includes(w)) uniq.push(w);
        };
        if (Array.isArray(data.suggestions)) data.suggestions.forEach(add);
        add(data.result);
        const next = uniq.slice(0, MAX_SUGGESTIONS);
        setSuggestions(next); setActiveIdx(0);
        if (inputMode === "translate" && data.untranslated?.length) {
          setNotice(data.translatedCount > 0
            ? `Partial dictionary result. Left unchanged: ${data.untranslated.join(", ")}.`
            : `No dictionary match for ${data.untranslated.join(", ")}; source text is preserved.`);
        } else if (inputMode === "translate" && data.translatedCount === 0) {
          setNotice("No local dictionary match. Switch to Roman Nepali to transliterate by sound.");
        } else {
          setNotice(next.length > 0 ? "↑↓ navigate · Enter insert · 1-5 quick pick · Esc dismiss" : "No suggestion found.");
        }
      } catch (_) {
        if (reqId !== requestIdRef.current) return;
        clearSuggestions(); setNotice("Could not load suggestions. Check backend.");
      } finally {
        if (reqId === requestIdRef.current) setLoading(false);
      }
    }, 200);
  }, [scheduleRepaginate, updatePageState, getCaretContext, clearSuggestions, updatePopover, inputMode, importedFile, fontFamily]);

  useEffect(() => {
    handleInput(false);
  }, [handleInput]);

  const restoreDraft = useCallback(() => {
    if (!recoveryDraft || !editorRef.current) return;
    editorRef.current.innerHTML = recoveryDraft.html;
    if (recoveryDraft.importedFile) setImportedFile(recoveryDraft.importedFile);
    if (recoveryDraft.fontFamily) setFontFamily(recoveryDraft.fontFamily);
    pendingDraftRef.current = false;
    window.isAppDirty = true;
    setRecoveryDraft(null);
    decorateTables();
    scheduleRepaginate(80);
    try { saveWordDraft(editorRef.current, recoveryDraft.importedFile, recoveryDraft.fontFamily); } catch { /* Keep the in-memory recovered document. */ }
    setNotice("Recovered your local draft. Export a .docx copy when ready.");
  }, [recoveryDraft, decorateTables, scheduleRepaginate]);

  const discardDraft = useCallback(() => {
    pendingDraftRef.current = false;
    setRecoveryDraft(null);
    try { localStorage.removeItem(WORD_DRAFT_KEY); } catch { /* Nothing else is needed to discard the in-memory prompt. */ }
  }, []);

  /* ===================================================================
     MOUSE HANDLERS
     =================================================================== */
  const handleEditorMouseDown = useCallback((event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const corner = target.closest("[data-table-select-all='1']");
    if (corner) {
      event.preventDefault();
      const t = corner.closest("table");
      if (t) {
        tableDragRef.current = { table: t, startX: event.clientX, startLeft: parseFloat(t.style.marginLeft || "0") || 0 };
        document.body.style.cursor = "move";
      }
      return;
    }
    const colH = target.closest("[data-col-resize='1']");
    if (colH) {
      event.preventDefault();
      const cell = colH.closest("td,th"); const table = cell?.closest("table");
      if (!cell || !table) return;
      const ci = getCellIndexInRow(cell);
      resizeRef.current = { type: "col", start: event.clientX, initial: cell.getBoundingClientRect().width, cells: Array.from(table.rows).map((r) => r.cells[ci]).filter(Boolean) };
      document.body.style.cursor = "col-resize"; return;
    }
    const rowH = target.closest("[data-row-resize='1']");
    if (rowH) {
      event.preventDefault();
      const row = rowH.closest("td,th")?.parentElement;
      if (!row) return;
      resizeRef.current = { type: "row", start: event.clientY, initial: row.getBoundingClientRect().height, row };
      document.body.style.cursor = "row-resize"; return;
    }
    const cell = target.closest("td,th"); const row = cell?.parentElement; const table = cell?.closest("table");
    if (!cell || !row || !table) return;
    const rect = cell.getBoundingClientRect(); const ci = getCellIndexInRow(cell);
    if (rect.right  - event.clientX <= 6) { event.preventDefault(); resizeRef.current = { type: "col", start: event.clientX, initial: rect.width, cells: Array.from(table.rows).map((r) => r.cells[ci]).filter(Boolean) }; document.body.style.cursor = "col-resize"; }
    else if (rect.bottom - event.clientY <= 6) { event.preventDefault(); resizeRef.current = { type: "row", start: event.clientY, initial: row.getBoundingClientRect().height, row }; document.body.style.cursor = "row-resize"; }
  }, []);

  const handleEditorClick = useCallback((event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const pb = target.closest(".word-page-break");
    if (pb && editorRef.current) {
      event.preventDefault();
      const anchor = ensurePageAnchorAfter(pb) || pb.nextSibling;
      if (anchor) placeCaretAtEnd(anchor);
      editorRef.current.focus(); updatePageState(); return;
    }

    const corner = target.closest("[data-table-select-all='1']");
    if (corner) {
      const t = corner.closest("table");
      if (t) {
        clearAllTableSelections(editorRef.current);
        t.querySelectorAll("td,th").forEach((c) => c.classList.add("table-all-selected"));
        setNotice("Whole table selected. Delete to remove · Backspace to clear.");
      }
      return;
    }

    const cell = target.closest("td,th"); const table = target.closest("table");
    if (!cell || !table) { clearAllTableSelections(editorRef.current); return; }

    const row = cell.parentElement; const rowIdx = row.rowIndex; const colIdx = getCellIndexInRow(cell);
    const rect = cell.getBoundingClientRect();
    const edgeTop  = event.clientY - rect.top  <= 8;
    const edgeLeft = event.clientX - rect.left <= 8;

    if (event.shiftKey && rowIdx === 0) {
      Array.from(table.rows).forEach((r) => { const nc = r.insertCell(colIdx + 1); nc.innerHTML = "&nbsp;"; nc.style.cssText = "border:1px solid #bfccd8;padding:6px 10px;word-break:break-word;"; });
      decorateTables(); setNotice("Column inserted."); return;
    }
    if (event.shiftKey && colIdx === 0) {
      const nr = table.insertRow(rowIdx + 1);
      for (let i = 0; i < row.cells.length; i++) { const nc = nr.insertCell(); nc.innerHTML = "&nbsp;"; nc.style.cssText = "border:1px solid #bfccd8;padding:6px 10px;word-break:break-word;"; }
      decorateTables(); setNotice("Row inserted."); return;
    }
    if (event.altKey && rowIdx === 0) {
      if (row.cells.length <= 1) { table.remove(); setNotice("Table deleted."); return; }
      Array.from(table.rows).forEach((r) => r.deleteCell(colIdx));
      decorateTables(); setNotice("Column deleted."); return;
    }
    if (event.altKey && colIdx === 0) {
      if (table.rows.length <= 1) { table.remove(); setNotice("Table deleted."); return; }
      table.deleteRow(rowIdx); decorateTables(); setNotice("Row deleted."); return;
    }
    if (rowIdx === 0 && edgeTop) {
      clearTableSelection(table);
      Array.from(table.rows).forEach((r) => { if (r.cells[colIdx]) r.cells[colIdx].classList.add("table-col-selected"); });
      setNotice("Column selected. Delete to remove · Backspace to clear."); return;
    }
    if (colIdx === 0 && edgeLeft) {
      clearTableSelection(table);
      Array.from(row.cells).forEach((c) => c.classList.add("table-row-selected"));
      setNotice("Row selected. Delete to remove · Backspace to clear."); return;
    }
    clearAllTableSelections(editorRef.current);
  }, [decorateTables, updatePageState]);

  /* ===================================================================
     RENDER
     =================================================================== */
  return (
    <main className="word-page">
      {recoveryDraft && (
        <div className="draft-recovery-backdrop">
          <section className="draft-recovery-dialog" role="dialog" aria-modal="true" aria-labelledby="draft-recovery-title">
            <h2 id="draft-recovery-title">Recover your document?</h2>
            <p>A local draft from {new Date(recoveryDraft.savedAt).toLocaleString()} is available.</p>
            <div className="draft-recovery-actions">
              <button type="button" onClick={restoreDraft}>Restore draft</button>
              <button type="button" onClick={discardDraft}>Discard draft</button>
            </div>
          </section>
        </div>
      )}
      <style>{`
        @media print {
          /* Hide all editor chrome */
          .word-title-bar,
          .word-ribbon,
          .word-ruler,
          .word-status-bar { display: none !important; }

          /* Let page fill the sheet */
          .word-page,
          .word-doc-area {
            height: auto !important;
            overflow: visible !important;
            padding: 0 !important;
            background: #fff !important;
          }

          /* Paper: full width, no shadow, no visual gradient (print handles pages itself) */
          .word-paper {
            width: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
            box-shadow: none !important;
            min-height: auto !important;
            font-size: 11pt !important;
            transform: none !important;
            /* Remove the screen page-gap background; print uses break-before:page */
            background-image: none !important;
          }

          /* DOM break elements: hidden in print (break-before:page triggers real page break) */
          .word-page-break {
            display: block !important;
            height: 0 !important;
            margin: 0 !important;
            visibility: hidden !important;
          }

          /* Hide editor-only handles */
          .table-col-resizer,
          .table-row-resizer,
          .table-corner-select { display: none !important; }

          @page { size: A4; margin: 25.4mm; }
        }
      `}</style>


      {/* ==============================================================
          TITLE BAR
          ============================================================== */}
      <div className="word-title-bar">
        <div className="word-title-bar-logo">
          <div className="doc-icon">W</div>
          <span>लिपि AI Word</span>
        </div>
        <div className="word-title-name">
          {importedFile || "Document1"} — लिपि AI Word
        </div>
        {onNavigate && (
          <div className="word-title-actions">
            <button type="button" onClick={() => onNavigate("")} title="Return to studio home">
              ← Studio
            </button>
            <button type="button" onClick={() => onNavigate("excel")} title="Switch to Data Sheets">
              Data Sheets
            </button>
          </div>
        )}
      </div>

      {/* ==============================================================
          RIBBON (single, no tabs)
          ============================================================== */}
      <div className="word-ribbon" role="toolbar" aria-label="Formatting toolbar">

        <div className="ribbon-group">
          <div className="ribbon-group-content">
            <LanguageModeControl
              compact
              value={inputMode}
              onChange={(nextMode) => {
                setInputMode(nextMode);
                clearSuggestions();
                setNotice(nextMode === "translate"
                  ? "English mode uses the local dictionary; unknown words stay as typed."
                  : "Roman Nepali mode converts sounds to Nepali script.");
              }}
            />
          </div>
          <span className="ribbon-group-label">Input mode</span>
        </div>

        {/* FILE */}
        <div className="ribbon-group">
          <div className="ribbon-group-content">
            <button className="rb rb-large rb-primary" onClick={handleExport} disabled={exporting} title="Save / Export .docx (Ctrl+S)">
              <span className="rb-icon">{exporting ? <span className="spin" /> : "💾"}</span>
              {exporting ? "Saving…" : "Save"}
            </button>
            <button className="rb rb-large" onClick={() => importRef.current?.click()} title="Open .docx file">
              <span className="rb-icon">📂</span>
              Open
            </button>
            <button className="rb rb-large" onClick={handlePrint} title="Print document">
              <span className="rb-icon">🖨</span>
              Print
            </button>
          </div>
          <span className="ribbon-group-label">File</span>
        </div>

        {/* CLIPBOARD */}
        <div className="ribbon-group">
          <div className="ribbon-group-content">
            <div className="ribbon-group-rows">
              <div className="ribbon-row">
                <button className="rb rb-med" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHistory("undo")} title="Undo (Ctrl+Z)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M3 7v6h6"/><path d="M3 13A9 9 0 1 0 5.8 6"/></svg> Undo
                </button>
                <button className="rb rb-med" onMouseDown={(e) => e.preventDefault()} onClick={() => handleHistory("redo")} title="Redo (Ctrl+Y)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M21 7v6h-6"/><path d="M21 13A9 9 0 1 1 18.2 6"/></svg> Redo
                </button>
              </div>
              <div className="ribbon-row">
                <button className="rb rb-med" onMouseDown={(e) => e.preventDefault()} onClick={() => handleClipboard("cut")} title="Cut (Ctrl+X)">✂ Cut</button>
                <button className="rb rb-med" onMouseDown={(e) => e.preventDefault()} onClick={() => handleClipboard("copy")} title="Copy (Ctrl+C)">📋 Copy</button>
              </div>
            </div>
          </div>
          <span className="ribbon-group-label">Clipboard</span>
        </div>

        {/* FONT */}
        <div className="ribbon-group">
          <div className="ribbon-group-content" style={{ flexDirection: "column", gap: "3px", alignItems: "flex-start" }}>
            {/* Row 1: family + size */}
            <div className="ribbon-row">
              <select
                className="ribbon-font-family"
                value={fontFamily}
                onChange={(e) => handleFontFamily(e.target.value)}
                onMouseDown={storeSelection}
                title="Font family"
              >
                {FONT_FAMILIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>

              {/* Size: dropdown + typed input side by side */}
              <select
                className="ribbon-font-size"
                value={fontSize}
                onChange={(e) => handleFontSize(e.target.value)}
                onMouseDown={storeSelection}
                title="Font size (select)"
                style={{ width: "54px" }}
              >
                {FONT_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            {/* Row 2: B I U S + highlight swatches */}
            <div className="ribbon-row">
              <button className="rb rb-icon-only fmt-bold-btn"   onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("bold")}          title="Bold (Ctrl+B)"><b>B</b></button>
              <button className="rb rb-icon-only fmt-italic-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("italic")}        title="Italic (Ctrl+I)"><i>I</i></button>
              <button className="rb rb-icon-only fmt-ul-btn"     onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("underline")}     title="Underline (Ctrl+U)"><u>U</u></button>
              <button className="rb rb-icon-only"                onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("strikeThrough")} title="Strikethrough"><s>S</s></button>
              <div className="ribbon-divider" />
              {/* Highlight swatches */}
              {[
                { color: "#ffff00", label: "Yellow" },
                { color: "#90ee90", label: "Green" },
                { color: "#add8e6", label: "Blue" },
                { color: "#ffb6c1", label: "Pink" },
                { color: "#ffa500", label: "Orange" },
                { color: "transparent", label: "Clear highlight" },
              ].map(({ color, label }) => (
                <button
                  key={color}
                  className="color-swatch"
                  style={{
                    background: color === "transparent"
                      ? "linear-gradient(to bottom right,#fff 45%,#e74c3c 45%,#e74c3c 55%,#fff 55%)"
                      : color,
                    border: "1.5px solid rgba(0,0,0,.2)",
                  }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyHighlight(color)}
                  title={label}
                />
              ))}
            </div>
          </div>
          <span className="ribbon-group-label">Font</span>
        </div>

        {/* PARAGRAPH — alignment + bullets */}
        <div className="ribbon-group">
          <div className="ribbon-group-content">
            <div className="ribbon-group-rows">
              {/* Alignment row */}
              <div className="ribbon-row">
                {/* Align Left */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("justifyLeft")} title="Align Left">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <rect x="1" y="2" width="13" height="1.5" rx=".75"/><rect x="1" y="5.5" width="9" height="1.5" rx=".75"/>
                    <rect x="1" y="9" width="13" height="1.5" rx=".75"/><rect x="1" y="12.5" width="7" height="1.5" rx=".75"/>
                  </svg>
                </button>
                {/* Center */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("justifyCenter")} title="Center">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <rect x="1" y="2" width="13" height="1.5" rx=".75"/><rect x="3" y="5.5" width="9" height="1.5" rx=".75"/>
                    <rect x="1" y="9" width="13" height="1.5" rx=".75"/><rect x="4" y="12.5" width="7" height="1.5" rx=".75"/>
                  </svg>
                </button>
                {/* Align Right */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("justifyRight")} title="Align Right">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <rect x="1" y="2" width="13" height="1.5" rx=".75"/><rect x="5" y="5.5" width="9" height="1.5" rx=".75"/>
                    <rect x="1" y="9" width="13" height="1.5" rx=".75"/><rect x="7" y="12.5" width="7" height="1.5" rx=".75"/>
                  </svg>
                </button>
                {/* Justify */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleFormat("justifyFull")} title="Justify">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <rect x="1" y="2" width="13" height="1.5" rx=".75"/><rect x="1" y="5.5" width="13" height="1.5" rx=".75"/>
                    <rect x="1" y="9" width="13" height="1.5" rx=".75"/><rect x="1" y="12.5" width="13" height="1.5" rx=".75"/>
                  </svg>
                </button>
              </div>
              {/* Lists + indent row */}
              <div className="ribbon-row">
                {/* Bullet list */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleList(false)} title="Bullet List">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <circle cx="2" cy="4" r="1.2"/><rect x="5" y="3" width="9" height="1.5" rx=".75"/>
                    <circle cx="2" cy="8" r="1.2"/><rect x="5" y="7" width="9" height="1.5" rx=".75"/>
                    <circle cx="2" cy="12" r="1.2"/><rect x="5" y="11" width="9" height="1.5" rx=".75"/>
                  </svg>
                </button>
                {/* Numbered list */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => handleList(true)} title="Numbered List">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor">
                    <text x="0.5" y="5" fontSize="4.5" fontWeight="bold" fontFamily="Arial">1.</text>
                    <rect x="5" y="3" width="9" height="1.5" rx=".75"/>
                    <text x="0.5" y="9.5" fontSize="4.5" fontWeight="bold" fontFamily="Arial">2.</text>
                    <rect x="5" y="7" width="9" height="1.5" rx=".75"/>
                    <text x="0.5" y="14" fontSize="4.5" fontWeight="bold" fontFamily="Arial">3.</text>
                    <rect x="5" y="11" width="9" height="1.5" rx=".75"/>
                  </svg>
                </button>
                {/* Indent */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => adjustBlockMargin("left", 36)} title="Increase Left Margin">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <polyline points="2,4 6,7.5 2,11"/><line x1="7" y1="4" x2="13" y2="4"/><line x1="7" y1="7.5" x2="13" y2="7.5"/><line x1="7" y1="11" x2="13" y2="11"/>
                  </svg>
                </button>
                {/* Outdent */}
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => adjustBlockMargin("left", -36)} title="Decrease Left Margin">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <polyline points="6,4 2,7.5 6,11"/><line x1="7" y1="4" x2="13" y2="4"/><line x1="7" y1="7.5" x2="13" y2="7.5"/><line x1="7" y1="11" x2="13" y2="11"/>
                  </svg>
                </button>
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => adjustBlockMargin("right", 36)} title="Increase Right Margin">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <polyline points="13,4 9,7.5 13,11"/><line x1="2" y1="4" x2="8" y2="4"/><line x1="2" y1="7.5" x2="8" y2="7.5"/><line x1="2" y1="11" x2="8" y2="11"/>
                  </svg>
                </button>
                <button className="rb rb-icon-only" onMouseDown={(e) => e.preventDefault()} onClick={() => adjustBlockMargin("right", -36)} title="Decrease Right Margin">
                  <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <polyline points="9,4 13,7.5 9,11"/><line x1="2" y1="4" x2="8" y2="4"/><line x1="2" y1="7.5" x2="8" y2="7.5"/><line x1="2" y1="11" x2="8" y2="11"/>
                  </svg>
                </button>
              </div>
            </div>
          </div>
          <span className="ribbon-group-label">Paragraph</span>
        </div>

        {/* TABLE — MS Word grid picker */}
        <div className="ribbon-group">
          <div className="ribbon-group-content">
            <div className="table-picker-wrap" style={{ position: "relative" }}>
              <button
                ref={tableButtonRef}
                className="rb rb-large"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  storeSelection();
                  const rect = tableButtonRef.current?.getBoundingClientRect();
                  if (rect) {
                    setTablePickerPos({
                      top: rect.bottom + 4,
                      left: Math.min(rect.left, window.innerWidth - 232),
                    });
                  }
                  setShowTablePicker((v) => !v);
                }}
                title="Insert Table"
              >
                <span className="rb-icon">
                  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="2" y="2" width="16" height="16" rx="1.5"/>
                    <line x1="2" y1="7" x2="18" y2="7"/><line x1="2" y1="12" x2="18" y2="12"/>
                    <line x1="7" y1="2" x2="7" y2="18"/><line x1="13" y1="2" x2="13" y2="18"/>
                  </svg>
                </span>
                Table ▾
              </button>
              {showTablePicker && (
                <div
                  className="table-picker-popover"
                  style={{ top: `${tablePickerPos.top}px`, left: `${tablePickerPos.left}px` }}
                >
                  <TableGridPicker onInsert={handleInsertTable} />
                </div>
              )}
            </div>
          </div>
          <span className="ribbon-group-label">Insert</span>
        </div>

        {/* OPTIONS */}
        <div className="ribbon-group" style={{ marginLeft: "auto" }}>
          <div className="ribbon-group-content">
            <div className="ribbon-group-rows">
              <div className="ribbon-row">
                <label className="toggle-wrap" title="Export with Preeti font">
                  <input type="checkbox" checked={exportPreeti} onChange={(e) => setExportPreeti(e.target.checked)} />
                  <span className="toggle-track"><span className="toggle-thumb" /></span>
                  Preeti Export
                </label>
              </div>
              <div className="ribbon-row">
                <label className="toggle-wrap" title="Import using Preeti font view">
                  <input type="checkbox" checked={importPreetiView} onChange={(e) => setImportPreetiView(e.target.checked)} />
                  <span className="toggle-track"><span className="toggle-thumb" /></span>
                  Preeti Import
                </label>
              </div>
            </div>
          </div>
          <span className="ribbon-group-label">Options</span>
        </div>
      </div>

      {/* Hidden file input */}
      <input ref={importRef} type="file" accept=".docx" onChange={handleImport} className="file-input" />

      {/* ==============================================================
          RULER
          ============================================================== */}
      <WordRuler />

      {/* ==============================================================
          DOCUMENT AREA
          ============================================================== */}
      <div
        className="word-doc-area"
        ref={docAreaRef}
        onClick={(e) => {
          if (e.target === docAreaRef.current) {
            editorRef.current?.focus();
            const sel = window.getSelection();
            if (sel && editorRef.current?.lastChild) {
              const r = document.createRange(); r.selectNodeContents(editorRef.current); r.collapse(false);
              sel.removeAllRanges(); sel.addRange(r);
            }
          }
        }}
      >
        {/* A4 paper */}
        <div
          ref={editorRef}
          className="word-paper"
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          aria-label="Document editor"
          data-placeholder="Start typing your document…"
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onKeyUp={storeSelection}
          onMouseUp={() => { storeSelection(); clearSuggestions(); }}
          onMouseDown={handleEditorMouseDown}
          onClick={handleEditorClick}
          onMouseMove={(e) => {
            const target = e.target;
            if (!(target instanceof HTMLElement) || !editorRef.current) return;
            const cell = target.closest("td,th"); const table = target.closest("table");
            if (!cell || !table) return;
            const row = cell.parentElement; const ri = row.rowIndex; const ci = getCellIndexInRow(cell);
            const rect = cell.getBoundingClientRect();
            if      (ri === 0 && e.clientY - rect.top   <= 8) editorRef.current.style.cursor = "s-resize";
            else if (ci === 0 && e.clientX - rect.left  <= 8) editorRef.current.style.cursor = "e-resize";
            else if (rect.right  - e.clientX <= 6)            editorRef.current.style.cursor = "col-resize";
            else if (rect.bottom - e.clientY <= 6)            editorRef.current.style.cursor = "row-resize";
            else                                               editorRef.current.style.cursor = "text";
          }}
          onMouseLeave={() => { if (editorRef.current) editorRef.current.style.cursor = ""; }}
          onBlur={clearSuggestions}
          style={{
            fontFamily,
            "--page-content-h": `${A4_CONTENT_H}px`,
            transform: zoom !== 100 ? `scale(${zoom / 100})` : undefined,
            transformOrigin: "top center",
            marginBottom: zoom > 100 ? `${Math.round(A4_HEIGHT_PX * (zoom / 100 - 1))}px` : undefined,
          }}
        />

        {/* Suggestion popover */}
        {(loading || suggestions.length > 0) && popover.visible && (
          <div
            className="word-suggestions"
            role="listbox"
            aria-label={inputMode === "translate" ? "English translation suggestions" : "Transliteration suggestions"}
            style={{ top: `${popover.top}px`, left: `${popover.left}px` }}
          >
            <div className="suggestion-header">{inputMode === "translate" ? "English → Nepali" : "Roman Nepali suggestions"}</div>
            {loading && (
              <div className="suggestion-state">
                <span className="spin" style={{ borderColor: "#d1d5db", borderTopColor: "#6b7280", display: "inline-block" }} />{" "}
                Loading…
              </div>
            )}
            {!loading && suggestions.length === 0 && <div className="suggestion-state">No suggestions found.</div>}
            {!loading && suggestions.map((sug, idx) => (
              <button
                key={`${sug}-${idx}`}
                type="button"
                className={`suggestion-option ${idx === activeIdx ? "active" : ""}`.trim()}
                aria-selected={idx === activeIdx}
                onMouseDown={(e) => { e.preventDefault(); applySuggestion(sug); }}
              >
                <span className="option-index">{idx + 1}</span>
                <span className="nepali-script option-text">{sug}</span>
                <span className="option-shortcut">↵</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ==============================================================
          STATUS BAR
          ============================================================== */}
      <div className="word-status-bar">
        <span className="status-item">Page {currentPage} of {totalPages}</span>
        <span className="status-sep">|</span>
        <span className="status-item">{wordCount} words</span>
        {importedFile && (
          <>
            <span className="status-sep">|</span>
            <span className="status-item" style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={importedFile}>
              📄 {importedFile}
            </span>
          </>
        )}
        <span className="status-notice">{loading ? "⟳ Loading…" : notice}</span>
        <div className="status-right">
          <span style={{ fontSize: "0.68rem" }}>Zoom: {zoom}%</span>
          <input type="range" className="zoom-slider" min="50" max="150" step="10" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} title="Zoom" />
          <button style={{ appearance: "none", border: "none", background: "transparent", color: "rgba(255,255,255,.7)", cursor: "pointer", fontSize: "0.68rem" }} onClick={() => setZoom(100)}>Reset</button>
        </div>
      </div>
    </main>
  );
}

/* =====================================================================
   RULER COMPONENT
   ===================================================================== */
function WordRuler() {
  const dpi = 96;
  const cmToPx = dpi / 2.54;
  const contentWidthPx = A4_WIDTH_PX - A4_MARGIN_PX * 2; // 602px
  const totalCm = Math.ceil(contentWidthPx / cmToPx);
  const marks = [];
  for (let i = 0; i <= totalCm; i++) {
    const x = Math.round(i * cmToPx);
    if (x > contentWidthPx) break;
    marks.push({ x, major: true, label: i > 0 ? String(i) : "" });
    const hx = Math.round((i + 0.5) * cmToPx);
    if (hx < contentWidthPx) marks.push({ x: hx, major: false, label: "" });
  }
  return (
    <div className="word-ruler" aria-hidden="true">
      <div className="ruler-track" style={{ width: A4_WIDTH_PX }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: A4_MARGIN_PX, height: "100%", background: "#dde1e7", borderRight: "1px solid #c4c9d2" }} />
        <div style={{ position: "absolute", right: 0, top: 0, width: A4_MARGIN_PX, height: "100%", background: "#dde1e7", borderLeft: "1px solid #c4c9d2" }} />
        {marks.map(({ x, major, label }, i) => (
          <div key={i} className="ruler-mark" style={{ left: A4_MARGIN_PX + x }}>
            <span className={`ruler-tick ${major ? "major" : "minor"}`} />
            {major && label && <span className="ruler-number">{label}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export default WordEditor;
