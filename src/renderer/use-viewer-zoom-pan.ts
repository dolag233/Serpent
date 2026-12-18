import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { isMacPlatform } from "./commands/command-types";
import {
  matchGlobalZoomShortcut,
  nextKeyboardZoomScale,
  GLOBAL_ZOOM_MENU_ACTION_EVENT,
  type GlobalZoomAction,
  shouldIgnoreGlobalZoomShortcut,
} from "./global-zoom-shortcuts";
import {
  clampViewerPan,
  clampViewerScale,
  fitContainScale,
  isAtFitScale,
} from "./viewer-fit";
import { isViewerPanPointerButton } from "./viewer-pointer-pan";
import { listenForShortcutInputs } from "./shortcut-runtime";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import {
  classifyViewerWheel,
  isPrimarilyHorizontalWheel,
  resolveWheelGestureAnchor,
} from "./viewer-wheel-intent";

export interface ViewerNaturalSize {
  w: number;
  h: number;
}

export interface ViewerViewState {
  scale: number;
  x: number;
  y: number;
}

export interface ViewerViewportSize {
  width: number;
  height: number;
}

interface CachedViewportMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface UseViewerZoomPanOptions {
  keyboardShortcutsDisabled?: boolean;
  onSwipeNext?: () => void;
  onSwipePrevious?: () => void;
  /**
   * Invoked synchronously on every view update (including sub-frame coalesced
   * high-frequency wheel/pointer events) so GPU WebGL stages or direct DOM
   * transforms can draw without waiting for a React render cycle.
   */
  onLiveViewChange?: (
    view: ViewerViewState,
    viewportSize: ViewerViewportSize,
  ) => void;
}

/**
 * Shared fit/pan/zoom state machine for viewer media surfaces (image, GIF,
 * video — Serpent-yo0n / Serpent-190). Owns the viewport ref, the wheel
 * listener (mouse wheel zooms at the pointer, trackpad scroll pans, pinch /
 * Ctrl+wheel zooms — see viewer-wheel-intent.ts), drag-to-pan pointer
 * handlers (left or middle mouse — Photoshop-style middle-button pan),
 * and the ResizeObserver that re-fits when the window changes.
 *
 * Consumers render the media element at intrinsic dimensions with
 * `transform: translate3d(view.x, view.y, 0) scale(view.scale)` and call
 * `measureAndFit` when the media's intrinsic size becomes known.
 */
