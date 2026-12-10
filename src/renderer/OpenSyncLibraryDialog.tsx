import { useEffect, useRef, useState, type ReactNode } from "react";

import type { RendererLibrarySummary, SyncProgressEvent } from "../shared/protocol/responses";
import { formatBytes } from "./format-file-meta";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { DialogShell } from "./ui/patterns";
import { Select } from "./ui/primitives";
import type { SyncServerSummary } from "./sync-settings-types";

export interface RemoteLibrarySummary {
  libraryId: string;
  displayName: string;
  directoryName: string;
  totalBytes?: number;
  fileCount?: number;
}

export interface OpenSyncLibraryPreflight {
  canceled: boolean;
  selectedParentPath?: string;
  targetDirectoryPath?: string;
  targetNonEmpty?: boolean;
  existingEntryCount?: number;
  freeBytes?: number;
  requiredBytes?: number;
  insufficientSpace?: boolean;
}

export interface OpenSyncLibraryCallbacks {
  syncListServers(): Promise<{ ok: true; value: SyncServerSummary[] } | { ok: false; message: string }>;
  syncListRemoteLibraries(input: { serverId: string }): Promise<{ ok: true; value: RemoteLibrarySummary[] } | { ok: false; message: string }>;
  syncPreflightOpenRemoteLibrary?(input: { displayName: string; estimatedBytes?: number }): Promise<{ ok: true; value: OpenSyncLibraryPreflight } | { ok: false; message: string }>;
  syncOpenRemoteLibrary(input: { serverId: string; libraryId: string; displayName: string; directoryName: string; selectedParentPath?: string }): Promise<{ ok: true; value: RendererLibrarySummary } | { ok: false; message: string }>;
  syncCancelOpenRemoteLibrary?(input: { libraryId: string }): Promise<{ ok: true } | { ok: false; message: string }>;
}

/**
 * 打开同步资源库（Serpent-xffq）：选择服务器 → 列出远端库 → 目标目录预检 → 拉取并创建本地库。
 */
