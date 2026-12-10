import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  canvasCaptionAlignIcon,
  type CanvasPreferences,
} from "./canvas-preferences";
import {
  indexOfDiscreteCardSize,
} from "./card-size-stops";
import {
  toolbarCommandRegistry,
  type ToolbarCommandActions,
  type ToolbarCommandContext,
} from "./commands/toolbar-commands";
import type { CommandLocale, CommandPlatform } from "./commands/command-types";
import { Icon, type IconName } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { translateForLocale, useT } from "./i18n";
import { useEscapeLayer } from "./escape-layer-stack";
import { PortaledPopover } from "./PortaledPopover";
import { Slider } from "./ui/primitives";
import { ShellSurface } from "./ui/surfaces";

export type CanvasOverflowControlKey =
  | "name"
  | "size"
  | "date"
  | "dimensions"
  | "captionAlign";

const FIELD_BUTTONS: readonly {
  readonly id:
    | "canvas.field.name"
    | "canvas.field.size"
    | "canvas.field.date"
    | "canvas.field.dimensions";
  readonly field: keyof CanvasPreferences["fields"];
  readonly icon: IconName;
}[] = [
  { id: "canvas.field.name", field: "name", icon: "tag" },
  { id: "canvas.field.size", field: "size", icon: "info" },
  { id: "canvas.field.date", field: "date", icon: "clock" },
  { id: "canvas.field.dimensions", field: "dimensions", icon: "fit-window" },
];

/**
 * Computes which secondary canvas toolbar controls should fold into the `…`
 * overflow menu based on the available browse toolbar width (e.g. 1024px
 * windows where resolution/align buttons would otherwise clip).
 */
export function computeCanvasToolbarOverflow(
  toolbarWidth: number,
): readonly CanvasOverflowControlKey[] {
  if (toolbarWidth <= 0 || toolbarWidth >= 600) return [];
  if (toolbarWidth >= 520) return ["dimensions", "captionAlign"];
  if (toolbarWidth >= 450) return ["date", "dimensions", "captionAlign"];
  if (toolbarWidth >= 390) return ["size", "date", "dimensions", "captionAlign"];
  return ["name", "size", "date", "dimensions", "captionAlign"];
}

function ToolButton({
  label,
  icon,
  onClick,
  pressed,
  disabled,
}: {
  label: string;
  icon: IconName;
  onClick?: () => void;
  pressed?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      aria-pressed={pressed}
      className="tool-button"
      disabled={disabled}
      onClick={onClick}
      type="button"
      {...iconActionAttrs(label)}
    >
      <Icon name={icon} />
    </button>
  );
}

function resolveItem(ctx: ToolbarCommandContext, id: string) {
  const def = toolbarCommandRegistry.get(id);
  if (def === undefined) {
    throw new Error(`Unknown toolbar command: ${id}`);
  }
  const reason =
    def.disabledReason !== undefined ? def.disabledReason(ctx) : null;
  return {
    label: typeof def.title === "function" ? def.title(ctx) : def.title,
    disabled: reason !== null,
    run: () => {
      void def.run(ctx);
    },
  };
}

/** 缩略图滑块不是离散命令；标签仍走同一套 i18n。 */
function translateCardSizeLabel(locale: CommandLocale): string {
  return translateForLocale(locale, "toolbar.thumbnailSize");
}

/**
 * 工作区常驻画布控件。按钮文案/禁用/执行均经 toolbar-commands 注册表，
 * 与后续命令盘/快捷键共用同一份 handler。窄窗口下自动将尾部次要控件收纳进「…」。
 */
