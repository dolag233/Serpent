import {
  DESKTOP_SELECTION_MAX_TOTAL_IDS,
  desktopUserStateSchema,
  emptyDesktopUserState,
  toDesktopUserSelection,
  type DesktopUserSelection,
  type DesktopUserState,
} from '../shared/desktop-user-state';

export interface DesktopUserStateStore {
  get(): DesktopUserState;
  getForWindow(windowId: number): DesktopUserState | undefined;
  getAllSelectedAssetIds(): readonly string[];
  getSelection(pagination?: { offset?: number; limit?: number }): DesktopUserSelection;
  set(state: DesktopUserState): DesktopUserState;
  setFromRenderer(raw: unknown): DesktopUserState | null;
  setForWindow(windowId: number, state: DesktopUserState): DesktopUserState;
  setForWindowFromRenderer(windowId: number, raw: unknown): DesktopUserState | null;
  markFocusedWindow(windowId: number): void;
  removeWindow(windowId: number): void;
  reset(): DesktopUserState;
}

interface WindowDesktopStateEntry {
  state: DesktopUserState;
  allSelectedAssetIds: string[];
}

function emptyEntry(): WindowDesktopStateEntry {
  return {
    state: emptyDesktopUserState(),
    allSelectedAssetIds: [],
  };
}

function toValidatedEntry(raw: unknown): WindowDesktopStateEntry | null {
  const parsed = desktopUserStateSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const { allSelectedAssetIds: rawFullIds, ...summaryState } = parsed.data;
  return {
    state: summaryState,
    allSelectedAssetIds: (rawFullIds ?? summaryState.selectedAssetIds).slice(
      0,
      DESKTOP_SELECTION_MAX_TOTAL_IDS,
    ),
  };
}

/**
 * Stores the latest validated renderer snapshot of each open desktop window's state
 * (open library, current view/scope, tabs, structured filters/sort/layout, active
 * selection, and viewer asset) without exposing OS filesystem paths or secrets.
 *
 * `get()` returns the last-focused window's state (or the default slot in
 * single-window unit tests), keeping `selectedAssetIds` summary-capped at 500 items
 * for `desktop.state.get`, while `getAllSelectedAssetIds()` and
 * `getSelection({ offset, limit })` retain up to 50,000 selected asset IDs (`2-9`).
 */
export function createDesktopUserStateStore(): DesktopUserStateStore {
  let defaultSlot: WindowDesktopStateEntry = emptyEntry();
  const entriesByWindowId = new Map<number, WindowDesktopStateEntry>();
  let focusedWindowId: number | undefined;

  function activeEntry(): WindowDesktopStateEntry {
    if (focusedWindowId !== undefined) {
      const focused = entriesByWindowId.get(focusedWindowId);
      if (focused) return focused;
    }
    const lastWindowEntry = [...entriesByWindowId.values()].at(-1);
    return lastWindowEntry ?? defaultSlot;
  }

  return {
    get(): DesktopUserState {
      return activeEntry().state;
    },
    getForWindow(windowId: number): DesktopUserState | undefined {
      return entriesByWindowId.get(windowId)?.state;
    },
    getAllSelectedAssetIds(): readonly string[] {
      return activeEntry().allSelectedAssetIds;
    },
    getSelection(pagination?: { offset?: number; limit?: number }): DesktopUserSelection {
      const entry = activeEntry();
      return toDesktopUserSelection(entry.state, {
        ...(pagination?.offset === undefined ? {} : { offset: pagination.offset }),
        ...(pagination?.limit === undefined ? {} : { limit: pagination.limit }),
        allSelectedAssetIds: entry.allSelectedAssetIds,
      });
    },
    set(state: DesktopUserState): DesktopUserState {
      const validated = toValidatedEntry(state);
      const next = validated ?? {
        state,
        allSelectedAssetIds: state.selectedAssetIds.slice(0, DESKTOP_SELECTION_MAX_TOTAL_IDS),
      };
      defaultSlot = next;
      if (focusedWindowId !== undefined && entriesByWindowId.has(focusedWindowId)) {
        entriesByWindowId.set(focusedWindowId, next);
      }
      return next.state;
    },
    setFromRenderer(raw: unknown): DesktopUserState | null {
      const entry = toValidatedEntry(raw);
      if (!entry) return null;
      defaultSlot = entry;
      if (focusedWindowId !== undefined && entriesByWindowId.has(focusedWindowId)) {
        entriesByWindowId.set(focusedWindowId, entry);
      }
      return entry.state;
    },
    setForWindow(windowId: number, state: DesktopUserState): DesktopUserState {
      const validated = toValidatedEntry(state);
      const next = validated ?? {
        state,
        allSelectedAssetIds: state.selectedAssetIds.slice(0, DESKTOP_SELECTION_MAX_TOTAL_IDS),
      };
      entriesByWindowId.set(windowId, next);
      if (focusedWindowId === undefined || !entriesByWindowId.has(focusedWindowId)) {
        focusedWindowId = windowId;
      }
      return next.state;
    },
    setForWindowFromRenderer(windowId: number, raw: unknown): DesktopUserState | null {
      const entry = toValidatedEntry(raw);
      if (!entry) return null;
      entriesByWindowId.set(windowId, entry);
      if (focusedWindowId === undefined || !entriesByWindowId.has(focusedWindowId)) {
        focusedWindowId = windowId;
      }
      return entry.state;
    },
    markFocusedWindow(windowId: number): void {
      focusedWindowId = windowId;
    },
    removeWindow(windowId: number): void {
      entriesByWindowId.delete(windowId);
      if (focusedWindowId === windowId) {
        focusedWindowId = [...entriesByWindowId.keys()].at(-1);
      }
      if (entriesByWindowId.size === 0) {
        focusedWindowId = undefined;
        defaultSlot = emptyEntry();
      }
    },
    reset(): DesktopUserState {
      entriesByWindowId.clear();
      focusedWindowId = undefined;
      defaultSlot = emptyEntry();
      return defaultSlot.state;
    },
  };
}
