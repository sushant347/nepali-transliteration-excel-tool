import { useEffect, useMemo, useRef, useState } from "react";
import * as preetiUnicode from "preeti-unicode";

import { exportTranslations, importExcel, translateEnglishText, transliterateText } from "../services/api";
import { downloadBlobFile } from "../utils/download";
import LanguageModeControl from "./LanguageModeControl";

const INITIAL_COLUMN_COUNT = 8;
const INITIAL_ROW_COUNT = 18;
const MAX_SUGGESTIONS = 4;

const DEFAULT_STYLE = {
  bold: false,
  italic: false,
  underline: false,
  heading: "normal",
  align: "left",
  // borderWidth: "none" | "thin" | "medium" | "thick"
  // Default is "none" — like Excel's plain gridlines (not a real border)
  borderWidth: "none",
  backgroundColor: null,
  0: "०",
  1: "१",
  2: "२",
  3: "३",
  4: "४",
  5: "५",
  6: "६",
  7: "७",
  8: "८",
  9: "९",
};

const ASCII_DIGIT_MAP = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9",
};

const NEPALI_DIGIT_MAP = {
  0: "०",
  1: "१",
  2: "२",
  3: "३",
  4: "४",
  5: "५",
  6: "६",
  7: "७",
  8: "८",
  9: "९",
};

function buildCellKey(row, col) {
  return `${row}-${col}`;
}

function parseCellKey(cellKey) {
  const [row, col] = cellKey.split("-").map(Number);
  return { row, col };
}

function columnLabelFromIndex(index) {
  let label = "";
  let value = index + 1;

  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }

  return label;
}

function toCellLabel(row, col) {
  return `${columnLabelFromIndex(col)}${row + 1}`;
}

function normalizeRange(range) {
  if (!range) {
    return null;
  }

  const minRow = Math.min(range.start.row, range.end.row);
  const maxRow = Math.max(range.start.row, range.end.row);
  const minCol = Math.min(range.start.col, range.end.col);
  const maxCol = Math.max(range.start.col, range.end.col);

  return { minRow, maxRow, minCol, maxCol };
}

function isDefaultStyle(style) {
  return (
    !style.bold &&
    !style.italic &&
    !style.underline &&
    (style.heading === "normal" || !style.heading) &&
    (style.align === "left" || !style.align) &&
    (style.borderWidth === "none" || style.borderWidth === undefined) &&
    !style.backgroundColor
  );
}

function rangesOverlap(a, b) {
  return !(
    a.endRow < b.startRow ||
    a.startRow > b.endRow ||
    a.endCol < b.startCol ||
    a.startCol > b.endCol
  );
}

function buildTextClass(style) {
  const classes = ["nepali-script", "cell-text"];

  if (style.bold) {
    classes.push("fmt-bold");
  }
  if (style.italic) {
    classes.push("fmt-italic");
  }
  if (style.underline) {
    classes.push("fmt-underline");
  }
  if (style.heading === "h1") {
    classes.push("fmt-h1");
  }
  if (style.heading === "h2") {
    classes.push("fmt-h2");
  }
  if (style.heading === "h3") {
    classes.push("fmt-h3");
  }

  if (style.align === "center") {
    classes.push("align-center");
  } else {
    classes.push("align-left");
  }

  return classes.join(" ");
}

function buildCellBorderStyle(style, isMerged, isActive = false) {
  const bw = style.borderWidth ?? "none";
  const shadows = [];

  if (bw !== "none") {
    const colorMap = {
      thin: "#000000",
      medium: "#2B3440",
      thick: "#2B3440",
    };
    const widthMap = { thin: "1px", medium: "2px", thick: "3px" };
    const px = widthMap[bw] || "1px";
    const color = colorMap[bw] || "#000000";
    shadows.push(`inset 0 0 0 ${px} ${color}`);
  }

  if (isActive) {
    // Preserve the green selection ring, using a CSS variable so we can hide it strictly during printing
    shadows.push("var(--print-active-shadow, inset 0 0 0 2px rgba(33, 115, 70, 0.66))");
  }

  const result = {
    boxShadow: shadows.length > 0 ? shadows.join(", ") : undefined,
  };

  if (style.backgroundColor) {
    result.backgroundColor = style.backgroundColor;
    result["--cell-bg"] = style.backgroundColor; // Saves custom color for print CSS fallback
  } else {
    result["--cell-bg"] = "transparent";
  }

  return result;
}

function isRomanQuery(value) {
  const text = String(value || "").trim();
  if (!text) {
    return false;
  }
  if (/[^\x00-\x7F]/.test(text)) {
    return false;
  }
  return /[A-Za-z]/.test(text);
}

function extractTrailingRomanToken(value) {
  const text = String(value || "");
  // Match all trailing ASCII characters that contain at least one letter.
  // This allows multi-word Roman phrases to be grouped as a single query.
  const match = text.match(/^([\s\S]*?)([\x00-\x7F]*[A-Za-z0-9][\x00-\x7F]*)$/);
  if (!match) {
    return { prefix: text, query: "" };
  }
  return { prefix: match[1], query: match[2] };
}

