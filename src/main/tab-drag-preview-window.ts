import { app, BrowserWindow } from "electron";

export interface TabDragPreviewState {
  readonly sourceWindowId: number;
  readonly screenX: number;
  readonly screenY: number;
  readonly title: string;
  readonly icon: string;
  readonly hintText: string;
  readonly theme: "light" | "dark";
}

export interface TabDragPreviewOverlay {
  showOrMove(state: TabDragPreviewState): void;
  hide(sourceWindowId?: number): void;
  destroy(): void;
}

const CARD_WIDTH = 228;
const PADDING_X = 16;
const PADDING_TOP = 12;
const PADDING_BOTTOM = 24;
const OVERLAY_WIDTH = CARD_WIDTH + PADDING_X * 2;
const OVERLAY_HEIGHT = 94 + PADDING_TOP + PADDING_BOTTOM;
const CURSOR_OFFSET_X = 72;
const CURSOR_OFFSET_Y = 18;

const PREVIEW_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  :root {
    color-scheme: dark;
    --preview-border: color-mix(in srgb, #5b8def 46%, rgba(255, 255, 255, 0.16));
    --preview-surface: rgba(31, 34, 40, 0.92);
    --preview-header: rgba(23, 25, 30, 0.82);
    --preview-divider: rgba(255, 255, 255, 0.08);
    --preview-pill: #232730;
    --preview-text: #eef1f7;
    --preview-secondary: #a2abbc;
    --preview-shadow: 0 14px 30px rgba(0, 0, 0, 0.36);
  }
  :root[data-theme="light"] {
    color-scheme: light;
    --preview-border: color-mix(in srgb, #3b82f6 42%, rgba(15, 23, 42, 0.14));
    --preview-surface: rgba(255, 255, 255, 0.94);
    --preview-header: rgba(241, 244, 249, 0.9);
    --preview-divider: rgba(15, 23, 42, 0.08);
    --preview-pill: #ffffff;
    --preview-text: #151922;
    --preview-secondary: #5c6576;
    --preview-shadow: 0 14px 28px rgba(15, 23, 42, 0.18);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: transparent;
    font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei UI", -apple-system, BlinkMacSystemFont, sans-serif;
    user-select: none;
    pointer-events: none;
  }
  .stage {
    padding: ${PADDING_TOP}px ${PADDING_X}px ${PADDING_BOTTOM}px;
  }
  .card {
    width: ${CARD_WIDTH}px;
    border-radius: 10px;
    border: 1px solid var(--preview-border);
    background: var(--preview-surface);
    box-shadow: var(--preview-shadow);
    overflow: hidden;
  }
  .header {
    display: flex;
    align-items: center;
    padding: 6px 8px 0;
    background: var(--preview-header);
    border-bottom: 1px solid var(--preview-divider);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    height: 26px;
    padding: 0 10px;
    border-radius: 7px 7px 0 0;
    background: var(--preview-pill);
    color: var(--preview-text);
    font-size: 12px;
    font-weight: 560;
  }
  .icon {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    color: currentColor;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 52px;
    padding: 10px 12px;
    color: var(--preview-secondary);
    font-size: 11.5px;
    text-align: center;
    line-height: 1.4;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="card">
      <div class="header">
        <div class="pill">
          <svg id="icon" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"></svg>
          <span id="title" class="title"></span>
        </div>
      </div>
      <div class="body"><span id="hint"></span></div>
    </div>
  </div>
<script>
  const ICON_PATHS = {
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
    home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline>',
    tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>',
    file: '<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><polyline points="13 2 13 9 20 9"></polyline>'
  };
  window.__setTabPreviewState = function(payload) {
    document.documentElement.dataset.theme = payload.theme === 'light' ? 'light' : 'dark';
    document.getElementById('title').textContent = payload.title || '';
    document.getElementById('hint').textContent = payload.hintText || '';
    const iconName = payload.icon || 'folder';
    const key = iconName.includes('folder') ? 'folder' : (ICON_PATHS[iconName] ? iconName : 'file');
    document.getElementById('icon').innerHTML = ICON_PATHS[key];
  };
</script>
</body>
</html>`;

export function createTabDragPreviewOverlay(): TabDragPreviewOverlay {
  if (process.env.SERPENT_E2E === "1") {
    return {
      showOrMove() {},
      hide() {},
      destroy() {},
    };
  }

  let overlayWindow: BrowserWindow | null = null;
  let isReady = false;
  let destroyed = false;
  let activeSourceWindowId: number | null = null;
  let pendingContentKey = "";
  let appliedContentKey = "";
  let pendingPayload: {
    title: string;
    icon: string;
    hintText: string;
    theme: "light" | "dark";
  } | null = null;

  function ensureWindow(): BrowserWindow | null {
    if (destroyed || !app.isReady()) return null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      return overlayWindow;
    }

    isReady = false;
    appliedContentKey = "";
    const win = new BrowserWindow({
      width: OVERLAY_WIDTH,
      height: OVERLAY_HEIGHT,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.setIgnoreMouseEvents(true);
    try {
      win.setAlwaysOnTop(true, "screen-saver");
    } catch {
      win.setAlwaysOnTop(true);
    }

    win.webContents.once("did-finish-load", () => {
      if (win.isDestroyed()) return;
      isReady = true;
      if (pendingPayload) {
        flushContent(win, pendingPayload, pendingContentKey);
      }
      if (activeSourceWindowId !== null && !win.isVisible()) {
        win.showInactive();
      }
    });

    win.on("closed", () => {
      if (overlayWindow === win) {
        overlayWindow = null;
        isReady = false;
        appliedContentKey = "";
      }
    });

    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(PREVIEW_HTML)}`,
    );
    overlayWindow = win;
    return win;
  }

  function flushContent(
    win: BrowserWindow,
    payload: {
      title: string;
      icon: string;
      hintText: string;
      theme: "light" | "dark";
    },
    contentKey: string,
  ): void {
    if (!isReady || win.isDestroyed()) return;
    if (contentKey === appliedContentKey) return;
    appliedContentKey = contentKey;
    const serialized = JSON.stringify(payload);
    void win.webContents
      .executeJavaScript(
        `window.__setTabPreviewState && window.__setTabPreviewState(${serialized});`,
        false,
      )
      .catch(() => {});
  }

  return {
    showOrMove(state: TabDragPreviewState): void {
      const win = ensureWindow();
      if (!win || win.isDestroyed()) return;

      activeSourceWindowId = state.sourceWindowId;
      const payload = {
        title: state.title.slice(0, 200),
        icon: state.icon.slice(0, 64),
        hintText: state.hintText.slice(0, 200),
        theme: state.theme,
      };
      const contentKey = `${payload.theme}\n${payload.icon}\n${payload.title}\n${payload.hintText}`;
      pendingPayload = payload;
      pendingContentKey = contentKey;

      const x = Math.round(state.screenX - CURSOR_OFFSET_X - PADDING_X);
      const y = Math.round(state.screenY - CURSOR_OFFSET_Y - PADDING_TOP);
      win.setBounds({
        x,
        y,
        width: OVERLAY_WIDTH,
        height: OVERLAY_HEIGHT,
      });

      if (isReady) {
        flushContent(win, payload, contentKey);
        if (!win.isVisible()) {
          win.showInactive();
        }
      }
    },

    hide(sourceWindowId?: number): void {
      if (
        sourceWindowId !== undefined &&
        activeSourceWindowId !== null &&
        activeSourceWindowId !== sourceWindowId
      ) {
        return;
      }
      activeSourceWindowId = null;
      if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) {
        overlayWindow.hide();
      }
    },

    destroy(): void {
      destroyed = true;
      activeSourceWindowId = null;
      pendingPayload = null;
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.destroy();
      }
      overlayWindow = null;
      isReady = false;
      appliedContentKey = "";
    },
  };
}
