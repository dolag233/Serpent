/**
 * Persist the open workspace tabs across app restarts (localStorage), keyed per
 * library and per window session (`primary` keeps the legacy key for 100%
 * backward compatibility; secondary windows partition under `.win.<id>`).
 */

import {
  type WorkspaceNavLocation,
  type WorkspaceNavViewport,
} from "./workspace-nav-history";
import { resolveSessionStorage, type SessionStorage } from "./session-storage";
import type {
  WorkspaceTabBrowseState,
  WorkspaceTabsState,
} from "./workspace-tabs";

export type StoredWorkspaceTab = {
  id: string;
  location: WorkspaceNavLocation;
  viewport?: WorkspaceNavViewport;
  browseState?: WorkspaceTabBrowseState | null;
  cachedTitle?: string | null;
};

export type StoredWorkspaceTabsSession = {
  version: 1;
  activeTabId: string;
  tabs: StoredWorkspaceTab[];
};

/** Bound on what a hand-edited or corrupted entry can make the strip rebuild. */
const MAX_STORED_TABS = 50;

export function resolveCurrentWindowSessionId(
  search: string = globalThis.location?.search ?? "",
): string {
  try {
    const raw = new URLSearchParams(search).get("windowSessionId")?.trim();
    return raw && raw.length > 0 ? raw : "primary";
  } catch {
    return "primary";
  }
}

