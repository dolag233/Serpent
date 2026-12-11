// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ImportSpaceDialog } from "../../src/renderer/ImportSpaceDialog";

function markup(importFirstCount: number): string {
  return renderToStaticMarkup(
    createElement(ImportSpaceDialog, {
      open: true,
      title: "Not enough space",
      description: "Need 12 GB, available 8 GB.",
      importFirstLabel: "Import first 4 items",
      importingLabel: "Importing…",
      cancelLabel: "Cancel",
      importFirstCount,
      onImportFirst: vi.fn(),
      onCancel: vi.fn(),
    }),
  );
}

describe("ImportSpaceDialog", () => {
  it("offers only a fitting prefix or cancel", () => {
    const html = markup(4);

    expect(html).toContain("Need 12 GB, available 8 GB.");
    expect(html).toContain("Import first 4 items");
    expect(html).toContain("Cancel");
    expect(html.match(/<button\b/g)).toHaveLength(2);
    expect(html).not.toContain("Import all");
  });

  it("disables importing when even the first item cannot fit", () => {
    expect(markup(0)).toMatch(/disabled=""/);
  });

  it("renders nothing when closed", () => {
    const html = renderToStaticMarkup(
      createElement(ImportSpaceDialog, {
        open: false,
        title: "Not enough space",
        description: "Need 12 GB, available 8 GB.",
        importFirstLabel: "Import first 4 items",
        importingLabel: "Importing…",
        cancelLabel: "Cancel",
        importFirstCount: 4,
        onImportFirst: vi.fn(),
        onCancel: vi.fn(),
      }),
    );

    expect(html).toBe("");
  });
});
