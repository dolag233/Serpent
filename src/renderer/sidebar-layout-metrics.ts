/**
 * Pure layout & drag-interaction helpers for the left navigation sidebar:
 * - Narrow sidebar (<224px) header overflow threshold & deep-nesting anti-crush
 *   indentation (STRICTLY without vertical guide/dashed lines).
 * - Drag edge auto-scroll delta computation.
 * - Spring-loaded folder expand controller (550ms hover to expand collapsed
 *   parent folders; auto-recollapse when drop doesn't land inside them).
 */

export const NARROW_SIDEBAR_THRESHOLD_PX = 224;
export const SIDEBAR_AUTOSCROLL_EDGE_PX = 36;
export const SIDEBAR_AUTOSCROLL_MAX_STEP_PX = 14;
export const SIDEBAR_SPRING_EXPAND_DELAY_MS = 550;

export function isNarrowSidebarWidth(width: number): boolean {
  return width > 0 && width < NARROW_SIDEBAR_THRESHOLD_PX;
}

/**
 * Computes visual left indentation for a folder/collection row at `depth`.
 * Prevents deeply nested labels from being crushed to 0px in narrow sidebars
 * by scaling step size and capping total indent so the label always keeps
 * readable room.
 */
export function computeNavRowIndentPx(
  depth: number,
  sidebarWidth: number,
): number {
  const safeDepth = Math.max(0, Math.floor(depth));
  if (safeDepth === 0) return 0;
  const narrow = isNarrowSidebarWidth(sidebarWidth);
  const step = narrow ? 9 : 14;
  // Reserve at least ~132px for disclosure + icon + readable label + count.
  const maxIndent =
    sidebarWidth > 0
      ? Math.max(24, Math.min(84, Math.floor(sidebarWidth - 132)))
      : 84;
  return Math.min(safeDepth * step, maxIndent);
}

/**
 * Computes vertical scroll delta (px per frame) when dragging near the top or
 * bottom edge of the scrollable sidebar container.
 */
export function computeDragAutoScrollDelta(
  pointerY: number,
  containerTop: number,
  containerHeight: number,
  edgePx: number = SIDEBAR_AUTOSCROLL_EDGE_PX,
  maxStepPx: number = SIDEBAR_AUTOSCROLL_MAX_STEP_PX,
): number {
  if (containerHeight <= 0 || edgePx <= 0) return 0;
  const effectiveEdge = Math.min(edgePx, containerHeight / 3);
  if (effectiveEdge <= 0) return 0;
  const topDistance = pointerY - containerTop;
  if (topDistance < effectiveEdge) {
    const ratio = Math.min(1, Math.max(0, (effectiveEdge - topDistance) / effectiveEdge));
    return -Math.max(2, Math.round(ratio * maxStepPx));
  }
  const bottomDistance = containerTop + containerHeight - pointerY;
  if (bottomDistance < effectiveEdge) {
    const ratio = Math.min(1, Math.max(0, (effectiveEdge - bottomDistance) / effectiveEdge));
    return Math.max(2, Math.round(ratio * maxStepPx));
  }
  return 0;
}

export interface SpringLoadedExpandControllerOptions {
  readonly delayMs?: number;
  readonly onExpand: (folderId: string) => void;
  readonly onCollapseMany: (folderIds: readonly string[]) => void;
  readonly onPendingChange?: (folderId: string | null) => void;
}

export interface SpringLoadedExpandController {
  /** Call when dragging over a folder row. */
  onDragOverFolder(
    folderId: string,
    isCollapsed: boolean,
    hasChildren: boolean,
  ): void;
  /** Call when leaving a folder row or hovering a non-folder target. */
  onDragLeaveFolder(folderId?: string): void;
  /**
   * Call on drop inside a folder. Keeps `targetFolderId` and any of its
   * ancestors expanded; re-collapses all other spring-expanded folders.
   */
  onDrop(targetFolderId: string | null, ancestorIds: ReadonlySet<string>): void;
  /** Call on dragend / cancel: re-collapses all spring-expanded folders. */
  onDragCancel(): void;
  /** Current set of folders temporarily expanded during this drag. */
  getSpringExpandedIds(): ReadonlySet<string>;
  dispose(): void;
}

export function createSpringLoadedExpandController(
  options: SpringLoadedExpandControllerOptions,
): SpringLoadedExpandController {
  const delayMs = options.delayMs ?? SIDEBAR_SPRING_EXPAND_DELAY_MS;
  let hoveredFolderId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingNotified = false;
  const springExpanded = new Set<string>();

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingNotified) {
      pendingNotified = false;
      options.onPendingChange?.(null);
    }
  }

  function onDragOverFolder(
    folderId: string,
    isCollapsed: boolean,
    hasChildren: boolean,
  ): void {
    if (!isCollapsed || !hasChildren) {
      if (hoveredFolderId !== folderId) {
        clearTimer();
        hoveredFolderId = folderId;
      }
      return;
    }
    if (hoveredFolderId === folderId && timer !== null) return;
    clearTimer();
    hoveredFolderId = folderId;
    pendingNotified = true;
    options.onPendingChange?.(folderId);
    timer = setTimeout(() => {
      timer = null;
      if (pendingNotified) {
        pendingNotified = false;
        options.onPendingChange?.(null);
      }
      if (hoveredFolderId !== folderId) return;
      springExpanded.add(folderId);
      options.onExpand(folderId);
    }, delayMs);
  }

  function onDragLeaveFolder(folderId?: string): void {
    if (folderId === undefined || hoveredFolderId === folderId) {
      clearTimer();
      hoveredFolderId = null;
    }
  }

  function onDrop(
    targetFolderId: string | null,
    ancestorIds: ReadonlySet<string>,
  ): void {
    clearTimer();
    hoveredFolderId = null;
    if (springExpanded.size === 0) return;
    const toCollapse: string[] = [];
    for (const id of springExpanded) {
      if (id === targetFolderId || ancestorIds.has(id)) continue;
      toCollapse.push(id);
    }
    springExpanded.clear();
    if (toCollapse.length > 0) {
      options.onCollapseMany(toCollapse);
    }
  }

  function onDragCancel(): void {
    clearTimer();
    hoveredFolderId = null;
    if (springExpanded.size === 0) return;
    const toCollapse = [...springExpanded];
    springExpanded.clear();
    options.onCollapseMany(toCollapse);
  }

  return {
    onDragOverFolder,
    onDragLeaveFolder,
    onDrop,
    onDragCancel,
    getSpringExpandedIds: () => new Set(springExpanded),
    dispose: () => {
      clearTimer();
      hoveredFolderId = null;
      springExpanded.clear();
    },
  };
}
