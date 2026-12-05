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
  return <main className="sheet-page" />;
}

export default Translator;
