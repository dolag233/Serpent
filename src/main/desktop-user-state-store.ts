import {
  desktopUserStateSchema,
  emptyDesktopUserState,
  type DesktopUserState,
} from '../shared/desktop-user-state';

export interface DesktopUserStateStore {
  get(): DesktopUserState;
  setFromRenderer(raw: unknown): DesktopUserState | null;
  reset(): DesktopUserState;
}

/**
 * Stores the latest validated renderer snapshot of the active desktop window state
 * (open library, current view/scope, active selection, and viewer asset) without
 * exposing OS filesystem paths or secrets.
 */
export function createDesktopUserStateStore(): DesktopUserStateStore {
  let current: DesktopUserState = emptyDesktopUserState();

  return {
    get(): DesktopUserState {
      return current;
    },
    setFromRenderer(raw: unknown): DesktopUserState | null {
      const parsed = desktopUserStateSchema.safeParse(raw);
      if (!parsed.success) {
        return null;
      }
      current = parsed.data;
      return current;
    },
    reset(): DesktopUserState {
      current = emptyDesktopUserState();
      return current;
    },
  };
}