export function workspaceTabsSessionKey(
  libraryId: string,
  windowSessionId: string = resolveCurrentWindowSessionId(),
): string {
  const normalized = windowSessionId.trim();
  if (!normalized || normalized === "primary") {
    return `serpent.workspace-tabs.v1.${libraryId}`;
  }
  return `serpent.workspace-tabs.v1.${libraryId}.win.${normalized}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonBlank(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function parseOptionalViewport(
  input: unknown,
): WorkspaceNavViewport | undefined {
  if (!isRecord(input)) return undefined;
  const { scrollTop, scrollProgress, scrollExtent } = input;
  if (
    typeof scrollTop !== "number" ||
    !Number.isFinite(scrollTop) ||
    typeof scrollProgress !== "number" ||
    !Number.isFinite(scrollProgress) ||
    typeof scrollExtent !== "number" ||
    !Number.isFinite(scrollExtent)
  ) {
    return undefined;
  }
  return {
    scrollTop: Math.max(0, scrollTop),
    scrollProgress: Math.min(1, Math.max(0, scrollProgress)),
    scrollExtent: Math.max(0, scrollExtent),
  };
}

function parseOptionalBrowseState(
  input: unknown,
): WorkspaceTabBrowseState | null | undefined {
  if (input === undefined) return undefined;
  if (input === null) return null;
  if (!isRecord(input) || typeof input.searchValue !== "string" || !isRecord(input.filters)) {
    return undefined;
  }
  return input as unknown as WorkspaceTabBrowseState;
}

/** Validates one stored location; anything unrecognized rejects the whole entry. */
export function parseStoredWorkspaceNavLocation(
  input: unknown,
): WorkspaceNavLocation | null {
  if (!isRecord(input)) return null;
  switch (input.kind) {
    case "all":
      return { kind: "all" };
    case "root":
      return { kind: "root" };
    case "tag-management":
      return { kind: "tag-management" };
    case "trash": {
      if (input.tombstoneId === null || input.tombstoneId === undefined) {
        return { kind: "trash", tombstoneId: null };
      }
      const tombstoneId = nonBlank(input.tombstoneId);
      return tombstoneId ? { kind: "trash", tombstoneId } : null;
    }
    case "folder": {
      const folderId = nonBlank(input.folderId);
      return folderId ? { kind: "folder", folderId } : null;
    }
    case "tag": {
      const tagId = nonBlank(input.tagId);
      return tagId ? { kind: "tag", tagId } : null;
    }
    case "collection": {
      const collectionId = nonBlank(input.collectionId);
      return collectionId
        ? { kind: "collection", collectionId, recursive: input.recursive === true }
        : null;
    }
    case "smart-collection": {
      const collectionId = nonBlank(input.collectionId);
      return collectionId ? { kind: "smart-collection", collectionId } : null;
    }
    case "preview": {
      const assetId = nonBlank(input.assetId);
      return assetId ? { kind: "preview", assetId } : null;
    }
    case "plugin-sidebar": {
      const viewId = nonBlank(input.viewId);
      return viewId ? { kind: "plugin-sidebar", viewId } : null;
    }
    case "similar": {
      const assetId = nonBlank(input.assetId);
      return assetId ? { kind: "similar", assetId } : null;
    }
    default:
      return null;
  }
}

export function readWorkspaceTabsSession(
  libraryId: string,
  storage?: SessionStorage,
  windowSessionId: string = resolveCurrentWindowSessionId(),
): StoredWorkspaceTabsSession | null {
  const store = resolveSessionStorage(storage);
  if (!store) return null;
  try {
    const value = JSON.parse(
      store.getItem(workspaceTabsSessionKey(libraryId, windowSessionId)) ?? "null",
    ) as unknown;
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.tabs)) {
      return null;
    }
    const tabs: StoredWorkspaceTab[] = [];
    for (const raw of value.tabs.slice(0, MAX_STORED_TABS)) {
      if (!isRecord(raw)) return null;
      const id = nonBlank(raw.id);
      const location = parseStoredWorkspaceNavLocation(raw.location);
      if (!id || !location || tabs.some((tab) => tab.id === id)) return null;
      const viewport = parseOptionalViewport(raw.viewport);
      const browseState = parseOptionalBrowseState(raw.browseState);
      const cachedTitle =
        raw.cachedTitle === null
          ? null
          : typeof raw.cachedTitle === "string"
            ? raw.cachedTitle
            : undefined;
      tabs.push({
        id,
        location,
        ...(viewport !== undefined ? { viewport } : {}),
        ...(browseState !== undefined ? { browseState } : {}),
        ...(cachedTitle !== undefined ? { cachedTitle } : {}),
      });
    }
    if (tabs.length === 0) return null;
    const storedActiveId = nonBlank(value.activeTabId);
    const activeTabId = tabs.some((tab) => tab.id === storedActiveId)
      ? storedActiveId!
      : tabs[0]!.id;
    return { version: 1, activeTabId, tabs };
  } catch {
    return null;
  }
}

export function writeWorkspaceTabsSession(
  libraryId: string,
  session: StoredWorkspaceTabsSession,
  storage?: SessionStorage,
  windowSessionId: string = resolveCurrentWindowSessionId(),
): void {
  const store = resolveSessionStorage(storage);
  if (!store) return;
  store.setItem(
    workspaceTabsSessionKey(libraryId, windowSessionId),
    JSON.stringify(session),
  );
}

/**
 * Locations are read off each tab's live history, so the active tab is captured
 * as of right now even though its context (selection, viewport) is only saved
 * when the user leaves it. Non-default viewport/browseState/cachedTitle fields
 * are serialized optionally so legacy unit snapshots remain minimal.
 */
export function buildWorkspaceTabsSession(
  state: WorkspaceTabsState,
): StoredWorkspaceTabsSession {
  return {
    version: 1,
    activeTabId: state.activeTabId,
    tabs: state.tabs.map((tab) => {
      const hasNonZeroViewport =
        tab.viewport.scrollTop > 0 ||
        tab.viewport.scrollProgress > 0 ||
        tab.viewport.scrollExtent > 0;
      return {
        id: tab.id,
        location: tab.location,
        ...(hasNonZeroViewport ? { viewport: { ...tab.viewport } } : {}),
        ...(tab.browseState !== null ? { browseState: tab.browseState } : {}),
        ...(tab.cachedTitle !== null ? { cachedTitle: tab.cachedTitle } : {}),
      };
    }),
  };
}

/**
 * Rebuilds the tab strip from a stored session. Each tab keeps its identity,
 * its last location, and any persisted viewport/browseState/cachedTitle; the
 * shared Back/Forward timeline is seeded separately for the active tab.
 */
export function createWorkspaceTabsFromSession(
  session: StoredWorkspaceTabsSession,
): WorkspaceTabsState {
  const tabs = session.tabs.map((stored) => ({
    id: stored.id,
    location: stored.location,
    viewport: stored.viewport
      ? { ...stored.viewport }
      : { scrollTop: 0, scrollProgress: 0, scrollExtent: 0 },
    selectedAssetIds: [] as string[],
    selectedAssetId: null,
    browseState: stored.browseState ?? null,
    cachedTitle: stored.cachedTitle ?? null,
  }));
  const activeTabId = tabs.some((tab) => tab.id === session.activeTabId)
    ? session.activeTabId
    : tabs[0]!.id;
  return { tabs, activeTabId };
}
