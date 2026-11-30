import { useEffect, useState, type ReactNode } from "react";

import type { CriticalConfirmationDecision } from "../shared/critical-confirmation";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type SerpentNetworkApi,
} from "../shared/network-settings";
import { CriticalConfirmationDialog } from "./CriticalConfirmationDialog";
import { useT } from "./i18n";
import {
  ONLINE_LINK_PASTE_BEHAVIOR_OPTIONS,
  loadOnlineLinkPreferences,
  saveOnlineLinkPreferences,
  type OnlineLinkPasteBehavior,
} from "./online-link-preferences";
import { SettingsCard } from "./ui/patterns";
import { createShellPortal } from "./ui/ShellStyleScope";
import { Switch } from "./ui/primitives";

export interface OnlineAssetSettingsSectionProps {
  networkApi?: SerpentNetworkApi;
}

/**
 * URL asset preferences & webpage security settings housed under Settings -> Assets.
 */
export function OnlineAssetSettingsSection({
  networkApi,
}: OnlineAssetSettingsSectionProps): ReactNode {
  const t = useT();
  const [linkPreferences, setLinkPreferences] = useState(() =>
    loadOnlineLinkPreferences(),
  );
  const [snapshot, setSnapshot] = useState<NetworkSettingsSnapshot>(
    DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  );
  const [loaded, setLoaded] = useState(false);
  const [domainDraft, setDomainDraft] = useState("");
  const [securityBusy, setSecurityBusy] = useState(false);
  const [securityError, setSecurityError] = useState<string | null>(null);
  const [confirmAllowAnyOpen, setConfirmAllowAnyOpen] = useState(false);

  useEffect(() => {
    if (!networkApi) return;
    let cancelled = false;
    void networkApi.get().then((data) => {
      if (cancelled) return;
      setSnapshot(data);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [networkApi]);

  const mutationErrorMessage = (
    code: Extract<NetworkSettingsMutationResult, { ok: false }>["code"],
  ): string => {
    switch (code) {
      case "invalid-domain":
        return t("settings.network.invalidDomain");
      case "trusted-domain-limit":
        return t("settings.network.trustedDomainLimit");
      default:
        return t("settings.network.saveFailed");
    }
  };

  const handleSelectPasteBehavior = (pasteBehavior: OnlineLinkPasteBehavior) => {
    const saved = saveOnlineLinkPreferences({ version: 1, pasteBehavior });
    setLinkPreferences(saved);
  };

  const commitAllowAnyWebpage = async (checked: boolean) => {
    if (!networkApi) return;
    setSecurityError(null);
    setSecurityBusy(true);
    try {
      const result = await networkApi.setAllowAnyWebpage(checked);
      if (!result.ok) {
        setSecurityError(mutationErrorMessage(result.code));
        return;
      }
      setSnapshot(result.snapshot);
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleToggleAllowAnyWebpage = (checked: boolean) => {
    if (!networkApi || securityBusy) return;
    if (checked) {
      setConfirmAllowAnyOpen(true);
      return;
    }
    void commitAllowAnyWebpage(false);
  };

  const handleConfirmAllowAnyDecision = (decision: CriticalConfirmationDecision) => {
    setConfirmAllowAnyOpen(false);
    if (decision === "confirm") {
      void commitAllowAnyWebpage(true);
    }
  };

  const handleAddTrustedDomain = async () => {
    if (!networkApi) return;
    const candidate = domainDraft.trim();
    if (!candidate) return;
    setSecurityError(null);
    setSecurityBusy(true);
    try {
      const result = await networkApi.addTrustedDomain(candidate);
      if (!result.ok) {
        setSecurityError(mutationErrorMessage(result.code));
        return;
      }
      setSnapshot(result.snapshot);
      setDomainDraft("");
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleRemoveTrustedDomain = async (domain: string) => {
    if (!networkApi) return;
    setSecurityError(null);
    setSecurityBusy(true);
    try {
      const result = await networkApi.removeTrustedDomain(domain);
      if (!result.ok) {
        setSecurityError(mutationErrorMessage(result.code));
        return;
      }
      setSnapshot(result.snapshot);
    } finally {
      setSecurityBusy(false);
    }
  };

  const confirmationModal = confirmAllowAnyOpen ? (
    <CriticalConfirmationDialog
      confirmVariant="danger"
      dialogId="allow-any-webpage-warning-dialog"
      onDecide={handleConfirmAllowAnyDecision}
      request={{
        requestId: "allow-any-webpage-warning",
        title: t("settings.network.allowAnyWebpageWarningTitle"),
        heading: t("settings.network.allowAnyWebpageWarningTitle"),
        message: t("settings.network.allowAnyWebpageWarningMessage"),
        detail: t("settings.network.allowAnyWebpageWarningDetail"),
        cancelLabel: t("common.cancel"),
        confirmLabel: t("settings.network.allowAnyWebpageConfirmEnable"),
        initialFocus: "cancel",
      }}
    />
  ) : null;

  return (
    <>
      <SettingsCard>
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.onlineAssets.pasteBehaviorTitle")}</strong>
            <span>{t("settings.onlineAssets.pasteBehaviorHint")}</span>
          </div>
          <div
            aria-label={t("settings.onlineAssets.pasteBehaviorTitle")}
            className="app-settings-option-group"
            role="radiogroup"
          >
            {ONLINE_LINK_PASTE_BEHAVIOR_OPTIONS.map((option) => (
              <button
                aria-checked={linkPreferences.pasteBehavior === option.value}
                className="app-settings-option"
                key={option.value}
                onClick={() => handleSelectPasteBehavior(option.value)}
                role="radio"
                type="button"
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </SettingsCard>

      {networkApi ? (
        <SettingsCard>
          <div className="app-settings-row-copy">
            <strong>{t("settings.network.securityTitle")}</strong>
            <span>{t("settings.network.securityHint")}</span>
          </div>

          <div className="app-settings-card-divider" />

          <label className="app-settings-toggle-row">
            <span className="app-settings-row-copy">
              <strong>{t("settings.network.allowAnyWebpage")}</strong>
              <span>{t("settings.network.allowAnyWebpageHint")}</span>
            </span>
            <Switch
              aria-label={t("settings.network.allowAnyWebpage")}
              checked={snapshot.webSecurity.allowAnyWebpage}
              disabled={!loaded || securityBusy}
              onCheckedChange={handleToggleAllowAnyWebpage}
            />
          </label>

          <div className="app-settings-card-divider" />

          <div className="app-settings-row app-settings-row-stack">
            <div className="app-settings-row-copy">
              <strong>{t("settings.network.trustedDomainsTitle")}</strong>
              <span>{t("settings.network.trustedDomainsHint")}</span>
            </div>
            <div className="network-test-bar">
              <input
                aria-label={t("settings.network.trustedDomainsTitle")}
                className="text-field"
                disabled={!loaded || securityBusy}
                onChange={(event) => {
                  setDomainDraft(event.target.value);
                  setSecurityError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleAddTrustedDomain();
                  }
                }}
                placeholder={t("settings.network.trustedDomainPlaceholder")}
                value={domainDraft}
              />
              <button
                className="secondary-button"
                disabled={!loaded || securityBusy || !domainDraft.trim()}
                onClick={() => void handleAddTrustedDomain()}
                type="button"
              >
                {t("settings.network.addTrustedDomain")}
              </button>
            </div>
            {securityError ? <p className="settings-error-message">{securityError}</p> : null}
            {snapshot.webSecurity.trustedDomains.length === 0 ? (
              <span className="app-settings-empty-hint">
                {t("settings.network.trustedDomainsEmpty")}
              </span>
            ) : (
              <div className="network-trusted-domain-list">
                {snapshot.webSecurity.trustedDomains.map((domain) => (
                  <div className="network-trusted-domain-row" key={domain}>
                    <span className="network-trusted-domain-name">{domain}</span>
                    <button
                      className="secondary-button"
                      disabled={securityBusy}
                      onClick={() => void handleRemoveTrustedDomain(domain)}
                      type="button"
                    >
                      {t("settings.network.removeTrustedDomain")}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </SettingsCard>
      ) : null}

      {confirmationModal && typeof document !== "undefined"
        ? createShellPortal(confirmationModal, document.body)
        : confirmationModal}
    </>
  );
}
