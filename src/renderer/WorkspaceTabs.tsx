import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icons";
import { AppearanceGlyph } from "./AppearanceGlyph";
import type { EntityAppearance } from "../shared/entity-appearance";
import {
  TAB_STRIP_AUTO_SCROLL_DELAY_MS,
  TAB_STRIP_AUTO_SCROLL_EDGE_PX,
  TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX,
  type CrossWindowTabDragUpdate,
} from "../shared/multi-window";
import { useT } from "./i18n";
import {
  horizontalScrollDeltaFromWheel,
  nextTabStripScrollLeft,
} from "./workspace-tab-strip-scroll";
import { workspaceTabWidthScale } from "./workspace-tabs";
import { WorkspaceTabOutline } from "./WorkspaceTabOutline";
import "./workspace-tabs.css";

export interface WorkspaceTabItem {
  id: string;
  title: string;
  /** Hover text; a folder tab names its location instead of repeating its label. */
  tip?: string;
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
}

export interface IncomingCrossWindowTabHover {
  readonly active: boolean;
  readonly title: string;
  readonly icon: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly insertIndex?: number;
}

export interface CrossWindowTabDropGesture {
  readonly tabId: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly firstTabCenterOffsetX: number;
  readonly firstTabCenterOffsetY: number;
}

export interface WorkspaceTabsProps {
  tabs: readonly WorkspaceTabItem[];
  activeTabId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onClose: (id: string) => void;
  /** Drops the dragged tab at its final index in the strip. */
  onReorder: (id: string, toIndex: number) => void;
  onContextMenu: (id: string, position: { x: number; y: number }) => void;
  /** Highlighted insertion slot while another window drags a tab over this strip. */
  incomingDragHover?: IncomingCrossWindowTabHover | null;
  /** Exposes clientX -> insertion index (0..tabs.length) for incoming dock drops. */
  dropIndexResolverRef?: MutableRefObject<((clientX: number) => number) | null>;
  /** Streams pointer screen coords while a tab is torn >=36px outside the strip. */
  onCrossWindowDragUpdate?: (update: CrossWindowTabDragUpdate) => void;
  /** Cancels any external window hover highlight (re-entering strip or pressing Esc). */
  onCrossWindowDragCancel?: () => void;
  /** Completes a detached cross-window drop (dock, tear-off, or single-tab move). */
  onCrossWindowDrop?: (drop: CrossWindowTabDropGesture) => void;
  /** Whether tearing off / cross-window dragging is permitted (disallowed when single window + single tab). */
  canTearOff?: boolean;
  /** When true, Main renders the native transparent overlay instead of the in-DOM portal preview. */
  useNativeDragPreview?: boolean;
}

/** Pure left/right-half hit test returning an insertion index in `0..tabRects.length`. */
export function resolveWorkspaceTabDropInsertIndex(
  tabRects: readonly { readonly left: number; readonly width: number }[],
  clientX: number,
): number {
  for (let i = 0; i < tabRects.length; i += 1) {
    const rect = tabRects[i]!;
    if (clientX < rect.left + rect.width / 2) {
      return i;
    }
  }
  return tabRects.length;
}

interface PointerTabDragSession {
  pointerId: number;
  element: HTMLDivElement;
  tabId: string;
  title: string;
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
  initialIndex: number;
  startClientX: number;
  startClientY: number;
  firstTabCenterOffsetX: number;
  firstTabCenterOffsetY: number;
  started: boolean;
  detached: boolean;
}

interface DetachedTabPreviewState {
  tabId: string;
  title: string;
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
  clientX: number;
  clientY: number;
  visible: boolean;
}

