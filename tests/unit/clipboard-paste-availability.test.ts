import { expect, it } from "vitest";
import { canPasteIntoLibrary } from "../../src/main/clipboard-paste-availability";

it.each([
  ["PNG", "", true],
  ["CF_HDROP", "", true],
  ["public.file-url", "", true],
  ["text/html", '<img src="data:image/png;base64,YQ==">', true],
  ["text/html", '<img src="file:///fixture.png">', true],
  ["text/plain", "https://example.org/", true],
  ["text/plain", "Notes", false],
  ["", "", false],
] as const)("tests paste availability for %s %s", (format, value, expected) => {
  expect(canPasteIntoLibrary({
    availableFormats: () => format ? [format] : [],
    has: () => false,
    readBookmark: () => ({ title: "", url: "" }),
    readText: () => format === "text/plain" ? value : "",
    readHTML: () => format === "text/html" ? value : "",
  })).toBe(expected);
});
