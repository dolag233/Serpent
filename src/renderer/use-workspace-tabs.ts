import { useCallback, useLayoutEffect, useRef, useState } from "react";

import type {
  TransferredWorkspaceNavEntry,
  TransferredWorkspaceTabPayload,
} from "../shared/multi-window";
import {
  addWorkspaceTab,
  cloneWorkspaceTabBrowseState,
  closeWorkspaceTab,
  closeWorkspaceTabsExcept,
  createWorkspaceTabs,
  detachWorkspaceTab,
  getWorkspaceTab,
  insertWorkspaceTabSession,
  moveWorkspaceTab,
  popClosedWorkspaceTab,
  pushClosedWorkspaceTab,
  reopenWorkspaceTab,
  selectWorkspaceTab,
  type ClosedWorkspaceTabRecord,
  setWorkspaceTabLocation,
  setWorkspaceTabViewport,
  updateWorkspaceTabBrowseState,
  updateWorkspaceTabContext,
  type WorkspaceTabBrowseState,
  type WorkspaceTabSession,
  type WorkspaceTabsState,
} from "./workspace-tabs";
import {
  createWorkspaceTabsFromSession,
  type StoredWorkspaceTabsSession,
} from "./workspace-tabs-session";
import {
  createWorkspaceNavHistory,
  seedRestoreLeafLocation,
  workspaceNavLocationsEqual,
  type WorkspaceNavHistory,
  type WorkspaceNavLocation,
  type WorkspaceNavViewport,
} from "./workspace-nav-history";
import {
  createWorkspaceNavigationCoordinator,
  type WorkspaceNavigationHistoryMode,
  type WorkspaceNavigationToken,
} from "./workspace-navigation-coordinator";
import {
  createWorkspaceRenderSnapshotCache,
  type WorkspaceRenderSnapshot,
} from "./workspace-render-snapshot-cache";

export interface WorkspaceTabCapturedContext {
  viewport: WorkspaceTabSession["viewport"];
  selectedAssetIds: readonly string[];
  selectedAssetId: string | null;
  browseState: WorkspaceTabBrowseState;
  cachedTitle: string;
  renderSnapshot: WorkspaceRenderSnapshot | null;
}

export interface UseWorkspaceTabsControllerOptions {
  captureContext: () => WorkspaceTabCapturedContext | null;
  restoreTab: (
    tab: WorkspaceTabSession,
    isCurrent: () => boolean,
  ) => Promise<void>;
  restoreAll: (isCurrent: () => boolean) => Promise<void>;
  beginTransition: () => () => boolean;
  getDefaultBrowseState: () => WorkspaceTabBrowseState;
  onHistoryChanged: (history: WorkspaceNavHistory) => void;
  /**
   * Persists the strip after a user tab action. Locations come straight off the
   * live tabs, so this stays accurate without a separate save step, and tearing
   * the strip down for a library change never writes a session.
   */
  persistTabs: (state: WorkspaceTabsState) => void;
}

export interface SelectWorkspaceTabOptions {
  /**
   * Replay a specific location on the target tab (shared Back/Forward crossing
   * tab boundaries). When set, the switch is NOT recorded as a new history
   * step; the tab's cached location is replaced with it instead.
   */
  location?: WorkspaceNavLocation;
  /** Viewport to restore alongside a replayed location. */
  viewport?: WorkspaceNavViewport;
}

export interface AddWorkspaceTabOptions {
  /** Ordered locations pushed onto the new tab's own history. */
  readonly locations?: readonly WorkspaceNavLocation[];
  /**
   * Deep-copy the active tab's captured browse state (search, filters, sort)
   * and scroll viewport into the new tab. Copies stay independent afterward.
   */
  readonly inheritActiveContext?: boolean;
}

/**
 * Owns tab lifetimes. There is a single shared Back/Forward timeline
 * (`historyRef`): every tab keeps only its current location, and switching tabs
 * records a step so Back/Forward can cross tab switches (Serpent-b8a853).
 */