export function WorkspaceTabs({
  tabs,
  activeTabId,
  disabled = false,
  onSelect,
  onAdd,
  onClose,
  onReorder,
  onContextMenu,
  incomingDragHover = null,
  dropIndexResolverRef,
  onCrossWindowDragUpdate,
  onCrossWindowDragCancel,
  onCrossWindowDrop,
  canTearOff = true,
  useNativeDragPreview = false,
}: WorkspaceTabsProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
  const restoreFocusRef = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [pointerDraggingId, setPointerDraggingId] = useState<string | null>(null);
  const [detachedPreview, setDetachedPreview] =
    useState<DetachedTabPreviewState | null>(null);
  const pointerSessionRef = useRef<PointerTabDragSession | null>(null);
  const suppressSelectClickUntilRef = useRef(0);
  const canClose = tabs.length > 1;
  const crossWindowDragEnabled = Boolean(
    onCrossWindowDragUpdate || onCrossWindowDrop,
  );

  const tabsRef = useRef(tabs);
  const tRef = useRef(t);
  const canTearOffRef = useRef(canTearOff);
  const useNativeDragPreviewRef = useRef(useNativeDragPreview);
  const onReorderRef = useRef(onReorder);
  const onCrossWindowDragUpdateRef = useRef(onCrossWindowDragUpdate);
  const onCrossWindowDragCancelRef = useRef(onCrossWindowDragCancel);
  const onCrossWindowDropRef = useRef(onCrossWindowDrop);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    tRef.current = t;
    canTearOffRef.current = canTearOff;
    useNativeDragPreviewRef.current = useNativeDragPreview;
    onReorderRef.current = onReorder;
    onCrossWindowDragUpdateRef.current = onCrossWindowDragUpdate;
    onCrossWindowDragCancelRef.current = onCrossWindowDragCancel;
    onCrossWindowDropRef.current = onCrossWindowDrop;
  });

  // 32px edge / 200ms hover-delay auto-scroll controller for overflowing strips.
  const autoScrollDirectionRef = useRef<-1 | 0 | 1>(0);
  const autoScrollDelayTimerRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);

  const stopStripAutoScroll = useCallback(() => {
    autoScrollDirectionRef.current = 0;
    if (autoScrollDelayTimerRef.current !== null) {
      window.clearTimeout(autoScrollDelayTimerRef.current);
      autoScrollDelayTimerRef.current = null;
    }
    if (autoScrollRafRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const updateStripAutoScroll = useCallback(
    (clientX: number) => {
      const list = listRef.current;
      if (!list || list.scrollWidth <= list.clientWidth) {
        stopStripAutoScroll();
        return;
      }
      const rect = list.getBoundingClientRect();
      let nextDirection: -1 | 0 | 1 = 0;
      if (
        clientX >= rect.left - 24 &&
        clientX <= rect.left + TAB_STRIP_AUTO_SCROLL_EDGE_PX &&
        list.scrollLeft > 0
      ) {
        nextDirection = -1;
      } else if (
        clientX >= rect.right - TAB_STRIP_AUTO_SCROLL_EDGE_PX &&
        clientX <= rect.right + 24 &&
        list.scrollLeft < list.scrollWidth - list.clientWidth
      ) {
        nextDirection = 1;
      }
      if (nextDirection === 0) {
        stopStripAutoScroll();
        return;
      }
      if (autoScrollDirectionRef.current === nextDirection) {
        return;
      }
      stopStripAutoScroll();
      autoScrollDirectionRef.current = nextDirection;
      autoScrollDelayTimerRef.current = window.setTimeout(() => {
        autoScrollDelayTimerRef.current = null;
        const tick = () => {
          const el = listRef.current;
          const dir = autoScrollDirectionRef.current;
          if (!el || dir === 0) {
            autoScrollRafRef.current = null;
            return;
          }
          const next = nextTabStripScrollLeft(
            el.scrollLeft,
            el.scrollWidth,
            el.clientWidth,
            dir * 8,
          );
          if (next === el.scrollLeft) {
            stopStripAutoScroll();
            return;
          }
          el.scrollLeft = next;
          autoScrollRafRef.current = window.requestAnimationFrame(tick);
        };
        autoScrollRafRef.current = window.requestAnimationFrame(tick);
      }, TAB_STRIP_AUTO_SCROLL_DELAY_MS);
    },
    [stopStripAutoScroll],
  );

  useEffect(() => () => stopStripAutoScroll(), [stopStripAutoScroll]);

  const computeDropInsertIndexFromDom = useCallback((clientX: number): number => {
    const list = listRef.current;
    if (!list) return tabsRef.current.length;
    const elements = [...list.querySelectorAll<HTMLElement>(".workspace-tab")];
    const rects = elements.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, width: r.width };
    });
    return resolveWorkspaceTabDropInsertIndex(rects, clientX);
  }, []);

  useLayoutEffect(() => {
    if (!dropIndexResolverRef) return;
    dropIndexResolverRef.current = computeDropInsertIndexFromDom;
    return () => {
      if (dropIndexResolverRef.current === computeDropInsertIndexFromDom) {
        dropIndexResolverRef.current = null;
      }
    };
  }, [computeDropInsertIndexFromDom, dropIndexResolverRef]);

  // Drive edge auto-scroll & live insertion slot index during incoming cross-window hover.
  const incomingInsertIndex = incomingDragHover?.active
    ? Math.max(
        0,
        Math.min(tabs.length, incomingDragHover.insertIndex ?? tabs.length),
      )
    : null;
  useEffect(() => {
    if (!incomingDragHover?.active) {
      if (!pointerSessionRef.current) stopStripAutoScroll();
      return;
    }
    updateStripAutoScroll(incomingDragHover.clientX);
  }, [incomingDragHover, stopStripAutoScroll, updateStripAutoScroll]);

  useEffect(() => {
    const list = listRef.current;
    const button = buttonsRef.current.get(activeTabId);
    if (!list || !button) return;
    if (restoreFocusRef.current) {
      button.focus({ preventScroll: true });
      restoreFocusRef.current = false;
    }
    const keepVisible = () => {
      const item = button.parentElement;
      if (!item) return;
      // Scroll only this strip: scrollIntoView can also move the workspace.
      const left = item.offsetLeft;
      const right = left + item.offsetWidth;
      if (left < list.scrollLeft) list.scrollLeft = left;
      else if (right > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = right - list.clientWidth;
      }
    };
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return;
      const delta = horizontalScrollDeltaFromWheel(event, list.clientWidth);
      if (delta == null || delta === 0) return;
      event.preventDefault();
      list.scrollLeft = nextTabStripScrollLeft(
        list.scrollLeft,
        list.scrollWidth,
        list.clientWidth,
        delta,
      );
    };
    list.addEventListener("wheel", onWheel, { passive: false });
    return () => list.removeEventListener("wheel", onWheel);
  }, []);

  // Pointer-driven cross-window tear-off + in-strip reorder + Esc zero-loss cancel.
  const attachPointerListeners = useCallback(() => {
    const finishSession = () => {
      const s = pointerSessionRef.current;
      if (s?.started) {
        try {
          s.element.releasePointerCapture?.(s.pointerId);
        } catch {
          // Ignore if element unmounted or capture already lost.
        }
      }
      pointerSessionRef.current = null;
      setPointerDraggingId(null);
      setDetachedPreview(null);
      stopStripAutoScroll();
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };

    const reorderInStripAt = (tabId: string, clientX: number) => {
      const list = listRef.current;
      if (!list) return;
      const currentTabs = tabsRef.current;
      const fromIndex = currentTabs.findIndex((candidate) => candidate.id === tabId);
      if (fromIndex < 0) return;
      const tabEls = [...list.querySelectorAll<HTMLElement>(".workspace-tab")];
      if (tabEls.length !== currentTabs.length || tabEls.length <= 1) return;

      const firstRect = tabEls[0]!.getBoundingClientRect();
      const lastRect = tabEls[tabEls.length - 1]!.getBoundingClientRect();
      if (clientX < firstRect.left) {
        if (fromIndex !== 0) onReorderRef.current(tabId, 0);
        return;
      }
      if (clientX > lastRect.right) {
        const lastIdx = currentTabs.length - 1;
        if (fromIndex !== lastIdx) onReorderRef.current(tabId, lastIdx);
        return;
      }
      for (let i = 0; i < tabEls.length; i += 1) {
        if (i === fromIndex) continue;
        const rect = tabEls[i]!.getBoundingClientRect();
        if (clientX >= rect.left && clientX <= rect.right) {
          const target = i + (clientX > rect.left + rect.width / 2 ? 1 : 0);
          const toIndex = target > fromIndex ? target - 1 : target;
          if (toIndex !== fromIndex) {
            onReorderRef.current(tabId, toIndex);
          }
          return;
        }
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      if (!session.started) {
        const dist = Math.hypot(
          event.clientX - session.startClientX,
          event.clientY - session.startClientY,
        );
        if (dist < 5) return;
        session.started = true;
        setPointerDraggingId(session.tabId);
        try {
          session.element.setPointerCapture?.(session.pointerId);
        } catch {
          // Synthetic test events may not have an active pointerId in DOM.
        }
      }

      const stripEl = rootRef.current;
      const stripRect = stripEl?.getBoundingClientRect();
      const verticalOut = !stripRect
        ? 0
        : event.clientY < stripRect.top
          ? stripRect.top - event.clientY
          : event.clientY > stripRect.bottom
            ? event.clientY - stripRect.bottom
            : 0;
      const horizontalOut = !stripRect
        ? event.clientX < -TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX ||
          event.clientX > window.innerWidth + TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX
        : event.clientX < stripRect.left - TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX ||
          event.clientX > stripRect.right + TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX;
      const reenteredSourceStrip = Boolean(
        stripRect &&
          event.clientX >= stripRect.left &&
          event.clientX <= stripRect.right &&
          event.clientY >= stripRect.top - 4 &&
          event.clientY <= stripRect.bottom + 4,
      );
      // Hysteresis: once detached (>=36px outside), stay detached across +24px
      // cascaded target window tab bars unless the cursor physically re-enters
      // this source window's own tab strip rectangle.
      const nextDetached = !canTearOffRef.current
        ? false
        : session.detached
          ? !reenteredSourceStrip
          : verticalOut >= TAB_TEAR_OFF_VERTICAL_THRESHOLD_PX || horizontalOut;

      if (!nextDetached) {
        if (session.detached) {
          session.detached = false;
          setDetachedPreview(null);
          onCrossWindowDragCancelRef.current?.();
        }
        reorderInStripAt(session.tabId, event.clientX);
        updateStripAutoScroll(event.clientX);
        return;
      }

      stopStripAutoScroll();
      session.detached = true;
      const inViewport =
        event.clientX >= -48 &&
        event.clientX <= window.innerWidth + 48 &&
        event.clientY >= -48 &&
        event.clientY <= window.innerHeight + 48;
      if (useNativeDragPreviewRef.current) {
        setDetachedPreview(null);
      } else {
        setDetachedPreview({
          tabId: session.tabId,
          title: session.title,
          icon: session.icon,
          appearance: session.appearance,
          linkedBadge: session.linkedBadge,
          clientX: event.clientX,
          clientY: event.clientY,
          visible: inViewport,
        });
      }
      const hintText =
        tabsRef.current.length > 1
          ? tRef.current("multiWindow.tearOffPreviewHint")
          : tRef.current("multiWindow.moveSingleWindowHint");
      const theme =
        typeof document !== "undefined" &&
        document.documentElement.dataset.theme === "light"
          ? "light"
          : "dark";
      onCrossWindowDragUpdateRef.current?.({
        tabId: session.tabId,
        title: session.title,
        icon: session.icon,
        hintText,
        theme,
        screenX: event.screenX,
        screenY: event.screenY,
        clientX: event.clientX,
        clientY: event.clientY,
        tabCount: tabsRef.current.length,
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const {
        started,
        detached,
        tabId,
        firstTabCenterOffsetX,
        firstTabCenterOffsetY,
      } = session;
      finishSession();
      if (!started) return;
      suppressSelectClickUntilRef.current = performance.now() + 120;
      if (detached) {
        onCrossWindowDropRef.current?.({
          tabId,
          screenX: event.screenX,
          screenY: event.screenY,
          clientX: event.clientX,
          clientY: event.clientY,
          firstTabCenterOffsetX,
          firstTabCenterOffsetY,
        });
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      const session = pointerSessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const { started, detached, tabId, initialIndex } = session;
      finishSession();
      if (started) {
        if (detached) onCrossWindowDragCancelRef.current?.();
        onReorderRef.current(tabId, initialIndex);
      }
    };

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const session = pointerSessionRef.current;
      if (!session || !session.started) return;
      event.preventDefault();
      event.stopPropagation();
      const { detached, tabId, initialIndex } = session;
      suppressSelectClickUntilRef.current = performance.now() + 120;
      finishSession();
      if (detached) {
        onCrossWindowDragCancelRef.current?.();
      }
      onReorderRef.current(tabId, initialIndex);
    };

    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
  }, [stopStripAutoScroll, updateStripAutoScroll]);

  function handleTabPointerDown(
    event: ReactPointerEvent<HTMLDivElement>,
    tab: WorkspaceTabItem,
    index: number,
  ) {
    if (
      !crossWindowDragEnabled ||
      disabled ||
      event.button !== 0 ||
      (!canTearOff && tabs.length <= 1)
    ) {
      return;
    }
    if ((event.target as Element | null)?.closest(".workspace-tab-close")) {
      return;
    }
    const stripContainerRect =
      listRef.current?.getBoundingClientRect() ??
      rootRef.current?.getBoundingClientRect();
    const currentTabRect = event.currentTarget.getBoundingClientRect();
    const leadingLeft = stripContainerRect
      ? stripContainerRect.left + 18
      : Math.max(0, currentTabRect.left);
    const nominalTabWidth = Math.min(Math.max(currentTabRect.width, 96), 180);
    const firstTabCenterOffsetX = Math.max(
      48,
      Math.round(leadingLeft + nominalTabWidth / 2),
    );
    const firstTabCenterOffsetY = Math.max(
      14,
      Math.round(currentTabRect.top + Math.max(currentTabRect.height, 28) / 2),
    );

    pointerSessionRef.current = {
      pointerId: event.pointerId,
      element: event.currentTarget,
      tabId: tab.id,
      title: tab.title,
      icon: tab.icon,
      appearance: tab.appearance,
      linkedBadge: tab.linkedBadge,
      initialIndex: index,
      startClientX: event.clientX,
      startClientY: event.clientY,
      firstTabCenterOffsetX,
      firstTabCenterOffsetY,
      started: false,
      detached: false,
    };
    attachPointerListeners();
  }

  function closeTab(id: string) {
    restoreFocusRef.current = true;
    onClose(id);
  }

  /** Live reorder: the hovered half of a tab decides which side the drag lands on. */
  function handleDragOver(
    event: DragEvent<HTMLDivElement>,
    index: number,
  ) {
    if (disabled || !draggingId) return;
    updateStripAutoScroll(event.clientX);
    if (draggingId === tabs[index]?.id) return;
    const fromIndex = tabs.findIndex((tab) => tab.id === draggingId);
    if (fromIndex < 0) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const target = index + (event.clientX > rect.left + rect.width / 2 ? 1 : 0);
    const toIndex = target > fromIndex ? target - 1 : target;
    if (toIndex !== fromIndex) onReorder(draggingId, toIndex);
  }

  function acceptTabDragOver(event: DragEvent<HTMLDivElement>) {
    if (disabled || !draggingId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    updateStripAutoScroll(event.clientX);
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    const tab = tabs[index];
    if (!tab) return;
    const id = tab.id;
    if (event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      if (canClose) closeTab(id);
      return;
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      onContextMenu(id, { x: rect.left, y: rect.bottom });
      return;
    }
    const target = event.key === "ArrowRight" ? (index + 1) % tabs.length
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1 : -1;
    if (target < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const targetTab = tabs[target];
    if (!targetTab) return;
    onSelect(targetTab.id);
    buttonsRef.current.get(targetTab.id)?.focus();
  }

  const detachedTabId = detachedPreview?.tabId ?? null;

  return (
    <>
      <div
        className={`workspace-tabs${incomingInsertIndex !== null ? " is-receiving-cross-window-tab" : ""}`}
        ref={rootRef}
        style={{
          "--workspace-tab-width-scale": `${workspaceTabWidthScale(
            tabs.length + (incomingInsertIndex !== null ? 1 : 0),
          )}`,
        } as CSSProperties}
        onDragOver={acceptTabDragOver}
        onDrop={(event) => {
          if (!draggingId) return;
          event.preventDefault();
          setDraggingId(null);
          stopStripAutoScroll();
        }}
      >
        <div
          className="workspace-tabs-list"
          role="tablist"
          aria-label={t("tabs.label")}
          ref={listRef}
        >
          {tabs.map((tab, index) => (
            <Fragment key={tab.id}>
              {incomingInsertIndex === index ? (
                <div
                  aria-hidden="true"
                  className="workspace-tab-drop-slot"
                  data-drop-index={index}
                />
              ) : null}
              <div
                className={`workspace-tab${tab.id === activeTabId ? " is-active" : ""}${pointerDraggingId === tab.id ? " is-pointer-dragging" : ""}${detachedTabId === tab.id ? " is-torn-off-source" : ""}`}
                draggable={!disabled}
                onPointerDown={(event) => handleTabPointerDown(event, tab, index)}
                onDragStart={(event) => {
                  if (disabled || pointerSessionRef.current !== null) {
                    event.preventDefault();
                    return;
                  }
                  setDraggingId(tab.id);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", tab.id);
                }}
                onDragOver={(event) => handleDragOver(event, index)}
                onDragEnd={() => {
                  setDraggingId(null);
                  stopStripAutoScroll();
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  if (!disabled) {
                    onContextMenu(tab.id, { x: event.clientX, y: event.clientY });
                  }
                }}
              >
                {tab.id === activeTabId ? <WorkspaceTabOutline /> : null}
                <button
                  className="workspace-tab-select"
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeTabId}
                  aria-label={tab.title}
                  tabIndex={tab.id === activeTabId ? 0 : -1}
                  disabled={disabled}
                  data-hover-tip={tab.tip ?? tab.title}
                  ref={(node) => {
                    if (node) buttonsRef.current.set(tab.id, node);
                    else buttonsRef.current.delete(tab.id);
                  }}
                  onClick={(event) => {
                    if (performance.now() < suppressSelectClickUntilRef.current) {
                      event.preventDefault();
                      return;
                    }
                    onSelect(tab.id);
                  }}
                  onKeyDown={(event) => handleKey(event, index)}
                >
                  <AppearanceGlyph
                    appearance={tab.appearance}
                    fallback={tab.icon}
                    linkedBadge={tab.linkedBadge}
                    size={16}
                  />
                  <span className="workspace-tab-title">{tab.title}</span>
                </button>
                {canClose ? (
                  <button
                    className="workspace-tab-close"
                    type="button"
                    disabled={disabled}
                    aria-label={t("tabs.closeNamed", { name: tab.title })}
                    data-hover-tip={t("tabs.close")}
                    onClick={() => closeTab(tab.id)}
                  >
                    <Icon name="close" size={12} />
                  </button>
                ) : null}
              </div>
            </Fragment>
          ))}
          {incomingInsertIndex === tabs.length ? (
            <div
              aria-hidden="true"
              className="workspace-tab-drop-slot"
              data-drop-index={tabs.length}
            />
          ) : null}
        </div>
        <button
          className="workspace-tab-add"
          type="button"
          disabled={disabled}
          aria-label={t("tabs.add")}
          data-hover-tip={t("tabs.add")}
          onClick={() => {
            restoreFocusRef.current = true;
            onAdd();
          }}
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
      {detachedPreview?.visible && typeof document !== "undefined"
        ? createPortal(
            <div
              aria-hidden="true"
              className="workspace-tab-tearoff-preview"
              style={{
                transform: `translate3d(${Math.round(detachedPreview.clientX - 72)}px, ${Math.round(detachedPreview.clientY - 18)}px, 0)`,
              }}
            >
              <div className="workspace-tab-tearoff-preview-header">
                <div className="workspace-tab-tearoff-preview-pill">
                  <AppearanceGlyph
                    appearance={detachedPreview.appearance}
                    fallback={detachedPreview.icon}
                    linkedBadge={detachedPreview.linkedBadge}
                    size={15}
                  />
                  <span className="workspace-tab-tearoff-preview-title">
                    {detachedPreview.title}
                  </span>
                </div>
              </div>
              <div className="workspace-tab-tearoff-preview-body">
                <span>
                  {tabs.length > 1
                    ? t("multiWindow.tearOffPreviewHint")
                    : t("multiWindow.moveSingleWindowHint")}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
