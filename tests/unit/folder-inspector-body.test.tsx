// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import type { FolderBrowseEntry } from "../../src/shared/asset-types";
import {
  FolderInspectorBody,
  folderInspectorTypeKind,
} from "../../src/renderer/folder-inspector";
import { LocaleProvider } from "../../src/renderer/i18n";

function entry(overrides?: Partial<FolderBrowseEntry>): FolderBrowseEntry {
  return {
    folderId: "folder-1",
    parentFolderId: null,
    locationKind: "managed",
    name: "测试",
    relativePath: "测试",
    status: "available",
    directAssetCount: 19,
    recursiveAssetCount: 19,
    childFolderCount: 0,
    coverArtifactIds: [],
    coverAssetIds: [],
    linkedFolderId: null,
    ...overrides,
  };
}

function renderBody(
  entries: FolderBrowseEntry[],
  options?: {
    byteSize?: number | null;
    locale?: "zh-CN" | "en";
    onRelinkFolder?: (folderId: string) => void;
  },
): string {
  return renderToStaticMarkup(
    <LocaleProvider initialPreference={options?.locale ?? "zh-CN"}>
      <FolderInspectorBody
        byteSize={options?.byteSize === undefined ? 181534720 : options.byteSize}
        entries={entries}
        libraryId="lib-1"
        onRelinkFolder={options?.onRelinkFolder}
      />
    </LocaleProvider>,
  );
}

describe("folder inspector body", () => {
  it("matches the asset inspector: name, folder type, and label-left rows", () => {
    const html = renderBody([entry()]);
    expect(html).not.toContain(">文件夹<");
    expect(html).not.toContain("托管文件夹");
    expect(html).not.toContain("inspector-compact-info");
    expect(html).not.toContain("19 项");
    expect(html).toContain("nav-entity-glyph");
    expect(html).toContain("inspector-hero-title");
    expect(html).toContain("asset-filename-prefix");
    expect(html).toContain("inspector-raw-tech-label");
    expect(html).toContain("inspector-raw-tech-value");
    expect(html).toContain(">类型<");
    expect(html).toContain(">普通文件夹<");
    expect(html).toContain(">路径<");
    expect(html).toContain(">/根目录/测试<");
    expect(html).toContain(">测试<");
    expect(html).not.toContain("metadata-list");
    expect(html).not.toContain("micro-label");
    expect(html).not.toContain("重新连接");
  });

  it("displays linked folder type and English equivalents cleanly", () => {
    const zhHtml = renderBody([
      entry({ locationKind: "linked", linkedFolderId: "linked-root-1", status: "available" }),
    ]);
    expect(zhHtml).toContain(">链接文件夹<");
    expect(zhHtml).not.toContain("链接文件夹已离线");
    expect(zhHtml).not.toContain("重新连接");

    const enRegular = renderBody([entry()], { locale: "en" });
    expect(enRegular).toContain(">Regular Folder<");

    const enLinked = renderBody(
      [entry({ locationKind: "linked", linkedFolderId: "linked-root-1", status: "available" })],
      { locale: "en" },
    );
    expect(enLinked).toContain(">Linked Folder<");
  });

  it("shows offline status and triggers inline Reconnect for offline linked folders", async () => {
    const onRelinkFolder = vi.fn();
    const host = document.createElement("div");
    const root = createRoot(host);
    const offlineSubfolder = entry({
      folderId: "linked-sub-1",
      locationKind: "linked",
      linkedFolderId: "linked-root-99",
      status: "offline",
      name: "参考图",
      relativePath: "参考图",
    });

    try {
      await act(() =>
        root.render(
          <LocaleProvider initialPreference="zh-CN">
            <FolderInspectorBody
              byteSize={1024}
              entries={[offlineSubfolder]}
              libraryId="lib-1"
              onRelinkFolder={onRelinkFolder}
            />
          </LocaleProvider>,
        ),
      );
      expect(host.textContent).toContain("链接文件夹");
      expect(host.textContent).toContain("链接文件夹已离线");
      const reconnectButton = host.querySelector<HTMLButtonElement>(".inspector-status-action");
      expect(reconnectButton).not.toBeNull();
      expect(reconnectButton?.textContent).toBe("重新连接");
      await act(() => {
        reconnectButton?.click();
      });
      expect(onRelinkFolder).toHaveBeenCalledTimes(1);
      expect(onRelinkFolder).toHaveBeenCalledWith("linked-root-99");
    } finally {
      await act(() => root.unmount());
      host.remove();
    }
  });

  it("resolves mixed folder type kind on heterogeneous multi-selection", () => {
    expect(folderInspectorTypeKind([])).toBeNull();
    expect(folderInspectorTypeKind([entry({ locationKind: "managed" })])).toBe("managed");
    expect(folderInspectorTypeKind([entry({ locationKind: "linked" })])).toBe("linked");
    expect(
      folderInspectorTypeKind([
        entry({ folderId: "a", locationKind: "managed" }),
        entry({ folderId: "b", locationKind: "linked" }),
      ]),
    ).toBe("mixed");
  });
});
