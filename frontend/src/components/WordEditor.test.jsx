import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import WordEditor from "./WordEditor";
import { exportWordDoc, importWordDoc, translateEnglishText, transliterateText } from "../services/api";
import { downloadBlobFile } from "../utils/download";

vi.mock("../services/api", () => ({
  transliterateText: vi.fn(),
  translateEnglishText: vi.fn(),
  exportTranslations: vi.fn(),
  importExcel: vi.fn(),
  exportWord: vi.fn(),
  exportWordDoc: vi.fn(),
  importWordDoc: vi.fn(),
}));

vi.mock("../utils/download", () => ({
  downloadBlobFile: vi.fn(),
}));

describe("WordEditor and Studio Navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    window.isAppDirty = false;
  });

  it("blocks exporting a blank document even when pagination tail exists", () => {
    render(<WordEditor />);
    fireEvent.click(screen.getByTitle("Save / Export .docx (Ctrl+S)"));

    expect(exportWordDoc).not.toHaveBeenCalled();
    expect(screen.getByText("Add content before exporting.")).toBeInTheDocument();
  });

  it("strips table decoration controls and page-tail nodes on Ctrl+S export", async () => {
    exportWordDoc.mockResolvedValue({
      blob: new Blob(["docx"]),
      fileName: "nepali_doc.docx",
    });

    render(<WordEditor />);
    const editor = screen.getByLabelText("Document editor");
    editor.innerHTML = (
      '<table><tbody><tr><td>नमस्ते<button type="button" class="table-corner-select" data-table-select-all="1">⊞</button>' +
      '<span class="table-col-resizer" data-col-resize="1"></span></td></tr></tbody></table>' +
      '<p class="page-tail"><br></p>'
    );

    fireEvent.keyDown(editor, { key: "s", ctrlKey: true });

    await waitFor(() => expect(exportWordDoc).toHaveBeenCalledTimes(1));
    const exportedHtml = exportWordDoc.mock.calls[0][0].html;
    expect(exportedHtml).toContain("नमस्ते");
    expect(exportedHtml).not.toContain("⊞");
    expect(exportedHtml).not.toContain("table-col-resizer");
    expect(exportedHtml).not.toContain("page-tail");
    expect(downloadBlobFile).toHaveBeenCalledTimes(1);
    expect(window.isAppDirty).toBe(false);
  });

  it("recovers or discards a saved local draft on startup", () => {
    localStorage.setItem(
      "lipiai.wordDraft.v1",
      JSON.stringify({
        version: 1,
        savedAt: "2026-12-05T17:00:00.000Z",
        html: "<p>बचाइएको मस्यौदा</p>",
        importedFile: "draft.docx",
        fontFamily: "Calibri, Carlito, sans-serif",
      }),
    );

    render(<WordEditor />);
    expect(screen.getByRole("dialog", { name: "Recover your document?" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Document editor").innerHTML).toContain("बचाइएको मस्यौदा");
    expect(window.isAppDirty).toBe(true);
  });

  it("updates paper scale when zoom slider changes and resets cleanly", () => {
    render(<WordEditor />);
    const editor = screen.getByLabelText("Document editor");
    const slider = screen.getByTitle("Zoom");

    fireEvent.change(slider, { target: { value: "120" } });
    expect(editor.style.transform).toBe("scale(1.2)");

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(editor.style.transform).toBe("");
  });

  it("imports a docx file and preserves word count", async () => {
    importWordDoc.mockResolvedValue({ html: "<p>नेपाल सुन्दर देश हो</p>" });

    const { container } = render(<WordEditor />);
    const fileInput = container.querySelector('input[type="file"]');
    fireEvent.change(fileInput, {
      target: { files: [new File(["docx"], "sample.docx")] },
    });

    await screen.findByText(/sample\.docx" imported/);
    expect(screen.getByLabelText("Document editor").innerHTML).toContain("नेपाल सुन्दर देश हो");
    expect(screen.getByText("4 words")).toBeInTheDocument();
    expect(window.isAppDirty).toBe(true);
  });

  it("switches between Word and Data Sheets with unsaved-changes confirmation", () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(<App />);
    fireEvent.click(screen.getByText("Word Processor"));
    expect(screen.getByLabelText("Document editor")).toBeInTheDocument();

    window.isAppDirty = true;
    fireEvent.click(screen.getByTitle("Switch to Data Sheets"));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Document editor")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Switch to Data Sheets"));
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Advanced Devanagari Spreadsheet Studio")).toBeInTheDocument();

    fireEvent.click(screen.getByTitle("Return to studio home"));
    expect(screen.getByText("Advanced Nepali Document Studio")).toBeInTheDocument();
    confirmSpy.mockRestore();
  });
});
