import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import Translator from "./Translator";
import { exportTranslations, importExcel, translateEnglishText, transliterateText } from "../services/api";
import { downloadBlobFile } from "../utils/download";

vi.mock("../services/api", () => ({
  transliterateText: vi.fn(),
  translateEnglishText: vi.fn(),
  exportTranslations: vi.fn(),
  importExcel: vi.fn(),
  exportWord: vi.fn(),
}));

vi.mock("../utils/download", () => ({
  downloadBlobFile: vi.fn(),
}));

describe("Translator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("writes selected suggestion into the same active cell", async () => {
    transliterateText.mockResolvedValue({
      result: "नमस्ते",
      suggestions: ["नमस्ते", "नमस्ते साथी", "नमस्ते साथीहरू"],
    });

    render(<Translator />);

    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "namaste" } });

    await waitFor(() => {
      expect(transliterateText).toHaveBeenCalledWith("namaste");
    });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByText("Written to A1.")).toBeInTheDocument();
    });
    expect(screen.getByTestId("cell-A1")).toHaveTextContent("नमस्ते साथी");
  });

  it("shows the Nepali correction instead of echoing the Roman query", async () => {
    transliterateText.mockResolvedValue({
      result: "बुटवल",
      suggestions: ["बुटवल"],
    });

    render(<Translator />);

    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "butwal" } });

    const suggestionList = await screen.findByRole("listbox", { name: "Live suggestions" });
    expect(within(suggestionList).getByText("बुटवल")).toBeInTheDocument();
    expect(within(suggestionList).queryByText("butwal")).not.toBeInTheDocument();
  });

  it("switches between English meaning and Roman Nepali pronunciation", async () => {
    translateEnglishText.mockResolvedValue({
      result: "विद्यालय",
      suggestions: ["विद्यालय"],
      untranslated: [],
      translatedCount: 1,
    });
    transliterateText.mockResolvedValue({
      result: "स्कूल",
      suggestions: ["स्कूल"],
    });

    render(<Translator />);
    const input = screen.getByLabelText("Editing A1");
    fireEvent.click(screen.getByRole("button", { name: "English → नेपाली" }));
    fireEvent.change(input, { target: { value: "school" } });

    let suggestionList = await screen.findByRole("listbox", { name: "Live suggestions" });
    expect(translateEnglishText).toHaveBeenCalledWith("school");
    expect(within(suggestionList).getByText("विद्यालय")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Roman → नेपाली" }));
    await waitFor(() => expect(transliterateText).toHaveBeenCalledWith("school"));
    suggestionList = await screen.findByRole("listbox", { name: "Live suggestions" });
    expect(within(suggestionList).getByText("स्कूल")).toBeInTheDocument();
  });

  it("labels partial dictionary translations and keeps unknown words visible", async () => {
    translateEnglishText.mockResolvedValue({
      result: "म माया robots!",
      suggestions: ["म माया robots!"],
      untranslated: ["robots"],
      translatedCount: 2,
    });

    render(<Translator />);
    fireEvent.click(screen.getByRole("button", { name: "English → नेपाली" }));
    fireEvent.change(screen.getByLabelText("Editing A1"), { target: { value: "I love robots!" } });

    const suggestionList = await screen.findByRole("listbox", { name: "Live suggestions" });
    expect(within(suggestionList).getByText("म माया robots!")).toBeInTheDocument();
    expect(screen.getByText(/Partial dictionary translation.*robots/)).toBeInTheDocument();
  });

  it("evaluates safe arithmetic formulas with precedence and Nepali digits", () => {
    render(<Translator />);
    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "=१+२*३" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByTestId("cell-A1")).toHaveTextContent("7");
    expect(screen.getByText("Calculated A1.")).toBeInTheDocument();
  });

  it("keeps an invalid formula in the editor instead of switching cells", () => {
    render(<Translator />);
    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "=1+alert(1)" } });
    fireEvent.mouseDown(screen.getByTestId("cell-B1"));

    expect(screen.getByLabelText("Editing A1")).toBeInTheDocument();
    expect(screen.getByText("Invalid formula in A1.")).toBeInTheDocument();
  });

  it("selects a rectangular range by dragging across cells", () => {
    render(<Translator />);

    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseEnter(screen.getByTestId("cell-B2"));
    fireEvent.mouseUp(screen.getByTestId("cell-B2"));

    for (const address of ["A1", "B1", "A2", "B2"]) {
      expect(screen.getByTestId(`cell-${address}`)).toHaveClass("selected");
    }
  });

  it("auto-scrolls the grid and extends a drag selection near its edge", () => {
    const { container } = render(<Translator />);
    const grid = container.querySelector(".sheet-container");
    grid.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 });
    Object.defineProperty(grid, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(grid, "scrollHeight", { configurable: true, value: 500 });
    Object.defineProperty(grid, "clientWidth", { configurable: true, value: 100 });
    Object.defineProperty(grid, "scrollWidth", { configurable: true, value: 500 });
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = vi.fn(() => screen.getByTestId("cell-B5"));

    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseMove(document, { clientX: 99, clientY: 99 });

    expect(grid.scrollTop).toBeGreaterThan(0);
    expect(grid.scrollLeft).toBeGreaterThan(0);
    expect(screen.getByTestId("cell-B5")).toHaveClass("selected");
    fireEvent.mouseUp(document);
    document.elementFromPoint = originalElementFromPoint;
  });

  it("extends keyboard selection with Shift and arrow keys", () => {
    render(<Translator />);
    const grid = document.querySelector(".sheet-container");
    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseUp(screen.getByTestId("cell-A1"));
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowDown", shiftKey: true });

    expect(screen.getByTestId("cell-B1")).toHaveClass("selected");
    expect(screen.getByTestId("cell-B2")).toHaveClass("selected");
    expect(screen.getByTestId("cell-B2")).toHaveClass("active");
  });

  it("merges and unmerges the selected range without leaving hidden cells behind", () => {
    render(<Translator />);

    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseEnter(screen.getByTestId("cell-B2"));
    fireEvent.mouseUp(screen.getByTestId("cell-B2"));
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));

    expect(screen.getByTestId("cell-A1")).toHaveClass("merged");
    expect(screen.queryByTestId("cell-B2")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Unmerge" }));
    expect(screen.getByTestId("cell-A1")).not.toHaveClass("merged");
    expect(screen.getByTestId("cell-B2")).toBeInTheDocument();
  });

  it("undoes a resized column width", () => {
    const { container } = render(<Translator />);
    const firstColumn = container.querySelector("colgroup").children[1];
    const resizer = container.querySelector(".col-resizer");
    expect(firstColumn.style.width).toBe("120px");

    fireEvent.mouseDown(resizer, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 165 });
    fireEvent.mouseUp(document);
    expect(firstColumn.style.width).toBe("185px");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(firstColumn.style.width).toBe("120px");
  });

  it("undoes inserted row and column dimensions", () => {
    const { container } = render(<Translator />);
    expect(container.querySelectorAll("th.column-header")).toHaveLength(8);
    expect(container.querySelectorAll("tbody > tr")).toHaveLength(18);

    fireEvent.click(screen.getByRole("button", { name: "Add column after A" }));
    expect(container.querySelectorAll("th.column-header")).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(container.querySelectorAll("th.column-header")).toHaveLength(8);

    fireEvent.click(screen.getByRole("button", { name: "Add row after 1" }));
    expect(container.querySelectorAll("tbody > tr")).toHaveLength(19);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(container.querySelectorAll("tbody > tr")).toHaveLength(18);
  });

  it("blocks multi-cell pastes across merged cells without changing undo history", () => {
    render(<Translator />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Convert Preeti" }));
    fireEvent.mouseDown(screen.getByTestId("cell-B2"));
    fireEvent.mouseEnter(screen.getByTestId("cell-C2"));
    fireEvent.mouseUp(screen.getByTestId("cell-C2"));
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));

    const clipboardEvent = (plainText) => ({
      clipboardData: { getData: (type) => (type === "text/plain" ? plainText : "") },
    });
    fireEvent.paste(document, clipboardEvent("heading"));
    expect(screen.getByTestId("cell-B2")).toHaveTextContent("heading");

    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseUp(screen.getByTestId("cell-A1"));
    fireEvent.paste(document, clipboardEvent("one\ttwo\nthree\tfour"));
    expect(screen.getByText(/Paste cancelled: the pasted range crosses merged cells/)).toBeInTheDocument();
    expect(screen.getByText("Filled Cells: 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("cell-B2")).toHaveClass("merged");
    expect(screen.getByText("Filled Cells: 0")).toBeInTheDocument();
  });

  it("reports invalid Excel imports and keeps the import control usable", async () => {
    importExcel.mockRejectedValue({ response: { data: { detail: "The workbook is invalid." } } });
    const { container } = render(<Translator />);
    const editor = screen.getByLabelText("Editing A1");
    fireEvent.change(editor, { target: { value: "=2+2" } });
    fireEvent.keyDown(editor, { key: "Enter" });

    const input = container.querySelector('input[type="file"]');
    const invalidFile = { name: "broken.xlsx" };

    fireEvent.change(input, { target: { files: [invalidFile] } });

    expect(await screen.findByText(/Import failed\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Import" })).toBeEnabled();
    expect(screen.getByTestId("cell-A1")).toHaveTextContent("4");
  });

  it("preserves imported blank-cell styles for Excel export", async () => {
    importExcel.mockResolvedValue({
      cells: [{
        row: 1,
        col: 1,
        value: null,
        style: {
          bold: true,
          italic: false,
          underline: false,
          heading: "normal",
          align: "right",
          borderWidth: "thin",
          backgroundColor: "#ffff00",
        },
      }],
      merges: [{ startRow: 1, endRow: 1, startCol: 1, endCol: 2 }],
      rowCount: 2,
      colCount: 3,
      colWidths: { 1: 152 },
    });
    exportTranslations.mockResolvedValue({ blob: new Blob(["xlsx"]), fileName: "result.xlsx" });
    const { container } = render(<Translator />);
    const input = container.querySelector('input[type="file"]');
    const file = { name: "styled-blanks.xlsx" };
    fireEvent.change(input, { target: { files: [file] } });

    await screen.findByText("Imported styled-blanks.xlsx successfully.");
    const importedCell = screen.getByTestId("cell-B2");
    expect(importedCell.style.backgroundColor).toBe("rgb(255, 255, 0)");
    expect(importedCell.style.boxShadow).toContain("1px");
    expect(importedCell).toHaveClass("merged");
    expect(screen.queryByTestId("cell-C2")).not.toBeInTheDocument();

    fireEvent.mouseDown(importedCell);
    expect(screen.getByRole("button", { name: "Bold" })).toHaveClass("active");
    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));

    await waitFor(() => expect(exportTranslations).toHaveBeenCalledTimes(1));
    const exportedCell = exportTranslations.mock.calls[0][0].cells.find(
      (cell) => cell.row === 1 && cell.col === 1,
    );
    expect(exportTranslations.mock.calls[0][0].merges).toEqual([
      { startRow: 1, endRow: 1, startCol: 1, endCol: 2 },
    ]);
    expect(exportTranslations.mock.calls[0][0].colWidths[1]).toBeCloseTo(152 / 7.59, 2);
    expect(exportedCell).toEqual(expect.objectContaining({
      nepali: "",
      style: expect.objectContaining({ bold: true, borderWidth: "thin", backgroundColor: "#ffff00" }),
    }));
  });

  it("exports filled cells to excel", async () => {
    transliterateText.mockResolvedValue({
      result: "नमस्ते",
      suggestions: ["नमस्ते"],
    });
    exportTranslations.mockResolvedValue({
      blob: new Blob(["sheet-data"]),
      fileName: "translations.xlsx",
    });

    render(<Translator />);

    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "namaste" } });

    await waitFor(() => {
      expect(transliterateText).toHaveBeenCalledWith("namaste");
    });

    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("Filled Cells: 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));

    await waitFor(() => {
      expect(exportTranslations).toHaveBeenCalledTimes(1);
    });
    expect(exportTranslations).toHaveBeenCalledWith(
      expect.objectContaining({
        cells: [expect.objectContaining({ row: 0, col: 0, nepali: "नमस्ते" })],
      }),
    );
    expect(downloadBlobFile).toHaveBeenCalledTimes(1);
  });

  it("shows an actionable export failure and keeps the sheet content", async () => {
    window.isAppDirty = false;
    exportTranslations.mockRejectedValue(new Error("The workbook service rejected the request."));
    render(<Translator />);
    const editor = screen.getByLabelText("Editing A1");
    fireEvent.change(editor, { target: { value: "=2+2" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));

    expect(await screen.findByText(/Export failed: The workbook service rejected the request/)).toBeInTheDocument();
    expect(screen.getByTestId("cell-A1")).toHaveTextContent("4");
    expect(screen.getByText("Filled Cells: 1")).toBeInTheDocument();
    expect(downloadBlobFile).not.toHaveBeenCalled();
    expect(window.isAppDirty).toBe(true);
  });

  it("includes intentionally formatted blank cells in an Excel export", async () => {
    exportTranslations.mockResolvedValue({
      blob: new Blob(["sheet-data"]),
      fileName: "translations.xlsx",
    });

    render(<Translator />);
    fireEvent.mouseDown(screen.getByTestId("cell-A1"));
    fireEvent.mouseEnter(screen.getByTestId("cell-B1"));
    fireEvent.mouseUp(screen.getByTestId("cell-B1"));
    fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));

    await waitFor(() => expect(exportTranslations).toHaveBeenCalledTimes(1));
    const payload = exportTranslations.mock.calls[0][0];
    expect(payload.cells).toEqual(expect.arrayContaining([
      expect.objectContaining({ row: 0, col: 0, nepali: "", style: expect.objectContaining({ bold: true }) }),
      expect.objectContaining({ row: 0, col: 1, nepali: "", style: expect.objectContaining({ bold: true }) }),
    ]));
  });

  it("moves to next cell on Tab after choosing suggestion", async () => {
    transliterateText.mockResolvedValue({
      result: "गौतम",
      suggestions: ["गौतम", "गौतमा"],
    });

    render(<Translator />);

    const input = screen.getByLabelText("Editing A1");
    fireEvent.change(input, { target: { value: "gautam" } });

    await waitFor(() => {
      expect(transliterateText).toHaveBeenCalledWith("gautam");
    });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Tab" });

    await waitFor(() => {
      expect(screen.getByLabelText("Editing B1")).toBeInTheDocument();
    });
    expect(screen.getByTestId("cell-A1")).toHaveTextContent("गौतम");
  });
});
