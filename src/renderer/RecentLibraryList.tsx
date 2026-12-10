import type { ReactNode } from "react";

import { Icon } from "./Icons";
import type { RecentLibraryMenuEntry } from "./LibrarySwitcher";
import { useT } from "./i18n";

export interface RecentLibraryListProps {
  recentLibraries: readonly RecentLibraryMenuEntry[];
  onOpenRecent: (path: string) => void;
  onForgetRecent?: (path: string) => void;
  onRelinkRecent?: (path: string) => void;
  busy?: boolean;
}

/**
 * Shared scrollable list of recently opened libraries rendered in both
 * startup / no-library prompts (`CreateDialog`) and the Open Library chooser.
 */
export function RecentLibraryList({
  recentLibraries,
  onOpenRecent,
  onForgetRecent,
  onRelinkRecent,
  busy = false,
}: RecentLibraryListProps): ReactNode {
  const t = useT();
  if (recentLibraries.length === 0) return null;

  return (
    <div className="create-dialog-existing">
      <div className="create-dialog-existing-label">
        {t("empty.recentLibraries")}
      </div>
      <ul className="create-dialog-recent-list">
        {recentLibraries.map((entry) => {
          const isOffline = entry.offline === true;
          return (
            <li
              className={`create-dialog-recent-row${isOffline ? " is-offline" : ""}`}
              key={entry.path}
            >
              <button
                className="create-dialog-recent-open"
                disabled={busy}
                onClick={() => {
                  if (isOffline && onRelinkRecent) {
                    onRelinkRecent(entry.path);
                    return;
                  }
                  onOpenRecent(entry.path);
                }}
                data-hover-tip={entry.path}
                type="button"
              >
                <span className="create-dialog-recent-texts">
                  <span className="create-dialog-recent-name-row">
                    <span className="create-dialog-recent-name">
                      {entry.name}
                    </span>
                    {isOffline ? (
                      <span
                        className="create-dialog-recent-offline-badge"
                        data-testid="recent-library-offline-badge"
                      >
                        {t("shell.recentLibraryOffline")}
                      </span>
                    ) : null}
                  </span>
                  <span className="create-dialog-recent-path">
                    {entry.path}
                  </span>
                </span>
                {isOffline && onRelinkRecent != null ? (
                  <span
                    className="create-dialog-recent-relink"
                    data-testid="recent-library-relink-btn"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!busy) onRelinkRecent(entry.path);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (!busy) onRelinkRecent(entry.path);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    {t("shell.relinkRecentLibrary")}
                  </span>
                ) : null}
                {onForgetRecent != null && (
                  <span
                    aria-label={t("shell.forgetRecentLibrary")}
                    className="create-dialog-recent-forget"
                    onClick={(event) => {
                      event.stopPropagation();
                      onForgetRecent(entry.path);
                    }}
                    role="button"
                    tabIndex={-1}
                    data-hover-tip={t("shell.forgetRecentLibrary")}
                  >
                    <Icon name="close" size={12} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
