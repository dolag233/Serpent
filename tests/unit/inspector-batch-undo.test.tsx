// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../src/renderer/i18n";
import {
  createToastNotifications,
  TOAST_NOTICE_DURATION_MS,
  type ToastNoticeOptions,
} from "../../src/renderer/toast-notifications";
import { formatBatchMetadataNotice } from "../../src/renderer/batch-tag-notice";
import { useInspectorMultiEdit } from "../../src/renderer/use-inspector-multi-edit";
import { assetMetadataResultSchema } from "../../src/shared/asset-types";
import type { SerpentLibraryApi } from "../../src/shared/library-api";

describe("inspector batch metadata toast + 5s undo", () => {
  it("formats affected asset count for batch description, favorite, URL, and author edits", () => {
    expect(formatBatchMetadataNotice({ description: "note" }, 12, "zh-CN")).toBe(
      "已为 12 项资产更新备注。",
    );
    expect(formatBatchMetadataNotice({ favorite: true }, 5, "zh-CN")).toBe(
      "已为 5 项资产设为喜欢。",
    );
    expect(formatBatchMetadataNotice({ favorite: false }, 5, "zh-CN")).toBe(
      "已为 5 项资产取消喜欢。",
    );
    expect(formatBatchMetadataNotice({ sourcePageUrl: "https://example.com" }, 4, "zh-CN")).toBe(
      "已为 4 项资产更新链接。",
    );
    expect(formatBatchMetadataNotice({ author: "Alice" }, 3, "zh-CN")).toBe(
      "已为 3 项资产更新作者。",
    );
    expect(formatBatchMetadataNotice({ description: "note" }, 12, "en")).toBe(
      "update notes for 12 assets.",
    );
  });

  it("emits affected count + historyEntryId toast for batch rating across multiple assets", async () => {
    const root = createRoot(document.createElement("div"));
    const cache = new Map(
      ["a", "b"].map((assetId) => [
        assetId,
        assetMetadataResultSchema.parse({
          assetId,
          description: null,
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: null,
          author: null,
          entityVersion: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ]),
    );
    const setNotice = vi.fn();
    const api = {
      setAssetsRating: vi.fn(async () => ({
        ok: true as const,
        value: { skipped: [], historyEntryId: "hist-rating-1" },
      })),
    } as unknown as SerpentLibraryApi;

    let multi!: ReturnType<typeof useInspectorMultiEdit>;
    function Harness() {
      const metadataByAssetRef = useRef(cache);
      const metadataConflictAssetIdsRef = useRef(new Set<string>());
      const selectedAssetIdRef = useRef<string | undefined>("a");
      multi = useInspectorMultiEdit({
        api,
        library: { libraryId: "lib-1", displayPath: "/lib", displayName: "Lib" },
        selectedAssetIds: ["a", "b"],
        selectedAssetIdRef,
        metadataByAssetRef,
        metadataConflictAssetIdsRef,
        setEditDescription: vi.fn(),
        setEditRating: vi.fn(),
        setEditFavorite: vi.fn(),
        setEditSourceUrl: vi.fn(),
        setEditAuthor: vi.fn(),
        setAssetMetadata: vi.fn(),
        setAssets: vi.fn(),
        setTrashedAssets: vi.fn(),
        setNotice,
        setError: vi.fn(),
      });
      return null;
    }

    try {
      await act(() => root.render(<LocaleProvider initialPreference="zh-CN"><Harness /></LocaleProvider>));
      await act(() => multi.batchSetRatingForSelection(4, ["a", "b"]));
      expect(setNotice).toHaveBeenCalledWith(
        "已为 2 项资产设置评分 4 分。",
        "hist-rating-1",
      );
    } finally {
      await act(() => root.unmount());
    }
  });

  it("emits affected count + Undo handler for batch metadata edits and restores previous values", async () => {
    const root = createRoot(document.createElement("div"));
    const cache = new Map([
      [
        "a",
        assetMetadataResultSchema.parse({
          assetId: "a",
          description: "old-a",
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: "https://old-a.example",
          author: "Author A",
          entityVersion: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ],
      [
        "b",
        assetMetadataResultSchema.parse({
          assetId: "b",
          description: "old-b",
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: "https://old-b.example",
          author: "Author B",
          entityVersion: 2,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ],
    ]);

    const setAssetMetadata = vi.fn(
      async (input: {
        assetId: string;
        expectedVersion: number;
        author?: string;
      }) => {
        const prev = cache.get(input.assetId)!;
        const next = {
          ...prev,
          author: input.author === "" ? null : (input.author ?? prev.author),
          entityVersion: input.expectedVersion + 1,
        };
        return { ok: true as const, value: next };
      },
    );
    const api = { setAssetMetadata } as unknown as SerpentLibraryApi;
    const setNotice = vi.fn();

    let multi!: ReturnType<typeof useInspectorMultiEdit>;
    function Harness() {
      const metadataByAssetRef = useRef(cache);
      const metadataConflictAssetIdsRef = useRef(new Set<string>());
      const selectedAssetIdRef = useRef<string | undefined>("a");
      multi = useInspectorMultiEdit({
        api,
        library: { libraryId: "lib-1", displayPath: "/lib", displayName: "Lib" },
        selectedAssetIds: ["a", "b"],
        selectedAssetIdRef,
        metadataByAssetRef,
        metadataConflictAssetIdsRef,
        setEditDescription: vi.fn(),
        setEditRating: vi.fn(),
        setEditFavorite: vi.fn(),
        setEditSourceUrl: vi.fn(),
        setEditAuthor: vi.fn(),
        setAssetMetadata: vi.fn(),
        setAssets: vi.fn(),
        setTrashedAssets: vi.fn(),
        setNotice,
        setError: vi.fn(),
      });
      return null;
    }

    try {
      await act(() => root.render(<LocaleProvider initialPreference="zh-CN"><Harness /></LocaleProvider>));
      await act(() => multi.saveMetadataForSelection(["a", "b"], { author: "Unified" }));

      expect(cache.get("a")?.author).toBe("Unified");
      expect(cache.get("b")?.author).toBe("Unified");
      expect(setNotice).toHaveBeenCalledTimes(1);
      const [noticeText, noticeOptions] = setNotice.mock.calls[0] as [
        string,
        ToastNoticeOptions | undefined,
      ];
      expect(noticeText).toBe("已为 2 项资产更新作者。");
      expect(typeof noticeOptions?.onUndo).toBe("function");

      await act(async () => {
        await noticeOptions?.onUndo?.();
      });

      expect(cache.get("a")?.author).toBe("Author A");
      expect(cache.get("b")?.author).toBe("Author B");
      expect(setNotice).toHaveBeenLastCalledWith("已撤回上一步操作（2 项）。");
    } finally {
      await act(() => root.unmount());
    }
  });

  it("retains custom onUndo callback on notice toast for the 5-second window", () => {
    vi.useFakeTimers();
    try {
      const controller = createToastNotifications();
      const onUndo = vi.fn();
      controller.setNotice("已为 3 项资产更新备注。", { onUndo });
      expect(controller.getSnapshot().renderedStack[0]?.onUndo).toBe(onUndo);
      expect(TOAST_NOTICE_DURATION_MS).toBe(5_000);
      vi.advanceTimersByTime(4_999);
      expect(controller.getSnapshot().renderedStack[0]?.closing).toBe(false);
      vi.advanceTimersByTime(1);
      expect(controller.getSnapshot().renderedStack[0]?.closing).toBe(true);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("guards against duplicate Undo clicks and reports error when Undo fails", async () => {
    const root = createRoot(document.createElement("div"));
    const cache = new Map([
      [
        "a",
        assetMetadataResultSchema.parse({
          assetId: "a",
          description: "old-a",
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: null,
          author: "Author A",
          entityVersion: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ],
      [
        "b",
        assetMetadataResultSchema.parse({
          assetId: "b",
          description: "old-b",
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: null,
          author: "Author B",
          entityVersion: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ],
    ]);

    let failUndo = false;
    const setAssetMetadata = vi.fn(
      async (input: { assetId: string; expectedVersion: number; author?: string }) => {
        if (failUndo) {
          return {
            ok: false as const,
            error: { code: "VERSION_CONFLICT" as const, message: "conflict" },
          };
        }
        const prev = cache.get(input.assetId)!;
        return {
          ok: true as const,
          value: {
            ...prev,
            author: input.author ?? prev.author,
            entityVersion: input.expectedVersion + 1,
          },
        };
      },
    );
    const api = { setAssetMetadata } as unknown as SerpentLibraryApi;
    const setNotice = vi.fn();
    const setError = vi.fn();

    let multi!: ReturnType<typeof useInspectorMultiEdit>;
    function Harness() {
      const metadataByAssetRef = useRef(cache);
      const metadataConflictAssetIdsRef = useRef(new Set<string>());
      const selectedAssetIdRef = useRef<string | undefined>("a");
      multi = useInspectorMultiEdit({
        api,
        library: { libraryId: "lib-1", displayPath: "/lib", displayName: "Lib" },
        selectedAssetIds: ["a", "b"],
        selectedAssetIdRef,
        metadataByAssetRef,
        metadataConflictAssetIdsRef,
        setEditDescription: vi.fn(),
        setEditRating: vi.fn(),
        setEditFavorite: vi.fn(),
        setEditSourceUrl: vi.fn(),
        setEditAuthor: vi.fn(),
        setAssetMetadata: vi.fn(),
        setAssets: vi.fn(),
        setTrashedAssets: vi.fn(),
        setNotice,
        setError,
      });
      return null;
    }

    try {
      await act(() => root.render(<LocaleProvider initialPreference="zh-CN"><Harness /></LocaleProvider>));
      await act(() => multi.saveMetadataForSelection(["a", "b"], { author: "New" }));
      const [, noticeOptions] = setNotice.mock.calls[0] as [string, ToastNoticeOptions];

      // Trigger failure on Undo and invoke twice to verify idempotency + error notice
      failUndo = true;
      const callsBeforeUndo = setAssetMetadata.mock.calls.length;
      await act(async () => {
        await Promise.all([noticeOptions.onUndo?.(), noticeOptions.onUndo?.()]);
      });
      expect(setAssetMetadata.mock.calls.length - callsBeforeUndo).toBe(2);
      expect(setError).toHaveBeenCalledWith("无法撤回上一步操作。");
    } finally {
      await act(() => root.unmount());
    }
  });

  it("keeps single-asset metadata edits free of batch wording", async () => {
    const root = createRoot(document.createElement("div"));
    const cache = new Map([
      [
        "a",
        assetMetadataResultSchema.parse({
          assetId: "a",
          description: "old",
          rating: 0,
          favorite: false,
          palette: null,
          sourcePageUrl: null,
          author: null,
          entityVersion: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        }),
      ],
    ]);
    const api = {
      setAssetMetadata: vi.fn(async () => ({
        ok: true as const,
        value: { ...cache.get("a")!, description: "new", entityVersion: 2, historyEntryId: "hist-single-1" },
      })),
    } as unknown as SerpentLibraryApi;
    const setNotice = vi.fn();

    let multi!: ReturnType<typeof useInspectorMultiEdit>;
    function Harness() {
      const metadataByAssetRef = useRef(cache);
      const metadataConflictAssetIdsRef = useRef(new Set<string>());
      const selectedAssetIdRef = useRef<string | undefined>("a");
      multi = useInspectorMultiEdit({
        api,
        library: { libraryId: "lib-1", displayPath: "/lib", displayName: "Lib" },
        selectedAssetIds: ["a"],
        selectedAssetIdRef,
        metadataByAssetRef,
        metadataConflictAssetIdsRef,
        setEditDescription: vi.fn(),
        setEditRating: vi.fn(),
        setEditFavorite: vi.fn(),
        setEditSourceUrl: vi.fn(),
        setEditAuthor: vi.fn(),
        setAssetMetadata: vi.fn(),
        setAssets: vi.fn(),
        setTrashedAssets: vi.fn(),
        setNotice,
        setError: vi.fn(),
      });
      return null;
    }

    try {
      await act(() => root.render(<LocaleProvider initialPreference="zh-CN"><Harness /></LocaleProvider>));
      await act(() => multi.saveMetadataForSelection(["a"], { description: "new" }));
      expect(setNotice).toHaveBeenCalledWith("元数据已保存。", "hist-single-1");
    } finally {
      await act(() => root.unmount());
    }
  });
});
