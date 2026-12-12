import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icons";
import { useT } from "./i18n";
import { useEscapeLayer } from "./escape-layer-stack";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import { DialogShell } from "./ui/patterns";

export interface AssetDropActionBadgeState {
  readonly visible: boolean;
  readonly allowed: boolean;
  readonly icon: IconName;
  readonly text: string;
  readonly clientX: number;
  readonly clientY: number;
}

export function CrossWindowAssetDragOverlay({
  badge,
}: {
  readonly badge: AssetDropActionBadgeState | null;
}) {
  if (!badge?.visible || typeof document === "undefined") {
    return null;
  }

  const clampedX = Math.min(
    Math.max(12, Math.round(badge.clientX + 16)),
    Math.max(12, (globalThis.innerWidth || 1200) - 240),
  );
  const clampedY = Math.min(
    Math.max(12, Math.round(badge.clientY + 18)),
    Math.max(12, (globalThis.innerHeight || 800) - 48),
  );

  return createPortal(
    <div
      aria-hidden="true"
      className={`cross-window-asset-drop-badge${badge.allowed ? " is-allowed" : " is-forbidden"}`}
      data-testid="cross-window-asset-drop-badge"
      style={{
        transform: `translate3d(${clampedX}px, ${clampedY}px, 0)`,
      }}
    >
      <Icon name={badge.icon} size={14} />
      <span>{badge.text}</span>
    </div>,
    document.body,
  );
}

export function UnsavedWindowCloseDialog({
  open,
  summary,
  onKeepEditing,
  onDiscardAndClose,
}: {
  readonly open: boolean;
  readonly summary: string | null;
  readonly onKeepEditing: () => void;
  readonly onDiscardAndClose: () => void;
}) {
  const t = useT();
  useDialogFocusTrap(open);
  useEscapeLayer(open, "nested-dialog", onKeepEditing);

  if (!open) return null;

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog"
        dialogId="unsaved-window-close-dialog"
        onRequestClose={onKeepEditing}
        style={{ padding: 0 }}
        title={t("shell.unsavedWindowCloseTitle")}
      >
        <p className="dialog-body-copy">
          {summary
            ? t("shell.unsavedWindowCloseBody", { summary })
            : t("shell.unsavedWindowCloseBodyGeneric")}
        </p>
        <div className="dialog-actions">
          <button
            className="secondary-button"
            onClick={onKeepEditing}
            type="button"
          >
            {t("settings.unsavedKeepEditing")}
          </button>
          <button
            className="primary-button is-danger"
            onClick={onDiscardAndClose}
            type="button"
          >
            {t("shell.discardAndCloseWindow")}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
