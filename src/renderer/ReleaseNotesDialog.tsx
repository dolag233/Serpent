import { useState, type ReactNode } from "react";
import appIcon from "../../assets/icons/app.png";

import {
  listOfflineReleaseNotes,
  resolveInitialReleaseNotesVersion,
  type ReleaseNotesEntry,
} from "../shared/release-notes";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useLocale, useT } from "./i18n";

export type ReleaseNotesDialogProps = {
  readonly open: boolean;
  readonly currentVersion: string;
  readonly openedAfterUpdate?: boolean;
  readonly onClose: () => void;
};

export function ReleaseNotesDialog({
  open,
  currentVersion,
  openedAfterUpdate = false,
  onClose,
}: ReleaseNotesDialogProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const entries = listOfflineReleaseNotes();
  const cleanCurrentVersion = currentVersion.trim().replace(/^v/i, "");
  const [selectedVersion, setSelectedVersion] = useState<string>(() =>
    resolveInitialReleaseNotesVersion(currentVersion, entries),
  );

  if (!open) return null;

  const selectedEntry: ReleaseNotesEntry | undefined =
    entries.find((entry) => entry.version === selectedVersion) ?? entries[0];
  const hasExactCurrentEntry = entries.some(
    (entry) => entry.version === cleanCurrentVersion,
  );
  const pickText = (text: { readonly zhCN: string; readonly en: string }) =>
    locale === "zh-CN" ? text.zhCN : text.en;

  const displayVersion = selectedEntry?.version ?? cleanCurrentVersion;

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        aria-labelledby="release-notes-dialog-title"
        aria-modal="true"
        className="create-dialog about-dialog release-notes-dialog"
        role="dialog"
      >
        <button
          className="about-dialog-close"
          onClick={onClose}
          type="button"
          {...iconActionAttrs(t("dialog.releaseNotes.closeAria"))}
        >
          <Icon name="close" size={16} />
        </button>
        <div className="about-dialog-brand release-notes-dialog-header">
          <img alt={t("dialog.about.logoAlt")} src={appIcon} />
          <h2 id="release-notes-dialog-title">
            {openedAfterUpdate
              ? t("dialog.releaseNotes.updatedTitle", {
                  version: cleanCurrentVersion,
                })
              : t("dialog.releaseNotes.title")}
          </h2>
          <div className="about-dialog-version-row release-notes-version-row">
            <span className="about-dialog-version">
              {t("dialog.about.version", { version: displayVersion })}
            </span>
            {selectedEntry?.date ? (
              <span className="release-notes-date">
                {t("dialog.about.releaseDate", { date: selectedEntry.date })}
              </span>
            ) : null}
          </div>
          {selectedEntry ? (
            <p className="release-notes-summary">
              {pickText(selectedEntry.summary)}
            </p>
          ) : null}
          {entries.length > 1 ? (
            <div
              aria-label={t("dialog.releaseNotes.versionHistory")}
              className="release-notes-version-tabs"
              role="tablist"
            >
              {entries.map((entry) => {
                const selected = entry.version === selectedEntry?.version;
                return (
                  <button
                    aria-selected={selected}
                    className={`release-notes-version-pill${selected ? " is-active" : ""}`}
                    key={entry.version}
                    onClick={() => setSelectedVersion(entry.version)}
                    role="tab"
                    type="button"
                  >
                    {`v${entry.version}`}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
        <div className="release-notes-dialog-body">
          {!hasExactCurrentEntry &&
          selectedEntry &&
          selectedEntry.version === entries[0]?.version ? (
            <p className="release-notes-fallback-note">
              {t("dialog.releaseNotes.latestFallbackNote", {
                currentVersion: cleanCurrentVersion,
                shownVersion: selectedEntry.version,
              })}
            </p>
          ) : null}
          {selectedEntry ? (
            <>
              {selectedEntry.features.length > 0 ? (
                <section className="release-notes-section">
                  <h3>{t("dialog.releaseNotes.featuresHeading")}</h3>
                  <ul className="release-notes-list">
                    {selectedEntry.features.map((item, index) => (
                      <li key={`${selectedEntry.version}:f:${index}`}>
                        <strong>{pickText(item.title)}</strong>
                        {item.detail ? <p>{pickText(item.detail)}</p> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
              {selectedEntry.fixes.length > 0 ? (
                <section className="release-notes-section">
                  <h3>{t("dialog.releaseNotes.fixesHeading")}</h3>
                  <ul className="release-notes-list">
                    {selectedEntry.fixes.map((item, index) => (
                      <li key={`${selectedEntry.version}:fix:${index}`}>
                        <strong>{pickText(item.title)}</strong>
                        {item.detail ? <p>{pickText(item.detail)}</p> : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          ) : (
            <p className="release-notes-fallback-note">
              {t("dialog.releaseNotes.empty")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
