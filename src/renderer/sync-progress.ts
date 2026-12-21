import type { SyncProgressEvent } from "../shared/protocol/responses";
import { formatBytes } from "./format-file-meta";
import type { TranslateFn } from "./i18n";

/** Compact text for the active category, plus the full breakdown for task details and settings. */
export function formatSyncProgress(event: SyncProgressEvent | null, t: TranslateFn) {
  if (!event || event.phase === "complete" || event.filesTotal === 0) return undefined;
  const { breakdown, filesDone, filesTotal, bytesDone, bytesTotal } = event;
  const ratio = Math.min(filesDone / filesTotal, 1);
  if (!breakdown) {
    // Opening a remote library still reports actual file counts.
    const summary = `${filesDone}/${filesTotal}`;
    return {
      ratio,
      summary,
      detail: t("settings.sync.transferProgress", {
        filesDone, filesTotal, bytesDone: formatBytes(bytesDone), bytesTotal: formatBytes(bytesTotal),
      }),
    };
  }

  const { current } = breakdown;
  const groups = ["originals", "metadata", "maintenance"] as const;
  const describe = (group: typeof groups[number]) =>
    t(`shell.syncCounts.${group}`, breakdown[group]);
  const summary = current === "finalizing" ? t("shell.syncCounts.finalizing") : describe(current);
  const parts = groups.filter((group) => breakdown[group].total > 0).map(describe);
  if (bytesTotal > 0) {
    parts.push(t("shell.syncCounts.bytes", {
      done: formatBytes(bytesDone),
      total: formatBytes(bytesTotal),
    }));
  }
  if (current === "finalizing") parts.unshift(summary);
  return { ratio, summary, detail: parts.join(" · ") };
}
