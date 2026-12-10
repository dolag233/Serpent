import type { ReactNode } from "react";

import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useEscapeLayer } from "./escape-layer-stack";
import { useT } from "./i18n";
import { DialogShell } from "./ui/patterns";

export interface UnsavedChangesDialogProps {
  open: boolean;
  onKeepEditing: () => void;
  onDiscard: () => void;
}

/**
 * Clean confirmation dialog shown when switching tabs or closing a settings
 * modal with unpersisted form edits.
 */
export function UnsavedChangesDialog({
  open,
  onKeepEditing,
  onDiscard,
}: UnsavedChangesDialogProps): ReactNode {
  const t = useT();
  useEscapeLayer(open, "nested-dialog", () => {
    onKeepEditing();
  });
  if (!open) return null;

  return (
    <div
      className="dialog-backdrop unsaved-changes-backdrop"
      role="presentation"
    >
      <DialogShell
        className="create-dialog unsaved-changes-dialog"
        dialogId="unsaved-changes-dialog"
        headerActions={
          <button
            className="dialog-close"
            onClick={onKeepEditing}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={onKeepEditing}
        style={{ padding: 0 }}
        title={t("settings.unsavedChangesTitle")}
      >
        <p className="dialog-body-copy">
          {t("settings.unsavedChangesMessage")}
        </p>
        <div className="dialog-actions unsaved-changes-actions">
          <button
            className="secondary-button"
            onClick={onKeepEditing}
            type="button"
          >
            {t("settings.unsavedKeepEditing")}
          </button>
          <button
            className="primary-button"
            data-dialog-default-action="true"
            onClick={onDiscard}
            type="button"
          >
            {t("settings.unsavedDiscard")}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
