import { Icon } from "./Icons";
import { IconActionButton } from "./icon-action-button";
import { useT } from "./i18n";
import type { ToastMessage } from "./toast-notifications";
import { Notice } from "./ui/patterns";

export interface WorkspaceNoticeBannerProps {
  readonly message: ToastMessage;
  readonly toastId: number;
  readonly closing: boolean;
  readonly undoLabel?: string;
  readonly onUndo?: () => void;
  readonly onDismiss: () => void;
  readonly onTransitionEnd: (event: React.TransitionEvent) => void;
}

/**
 * Unified top-center shell notice for info/warning/error (Serpent-ss1k / nlji).
 * Reuses Serpent's native IconActionButton glyph for undo, and renders quiet
 * borderless inline action links when error/task notices carry follow-up actions.
 */
export function WorkspaceNoticeBanner({
  message,
  toastId,
  closing,
  undoLabel,
  onUndo,
  onDismiss,
  onTransitionEnd,
}: WorkspaceNoticeBannerProps) {
  const t = useT();
  const iconName =
    message.kind === "error" || message.kind === "warning" ? "warning" : "info";
  const resolvedUndoLabel = message.undoLabel ?? undoLabel;
  const resolvedOnUndo = message.onUndo ?? onUndo;
  const hasActions = Boolean(
    (resolvedUndoLabel && resolvedOnUndo) ||
      message.action ||
      message.secondaryAction,
  );
  return (
    <Notice
      actions={
        hasActions ? (
          <span className="workspace-notice-actions">
            {message.secondaryAction ? (
              <button
                className="workspace-notice-inline-link"
                onClick={() => {
                  message.secondaryAction?.onAction();
                  onDismiss();
                }}
                type="button"
              >
                {message.secondaryAction.label}
              </button>
            ) : null}
            {message.action ? (
              <button
                className="workspace-notice-inline-link"
                onClick={() => {
                  message.action?.onAction();
                  onDismiss();
                }}
                type="button"
              >
                {message.action.label}
              </button>
            ) : null}
            {resolvedUndoLabel && resolvedOnUndo ? (
              <IconActionButton
                className="workspace-notice-undo"
                icon="undo"
                label={resolvedUndoLabel}
                onClick={resolvedOnUndo}
                size={14}
              />
            ) : null}
          </span>
        ) : undefined
      }
      className={`workspace-notice-item${closing ? " is-closing" : ""}`}
      data-toast-id={toastId}
      dismissLabel={t("common.closeHint")}
      dismissible
      liveRegion={false}
      leading={
        <span className="workspace-notice-icon" aria-hidden>
          <Icon name={iconName} size={15} />
        </span>
      }
      message={<span data-hover-tip={message.text}>{message.text}</span>}
      onTransitionEnd={onTransitionEnd}
      onDismiss={onDismiss}
      tone={message.kind === "notice" ? "info" : message.kind}
    />
  );
}
