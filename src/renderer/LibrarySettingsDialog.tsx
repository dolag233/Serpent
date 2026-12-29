import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { RendererLibrarySummary, SyncProgressEvent } from "../shared/protocol/responses";
import type { SyncCapabilities, SyncReport } from "../shared/library-api";
import type { GitignorePreview } from "../shared/asset-types";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { DialogShell } from "./ui/patterns";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";
import { Select, Switch } from "./ui/primitives";
import { formatSyncProgress } from "./sync-progress";
import { GitignorePreviewPanel } from "./GitignorePreviewPanel";
import { syncUnavailableMessageKey, type SyncServerSummary } from "./sync-settings-types";
import { LibraryEmbeddingSettings, type LibraryEmbeddingCallbacks } from "./LibraryEmbeddingSettings";
import { LibraryAiSettings, type LibraryAiSettingsCallbacks } from "./LibraryAiSettings";
import type { EmbeddingIndexSnapshot } from "../shared/embedding/profile";
import type { LibraryAiEffectiveConfig } from "../shared/library-api";

export type LibrarySettingsCategory = "general" | "ignore" | "sync" | "ai" | "semantic";

export interface SyncSettingsCallbacks {
  syncListServers(): Promise<{ ok: true; value: SyncServerSummary[] } | { ok: false; message: string }>;
  syncProbe(input: { serverId: string }): Promise<{ ok: true; value: SyncCapabilities } | { ok: false; message: string }>;
  syncPreview(input: { libraryId: string; serverId: string; directoryName?: string }): Promise<{ ok: true; value: SyncReport } | { ok: false; message: string }>;
  syncRun(input: { libraryId: string; serverId: string; directoryName?: string }): Promise<{ ok: true; value: { report: SyncReport; conflicts: Array<{ syncId: string; conflictCopyPath: string }> } } | { ok: false; message: string }>;
  syncSaveBinding(input: { libraryId: string; serverId: string; directoryName?: string; enabled?: boolean; pollIntervalMs?: number; showCardSyncStatus?: boolean }): Promise<{ ok: true } | { ok: false; message: string }>;
  syncGetBinding(input: { libraryId: string }): Promise<{ ok: true; value: { serverId: string; directoryName?: string; lastSyncedAt?: string; enabled?: boolean; pollIntervalMs?: number; showCardSyncStatus?: boolean } | null } | { ok: false; message: string }>;
}

type ConnectionState = "checking" | "connected" | "failed";

function SyncStatusDot({
  state,
  label,
}: {
  state: ConnectionState | "idle";
  label: string;
}): ReactNode {
  return (
    <span className="sync-status-indicator" data-state={state}>
      <span className="sync-status-dot" />
      <span>{label}</span>
    </span>
  );
}

