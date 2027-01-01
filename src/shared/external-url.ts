import { z } from 'zod';

import type { AssetSummary } from './asset-types';
import type { DesktopWorkspaceControlPayload, PluginOpenViewLocation } from './desktop-user-state';
import type { DesktopUserState } from './desktop-user-state';
import type { ShowEditContextMenuResult } from './edit-context-menu';
import type {
  ViewerShortcutScope,
  ViewerVideoShortcutAction,
} from './viewer-video-shortcuts';
import type { BrowseKeyboardAction } from './browse-keyboard-shortcuts';
import type {
  WindowControlAction,
  WindowControlResult,
} from './window-controls';
import type {
  WindowEdgeResizeResult,
  WindowGetBoundsResult,
  WindowResizeEdge,
  WindowSetBoundsResult,
} from './window-edge-resize';
import type { AppLogAutomationCorrelationId, ReadAppLogResult } from './app-log';
import type {
  PluginInputCapturePublishPayload,
  PluginInputCaptureRendererSession,
} from './plugin-input-capture-renderer';
import type { ShellNotifyPayload } from './shell-notify';
import type { CommandCompletedPayload } from './command-completed';
import type {
  CriticalConfirmationDecision,
  CriticalConfirmationPrompt,
} from './critical-confirmation';
import type {
  McpScriptApprovalDecision,
  McpScriptApprovalPrompt,
} from './mcp-script-approval';
import type {
  ApplicationMenuCommand,
  ApplicationMenuCommandEvent,
} from './application-menu';
import type {
  CrossWindowTabDockIncomingEvent,
  CrossWindowTabDragHoverEvent,
  CrossWindowTabDragUpdate,
  CrossWindowTabDropRequest,
  CrossWindowTabDropResult,
  OpenInNewWindowRequest,
  ProcessAssetDragBroadcast,
  WindowBootstrapState,
  WindowLayoutSnapshot,
} from './multi-window';

/**
 * 「在系统浏览器中打开外部链接」的共享规则与类型。
 *
 * 口径与检查器「源链接 (URL)」保存校验一致：仅允许不含账号密码的
 * HTTP(S) 完整链接。渲染进程用它决定跳转按钮的可用态，主进程用它在
 * shell.openExternal 之前做最后一道防线（Renderer 不可信）。
 *
 * IPC 结果用公开错误码回传，避免把 unauthorized / malformed / rejected /
 * shell failure 压成 boolean；日志侧只记 code，不写敏感 URL。
 */

const OPENABLE_PROTOCOLS = new Set(['http:', 'https:']);

export function toOpenableExternalUrl(raw: string): string | null {
  if (raw === '' || raw !== raw.trim()) return null;
  try {
    const parsed = new URL(raw);
    if (!OPENABLE_PROTOCOLS.has(parsed.protocol)) return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const openExternalUrlRequestSchema = z.object({
  url: z.string().min(1).max(2048),
});

export function parseOpenExternalUrlRequest(input: unknown): { url: string } | null {
  const parsed = openExternalUrlRequestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export const OPEN_EXTERNAL_URL_ERROR_CODES = [
  'unauthorized_sender',
  'malformed_request',
  'rejected_url',
  'shell_failure',
] as const;

export type OpenExternalUrlErrorCode = (typeof OPEN_EXTERNAL_URL_ERROR_CODES)[number];

export type OpenExternalUrlResult =
  | { ok: true }
  | { ok: false; code: OpenExternalUrlErrorCode };

const openExternalUrlResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: z.enum(OPEN_EXTERNAL_URL_ERROR_CODES),
  }),
]);

export function parseOpenExternalUrlResult(input: unknown): OpenExternalUrlResult {
  const parsed = openExternalUrlResultSchema.safeParse(input);
  if (parsed.success) return parsed.data;
  // 旧 boolean 桥或损坏响应：不得当成成功。
  if (input === true) return { ok: true };
  if (input === false) return { ok: false, code: 'shell_failure' };
  return { ok: false, code: 'shell_failure' };
}

/**
 * 主进程在调用 shell.openExternal 之前的纯校验。
 * 不含 sender 授权与 shell 调用，便于单测覆盖失败路径。
 */
