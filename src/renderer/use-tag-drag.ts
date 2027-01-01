import { useEffect, useRef, type DragEvent } from "react";
import { tagReparentMoves, type TagBranchMove } from "../shared/tag-branches";
import { resolveManagedDropEffect, supportsManagedAssetDrag } from "./asset-drag-drop";
import type { AssetDropActionBadgeState } from "./CrossWindowAssetDragOverlay";
import { useT } from "./i18n";
import { SIDEBAR_SPRING_EXPAND_DELAY_MS } from "./sidebar-layout-metrics";

const tagType = "application/x-serpent-tag-paths";
export interface TagDragActions {
  source: { current: readonly string[] | null };
  move: (moves: TagBranchMove[]) => Promise<boolean>;
  assetDrag: () => boolean;
  assign: (path: string, transfer: DataTransfer) => void;
  badge: (badge: AssetDropActionBadgeState | null) => void;
}

export function useTagDrag(actions: TagDragActions | undefined, selected: readonly string[],
  folded: ReadonlySet<string>, toggle: (path: string) => void, afterMove?: () => void) {
  const t = useT();
  const expanded = useRef(false);
  const hover = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clear = () => {
    clearTimeout(timer.current);
    hover.current?.classList.remove("is-tag-drop-target");
    hover.current = null;
  };
  useEffect(() => () => clear(), []);
  if (!actions) return {};
  function over(event: DragEvent<HTMLElement>, drop: boolean) {
    if (!actions) return;
    const transfer = event.dataTransfer;
    const source = transfer.types.includes(tagType) ? actions.source.current : null;
    const assets = !source && (supportsManagedAssetDrag(transfer) ||
      (actions.assetDrag() && transfer.types.includes("Files")));
    if (!source && !assets) return;
    const hit = event.target as Element;
    const element = hit.closest<HTMLElement>("[data-tag-path]") ??
      hit.closest(".nav-tree-row")?.querySelector<HTMLElement>("[data-tag-path]");
    const path = element?.dataset.tagPath ?? "";
    const target = element ?? event.currentTarget.querySelector<HTMLElement>(".nav-section-heading, .tag-management-header");
    const moves = source ? tagReparentMoves(source, path) : [];
    const allowed = source ? moves.length > 0 : !!path;
    event.preventDefault();
    if (drop) event.stopPropagation();
    transfer.dropEffect = !allowed ? "none" : source ? "move" : resolveManagedDropEffect("copy", transfer.effectAllowed) ?? "none";
    if (drop) {
      clear();
      actions.badge(null);
      if (!allowed) return;
      if (source) {
        actions.source.current = null;
        void actions.move(moves).then(ok => {
          if (!ok) return;
          if (path && folded.has(path) && !expanded.current) toggle(path);
          afterMove?.();
        });
      } else actions.assign(path, transfer);
      return;
    }
    if (hover.current !== target || !allowed) {
      clear();
      expanded.current = false;
      if (allowed && target) {
        hover.current = target;
        target.classList.add("is-tag-drop-target");
        if (folded.has(path)) timer.current = setTimeout(() => {
          expanded.current = true;
          toggle(path);
        }, SIDEBAR_SPRING_EXPAND_DELAY_MS);
      }
    }
    actions.badge(allowed ? { visible: true, allowed, icon: "tag",
      text: assets ? t("tagMgmt.dropAssign", { name: path }) :
        path ? t("multiWindow.dropMoveToFolder", { name: path }) : t("tagMgmt.moveRoot"),
      clientX: event.clientX, clientY: event.clientY } : null);
  }
  return {
    onDragStart(event: DragEvent<HTMLElement>) {
      const row = (event.target as Element).closest<HTMLElement>("[data-tag-path]");
      const path = row?.dataset.tagPath;
      if (!path || !row) return;
      event.stopPropagation();
      actions.source.current = selected.includes(path) ? selected : [path];
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(tagType, path);
      const icon = row.querySelector(".nav-entity-glyph, svg");
      if (icon) event.dataTransfer.setDragImage?.(icon, -12, -18);
    },
    onDragOver: (event: DragEvent<HTMLElement>) => over(event, false),
    onDrop: (event: DragEvent<HTMLElement>) => over(event, true),
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      clear();
      actions.badge(null);
    },
    onDragEnd() {
      clear();
      actions.source.current = null;
      actions.badge(null);
    },
  };
}
