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
  it("auto-collapses right then left panels as window shrinks and restores them on widen", () => {
    let state: ResponsiveSidePanelsState = {
      leftOpen: true,
      rightOpen: true,
      autoCollapsedLeft: false,
      autoCollapsedRight: false,
    };

    // Shrink below right collapse threshold -> only right collapses
    state = applyWindowResizeToSidePanels(state, AUTO_COLLAPSE_RIGHT_WIDTH_PX - 20);
    expect(state).toEqual({
      leftOpen: true,
      rightOpen: false,
      autoCollapsedLeft: false,
      autoCollapsedRight: true,
    });

    // Shrink below left collapse threshold -> both collapsed
    state = applyWindowResizeToSidePanels(state, AUTO_COLLAPSE_LEFT_WIDTH_PX - 20);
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

    // Widen past left restore threshold -> left restores, right still collapsed
    state = applyWindowResizeToSidePanels(state, AUTO_RESTORE_LEFT_WIDTH_PX);
    expect(state).toEqual({
      leftOpen: true,
      rightOpen: false,
      autoCollapsedLeft: false,
      autoCollapsedRight: true,
    });

    // Widen past right restore threshold -> right restores too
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
});
