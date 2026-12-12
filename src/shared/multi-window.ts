import { z } from "zod";

import type {
  TagManagementViewState,
  WorkspaceNavLocation,
  WorkspaceNavViewport,
} from "../renderer/workspace-nav-history";
import type { WorkspaceTabSession } from "../renderer/workspace-tabs";
import type { DragAssetFact } from "../renderer/asset-drag-drop";

export interface ScreenWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const windowLayoutSnapshotSchema = z.object({
  leftOpen: z.boolean(),
  rightOpen: z.boolean(),
  navWidth: z.number().int().min(120).max(1200).optional(),
  inspectorWidth: z.number().int().min(160).max(1200).optional(),
  cardSize: z.number().int().min(48).max(1200).optional(),
});

export type WindowLayoutSnapshot = z.infer<typeof windowLayoutSnapshotSchema>;

export interface TransferredWorkspaceNavEntry {
  readonly location: WorkspaceNavLocation;
  readonly viewport: WorkspaceNavViewport;
  readonly tagManagementState?: TagManagementViewState | null;
}

export interface TransferredViewerSnapshot {
  readonly assetId: string;
  readonly videoCurrentTime?: number | null;
  readonly videoPaused?: boolean | null;
  readonly displayTransform?: {
    readonly quarterTurns: 0 | 1 | 2 | 3;
    readonly flipX: boolean;
    readonly flipY: boolean;
  } | null;
}

export interface TransferredWorkspaceTabPayload {
  readonly tab: WorkspaceTabSession;
  readonly navEntries: readonly TransferredWorkspaceNavEntry[];
  readonly viewerSnapshot?: TransferredViewerSnapshot | null;
}

export interface WindowBootstrapState {
  readonly windowId: number;
  readonly windowSessionId: string;
  readonly isPrimary: boolean;
  readonly windowCount?: number;
  readonly alwaysOnTop: boolean;
  readonly initialLayout?: WindowLayoutSnapshot | null;
  readonly initialTransferredTab?: TransferredWorkspaceTabPayload | null;
  readonly initialLocation?: WorkspaceNavLocation | null;
}

export interface WindowPersistedRecord {
  readonly windowSessionId: string;
  readonly isPrimary: boolean;
  readonly bounds: WindowBounds;
  readonly maximized: boolean;
  readonly alwaysOnTop: boolean;
  readonly layout?: WindowLayoutSnapshot;
}

export interface CrossWindowTabDragUpdate {
  readonly tabId: string;
  readonly title: string;
  readonly icon: string;
  readonly hintText?: string;
  readonly theme?: 'light' | 'dark';
  readonly screenX: number;
  readonly screenY: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly tabCount: number;
}

export interface CrossWindowTabDragHoverEvent {
  readonly active: boolean;
  readonly sourceWindowId: number;
  readonly tabId: string;
  readonly title: string;
  readonly icon: string;
  readonly clientX: number;
  readonly clientY: number;
}

export interface CrossWindowTabDropRequest {
  readonly tabPayload: TransferredWorkspaceTabPayload;
  readonly tabCountInSource: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly firstTabCenterOffsetX?: number;
  readonly firstTabCenterOffsetY?: number;
  readonly layout?: WindowLayoutSnapshot;
}

export interface CrossWindowTabDropResult {
  readonly outcome: "docked" | "torn-off" | "moved-window" | "cancelled";
  readonly targetWindowId?: number;
}

export interface CrossWindowTabDockIncomingEvent {
  readonly tabPayload: TransferredWorkspaceTabPayload;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly insertIndex?: number;
}

export interface OpenInNewWindowRequest {
  readonly location?: WorkspaceNavLocation | null;
  readonly layout?: WindowLayoutSnapshot;
}

export interface ProcessAssetDragBroadcast {
  readonly active: boolean;
  readonly startedAt?: number;
  readonly sourceWindowId?: number;
  readonly libraryId?: string;
  readonly sourceFolderId?: string | null;
  readonly assets?: readonly DragAssetFact[];
}

