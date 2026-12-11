import { describe, expect, it } from "vitest";
import {
  applyWindowResizeToSidePanels,
  AUTO_COLLAPSE_LEFT_WIDTH_PX,
  AUTO_COLLAPSE_RIGHT_WIDTH_PX,
  AUTO_RESTORE_LEFT_WIDTH_PX,
  AUTO_RESTORE_RIGHT_WIDTH_PX,
  type ResponsiveSidePanelsState,
} from "../../src/renderer/responsive-side-panels";

describe("applyWindowResizeToSidePanels", () => {
  it("auto-collapses both panels as the window shrinks and restores them on widen", () => {
    let state: ResponsiveSidePanelsState = {
      leftOpen: true,
      rightOpen: true,
      autoCollapsedLeft: false,
      autoCollapsedRight: false,
    };

    // Shrink below the shared collapse threshold -> both collapse together
    state = applyWindowResizeToSidePanels(state, AUTO_COLLAPSE_RIGHT_WIDTH_PX - 20);
    expect(state).toEqual({
      leftOpen: false,
      rightOpen: false,
      autoCollapsedLeft: true,
      autoCollapsedRight: true,
    });

    // Widen into hysteresis band (between collapse and restore) -> stays collapsed
    state = applyWindowResizeToSidePanels(state, AUTO_RESTORE_LEFT_WIDTH_PX - 10);
    expect(state.leftOpen).toBe(false);
    expect(state.rightOpen).toBe(false);

    // Widen past the shared restore threshold -> both restore
    state = applyWindowResizeToSidePanels(state, AUTO_RESTORE_RIGHT_WIDTH_PX);
    expect(state).toEqual({
      leftOpen: true,
      rightOpen: true,
      autoCollapsedLeft: false,
      autoCollapsedRight: false,
    });
  });

  it("does not re-open a panel that the user kept closed manually", () => {
    const state: ResponsiveSidePanelsState = {
      leftOpen: false,
      rightOpen: false,
      autoCollapsedLeft: false,
      autoCollapsedRight: false,
    };
    const next = applyWindowResizeToSidePanels(state, 1440);
    expect(next).toBe(state);
  });

  it("keeps both panels open until the compact layout starts, then hides both", () => {
    expect(AUTO_COLLAPSE_RIGHT_WIDTH_PX).toBe(800);
    expect(AUTO_RESTORE_RIGHT_WIDTH_PX).toBe(860);
    expect(AUTO_COLLAPSE_LEFT_WIDTH_PX).toBe(AUTO_COLLAPSE_RIGHT_WIDTH_PX);
    expect(AUTO_RESTORE_LEFT_WIDTH_PX).toBe(AUTO_RESTORE_RIGHT_WIDTH_PX);

    const bothOpen: ResponsiveSidePanelsState = {
      leftOpen: true,
      rightOpen: true,
      autoCollapsedLeft: false,
      autoCollapsedRight: false,
    };
    const bothHidden: ResponsiveSidePanelsState = {
      leftOpen: false,
      rightOpen: false,
      autoCollapsedLeft: true,
      autoCollapsedRight: true,
    };
    expect(applyWindowResizeToSidePanels(bothOpen, 903)).toBe(bothOpen);
    expect(applyWindowResizeToSidePanels(bothOpen, 801)).toBe(bothOpen);
    // The compact layout (CSS `max-width: 800px`) floats an open pane over the
    // canvas, so 800 is already hidden on both sides.
    expect(applyWindowResizeToSidePanels(bothOpen, 800)).toEqual(bothHidden);
    expect(applyWindowResizeToSidePanels(bothOpen, 719)).toEqual(bothHidden);
    expect(applyWindowResizeToSidePanels(bothHidden, 859)).toBe(bothHidden);
    expect(applyWindowResizeToSidePanels(bothHidden, 860)).toEqual(bothOpen);
  });
});
