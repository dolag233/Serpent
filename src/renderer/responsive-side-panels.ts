export const AUTO_COLLAPSE_RIGHT_WIDTH_PX = 960;
export const AUTO_RESTORE_RIGHT_WIDTH_PX = 1020;
export const AUTO_COLLAPSE_LEFT_WIDTH_PX = 760;
export const AUTO_RESTORE_LEFT_WIDTH_PX = 820;

export interface ResponsiveSidePanelsState {
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly autoCollapsedLeft: boolean;
  readonly autoCollapsedRight: boolean;
}

/**
 * Automatically collapses left/right side panels when the window becomes too
 * narrow so the browse canvas remains usable, and restores only the panels
 * that were auto-collapsed when the window widens again.
 *
 * Manual user toggles clear `autoCollapsedLeft` / `autoCollapsedRight` so
 * explicit user intent is never overridden by hysteresis restores.
 */
export function applyWindowResizeToSidePanels(
  state: ResponsiveSidePanelsState,
  windowWidth: number,
): ResponsiveSidePanelsState {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return state;

  let { leftOpen, rightOpen, autoCollapsedLeft, autoCollapsedRight } = state;

  if (windowWidth < AUTO_COLLAPSE_RIGHT_WIDTH_PX) {
    if (rightOpen) {
      rightOpen = false;
      autoCollapsedRight = true;
    }
  } else if (windowWidth >= AUTO_RESTORE_RIGHT_WIDTH_PX && autoCollapsedRight) {
    rightOpen = true;
    autoCollapsedRight = false;
  }

  if (windowWidth < AUTO_COLLAPSE_LEFT_WIDTH_PX) {
    if (leftOpen) {
      leftOpen = false;
      autoCollapsedLeft = true;
    }
  } else if (windowWidth >= AUTO_RESTORE_LEFT_WIDTH_PX && autoCollapsedLeft) {
    leftOpen = true;
    autoCollapsedLeft = false;
  }

  if (
    leftOpen === state.leftOpen
    && rightOpen === state.rightOpen
    && autoCollapsedLeft === state.autoCollapsedLeft
    && autoCollapsedRight === state.autoCollapsedRight
  ) {
    return state;
  }

  return {
    leftOpen,
    rightOpen,
    autoCollapsedLeft,
    autoCollapsedRight,
  };
}
