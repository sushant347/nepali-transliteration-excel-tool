import { beforeEach, describe, expect, it, vi } from "vitest";

const { post } = vi.hoisted(() => ({ post: vi.fn() }));

vi.mock("axios", () => ({
  default: {
    create: () => ({ get: vi.fn(), post }),
  },
}));

import { exportWordDoc, importWordDoc } from "./api";

describe("Word document API errors", () => {
  beforeEach(() => {
    post.mockReset();
  });

  it("uses the backend detail when document export returns a Blob error", async () => {
    const body = JSON.stringify({ detail: "The document is too large." });
    const errorBlob = new Blob([body], { type: "application/json" });
    errorBlob.text = () => Promise.resolve(body);
    post.mockRejectedValue({
      response: { data: errorBlob },
    });

    await expect(exportWordDoc({ html: "<p>text</p>" })).rejects.toThrow(
      "The document is too large.",
    );
  });

  it("uses the backend detail when document import fails", async () => {
    post.mockRejectedValue({
      response: { data: { detail: "Only .docx files are supported." } },
    });

    await expect(importWordDoc(new File(["invalid"], "document.doc"))).rejects.toThrow(
      "Only .docx files are supported.",
    );
  });
});
