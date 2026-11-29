import { useEffect, useState, type FormEvent } from "react";

import type { SerpentNetworkApi } from "../shared/network-settings";
import {
  classifyOnlineUrl,
  extractOnlineLinkFromClipboard,
  validateOnlineHttpUrl,
  type OnlineAssetKind,
} from "../shared/online-assets";
import { useT } from "./i18n";
import { Icon } from "./Icons";
import { loadOnlineLinkPreferences } from "./online-link-preferences";
import { DialogShell } from "./ui/patterns";

type OnlineLinkWindow = Window & {
  serpent?: {
    network?: SerpentNetworkApi;
  };
};

export interface OnlineLinkDialogSubmitInput {
  url: string;
  kind?: OnlineAssetKind;
  title?: string;
  tags?: string[];
  remember?: boolean;
}

export interface OnlineLinkDialogProps {
  open: boolean;
  initialUrl?: string;
  initialTitle?: string;
  initialKind?: OnlineAssetKind | "auto";
  busy?: boolean;
  onClose: () => void;
  onSubmit: (input: OnlineLinkDialogSubmitInput) => Promise<void> | void;
}

export function OnlineLinkDialog({
  open,
  initialUrl = "",
  initialTitle = "",
  initialKind,
  busy = false,
  onClose,
  onSubmit,
}: OnlineLinkDialogProps) {
  if (!open) return null;
  const prefs = loadOnlineLinkPreferences();
  const resolvedInitialKind: OnlineAssetKind | "auto" =
    initialKind ?? (prefs.pasteBehavior === "ask" ? "auto" : prefs.pasteBehavior);
  const resolvedInitialRemember = prefs.pasteBehavior !== "ask";

  return (
    <OnlineLinkDialogContent
      busy={busy}
      initialKind={resolvedInitialKind}
      initialRemember={resolvedInitialRemember}
      initialTitle={initialTitle}
      initialUrl={initialUrl}
      key={`${initialUrl}\0${initialTitle}\0${resolvedInitialKind}\0${resolvedInitialRemember}`}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

function OnlineLinkDialogContent({
  initialUrl,
  initialTitle,
  initialKind,
  initialRemember,
  busy,
  onClose,
  onSubmit,
}: {
  initialUrl: string;
  initialTitle: string;
  initialKind: OnlineAssetKind | "auto";
  initialRemember: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: OnlineLinkDialogProps["onSubmit"];
}) {
  const t = useT();
  const [url, setUrl] = useState(initialUrl);
  const [kindMode, setKindMode] = useState<OnlineAssetKind | "auto">(initialKind);
  const [title, setTitle] = useState(initialTitle);
  const [titleEdited, setTitleEdited] = useState(() => Boolean(initialTitle.trim()));
  const [resolvingUrl, setResolvingUrl] = useState<string | null>(null);
  const [rememberChoice, setRememberChoice] = useState(initialRemember);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const validUrl = validateOnlineHttpUrl(url);
  const detected = validUrl ? classifyOnlineUrl(validUrl) : null;
  const resolvingTitle = Boolean(validUrl && resolvingUrl === validUrl && !titleEdited && title.trim() === "");

  useEffect(() => {
    const resolvePreview = (window as OnlineLinkWindow).serpent?.network?.resolveOnlineLinkPreview;
    if (!validUrl || titleEdited || title.trim() !== "" || !resolvePreview) {
      return;
    }

    let cancelled = false;
    const targetUrl = validUrl;
    const delayMs = targetUrl === initialUrl ? 0 : 250;
    const timer = setTimeout(() => {
      setResolvingUrl(targetUrl);
      void resolvePreview(targetUrl)
        .then((preview) => {
          if (cancelled || !preview?.title) return;
          setTitle((current) => (current.trim() === "" ? preview.title! : current));
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) {
            setResolvingUrl((current) => (current === targetUrl ? null : current));
          }
        });
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [initialUrl, title, titleEdited, validUrl]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const valid = validateOnlineHttpUrl(url);
    if (!valid) {
      setErrorMessage(t("online.urlInvalid"));
      return;
    }
    setErrorMessage(null);
    void onSubmit({
      url: valid,
      ...(kindMode === "auto" ? {} : { kind: kindMode }),
      ...(title.trim() ? { title: title.trim() } : {}),
      remember: rememberChoice,
    });
  };

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog online-link-dialog"
        description={t("online.addLinkSubtitle")}
        dialogId="online-link-dialog"
        headerActions={
          <button
            aria-label={t("dialog.close")}
            className="dialog-close"
            disabled={busy}
            onClick={onClose}
            type="button"
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={() => {
          if (!busy) onClose();
        }}
        title={t("online.addLinkAction")}
      >
        <form className="online-link-form" onSubmit={handleSubmit}>
          <div className="online-link-field">
            <label className="online-link-label" htmlFor="online-link-url">
              {t("online.urlLabel")}
            </label>
            <input
              autoFocus
              className="text-field"
              disabled={busy}
              id="online-link-url"
              onChange={(event) => {
                const rawValue = event.target.value;
                const parsedFromInput = validateOnlineHttpUrl(rawValue)
                  ? null
                  : extractOnlineLinkFromClipboard(rawValue);
                if (parsedFromInput) {
                  setUrl(parsedFromInput.url);
                  if (parsedFromInput.title && !titleEdited && title.trim() === "") {
                    setTitle(parsedFromInput.title);
                  }
                } else {
                  setUrl(rawValue);
                }
                if (errorMessage) setErrorMessage(null);
              }}
              placeholder={t("online.urlPlaceholder")}
              type="url"
              value={url}
            />
            {errorMessage ? (
              <p className="field-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </div>

          <div className="online-link-field">
            <span className="online-link-label">{t("online.typeLabel")}</span>
            <div
              aria-label={t("online.typeLabel")}
              className="app-settings-option-group online-link-option-group"
              role="radiogroup"
            >
              {(["auto", "webpage", "video"] as const).map((option) => {
                const selected = kindMode === option;
                const label = option === "auto"
                  ? `${t("online.typeAuto")}${
                      detected
                        ? ` · ${detected.kind === "video" ? t("online.typeVideo") : t("online.typeWebpage")}`
                        : ""
                    }`
                  : option === "webpage"
                    ? t("online.typeWebpage")
                    : t("online.typeVideo");
                return (
                  <button
                    aria-checked={selected}
                    className="app-settings-option"
                    disabled={busy}
                    key={option}
                    onClick={() => setKindMode(option)}
                    role="radio"
                    type="button"
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="online-link-field">
            <label className="online-link-label" htmlFor="online-link-title">
              {t("online.titleLabel")}
            </label>
            <input
              className="text-field"
              disabled={busy}
              id="online-link-title"
              maxLength={255}
              onChange={(event) => {
                setTitleEdited(true);
                setTitle(event.target.value);
              }}
              placeholder={
                resolvingTitle
                  ? t("online.resolvingTitlePlaceholder")
                  : t("online.titlePlaceholder")
              }
              type="text"
              value={title}
            />
          </div>

          <label className="conflict-remember-row online-link-remember-row" htmlFor="online-link-remember">
            <input
              checked={rememberChoice}
              disabled={busy}
              id="online-link-remember"
              onChange={(event) => setRememberChoice(event.target.checked)}
              type="checkbox"
            />
            <span>{t("online.rememberChoice")}</span>
          </label>

          <div className="dialog-actions">
            <button className="secondary-button" disabled={busy} onClick={onClose} type="button">
              {t("common.cancel")}
            </button>
            <button className="primary-button" disabled={busy} type="submit">
              {busy ? t("online.adding") : t("online.submitAdd")}
            </button>
          </div>
        </form>
      </DialogShell>
    </div>
  );
}
