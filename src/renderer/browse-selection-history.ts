export interface BrowseSelectionHistoryEntry {
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** Worker undo top immediately before this selection change. */
  readonly workerUndoTopId: string | null;
}

export interface BrowseSelectionHistoryState {
  readonly undo: readonly BrowseSelectionHistoryEntry[];
  readonly redo: readonly BrowseSelectionHistoryEntry[];
}

export const EMPTY_BROWSE_SELECTION_HISTORY: BrowseSelectionHistoryState = {
  undo: [],
  redo: [],
};

const MAX_SELECTION_HISTORY_ENTRIES = 100;

function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((assetId, index) => assetId === right[index]);
}

/** Add a selection transition to the renderer's side of the shared history. */
export function recordBrowseSelectionChange(
  state: BrowseSelectionHistoryState,
  before: readonly string[],
  after: readonly string[],
  workerUndoTopId: string | null,
): BrowseSelectionHistoryState {
  if (sameSelection(before, after)) return state;
  const entry: BrowseSelectionHistoryEntry = {
    before: [...before],
    after: [...after],
    workerUndoTopId,
  };
  return {
    undo: [...state.undo, entry].slice(-MAX_SELECTION_HISTORY_ENTRIES),
    redo: [],
  };
}

export function canUndoBrowseSelection(
  state: BrowseSelectionHistoryState,
  workerUndoTopId: string | null,
): boolean {
  return state.undo.at(-1)?.workerUndoTopId === workerUndoTopId;
}

export function canRedoBrowseSelection(
  state: BrowseSelectionHistoryState,
  workerUndoTopId: string | null,
): boolean {
  return state.redo.at(-1)?.workerUndoTopId === workerUndoTopId;
}

export function undoBrowseSelection(
  state: BrowseSelectionHistoryState,
  workerUndoTopId: string | null,
): { state: BrowseSelectionHistoryState; selection: string[] | null } {
  const entry = state.undo.at(-1);
  if (!entry || entry.workerUndoTopId !== workerUndoTopId) {
    return { state, selection: null };
  }
  return {
    state: {
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, entry],
    },
    selection: [...entry.before],
  };
}

export function redoBrowseSelection(
  state: BrowseSelectionHistoryState,
  workerUndoTopId: string | null,
): { state: BrowseSelectionHistoryState; selection: string[] | null } {
  const entry = state.redo.at(-1);
  if (!entry || entry.workerUndoTopId !== workerUndoTopId) {
    return { state, selection: null };
  }
  return {
    state: {
      undo: [...state.undo, entry].slice(-MAX_SELECTION_HISTORY_ENTRIES),
      redo: state.redo.slice(0, -1),
    },
    selection: [...entry.after],
  };
}
