import type { ReactNode } from "react";

import { useT } from "./i18n";
import { Icon } from "./Icons";

export interface OnlineTrustPromptProps {
  url: string;
  placeholderUrl?: string | null;
  onOpenOnce: () => void;
  onTrustAndOpen?: () => void;
  onOpenExternal: () => void;
  externalActionLabel?: string;
}

/**
 * Shared security confirmation prompt before embedding an untrusted webpage
 * or third-party video player frame inside Serpent.
 */
export function OnlineTrustPrompt({
  url,
  placeholderUrl,
  onOpenOnce,
  onTrustAndOpen,
  onOpenExternal,
  externalActionLabel,
}: OnlineTrustPromptProps): ReactNode {
  const t = useT();
  return (
    <div className="online-trust-card" role="region" aria-label={t("online.trustTitle")}>
      {placeholderUrl ? (
        <img alt="" className="online-fallback-thumb" src={placeholderUrl} />
      ) : null}
      <div className="online-trust-badge">
        <Icon name="warning" size={18} />
      </div>
      <div className="online-trust-header">
        <strong>{t("online.trustTitle")}</strong>
      </div>
      <p className="online-trust-body">{t("online.trustBody")}</p>
      <div className="online-viewer-full-url">{url}</div>
      <div className="online-trust-actions">
        <button className="secondary-button" onClick={onOpenExternal} type="button">
          {externalActionLabel ?? t("online.openInSystemBrowser")}
        </button>
        <button className="secondary-button" onClick={onOpenOnce} type="button">
          {t("online.trustOpenOnce")}
        </button>
        {onTrustAndOpen ? (
          <button className="primary-button" onClick={onTrustAndOpen} type="button">
            {t("online.trustSiteAndOpen")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
