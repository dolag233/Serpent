import { useEffect, useState, type ReactNode } from "react";

import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  DEFAULT_PROXY_TEST_URL,
  formatProxyBypassText,
  parseProxyBypassText,
  type NetworkProxyTestResult,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type ProxyMode,
  type ProxyProtocol,
  type SerpentNetworkApi,
} from "../shared/network-settings";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { SettingsCard } from "./ui/patterns";
import { Select, Switch } from "./ui/primitives";

const PROXY_PROTOCOL_OPTIONS: Array<{ value: ProxyProtocol; label: string }> = [
  { value: "http", label: "HTTP" },
  { value: "https", label: "HTTPS" },
  { value: "socks5", label: "SOCKS5" },
];

type ProxyTestBanner =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "connected"; message: string }
  | { state: "failed"; message: string };

export interface NetworkSettingsPageProps {
  networkApi?: SerpentNetworkApi;
  onDirtyChange?: (dirty: boolean) => void;
}

export function NetworkSettingsPage({
  networkApi,
  onDirtyChange,
}: NetworkSettingsPageProps): ReactNode {
  const t = useT();
  const [snapshot, setSnapshot] = useState<NetworkSettingsSnapshot>(
    DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  );
  const [loaded, setLoaded] = useState(false);

  // Proxy form state
  const [mode, setMode] = useState<ProxyMode>("system");
  const [lastEnabledMode, setLastEnabledMode] = useState<Exclude<ProxyMode, "direct">>("system");
  const [protocol, setProtocol] = useState<ProxyProtocol>("http");
  const [host, setHost] = useState("");
  const [portText, setPortText] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [bypassText, setBypassText] = useState("");
  const [bypassWebdavSync, setBypassWebdavSync] = useState(false);

  // Test & feedback state
  const [testUrl, setTestUrl] = useState(DEFAULT_PROXY_TEST_URL);
  const [proxyTest, setProxyTest] = useState<ProxyTestBanner>({ state: "idle" });
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [proxyNotice, setProxyNotice] = useState<string | null>(null);

  const applySnapshot = (next: NetworkSettingsSnapshot) => {
    setSnapshot(next);
    setMode(next.proxy.mode);
    if (next.proxy.mode !== "direct") {
      setLastEnabledMode(next.proxy.mode);
    } else if (next.proxy.host.trim() !== "") {
      setLastEnabledMode("custom");
    }
    setProtocol(next.proxy.protocol);
    setHost(next.proxy.host);
    setPortText(next.proxy.port === null ? "" : String(next.proxy.port));
    setUsername(next.proxy.username);
    setPassword("");
    setClearPassword(false);
    setBypassText(formatProxyBypassText(next.proxy.bypassList));
    setBypassWebdavSync(next.proxy.bypassWebdavSync);
  };

  useEffect(() => {
    if (!networkApi) return;
    let cancelled = false;
    void networkApi.get().then((data) => {
      if (cancelled) return;
      applySnapshot(data);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [networkApi]);

  const proxyEnabled = mode !== "direct";
  const isDirty = loaded && (
    mode !== snapshot.proxy.mode
    || protocol !== snapshot.proxy.protocol
    || host.trim() !== snapshot.proxy.host
    || portText.trim() !== (snapshot.proxy.port === null ? "" : String(snapshot.proxy.port))
    || username.trim() !== snapshot.proxy.username
    || password !== ""
    || clearPassword
    || JSON.stringify(parseProxyBypassText(bypassText)) !== JSON.stringify(snapshot.proxy.bypassList)
    || bypassWebdavSync !== snapshot.proxy.bypassWebdavSync
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => () => {
    onDirtyChange?.(false);
  }, [onDirtyChange]);

  const mutationErrorMessage = (
    code: Extract<NetworkSettingsMutationResult, { ok: false }>["code"],
  ): string => {
    switch (code) {
      case "invalid-proxy-host":
        return t("settings.network.invalidHost");
      case "invalid-proxy-port":
        return t("settings.network.invalidPort");
      case "credential-storage-unavailable":
        return t("settings.network.credentialStorageUnavailable");
      case "invalid-domain":
        return t("settings.network.invalidDomain");
      default:
        return t("settings.network.saveFailed");
    }
  };

  const testFailureReason = (
    result: Extract<NetworkProxyTestResult, { ok: false }>,
  ): string => {
    if (result.message) return result.message;
    switch (result.code) {
      case "invalid-test-url":
        return t("settings.network.invalidDomain");
      case "invalid-proxy-host":
        return t("settings.network.invalidHost");
      case "invalid-proxy-port":
        return t("settings.network.invalidPort");
      case "proxy-auth-failed":
        return "407 Authentication failed";
      case "timeout":
        return "Timed out";
      case "proxy-unreachable":
        return "Proxy server unreachable";
      default:
        return result.code;
    }
  };

  const buildProxyPayload = () => {
    const parsedPort = portText.trim() === "" ? null : Number(portText.trim());
    const validPort =
      parsedPort !== null && Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
        ? parsedPort
        : null;
    return {
      mode,
      protocol,
      host: host.trim(),
      port: mode === "custom" ? (parsedPort ?? -1) : validPort,
      username: username.trim(),
      ...(password !== "" ? { password } : {}),
      clearPassword,
      bypassList: parseProxyBypassText(bypassText),
      bypassWebdavSync,
    };
  };

  const validatePortBeforeSend = (): number | null | "invalid" => {
    const trimmed = portText.trim();
    if (trimmed === "") {
      return mode === "custom" ? "invalid" : null;
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return "invalid";
    }
    return parsed;
  };

  const handleSaveProxy = async () => {
    if (!networkApi) return;
    setProxyError(null);
    setProxyNotice(null);
    const portOrInvalid = validatePortBeforeSend();
    if (portOrInvalid === "invalid") {
      setProxyError(t("settings.network.invalidPort"));
      return;
    }
    if (mode === "custom" && !host.trim()) {
      setProxyError(t("settings.network.invalidHost"));
      return;
    }
    setSavingProxy(true);
    try {
      const result = await networkApi.saveProxy({
        ...buildProxyPayload(),
        port: portOrInvalid,
      });
      if (!result.ok) {
        setProxyError(mutationErrorMessage(result.code));
        return;
      }
      applySnapshot(result.snapshot);
      setProxyNotice(t("settings.network.saved"));
    } finally {
      setSavingProxy(false);
    }
  };

  const handleTestProxy = async () => {
    if (!networkApi) return;
    setProxyError(null);
    setProxyNotice(null);
    const portOrInvalid = validatePortBeforeSend();
    if (portOrInvalid === "invalid") {
      setProxyError(t("settings.network.invalidPort"));
      return;
    }
    if (mode === "custom" && !host.trim()) {
      setProxyError(t("settings.network.invalidHost"));
      return;
    }
    setProxyTest({ state: "checking" });
    const result = await networkApi.testProxy({
      testUrl: testUrl.trim() || DEFAULT_PROXY_TEST_URL,
      proxy: {
        ...buildProxyPayload(),
        port: portOrInvalid,
      },
    });
    if (result.ok) {
      setProxyTest({
        state: "connected",
        message: t("settings.network.testPassed", {
          latencyMs: result.latencyMs,
          statusCode: result.statusCode,
          route: result.resolvedProxySummary,
        }),
      });
    } else {
      setProxyTest({
        state: "failed",
        message: t("settings.network.testFailed", {
          reason: testFailureReason(result),
        }),
      });
    }
  };

  if (!networkApi) {
    return (
      <SettingsCard>
        <p className="app-settings-help-note">{t("settings.network.unavailable")}</p>
      </SettingsCard>
    );
  }

  return (
    <>
      <SettingsCard>
        <label className="app-settings-toggle-row">
          <span className="app-settings-row-copy">
            <strong>{t("settings.network.enableProxy")}</strong>
            <span>{t("settings.network.enableProxyHint")}</span>
          </span>
          <Switch
            aria-label={t("settings.network.enableProxy")}
            checked={proxyEnabled}
            disabled={!loaded || savingProxy}
            onCheckedChange={(checked) => {
              if (checked) {
                setMode(lastEnabledMode);
              } else {
                if (mode !== "direct") setLastEnabledMode(mode);
                setMode("direct");
              }
              setProxyError(null);
              setProxyNotice(null);
            }}
          />
        </label>

        {proxyEnabled ? (
          <>
            <div className="app-settings-card-divider" />
            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.network.proxyMode")}</strong>
                <span>{t("settings.network.proxyHint")}</span>
              </div>
              <div
                aria-label={t("settings.network.proxyMode")}
                className="app-settings-option-group"
                role="radiogroup"
              >
                {(
                  [
                    { value: "system", label: t("settings.network.modeSystem") },
                    { value: "custom", label: t("settings.network.modeCustom") },
                  ] as const
                ).map((option) => (
                  <button
                    aria-checked={mode === option.value}
                    className="app-settings-option"
                    disabled={!loaded || savingProxy}
                    key={option.value}
                    onClick={() => {
                      setLastEnabledMode(option.value);
                      setMode(option.value);
                      setProxyError(null);
                      setProxyNotice(null);
                    }}
                    role="radio"
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="app-settings-card-divider" />
            <p className="app-settings-help-note">{t("settings.network.proxyDisabledNote")}</p>
          </>
        )}

        {mode === "custom" ? (
          <>
            <div className="app-settings-card-divider" />

            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.network.host")}</strong>
              </div>
              <div className="network-proxy-endpoint-row">
                <Select
                  aria-label={t("settings.network.protocol")}
                  className="text-field"
                  disabled={savingProxy}
                  layer="modal"
                  onValueChange={(value) => {
                    if (value === "http" || value === "https" || value === "socks5") {
                      setProtocol(value);
                    }
                  }}
                  options={PROXY_PROTOCOL_OPTIONS}
                  value={protocol}
                />
                <input
                  aria-label={t("settings.network.host")}
                  className="text-field"
                  disabled={savingProxy}
                  onChange={(event) => {
                    setHost(event.target.value);
                    setProxyError(null);
                    setProxyNotice(null);
                  }}
                  placeholder={t("settings.network.hostPlaceholder")}
                  value={host}
                />
                <input
                  aria-label={t("settings.network.port")}
                  className="text-field"
                  disabled={savingProxy}
                  inputMode="numeric"
                  onChange={(event) => {
                    setPortText(event.target.value);
                    setProxyError(null);
                    setProxyNotice(null);
                  }}
                  placeholder={t("settings.network.portPlaceholder")}
                  value={portText}
                />
              </div>
            </div>

            <div className="app-settings-card-divider" />

            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.network.credentials")}</strong>
                <span>{t("settings.network.credentialsHint")}</span>
              </div>
              <div className="library-settings-name-row">
                <input
                  aria-label={t("settings.network.username")}
                  className="text-field"
                  disabled={savingProxy}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    setProxyNotice(null);
                  }}
                  placeholder={t("settings.network.username")}
                  value={username}
                />
                <div className="field-with-visibility-toggle">
                  <input
                    aria-label={t("settings.network.password")}
                    className="text-field field-with-visibility-input"
                    disabled={savingProxy}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (event.target.value !== "") setClearPassword(false);
                      setProxyNotice(null);
                    }}
                    placeholder={
                      snapshot.proxy.hasPassword && !clearPassword
                        ? t("settings.network.passwordKeepHint")
                        : t("settings.network.password")
                    }
                    type={showPassword ? "text" : "password"}
                    value={password}
                  />
                  <button
                    className="visibility-toggle"
                    onClick={() => setShowPassword((prev) => !prev)}
                    type="button"
                    {...iconActionAttrs(
                      showPassword
                        ? t("settings.network.hidePassword")
                        : t("settings.network.showPassword"),
                    )}
                  >
                    <Icon name={showPassword ? "eye-off" : "eye"} size={14} />
                  </button>
                </div>
              </div>
              {snapshot.proxy.hasPassword && !clearPassword && password === "" ? (
                <div>
                  <button
                    className="secondary-button"
                    disabled={savingProxy}
                    onClick={() => setClearPassword(true)}
                    type="button"
                  >
                    {t("settings.network.clearPassword")}
                  </button>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </SettingsCard>

      <SettingsCard>
        {mode !== "direct" ? (
          <>
            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.network.bypassList")}</strong>
                <span>{t("settings.network.bypassListHint")}</span>
              </div>
              <textarea
                aria-label={t("settings.network.bypassList")}
                className="text-field network-proxy-bypass-input"
                disabled={savingProxy}
                onChange={(event) => {
                  setBypassText(event.target.value);
                  setProxyNotice(null);
                }}
                rows={2}
                value={bypassText}
              />
            </div>

            <div className="app-settings-card-divider" />
          </>
        ) : null}

        <label className="app-settings-toggle-row">
          <span className="app-settings-row-copy">
            <strong>{t("settings.network.bypassWebdavSync")}</strong>
            <span>{t("settings.network.bypassWebdavSyncHint")}</span>
          </span>
          <Switch
            aria-label={t("settings.network.bypassWebdavSync")}
            checked={bypassWebdavSync}
            disabled={!loaded || savingProxy}
            onCheckedChange={(checked) => {
              setBypassWebdavSync(checked);
              setProxyNotice(null);
            }}
          />
        </label>

        <div className="app-settings-card-divider" />

        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.network.testUrl")}</strong>
          </div>
          <div className="network-test-bar">
            <input
              aria-label={t("settings.network.testUrl")}
              className="text-field"
              disabled={savingProxy || proxyTest.state === "checking"}
              onChange={(event) => setTestUrl(event.target.value)}
              placeholder={DEFAULT_PROXY_TEST_URL}
              value={testUrl}
            />
            <button
              className="secondary-button"
              disabled={!loaded || savingProxy || proxyTest.state === "checking"}
              onClick={() => void handleTestProxy()}
              type="button"
            >
              {proxyTest.state === "checking"
                ? t("settings.network.testing")
                : t("settings.network.testConnection")}
            </button>
            <button
              className="primary-button"
              disabled={!loaded || savingProxy}
              onClick={() => void handleSaveProxy()}
              type="button"
            >
              {savingProxy ? t("common.saving") : t("common.save")}
            </button>
          </div>
          {proxyTest.state !== "idle" ? (
            <span className="sync-status-indicator" data-state={proxyTest.state}>
              <span className="sync-status-dot" />
              <span>
                {proxyTest.state === "checking"
                  ? t("settings.network.testing")
                  : proxyTest.message}
              </span>
            </span>
          ) : null}
          {proxyError ? <p className="settings-error-message">{proxyError}</p> : null}
          {proxyNotice ? <p className="settings-success-message">{proxyNotice}</p> : null}
        </div>
      </SettingsCard>
    </>
  );
}