export function useViewerZoomPan({
  keyboardShortcutsDisabled = false,
  onSwipeNext,
  onSwipePrevious,
  onLiveViewChange,
}: UseViewerZoomPanOptions) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const naturalRef = useRef<ViewerNaturalSize>({ w: 0, h: 0 });
  const fitScaleRef = useRef(0);
  const viewRef = useRef<ViewerViewState>({ scale: 1, x: 0, y: 0 });
  const oneToOneRef = useRef(false);
  const swipeCooldownRef = useRef(0);
  const panSessionRef = useRef(0);
  const viewportMetricsRef = useRef<CachedViewportMetrics | null>(null);
  const onLiveViewChangeRef = useRef(onLiveViewChange);
  useLayoutEffect(() => {
    onLiveViewChangeRef.current = onLiveViewChange;
  }, [onLiveViewChange]);
  const scheduledViewRafRef = useRef<number | null>(null);
  const hasPendingReactCommitRef = useRef(false);
  const wheelAnchorRef = useRef<{
    clientX: number;
    clientY: number;
    lastEventAt: number;
  } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
  } | null>(null);
  const [fitScale, setFitScale] = useState(0);
  const [natural, setNatural] = useState<ViewerNaturalSize>({ w: 0, h: 0 });
  const [view, setView] = useState<ViewerViewState>({ scale: 1, x: 0, y: 0 });

  const refreshViewportMetrics = useCallback(
    (forceRect = false): CachedViewportMetrics | null => {
      const viewport = viewportRef.current;
      if (!viewport) return null;
      const cached = viewportMetricsRef.current;
      if (!forceRect && cached && cached.width > 0 && cached.height > 0) {
        return cached;
      }
      const rect = viewport.getBoundingClientRect();
      const width = viewport.clientWidth || rect.width;
      const height = viewport.clientHeight || rect.height;
      const next: CachedViewportMetrics = {
        left: rect.left,
        top: rect.top,
        width,
        height,
      };
      viewportMetricsRef.current = next;
      return next;
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (scheduledViewRafRef.current !== null) {
        window.cancelAnimationFrame(scheduledViewRafRef.current);
        scheduledViewRafRef.current = null;
      }
    };
  }, []);

  const clampPan = useCallback(
    (next: ViewerViewState) => {
      const metrics = refreshViewportMetrics(false);
      const { w, h } = naturalRef.current;
      if (!metrics || metrics.width <= 0 || metrics.height <= 0 || w <= 0 || h <= 0) {
        return { ...next, x: 0, y: 0 };
      }
      const pan = clampViewerPan(
        next.x,
        next.y,
        w,
        h,
        next.scale,
        metrics.width,
        metrics.height,
      );
      return { scale: next.scale, ...pan };
    },
    [refreshViewportMetrics],
  );

  const commitView = useCallback(
    (next: ViewerViewState, highFrequency = false) => {
      const clamped = clampPan(next);
      const prev = viewRef.current;
      if (
        prev.scale === clamped.scale &&
        prev.x === clamped.x &&
        prev.y === clamped.y &&
        !hasPendingReactCommitRef.current
      ) {
        return;
      }
      viewRef.current = clamped;
      const metrics = viewportMetricsRef.current;
      if (metrics && metrics.width > 0 && metrics.height > 0) {
        onLiveViewChangeRef.current?.(clamped, {
          width: metrics.width,
          height: metrics.height,
        });
      }

      if (!highFrequency || typeof window.requestAnimationFrame !== "function") {
        if (scheduledViewRafRef.current !== null) {
          window.cancelAnimationFrame(scheduledViewRafRef.current);
          scheduledViewRafRef.current = null;
        }
        hasPendingReactCommitRef.current = false;
        setView(clamped);
        return;
      }

      // Leading-edge + rAF-trailing coalesce: commit the first event in a frame
      // immediately (zero input latency & synchronous single-event unit tests),
      // and batch any burst of 125–1000Hz sub-frame mouse/wheel events into at
      // most one React render at the end of the animation frame.
      if (scheduledViewRafRef.current === null) {
        hasPendingReactCommitRef.current = false;
        setView(clamped);
        scheduledViewRafRef.current = window.requestAnimationFrame(() => {
          scheduledViewRafRef.current = null;
          if (hasPendingReactCommitRef.current) {
            hasPendingReactCommitRef.current = false;
            setView(viewRef.current);
          }
        });
      } else {
        hasPendingReactCommitRef.current = true;
      }
    },
    [clampPan],
  );

  const flushPendingReactView = useCallback(() => {
    if (scheduledViewRafRef.current !== null) {
      window.cancelAnimationFrame(scheduledViewRafRef.current);
      scheduledViewRafRef.current = null;
    }
    if (hasPendingReactCommitRef.current) {
      hasPendingReactCommitRef.current = false;
      setView(viewRef.current);
    }
  }, []);

  const measureAndFit = useCallback(
    (mode: "reset" | "preserve", nextNatural: ViewerNaturalSize) => {
      const metrics = refreshViewportMetrics(true);
      if (
        !metrics ||
        metrics.width <= 0 ||
        metrics.height <= 0 ||
        nextNatural.w <= 0 ||
        nextNatural.h <= 0
      ) {
        return false;
      }
      naturalRef.current = nextNatural;
      setNatural(nextNatural);
      const nextFit = fitContainScale(
        nextNatural.w,
        nextNatural.h,
        metrics.width,
        metrics.height,
      );
      if (nextFit <= 0) return false;
      const previousFit = fitScaleRef.current || nextFit;
      fitScaleRef.current = nextFit;
      setFitScale(nextFit);
      if (oneToOneRef.current) {
        commitView({ scale: 1, x: 0, y: 0 });
      } else if (mode === "reset") {
        commitView({ scale: nextFit, x: 0, y: 0 });
      } else {
        const ratio = viewRef.current.scale / previousFit;
        commitView({
          scale: clampViewerScale(nextFit * ratio),
          x: viewRef.current.x,
          y: viewRef.current.y,
        });
      }
      return true;
    },
    [commitView, refreshViewportMetrics],
  );

  const fitToWindow = useCallback(() => {
    oneToOneRef.current = false;
    const metrics = refreshViewportMetrics(true);
    const { w, h } = naturalRef.current;
    if (!metrics || metrics.width <= 0 || metrics.height <= 0 || w <= 0 || h <= 0) {
      return;
    }
    const nextFit = fitContainScale(w, h, metrics.width, metrics.height);
    if (nextFit <= 0) return;
    fitScaleRef.current = nextFit;
    setFitScale(nextFit);
    commitView({ scale: nextFit, x: 0, y: 0 });
  }, [commitView, refreshViewportMetrics]);

  const zoomToOneToOne = useCallback(() => {
    oneToOneRef.current = true;
    refreshViewportMetrics(true);
    commitView({ scale: 1, x: 0, y: 0 });
  }, [commitView, refreshViewportMetrics]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      refreshViewportMetrics(true);
      const { w, h } = naturalRef.current;
      if (w <= 0 || h <= 0) return;
      const mode = isAtFitScale(viewRef.current.scale, fitScaleRef.current)
        ? "reset"
        : "preserve";
      measureAndFit(mode, { w, h });
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [measureAndFit, refreshViewportMetrics]);

  const zoomAtInternal = useCallback(
    (
      clientX: number,
      clientY: number,
      nextScale: number,
      highFrequency: boolean,
      forceBoundsRefresh: boolean,
    ) => {
      const bounds = refreshViewportMetrics(forceBoundsRefresh);
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
      oneToOneRef.current = false;
      const current = viewRef.current;
      const scale = clampViewerScale(nextScale);
      const pointerX = clientX - bounds.left - bounds.width / 2;
      const pointerY = clientY - bounds.top - bounds.height / 2;
      const ratio = scale / current.scale;
      commitView(
        {
          scale,
          x: pointerX - (pointerX - current.x) * ratio,
          y: pointerY - (pointerY - current.y) * ratio,
        },
        highFrequency,
      );
    },
    [commitView, refreshViewportMetrics],
  );

  const zoomAt = useCallback(
    (clientX: number, clientY: number, nextScale: number) => {
      zoomAtInternal(clientX, clientY, nextScale, false, true);
    },
    [zoomAtInternal],
  );

  // Cmd/Ctrl+=|-|0: zoom at viewport center; 0 = fit (Serpent-46i9).
  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const platform = isMacPlatform(navigator.userAgent) ? "mac" : "windows";
    const applyZoomAction = (action: GlobalZoomAction) => {
      if (action === "reset") {
        fitToWindow();
        return;
      }
      const bounds = refreshViewportMetrics(true);
      if (!bounds) return;
      zoomAt(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
        nextKeyboardZoomScale(viewRef.current.scale, action),
      );
    };
    const onShortcutInput = (
      input: ShortcutEventLike,
      event: KeyboardEvent | MouseEvent,
    ) => {
      if (shouldIgnoreGlobalZoomShortcut(event.target)) return;
      const action = matchGlobalZoomShortcut(input, platform);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      applyZoomAction(action);
    };
    const onMenuZoom = (event: Event) => {
      if (shouldIgnoreGlobalZoomShortcut(document.activeElement)) return;
      const action = (event as CustomEvent<GlobalZoomAction>).detail;
      if (action === "in" || action === "out" || action === "reset") {
        applyZoomAction(action);
      }
    };
    const removeShortcutInputs = listenForShortcutInputs(
      window,
      onShortcutInput,
      true,
    );
    window.addEventListener(GLOBAL_ZOOM_MENU_ACTION_EVENT, onMenuZoom);
    return () => {
      removeShortcutInputs();
      window.removeEventListener(GLOBAL_ZOOM_MENU_ACTION_EVENT, onMenuZoom);
    };
  }, [fitToWindow, keyboardShortcutsDisabled, refreshViewportMetrics, zoomAt]);

  // Wheel: mouse wheel zooms at the pointer; trackpad two-finger scroll
  // pans; pinch (ctrlKey) zooms; at-fit horizontal flick → prev/next
  // (fallback when OS/Electron three-finger swipe is unavailable).
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const prevAnchor = wheelAnchorRef.current;
      const now = Date.now();
      const isNewGesture = !prevAnchor || now - prevAnchor.lastEventAt > 400;
      const metrics = refreshViewportMetrics(isNewGesture);
      const vpW = metrics?.width || viewport.clientWidth;
      const vpH = metrics?.height || viewport.clientHeight;

      const deltaX =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? event.deltaX * 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? event.deltaX * vpW
            : event.deltaX;
      const deltaY =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? event.deltaY * 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? event.deltaY * vpH
            : event.deltaY;

      const wheelDeltaY = (event as WheelEvent & { wheelDeltaY?: number })
        .wheelDeltaY;
      const lockedToPan =
        !event.ctrlKey &&
        !event.metaKey &&
        event.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
        now - panSessionRef.current <= 200;
      const intent = lockedToPan
        ? "pan"
        : classifyViewerWheel({
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            deltaX: event.deltaX,
            deltaY: event.deltaY,
            deltaMode: event.deltaMode,
            ...(typeof wheelDeltaY === "number" ? { wheelDeltaY } : {}),
          });

      if (intent === "zoom") {
        panSessionRef.current = 0;
        if (deltaY === 0) return;
        // The zoom center is frozen at the gesture-start pointer position
        // (Serpent-yo0n): mid-gesture pointer drift must not move it.
        const anchor = resolveWheelGestureAnchor(
          prevAnchor,
          event.clientX,
          event.clientY,
          now,
        );
        wheelAnchorRef.current = anchor;
        zoomAtInternal(
          anchor.clientX,
          anchor.clientY,
          viewRef.current.scale * Math.exp(-deltaY * 0.002),
          true,
          false,
        );
        return;
      }
      panSessionRef.current = now;

      const atFit = isAtFitScale(viewRef.current.scale, fitScaleRef.current);
      const horizontalFlick =
        Math.abs(deltaX) >= 28 &&
        isPrimarilyHorizontalWheel({ deltaX, deltaY });
      if (atFit && horizontalFlick) {
        if (now - swipeCooldownRef.current > 350) {
          swipeCooldownRef.current = now;
          // deltaX > 0 → content moves right → previous; < 0 → next.
          if (deltaX > 0) onSwipePrevious?.();
          else onSwipeNext?.();
        }
        return;
      }

      const current = viewRef.current;
      commitView(
        {
          ...current,
          x: current.x - deltaX,
          y: current.y - deltaY,
        },
        true,
      );
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [
    commitView,
    onSwipeNext,
    onSwipePrevious,
    refreshViewportMetrics,
    zoomAtInternal,
  ]);

  // Mouse pan is driven from mousedown, not pointerdown. Chromium/Electron
  // often omits pointer events for the middle button (or setPointerCapture
  // throws), then starts autoscroll unless mousedown is cancelled in capture.
  // Left-button pan uses this same mouse path so the two buttons stay aligned.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    let draggingButton: number | null = null;
    const onMove = (event: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag || draggingButton === null) return;
      commitView(
        {
          ...viewRef.current,
          x: drag.x + event.clientX - drag.startX,
          y: drag.y + event.clientY - drag.startY,
        },
        true,
      );
    };
    const stopDrag = () => {
      draggingButton = null;
      dragRef.current = null;
      delete viewport.dataset.panning;
      flushPendingReactView();
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    const onUp = (event: MouseEvent) => {
      if (draggingButton === null || event.button !== draggingButton) return;
      stopDrag();
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!isViewerPanPointerButton(event.button)) return;
      // Touch/pen already started via pointer handlers.
      if (dragRef.current) return;
      event.preventDefault();
      refreshViewportMetrics(true);
      draggingButton = event.button;
      dragRef.current = {
        pointerId: event.button,
        startX: event.clientX,
        startY: event.clientY,
        x: viewRef.current.x,
        y: viewRef.current.y,
      };
      viewport.dataset.panning = "true";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    };
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 1) event.preventDefault();
    };

    viewport.addEventListener("mousedown", onMouseDown, true);
    viewport.addEventListener("auxclick", onAuxClick, true);
    return () => {
      viewport.removeEventListener("mousedown", onMouseDown, true);
      viewport.removeEventListener("auxclick", onAuxClick, true);
      stopDrag();
    };
  }, [commitView, flushPendingReactView, refreshViewportMetrics]);

  const viewportPointerHandlers = {
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      // Mouse buttons (incl. middle) go through mousedown above.
      if (event.pointerType === "mouse") return;
      if (event.button !== 0) return;
      event.preventDefault();
      refreshViewportMetrics(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Capture is optional; window-level mouse fallback still pans.
      }
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        x: viewRef.current.x,
        y: viewRef.current.y,
      };
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse") return;
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      commitView(
        {
          ...viewRef.current,
          x: drag.x + event.clientX - drag.startX,
          y: drag.y + event.clientY - drag.startY,
        },
        true,
      );
    },
    onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse") return;
      if (dragRef.current?.pointerId === event.pointerId) {
        dragRef.current = null;
        flushPendingReactView();
      }
    },
    onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "mouse") return;
      if (dragRef.current?.pointerId === event.pointerId) {
        dragRef.current = null;
        flushPendingReactView();
      }
    },
  } as const;

  return {
    fitScale,
    fitToWindow,
    zoomToOneToOne,
    measureAndFit,
    natural,
    view,
    viewRef,
    viewportMetricsRef,
    viewportPointerHandlers,
    viewportRef,
    zoomAt,
  };
}

export type UseViewerZoomPanApi = ReturnType<typeof useViewerZoomPan>;
