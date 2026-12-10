import { Icon } from "./Icons";
import { useT } from "./i18n";

export interface OfflineLinkedFolderBarProps {
  readonly folderName: string;
  readonly absoluteRootPath?: string | null;
  readonly rechecking?: boolean;
  readonly onStayReadOnly: () => void;
  readonly onRecheck: () => void;
  readonly onRelink: () => void;
}

/**
 * Understated native inline recovery bar shown when browsing an offline linked
 * folder in read-only mode. Offers the 3-branch recovery flow:
 * 1. 只读查看 (dismiss banner & stay browsing indexed assets read-only)
 * 2. 重新检测 (re-probe the original disk path)
 * 3. 重新指定路径 (open folder picker to relink)
 */
export function OfflineLinkedFolderBar({
  folderName,
  absoluteRootPath,
  rechecking = false,
  onStayReadOnly,
  onRecheck,
  onRelink,
}: OfflineLinkedFolderBarProps) {
  const t = useT();
  return (
    <div className="offline-linked-recovery-bar" role="status">
      <div className="offline-linked-recovery-info">
        <Icon name="link-off" size={14} />
        <span className="offline-linked-recovery-text">
          {t("linkedOffline.bannerMessage", { name: folderName })}
        </span>
        {absoluteRootPath ? (
          <span
            className="offline-linked-recovery-path"
            data-hover-tip={absoluteRootPath}
          >
            {absoluteRootPath}
          </span>
        ) : null}
      </div>
      <div className="offline-linked-recovery-actions">
        <button
          className="secondary-button"
          onClick={onStayReadOnly}
          type="button"
        >
          {t("linkedOffline.readOnlyView")}
        </button>
        <button
          className="secondary-button"
          disabled={rechecking}
          onClick={onRecheck}
          type="button"
        >
          {rechecking
            ? t("linkedOffline.rechecking")
            : t("linkedOffline.recheckConnection")}
        </button>
        <button
          className="primary-button"
          disabled={rechecking}
          onClick={onRelink}
          type="button"
        >
          {t("linkedOffline.relinkPath")}
        </button>
      </div>
    </div>
  );
}
