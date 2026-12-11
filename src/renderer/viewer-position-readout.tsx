import { useCallback, useState } from "react";

import { useT } from "./i18n";
import { VIEWER_CHROME_TAB_INDEX } from "./viewer-focus-policy";

export type ViewerPositionMode = "time" | "frame";

export function frameNumberAtTime(
  timeSeconds: number,
  framesPerSecond: number | null,
): number {
  const time = Number.isFinite(timeSeconds) ? Math.max(0, timeSeconds) : 0;
  const fps =
    framesPerSecond !== null &&
    Number.isFinite(framesPerSecond) &&
    framesPerSecond > 0
      ? framesPerSecond
      : 30;
  return Math.round(time * fps);
}

/** Label of a time / frame readout that follows the selected mode. */
export function viewerPositionLabel(
  mode: ViewerPositionMode,
  timeLabel: string,
  frameLabel: string,
): string {
  return mode === "frame" ? frameLabel : timeLabel;
}

/** Keep the selected readout format for as long as this viewer surface is open. */
export function useViewerPositionMode(
  initialMode: ViewerPositionMode,
  modeOverride?: ViewerPositionMode,
  onModeChange?: (mode: ViewerPositionMode) => void,
): readonly [ViewerPositionMode, () => void] {
  const [localMode, setLocalMode] = useState(initialMode);
  const mode =
    modeOverride !== undefined && onModeChange !== undefined
      ? modeOverride
      : localMode;
  const toggle = useCallback(() => {
    const next = mode === "time" ? "frame" : "time";
    setLocalMode(next);
    onModeChange?.(next);
  }, [mode, onModeChange]);

  return [mode, toggle];
}

export function ViewerPositionReadout({
  frameLabel,
  mode,
  onToggle,
  timeLabel,
}: {
  frameLabel: string;
  mode: ViewerPositionMode;
  onToggle(): void;
  timeLabel: string;
}) {
  const t = useT();
  const value = viewerPositionLabel(mode, timeLabel, frameLabel);
  const toggleLabel = t("preview.togglePositionFormat");

  return (
    <button
      aria-label={`${value}. ${toggleLabel}`}
      className="preview-video-time preview-position-readout"
      data-hover-tip={toggleLabel}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onToggle();
      }}
      tabIndex={VIEWER_CHROME_TAB_INDEX}
      type="button"
    >
      {value}
    </button>
  );
}
