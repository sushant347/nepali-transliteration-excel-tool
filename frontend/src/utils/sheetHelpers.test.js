import { describe, expect, it } from "vitest";

import {
  buildCellKey,
  columnLabelFromIndex,
  evaluateMathExpression,
  extractTrailingRomanToken,
  isDefaultStyle,
  isRomanQuery,
  normalizeRange,
  parseCellKey,
  parseNumericValue,
  rangesOverlap,
  toCellLabel,
  toNepaliDigits,
  DEFAULT_STYLE,
} from "./sheetHelpers";

describe("sheet helpers", () => {
  it("builds spreadsheet labels like Excel", () => {
    expect(columnLabelFromIndex(0)).toBe("A");
    expect(columnLabelFromIndex(25)).toBe("Z");
    expect(columnLabelFromIndex(26)).toBe("AA");
    expect(toCellLabel(2, 27)).toBe("AB3");
  });

  it("round-trips cell keys", () => {
    expect(parseCellKey(buildCellKey(4, 7))).toEqual({ row: 4, col: 7 });
  });

  it("normalizes drag ranges regardless of direction", () => {
    expect(normalizeRange({ start: { row: 3, col: 5 }, end: { row: 1, col: 2 } })).toEqual({
      minRow: 1, maxRow: 3, minCol: 2, maxCol: 5,
    });
    expect(normalizeRange(null)).toBeNull();
  });

  it("detects overlapping merge ranges", () => {
    const a = { startRow: 0, endRow: 1, startCol: 0, endCol: 1 };
    expect(rangesOverlap(a, { startRow: 1, endRow: 2, startCol: 1, endCol: 2 })).toBe(true);
    expect(rangesOverlap(a, { startRow: 2, endRow: 3, startCol: 0, endCol: 1 })).toBe(false);
  });

  it("recognises the default style only", () => {
    expect(isDefaultStyle(DEFAULT_STYLE)).toBe(true);
    expect(isDefaultStyle({ ...DEFAULT_STYLE, bold: true })).toBe(false);
    expect(isDefaultStyle({ ...DEFAULT_STYLE, backgroundColor: "#ffff00" })).toBe(false);
  });

  it("evaluates arithmetic safely, including Nepali digits", () => {
    expect(evaluateMathExpression("2+3*4")).toBe(14);
    expect(evaluateMathExpression("(2+3)*4")).toBe(20);
    expect(evaluateMathExpression("२+३")).toBe(5);
    expect(evaluateMathExpression("-(1+1)")).toBe(-2);
    expect(evaluateMathExpression("1/0")).toBeNull();
    expect(evaluateMathExpression("2+")).toBeNull();
    expect(evaluateMathExpression("alert(1)")).toBeNull();
    expect(evaluateMathExpression("(1+2")).toBeNull();
  });

  it("converts and parses digits", () => {
    expect(toNepaliDigits("2026")).toBe("२०२६");
    expect(parseNumericValue("१२.५")).toBe(12.5);
    expect(parseNumericValue("abc")).toBeNull();
    expect(parseNumericValue("")).toBeNull();
  });

  it("classifies Roman queries and splits trailing tokens", () => {
    expect(isRomanQuery("namaste")).toBe(true);
    expect(isRomanQuery("नमस्ते")).toBe(false);
    expect(isRomanQuery("123")).toBe(false);
    expect(extractTrailingRomanToken("नमस्ते sathi")).toEqual({ prefix: "नमस्ते", query: " sathi" });
  });
});
