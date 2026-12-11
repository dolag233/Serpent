import { useT } from "./i18n";

export function BrowseEmptyActions(props: {
  disabled: boolean;
  onImportFiles: () => void;
  onImportFolder: () => void;
}) {
  const t = useT();
  return (
    <div className="empty-actions">
      <button
        className="primary-button"
        disabled={props.disabled}
        onClick={props.onImportFiles}
        type="button"
      >
        {t("toolbar.importFiles")}
      </button>
      <button
        className="secondary-button"
        disabled={props.disabled}
        onClick={props.onImportFolder}
        type="button"
      >
        {t("toolbar.importFolder")}
      </button>
    </div>
  );
}
