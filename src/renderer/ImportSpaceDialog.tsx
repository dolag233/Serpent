import { DialogShell } from "./ui/patterns";

export interface ImportSpaceDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly importFirstLabel: string;
  readonly cancelLabel: string;
  readonly importingLabel: string;
  readonly importFirstCount: number;
  readonly submitting?: boolean;
  readonly onImportFirst: () => void;
  readonly onCancel: () => void;
}

/**
 * Blocks an import before copying when the destination volume is short on
 * space. The caller supplies localized, formatted copy; the only choices are
 * importing the fitting prefix or cancelling.
 */
export function ImportSpaceDialog({
  open,
  title,
  description,
  importFirstLabel,
  cancelLabel,
  importingLabel,
  importFirstCount,
  submitting = false,
  onImportFirst,
  onCancel,
}: ImportSpaceDialogProps) {
  if (!open) return null;

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog"
        description={description}
        dialogId="import-space-dialog"
        onRequestClose={() => { if (!submitting) onCancel(); }}
        title={title}
      >
        <div className="dialog-actions">
          <button className="secondary-button" disabled={submitting} onClick={onCancel} type="button">
            {cancelLabel}
          </button>
          <button
            className="primary-button"
            data-dialog-default-action="true"
            disabled={submitting || importFirstCount === 0}
            onClick={onImportFirst}
            type="button"
          >
            {submitting ? importingLabel : importFirstLabel}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