export function resolveOpenExternalUrlTarget(
  input: unknown,
): { ok: true; url: string } | { ok: false; code: 'malformed_request' | 'rejected_url' } {
  const request = parseOpenExternalUrlRequest(input);
  if (!request) return { ok: false, code: 'malformed_request' };
  const url = toOpenableExternalUrl(request.url);
  if (!url) return { ok: false, code: 'rejected_url' };
  return { ok: true, url };
}

export type ShellSwipeDirection = 'left' | 'right' | 'up' | 'down';

export type RevealAppLogResult =
  | { ok: true }
  | { ok: false; code: 'unauthorized_sender' | 'log_missing' | 'shell_failure' };

export interface SerpentShellApi {
  /** 打开外部 HTTP(S) 链接；失败时返回公开错误码（不含 URL）。 */
  openExternalUrl(url: string): Promise<OpenExternalUrlResult>;
  /**
   * Reveal the main-process log file in the OS file manager (Serpent-iokf).
   * Does not expose the path string to the renderer.
   */
  revealAppLog(): Promise<RevealAppLogResult>;
  /**
   * Read recent, already-redacted entries from the Main-owned app log. An
   * optional Automation Execution/log ID narrows diagnostics to one run.
   */
  readAppLog(automationCorrelationId?: AppLogAutomationCorrelationId): Promise<ReadAppLogResult>;
  /**
   * Sync the effective UI locale to Main for native file dialogs (Serpent-bwb).
   * Only `zh-CN` | `en` are accepted; malformed payloads are dropped in Main.
   */
  setAppLocale(locale: 'zh-CN' | 'en'): void;
  /**
   * 在文本输入控件上弹出平台原生编辑菜单（撤销/剪切/复制/粘贴/删除/全选）。
   * 仅传屏幕坐标；菜单项启用态由 Main 侧 Electron role 根据焦点控件计算。
   */
  showEditContextMenu(point: {
    x: number;
    y: number;
  }): Promise<ShowEditContextMenuResult>;
  /**
   * Windows frameless caption actions (Serpent-znex).
   * minimize / maximize-toggle / fullscreen-toggle / close / get-state /
   * steal-focus.
   */
  windowControl(action: WindowControlAction): Promise<WindowControlResult>;
  /**
   * Linux frameless: begin WM edge resize (`_NET_WM_MOVERESIZE`) or signal
   * that the renderer should drive setBounds as a fallback.
   */
  beginWindowEdgeResize(edge: WindowResizeEdge): Promise<WindowEdgeResizeResult>;
  /** Linux frameless: read BrowserWindow bounds for edge-resize fallback. */
  getWindowBounds(): Promise<WindowGetBoundsResult>;
  /** Linux frameless: apply edge-resize delta via setBounds. */
  setWindowBoundsFromEdgeDelta(input: {
    edge: WindowResizeEdge;
    startBounds: { x: number; y: number; width: number; height: number };
    dx: number;
    dy: number;
  }): Promise<WindowSetBoundsResult>;
  /** True when the shell needs client-drawn window edge resize hit targets. */
  needsClientWindowEdgeResize(): boolean;
  /** Windows maximize/restore state pushes (Serpent-znex). */
  onWindowMaximizedChanged(
    listener: (maximized: boolean) => void,
  ): () => void;
  /** macOS 触控板三指轻扫（Electron webContents swipe）。 */
  onSwipe(listener: (direction: ShellSwipeDirection) => void): () => void;
  /** BrowserWindow 聚焦态（Serpent-oy07）；macOS 原生红绿灯失焦变灰由系统负责。 */
  onWindowFocusChanged(listener: (focused: boolean) => void): () => void;
  /** macOS Edit 菜单反选（Serpent-te8p）；与 ⌘I / Ctrl+I 等价。 */
  onInvertSelection(listener: () => void): () => void;
  /** Main → Renderer: script/MCP/plugin toast or blocking dialog (`ui.notify`). */
  onShellNotify(listener: (payload: ShellNotifyPayload) => void): () => void;
  /** Main → Renderer: reveal/select an asset (and optionally open viewer) requested by a plugin. */
  onRevealAsset(listener: (payload: { libraryId: string; asset: AssetSummary; openViewer: boolean }) => void): () => void;
  /** Main → Renderer: switch to a plugin sidebar view requested by a plugin. */
  onOpenPluginView(listener: (payload: { contributionId: string; target?: string; location?: PluginOpenViewLocation }) => void): () => void;
  onWorkspaceControl?(listener: (payload: DesktopWorkspaceControlPayload) => void): () => void;
  /** Main → Renderer: a successful automation (MCP) write command finished
   * (Serpent-fmbr). The renderer shows the same toast as the manual
   * operation — not a separate MCP notification. */
  onCommandCompleted(listener: (payload: CommandCompletedPayload) => void): () => void;
  /** macOS Edit 菜单「复制」（Serpent-166q）。有选中资产时复制文件到系统剪贴板；
   * 否则回退为原生文本复制。
   */
  onCopySelection(listener: () => void): () => void;
  /** Main → Renderer: route a native application-menu command. */
  onApplicationMenuCommand(
    listener: (event: ApplicationMenuCommandEvent) => void,
  ): () => void;
  /** Renderer → Main: sync a native menu item's enabled state (Serpent-q0b1,
   * e.g. business undo is only enabled while an undoable operation exists). */
  setApplicationMenuCommandEnabled(
    command: ApplicationMenuCommand,
    enabled: boolean,
  ): void;
  /** Renderer → Main: sync a native menu item's current label. */
  setApplicationMenuCommandLabel(
    command: ApplicationMenuCommand,
    label: string,
  ): void;
  /** Persist whether linked-folder browse includes missing source files. */
  setShowMissingLinkedFiles(show: boolean): Promise<void>;
  /** 请求 Main 对当前 webContents 执行原生 copy（文本框 ⌘C）。 */
  nativeEditCopy(): Promise<void>;
  nativeEditCommand(command: "cut" | "paste" | "select-all"): Promise<void>;
  /**
   * Enable Main `before-input-event` capture for video D/F/X/C (VIEWER-018).
   * Required on Windows when IME swallows unmodified letter keydowns.
   */
  setViewerVideoShortcutsActive(active: boolean, scope?: ViewerShortcutScope): void;
  /** Main-forwarded video letter shortcuts (frame / rate). */
  onViewerVideoShortcut(
    listener: (action: ViewerVideoShortcutAction) => void,
  ): () => void;
  /** Enable Escape forwarding when focus is inside an embedded viewer frame. */
  setViewerEscapeHandlingActive(active: boolean): void;
  /** Main → Renderer: an embedded document left Escape unhandled. */
  onViewerEscapeRequest(listener: () => void): () => void;
  /** Main → Renderer: active plugin input capture sessions for fan-in gating. */
  onInputCaptureSessions(
    listener: (sessions: PluginInputCaptureRendererSession[]) => void,
  ): () => void;
  /** Renderer → Main: DOM input capture fan-in. */
  publishInputCaptureEvent(payload: PluginInputCapturePublishPayload): void;
  /** Renderer → Main: pause capture while Host modals are open. */
  setInputCaptureSystemModalActive(active: boolean): void;
  /**
   * Windows hidden F2 / Delete accelerators (Serpent-g8u9). Disable while an
   * input, dialog, or preview owns those keys.
   */
  setBrowseShortcutAcceleratorsEnabled?(enabled: boolean): void;
  setApplicationShortcutAcceleratorsEnabled?(enabled: boolean): void;
  /** Main-forwarded browse F2 / Delete / Shift+Delete. */
  onBrowseShortcut?(
    listener: (
      action: BrowseKeyboardAction,
      chord?: {
        readonly key: string;
        readonly code?: string;
        readonly ctrlKey?: boolean;
        readonly metaKey?: boolean;
        readonly altKey?: boolean;
        readonly shiftKey?: boolean;
      },
    ) => void,
  ): () => void;
  /** Main → renderer: themed critical confirmation inside the app window. */
  onCriticalConfirmationPrompt(
    listener: (payload: CriticalConfirmationPrompt) => void,
  ): () => void;
  /** Renderer → Main: decision for the in-app critical confirmation. */
  respondCriticalConfirmation(
    requestId: string,
    decision: CriticalConfirmationDecision,
  ): Promise<boolean>;
  /** Main → renderer: approve or deny an MCP client's script execution request. */
  onMcpScriptApprovalPrompt(
    listener: (payload: McpScriptApprovalPrompt) => void,
  ): () => void;
  /** Renderer → Main: decision for the MCP script approval dialog. */
  respondMcpScriptApproval(
    requestId: string,
    decision: McpScriptApprovalDecision,
  ): Promise<boolean>;
  /** Renderer → Main: sync sanitized live desktop workspace and selection state. */
  syncDesktopState?(state: DesktopUserState): void;
  /** Write a PNG/image data URL to the OS clipboard (plugin render/copy fallback). */
  writeClipboardImageDataUrl?(dataUrl: string): Promise<boolean>;
  /** Write plain text to the OS clipboard (e.g. plugin internal clipboard token). */
  canPasteIntoLibrary?(): Promise<boolean>;
  writeClipboardText?(text: string): Promise<boolean>;
  /** Push event when the window's Always-on-Top pin state changes. */
  onWindowAlwaysOnTopChanged?(listener: (alwaysOnTop: boolean) => void): () => void;
  /** Read initial bootstrap identity, layout, or transferred tab for this window. */
  getWindowBootstrap?(): Promise<WindowBootstrapState | null>;
  /** Acknowledge that initial transferred tab or initial location bootstrap has been hydrated. */
  ackWindowBootstrap?(): void;
  /** Fired when this secondary window is promoted to primary after the previous primary closed. */
  onWindowPrimaryPromoted?(listener: (isPrimary: boolean) => void): () => void;
  /** Fired whenever the total open workspace window count changes. */
  onWindowCountChanged?(listener: (windowCount: number) => void): () => void;
  /** Spawn a new workspace window in the same process. */
  openNewWindow?(request?: OpenInNewWindowRequest): Promise<boolean>;
  /** Sync per-window side-panel and card-size layout snapshot for multi-window persistence. */
  syncWindowLayout?(layout: WindowLayoutSnapshot): void;
  /** Dynamically update the OS-level BrowserWindow title for taskbar / Alt+Tab differentiation. */
  setWindowTitle?(title: string): void;
  /** Stream pointer coordinates during a detached tab drag for cross-window hit-testing. */
  updateCrossWindowTabDrag?(update: CrossWindowTabDragUpdate): void;
  /** Cancel an active cross-window tab drag (e.g. Escape pressed). */
  cancelCrossWindowTabDrag?(): void;
  /** Complete a cross-window tab drop (dock into hovered window, tear off new window, or move single-tab window). */
  completeCrossWindowTabDrop?(request: CrossWindowTabDropRequest): Promise<CrossWindowTabDropResult>;
  /** Target window notification when another window's dragged tab hovers over its top tab bar. */
  onCrossWindowTabDragHover?(listener: (event: CrossWindowTabDragHoverEvent) => void): () => void;
  /** Target window notification when another window drops a tab into its top tab bar. */
  onCrossWindowTabDockIncoming?(listener: (event: CrossWindowTabDockIncomingEvent) => void): () => void;
  /** Broadcast in-process managed asset drag session across all windows. */
  setProcessAssetDragState?(state: ProcessAssetDragBroadcast): void;
  /** Subscribe to in-process managed asset drag session updates from any window. */
  onProcessAssetDragState?(listener: (state: ProcessAssetDragBroadcast) => void): () => void;
  /** Report whether this window currently holds unsaved plugin/text/settings drafts. */
  setWindowHasUnsavedDrafts?(dirty: boolean, summary?: string | null): void;
  /** Fired when Main intercepts a close on a window that reported unsaved drafts. */
  onWindowCloseRequested?(listener: () => void): () => void;
  /** Confirm closing this window after the user approves saving or discarding drafts. */
  confirmWindowClose?(): void;
}
