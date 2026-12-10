// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ViewerFailureDetails } from "../../src/renderer/ViewerFailureDetails";

vi.mock("../../src/renderer/i18n", () => ({
  useT: () => (key: string) => key,
}));

describe("ViewerFailureDetails", () => {
  let container: HTMLDivElement;
  let root: Root;
  let writeText: ReturnType<typeof vi.fn>;
  let clipboardDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    container = document.createElement("div");
    root = createRoot(container);
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    if (clipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
    vi.unstubAllGlobals();
  });

  it("keeps the error code and reason collapsed until details are opened, then copies both", async () => {
    await act(async () => {
      root.render(
        createElement(ViewerFailureDetails, {
          errorCode: "IMAGE_DECODE_FAILED",
          reason: "The image decoder rejected the file.",
        }),
      );
    });

    const details = container.querySelector("details");
    expect(details?.open).toBe(false);
    if (!details) throw new Error("Expected expandable failure details.");
    details.open = true;

    const copyButton = container.querySelector("button");
    expect(copyButton).not.toBeNull();
    await act(async () => {
      copyButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith(
      "preview.failureCode: IMAGE_DECODE_FAILED\npreview.failureReason: The image decoder rejected the file.",
    );
    expect(container.textContent).toContain("preview.failureDetailsCopied");
  });
});