export function CanvasToolbarControls({
  libraryOpen,
  busy,
  canvasPrefs,
  cardSize,
  cardSizeStops,
  locale,
  platform,
  actions,
  onCardSizeChange,
}: {
  libraryOpen: boolean;
  busy: boolean;
  canvasPrefs: CanvasPreferences;
  cardSize: number;
  /** Width-aligned discrete stops (Serpent-7ny); slider indexes into these. */
  cardSizeStops: readonly number[];
  locale: CommandLocale;
  platform: CommandPlatform;
  actions: ToolbarCommandActions;
  onCardSizeChange: (size: number) => void;
}): ReactNode {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const overflowAnchorRef = useRef<HTMLSpanElement>(null);
  const overflowMenuId = useId();
  const [toolbarWidth, setToolbarWidth] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);

  useEscapeLayer(overflowOpen, "popover", () => {
    setOverflowOpen(false);
  });

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    // Measure the parent browse toolbar row so folding responds to the actual
    // available width inside the center pane (e.g. 1024px window).
    const container =
      node.closest(
        ".workspace-bar, .workspace-toolstrip, .workspace-toolbar, .browse-toolbar, .workspace-header",
      ) ??
      node.parentElement ??
      node;
    const update = () => {
      const width = Math.round(container.getBoundingClientRect().width);
      if (width > 0) setToolbarWidth((prev) => (prev === width ? prev : width));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (overflowAnchorRef.current?.contains(target as Node)) return;
      if (
        target instanceof Element &&
        target.closest('[data-canvas-toolbar-overflow="true"]') !== null
      ) {
        return;
      }
      setOverflowOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [overflowOpen]);

  const foldedKeys = computeCanvasToolbarOverflow(toolbarWidth);
  const foldedSet = new Set<CanvasOverflowControlKey>(foldedKeys);
  const hasAnyOverflow = foldedKeys.length > 0;

  useEffect(() => {
    if (hasAnyOverflow || !overflowOpen) return undefined;
    const timer = setTimeout(() => setOverflowOpen(false), 0);
    return () => clearTimeout(timer);
  }, [hasAnyOverflow, overflowOpen]);

  const ctx: ToolbarCommandContext = {
    surface: "canvas",
    platform,
    locale,
    selectedAssetIds: [],
    primaryAssetId: null,
    assetScope: "canvas",
    trashMode: false,
    libraryOpen,
    busy,
    viewMode: canvasPrefs.viewMode,
    fields: canvasPrefs.fields,
    actions,
  };

  const refresh = resolveItem(ctx, "canvas.refresh");
  const grid = resolveItem(ctx, "canvas.view.grid");
  const masonry = resolveItem(ctx, "canvas.view.masonry");
  const align = resolveItem(ctx, "canvas.captionAlign.cycle");

  const visibleFields = FIELD_BUTTONS.filter(({ field }) => !foldedSet.has(field as CanvasOverflowControlKey));
  const foldedFields = FIELD_BUTTONS.filter(({ field }) => foldedSet.has(field as CanvasOverflowControlKey));
  const alignFolded = foldedSet.has("captionAlign");
  const hasOverflow = foldedFields.length > 0 || alignFolded;

  return (
    <ShellSurface
      className="tool-group-view"
      data-ui-surface-variant="toolbar"
    >
      <div className="canvas-controls" ref={rootRef}>
        <ToolButton
          disabled={refresh.disabled}
          icon="refresh"
          label={refresh.label}
          onClick={refresh.run}
        />
        <span className="tool-separator" />
        <ToolButton
          icon="grid"
          label={grid.label}
          onClick={grid.run}
          pressed={canvasPrefs.viewMode === "grid"}
        />
        <ToolButton
          icon="equal-approximately"
          label={masonry.label}
          onClick={masonry.run}
          pressed={canvasPrefs.viewMode === "masonry"}
        />
        <label className="asset-size-control">
          <Slider
            aria-label={translateCardSizeLabel(locale)}
            data-hover-tip={translateCardSizeLabel(locale)}
            max={Math.max(0, cardSizeStops.length - 1)}
            min={0}
            onValueChange={(index) => {
              const next = cardSizeStops[index];
              if (typeof next === "number") onCardSizeChange(next);
            }}
            step={1}
            value={indexOfDiscreteCardSize(cardSize, cardSizeStops)}
            wrapperClassName="asset-size-slider"
          />
        </label>
        <span className="tool-separator" />
        {visibleFields.map(({ id, field, icon }) => {
          const item = resolveItem(ctx, id);
          return (
            <ToolButton
              key={field}
              icon={icon}
              label={item.label}
              onClick={item.run}
              pressed={canvasPrefs.fields[field]}
            />
          );
        })}
        {!alignFolded && (
          <ToolButton
            icon={canvasCaptionAlignIcon(canvasPrefs.captionAlign)}
            label={align.label}
            onClick={align.run}
          />
        )}
        {hasOverflow && (
          <span className="canvas-controls-overflow" ref={overflowAnchorRef}>
            <button
              aria-controls={overflowMenuId}
              aria-expanded={overflowOpen}
              aria-haspopup="menu"
              className={`tool-button canvas-overflow-trigger${overflowOpen ? " is-active" : ""}`}
              onClick={() => setOverflowOpen((v) => !v)}
              type="button"
              {...iconActionAttrs(t("toolbar.moreViewOptions"))}
            >
              <Icon name="more-vertical" size={13} />
            </button>
            {overflowOpen && (
              <PortaledPopover
                anchorRef={overflowAnchorRef}
                className="canvas-controls-overflow-menu"
                data-canvas-toolbar-overflow="true"
                id={overflowMenuId}
                role="menu"
              >
                {foldedFields.map(({ id, field, icon }) => {
                  const item = resolveItem(ctx, id);
                  const active = canvasPrefs.fields[field];
                  return (
                    <button
                      aria-checked={active}
                      className={`canvas-controls-overflow-item${active ? " is-active" : ""}`}
                      key={field}
                      onClick={item.run}
                      role="menuitemcheckbox"
                      type="button"
                    >
                      <Icon name={icon} size={13} />
                      <span className="canvas-overflow-item-label">{item.label}</span>
                      {active ? (
                        <span aria-hidden="true" className="canvas-overflow-check">✓</span>
                      ) : null}
                    </button>
                  );
                })}
                {alignFolded && (
                  <button
                    className="canvas-controls-overflow-item"
                    onClick={align.run}
                    role="menuitem"
                    type="button"
                  >
                    <Icon
                      name={canvasCaptionAlignIcon(canvasPrefs.captionAlign)}
                      size={13}
                    />
                    <span className="canvas-overflow-item-label">{align.label}</span>
                  </button>
                )}
              </PortaledPopover>
            )}
          </span>
        )}
      </div>
    </ShellSurface>
  );
}
