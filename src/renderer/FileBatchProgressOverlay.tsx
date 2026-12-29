import type { FileBatchProgressEvent } from "../shared/protocol/responses";
import { BlockingProgressOverlay } from "./BlockingProgressOverlay";
import { useT } from "./i18n";

export function FileBatchProgressOverlay({ progress, onDismiss }: {
  progress: FileBatchProgressEvent;
  onDismiss: () => void;
}) {
  const t = useT();
  const { phase, kind, filesProcessed: processed, totalFiles: total } = progress;
  const detail = phase === "prepare"
    ? t("progress.checkingBatch", { total })
    : phase === "saving"
      ? t("progress.savingBatch")
      : t("progress.deletingFiles", { processed, total });
  return (
    <BlockingProgressOverlay
      kind="file-batch"
      title={t(kind === "move" ? "progress.movingFiles" : "progress.renamingFiles")}
      detail={detail}
      indeterminate={phase !== "run"}
      max={total}
      value={processed}
      cancelLabel={t("progress.hideBatch")}
      onCancel={onDismiss}
    />
  );
}
