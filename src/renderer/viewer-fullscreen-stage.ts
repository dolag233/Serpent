export const VIEWER_FULLSCREEN_STAGE_ATTR = "data-viewer-fullscreen-stage";
export const VIEWER_FULLSCREEN_STAGED_CLASS = "is-fullscreen-staged";

const EXIT_SETTLE_TIMEOUT_MS = 180;

export interface ViewerFullscreenStageController {
  /** Prepares surrounding chrome and expands viewer only once OS resize arrives or `:fullscreen` activates. */
  enter(root: HTMLElement): void;
  /** Reconciles DOM stage state on `fullscreenchange`; holds exit stage until window resize settles. */
  syncFullscreenChange(
    root: HTMLElement | null,
    fullscreenElement: Element | null,
  ): boolean;
  /** Immediately tears down any active stage classes, attributes, and pending transition listeners. */
  clear(root: HTMLElement | null): void;
}

/**
 * Coordinates viewer fullscreen CSS staging before `requestFullscreen()` and
 * after `exitFullscreen()`. Keeping the viewer box un-stretched until the OS
 * window resize event (or `:fullscreen`) prevents a double-jump resize
 * (`windowed viewer -> windowed full -> monitor full`) on Windows Electron.
 */
export function createViewerFullscreenStageController(): ViewerFullscreenStageController {
  let staged = false;
  let preEnterSize: { width: number; height: number } | null = null;
  let cleanupTransition: (() => void) | null = null;

  const cancelPendingTransition = () => {
    if (!cleanupTransition) return;
    const cancel = cleanupTransition;
    cleanupTransition = null;
    cancel();
  };

  const applyClear = (root: HTMLElement | null) => {
    cancelPendingTransition();
    staged = false;
    preEnterSize = null;
    root?.classList.remove(VIEWER_FULLSCREEN_STAGED_CLASS);
    document.documentElement.removeAttribute(VIEWER_FULLSCREEN_STAGE_ATTR);
  };

  return {
    enter(root: HTMLElement) {
      cancelPendingTransition();
      if (!staged) {
        preEnterSize = {
          width: window.innerWidth,
          height: window.innerHeight,
        };
      }
      staged = true;
      // Hide surrounding chrome immediately while waiting on the OS resize,
      // then promote `.is-fullscreen-staged` synchronously in the resize tick
      // so the picture jumps straight to full screen without an intermediate size.
      document.documentElement.setAttribute(
        VIEWER_FULLSCREEN_STAGE_ATTR,
        "entering",
      );

      const onEnterResize = () => {
        if (!staged || !preEnterSize) return;
        if (
          window.innerWidth === preEnterSize.width
          && window.innerHeight === preEnterSize.height
        ) {
          return;
        }
        window.removeEventListener("resize", onEnterResize);
        root.classList.add(VIEWER_FULLSCREEN_STAGED_CLASS);
        document.documentElement.setAttribute(
          VIEWER_FULLSCREEN_STAGE_ATTR,
          "active",
        );
      };

      window.addEventListener("resize", onEnterResize);
      cleanupTransition = () => {
        window.removeEventListener("resize", onEnterResize);
      };
    },

    syncFullscreenChange(
      root: HTMLElement | null,
      fullscreenElement: Element | null,
    ): boolean {
      if (root !== null && fullscreenElement === root) {
        cancelPendingTransition();
        staged = true;
        root.classList.add(VIEWER_FULLSCREEN_STAGED_CLASS);
        document.documentElement.setAttribute(
          VIEWER_FULLSCREEN_STAGE_ATTR,
          "active",
        );
        return true;
      }

      if (!staged) {
        return false;
      }

      const needsWindowRestore =
        preEnterSize !== null
        && (window.innerWidth !== preEnterSize.width
          || window.innerHeight !== preEnterSize.height);

      if (!needsWindowRestore) {
        applyClear(root);
        return false;
      }

      cancelPendingTransition();
      root?.classList.add(VIEWER_FULLSCREEN_STAGED_CLASS);
      document.documentElement.setAttribute(
        VIEWER_FULLSCREEN_STAGE_ATTR,
        "exiting",
      );

      const finish = () => applyClear(root);
      const onExitResize = () => {
        if (!preEnterSize) {
          finish();
          return;
        }
        if (
          window.innerWidth === preEnterSize.width
          && window.innerHeight === preEnterSize.height
        ) {
          finish();
        }
      };
      const timeoutId = window.setTimeout(finish, EXIT_SETTLE_TIMEOUT_MS);
      window.addEventListener("resize", onExitResize);

      cleanupTransition = () => {
        window.clearTimeout(timeoutId);
        window.removeEventListener("resize", onExitResize);
      };
      return false;
    },

    clear(root: HTMLElement | null) {
      applyClear(root);
    },
  };
}
