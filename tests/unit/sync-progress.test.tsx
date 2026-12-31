import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { parseSyncProgressEvent, type SyncProgressEvent } from "../../src/shared/protocol/responses";
import { catalogs, createTranslator, LocaleProvider } from "../../src/renderer/i18n";
import { formatSyncProgress } from "../../src/renderer/sync-progress";
import { UnifiedJobsProgressBanner } from "../../src/renderer/UnifiedJobsProgressBanner";

const zh = createTranslator(catalogs["zh-CN"]);
const en = createTranslator(catalogs.en);
const event: SyncProgressEvent = {
  type: "sync.progress", phase: "run", libraryId: "fixture",
  filesDone: 12, filesTotal: 201, bytesDone: 1024, bytesTotal: 4096,
  breakdown: {
    current: "originals",
    originals: { done: 12, total: 100 },
    metadata: { done: 0, total: 100 },
    maintenance: { done: 0, total: 1 },
  },
};

function banner(progress: SyncProgressEvent) {
  const view = formatSyncProgress(progress, zh)!;
  return renderToStaticMarkup(createElement(LocaleProvider, {
    initialPreference: "zh-CN",
    children: createElement(UnifiedJobsProgressBanner, {
      items: [{
        id: "sync", category: "sync", status: "running", title: zh("shell.syncStateSyncing"),
        detail: view.summary, progress: view.ratio,
      }],
      onCollapse: () => {}, onOpenDetails: () => {},
    }),
  }));
}

test("shows the current category beside overall progress and all planned categories in details", () => {
  const html = banner(event);
  expect(html).toContain("原文件 12/100");
  expect(html).toContain("总进度 6%");
  expect(html).not.toContain("12/201");
  expect(formatSyncProgress(event, en)?.detail).toBe(
    "Originals 12/100 · Metadata 0/100 · Maintenance 0/1 · Processed 1.0 KB/4.0 KB",
  );
});

test("keeps metadata-only runs visible and avoids rounding up to 100% while work remains", () => {
  const meta: SyncProgressEvent = {
    ...event, filesDone: 999, filesTotal: 1000, bytesDone: 0, bytesTotal: 0,
    breakdown: {
      current: "metadata",
      originals: { done: 0, total: 0 },
      metadata: { done: 999, total: 1000 },
      maintenance: { done: 0, total: 0 },
    },
  };
  expect(formatSyncProgress(meta, zh)?.detail).toBe("元数据 999/1000");
  expect(banner(meta)).toContain("总进度 99%");
  expect(formatSyncProgress({
    ...meta, filesDone: 1000,
    breakdown: { ...meta.breakdown!, current: "finalizing", metadata: { done: 1000, total: 1000 } },
  }, en)?.summary).toBe("Saving sync state");
});

test("keeps remote-open file progress and hides empty or finished runs", () => {
  const legacy = parseSyncProgressEvent({
    type: "sync.progress", phase: "run", libraryId: "fixture",
    filesDone: 3, filesTotal: 8, bytesDone: 3, bytesTotal: 8,
  });
  expect(formatSyncProgress(legacy, en)?.summary).toBe("3/8");
  expect(formatSyncProgress({ ...legacy, filesTotal: 0, filesDone: 0 }, en)).toBeUndefined();
  expect(formatSyncProgress({ ...event, phase: "complete" }, en)).toBeUndefined();
  expect(() => parseSyncProgressEvent({ ...event, breakdown: { ...event.breakdown, current: "bogus" } })).toThrow();
});

test("job banner actions are icon only, accessible and collapse is last", () => {
  const html = renderToStaticMarkup(createElement(LocaleProvider, {
    initialPreference: "zh-CN",
    children: createElement(UnifiedJobsProgressBanner, {
      items: [{ id: "job", title: "Analysis", category: "ai", status: "running", onStop: () => {} }],
      onCollapse: () => {}, onOpenDetails: () => {}, onStopAll: () => {},
    }),
  }));
  const actions = html.match(/<button.*?<\/button>/g) ?? [];
  expect(actions.map(action => action.match(/aria-label="([^"]+)"/)?.[1])).toEqual(["详情", "停止任务", "收起"]);
  expect(actions[1]).toContain('class="unified-jobs-btn is-stop"');
  expect(actions[1]).toContain('width="24"');
  for (const action of actions) {
    expect(action).toContain("<svg");
    expect(action).toContain("data-hover-tip=");
    expect(action.replace(/<[^>]+>/g, "")).toBe("");
  }
});