export function useWorkspaceTabsController(options: UseWorkspaceTabsControllerOptions) {
  const [state, setState] = useState(createWorkspaceTabs);
  const stateRef = useRef(state);
  const closedTabsRef = useRef<ClosedWorkspaceTabRecord[]>([]);
  const [closedTabCount, setClosedTabCount] = useState(0);
  const recordClosedTab = useCallback((tab: WorkspaceTabSession, index: number) => {
    closedTabsRef.current = pushClosedWorkspaceTab(closedTabsRef.current, tab, index);
    setClosedTabCount(closedTabsRef.current.length);
  }, []);
  const clearClosedTabs = useCallback(() => {
    closedTabsRef.current = [];
    setClosedTabCount(0);
  }, []);
  const historyRef = useRef(
    createWorkspaceNavHistory(state.tabs[0]!.location, state.tabs[0]!.id),
  );
  const callbacksRef = useRef(options);
  const transitionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const transitionEpochRef = useRef(0);
  const [navigation] = useState(() =>
    createWorkspaceNavigationCoordinator(state.activeTabId),
  );
  const [renderSnapshotCache] = useState(createWorkspaceRenderSnapshotCache);
  useLayoutEffect(() => {
    callbacksRef.current = options;
  }, [options]);

  const commit = useCallback((next: WorkspaceTabsState, persist = true) => {
    stateRef.current = next;
    const activeTab = getWorkspaceTab(next, next.activeTabId);
    if (activeTab) historyRef.current.setActiveTab(activeTab.id);
    setState(next);
    if (activeTab) callbacksRef.current.onHistoryChanged(historyRef.current);
    if (persist) callbacksRef.current.persistTabs(next);
  }, []);

  const saveActiveContext = useCallback(() => {
    const current = stateRef.current;
    const active = getWorkspaceTab(current, current.activeTabId);
    if (!active) return current;
    // Keep the active tab's cached location at the shared cursor only when
    // the shared cursor actually belongs to that active tab; otherwise a stale
    // cursor left on an outgoing tab would overwrite this tab's location.
    const cursorBelongsToActiveTab = historyRef.current.currentTabId === active.id;
    let next = cursorBelongsToActiveTab
      ? setWorkspaceTabLocation(
          current,
          active.id,
          historyRef.current.current,
        )
      : current;
    const captured = callbacksRef.current.captureContext();
    if (captured) {
      if (cursorBelongsToActiveTab) {
        // Persist the outgoing entry's scroll position so Back can restore it.
        historyRef.current.saveCurrentViewport(captured.viewport);
      }
      next = setWorkspaceTabViewport(next, active.id, captured.viewport);
      if (captured.renderSnapshot) {
        renderSnapshotCache.set(active.id, captured.renderSnapshot);
      } else {
        renderSnapshotCache.delete(active.id);
      }
      next = updateWorkspaceTabContext(next, active.id, captured);
      next = updateWorkspaceTabBrowseState(next, active.id, captured.browseState);
    }
    stateRef.current = next;
    return next;
  }, [renderSnapshotCache]);

  const enqueueTransition = useCallback(
    (operation: (epoch: number, isRequestCurrent: () => boolean) => Promise<void>) => {
      const isRequestCurrent = callbacksRef.current.beginTransition();
      const requestedEpoch = transitionEpochRef.current;
      const pending = transitionQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          if (
            requestedEpoch !== transitionEpochRef.current ||
            !isRequestCurrent()
          ) return;
          await operation(requestedEpoch, isRequestCurrent);
        });
      transitionQueueRef.current = pending.catch(() => undefined);
      return pending;
    },
    [],
  );

  const restoreActive = useCallback(async (
    next: WorkspaceTabsState,
    epoch: number,
    isRequestCurrent: () => boolean,
    navigationToken?: WorkspaceNavigationToken,
  ) => {
    const tab = getWorkspaceTab(next, next.activeTabId);
    if (!tab) return;
    historyRef.current.setActiveTab(tab.id);
    callbacksRef.current.onHistoryChanged(historyRef.current);
    await callbacksRef.current.restoreTab(
      tab,
      () =>
        epoch === transitionEpochRef.current &&
        stateRef.current.activeTabId === tab.id &&
        isRequestCurrent() &&
        (navigationToken === undefined ||
          navigation.isCurrent(navigationToken)),
    );
  }, [navigation]);

  const selectTab = useCallback(
    (tabId: string, options?: SelectWorkspaceTabOptions) =>
      enqueueTransition(async (epoch, isRequestCurrent) => {
        const current = stateRef.current;
        if (!getWorkspaceTab(current, tabId)) return;
        const replayLocation = options?.location;
        if (current.activeTabId === tabId && replayLocation === undefined) return;
        // On a replay switch the caller already synced the outgoing tab's
        // location to the pre-replay cursor; capturing again here would read
        // the already-moved cursor and corrupt it.
        const saved = replayLocation !== undefined
          ? stateRef.current
          : saveActiveContext();
        let next = selectWorkspaceTab(saved, tabId);
        if (replayLocation !== undefined) {
          next = setWorkspaceTabLocation(next, tabId, replayLocation);
          if (options?.viewport) {
            next = setWorkspaceTabViewport(next, tabId, options.viewport);
          }
        }
        const targetTab = getWorkspaceTab(next, tabId)!;
        navigation.activateTab(tabId);
        const navigationToken = navigation.begin(tabId, "none");
        historyRef.current.setActiveTab(tabId);
        // A user tab switch is a history step (its view changed). Replaying a
        // history entry across tabs must not record a new step.
        if (replayLocation === undefined) {
          historyRef.current.push(targetTab.location);
        }
        commit(next);
        await restoreActive(next, epoch, isRequestCurrent, navigationToken);
      }),
    [commit, enqueueTransition, navigation, restoreActive, saveActiveContext],
  );

  const addTab = useCallback(
    (input?: WorkspaceNavLocation | AddWorkspaceTabOptions) =>
      enqueueTransition(async (epoch, isRequestCurrent) => {
        const isOptions =
          input !== undefined && typeof input === "object" && !("kind" in input);
        const options = isOptions ? (input as AddWorkspaceTabOptions) : undefined;
        const locationList = options?.locations;
        const initialLocation: WorkspaceNavLocation =
          locationList && locationList.length > 0
            ? locationList[locationList.length - 1]!
            : !isOptions && input !== undefined
              ? (input as WorkspaceNavLocation)
              : { kind: "all" };
        const saved = saveActiveContext();
        const activeSaved = options?.inheritActiveContext
          ? getWorkspaceTab(saved, saved.activeTabId)
          : undefined;
        const inheritedBrowseState = activeSaved?.browseState
          ? cloneWorkspaceTabBrowseState(activeSaved.browseState)
          : callbacksRef.current.getDefaultBrowseState();
        const inheritedViewport = activeSaved ? { ...activeSaved.viewport } : undefined;
        let next = addWorkspaceTab(saved, initialLocation);
        next = updateWorkspaceTabBrowseState(
          next,
          next.activeTabId,
          inheritedBrowseState,
        );
        if (inheritedViewport) {
          next = setWorkspaceTabViewport(next, next.activeTabId, inheritedViewport);
        }
        const tab = getWorkspaceTab(next, next.activeTabId)!;
        navigation.activateTab(tab.id);
        const navigationToken = navigation.begin(tab.id, "none");
        // Activating the new tab shows its initial view — a history step. A
        // caller-provided location sequence (e.g. browse scope + preview for
        // "open asset in new tab") is pushed in order; the tab's cached
        // location is the last entry so restore opens the preview. The first
        // entry carries the inherited scroll viewport so Back lands at the
        // same scroll offset.
        historyRef.current.setActiveTab(tab.id);
        if (locationList && locationList.length > 0) {
          for (let index = 0; index < locationList.length; index += 1) {
            historyRef.current.push(locationList[index]!);
            if (index === 0 && inheritedViewport) {
              historyRef.current.saveCurrentViewport(inheritedViewport);
            }
          }
        } else {
          historyRef.current.push(tab.location);
          if (inheritedViewport) {
            historyRef.current.saveCurrentViewport(inheritedViewport);
          }
        }
        commit(next);
        await restoreActive(next, epoch, isRequestCurrent, navigationToken);
      }),
    [commit, enqueueTransition, navigation, restoreActive, saveActiveContext],
  );

  const closeTab = useCallback(
    (tabId: string) => {
      const immediateState = stateRef.current;
      if (immediateState.activeTabId !== tabId) {
        const closingIndex = immediateState.tabs.findIndex((t) => t.id === tabId);
        const closingTab = closingIndex >= 0 ? immediateState.tabs[closingIndex] : undefined;
        const result = closeWorkspaceTab(immediateState, tabId);
        if (result.state === immediateState) return Promise.resolve();
        if (closingTab && result.removedTabIds.length > 0) {
          recordClosedTab(closingTab, closingIndex);
        }
        navigation.closeTab(tabId);
        for (const removedTabId of result.removedTabIds) {
          historyRef.current.removeTab(removedTabId);
          renderSnapshotCache.delete(removedTabId);
        }
        commit(result.state);
        return Promise.resolve();
      }
      return enqueueTransition(async (epoch, isRequestCurrent) => {
      const current = stateRef.current;
      const saved = current.activeTabId === tabId ? saveActiveContext() : current;
      const closingIndex = saved.tabs.findIndex((t) => t.id === tabId);
      const closingTab = closingIndex >= 0 ? saved.tabs[closingIndex] : undefined;
      const result = closeWorkspaceTab(saved, tabId);
      if (result.state === saved) return;
      if (closingTab && result.removedTabIds.length > 0) {
        recordClosedTab(closingTab, closingIndex);
      }
      for (const removedTabId of result.removedTabIds) {
        navigation.closeTab(removedTabId);
        historyRef.current.removeTab(removedTabId);
        renderSnapshotCache.delete(removedTabId);
      }
      let next = result.state;
      if (result.shouldNavigateToAll && result.removedTabIds.length === 0) {
        next = updateWorkspaceTabBrowseState(
          next,
          next.activeTabId,
          callbacksRef.current.getDefaultBrowseState(),
        );
        historyRef.current.clear(
          { kind: "all" },
          next.activeTabId,
        );
      }
      let navigationToken: WorkspaceNavigationToken | undefined;
      if (result.shouldNavigateToAll) {
        if (result.removedTabIds.length > 0) {
          navigation.activateTab(next.activeTabId);
        }
        navigationToken = navigation.begin(next.activeTabId, "none");
      }
      commit(next);
      if (result.shouldNavigateToAll) {
        if (result.removedTabIds.length === 0) {
          await callbacksRef.current.restoreAll(
            () =>
              epoch === transitionEpochRef.current &&
              stateRef.current.activeTabId === next.activeTabId &&
              isRequestCurrent() &&
              (navigationToken === undefined ||
                navigation.isCurrent(navigationToken)),
          );
        } else {
          await restoreActive(next, epoch, isRequestCurrent, navigationToken);
        }
      }
      });
    },
    [commit, enqueueTransition, navigation, recordClosedTab, renderSnapshotCache, restoreActive, saveActiveContext],
  );

  const closeOtherTabs = useCallback(
    (tabId: string) => {
      const immediateState = stateRef.current;
      if (immediateState.activeTabId === tabId) {
        const result = closeWorkspaceTabsExcept(immediateState, tabId);
        if (result.state === immediateState) return Promise.resolve();
        immediateState.tabs.forEach((tab, idx) => {
          if (tab.id !== tabId) recordClosedTab(tab, idx);
        });
        for (const removedTabId of result.removedTabIds) {
          navigation.closeTab(removedTabId);
          historyRef.current.removeTab(removedTabId);
          renderSnapshotCache.delete(removedTabId);
        }
        commit(result.state);
        return Promise.resolve();
      }
      return enqueueTransition(async (epoch, isRequestCurrent) => {
      const saved = saveActiveContext();
      const result = closeWorkspaceTabsExcept(saved, tabId);
      if (result.state === saved) return;
      saved.tabs.forEach((tab, idx) => {
        if (tab.id !== tabId) recordClosedTab(tab, idx);
      });
      for (const removedTabId of result.removedTabIds) {
        navigation.closeTab(removedTabId);
        historyRef.current.removeTab(removedTabId);
        renderSnapshotCache.delete(removedTabId);
      }
      navigation.activateTab(tabId);
      const navigationToken = navigation.begin(tabId, "none");
      commit(result.state);
      if (result.shouldNavigateToAll) {
        await restoreActive(result.state, epoch, isRequestCurrent, navigationToken);
      }
      });
    },
    [commit, enqueueTransition, navigation, recordClosedTab, renderSnapshotCache, restoreActive, saveActiveContext],
  );

  const reopenClosedTab = useCallback(
    () =>
      enqueueTransition(async (epoch, isRequestCurrent) => {
        const popped = popClosedWorkspaceTab(closedTabsRef.current);
        if (!popped.record) return;
        closedTabsRef.current = popped.stack;
        setClosedTabCount(popped.stack.length);
        const saved = saveActiveContext();
        const next = reopenWorkspaceTab(saved, popped.record);
        const tab = getWorkspaceTab(next, next.activeTabId)!;
        navigation.activateTab(tab.id);
        const navigationToken = navigation.begin(tab.id, "none");
        historyRef.current.setActiveTab(tab.id);
        historyRef.current.push(tab.location);
        commit(next);
        await restoreActive(next, epoch, isRequestCurrent, navigationToken);
      }),
    [commit, enqueueTransition, navigation, restoreActive, saveActiveContext],
  );

  /**
   * Captures a live, lossless snapshot of `tabId` and its Back/Forward timeline
   * entries for cross-window tear-off or docking.
   */
  const extractTransferableTab = useCallback(
    (
      tabId: string,
    ): {
      tab: WorkspaceTabSession;
      navEntries: TransferredWorkspaceNavEntry[];
    } | null => {
      const current =
        stateRef.current.activeTabId === tabId
          ? saveActiveContext()
          : stateRef.current;
      const tab = getWorkspaceTab(current, tabId);
      if (!tab) return null;
      const extracted = historyRef.current.extractTabEntries(tabId);
      const navEntries: TransferredWorkspaceNavEntry[] =
        extracted.length > 0
          ? extracted
          : [{ location: tab.location, viewport: { ...tab.viewport } }];
      return {
        tab: {
          ...tab,
          viewport: { ...tab.viewport },
          selectedAssetIds: [...tab.selectedAssetIds],
          browseState: tab.browseState
            ? {
                ...tab.browseState,
                filters: { ...tab.browseState.filters },
              }
            : null,
        },
        navEntries,
      };
    },
    [saveActiveContext],
  );

  /**
   * Removes `tabId` after it has been torn off or docked into another window,
   * WITHOUT pushing it onto `closedTabsRef`, and activates its neighbor tab.
   */
  const detachTabForTransfer = useCallback(
    (tabId: string) => {
      const immediateState = stateRef.current;
      if (immediateState.activeTabId !== tabId) {
        const result = detachWorkspaceTab(immediateState, tabId);
        if (!result.detachedTab) return Promise.resolve();
        navigation.closeTab(tabId);
        historyRef.current.removeTab(tabId);
        renderSnapshotCache.delete(tabId);
        commit(result.state);
        return Promise.resolve();
      }
      return enqueueTransition(async (epoch, isRequestCurrent) => {
        const current = stateRef.current;
        const saved =
          current.activeTabId === tabId ? saveActiveContext() : current;
        const hadMultipleTabs = saved.tabs.length > 1;
        const result = detachWorkspaceTab(saved, tabId);
        if (!result.detachedTab) return;
        navigation.closeTab(tabId);
        historyRef.current.removeTab(tabId);
        renderSnapshotCache.delete(tabId);
        const next = result.state;
        navigation.activateTab(next.activeTabId);
        const navigationToken = navigation.begin(next.activeTabId, "none");
        if (!hadMultipleTabs) {
          historyRef.current.clear({ kind: "all" }, next.activeTabId);
        }
        commit(next);
        if (result.wasActive) {
          if (!hadMultipleTabs) {
            await callbacksRef.current.restoreAll(
              () =>
                epoch === transitionEpochRef.current &&
                stateRef.current.activeTabId === next.activeTabId &&
                isRequestCurrent() &&
                navigation.isCurrent(navigationToken),
            );
          } else {
            await restoreActive(next, epoch, isRequestCurrent, navigationToken);
          }
        }
      });
    },
    [
      commit,
      enqueueTransition,
      navigation,
      renderSnapshotCache,
      restoreActive,
      saveActiveContext,
    ],
  );

  /**
   * Inserts an incoming transferred tab at `insertIndex` in this window's strip,
   * imports its navigation entries, and activates/restores its browse/viewer context.
   */
  const insertTransferredTab = useCallback(
    (payload: TransferredWorkspaceTabPayload, insertIndex?: number) =>
      enqueueTransition(async (epoch, isRequestCurrent) => {
        const saved = saveActiveContext();
        const next = insertWorkspaceTabSession(saved, payload.tab, insertIndex);
        if (next === saved || next.tabs.length === saved.tabs.length) return;
        const inserted = getWorkspaceTab(next, next.activeTabId);
        if (!inserted) return;
        navigation.activateTab(inserted.id);
        const navigationToken = navigation.begin(inserted.id, "none");
        historyRef.current.setActiveTab(inserted.id);
        if (payload.navEntries.length > 0) {
          historyRef.current.importTabEntries(inserted.id, payload.navEntries);
        } else {
          historyRef.current.push(inserted.location);
        }
        commit(next);
        await restoreActive(next, epoch, isRequestCurrent, navigationToken);
      }),
    [commit, enqueueTransition, navigation, restoreActive, saveActiveContext],
  );

  /**
   * Replaces a newly torn-off window's initial blank strip directly with
   * `payload.tab` as its sole active tab, restoring its full history & context.
   */
  const replaceInitialTransferredTab = useCallback(
    (payload: TransferredWorkspaceTabPayload) =>
      enqueueTransition(async (epoch, isRequestCurrent) => {
        const soleTab: WorkspaceTabSession = {
          ...payload.tab,
          viewport: { ...payload.tab.viewport },
          selectedAssetIds: [...payload.tab.selectedAssetIds],
          browseState: payload.tab.browseState
            ? {
                ...payload.tab.browseState,
                filters: { ...payload.tab.browseState.filters },
              }
            : null,
        };
        const next: WorkspaceTabsState = {
          tabs: [soleTab],
          activeTabId: soleTab.id,
        };
        navigation.invalidateLibrary();
        navigation.activateTab(soleTab.id);
        renderSnapshotCache.clear();
        clearClosedTabs();
        historyRef.current.clear(soleTab.location, soleTab.id);
        if (payload.navEntries.length > 0) {
          historyRef.current.importTabEntries(soleTab.id, payload.navEntries);
        }
        const navigationToken = navigation.begin(soleTab.id, "none");
        commit(next);
        await restoreActive(next, epoch, isRequestCurrent, navigationToken);
      }),
    [clearClosedTabs, commit, enqueueTransition, navigation, renderSnapshotCache, restoreActive],
  );

  const resetTabs = useCallback(() => {
    transitionEpochRef.current += 1;
    callbacksRef.current.beginTransition();
    const next = createWorkspaceTabs();
    navigation.invalidateLibrary();
    navigation.activateTab(next.activeTabId);
    renderSnapshotCache.clear();
    clearClosedTabs();
    historyRef.current.clear(next.tabs[0]!.location, next.tabs[0]!.id);
    // Closing or switching a library tears the strip down; the next library's
    // own session must survive, so this teardown is never written.
    commit(next, false);
  }, [clearClosedTabs, commit, navigation, renderSnapshotCache]);

  /**
   * Rebuilds the strip for the library that just opened. Tab content itself is
   * restored lazily: the startup browse session owns the active tab, and any
   * other tab is loaded the first time the user selects it. The shared
   * Back/Forward timeline is reseeded for the active tab.
   *
   * Returns the rebuilt state and skips the persist hook: this runs during the
   * startup restore, before `library` has re-rendered, so the caller writes the
   * session against the library id it already knows.
   */
  const restoreTabs = useCallback(
    (session: StoredWorkspaceTabsSession | null): WorkspaceTabsState => {
      transitionEpochRef.current += 1;
      callbacksRef.current.beginTransition();
      const next = session
        ? createWorkspaceTabsFromSession(session)
        : createWorkspaceTabs();
      navigation.invalidateLibrary();
      navigation.activateTab(next.activeTabId);
      renderSnapshotCache.clear();
      clearClosedTabs();
      const active = getWorkspaceTab(next, next.activeTabId)!;
      historyRef.current.clear({ kind: "all" }, active.id);
      seedRestoreLeafLocation(historyRef.current, active.location, active.id);
      commit(next, false);
      return next;
    },
    [clearClosedTabs, commit, navigation, renderSnapshotCache],
  );

  /** Reordering changes the strip only — never identity, content, or focus. */
  const moveTab = useCallback(
    (tabId: string, toIndex: number) => {
      const next = moveWorkspaceTab(stateRef.current, tabId, toIndex);
      if (next === stateRef.current) return;
      commit(next);
    },
    [commit],
  );

  /**
   * Mirrors the shared cursor onto the active tab's cached location. Called
   * after every navigation (the tab strip reads `tab.location`, so it must
   * track the live view, not just the value captured when the tab was left).
   * Skipped mid cross-tab replay, when the cursor points at another tab.
   */
  const syncActiveTabLocation = useCallback(() => {
    const current = stateRef.current;
    const tab = getWorkspaceTab(current, current.activeTabId);
    if (!tab) return;
    if (historyRef.current.currentTabId !== tab.id) return;
    if (workspaceNavLocationsEqual(tab.location, historyRef.current.current)) {
      return;
    }
    const next = setWorkspaceTabLocation(
      current,
      tab.id,
      historyRef.current.current,
    );
    stateRef.current = next;
    setState(next);
  }, []);

  /**
   * Updates the active tab's displayed location synchronously as soon as navigation
   * starts (e.g. clicking "All Assets" from a board) so tab titles never lag
   * behind while Worker queries finish.
   */
  const setActiveTabLocationImmediate = useCallback((location: WorkspaceNavLocation) => {
    const current = stateRef.current;
    const tab = getWorkspaceTab(current, current.activeTabId);
    if (!tab || workspaceNavLocationsEqual(tab.location, location)) return;
    const next = setWorkspaceTabLocation(current, tab.id, location);
    stateRef.current = next;
    setState(next);
  }, []);

  const beginNavigation = useCallback(
    (historyMode: WorkspaceNavigationHistoryMode = "push") => {
      transitionEpochRef.current += 1;
      callbacksRef.current.beginTransition();
      return navigation.begin(
        stateRef.current.activeTabId,
        historyMode,
      );
    },
    [navigation],
  );
  const isNavigationCurrent = useCallback(
    (token: WorkspaceNavigationToken) =>
      navigation.isCurrent(token),
    [navigation],
  );
  const activateRenderSnapshotLibrary = useCallback((libraryId: string | null) => {
    renderSnapshotCache.activateLibrary(libraryId);
  }, [renderSnapshotCache]);
  const getRenderSnapshot = useCallback((tabId: string) =>
    renderSnapshotCache.get(tabId),
  [renderSnapshotCache]);
  const clearRenderSnapshots = useCallback(() => {
    renderSnapshotCache.clear();
  }, [renderSnapshotCache]);

  return {
    state,
    stateRef,
    activeTabId: state.activeTabId,
    historyRef,
    selectTab,
    addTab,
    closeTab,
    closeOtherTabs,
    reopenClosedTab,
    canReopenClosedTab: closedTabCount > 0,
    moveTab,
    extractTransferableTab,
    detachTabForTransfer,
    insertTransferredTab,
    replaceInitialTransferredTab,
    resetTabs,
    restoreTabs,
    saveActiveContext,
    syncActiveTabLocation,
    setActiveTabLocationImmediate,
    beginNavigation,
    isNavigationCurrent,
    activateRenderSnapshotLibrary,
    getRenderSnapshot,
    clearRenderSnapshots,
  };
}
