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
  getAllSelectedAssetIds(): readonly string[];
  getSelection(pagination?: { offset?: number; limit?: number }): DesktopUserSelection;
  setFromRenderer(raw: unknown): DesktopUserState | null;
  reset(): DesktopUserState;
}

/**
 * Stores the latest validated renderer snapshot of the active desktop window state
 * (open library, current view/scope, tabs, structured filters/sort/layout, active
 * selection, and viewer asset) without exposing OS filesystem paths or secrets.
 *
 * `get()` keeps `selectedAssetIds` summary-capped at 500 items for `desktop.state.get`,
 * while `getAllSelectedAssetIds()` and `getSelection({ offset, limit })` retain up to
 * 50,000 selected asset IDs for un-truncated pagination (`2-9`).
 */
export function createDesktopUserStateStore(): DesktopUserStateStore {
  let current: DesktopUserState = emptyDesktopUserState();
  let allSelectedAssetIds: string[] = [];

  return {
    get(): DesktopUserState {
      return current;
    },
    getAllSelectedAssetIds(): readonly string[] {
      return allSelectedAssetIds;
    },
    getSelection(pagination?: { offset?: number; limit?: number }): DesktopUserSelection {
      return toDesktopUserSelection(current, {
        ...(pagination?.offset === undefined ? {} : { offset: pagination.offset }),
        ...(pagination?.limit === undefined ? {} : { limit: pagination.limit }),
        allSelectedAssetIds,
      });
    },
    setFromRenderer(raw: unknown): DesktopUserState | null {
      const parsed = desktopUserStateSchema.safeParse(raw);
      if (!parsed.success) {
        return null;
      }
      const { allSelectedAssetIds: rawFullIds, ...summaryState } = parsed.data;
      allSelectedAssetIds = (rawFullIds ?? summaryState.selectedAssetIds).slice(
        0,
        DESKTOP_SELECTION_MAX_TOTAL_IDS,
      );
      current = summaryState;
      return current;
    },
    reset(): DesktopUserState {
      current = emptyDesktopUserState();
      allSelectedAssetIds = [];
      return current;
    },
  };
}