export function OpenSyncLibraryDialog({
  open,
  callbacks,
  syncProgress = null,
  onOpenSyncSettings,
  onClose,
  onOpened,
}: {
  open: boolean;
  callbacks: OpenSyncLibraryCallbacks;
  syncProgress?: SyncProgressEvent | null;
  onOpenSyncSettings?: () => void;
  onClose: () => void;
  onOpened: (library: RendererLibrarySummary) => void;
}): ReactNode {
  const t = useT();
  const [servers, setServers] = useState<SyncServerSummary[]>([]);
  const [serverId, setServerId] = useState("");
  const [remoteLibraries, setRemoteLibraries] = useState<RemoteLibrarySummary[] | null>(null);
  const [busy, setBusy] = useState<"list" | "preflight" | "open" | null>(null);
  const [openingLibrary, setOpeningLibrary] = useState<RemoteLibrarySummary | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [pendingPreflight, setPendingPreflight] = useState<{
    library: RemoteLibrarySummary;
    preflight: OpenSyncLibraryPreflight;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const cancelRequestedRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const listed = await callbacks.syncListServers();
      if (!listed.ok) {
        setError(listed.message);
        return;
      }
      setServers(listed.value);
      if (listed.value.length > 0) {
        setServerId((current) =>
          current && listed.value.some((item) => item.id === current)
            ? current
            : listed.value[0]!.id,
        );
      } else {
        setServerId("");
      }
      setRemoteLibraries(null);
      setPendingPreflight(null);
      setOpeningLibrary(null);
      setCanceling(false);
      setError(null);
      setNotice(null);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const listRemote = async () => {
    if (!serverId) return;
    setBusy("list");
    setError(null);
    setNotice(null);
    setPendingPreflight(null);
    setRemoteLibraries(null);
    try {
      const result = await callbacks.syncListRemoteLibraries({ serverId });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setRemoteLibraries(result.value);
    } finally {
      setBusy(null);
    }
  };

  const executeOpenRemote = async (
    library: RemoteLibrarySummary,
    selectedParentPath?: string,
  ) => {
    cancelRequestedRef.current = false;
    setPendingPreflight(null);
    setOpeningLibrary(library);
    setCanceling(false);
    setBusy("open");
    setError(null);
    setNotice(null);
    try {
      const result = await callbacks.syncOpenRemoteLibrary({
        serverId,
        libraryId: library.libraryId,
        displayName: library.displayName,
        directoryName: library.directoryName,
        ...(selectedParentPath ? { selectedParentPath } : {}),
      });
      if (cancelRequestedRef.current) {
        setNotice(t("settings.sync.pullCanceled"));
        return;
      }
      if (!result.ok) {
        if (result.message.includes("SYNC_OPEN_CANCELED")) {
          setNotice(t("settings.sync.pullCanceled"));
          return;
        }
        setError(result.message);
        return;
      }
      onOpened(result.value);
      onClose();
    } finally {
      setBusy(null);
      setOpeningLibrary(null);
      setCanceling(false);
    }
  };

  const openRemote = async (library: RemoteLibrarySummary) => {
    setError(null);
    setNotice(null);
    setPendingPreflight(null);

    if (callbacks.syncPreflightOpenRemoteLibrary) {
      setBusy("preflight");
      try {
        const preflightResult = await callbacks.syncPreflightOpenRemoteLibrary({
          displayName: library.displayName,
          estimatedBytes: library.totalBytes,
        });
        if (!preflightResult.ok) {
          setError(preflightResult.message);
          return;
        }
        const preflight = preflightResult.value;
        if (preflight.canceled) {
          return;
        }
        if (preflight.targetNonEmpty || preflight.insufficientSpace) {
          setPendingPreflight({ library, preflight });
          return;
        }
        await executeOpenRemote(library, preflight.selectedParentPath);
        return;
      } finally {
        setBusy((current) => (current === "preflight" ? null : current));
      }
    }

    await executeOpenRemote(library);
  };

  const cancelPull = async () => {
    if (busy !== "open" || !openingLibrary || canceling) return;
    cancelRequestedRef.current = true;
    setCanceling(true);
    try {
      await callbacks.syncCancelOpenRemoteLibrary?.({
        libraryId: openingLibrary.libraryId,
      });
    } catch {
      // Best-effort cancellation signal; UI stays responsive.
    }
  };

  const activeProgress =
    busy === "open"
    && openingLibrary
    && syncProgress
    && syncProgress.phase === "run"
    && syncProgress.libraryId === openingLibrary.libraryId
      ? syncProgress
      : null;

  const progressPercent =
    activeProgress && activeProgress.filesTotal > 0
      ? Math.round(
          (Math.min(activeProgress.filesDone, activeProgress.filesTotal)
            / activeProgress.filesTotal)
            * 100,
        )
      : null;

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
    >
      <DialogShell
        className="create-dialog open-sync-library-dialog"
        dialogId="open-sync-library-dialog"
        onRequestClose={() => {
          if (busy === null) onClose();
        }}
        headerActions={(
          <button
            className="dialog-close"
            onClick={onClose}
            disabled={busy !== null}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        )}
        title={t("shell.openSyncLibraryEllipsis")}
      >
        <div className="open-sync-library-body">
          <div className="app-settings-row app-settings-row-stack">
            <div className="app-settings-row-copy">
              <strong>{t("settings.sync.server")}</strong>
            </div>
            {servers.length === 0 ? (
              <div className="open-sync-library-empty-server">
                <p className="app-settings-help-note">{t("settings.sync.noServer")}</p>
                {onOpenSyncSettings ? (
                  <button
                    className="secondary-button"
                    onClick={onOpenSyncSettings}
                    type="button"
                  >
                    {t("settings.sync.goToSyncSettings")}
                  </button>
                ) : null}
              </div>
            ) : (
              <Select
                aria-label={t("settings.sync.server")}
                className="text-field"
                disabled={busy !== null}
                onValueChange={(value) => {
                  setServerId(value);
                  setRemoteLibraries(null);
                  setPendingPreflight(null);
                }}
                options={servers.map((server) => ({
                  value: server.id,
                  label: server.baseUrl,
                }))}
                value={serverId}
              />
            )}
          </div>
          {servers.length > 0 ? (
            <div className="app-settings-action-row">
              <span className="app-settings-row-copy" />
              <button
                className="primary-button"
                disabled={busy !== null || !serverId}
                onClick={() => void listRemote()}
                type="button"
              >
                {busy === "list" ? t("common.loading") : t("settings.sync.listRemoteLibraries")}
              </button>
            </div>
          ) : null}

          {pendingPreflight ? (
            <div className="open-sync-library-preflight" role="alert">
              <strong className="open-sync-library-preflight-title">
                {t("settings.sync.preflightWarningTitle")}
              </strong>
              <ul className="open-sync-library-preflight-list">
                {pendingPreflight.preflight.targetNonEmpty ? (
                  <li>
                    {t("settings.sync.preflightNonEmpty", {
                      count: pendingPreflight.preflight.existingEntryCount ?? 1,
                    })}
                  </li>
                ) : null}
                {pendingPreflight.preflight.insufficientSpace ? (
                  <li>
                    {t("settings.sync.preflightLowSpace", {
                      free: formatBytes(pendingPreflight.preflight.freeBytes ?? 0),
                      required: formatBytes(pendingPreflight.preflight.requiredBytes ?? 0),
                    })}
                  </li>
                ) : null}
              </ul>
              <div className="open-sync-library-preflight-actions">
                <button
                  className="secondary-button"
                  onClick={() => setPendingPreflight(null)}
                  type="button"
                >
                  {t("common.cancel")}
                </button>
                <button
                  className="primary-button"
                  onClick={() =>
                    void executeOpenRemote(
                      pendingPreflight.library,
                      pendingPreflight.preflight.selectedParentPath,
                    )
                  }
                  type="button"
                >
                  {t("settings.sync.preflightContinue")}
                </button>
              </div>
            </div>
          ) : null}

          {busy === "open" && openingLibrary ? (
            <div className="sync-progress-block open-sync-library-progress" role="status">
              <div className="open-sync-library-progress-header">
                <span>
                  {canceling
                    ? t("settings.sync.pullingCanceling")
                    : t("settings.sync.pullingLibrary", { name: openingLibrary.displayName })}
                </span>
                <button
                  className="secondary-button"
                  disabled={canceling}
                  onClick={() => void cancelPull()}
                  type="button"
                >
                  {canceling ? t("settings.sync.pullingCanceling") : t("common.cancel")}
                </button>
              </div>
              <div
                aria-valuemax={activeProgress?.filesTotal || 100}
                aria-valuemin={0}
                aria-valuenow={
                  activeProgress && activeProgress.filesTotal > 0
                    ? Math.min(activeProgress.filesDone, activeProgress.filesTotal)
                    : undefined
                }
                className="task-progress-track sync-progress-track"
                role="progressbar"
              >
                <div
                  className={`task-progress-fill${progressPercent === null ? " is-indeterminate" : ""}`}
                  style={
                    progressPercent !== null
                      ? { width: `${progressPercent}%` }
                      : undefined
                  }
                />
              </div>
              {activeProgress && activeProgress.filesTotal > 0 ? (
                <p className="library-settings-gitignore-help">
                  {t("settings.sync.transferProgress", {
                    filesDone: activeProgress.filesDone,
                    filesTotal: activeProgress.filesTotal,
                    bytesDone: formatBytes(activeProgress.bytesDone),
                    bytesTotal: formatBytes(activeProgress.bytesTotal),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}

          {remoteLibraries !== null ? (
            remoteLibraries.length === 0 ? (
              <p className="app-settings-help-note">{t("settings.sync.noRemoteLibraries")}</p>
            ) : (
              <div className="open-sync-library-existing">
                <div className="create-dialog-existing-label">
                  {t("settings.sync.remoteLibrariesTitle")}
                </div>
                <ul className="create-dialog-recent-list open-sync-library-list">
                  {remoteLibraries.map((library) => (
                    <li className="create-dialog-recent-row" key={library.libraryId}>
                      <button
                        className="create-dialog-recent-open"
                        disabled={busy !== null}
                        onClick={() => void openRemote(library)}
                        type="button"
                      >
                        <span className="create-dialog-recent-texts">
                          <span className="create-dialog-recent-name">
                            {library.displayName}
                          </span>
                          <span className="create-dialog-recent-path">
                            {library.directoryName}
                            {library.fileCount !== undefined && library.totalBytes !== undefined
                              ? ` · ${t("settings.sync.remoteLibraryMeta", {
                                  count: library.fileCount,
                                  size: formatBytes(library.totalBytes),
                                })}`
                              : ""}
                          </span>
                        </span>
                        <span className="open-sync-library-open">
                          {t("settings.sync.openRemoteLibrary")}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )
          ) : null}

          {notice ? <p className="settings-success-message" role="status">{notice}</p> : null}
          {error ? <p className="settings-error-message" role="alert">{error}</p> : null}
        </div>
      </DialogShell>
    </div>
  );
}