function SyncSettingsSection({
  library,
  callbacks,
  syncProgress,
  onDirtyChange,
}: {
  library: RendererLibrarySummary;
  callbacks: SyncSettingsCallbacks;
  /** 当前同步传输进度（自动或手动），用于进度条与速度显示。 */
  syncProgress: SyncProgressEvent | null;
  onDirtyChange?: (dirty: boolean) => void;
}): ReactNode {
  const t = useT();
  const [servers, setServers] = useState<SyncServerSummary[]>([]);
  const [serverId, setServerId] = useState("");
  const [directoryName, setDirectoryName] = useState(() => library.displayName);
  const [enabled, setEnabled] = useState(false);
  /** 轮询间隔输入（秒，字符串便于清空/编辑）。 */
  const [pollIntervalSeconds, setPollIntervalSeconds] = useState("5");
  const [busy, setBusy] = useState<"preview" | "run" | "save" | null>(null);
  const [connection, setConnection] = useState<{
    serverId: string;
    state: ConnectionState;
    message?: string;
  } | null>(null);
  const [preview, setPreview] = useState<SyncReport | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [savedBindingSnapshot, setSavedBindingSnapshot] = useState<{
    serverId: string;
    directoryName: string;
    enabled: boolean;
    pollIntervalSeconds: string;
  } | null>(null);
  const activeSync = busy === "run"
    || (syncProgress?.libraryId === library.libraryId && syncProgress.phase === "run");
  const activeSyncRef = useRef(activeSync);
  const wasActiveSyncRef = useRef(false);
  const probeDeferredRef = useRef(false);
  useLayoutEffect(() => {
    activeSyncRef.current = activeSync;
  }, [activeSync]);

  const probeSelected = async (id: string, hasPassword: boolean) => {
    if (!id) return;
    setConnection({ serverId: id, state: "checking" });
    if (activeSyncRef.current) {
      probeDeferredRef.current = true;
      return;
    }
    setError(null);
    const probe = await callbacks.syncProbe({ serverId: id });
    if (activeSyncRef.current) {
      probeDeferredRef.current = true;
      return;
    }
    if (!probe.ok) {
      setConnection({ serverId: id, state: "failed", message: probe.message });
      return;
    }
    if (!probe.value.supportsContentTransfer) {
      setConnection({
        serverId: id,
        state: "failed",
        message: t(syncUnavailableMessageKey(probe.value.auth, hasPassword)),
      });
      return;
    }
    setConnection({ serverId: id, state: "connected" });
  };

  useEffect(() => {
    void (async () => {
      const listed = await callbacks.syncListServers();
      if (!listed.ok) return;
      setServers(listed.value);
      const binding = await callbacks.syncGetBinding({ libraryId: library.libraryId });
      if (binding.ok && binding.value) {
        const nextDir = binding.value.directoryName || library.displayName;
        const nextEnabled = binding.value.enabled ?? false;
        const nextPoll = String(Math.round((binding.value.pollIntervalMs ?? 5_000) / 1_000));
        setServerId(binding.value.serverId);
        setDirectoryName(nextDir);
        setLastSyncedAt(binding.value.lastSyncedAt ?? null);
        setEnabled(nextEnabled);
        setPollIntervalSeconds(nextPoll);
        setSavedBindingSnapshot({
          serverId: binding.value.serverId,
          directoryName: nextDir,
          enabled: nextEnabled,
          pollIntervalSeconds: nextPoll,
        });
        void probeSelected(binding.value.serverId, listed.value.find((server) => server.id === binding.value?.serverId)?.hasPassword ?? false);
      } else if (listed.value.length > 0) {
        const first = listed.value[0]!.id;
        setServerId(first);
        setSavedBindingSnapshot({
          serverId: first,
          directoryName: library.displayName,
          enabled: false,
          pollIntervalSeconds: "5",
        });
        void probeSelected(first, listed.value[0]!.hasPassword);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.libraryId]);

  useEffect(() => {
    if (!activeSync && wasActiveSyncRef.current && probeDeferredRef.current && serverId) {
      probeDeferredRef.current = false;
      void probeSelected(serverId, servers.find((server) => server.id === serverId)?.hasPassword ?? false);
    }
    wasActiveSyncRef.current = activeSync;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSync, serverId]);

  const runPreview = async () => {
    setBusy("preview");
    setError(null);
    setPreview(null);
    try {
      const previewResult = await callbacks.syncPreview({ libraryId: library.libraryId, serverId, directoryName });
      if (previewResult.ok) setPreview(previewResult.value);
      else setError(previewResult.message);
    } finally {
      setBusy(null);
    }
  };

  const runSync = async () => {
    setBusy("run");
    setError(null);
    setResult(null);
    try {
      const syncResult = await callbacks.syncRun({ libraryId: library.libraryId, serverId, directoryName });
      if (syncResult.ok) {
        const report = syncResult.value.report;
        setResult(t("settings.sync.completedSummary", {
          uploads: report.uploads,
          downloads: report.downloads,
          conflicts: report.conflicts,
        }));
        setLastSyncedAt(new Date().toISOString());
        if (syncResult.value.conflicts.length > 0) {
          setError(t("settings.sync.conflictsDetected", { count: syncResult.value.conflicts.length }));
        }
      } else {
        setError(syncResult.message);
      }
    } finally {
      setBusy(null);
    }
  };

  const saveBinding = async () => {
    setBusy("save");
    setError(null);
    // 轮询间隔（秒 → 毫秒）：空或非法回落 5 秒默认；上限 1 小时。
    const parsedSeconds = Number(pollIntervalSeconds);
    const pollIntervalMs = Number.isFinite(parsedSeconds) && parsedSeconds >= 1
      ? Math.min(Math.round(parsedSeconds * 1_000), 3_600_000)
      : 5_000;
    try {
      const saved = await callbacks.syncSaveBinding({
        libraryId: library.libraryId,
        serverId,
        directoryName,
        enabled,
        pollIntervalMs,
      });
      if (!saved.ok) setError(saved.message);
      else {
        setResult(t("settings.sync.bindingSaved"));
        setSavedBindingSnapshot({
          serverId,
          directoryName,
          enabled,
          pollIntervalSeconds,
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const connectionState: ConnectionState | "idle" = activeSync
    ? "checking"
    : connection?.serverId === serverId && connection ? connection.state : "idle";
  const connectionLabel = activeSync
    ? t("settings.sync.statusSyncing")
    : connectionState === "checking"
    ? t("settings.sync.connectionChecking")
    : connectionState === "connected"
      ? t("settings.sync.connectionConnected")
      : connectionState === "failed"
        ? t("settings.sync.connectionFailed")
        : t("settings.sync.connectionUnknown");

  const isBindingDirty = savedBindingSnapshot !== null && (
    serverId !== savedBindingSnapshot.serverId
    || directoryName !== savedBindingSnapshot.directoryName
    || enabled !== savedBindingSnapshot.enabled
    || pollIntervalSeconds !== savedBindingSnapshot.pollIntervalSeconds
  );

  useEffect(() => {
    onDirtyChange?.(isBindingDirty);
  }, [isBindingDirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const syncDisplay = formatSyncProgress(syncProgress?.libraryId === library.libraryId ? syncProgress : null, t);
  const syncState = activeSync ? "syncing" : lastSyncedAt ? "synced" : "unsynced";
  const syncLabel = syncState === "syncing"
    ? t("settings.sync.statusSyncing")
    : syncState === "synced"
      ? t("settings.sync.statusSynced")
      : t("settings.sync.statusUnsynced");

  return (
    <>
      <div className="app-settings-page-heading">
        <h3>{t("settings.sync.title")}</h3>
        <p>{t("settings.sync.hint")}</p>
      </div>
      <section className="app-settings-card library-sync-card">
        <div className="app-settings-row">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.status")}</strong>
            <span>
              {syncState === "synced" && lastSyncedAt
                ? t("settings.sync.lastSyncedAt", { time: new Date(lastSyncedAt).toLocaleString() })
                : syncLabel}
            </span>
          </div>
          <SyncStatusDot state={syncState === "syncing" ? "checking" : syncState === "synced" ? "connected" : "idle"} label={syncLabel} />
        </div>
        <div className="app-settings-card-divider" />
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.server")}</strong>
            <span>{t("settings.sync.serverHint")}</span>
          </div>
          {servers.length === 0 ? (
            <p className="app-settings-help-note">{t("settings.sync.noServer")}</p>
          ) : (
            <Select
              aria-label={t("settings.sync.server")}
              className="text-field"
              onValueChange={(next) => {
                setServerId(next);
                void probeSelected(next, servers.find((server) => server.id === next)?.hasPassword ?? false);
              }}
              options={servers.map((server) => ({
                value: server.id,
                label: server.baseUrl,
              }))}
              value={serverId}
            />
          )}
        </div>
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.directoryName")}</strong>
            <span>{t("settings.sync.directoryNameHint")}</span>
          </div>
          <input className="text-field" aria-label={t("settings.sync.directoryName")} value={directoryName} onChange={(event) => setDirectoryName(event.target.value)} />
        </div>
        <div className="app-settings-card-divider" />
        <label className="app-settings-toggle-row">
          <span className="app-settings-row-copy">
            <strong>{t("settings.sync.autoSync")}</strong>
            <span>{t("settings.sync.autoSyncHint")}</span>
          </span>
          <Switch
            aria-label={t("settings.sync.autoSync")}
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </label>
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.pollInterval")}</strong>
            <span>{t("settings.sync.pollIntervalHint")}</span>
          </div>
          <input
            className="text-field sync-poll-interval-input"
            aria-label={t("settings.sync.pollInterval")}
            inputMode="numeric"
            value={pollIntervalSeconds}
            onChange={(event) => setPollIntervalSeconds(event.target.value)}
          />
        </div>
        <div className="app-settings-card-divider" />
        <div className="library-settings-gitignore-actions library-sync-actions">
          <button className="secondary-button" disabled={busy !== null || !serverId} onClick={() => void saveBinding()} type="button">
            {busy === "save" ? t("common.saving") : t("common.save")}
          </button>
        </div>
        <div className="app-settings-card-divider" />
        <div className="app-settings-row">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.server")}</strong>
            <span>
              {!activeSync && connectionState === "failed" && connection?.message ? connection.message : ""}
            </span>
          </div>
          <SyncStatusDot state={connectionState} label={connectionLabel} />
        </div>
        <div className="app-settings-card-divider" />
        <div className="library-settings-gitignore-actions library-sync-actions">
          <button className="primary-button" disabled={busy !== null || !serverId} onClick={() => void runPreview()} type="button">
            {busy === "preview" ? t("common.saving") : t("settings.sync.preview")}
          </button>
          <button className="primary-button" disabled={busy !== null || !serverId || connectionState !== "connected"} onClick={() => void runSync()} type="button">
            {busy === "run" ? t("common.saving") : t("settings.sync.run")}
          </button>
        </div>
        {preview ? (
          <p className="library-settings-gitignore-help">
            {t("settings.sync.previewSummary", {
              uploads: preview.uploads,
              downloads: preview.downloads,
              conflicts: preview.conflicts,
              remoteDeletes: preview.remoteDeletes,
              localRecycles: preview.localRecycles,
            })}
          </p>
        ) : null}
        {syncProgress && syncDisplay ? (
          <div className="sync-progress-block">
            <div
              aria-label={t("shell.syncCounts.overall")}
              aria-valuetext={syncDisplay.detail}
              aria-valuemax={syncProgress.filesTotal}
              aria-valuemin={0}
              aria-valuenow={Math.min(syncProgress.filesDone, syncProgress.filesTotal)}
              className="task-progress-track sync-progress-track"
              role="progressbar"
            >
              <div
                className="task-progress-fill"
                style={{ width: `${syncDisplay.ratio * 100}%` }}
              />
            </div>
            <p className="library-settings-gitignore-help">
              {syncDisplay.detail}
            </p>
          </div>
        ) : null}
        {result ? <p className="library-settings-gitignore-help">{result}</p> : null}
        {error ? <p className="settings-error-message">{error}</p> : null}
      </section>
    </>
  );
}

export function LibrarySettingsDialog({
  library,
  gitignoreContent,
  open,
  initialCategory = "general",
  onClose,
  requestCloseRef,
  focusNameOnOpen = false,
  onSaveName,
  onSaveGitignore,
  onPreviewGitignore,
  onRegenerateThumbnails,
  syncCallbacks,
  syncProgress,
  aiCallbacks,
  onOpenGlobalAiSettings,
  onOpenAppSemanticSettings,
  onLibraryAiSaved,
  embeddingCallbacks,
  embeddingIndex,
}: {
  library: RendererLibrarySummary | null;
  gitignoreContent: string;
  open: boolean;
  initialCategory?: LibrarySettingsCategory;
  onClose: () => void;
  /** Optional ref populated with the guarded close handler for document-level Escape. */
  requestCloseRef?: MutableRefObject<(() => void) | null>;
  focusNameOnOpen?: boolean;
  onSaveName: (name: string) => Promise<void>;
  onSaveGitignore: (content: string) => Promise<void>;
  onPreviewGitignore: (content: string) => Promise<GitignorePreview | null>;
  onRegenerateThumbnails?: (mode: "needed" | "all") => Promise<
    | { ok: true; value: { mode: "needed" | "all"; scanned: number; queued: number; skipped: number } }
    | { ok: false; message: string }
  >;
  syncCallbacks: SyncSettingsCallbacks;
  syncProgress: SyncProgressEvent | null;
  aiCallbacks: LibraryAiSettingsCallbacks;
  onOpenGlobalAiSettings: () => void;
  onOpenAppSemanticSettings?: () => void;
  onLibraryAiSaved?: (effective: LibraryAiEffectiveConfig) => void;
  embeddingCallbacks: LibraryEmbeddingCallbacks;
  embeddingIndex: EmbeddingIndexSnapshot | null;
}): ReactNode {
  const t = useT();
  const [category, setCategory] = useState<LibrarySettingsCategory>(initialCategory);
  const [name, setName] = useState(library?.displayName ?? "");
  const [gitignoreDraft, setGitignoreDraft] = useState(gitignoreContent);
  const [prevGitignoreContent, setPrevGitignoreContent] = useState(gitignoreContent);
  const [savingName, setSavingName] = useState(false);
  const [savingIgnore, setSavingIgnore] = useState(false);
  const [regenBusy, setRegenBusy] = useState<"needed" | "all" | null>(null);
  const [confirmForceRegen, setConfirmForceRegen] = useState(false);
  const [regenFeedback, setRegenFeedback] = useState<{ kind: "info" | "error"; message: string } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [syncDirty, setSyncDirty] = useState(false);
  const [pendingAction, setPendingAction] = useState<
    | { kind: "close" }
    | { kind: "category"; category: LibrarySettingsCategory }
    | null
  >(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  if (gitignoreContent !== prevGitignoreContent) {
    setPrevGitignoreContent(gitignoreContent);
    setGitignoreDraft(gitignoreContent);
  }

  useEffect(() => {
    if (!open || !focusNameOnOpen) return;
    const frame = requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusNameOnOpen, open]);

  const isGeneralDirty = library !== null && name.trim() !== library.displayName;
  const isIgnoreDirty = gitignoreDraft !== gitignoreContent;
  const isActiveTabDirty =
    (category === "general" && isGeneralDirty)
    || (category === "ignore" && isIgnoreDirty)
    || (category === "sync" && syncDirty);

  const requestClose = () => {
    if (isActiveTabDirty) {
      setPendingAction({ kind: "close" });
      return;
    }
    onClose();
  };

  const requestCloseHandlerRef = useRef(requestClose);
  useEffect(() => {
    requestCloseHandlerRef.current = requestClose;
  });

  useEffect(() => {
    if (!requestCloseRef) return undefined;
    if (!open || !library) {
      requestCloseRef.current = null;
      return undefined;
    }
    requestCloseRef.current = () => requestCloseHandlerRef.current();
    return () => {
      requestCloseRef.current = null;
    };
  }, [library, open, requestCloseRef]);

  if (!open || !library) return null;

  const requestCategory = (next: LibrarySettingsCategory) => {
    if (next === category) return;
    if (isActiveTabDirty) {
      setPendingAction({ kind: "category", category: next });
      return;
    }
    setCategory(next);
  };

  const saveName = async () => {
    const next = name.trim();
    if (!next || next === library.displayName || savingName) return;
    setSavingName(true);
    try {
      await onSaveName(next);
    } finally {
      setSavingName(false);
    }
  };

  const saveGitignore = async () => {
    if (savingIgnore || gitignoreDraft === gitignoreContent) return;
    setSavingIgnore(true);
    try {
      await onSaveGitignore(gitignoreDraft);
    } finally {
      setSavingIgnore(false);
    }
  };

  const runRegenerateThumbnails = async (mode: "needed" | "all") => {
    if (!onRegenerateThumbnails || regenBusy !== null) return;
    setRegenBusy(mode);
    setRegenFeedback(null);
    try {
      const result = await onRegenerateThumbnails(mode);
      if (!result.ok) {
        setRegenFeedback({ kind: "error", message: result.message });
        return;
      }
      setConfirmForceRegen(false);
      if (result.value.queued === 0) {
        setRegenFeedback({ kind: "info", message: t("settings.thumbnailsUpToDate") });
      } else {
        setRegenFeedback({
          kind: "info",
          message: t("settings.thumbnailsQueuedSummary", {
            queued: result.value.queued,
            skipped: result.value.skipped,
          }),
        });
      }
    } finally {
      setRegenBusy(null);
    }
  };

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog app-settings-dialog library-settings-dialog"
        contentClassName="ui-dialog-shell__content--flush"
        dialogId="library-settings-dialog"
        isTopmost={pendingAction === null}
        onRequestClose={requestClose}
        headerActions={
          <button className="dialog-close" onClick={requestClose} type="button" {...iconActionAttrs(t("common.close"))}>
            <Icon name="close" size={16} />
          </button>
        }
        title={t("settings.librarySettings")}
      >
        <div className="app-settings-frame library-settings-frame">
          <nav aria-label={t("settings.librarySettingsCategories")} className="app-settings-nav">
            <div className="app-settings-nav-list" role="tablist">
              {(["general", "ignore", "sync", "ai", "semantic"] as const).map((item) => {
                const selected = category === item;
                const label = item === "general"
                  ? "settings.libraryGeneral"
                  : item === "ignore"
                    ? "settings.libraryIgnore"
                    : item === "sync"
                      ? "settings.sync.title"
                      : item === "ai"
                        ? "settings.libraryAi.title"
                        : "settings.librarySemantic.title";
                const icon = item === "general"
                  ? "settings"
                  : item === "ignore"
                    ? "eye-off"
                    : item === "sync"
                      ? "refresh"
                      : "smart";
                return (
                  <button
                    aria-selected={selected}
                    className={`app-settings-nav-item${selected ? " is-active" : ""}`}
                    id={`library-settings-tab-${item}`}
                    key={item}
                    onClick={() => requestCategory(item)}
                    role="tab"
                    type="button"
                  >
                    <Icon name={icon} size={16} />
                    <span>{t(label)}</span>
                  </button>
                );
              })}
            </div>
          </nav>
          <main
            aria-labelledby={`library-settings-tab-${category}`}
            className="app-settings-content"
            role="tabpanel"
          >
            {category === "general" ? (
              <>
                <div className="app-settings-page-heading">
                  <h3>{t("settings.libraryGeneral")}</h3>
                  <p>{t("settings.libraryGeneralHint")}</p>
                </div>
                <section className="app-settings-card">
                  <div className="app-settings-row app-settings-row-stack">
                    <div className="app-settings-row-copy">
                      <strong>{t("settings.libraryName")}</strong>
                      <span>{t("settings.libraryNameHint")}</span>
                    </div>
                    <div className="library-settings-name-row">
                      <input className="text-field" ref={nameInputRef} value={name} onChange={(event) => setName(event.target.value)} />
                      <button className="primary-button" disabled={!name.trim() || savingName} onClick={() => void saveName()} type="button">{t("common.save")}</button>
                    </div>
                  </div>
                  <div className="app-settings-card-divider" />
                  <div className="app-settings-row app-settings-row-stack">
                    <div className="app-settings-row-copy">
                      <strong>{t("settings.libraryLocation")}</strong>
                      <span className="library-settings-path">{library.displayPath}</span>
                    </div>
                  </div>
                </section>
                {onRegenerateThumbnails ? (
                  <>
                    <div className="app-settings-page-heading library-settings-section-heading">
                      <h3>{t("settings.libraryThumbnails")}</h3>
                      <p>{t("settings.libraryThumbnailsHint")}</p>
                    </div>
                    <section className="app-settings-card" data-testid="library-settings-thumbnails-card">
                      <div className="app-settings-row">
                        <div className="app-settings-row-copy">
                          <strong>{t("settings.thumbnailsRegenerateNeeded")}</strong>
                          <span>{t("settings.thumbnailsRegenerateNeededHint")}</span>
                        </div>
                        <div className="library-settings-action-group">
                          <button
                            className="primary-button"
                            data-testid="library-thumbnails-regenerate-needed"
                            disabled={regenBusy !== null}
                            onClick={() => void runRegenerateThumbnails("needed")}
                            type="button"
                          >
                            {regenBusy === "needed"
                              ? t("settings.thumbnailsScanning")
                              : t("settings.thumbnailsCheckAndRebuild")}
                          </button>
                        </div>
                      </div>
                      <div className="app-settings-card-divider" />
                      <div className="app-settings-row">
                        <div className="app-settings-row-copy">
                          <strong>{t("settings.thumbnailsForceRebuildAll")}</strong>
                          <span>{t("settings.thumbnailsForceRebuildAllHint")}</span>
                        </div>
                        <div className="library-settings-action-group">
                          {confirmForceRegen ? (
                            <>
                              <button
                                className="secondary-button"
                                disabled={regenBusy !== null}
                                onClick={() => setConfirmForceRegen(false)}
                                type="button"
                              >
                                {t("common.cancel")}
                              </button>
                              <button
                                className="primary-button"
                                data-testid="library-thumbnails-regenerate-all-confirm"
                                disabled={regenBusy !== null}
                                onClick={() => void runRegenerateThumbnails("all")}
                                type="button"
                              >
                                {regenBusy === "all"
                                  ? t("settings.thumbnailsRegenerating")
                                  : t("settings.thumbnailsForceRebuildConfirm")}
                              </button>
                            </>
                          ) : (
                            <button
                              className="secondary-button"
                              data-testid="library-thumbnails-regenerate-all"
                              disabled={regenBusy !== null}
                              onClick={() => setConfirmForceRegen(true)}
                              type="button"
                            >
                              {t("settings.thumbnailsForceRebuildAction")}
                            </button>
                          )}
                        </div>
                      </div>
                      {regenFeedback ? (
                        <>
                          <div className="app-settings-card-divider" />
                          <p
                            className={`library-settings-thumbnail-feedback${regenFeedback.kind === "error" ? " is-error" : ""}`}
                            data-testid="library-thumbnails-feedback"
                            role="status"
                          >
                            {regenFeedback.message}
                          </p>
                        </>
                      ) : null}
                    </section>
                  </>
                ) : null}
              </>
            ) : category === "ignore" ? (
              <>
                <div className="app-settings-page-heading">
                  <h3>{t("settings.libraryIgnore")}</h3>
                  <p>{t("settings.libraryIgnoreHint")}</p>
                </div>
                <section className="app-settings-card library-settings-gitignore-card">
                  <div className="library-settings-gitignore-heading">
                    <div className="app-settings-row-copy">
                      <strong>{t("settings.gitignoreFile")}</strong>
                      <span>{t("settings.gitignoreFileHint")}</span>
                    </div>
                    <button
                      aria-expanded={helpOpen}
                      className="library-settings-help-button"
                      onClick={() => setHelpOpen((current) => !current)}
                      data-hover-tip={t("settings.gitignoreSyntax")}
                      type="button"
                    >
                      ?
                    </button>
                  </div>
                  {helpOpen ? <p className="library-settings-gitignore-help">{t("settings.gitignoreSyntax")}</p> : null}
                  <textarea
                    aria-label={t("settings.gitignoreFile")}
                    className="library-settings-gitignore-editor"
                    onChange={(event) => setGitignoreDraft(event.target.value)}
                    spellCheck={false}
                    value={gitignoreDraft}
                  />
                  <div className="library-settings-gitignore-actions">
                    <span>{t("settings.gitignoreSaveHint")}</span>
                    <button
                      className="primary-button"
                      disabled={savingIgnore || gitignoreDraft === gitignoreContent}
                      onClick={() => void saveGitignore()}
                      type="button"
                    >
                      {savingIgnore ? t("common.saving") : t("common.save")}
                    </button>
                  </div>
                  <GitignorePreviewPanel draft={gitignoreDraft} onPreview={onPreviewGitignore} />
                </section>
              </>
            ) : category === "sync" ? (
              <SyncSettingsSection
                callbacks={syncCallbacks}
                library={library}
                onDirtyChange={setSyncDirty}
                syncProgress={syncProgress}
              />
            ) : category === "ai" ? (
              <LibraryAiSettings
                callbacks={aiCallbacks}
                libraryId={library.libraryId}
                onOpenGlobalAiSettings={onOpenGlobalAiSettings}
                onSaved={onLibraryAiSaved}
              />
            ) : (
              <LibraryEmbeddingSettings
                callbacks={embeddingCallbacks}
                index={embeddingIndex}
                libraryId={library.libraryId}
                onOpenAppSemanticSettings={onOpenAppSemanticSettings}
              />
            )}
          </main>
        </div>
      </DialogShell>
      <UnsavedChangesDialog
        onDiscard={() => {
          const action = pendingAction;
          setPendingAction(null);
          setName(library.displayName);
          setGitignoreDraft(gitignoreContent);
          setSyncDirty(false);
          if (action?.kind === "close") {
            onClose();
          } else if (action?.kind === "category") {
            setCategory(action.category);
          }
        }}
        onKeepEditing={() => setPendingAction(null)}
        open={pendingAction !== null}
      />
    </div>
  );
}