export const TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX = 36;
export const TAB_STRIP_AUTO_SCROLL_EDGE_PX = 32;
export const TAB_STRIP_AUTO_SCROLL_DELAY_MS = 200;
export const SIDEBAR_AUTO_SCROLL_EDGE_PX = 32;
export const SIDEBAR_FOLDER_AUTO_EXPAND_DELAY_MS = 500;
export const TOP_BAR_TAB_BAR_HIT_HEIGHT_PX = 44;
export const TOP_BAR_MIN_DRAG_GRIP_WIDTH_PX = 36;
export const TOP_BAR_MIN_DRAG_GRIP_HEIGHT_PX = 28;
export const COMPACT_REFERENCE_WINDOW_MAX_WIDTH_PX = 680;
export const NEW_WINDOW_CASCADE_OFFSET_PX = 24;

/**
 * Compact or pinned floating reference windows keep their own collapsed panels
 * and small card size without overwriting the primary workspace's default
 * 3-column layout preferences.
 */
export function isCompactOrPinnedReferenceWindow(input: {
  readonly alwaysOnTop: boolean;
  readonly innerWidth: number;
}): boolean {
  return (
    input.alwaysOnTop ||
    input.innerWidth <= COMPACT_REFERENCE_WINDOW_MAX_WIDTH_PX
  );
}

/**
 * Formats the OS-level window title with the active directory/tab name first so
 * taskbar cards, Alt+Tab, and macOS Mission Control remain distinguishable
 * within the first 12–18 characters.
 */
export function formatWorkspaceWindowTitle(input: {
  readonly activeTabTitle: string | null | undefined;
  readonly tabCount: number;
  readonly libraryName: string | null | undefined;
  readonly locale: "zh-CN" | "en";
}): string {
  const libName = input.libraryName?.trim();
  if (!libName) {
    return input.locale === "zh-CN"
      ? "未打开资源库 — Serpent"
      : "No Library Open — Serpent";
  }
  const tabTitle =
    input.activeTabTitle?.trim() ||
    (input.locale === "zh-CN" ? "所有资产" : "All assets");
  const count = Math.max(1, Math.trunc(input.tabCount || 1));
  if (count <= 1) {
    return `${tabTitle} — ${libName} — Serpent`;
  }
  return input.locale === "zh-CN"
    ? `${tabTitle}（共 ${count} 个标签）— ${libName} — Serpent`
    : `${tabTitle} (${count} tabs) — ${libName} — Serpent`;
}

function rectIntersectionWidth(
  aStart: number,
  aSize: number,
  bStart: number,
  bSize: number,
): number {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aStart + aSize, bStart + bSize);
  return Math.max(0, end - start);
}

/**
 * Ensures a restored or newly placed window's draggable title bar region is
 * reachable inside at least one connected display's visible workArea; if the
 * saved external monitor was unplugged, migrates and clamps the window into the
 * primary display's workArea.
 */
export function clampWindowBoundsToDisplays(
  bounds: WindowBounds,
  displays: readonly ScreenWorkArea[],
  primaryWorkArea: ScreenWorkArea,
  minSize: { readonly width: number; readonly height: number } = {
    width: 380,
    height: 280,
  },
): WindowBounds {
  const safeDisplays = displays.length > 0 ? displays : [primaryWorkArea];
  const minGrabOverlapX = 96;
  const titleBarHeight = 36;

  let matchedDisplay: ScreenWorkArea | undefined;
  for (const area of safeDisplays) {
    const overlapX = rectIntersectionWidth(
      bounds.x,
      bounds.width,
      area.x,
      area.width,
    );
    const overlapY = rectIntersectionWidth(
      bounds.y,
      titleBarHeight,
      area.y,
      area.height,
    );
    if (overlapX >= Math.min(minGrabOverlapX, bounds.width) && overlapY >= 20) {
      matchedDisplay = area;
      break;
    }
  }

  const target = matchedDisplay ?? primaryWorkArea;
  const width = Math.max(
    minSize.width,
    Math.min(Math.round(bounds.width), target.width),
  );
  const height = Math.max(
    minSize.height,
    Math.min(Math.round(bounds.height), target.height),
  );
  const maxX = target.x + Math.max(0, target.width - width);
  const maxY = target.y + Math.max(0, target.height - height);
  const x = matchedDisplay
    ? Math.min(maxX, Math.max(target.x, Math.round(bounds.x)))
    : Math.min(
        maxX,
        Math.max(
          target.x,
          Math.round(target.x + (target.width - width) / 2),
        ),
      );
  const y = matchedDisplay
    ? Math.min(maxY, Math.max(target.y, Math.round(bounds.y)))
    : Math.min(
        maxY,
        Math.max(
          target.y,
          Math.round(target.y + (target.height - height) / 2),
        ),
      );

  return { x, y, width, height };
}

