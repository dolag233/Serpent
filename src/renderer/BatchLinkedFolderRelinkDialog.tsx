import type { ReactNode } from "react";

import type {
  BatchLinkedFolderPreviewResult,
  OfflineLinkedFolderItem,
} from "../shared/linked-folder-batch-relink";
import { findCommonRootPrefix } from "../shared/linked-folder-batch-relink";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { useEscapeLayer } from "./escape-layer-stack";
import { DialogShell } from "./ui/patterns";

export interface BatchLinkedFolderRelinkDialogProps {
  open: boolean;
  offlineFolders: readonly OfflineLinkedFolderItem[];
  preview: BatchLinkedFolderPreviewResult | null;
  busy?: boolean;
  onChooseBaseDir: (oldPrefix: string | null) => void;
  onApply: () => void;
  onDismiss: () => void;
}

/**
 * Concentrated batch root-path remapping dialog for NAS / synced libraries
 * opened on another device with multiple offline linked folders.
 */
export function BatchLinkedFolderRelinkDialog({
  open,
  offlineFolders,
  preview,
  busy = false,
  onChooseBaseDir,
  onApply,
  onDismiss,
}: BatchLinkedFolderRelinkDialogProps): ReactNode {
  const t = useT();
  const visible = open && offlineFolders.length > 0;
  useEscapeLayer(visible, "app-dialog", () => {
    if (!busy) onDismiss();
  });
  if (!visible) return null;

  const commonPrefix = findCommonRootPrefix(
    offlineFolders.map((folder) => folder.absoluteRootPath),
  );
  const previewById = new Map(
    (preview?.items ?? []).map((item) => [item.folderId, item]),
  );
  const hasPreview = preview !== null && !preview.cancelled && preview.newBaseDir !== null;
  const matchedCount = preview?.matchedCount ?? 0;

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog batch-linked-relink-dialog"
        style={{ padding: 0 }}
        dialogId="batch-linked-relink-dialog"
        headerActions={
          <button
            className="dialog-close"
            disabled={busy}
            onClick={onDismiss}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={() => {
          if (!busy) onDismiss();
        }}
        title={t("dialog.batchLinkedRelink.title")}
      >
        <p className="field-help batch-linked-relink-summary">
          {t("dialog.batchLinkedRelink.summary", { count: offlineFolders.length })}
        </p>

        {commonPrefix ? (
          <div className="batch-linked-relink-meta-row">
            <span className="batch-linked-relink-meta-label">
              {t("dialog.batchLinkedRelink.commonPrefix")}
            </span>
            <code className="batch-linked-relink-path" title={commonPrefix}>
              {commonPrefix}
            </code>
          </div>
        ) : null}

        {hasPreview ? (
          <div className="batch-linked-relink-meta-row">
            <span className="batch-linked-relink-meta-label">
              {t("dialog.batchLinkedRelink.newBaseDir")}
            </span>
            <code className="batch-linked-relink-path" title={preview.newBaseDir ?? undefined}>
              {preview.newBaseDir}
            </code>
          </div>
        ) : null}

        {hasPreview ? (
          <div className="batch-linked-relink-preview-count">
            {t("dialog.batchLinkedRelink.previewSummary", {
              matched: matchedCount,
              total: offlineFolders.length,
            })}
          </div>
        ) : null}

        <ul className="batch-linked-relink-list" role="list">
          {offlineFolders.map((folder) => {
            const item = previewById.get(folder.folderId);
            return (
              <li className="batch-linked-relink-row" key={folder.folderId}>
                <div className="batch-linked-relink-row-header">
                  <span className="batch-linked-relink-folder-name">
                    <Icon name="folder" size={13} />
                    <span>{folder.displayName}</span>
                  </span>
                  {item ? (
                    <span
                      className={`batch-linked-relink-status${item.matched ? " is-matched" : " is-unmatched"}`}
                    >
                      {t(
                        item.matched
                          ? "dialog.batchLinkedRelink.matchedBadge"
                          : "dialog.batchLinkedRelink.unmatchedBadge",
                      )}
                    </span>
                  ) : null}
                </div>
                <div
                  className="batch-linked-relink-old-path"
                  title={folder.absoluteRootPath}
                >
                  {folder.absoluteRootPath}
                </div>
                {item ? (
                  <div
                    className={`batch-linked-relink-new-path${item.matched ? " is-matched" : " is-unmatched"}`}
                    title={item.candidatePath}
                  >
                    → {item.candidatePath}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>

        <div className="dialog-actions batch-linked-relink-actions">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onDismiss}
            type="button"
          >
            {t("dialog.batchLinkedRelink.later")}
          </button>
          <button
            className={hasPreview ? "secondary-button" : "primary-button"}
            disabled={busy}
            onClick={() => onChooseBaseDir(commonPrefix)}
            type="button"
          >
            <Icon name="folder" size={14} />
            {t(
              hasPreview
                ? "dialog.batchLinkedRelink.rechooseBaseDir"
                : "dialog.batchLinkedRelink.chooseBaseDir",
            )}
          </button>
          {hasPreview ? (
            <button
              className="primary-button"
              disabled={busy || matchedCount === 0}
              onClick={onApply}
              type="button"
            >
              {busy
                ? t("dialog.batchLinkedRelink.applying")
                : t("dialog.batchLinkedRelink.apply", { count: matchedCount })}
            </button>
          ) : null}
        </div>
      </DialogShell>
    </div>
  );
}