function evaluateMathExpression(expression) {
  const sanitized = toAsciiDigits(String(expression || "").replace(/\s+/g, ""));
  if (!sanitized) {
    return null;
  }

  const tokens = sanitized.match(/(?:\d+(?:\.\d*)?|\.\d+)|[()+\-*/]/g);
  if (!tokens || tokens.join("") !== sanitized) {
    return null;
  }

  let index = 0;

  const parsePrimary = () => {
    const token = tokens[index];
    if (token === "(") {
      index += 1;
      const value = parseExpression();
      if (tokens[index] !== ")") {
        throw new Error("Unclosed parenthesis");
      }
      index += 1;
      return value;
    }
    if (token === undefined || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(token)) {
      throw new Error("Expected a number");
    }
    index += 1;
    return Number(token);
  };

  const parseUnary = () => {
    if (tokens[index] === "+") {
      index += 1;
      return parseUnary();
    }
    if (tokens[index] === "-") {
      index += 1;
      return -parseUnary();
    }
    return parsePrimary();
  };

  const parseTerm = () => {
    let value = parseUnary();
    while (tokens[index] === "*" || tokens[index] === "/") {
      const operator = tokens[index++];
      const right = parseUnary();
      value = operator === "*" ? value * right : value / right;
    }
    return value;
  };

  const parseExpression = () => {
    let value = parseTerm();
    while (tokens[index] === "+" || tokens[index] === "-") {
      const operator = tokens[index++];
      const right = parseTerm();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  };

  try {
    const result = parseExpression();
    if (index !== tokens.length || !Number.isFinite(result)) {
      return null;
    }
    return result;
  } catch (_error) {
    return null;
  }
}

function toNepaliDigits(value) {
  return String(value).replace(/[0-9]/g, (digit) => NEPALI_DIGIT_MAP[digit] || digit);
}

function toAsciiDigits(value) {
  return String(value).replace(/[०-९]/g, (digit) => ASCII_DIGIT_MAP[digit] || digit);
}

function parseNumericValue(value) {
  const normalized = toAsciiDigits(String(value || "").trim());
  if (!normalized) {
    return null;
  }
  const numberValue = Number(normalized);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function getPreetiConverter() {
  if (preetiUnicode && typeof preetiUnicode.unicodeToPreeti === "function") {
    return preetiUnicode;
  }
  if (preetiUnicode && preetiUnicode.default && typeof preetiUnicode.default.unicodeToPreeti === "function") {
    return preetiUnicode.default;
  }
  const converterCtor = preetiUnicode.fontConvertor || preetiUnicode.default || preetiUnicode;
  if (typeof converterCtor === "function") {
    try {
      return new converterCtor();
    } catch (_error) {
      // ignore
    }
  }
  return preetiUnicode;
}

function convertPreetiText(value, converter) {
  if (!converter) {
    return value;
  }
  const input = String(value ?? "");
  
  let output = input;
  if (typeof converter.preetiToUnicode === "function") {
    output = converter.preetiToUnicode(input);
  } else if (typeof converter.convertToUnicode === "function") {
    output = converter.convertToUnicode(input);
  }

  // Normalize broken vowel combinations
  output = output.replace(/\u093E\u0947/g, "\u094B"); // ा + े = ो
  output = output.replace(/\u093E\u0948/g, "\u094C"); // ा + ै = ौ
  output = output.replace(/\u0947\u093E/g, "\u094B"); // े + ा = ो
  output = output.replace(/\u0948\u093E/g, "\u094C"); // ै + ा = ौ

  return /[\u0900-\u097F]/.test(output) ? output : input;
}

function convertUnicodeToPreetiText(value, converter) {
  if (!converter) {
    return value;
  }
  let input = String(value ?? "");

  // Fix broken vowel combinations that break the Preeti converter
  input = input.replace(/\u093E\u0947/g, "\u094B"); // ा + े = ो
  input = input.replace(/\u093E\u0948/g, "\u094C"); // ा + ै = ौ
  input = input.replace(/\u0947\u093E/g, "\u094B"); // े + ा = ो
  input = input.replace(/\u0948\u093E/g, "\u094C"); // ै + ा = ौ

  let output = input;
  if (typeof converter.unicodeToPreeti === "function") {
    output = converter.unicodeToPreeti(input);
  } else if (typeof converter.convertToPreeti === "function") {
    output = converter.convertToPreeti(input);
  }
  
  return output;
}

function Translator() {
  const [cells, setCells] = useState({});
  const [cellStyles, setCellStyles] = useState({});
  const [mergedRanges, setMergedRanges] = useState([]);
  const [colWidths, setColWidths] = useState({});
  const [rowCount, setRowCount] = useState(INITIAL_ROW_COUNT);
  const [colCount, setColCount] = useState(INITIAL_COLUMN_COUNT);
  const [activeCell, setActiveCell] = useState({ row: 0, col: 0 });
  const [selection, setSelection] = useState({
    start: { row: 0, col: 0 },
    end: { row: 0, col: 0 },
  });
  const [isEditing, setIsEditing] = useState(true);
  // appendMode: true = double-click, keeps existing value + appends; false = single click, replaces
  const [appendMode, setAppendMode] = useState(false);
  const [editorValue, setEditorValue] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [inputMode, setInputMode] = useState("transliterate");
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState("Type Roman Nepali, or switch to English translation.");
  const [convertPreeti, setConvertPreeti] = useState(true);
  const [exportPreeti, setExportPreeti] = useState(false);
  const [importedFileName, setImportedFileName] = useState("");
  const requestIdRef = useRef(0);
  const inputRef = useRef(null);
  const gridRef = useRef(null);
  const importRef = useRef(null);
  const dragSelectionRef = useRef(null);
  const scrollRestoreRef = useRef({ top: 0, left: 0 });
  const resizingRef = useRef(null);
  const preetiConverter = useMemo(() => getPreetiConverter(), []);
  const historyRef = useRef([]);
  const redoRef = useRef([]);

  const activeKey = buildCellKey(activeCell.row, activeCell.col);
  const activeLabel = toCellLabel(activeCell.row, activeCell.col);
  const activeCellValue = cells[activeKey] || "";
  const activeCellStyle = cellStyles[activeKey] || DEFAULT_STYLE;

  useEffect(() => {
    if (window.isAppDirty === undefined) {
      window.isAppDirty = false;
    }
  }, []);

  const normalizedSelection = useMemo(() => normalizeRange(selection), [selection]);
  const selectionLabel = normalizedSelection
    ? `${toCellLabel(normalizedSelection.minRow, normalizedSelection.minCol)}:${toCellLabel(
      normalizedSelection.maxRow,
      normalizedSelection.maxCol
    )}`
    : activeLabel;

  const filledCells = useMemo(
    () => Object.entries(cells).filter(([, value]) => typeof value === "string" && value.trim()),
    [cells]
  );

  const findMergeForCell = (row, col) =>
    mergedRanges.find(
      (merge) =>
        row >= merge.startRow &&
        row <= merge.endRow &&
        col >= merge.startCol &&
        col <= merge.endCol
    );

  const isCoveredByMerge = (row, col) => {
    const merge = findMergeForCell(row, col);
    return Boolean(merge && (merge.startRow !== row || merge.startCol !== col));
  };

  const getTopLeftForCell = (row, col) => {
    const merge = findMergeForCell(row, col);
    if (!merge) {
      return { row, col };
    }
    return { row: merge.startRow, col: merge.startCol };
  };

  const getMergeForTopLeft = (row, col) =>
    mergedRanges.find((merge) => merge.startRow === row && merge.startCol === col);

  const maxRowWithData = useMemo(() => {
    let max = -1;
    for (let r = 0; r < rowCount; r++) {
      for (let c = 0; c < colCount; c++) {
        const key = buildCellKey(r, c);
        const style = cellStyles[key];
        if (
          cells[key] || 
          (style && (style.borderWidth !== "none" || style.backgroundColor)) || 
          mergedRanges.some((m) => r >= m.startRow && r <= m.endRow && c >= m.startCol && c <= m.endCol)
        ) {
          max = Math.max(max, r);
        }
      }
    }
    return max;
  }, [rowCount, colCount, cells, cellStyles, mergedRanges]);

  const isCellSelected = (row, col) => {
    if (!normalizedSelection) {
      return false;
    }

    return (
      row >= normalizedSelection.minRow &&
      row <= normalizedSelection.maxRow &&
      col >= normalizedSelection.minCol &&
      col <= normalizedSelection.maxCol
    );
  };

  const setSingleSelection = (row, col) => {
    setSelection({
      start: { row, col },
      end: { row, col },
    });
  };

  const getNextTabCell = (sourceCell, reverse = false) => {
    const maxCol = colCount - 1;
    const maxRow = rowCount - 1;

    if (!reverse && sourceCell.row === maxRow && sourceCell.col === maxCol) {
      return sourceCell;
    }

    if (reverse && sourceCell.row === 0 && sourceCell.col === 0) {
      return sourceCell;
    }

    let row = sourceCell.row;
    let col = sourceCell.col;

    for (let i = 0; i < rowCount * colCount; i += 1) {
      if (!reverse) {
        col += 1;
        if (col > maxCol) {
          col = 0;
          row = Math.min(row + 1, maxRow);
        }
      } else {
        col -= 1;
        if (col < 0) {
          col = maxCol;
          row = Math.max(row - 1, 0);
        }
      }

      if (!isCoveredByMerge(row, col)) {
        return { row, col };
      }
    }

    return sourceCell;
  };

  useEffect(() => {
    if (!isEditing) {
      return;
    }
    // In append mode the editorValue is already set at the point we enter editing
    // (set by handleCellDoubleClick), so don't overwrite it here.
    if (appendMode) {
      return;
    }
    setEditorValue(activeCellValue);
    setSuggestions([]);
    setActiveSuggestionIndex(0);
  }, [activeCellValue, activeKey, isEditing, appendMode]);

  useEffect(() => {
    if (isEditing && inputRef.current) {
      const container = gridRef.current;
      if (container) {
        scrollRestoreRef.current = {
          top: container.scrollTop,
          left: container.scrollLeft,
        };
      }

      inputRef.current.focus({ preventScroll: true });
      if (appendMode) {
        // Place cursor at the end so the user appends
        const len = inputRef.current.value.length;
        inputRef.current.setSelectionRange(len, len);
      } else {
        inputRef.current.select();
      }

      if (container) {
        requestAnimationFrame(() => {
          container.scrollTop = scrollRestoreRef.current.top;
          container.scrollLeft = scrollRestoreRef.current.left;
        });
      }
    }
  }, [activeCell, isEditing, appendMode]);

  const focusGrid = () => {
    const container = gridRef.current;
    if (!container) {
      return;
    }

    const { scrollTop, scrollLeft } = container;
    container.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      container.scrollTop = scrollTop;
      container.scrollLeft = scrollLeft;
    });
  };

  const preserveGridScroll = () => {
    const container = gridRef.current;
    if (!container) {
      return () => { };
    }
    const { scrollTop, scrollLeft } = container;
    return () => {
      const target = gridRef.current;
      if (!target) {
        return;
      }
      target.scrollTop = scrollTop;
      target.scrollLeft = scrollLeft;
    };
  };

  useEffect(() => {
    const handleMouseMove = (event) => {
      if (resizingRef.current) {
        event.preventDefault();
        const { colIndex, startX, startWidth } = resizingRef.current;
        const deltaX = event.clientX - startX;
        const newWidth = Math.max(40, startWidth + deltaX); // Min 40px width limit
        setColWidths((prev) => ({ ...prev, [colIndex]: newWidth }));
      }

      if (dragSelectionRef.current?.isActive) {
        const container = gridRef.current;
        if (!container) return;

        const bounds = container.getBoundingClientRect();
        const edge = 32;
        const scrollStep = (distance) => Math.min(36, Math.max(10, Math.ceil(distance * 0.65)));
        let deltaY = 0;
        let deltaX = 0;
        if (event.clientY < bounds.top + edge) deltaY = -scrollStep(bounds.top + edge - event.clientY);
        else if (event.clientY > bounds.bottom - edge) deltaY = scrollStep(event.clientY - (bounds.bottom - edge));
        if (event.clientX < bounds.left + edge) deltaX = -scrollStep(bounds.left + edge - event.clientX);
        else if (event.clientX > bounds.right - edge) deltaX = scrollStep(event.clientX - (bounds.right - edge));

        const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
        const maxLeft = Math.max(0, container.scrollWidth - container.clientWidth);
        const nextTop = Math.min(maxTop, Math.max(0, container.scrollTop + deltaY));
        const nextLeft = Math.min(maxLeft, Math.max(0, container.scrollLeft + deltaX));
        if (nextTop !== container.scrollTop || nextLeft !== container.scrollLeft) {
          container.scrollTop = nextTop;
          container.scrollLeft = nextLeft;

          const hoveredCell = document.elementFromPoint?.(event.clientX, event.clientY)?.closest("td[data-grid-row]");
          if (hoveredCell) {
            const row = Number(hoveredCell.dataset.gridRow);
            const col = Number(hoveredCell.dataset.gridCol);
            const topLeft = getTopLeftForCell(row, col);
            setSelection({
              start: { row: dragSelectionRef.current.startRow, col: dragSelectionRef.current.startCol },
              end: topLeft,
            });
          }
        }
      }
    };

    const handleMouseUp = () => {
      if (resizingRef.current) {
        resizingRef.current = null;
        document.body.style.cursor = "";
      }
      if (dragSelectionRef.current) {
        dragSelectionRef.current.isActive = false;
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [mergedRanges]);

  useEffect(() => {
    const handleGlobalDelete = (event) => {
      if (event.defaultPrevented) {
        return;
      }

      if (isEditing) {
        return;
      }

      const target = event.target;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        clearSelectionContents();
      }
    };

    document.addEventListener("keydown", handleGlobalDelete);
    return () => document.removeEventListener("keydown", handleGlobalDelete);
  }, [isEditing, normalizedSelection]);

  useEffect(() => {
    const handleGlobalPaste = (event) => {
      if (isEditing) {
        return;
      }

      const target = event.target;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      const clipboardData = event.clipboardData || window.clipboardData;
      if (!clipboardData) {
        return;
      }

      const htmlData = clipboardData.getData("text/html");
      const plainText = clipboardData.getData("text/plain");

      if (htmlData) {
        event.preventDefault();
        parsePastedHTML(htmlData);
      } else if (plainText) {
        event.preventDefault();
        parsePastedText(plainText);
      }
    };

    const rejectPasteAcrossMerges = (endRow, endCol, isSingleCellPaste = false) => {
      const targetRange = {
        startRow: activeCell.row,
        endRow,
        startCol: activeCell.col,
        endCol,
      };
      const overlaps = mergedRanges.filter((merge) => rangesOverlap(merge, targetRange));
      if (overlaps.length === 0) {
        return false;
      }

      const isSinglePasteIntoTopLeft =
        isSingleCellPaste &&
        overlaps.every((merge) => merge.startRow === activeCell.row && merge.startCol === activeCell.col);
      if (isSinglePasteIntoTopLeft) {
        return false;
      }

      setNotice("Paste cancelled: the pasted range crosses merged cells. Unmerge the target range first.");
      return true;
    };

    const parsePastedHTML = (html) => {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, "text/html");
      const table = doc.querySelector("table");

      if (!table) {
        parsePastedText(doc.body.textContent || "");
        return;
      }

      const nextCells = { ...cells };
      const nextStyles = { ...cellStyles };
      const nextMerges = [...mergedRanges];
      const startRow = activeCell.row;
      const startCol = activeCell.col;

      let maxRow = startRow;
      let maxCol = startCol;

      const rows = Array.from(table.rows);
      const occupied = new Set();

      rows.forEach((tr, rIndex) => {
        let cIndex = 0;
        Array.from(tr.cells).forEach((td) => {
          while (occupied.has(`${startRow + rIndex}-${startCol + cIndex}`)) {
            cIndex += 1;
          }

          const targetRow = startRow + rIndex;
          const targetCol = startCol + cIndex;

          let text = td.innerText || "";
          if (convertPreeti) {
            text = convertPreetiText(text, preetiConverter);
          }
          if (text.trim()) {
            nextCells[buildCellKey(targetRow, targetCol)] = text.trim();
          }

          const computedStyle = td.style || {};
          const isBold =
            computedStyle.fontWeight === "bold" ||
            parseInt(computedStyle.fontWeight, 10) >= 700 ||
            td.tagName.toLowerCase() === "th";
          const isItalic = computedStyle.fontStyle === "italic";
          const isUnderline = (computedStyle.textDecoration || "").includes("underline");
          let align = computedStyle.textAlign || "left";
          if (!["left", "center", "right"].includes(align)) {
            align = "left";
          }

          let borderWidth = "none";
          if (computedStyle.borderWidth && computedStyle.borderWidth !== "0px" && computedStyle.borderWidth !== "0") {
            borderWidth = "thin";
            if (computedStyle.borderWidth.includes("medium") || parseInt(computedStyle.borderWidth, 10) >= 2) {
              borderWidth = "medium";
            }
            if (computedStyle.borderWidth.includes("thick") || parseInt(computedStyle.borderWidth, 10) >= 3) {
              borderWidth = "thick";
            }
          } else if (computedStyle.border || (table.getAttribute("border") && table.getAttribute("border") !== "0")) {
            borderWidth = "thin";
          }

          const styleObj = {
            bold: isBold,
            italic: isItalic,
            underline: isUnderline,
            align,
            borderWidth,
            heading: "normal",
          };

          if (!isDefaultStyle(styleObj)) {
            nextStyles[buildCellKey(targetRow, targetCol)] = styleObj;
          }

          const rowSpan = parseInt(td.getAttribute("rowspan") || "1", 10);
          const colSpan = parseInt(td.getAttribute("colspan") || "1", 10);

          if (rowSpan > 1 || colSpan > 1) {
            nextMerges.push({
              startRow: targetRow,
              endRow: targetRow + rowSpan - 1,
              startCol: targetCol,
              endCol: targetCol + colSpan - 1,
            });

            for (let r = 0; r < rowSpan; r += 1) {
              for (let c = 0; c < colSpan; c += 1) {
                occupied.add(`${targetRow + r}-${targetCol + c}`);
              }
            }
          } else {
            occupied.add(`${targetRow}-${targetCol}`);
          }

          maxRow = Math.max(maxRow, targetRow + rowSpan - 1);
          maxCol = Math.max(maxCol, targetCol + colSpan - 1);
          cIndex += colSpan;
        });
      });

      const sourceCellCount = rows.reduce((total, row) => total + row.cells.length, 0);
      const isSingleCellPaste = sourceCellCount === 1 && maxRow === startRow && maxCol === startCol;
      if (rejectPasteAcrossMerges(maxRow, maxCol, isSingleCellPaste)) {
        return;
      }

      pushHistory();
      setRowCount((prev) => Math.max(prev, maxRow + 1));
      setColCount((prev) => Math.max(prev, maxCol + 1));
      setCells(nextCells);
      setCellStyles(nextStyles);
      setMergedRanges(nextMerges);
      setNotice(`Pasted table at ${toCellLabel(startRow, startCol)}.`);
    };

    const parsePastedText = (text) => {
      const nextCells = { ...cells };
      const nextStyles = { ...cellStyles };
      const startRow = activeCell.row;
      const startCol = activeCell.col;

      let maxRow = startRow;
      let maxCol = startCol;

      const lines = text.split(/\r?\n/);
      if (!lines[lines.length - 1]) {
        lines.pop();
      }
      const isSingleCellPaste = lines.length === 1 && lines[0].split("\t").length === 1;
      lines.forEach((line, rIndex) => {
        const cols = line.split("\t");
        cols.forEach((colText, cIndex) => {
          const targetRow = startRow + rIndex;
          const targetCol = startCol + cIndex;
          let val = colText;
          if (convertPreeti) {
            val = convertPreetiText(val, preetiConverter);
          }
          if (val.trim()) {
            nextCells[buildCellKey(targetRow, targetCol)] = val.trim();
            // Automatically border tabular paste to match Excel layout visually
            const isMergedTopLeft = mergedRanges.some(
              (merge) => merge.startRow === targetRow && merge.startCol === targetCol,
            );
            if (!isMergedTopLeft) {
              nextStyles[buildCellKey(targetRow, targetCol)] = { ...DEFAULT_STYLE, borderWidth: "thin" };
            }
          }
          maxRow = Math.max(maxRow, targetRow);
          maxCol = Math.max(maxCol, targetCol);
        });
      });

      if (rejectPasteAcrossMerges(maxRow, maxCol, isSingleCellPaste)) {
        return;
      }

      pushHistory();
      setRowCount((prev) => Math.max(prev, maxRow + 1));
      setColCount((prev) => Math.max(prev, maxCol + 1));
      setCells(nextCells);
      setCellStyles(nextStyles);
      setNotice(`Pasted text at ${toCellLabel(startRow, startCol)}.`);
    };

    document.addEventListener("paste", handleGlobalPaste);
    return () => document.removeEventListener("paste", handleGlobalPaste);
  }, [isEditing, activeCell, cells, cellStyles, mergedRanges, convertPreeti, preetiConverter]);

  useEffect(() => {
    const trimmedValue = editorValue.trim();
    const appendContext = appendMode ? extractTrailingRomanToken(editorValue) : null;
    const query = appendMode ? appendContext.query : trimmedValue;
    const suggestionPrefix = appendMode ? appendContext.prefix : "";

    if (!isEditing || !query) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    const hasTranslatableText = /[A-Za-z\u0900-\u097F]/.test(query);
    if (inputMode === "transliterate" ? !isRomanQuery(query) : !hasTranslatableText) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;

    const timer = setTimeout(async () => {
      setLoading(true);

      try {
        const data = inputMode === "translate"
          ? await translateEnglishText(query)
          : await transliterateText(query);

        if (requestId !== requestIdRef.current) {
          return;
        }

        const uniqueSuggestions = [];
        const addSuggestion = (value) => {
          const cleaned = String(value || "").trim();
          // Suggestion rows are replacements, so they must contain Nepali
          // output rather than echoing the Roman/English text being typed.
          if (
            !cleaned ||
            !/[\u0900-\u097F]/.test(cleaned) ||
            (inputMode === "transliterate" && /[A-Za-z]/.test(cleaned))
          ) {
            return;
          }
          let combined;
          if (appendMode) {
            const queryStr = appendContext.query;
            const leadingSpaceMatch = queryStr.match(/^\s+/);
            const leadingSpace = leadingSpaceMatch ? leadingSpaceMatch[0] : "";
            combined = `${suggestionPrefix}${leadingSpace}${cleaned}`;
          } else {
            combined = cleaned;
          }
          if (!uniqueSuggestions.includes(combined)) {
            uniqueSuggestions.push(combined);
          }
        };

        if (Array.isArray(data.suggestions)) {
          data.suggestions.forEach(addSuggestion);
        }
        addSuggestion(data.result);

        const nextSuggestions = uniqueSuggestions.slice(0, MAX_SUGGESTIONS);
        setSuggestions(nextSuggestions);
        setActiveSuggestionIndex(0);

        if (inputMode === "translate" && Array.isArray(data.untranslated) && data.untranslated.length > 0) {
          const unknownWords = data.untranslated.join(", ");
          setNotice(data.translatedCount > 0
            ? `Partial dictionary translation. Left unchanged: ${unknownWords}.`
            : `No dictionary match for ${unknownWords}; source text is preserved.`);
        } else if (inputMode === "translate" && data.translatedCount === 0) {
          setNotice("No local dictionary match. Switch to Roman Nepali to transliterate by sound.");
        } else if (nextSuggestions.length > 0) {
          setNotice("Use mouse or Arrow Up/Down + Enter. Press Tab to jump to next cell.");
        } else {
          setNotice("No suggestion returned for this word yet.");
        }
      } catch (_error) {
        if (requestId !== requestIdRef.current) {
          return;
        }

        setSuggestions([]);
        setNotice("Could not load suggestions. Check backend server.");
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
        }
      }
    }, 200);

    return () => clearTimeout(timer);
  }, [editorValue, isEditing, appendMode, inputMode]);

  const moveActiveCell = (rowOffset, colOffset, extendSelection = false) => {
    let row = activeCell.row;
    let col = activeCell.col;

    for (let i = 0; i < rowCount * colCount; i += 1) {
      const nextRow = Math.min(Math.max(row + rowOffset, 0), rowCount - 1);
      const nextCol = Math.min(Math.max(col + colOffset, 0), colCount - 1);

      if (nextRow === row && nextCol === col) {
        break;
      }

      row = nextRow;
      col = nextCol;

      if (!isCoveredByMerge(row, col)) {
        break;
      }
    }

    setActiveCell({ row, col });
    if (extendSelection) {
      setSelection((previous) => ({ start: previous.start, end: { row, col } }));
    } else {
      setSingleSelection(row, col);
    }
    setIsEditing(false);
  };

  const commitCellValue = (value) => {
    let finalValue = String(value || "").trim();
    let noticeMessage = `Written to ${activeLabel}.`;
    const previousValue = cells[activeKey] || "";

    if (finalValue.startsWith("=")) {
      const result = evaluateMathExpression(finalValue.slice(1));
      if (result === null) {
        noticeMessage = `Invalid formula in ${activeLabel}.`;
        setNotice(noticeMessage);
        setSuggestions([]);
        return false;
      } else {
        finalValue = String(result);
        noticeMessage = `Calculated ${activeLabel}.`;
      }
    }

    if (finalValue === previousValue) {
      setEditorValue(finalValue);
      setSuggestions([]);
      setNotice(noticeMessage);
      return true;
    }

    pushHistory();

    setCells((previous) => {
      const next = { ...previous };
      if (finalValue) {
        next[activeKey] = finalValue;
      } else {
        delete next[activeKey];
      }
      return next;
    });

    setEditorValue(finalValue);
    setSuggestions([]);
    setIsEditing(false);
    setAppendMode(false);
    setNotice(noticeMessage);
    focusGrid();
    return true;
  };

  const commitActiveEditor = () => {
    if (!isEditing) {
      return true;
    }

    const liveValue =
      suggestions.length > 0
        ? suggestions[activeSuggestionIndex] || suggestions[0]
        : editorValue;

    if (String(liveValue || "").trim()) {
      return commitCellValue(liveValue);
    } else {
      setIsEditing(false);
      setSuggestions([]);
      return true;
    }
  };

  const applyAutoFill = (startRow, startCol, endRow, endCol) => {
    const startKey = buildCellKey(startRow, startCol);
    const startValue = cells[startKey];
    const startNumber = parseNumericValue(startValue);

    if (startNumber === null) {
      return false;
    }

    const isNepaliNumber = /[०-९]/.test(startValue);
    const formatValue = (num) => (isNepaliNumber ? toNepaliDigits(num) : String(num));

    pushHistory();

    if (startCol === endCol && startRow !== endRow) {
      const minRow = Math.min(startRow, endRow);
      const maxRow = Math.max(startRow, endRow);

      setCells((previous) => {
        const next = { ...previous };
        for (let row = minRow; row <= maxRow; row += 1) {
          const offset = row - startRow;
          const value = startNumber + offset;
          next[buildCellKey(row, startCol)] = formatValue(value);
        }
        return next;
      });

      return true;
    }
    if (startRow === endRow && startCol !== endCol) {
      const minCol = Math.min(startCol, endCol);
      const maxCol = Math.max(startCol, endCol);

      setCells((previous) => {
        const next = { ...previous };
        for (let col = minCol; col <= maxCol; col += 1) {
          const offset = col - startCol;
          const value = startNumber + offset;
          next[buildCellKey(startRow, col)] = formatValue(value);
        }
        return next;
      });

      return true;
    }

  };

  const insertRowAfter = (rowIndex) => {
    pushHistory();
    setRowCount((previous) => previous + 1);

    setCells((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        const nextRow = row > rowIndex ? row + 1 : row;
        next[buildCellKey(nextRow, col)] = value;
      });
      return next;
    });

    setCellStyles((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        const nextRow = row > rowIndex ? row + 1 : row;
        next[buildCellKey(nextRow, col)] = value;
      });
      return next;
    });

    setMergedRanges((previous) =>
      previous.map((merge) => {
        if (merge.startRow > rowIndex) {
          return {
            ...merge,
            startRow: merge.startRow + 1,
            endRow: merge.endRow + 1,
          };
        }

        if (merge.endRow > rowIndex) {
          return {
            ...merge,
            endRow: merge.endRow + 1,
          };
        }

        return merge;
      })
    );

    setSelection((previous) => ({
      start: {
        row: previous.start.row > rowIndex ? previous.start.row + 1 : previous.start.row,
        col: previous.start.col,
      },
      end: {
        row: previous.end.row > rowIndex ? previous.end.row + 1 : previous.end.row,
        col: previous.end.col,
      },
    }));

    setActiveCell((previous) => ({
      row: previous.row > rowIndex ? previous.row + 1 : previous.row,
      col: previous.col,
    }));
    setIsEditing(false);
    setNotice(`Row ${rowIndex + 2} added.`);
  };

  const insertColumnAfter = (colIndex) => {
    pushHistory();
    setColCount((previous) => previous + 1);

    setCells((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        const nextCol = col > colIndex ? col + 1 : col;
        next[buildCellKey(row, nextCol)] = value;
      });
      return next;
    });

    setCellStyles((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        const nextCol = col > colIndex ? col + 1 : col;
        next[buildCellKey(row, nextCol)] = value;
      });
      return next;
    });

    setColWidths((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const col = Number(key);
        const nextCol = col > colIndex ? col + 1 : col;
        next[nextCol] = value;
      });
      return next;
    });

    setMergedRanges((previous) =>
      previous.map((merge) => {
        if (merge.startCol > colIndex) {
          return {
            ...merge,
            startCol: merge.startCol + 1,
            endCol: merge.endCol + 1,
          };
        }

        if (merge.endCol > colIndex) {
          return {
            ...merge,
            endCol: merge.endCol + 1,
          };
        }

        return merge;
      })
    );

    setSelection((previous) => ({
      start: {
        row: previous.start.row,
        col: previous.start.col > colIndex ? previous.start.col + 1 : previous.start.col,
      },
      end: {
        row: previous.end.row,
        col: previous.end.col > colIndex ? previous.end.col + 1 : previous.end.col,
      },
    }));

    setActiveCell((previous) => ({
      row: previous.row,
      col: previous.col > colIndex ? previous.col + 1 : previous.col,
    }));
    setIsEditing(false);
    setNotice(`Column ${columnLabelFromIndex(colIndex + 1)} added.`);
  };

  const deleteRows = (startRow, endRow) => {
    const deleteCount = endRow - startRow + 1;
    if (deleteCount <= 0) {
      return;
    }

    pushHistory();
    setRowCount((previous) => Math.max(previous - deleteCount, 1));

    setCells((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        if (row < startRow) {
          next[key] = value;
          return;
        }
        if (row > endRow) {
          next[buildCellKey(row - deleteCount, col)] = value;
        }
      });
      return next;
    });

    setCellStyles((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        if (row < startRow) {
          next[key] = value;
          return;
        }
        if (row > endRow) {
          next[buildCellKey(row - deleteCount, col)] = value;
        }
      });
      return next;
    });

    setMergedRanges((previous) =>
      previous
        .filter((merge) => merge.endRow < startRow || merge.startRow > endRow)
        .map((merge) => {
          if (merge.startRow > endRow) {
            return {
              ...merge,
              startRow: merge.startRow - deleteCount,
              endRow: merge.endRow - deleteCount,
            };
          }
          return merge;
        })
    );

    setSelection({
      start: { row: Math.max(startRow - 1, 0), col: 0 },
      end: { row: Math.max(startRow - 1, 0), col: colCount - 1 },
    });
    setActiveCell({ row: Math.max(startRow - 1, 0), col: 0 });
    setIsEditing(false);
    setNotice("Row deleted.");
  };

  const deleteColumns = (startCol, endCol) => {
    const deleteCount = endCol - startCol + 1;
    if (deleteCount <= 0) {
      return;
    }

    pushHistory();
    setColCount((previous) => Math.max(previous - deleteCount, 1));

    setCells((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        if (col < startCol) {
          next[key] = value;
          return;
        }
        if (col > endCol) {
          next[buildCellKey(row, col - deleteCount)] = value;
        }
      });
      return next;
    });

    setCellStyles((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const { row, col } = parseCellKey(key);
        if (col < startCol) {
          next[key] = value;
          return;
        }
        if (col > endCol) {
          next[buildCellKey(row, col - deleteCount)] = value;
        }
      });
      return next;
    });

    setColWidths((previous) => {
      const next = {};
      Object.entries(previous).forEach(([key, value]) => {
        const col = Number(key);
        if (col < startCol) {
          next[col] = value;
          return;
        }
        if (col > endCol) {
          next[col - deleteCount] = value;
        }
      });
      return next;
    });

    setMergedRanges((previous) =>
      previous
        .filter((merge) => merge.endCol < startCol || merge.startCol > endCol)
        .map((merge) => {
          if (merge.startCol > endCol) {
            return {
              ...merge,
              startCol: merge.startCol - deleteCount,
              endCol: merge.endCol - deleteCount,
            };
          }
          return merge;
        })
    );

    setSelection({
      start: { row: 0, col: Math.max(startCol - 1, 0) },
      end: { row: rowCount - 1, col: Math.max(startCol - 1, 0) },
    });
    setActiveCell({ row: 0, col: Math.max(startCol - 1, 0) });
    setIsEditing(false);
    setNotice("Column deleted.");
  };

  const snapshotState = () => ({
    cells: { ...cells },
    cellStyles: { ...cellStyles },
    mergedRanges: mergedRanges.map((merge) => ({ ...merge })),
    colWidths: { ...colWidths },
    rowCount,
    colCount,
  });

  const pushHistory = () => {
    window.isAppDirty = true;
    historyRef.current.push(snapshotState());
    redoRef.current = [];
    if (historyRef.current.length > 50) {
      historyRef.current.shift();
    }
  };

  const restoreSnapshot = (snapshot) => {
    if (!snapshot) {
      return;
    }
    setCells(snapshot.cells || {});
    setCellStyles(snapshot.cellStyles || {});
    setMergedRanges(snapshot.mergedRanges || []);
    setColWidths(snapshot.colWidths || {});
    setRowCount(snapshot.rowCount ?? INITIAL_ROW_COUNT);
    setColCount(snapshot.colCount ?? INITIAL_COLUMN_COUNT);
  };

  const handleUndo = () => {
    window.isAppDirty = true;
    const previous = historyRef.current.pop();
    if (!previous) {
      return;
    }
    redoRef.current.push(snapshotState());
    restoreSnapshot(previous);
    setIsEditing(false);
    setSuggestions([]);
    setNotice("Undo.");
  };

  const handleRedo = () => {
    window.isAppDirty = true;
    const next = redoRef.current.pop();
    if (!next) {
      return;
    }
    historyRef.current.push(snapshotState());
    restoreSnapshot(next);
    setIsEditing(false);
    setSuggestions([]);
    setNotice("Redo.");
  };

  const clearSelectionContents = () => {
    if (!normalizedSelection) {
      return;
    }

    if (
      normalizedSelection.minCol === 0 &&
      normalizedSelection.maxCol === colCount - 1
    ) {
      deleteRows(normalizedSelection.minRow, normalizedSelection.maxRow);
      return;
    }

    if (
      normalizedSelection.minRow === 0 &&
      normalizedSelection.maxRow === rowCount - 1
    ) {
      deleteColumns(normalizedSelection.minCol, normalizedSelection.maxCol);
      return;
    }

    pushHistory();

    const keysToClear = new Set();
    for (let row = normalizedSelection.minRow; row <= normalizedSelection.maxRow; row += 1) {
      for (let col = normalizedSelection.minCol; col <= normalizedSelection.maxCol; col += 1) {
        const merge = findMergeForCell(row, col);
        if (merge) {
          keysToClear.add(buildCellKey(merge.startRow, merge.startCol));
          continue;
        }
        keysToClear.add(buildCellKey(row, col));
      }
    }

    setCells((previous) => {
      const next = { ...previous };
      keysToClear.forEach((key) => {
        delete next[key];
      });
      return next;
    });

    setCellStyles((previous) => {
      const next = { ...previous };
      keysToClear.forEach((key) => {
        delete next[key];
      });
      return next;
    });
    setIsEditing(false);
    setSuggestions([]);
    setNotice(`Cleared ${selectionLabel}.`);
  };

  const applyStyleToSelection = (patch) => {
    if (!normalizedSelection) {
      return;
    }

    pushHistory();

    setCellStyles((previous) => {
      const next = { ...previous };

      for (let row = normalizedSelection.minRow; row <= normalizedSelection.maxRow; row += 1) {
        for (let col = normalizedSelection.minCol; col <= normalizedSelection.maxCol; col += 1) {
          if (isCoveredByMerge(row, col)) {
            continue;
          }

          const key = buildCellKey(row, col);

          const merged = {
            ...DEFAULT_STYLE,
            ...(next[key] || {}),
            ...patch,
          };

          if (isDefaultStyle(merged)) {
            delete next[key];
          } else {
            next[key] = merged;
          }
        }
      }

      return next;
    });
  };

  const handleToggleStyle = (styleName) => {
    const current = Boolean(activeCellStyle[styleName]);
    applyStyleToSelection({ [styleName]: !current });
  };

  const handleHeadingChange = (event) => {
    applyStyleToSelection({ heading: event.target.value });
  };

  const handleAlignmentChange = (align) => {
    applyStyleToSelection({ align });
  };

  const handleBorderWidthChange = (event) => {
    applyStyleToSelection({ borderWidth: event.target.value });
  };

  const handleMergeSelection = () => {
    if (!normalizedSelection) {
      return;
    }

    if (
      normalizedSelection.minRow === normalizedSelection.maxRow &&
      normalizedSelection.minCol === normalizedSelection.maxCol
    ) {
      setNotice("Select at least two cells to merge.");
      return;
    }

    const nextMerge = {
      startRow: normalizedSelection.minRow,
      endRow: normalizedSelection.maxRow,
      startCol: normalizedSelection.minCol,
      endCol: normalizedSelection.maxCol,
    };

    const overlaps = mergedRanges.some((merge) => rangesOverlap(merge, nextMerge));
    if (overlaps) {
      setNotice("Cannot merge overlapping merged ranges. Unmerge first.");
      return;
    }

    pushHistory();

    const topLeftKey = buildCellKey(nextMerge.startRow, nextMerge.startCol);

    setCells((previous) => {
      const next = { ...previous };
      let topLeftValue = next[topLeftKey] || "";

      for (let row = nextMerge.startRow; row <= nextMerge.endRow; row += 1) {
        for (let col = nextMerge.startCol; col <= nextMerge.endCol; col += 1) {
          const key = buildCellKey(row, col);
          if (key === topLeftKey) {
            continue;
          }

          if (!topLeftValue && next[key]) {
            topLeftValue = next[key];
          }
          delete next[key];
        }
      }

      if (topLeftValue) {
        next[topLeftKey] = topLeftValue;
      }

      return next;
    });

    setMergedRanges((previous) => [...previous, nextMerge]);
    setActiveCell({ row: nextMerge.startRow, col: nextMerge.startCol });
    setSingleSelection(nextMerge.startRow, nextMerge.startCol);
    setIsEditing(false);
    setNotice("Cells merged.");
  };

  const handleUnmergeActive = () => {
    const merge = getMergeForTopLeft(activeCell.row, activeCell.col);

    if (!merge) {
      setNotice("Select the top-left merged cell to unmerge.");
      return;
    }

    pushHistory();

    setMergedRanges((previous) => previous.filter((item) => item !== merge));
    setNotice("Cells unmerged.");
  };

  const handleSuggestionPick = (value, index) => {
    setActiveSuggestionIndex(index);
    commitCellValue(value);
  };

  const handleEditorKeyDown = (event) => {
    if (event.key === "ArrowDown" && suggestions.length > 0) {
      event.preventDefault();
      setActiveSuggestionIndex((current) => (current + 1) % suggestions.length);
      return;
    }

    if (event.key === "ArrowUp" && suggestions.length > 0) {
      event.preventDefault();
      setActiveSuggestionIndex((current) => (current - 1 + suggestions.length) % suggestions.length);
      return;
    }

    if (event.key === "Enter") {
      if (event.shiftKey) {
        return; // Allow the textarea to naturally insert a newline
      }
      event.preventDefault();
      const nextValue = suggestions.length > 0 ? suggestions[activeSuggestionIndex] || suggestions[0] : editorValue;
      commitCellValue(nextValue);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      setIsEditing(false);
      setEditorValue(activeCellValue);
      setSuggestions([]);
      setNotice(`Stopped editing ${activeLabel}.`);
      gridRef.current?.focus();
      return;
    }

    if (event.key === "Tab") {
      event.preventDefault();

      const nextValue = suggestions.length > 0 ? suggestions[activeSuggestionIndex] || suggestions[0] : editorValue;
      if (commitCellValue(nextValue) === false) {
        return;
      }

      const nextCell = getNextTabCell(activeCell, event.shiftKey);
      const nextKey = buildCellKey(nextCell.row, nextCell.col);

      setActiveCell(nextCell);
      setSingleSelection(nextCell.row, nextCell.col);
      setIsEditing(true);
      setEditorValue(cells[nextKey] || "");
      setSuggestions([]);
      setActiveSuggestionIndex(0);
    }
  };

  const handleGridKeyDown = (event) => {
    if (isEditing) {
      return;
    }

    const isShortcut = event.ctrlKey || event.metaKey;
    if (isShortcut && event.key.toLowerCase() === "z") {
      event.preventDefault();
      handleUndo();
      return;
    }

    if (isShortcut && event.key.toLowerCase() === "y") {
      event.preventDefault();
      handleRedo();
      return;
    }

    if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      clearSelectionContents();
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActiveCell(1, 0, event.shiftKey);
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActiveCell(-1, 0, event.shiftKey);
      return;
    }

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveActiveCell(0, -1, event.shiftKey);
      return;
    }

    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveActiveCell(0, 1, event.shiftKey);
      return;
    }

    if (event.key === "Tab") {
      event.preventDefault();
      const nextCell = getNextTabCell(activeCell, event.shiftKey);
      const nextKey = buildCellKey(nextCell.row, nextCell.col);
      setActiveCell(nextCell);
      setSingleSelection(nextCell.row, nextCell.col);
      setIsEditing(true);
      setEditorValue(cells[nextKey] || "");
      return;
    }

    if (event.key === "Enter" || event.key === "F2") {
      event.preventDefault();
      setIsEditing(true);
      setEditorValue(activeCellValue);
      return;
    }

    const isCharacterInput =
      event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

    if (isCharacterInput) {
      event.preventDefault();
      setIsEditing(true);
      setEditorValue(event.key);
      setSuggestions([]);
      setActiveSuggestionIndex(0);
    }
  };

  const handleCellMouseDown = (event, row, col) => {
    const restoreScroll = preserveGridScroll();
    const topLeft = getTopLeftForCell(row, col);

    if (isEditing && (activeCell.row !== topLeft.row || activeCell.col !== topLeft.col)) {
      if (commitActiveEditor() === false) {
        event.preventDefault();
        return;
      }
    }

    setActiveCell(topLeft);

    if (event.shiftKey) {
      setSelection((previous) => ({
        start: previous.start,
        end: topLeft,
      }));
      setIsEditing(false);
      setNotice(`Selected range ${selectionLabel}.`);
      focusGrid();
      return;
    }

    // Start drag selection
    dragSelectionRef.current = {
      startRow: topLeft.row,
      startCol: topLeft.col,
      isActive: true,
    };

    setSingleSelection(topLeft.row, topLeft.col);
    setIsEditing(false);
    setNotice(`Drag to select range or click to edit.`);
    focusGrid();
    requestAnimationFrame(restoreScroll);
  };

  const handleCellMouseEnter = (row, col) => {
    if (!dragSelectionRef.current || !dragSelectionRef.current.isActive) {
      return;
    }

    const topLeft = getTopLeftForCell(row, col);
    setSelection({
      start: {
        row: dragSelectionRef.current.startRow,
        col: dragSelectionRef.current.startCol,
      },
      end: {
        row: topLeft.row,
        col: topLeft.col,
      },
    });
  };

  const enterAppendMode = (row, col) => {
    const topLeft = getTopLeftForCell(row, col);
    const key = buildCellKey(topLeft.row, topLeft.col);
    const existing = cells[key] || "";
    setActiveCell(topLeft);
    setSingleSelection(topLeft.row, topLeft.col);
    setAppendMode(true);
    setIsEditing(true);
    setEditorValue(existing ? `${existing} ` : "");
    setSuggestions([]);
    setActiveSuggestionIndex(0);
    setNotice(`Append to ${toCellLabel(topLeft.row, topLeft.col)}.`);
  };

  const handleCellMouseUp = (event, row, col) => {
    const restoreScroll = preserveGridScroll();
    if (!dragSelectionRef.current || !dragSelectionRef.current.isActive) {
      return;
    }

    dragSelectionRef.current.isActive = false;

    // In a professional Excel-like environment, mouse drag strictly selects the range.
    // We removed the automatic applyAutoFill here to prevent accidental data overwrites
    // when the user just wants to select cells for formatting or merging.
    setNotice(`Selected range ${selectionLabel}.`);
    focusGrid();
    
    requestAnimationFrame(restoreScroll);
  };

  // Double-click: enter APPEND mode — cursor placed at end, existing content kept
  const handleCellDoubleClick = (event, row, col) => {
    event.preventDefault();
    event.stopPropagation();
    enterAppendMode(row, col);
  };

  const handleClearSheet = () => {
    if (
      Object.keys(cells).length === 0 &&
      Object.keys(cellStyles).length === 0 &&
      mergedRanges.length === 0 &&
      Object.keys(colWidths).length === 0
    ) {
      setNotice("Sheet cleared.");
        window.isAppDirty = false;
      return;
    }

    pushHistory();
    setCells({});
    setCellStyles({});
    setMergedRanges([]);
    setColWidths({});
    setSingleSelection(0, 0);
    setActiveCell({ row: 0, col: 0 });
    setEditorValue("");
    setSuggestions([]);
    setIsEditing(true);
    setNotice("Sheet cleared.");
      window.isAppDirty = false;
  };


  return <main className="sheet-page" />;
}

export default Translator;