/**
 * Computes bounds for a newly opened sibling window (+24px, +24px cascade),
 * folding back inside the active display workArea when near the bottom-right edge.
 */
export function computeCascadedNewWindowBounds(
  sourceBounds: WindowBounds,
  displays: readonly ScreenWorkArea[],
  primaryWorkArea: ScreenWorkArea,
  offsetPx: number = NEW_WINDOW_CASCADE_OFFSET_PX,
  minSize: { readonly width: number; readonly height: number } = {
    width: 380,
    height: 280,
  },
): WindowBounds {
  const safeDisplays = displays.length > 0 ? displays : [primaryWorkArea];
  const centerX = sourceBounds.x + sourceBounds.width / 2;
  const centerY = sourceBounds.y + sourceBounds.height / 2;
  const hostArea =
    safeDisplays.find(
      (area) =>
        centerX >= area.x &&
        centerX <= area.x + area.width &&
        centerY >= area.y &&
        centerY <= area.y + area.height,
    ) ?? primaryWorkArea;

  const width = Math.max(
    minSize.width,
    Math.min(Math.round(sourceBounds.width), hostArea.width),
  );
  const height = Math.max(
    minSize.height,
    Math.min(Math.round(sourceBounds.height), hostArea.height),
  );
  let nextX = Math.round(sourceBounds.x + offsetPx);
  let nextY = Math.round(sourceBounds.y + offsetPx);
  if (nextX + width > hostArea.x + hostArea.width) {
    nextX = hostArea.x + Math.min(offsetPx, Math.max(0, hostArea.width - width));
  }
  if (nextY + height > hostArea.y + hostArea.height) {
    nextY = hostArea.y + Math.min(offsetPx, Math.max(0, hostArea.height - height));
  }
  return clampWindowBoundsToDisplays(
    { x: nextX, y: nextY, width, height },
    safeDisplays,
    hostArea,
    minSize,
  );
}

/**
 * Positions a torn-off window (or relocated single-tab window) so the cursor
 * release coordinates align directly with the center of the first tab in the
 * new window's top tab bar.
 */
export function computeTearOffWindowBounds(input: {
  readonly dropScreenX: number;
  readonly dropScreenY: number;
  readonly width: number;
  readonly height: number;
  readonly firstTabCenterOffsetX?: number;
  readonly firstTabCenterOffsetY?: number;
  readonly displays: readonly ScreenWorkArea[];
  readonly primaryWorkArea: ScreenWorkArea;
  readonly minSize?: { readonly width: number; readonly height: number };
}): WindowBounds {
  const offsetX = input.firstTabCenterOffsetX ?? 260;
  const offsetY = input.firstTabCenterOffsetY ?? 22;
  const safeDisplays =
    input.displays.length > 0 ? input.displays : [input.primaryWorkArea];
  const dropArea =
    safeDisplays.find(
      (area) =>
        input.dropScreenX >= area.x &&
        input.dropScreenX <= area.x + area.width &&
        input.dropScreenY >= area.y &&
        input.dropScreenY <= area.y + area.height,
    ) ?? input.primaryWorkArea;

  return clampWindowBoundsToDisplays(
    {
      x: Math.round(input.dropScreenX - offsetX),
      y: Math.round(input.dropScreenY - offsetY),
      width: Math.round(input.width),
      height: Math.round(input.height),
    },
    [dropArea],
    dropArea,
    input.minSize,
  );
}
