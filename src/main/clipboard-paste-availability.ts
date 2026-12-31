import { DIB_REGISTERED_FORMATS, PNG_REGISTERED_FORMATS, extractClipboardHtmlImageSources } from "./desktop-ingestion";
import type { Clipboard } from "electron";
import { extractOnlineLinkFromClipboard } from "../shared/online-assets";

// Never decode an image or enumerate file paths just to build a context menu.
export function canPasteIntoLibrary(
  source: Pick<Clipboard, "availableFormats" | "has" | "readText" | "readHTML" | "readBookmark">,
): boolean {
  try {
    const formats = source.availableFormats();
    if (formats.some(format => format.startsWith("image/") || format === "text/uri-list")) return true;
    if (["NSFilenamesPboardType", "public.file-url", "CF_HDROP", "FileNameW", ...PNG_REGISTERED_FORMATS, ...DIB_REGISTERED_FORMATS]
      .some(format => formats.includes(format) || source.has(format))) return true;
    if (!formats.some(format => format === "text/plain" || format === "text/html" || format === "public.url")) return false;
    const html = formats.includes("text/html") ? source.readHTML() : "";
    if (html) {
      const { dataUrls, filePaths } = extractClipboardHtmlImageSources(html);
      if (dataUrls.length || filePaths.length) return true;
    }
    let bookmark = null;
    try { bookmark = source.readBookmark(); } catch { /* Unsupported on some platforms. */ }
    return extractOnlineLinkFromClipboard(source.readText(), html, bookmark) !== null;
  } catch {
    return false;
  }
}
