// @vitest-environment happy-dom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { FileBatchProgressOverlay } from "../../src/renderer/FileBatchProgressOverlay";
import { LocaleProvider } from "../../src/renderer/i18n";

it.each([
  ["move", "prepare", "正在移动文件", "正在检查 9713 个文件"],
  ["rename", "run", "正在重命名文件", "已处理 150/9713"],
  ["move", "saving", "正在移动文件", "正在保存更改"],
] as const)("shows %s / %s without offering cancellation", (kind, phase, title, detail) => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, {
    initialPreference: "zh-CN",
    children: createElement(FileBatchProgressOverlay, {
      onDismiss: vi.fn(),
      progress: {
        type: "asset.fileOperation.progress", operationId: "operation", libraryId: "library",
        kind, phase, filesProcessed: 150, totalFiles: 9713,
      },
    }),
  }));
  expect(html).toContain(title);
  expect(html).toContain(detail);
  expect(html).toContain("隐藏进度");
  expect(html).not.toContain("取消");
});
