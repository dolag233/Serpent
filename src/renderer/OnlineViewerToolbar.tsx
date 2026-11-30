import type { ReactNode } from "react";

import { useT } from "./i18n";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";

export interface OnlineViewerToolbarProps {
  canNavigate: boolean;
  canBack: boolean;
  canForward: boolean;
  canReload: boolean;
  reloadDisabled?: boolean;
  isLoading?: boolean;
  urlText: string;
  urlTooltip: string;
  iconName?: "globe" | "play";
  isFullscreen?: boolean;
  extraActions?: ReactNode;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onCopyUrl: () => void;
  onOpenExternal: () => void;
  onToggleFullscreen?: () => void;
}

/**
 * Shared top browser bar rendered identically for both online webpages and online videos:
 * back/forward/reload navigation on the left, URL/title pill in the middle, and
 * copy/open-external/fullscreen actions on the right.
 */
export function OnlineViewerToolbar({
  canNavigate,
  canBack,
  canForward,
  canReload,
  reloadDisabled = false,
  isLoading = false,
  urlText,
  urlTooltip,
  iconName = "globe",
  isFullscreen = false,
  extraActions,
  onBack,
  onForward,
  onReload,
  onCopyUrl,
  onOpenExternal,
  onToggleFullscreen,
}: OnlineViewerToolbarProps) {
  const t = useT();

  return (
    <div className="online-viewer-toolbar">
      <div className="online-viewer-nav-group">
        <button
          className="online-toolbar-btn"
          disabled={!canNavigate || !canBack}
          onClick={onBack}
          type="button"
          {...iconActionAttrs(t("online.back"))}
        >
          <Icon name="chevron-left" size={14} />
        </button>
        <button
          className="online-toolbar-btn"
          disabled={!canNavigate || !canForward}
          onClick={onForward}
          type="button"
          {...iconActionAttrs(t("online.forward"))}
        >
          <Icon name="chevron-right" size={14} />
        </button>
        <button
          className="online-toolbar-btn"
          disabled={!canReload || reloadDisabled}
          onClick={onReload}
          type="button"
          {...iconActionAttrs(t("online.reloadPage"))}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>

      <div className="online-viewer-url-bar" title={urlTooltip}>
        <Icon name={iconName} size={13} />
        <span className="online-viewer-url-text">{urlText}</span>
        {isLoading ? <span className="activity-pulse" aria-hidden /> : null}
      </div>

      <div className="online-viewer-action-group">
        {extraActions}
        <button
          className="online-toolbar-btn"
          onClick={onCopyUrl}
          type="button"
          {...iconActionAttrs(t("online.copyLink"))}
        >
          <Icon name="copy" size={14} />
        </button>
        <button
          className="online-toolbar-btn"
          onClick={onOpenExternal}
          type="button"
          {...iconActionAttrs(t("online.openInSystemBrowser"))}
        >
          <Icon name="external-link" size={14} />
        </button>
        {onToggleFullscreen ? (
          <button
            className="online-toolbar-btn"
            onClick={onToggleFullscreen}
            type="button"
            {...iconActionAttrs(isFullscreen ? t("preview.exitFullscreen") : t("preview.fullscreen"))}
          >
            <Icon name={isFullscreen ? "fullscreen-exit" : "fullscreen"} size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
