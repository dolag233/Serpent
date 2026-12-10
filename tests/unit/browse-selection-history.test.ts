import { describe, expect, it } from "vitest";

import {
  canRedoBrowseSelection,
  canUndoBrowseSelection,
  EMPTY_BROWSE_SELECTION_HISTORY,
  recordBrowseSelectionChange,
  redoBrowseSelection,
  undoBrowseSelection,
} from "../../src/renderer/browse-selection-history";

describe("browse selection history", () => {
  it("undoes a one-card change to the prior multi-selection and redoes it", () => {
    const workerUndoTopId = null;
    const allAssets = Array.from({ length: 200 }, (_, index) => `asset-${index + 1}`);
    const history = recordBrowseSelectionChange(
      recordBrowseSelectionChange(
        EMPTY_BROWSE_SELECTION_HISTORY,
        [],
        allAssets,
        workerUndoTopId,
      ),
      allAssets,
      ["asset-1"],
      workerUndoTopId,
    );

    expect(canUndoBrowseSelection(history, workerUndoTopId)).toBe(true);
    const undone = undoBrowseSelection(history, workerUndoTopId);
    expect(undone.selection).toEqual(allAssets);
    expect(canRedoBrowseSelection(undone.state, workerUndoTopId)).toBe(true);
    expect(redoBrowseSelection(undone.state, workerUndoTopId).selection).toEqual(["asset-1"]);
  });

  it("places selection changes in order with Worker operations", () => {
    const state = recordBrowseSelectionChange(
      EMPTY_BROWSE_SELECTION_HISTORY,
      ["asset-a"],
      ["asset-b"],
      "operation-1",
    );
    expect(canUndoBrowseSelection(state, "operation-1")).toBe(true);
    expect(canUndoBrowseSelection(state, "operation-2")).toBe(false);
    expect(undoBrowseSelection(state, "operation-1").selection).toEqual(["asset-a"]);
  });
});
