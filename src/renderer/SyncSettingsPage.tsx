import { useEffect, useState, type ReactNode } from "react";

import type { SyncCapabilities } from "../shared/library-api";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { SettingsCard } from "./ui/patterns";
import { Switch } from "./ui/primitives";
import { syncUnavailableMessageKey, type SyncServerSummary } from "./sync-settings-types";

export interface SyncServerSettingsCallbacks {
  syncListServers(): Promise<{ ok: true; value: SyncServerSummary[] } | { ok: false; message: string }>;
  syncSaveServer(input: { id?: string; baseUrl: string; username?: string; password?: string; allowInsecureTls?: boolean }): Promise<{ ok: true; value: { id: string } } | { ok: false; message: string }>;
  syncDeleteServer(input: { id: string }): Promise<{ ok: true } | { ok: false; message: string }>;
  syncProbe(input: { serverId: string }): Promise<{ ok: true; value: SyncCapabilities } | { ok: false; message: string }>;
}

type BusyState = "save" | "delete" | null;

type ServerConnectionState = "checking" | "connected" | "failed";

interface ServerConnection {
  state: ServerConnectionState;
  message?: string;
}

function ConnectionDot({ state }: { state: ServerConnectionState | "idle" }): ReactNode {
  return <span className="sync-status-dot" data-state={state} />;
}

/**
 * Global sync-server management (Serpent-xffq). Structured as two clean native
 * SettingsCards (configured servers list + add/edit server form) with proper
 * section dividers and field-level proximity matching NetworkSettingsPage.
 */
