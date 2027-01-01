// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../src/renderer/i18n";
import { ViewerContextMenu } from "../../src/renderer/ViewerContextMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe("ViewerContextMenu", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
    vi.restoreAllMocks();
  });

  it("offers asset copy with the platform shortcut and runs it", async () => {
    const onCopy = vi.fn();
    const onClose = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          {
            initialPreference: "zh-CN",
            children: createElement(ViewerContextMenu, {
              copyShortcut: "⌘C",
              flipHorizontal: false,
              flipVertical: false,
              fitShortcut: "Numpad .",
              isFullscreen: false,
              onCopy,
              onClose,
              onFit: () => undefined,
              onFlipHorizontal: () => undefined,
              onFlipVertical: () => undefined,
              onFullscreen: () => undefined,
              onRotate: () => undefined,
              onRotateCounterClockwise: () => undefined,
              position: { x: 20, y: 20 },
              transformable: true,
            }),
          },
        ),
      );
    });

    const copyItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("复制资产"));

    expect(copyItem?.textContent).toContain("⌘C");
    await act(async () => {
      copyItem?.click();
    });
    expect(onCopy).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers copy file path with the current shortcut label", async () => {
    const onCopyFilePath = vi.fn();
    const onClose = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          {
            initialPreference: "zh-CN",
            children: createElement(ViewerContextMenu, {
              copyShortcut: "Ctrl+C",
              copyPathShortcut: "Ctrl+Alt+P",
              flipHorizontal: false,
              flipVertical: false,
              isFullscreen: false,
              onCopy: () => undefined,
              onCopyFilePath,
              onClose,
              onFit: () => undefined,
              onFlipHorizontal: () => undefined,
              onFlipVertical: () => undefined,
              onFullscreen: () => undefined,
              onRotate: () => undefined,
              onRotateCounterClockwise: () => undefined,
              position: { x: 20, y: 20 },
              transformable: false,
            }),
          },
        ),
      );
    });

    const copyPathItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("复制文件路径"));

    expect(copyPathItem?.textContent).toContain("Ctrl+Alt+P");
    await act(async () => {
      copyPathItem?.click();
    });
    expect(onCopyFilePath).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows the configured move-to-trash shortcut and omits it when unassigned", async () => {
    const renderTrashMenu = async (trashShortcut: string | null) => {
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
      await act(async () => {
        root?.render(
          createElement(
            LocaleProvider,
            {
              initialPreference: "zh-CN",
              children: createElement(ViewerContextMenu, {
                copyShortcut: "⌘C",
                flipHorizontal: false,
                flipVertical: false,
                isFullscreen: false,
                onCopy: () => undefined,
                onClose: () => undefined,
                onFit: () => undefined,
                onFlipHorizontal: () => undefined,
                onFlipVertical: () => undefined,
                onFullscreen: () => undefined,
                onRotate: () => undefined,
                onRotateCounterClockwise: () => undefined,
                position: { x: 20, y: 20 },
                transformable: false,
                canTrash: true,
                onTrash: () => undefined,
                trashShortcut,
              }),
            },
          ),
        );
      });
    };

    await renderTrashMenu("⌘⌫");
    const trashItem = () =>
      Array.from(container!.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.includes("移入回收站"),
      );
    expect(trashItem()?.textContent).toContain("⌘⌫");
    expect(trashItem()?.textContent).not.toContain("Delete");

    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;

    await renderTrashMenu(null);
    expect(trashItem()?.textContent).not.toContain("Delete");
    expect(trashItem()?.querySelector(".context-menu-item-shortcut")).toBeNull();
  });

  it("offers the one-to-one zoom action and explains when it still uses preview pixels", async () => {
    const onToggle = vi.fn();
    const onClose = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          {
            initialPreference: "zh-CN",
            children: createElement(ViewerContextMenu, {
              copyShortcut: "⌘C",
              flipHorizontal: false,
              flipVertical: false,
              isFullscreen: false,
              onCopy: () => undefined,
              onClose,
              onFit: () => undefined,
              onFlipHorizontal: () => undefined,
              onFlipVertical: () => undefined,
              onFullscreen: () => undefined,
              onRotate: () => undefined,
              onRotateCounterClockwise: () => undefined,
              position: { x: 20, y: 20 },
              transformable: true,
              oneToOneZoom: {
                originalReady: false,
                active: false,
                onToggle,
              },
            }),
          },
        ),
      );
    });

    const zoomItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("100%"));

    expect(zoomItem?.textContent).toContain("预览像素（原图尚未就绪）");
    const zoomGroup = zoomItem?.closest('[role="group"]');
    expect(zoomGroup?.textContent).toContain("适应");
    expect(zoomGroup?.textContent).toContain("全屏");
    expect(zoomGroup?.textContent).not.toContain("复制资产");
    expect(zoomGroup?.textContent).not.toContain("旋转");
    await act(async () => {
      zoomItem?.click();
    });
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("marks the one-to-one action active when the parent reports that zoom state", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          {
            initialPreference: "zh-CN",
            children: createElement(ViewerContextMenu, {
              copyShortcut: "⌘C",
              flipHorizontal: false,
              flipVertical: false,
              isFullscreen: false,
              onCopy: () => undefined,
              onClose: () => undefined,
              onFit: () => undefined,
              onFlipHorizontal: () => undefined,
              onFlipVertical: () => undefined,
              onFullscreen: () => undefined,
              onRotate: () => undefined,
              onRotateCounterClockwise: () => undefined,
              position: { x: 20, y: 20 },
              transformable: true,
              oneToOneZoom: {
                originalReady: true,
                active: true,
                onToggle: () => undefined,
              },
            }),
          },
        ),
      );
    });

    const zoomItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button"),
    ).find((button) => button.textContent?.includes("100%"));

    expect(zoomItem?.classList.contains("is-active")).toBe(true);
    expect(zoomItem?.textContent).not.toContain("预览像素");
  });
});
