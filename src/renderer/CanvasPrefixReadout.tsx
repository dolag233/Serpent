import type { CanvasTypeaheadState } from "./canvas-prefix-typeahead";
import { useT } from "./i18n";

export function CanvasPrefixReadout(props: {
  state: CanvasTypeaheadState;
  className?: string;
}) {
  const t = useT();
  if (!props.state.prefix || !props.state.matchedAssetId || props.state.matchCount === 0) {
    return null;
  }
  return (
    <span
      aria-live="polite"
      className={props.className ?? "browse-prefix-readout"}
      data-canvas-prefix-readout=""
      data-target-asset-id={props.state.matchedAssetId}
      role="status"
    >
      {t("browse.prefixMatchReadout", {
        prefix: props.state.prefix,
        current: props.state.matchIndex + 1,
        total: props.state.matchCount,
      })}
    </span>
  );
}