export function SyncSettingsPage({
  callbacks,
  onDirtyChange,
}: {
  callbacks: SyncServerSettingsCallbacks;
  onDirtyChange?: (dirty: boolean) => void;
}): ReactNode {
  const t = useT();
  const [servers, setServers] = useState<SyncServerSummary[]>([]);
  const [connections, setConnections] = useState<Record<string, ServerConnection>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [allowInsecureTls, setAllowInsecureTls] = useState(false);
  const [busy, setBusy] = useState<BusyState>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const editingServer = editingId ? servers.find((item) => item.id === editingId) : undefined;
  const isDirty = editingServer
    ? baseUrl.trim() !== editingServer.baseUrl
      || username.trim() !== (editingServer.username ?? "")
      || password !== ""
      || allowInsecureTls !== editingServer.allowInsecureTls
    : baseUrl.trim() !== ""
      || username.trim() !== ""
      || password !== ""
      || allowInsecureTls;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const probeServer = async (serverId: string, hasPassword: boolean) => {
    setConnections((current) => ({ ...current, [serverId]: { state: "checking" } }));
    const probe = await callbacks.syncProbe({ serverId });
    if (!probe.ok) {
      setConnections((current) => ({ ...current, [serverId]: { state: "failed", message: probe.message } }));
      return;
    }
    if (!probe.value.supportsContentTransfer) {
      setConnections((current) => ({
        ...current,
        [serverId]: {
          state: "failed",
          message: t(syncUnavailableMessageKey(probe.value.auth, hasPassword)),
        },
      }));
      return;
    }
    setConnections((current) => ({ ...current, [serverId]: { state: "connected" } }));
  };

  const reload = async () => {
    const listed = await callbacks.syncListServers();
    if (listed.ok) {
      setServers(listed.value);
      for (const server of listed.value) {
        void probeServer(server.id, server.hasPassword);
      }
    }
  };

  useEffect(() => {
    void (async () => {
      const listed = await callbacks.syncListServers();
      if (!listed.ok) return;
      setServers(listed.value);
      for (const server of listed.value) {
        void probeServer(server.id, server.hasPassword);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resetForm = () => {
    setEditingId(null);
    setBaseUrl("");
    setUsername("");
    setPassword("");
    setAllowInsecureTls(false);
    setError(null);
    setNotice(null);
  };

  const startEdit = (server: SyncServerSummary) => {
    setEditingId(server.id);
    setBaseUrl(server.baseUrl);
    setUsername(server.username ?? "");
    setPassword("");
    setAllowInsecureTls(server.allowInsecureTls);
    setError(null);
    setNotice(null);
  };

  const saveServer = async () => {
    const url = baseUrl.trim();
    if (!url) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      const saved = await callbacks.syncSaveServer({
        id: editingId ?? undefined,
        baseUrl: url,
        username: username.trim() || undefined,
        password: password || undefined,
        allowInsecureTls: allowInsecureTls || undefined,
      });
      if (!saved.ok) {
        setError(saved.message);
        return;
      }
      setNotice(t("settings.sync.saved"));
      resetForm();
      await reload();
    } finally {
      setBusy(null);
    }
  };

  const deleteServer = async (serverId: string) => {
    if (confirmingDeleteId !== serverId) {
      setConfirmingDeleteId(serverId);
      return;
    }
    setBusy("delete");
    setError(null);
    setNotice(null);
    try {
      const deleted = await callbacks.syncDeleteServer({ id: serverId });
      if (!deleted.ok) {
        setError(deleted.message);
        return;
      }
      if (editingId === serverId) {
        setEditingId(null);
        setBaseUrl("");
        setUsername("");
        setPassword("");
        setAllowInsecureTls(false);
      }
      setNotice(t("settings.sync.deleted"));
      setConfirmingDeleteId(null);
      await reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <SettingsCard className="sync-settings-card">
        <div className="app-settings-row-copy">
          <strong>{t("settings.sync.serversTitle")}</strong>
          <span>{t("settings.sync.serversHint")}</span>
        </div>

        <div className="app-settings-card-divider" />

        {servers.length === 0 ? (
          <p className="app-settings-help-note sync-settings-empty-note">
            {t("settings.sync.noServers")}
          </p>
        ) : (
          servers.map((server, index) => {
            const connection = connections[server.id];
            const state = connection?.state ?? "idle";
            const label = state === "checking"
              ? t("settings.sync.connectionChecking")
              : state === "connected"
                ? t("settings.sync.connectionConnected")
                : state === "failed"
                  ? t("settings.sync.connectionFailed")
                  : t("settings.sync.connectionUnknown");
            return (
              <div key={server.id}>
                {index > 0 ? <div className="app-settings-card-divider" /> : null}
                <div className="app-settings-action-row">
                  <div className="app-settings-row-copy">
                    <strong>{server.baseUrl}</strong>
                    <span>
                      {server.username
                        ? t("settings.sync.serverSummary", {
                            username: server.username,
                            password: server.hasPassword ? t("settings.sync.passwordStored") : t("settings.sync.passwordNone"),
                          })
                        : t("settings.sync.serverSummaryAnonymous", {
                            password: server.hasPassword ? t("settings.sync.passwordStored") : t("settings.sync.passwordNone"),
                          })}
                      {state === "failed" && connection?.message ? ` · ${connection.message}` : ""}
                    </span>
                  </div>
                  <div className="app-settings-option-group">
                    <span className="sync-status-indicator" data-state={state}>
                      <ConnectionDot state={state} />
                      <span>{label}</span>
                    </span>
                    <button className="secondary-button" disabled={busy !== null} onClick={() => startEdit(server)} type="button">
                      {t("settings.sync.edit")}
                    </button>
                    <button
                      className="secondary-button"
                      disabled={busy !== null}
                      onClick={() => void deleteServer(server.id)}
                      type="button"
                    >
                      {confirmingDeleteId === server.id ? t("settings.sync.deleteConfirm") : t("settings.sync.delete")}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </SettingsCard>

      <SettingsCard className="sync-settings-card">
        <div className="app-settings-row-copy">
          <strong>{editingId ? t("settings.sync.editServer") : t("settings.sync.addServer")}</strong>
        </div>

        <div className="app-settings-card-divider" />

        <div className="app-settings-row app-settings-row-stack sync-settings-field">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.webdavUrl")}</strong>
            <span>{t("settings.sync.webdavUrlHint")}</span>
          </div>
          <input
            aria-label={t("settings.sync.webdavUrl")}
            className="text-field"
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://nas.local/dav/share/"
            value={baseUrl}
          />
        </div>

        <div className="app-settings-card-divider" />

        <div className="app-settings-row app-settings-row-stack sync-settings-field">
          <div className="app-settings-row-copy">
            <strong>{t("settings.sync.credentials")}</strong>
            <span>{t("settings.sync.credentialsHint")}</span>
          </div>
          <div className="library-settings-name-row">
            <input
              aria-label={t("settings.sync.username")}
              className="text-field"
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t("settings.sync.username")}
              value={username}
            />
            <div className="field-with-visibility-toggle">
              <input
                aria-label={t("settings.sync.password")}
                className="text-field field-with-visibility-input"
                onChange={(event) => setPassword(event.target.value)}
                placeholder={editingId ? t("settings.sync.passwordKeepHint") : t("settings.sync.password")}
                type={showPassword ? "text" : "password"}
                value={password}
              />
              <button
                className="visibility-toggle"
                onClick={() => setShowPassword((prev) => !prev)}
                type="button"
                {...iconActionAttrs(
                  showPassword ? t("settings.sync.hidePassword") : t("settings.sync.showPassword"),
                )}
              >
                <Icon name={showPassword ? "eye-off" : "eye"} size={14} />
              </button>
            </div>
          </div>
        </div>

        <div className="app-settings-card-divider" />

        <label className="app-settings-toggle-row sync-settings-toggle-row">
          <span className="app-settings-row-copy">
            <strong>{t("settings.sync.insecureTls")}</strong>
            <span>{t("settings.sync.insecureTlsHint")}</span>
          </span>
          <Switch
            aria-label={t("settings.sync.insecureTls")}
            checked={allowInsecureTls}
            onCheckedChange={setAllowInsecureTls}
          />
        </label>

        {error ? <p className="settings-error-message sync-settings-feedback">{error}</p> : null}
        {notice ? <p className="settings-success-message sync-settings-feedback">{notice}</p> : null}

        <div className="app-settings-card-divider" />

        <div className="app-settings-action-row sync-settings-footer">
          <span className="app-settings-row-copy" />
          <div className="app-settings-option-group">
            {editingId ? (
              <button className="secondary-button" disabled={busy !== null} onClick={resetForm} type="button">
                {t("common.cancel")}
              </button>
            ) : null}
            <button
              className="primary-button"
              disabled={busy !== null || !baseUrl.trim()}
              onClick={() => void saveServer()}
              type="button"
            >
              {busy === "save" ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </div>
      </SettingsCard>
    </>
  );
}
