import { ipcRenderer } from 'electron';

import type { ApplicationMenuCommand, ApplicationMenuCommandEvent } from '../../shared/application-menu';
import type { AssetSummary } from '../../shared/asset-types';
import {
  appLogAutomationCorrelationIdSchema,
  appLogFileNameSchema,
  parseAppLogEntry,
  type AppLogAutomationCorrelationId,
  type ReadAppLogResult,
} from '../../shared/app-log';
import type { BrowseKeyboardAction } from '../../shared/browse-keyboard-shortcuts';
import {
  commandCompletedPayloadSchema,
  type CommandCompletedPayload,
} from '../../shared/command-completed';
import {
  criticalConfirmationPromptSchema,
  type CriticalConfirmationDecision,
  type CriticalConfirmationPrompt,
} from '../../shared/critical-confirmation';
import {
  desktopUserStateSchema,
  desktopWorkspaceControlPayloadSchema,
  type DesktopUserState,
  type DesktopWorkspaceControlPayload,
  type PluginOpenViewLocation,
} from '../../shared/desktop-user-state';
import {
  MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL,
  MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL,
  mcpScriptApprovalPromptSchema,
  type McpScriptApprovalDecision,
  type McpScriptApprovalPrompt,
} from '../../shared/mcp-script-approval';
import { parseShowEditContextMenuResult } from '../../shared/edit-context-menu';
import {
  parseOpenExternalUrlResult,
  type RevealAppLogResult,
  type SerpentShellApi,
  type ShellSwipeDirection,
} from '../../shared/external-url';
import {
  parsePluginInputCapturePublishPayload,
  parsePluginInputCaptureSessionsPayload,
  type PluginInputCapturePublishPayload,
  type PluginInputCaptureRendererSession,
} from '../../shared/plugin-input-capture-renderer';
import {
  APPLICATION_MENU_COMMAND_CHANNEL,
  APPLICATION_MENU_ITEM_STATE_CHANNEL,
  LINKED_MISSING_VISIBILITY_CHANNEL,
  APP_LOCALE_CHANNEL,
  BROWSE_SHORTCUT_CHANNEL,
  BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL,
  APPLICATION_SHORTCUTS_ENABLED_CHANNEL,
  COMMAND_COMPLETED_CHANNEL,
  CRITICAL_CONFIRMATION_PROMPT_CHANNEL,
  CRITICAL_CONFIRMATION_RESPOND_CHANNEL,
  COPY_SELECTION_CHANNEL,
  DESKTOP_STATE_SYNC_CHANNEL,
  INVERT_SELECTION_CHANNEL,
  NATIVE_EDIT_COPY_CHANNEL,
  NATIVE_EDIT_COMMAND_CHANNEL,
  CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL,
  CLIPBOARD_CAN_PASTE_CHANNEL,
  CLIPBOARD_WRITE_TEXT_CHANNEL,
  OPEN_EXTERNAL_URL_CHANNEL,
  PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL,
  READ_APP_LOG_CHANNEL,
  REVEAL_APP_LOG_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_OPEN_PLUGIN_VIEW_CHANNEL,
  SHELL_WORKSPACE_CONTROL_CHANNEL,
  SHELL_REVEAL_ASSET_CHANNEL,
  SHELL_SWIPE_CHANNEL,
  SHOW_EDIT_CONTEXT_MENU_CHANNEL,
  VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL,
  VIEWER_VIDEO_SHORTCUT_CHANNEL,
  VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL,
  VIEWER_ESCAPE_REQUEST_CHANNEL,
  WINDOW_CONTROL_CHANNEL,
  WINDOW_EDGE_RESIZE_CHANNEL,
  WINDOW_FOCUS_CHANNEL,
  WINDOW_GET_BOUNDS_CHANNEL,
  WINDOW_ALWAYS_ON_TOP_CHANNEL,
  WINDOW_MAXIMIZED_CHANNEL,
  WINDOW_SET_BOUNDS_CHANNEL,
  MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL,
  MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL,
  MULTI_WINDOW_BOOTSTRAP_CHANNEL,
  MULTI_WINDOW_COUNT_CHANGED_CHANNEL,
  MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL,
  MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL,
  MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
  MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL,
  MULTI_WINDOW_OPEN_NEW_CHANNEL,
  MULTI_WINDOW_SET_TITLE_CHANNEL,
  MULTI_WINDOW_SYNC_LAYOUT_CHANNEL,
  MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL,
  MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL,
} from '../../shared/protocol/channels';
import { shellNotifyPayloadSchema, type ShellNotifyPayload } from '../../shared/shell-notify';
import type {
  ViewerShortcutScope,
  ViewerVideoShortcutAction,
} from '../../shared/viewer-video-shortcuts';
import {
  parseWindowAlwaysOnTopStateEvent,
  parseWindowControlResult,
  parseWindowMaximizedStateEvent,
  type WindowControlAction,
} from '../../shared/window-controls';
import {
  windowLayoutSnapshotSchema,
  type CrossWindowTabDockIncomingEvent,
  type CrossWindowTabDragHoverEvent,
  type CrossWindowTabDragUpdate,
  type CrossWindowTabDropRequest,
  type CrossWindowTabDropResult,
  type OpenInNewWindowRequest,
  type ProcessAssetDragBroadcast,
  type WindowBootstrapState,
  type WindowLayoutSnapshot,
} from '../../shared/multi-window';
import type {
  WindowEdgeResizeResult,
  WindowGetBoundsResult,
  WindowResizeEdge,
  WindowSetBoundsResult,
} from '../../shared/window-edge-resize';

export function parseRevealAppLogResult(input: unknown): RevealAppLogResult {
  if (
    typeof input === 'object' &&
    input !== null &&
    'ok' in input &&
    (input as { ok: unknown }).ok === true
  ) {
    return { ok: true };
  }
  const code =
    typeof input === 'object' &&
    input !== null &&
    'code' in input &&
    typeof (input as { code: unknown }).code === 'string'
      ? (input as { code: string }).code
      : 'shell_failure';
  if (
    code === 'unauthorized_sender' ||
    code === 'log_missing' ||
    code === 'shell_failure'
  ) {
    return { ok: false, code };
  }
  return { ok: false, code: 'shell_failure' };
}

export function parseReadAppLogResult(input: unknown): ReadAppLogResult {
  if (typeof input === 'object' && input !== null && 'ok' in input && (input as { ok: unknown }).ok === true) {
    const value = input as { entries?: unknown; fileName?: unknown };
    if (
      typeof value.fileName === 'string' &&
      appLogFileNameSchema.safeParse(value.fileName).success &&
      Array.isArray(value.entries)
    ) {
      const entries = value.entries.flatMap((entry) => {
        const parsed = parseAppLogEntry(entry);
        return parsed ? [parsed] : [];
      });
      return { ok: true, entries, fileName: value.fileName };
    }
  }
  const code =
    typeof input === 'object' && input !== null && 'code' in input && typeof (input as { code: unknown }).code === 'string'
      ? (input as { code: string }).code
      : 'read_failure';
  if (code === 'unauthorized_sender' || code === 'malformed_request' || code === 'log_missing' || code === 'read_failure') {
    return { ok: false, code };
  }
  return { ok: false, code: 'read_failure' };
}

let cachedBootstrapPromise: Promise<WindowBootstrapState | null> | null = null;

export const shell: SerpentShellApi = Object.freeze({
  async openExternalUrl(url: string) {
    const result: unknown = await ipcRenderer.invoke(OPEN_EXTERNAL_URL_CHANNEL, { url });
    return parseOpenExternalUrlResult(result);
  },
  async revealAppLog() {
    const result: unknown = await ipcRenderer.invoke(REVEAL_APP_LOG_CHANNEL);
    return parseRevealAppLogResult(result);
  },
  async readAppLog(automationCorrelationId?: AppLogAutomationCorrelationId): Promise<ReadAppLogResult> {
    const parsedCorrelationId = automationCorrelationId === undefined
      ? undefined
      : appLogAutomationCorrelationIdSchema.safeParse(automationCorrelationId);
    if (parsedCorrelationId !== undefined && !parsedCorrelationId.success) {
      return { ok: false, code: 'malformed_request' };
    }
    const result: unknown = await ipcRenderer.invoke(
      READ_APP_LOG_CHANNEL,
      parsedCorrelationId === undefined ? undefined : { automationCorrelationId: parsedCorrelationId.data },
    );
    return parseReadAppLogResult(result);
  },
  setAppLocale(locale: 'zh-CN' | 'en'): void {
    ipcRenderer.send(APP_LOCALE_CHANNEL, { locale });
  },
  async showEditContextMenu(point: { x: number; y: number }) {
    const result: unknown = await ipcRenderer.invoke(
      SHOW_EDIT_CONTEXT_MENU_CHANNEL,
      point,
    );
    return parseShowEditContextMenuResult(result);
  },
  async windowControl(action: WindowControlAction) {
    const result: unknown = await ipcRenderer.invoke(WINDOW_CONTROL_CHANNEL, {
      action,
    });
    return parseWindowControlResult(result);
  },
  async beginWindowEdgeResize(edge: WindowResizeEdge): Promise<WindowEdgeResizeResult> {
    const result: unknown = await ipcRenderer.invoke(WINDOW_EDGE_RESIZE_CHANNEL, {
      edge,
    });
    if (
      typeof result === 'object'
      && result !== null
      && 'ok' in result
      && (result as { ok: unknown }).ok === true
      && 'mode' in result
      && ((result as { mode: unknown }).mode === 'native'
        || (result as { mode: unknown }).mode === 'fallback')
    ) {
      return result as WindowEdgeResizeResult;
    }
    if (
      typeof result === 'object'
      && result !== null
      && 'ok' in result
      && (result as { ok: unknown }).ok === false
    ) {
      return result as WindowEdgeResizeResult;
    }
    return { ok: false, code: 'malformed_request' };
  },
  async getWindowBounds(): Promise<WindowGetBoundsResult> {
    const result: unknown = await ipcRenderer.invoke(WINDOW_GET_BOUNDS_CHANNEL);
    return result as WindowGetBoundsResult;
  },
  async setWindowBoundsFromEdgeDelta(input: {
    edge: WindowResizeEdge;
    startBounds: { x: number; y: number; width: number; height: number };
    dx: number;
    dy: number;
  }): Promise<WindowSetBoundsResult> {
    const result: unknown = await ipcRenderer.invoke(
      WINDOW_SET_BOUNDS_CHANNEL,
      input,
    );
    return result as WindowSetBoundsResult;
  },
  needsClientWindowEdgeResize(): boolean {
    return process.platform === 'linux';
  },
  onWindowMaximizedChanged(listener: (maximized: boolean) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = parseWindowMaximizedStateEvent(input);
      if (parsed) listener(parsed.maximized);
    };
    ipcRenderer.on(WINDOW_MAXIMIZED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(WINDOW_MAXIMIZED_CHANNEL, handler);
    };
  },
  onSwipe(listener: (direction: ShellSwipeDirection) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, direction: unknown) => {
      if (
        direction === 'left' ||
        direction === 'right' ||
        direction === 'up' ||
        direction === 'down'
      ) {
        listener(direction);
      }
    };
    ipcRenderer.on(SHELL_SWIPE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(SHELL_SWIPE_CHANNEL, handler);
    };
  },
  onWindowFocusChanged(listener: (focused: boolean) => void) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: unknown,
    ) => {
      if (
        typeof payload === 'object' &&
        payload !== null &&
        'focused' in payload &&
        typeof (payload as { focused: unknown }).focused === 'boolean'
      ) {
        listener((payload as { focused: boolean }).focused);
      }
    };
    ipcRenderer.on(WINDOW_FOCUS_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(WINDOW_FOCUS_CHANNEL, handler);
    };
  },
  onInvertSelection(listener: () => void): () => void {
    const handler = () => {
      listener();
    };
    ipcRenderer.on(INVERT_SELECTION_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(INVERT_SELECTION_CHANNEL, handler);
    };
  },
  onShellNotify(listener: (input: ShellNotifyPayload) => void) {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = shellNotifyPayloadSchema.safeParse(input);
      if (!parsed.success) return;
      listener(parsed.data);
    };
    ipcRenderer.on(SHELL_NOTIFY_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(SHELL_NOTIFY_CHANNEL, handler);
    };
  },
  onRevealAsset(listener: (payload: { libraryId: string; asset: AssetSummary; openViewer: boolean }) => void) {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (
        payload !== null
        && typeof payload === 'object'
        && 'libraryId' in payload
        && 'asset' in payload
        && 'openViewer' in payload
      ) {
        listener(payload as { libraryId: string; asset: AssetSummary; openViewer: boolean });
      }
    };
    ipcRenderer.on(SHELL_REVEAL_ASSET_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(SHELL_REVEAL_ASSET_CHANNEL, handler);
    };
  },
  onOpenPluginView(listener: (payload: { contributionId: string; target?: string; location?: PluginOpenViewLocation }) => void) {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (
        payload !== null
        && typeof payload === 'object'
        && 'contributionId' in payload
        && typeof (payload as { contributionId: unknown }).contributionId === 'string'
      ) {
        listener(payload as { contributionId: string; target?: string; location?: PluginOpenViewLocation });
      }
    };
    ipcRenderer.on(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, handler);
    };
  },
  onWorkspaceControl(listener: (payload: DesktopWorkspaceControlPayload) => void) {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const parsed = desktopWorkspaceControlPayloadSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(SHELL_WORKSPACE_CONTROL_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(SHELL_WORKSPACE_CONTROL_CHANNEL, handler);
    };
  },
  onCommandCompleted(listener: (payload: CommandCompletedPayload) => void) {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = commandCompletedPayloadSchema.safeParse(input);
      if (!parsed.success) return;
      listener(parsed.data);
    };
    ipcRenderer.on(COMMAND_COMPLETED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(COMMAND_COMPLETED_CHANNEL, handler);
    };
  },
  onCopySelection(listener: () => void): () => void {
    const handler = () => {
      listener();
    };
    ipcRenderer.on(COPY_SELECTION_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(COPY_SELECTION_CHANNEL, handler);
    };
  },
  onApplicationMenuCommand(listener: (event: ApplicationMenuCommandEvent) => void): () => void {
    const commands: readonly ApplicationMenuCommand[] = [
      'invert-selection', 'copy-selection',
      'file.import-files', 'file.import-folder', 'file.import-linked-folder',
      'edit.undo', 'edit.redo', 'edit.cut', 'edit.paste', 'edit.select-all', 'edit.clear-selection',
      'canvas.zoom-in', 'canvas.zoom-out', 'canvas.zoom-reset', 'window.new-window', 'window.toggle-always-on-top', 'window.toggle-fullscreen', 'window.toggle-side-panels',
      'library.create', 'library.open', 'library.open-recent', 'library.close', 'library.remove',
      'library.delete-from-disk', 'library.import', 'library.import-eagle', 'library.export', 'library.settings',
      'scripts.open-workbench',
      'window.background-jobs', 'window.diagnostics',
      'about.serpent', 'about.release-notes', 'about.github', 'about.open-source', 'about.diagnostics', 'settings',
    ];
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      // Items with a payload arrive as { command, payload }.
      if (typeof input === 'string') {
        if (commands.includes(input as ApplicationMenuCommand)) {
          listener({ command: input as ApplicationMenuCommand });
        }
        return;
      }
      if (typeof input !== 'object' || input === null) return;
      const { command, payload } = input as { command?: unknown; payload?: unknown };
      if (typeof command !== 'string') return;
      if (!commands.includes(command as ApplicationMenuCommand)) return;
      listener({
        command: command as ApplicationMenuCommand,
        ...(typeof payload === 'string' ? { payload } : {}),
      });
    };
    ipcRenderer.on(APPLICATION_MENU_COMMAND_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(APPLICATION_MENU_COMMAND_CHANNEL, handler);
    };
  },
  setApplicationMenuCommandEnabled(command: ApplicationMenuCommand, enabled: boolean): void {
    // Best-effort: the native menu may be absent (Windows hides it).
    void ipcRenderer.invoke(APPLICATION_MENU_ITEM_STATE_CHANNEL, { command, enabled })
      .catch(() => undefined);
  },
  setApplicationMenuCommandLabel(command: ApplicationMenuCommand, label: string): void {
    if (label.length === 0 || label.length > 200) return;
    void ipcRenderer.invoke(APPLICATION_MENU_ITEM_STATE_CHANNEL, { command, label })
      .catch(() => undefined);
  },
  setShowMissingLinkedFiles(show: boolean): Promise<void> {
    return ipcRenderer.invoke(LINKED_MISSING_VISIBILITY_CHANNEL, show).then(() => undefined, () => undefined);
  },
  async nativeEditCopy(): Promise<void> {
    await ipcRenderer.invoke(NATIVE_EDIT_COPY_CHANNEL);
  },
  async nativeEditCommand(command: "cut" | "paste" | "select-all"): Promise<void> {
    await ipcRenderer.invoke(NATIVE_EDIT_COMMAND_CHANNEL, command);
  },
  setViewerVideoShortcutsActive(active: boolean, scope: ViewerShortcutScope = 'viewer.video'): void {
    ipcRenderer.send(VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL, { active: Boolean(active), scope });
  },
  setViewerEscapeHandlingActive(active: boolean): void {
    ipcRenderer.send(VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL, { active: Boolean(active) });
  },
  onViewerEscapeRequest(listener: () => void): () => void {
    const handler = () => listener();
    ipcRenderer.on(VIEWER_ESCAPE_REQUEST_CHANNEL, handler);
    return () => ipcRenderer.removeListener(VIEWER_ESCAPE_REQUEST_CHANNEL, handler);
  },
  setBrowseShortcutAcceleratorsEnabled(enabled: boolean): void {
    ipcRenderer.send(BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL, { enabled: Boolean(enabled) });
  },
  setApplicationShortcutAcceleratorsEnabled(enabled: boolean): void {
    ipcRenderer.send(APPLICATION_SHORTCUTS_ENABLED_CHANNEL, { enabled: Boolean(enabled) });
  },
  onBrowseShortcut(
    listener: (
      action: BrowseKeyboardAction,
      chord?: {
        key: string;
        code?: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
        shiftKey?: boolean;
      },
    ) => void,
  ): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: {
        action?: string;
        chord?: {
          key?: string;
          code?: string;
          ctrlKey?: boolean;
          metaKey?: boolean;
          altKey?: boolean;
          shiftKey?: boolean;
        };
      },
    ) => {
      const action = payload?.action;
      if (action === 'rename' || action === 'trash' || action === 'disk-delete' || action === 'copy-path') {
        const chord = payload.chord;
        listener(
          action,
          chord && typeof chord.key === 'string'
            ? {
                key: chord.key,
                ...(typeof chord.code === 'string' ? { code: chord.code } : {}),
                ctrlKey: chord.ctrlKey === true,
                metaKey: chord.metaKey === true,
                altKey: chord.altKey === true,
                shiftKey: chord.shiftKey === true,
              }
            : undefined,
        );
      }
    };
    ipcRenderer.on(BROWSE_SHORTCUT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(BROWSE_SHORTCUT_CHANNEL, handler);
    };
  },
  onViewerVideoShortcut(listener: (action: ViewerVideoShortcutAction) => void): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: { action?: string },
    ) => {
      const action = payload?.action;
      if (
        action === 'play-pause' ||
        action === 'frame-prev' ||
        action === 'frame-next' ||
        action === 'rate-slower' ||
        action === 'rate-faster' ||
        action === 'seek-back' ||
        action === 'seek-forward'
      ) {
        listener(action);
      }
    };
    ipcRenderer.on(VIEWER_VIDEO_SHORTCUT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(VIEWER_VIDEO_SHORTCUT_CHANNEL, handler);
    };
  },
  onInputCaptureSessions(listener: (sessions: PluginInputCaptureRendererSession[]) => void) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: unknown,
    ) => {
      const parsed = parsePluginInputCaptureSessionsPayload(payload);
      if (parsed === null) return;
      listener(parsed.sessions);
    };
    ipcRenderer.on(PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL, handler);
    };
  },
  publishInputCaptureEvent(payload: PluginInputCapturePublishPayload) {
    const parsed = parsePluginInputCapturePublishPayload(payload);
    if (parsed === null) return;
    ipcRenderer.send(PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL, parsed);
  },
  setInputCaptureSystemModalActive(active: boolean) {
    ipcRenderer.send(PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL, { active: Boolean(active) });
  },
  onCriticalConfirmationPrompt(listener: (payload: CriticalConfirmationPrompt) => void) {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const parsed = criticalConfirmationPromptSchema.safeParse(payload);
      if (!parsed.success) return;
      listener(parsed.data);
    };
    ipcRenderer.on(CRITICAL_CONFIRMATION_PROMPT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(CRITICAL_CONFIRMATION_PROMPT_CHANNEL, handler);
    };
  },
  async respondCriticalConfirmation(requestId: string, decision: CriticalConfirmationDecision) {
    const result: unknown = await ipcRenderer.invoke(CRITICAL_CONFIRMATION_RESPOND_CHANNEL, {
      requestId,
      decision,
    });
    return result === true;
  },
  onMcpScriptApprovalPrompt(listener: (payload: McpScriptApprovalPrompt) => void) {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const parsed = mcpScriptApprovalPromptSchema.safeParse(payload);
      if (!parsed.success) return;
      listener(parsed.data);
    };
    ipcRenderer.on(MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL, handler);
    };
  },
  async respondMcpScriptApproval(requestId: string, decision: McpScriptApprovalDecision) {
    const result: unknown = await ipcRenderer.invoke(MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL, {
      requestId,
      decision,
    });
    return result === true;
  },
  syncDesktopState(state: DesktopUserState) {
    const parsed = desktopUserStateSchema.safeParse(state);
    if (!parsed.success) return;
    ipcRenderer.send(DESKTOP_STATE_SYNC_CHANNEL, parsed.data);
  },
  async writeClipboardImageDataUrl(dataUrl: string) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) return false;
    const result: unknown = await ipcRenderer.invoke(CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL, { dataUrl });
    return result === true;
  },
  async canPasteIntoLibrary() {
    const result: unknown = await ipcRenderer.invoke(CLIPBOARD_CAN_PASTE_CHANNEL);
    return result === true;
  },
  async writeClipboardText(text: string) {
    if (typeof text !== 'string') return false;
    const result: unknown = await ipcRenderer.invoke(CLIPBOARD_WRITE_TEXT_CHANNEL, { text });
    return result === true;
  },
  onWindowAlwaysOnTopChanged(listener: (alwaysOnTop: boolean) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, input: unknown) => {
      const parsed = parseWindowAlwaysOnTopStateEvent(input);
      if (parsed) listener(parsed.alwaysOnTop);
    };
    ipcRenderer.on(WINDOW_ALWAYS_ON_TOP_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(WINDOW_ALWAYS_ON_TOP_CHANNEL, handler);
    };
  },
  async getWindowBootstrap(): Promise<WindowBootstrapState | null> {
    if (!cachedBootstrapPromise) {
      cachedBootstrapPromise = (async () => {
        try {
          const result: unknown = await ipcRenderer.invoke(MULTI_WINDOW_BOOTSTRAP_CHANNEL);
          if (result && typeof result === 'object' && 'windowSessionId' in result) {
            return result as WindowBootstrapState;
          }
          return null;
        } catch {
          return null;
        }
      })();
    }
    return cachedBootstrapPromise;
  },
  ackWindowBootstrap(): void {
    ipcRenderer.send(MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL);
  },
  onWindowPrimaryPromoted(listener: (isPrimary: boolean) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const isPrimary =
        typeof payload === 'object' &&
        payload !== null &&
        'isPrimary' in payload
          ? Boolean((payload as { isPrimary?: unknown }).isPrimary)
          : true;
      listener(isPrimary);
    };
    ipcRenderer.on(MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL, handler);
    };
  },
  onWindowCountChanged(listener: (windowCount: number) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      const windowCount =
        typeof payload === 'object' &&
        payload !== null &&
        'windowCount' in payload &&
        typeof (payload as { windowCount?: unknown }).windowCount === 'number'
          ? Math.max(1, Math.trunc((payload as { windowCount: number }).windowCount))
          : 1;
      listener(windowCount);
    };
    ipcRenderer.on(MULTI_WINDOW_COUNT_CHANGED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_COUNT_CHANGED_CHANNEL, handler);
    };
  },
  async openNewWindow(request?: OpenInNewWindowRequest): Promise<boolean> {
    const result: unknown = await ipcRenderer.invoke(MULTI_WINDOW_OPEN_NEW_CHANNEL, request ?? {});
    return result === true;
  },
  syncWindowLayout(layout: WindowLayoutSnapshot): void {
    const parsed = windowLayoutSnapshotSchema.safeParse(layout);
    if (!parsed.success) return;
    ipcRenderer.send(MULTI_WINDOW_SYNC_LAYOUT_CHANNEL, parsed.data);
  },
  setWindowTitle(title: string): void {
    if (typeof title !== 'string' || title.length === 0 || title.length > 300) return;
    ipcRenderer.send(MULTI_WINDOW_SET_TITLE_CHANNEL, { title });
  },
  updateCrossWindowTabDrag(update: CrossWindowTabDragUpdate): void {
    if (!update || typeof update.tabId !== 'string') return;
    ipcRenderer.send(MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL, update);
  },
  cancelCrossWindowTabDrag(): void {
    ipcRenderer.send(MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL);
  },
  async completeCrossWindowTabDrop(request: CrossWindowTabDropRequest): Promise<CrossWindowTabDropResult> {
    const result: unknown = await ipcRenderer.invoke(MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL, request);
    if (result && typeof result === 'object' && 'outcome' in result) {
      return result as CrossWindowTabDropResult;
    }
    return { outcome: 'cancelled' };
  },
  onCrossWindowTabDragHover(listener: (event: CrossWindowTabDragHoverEvent) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object' && 'active' in payload) {
        listener(payload as CrossWindowTabDragHoverEvent);
      }
    };
    ipcRenderer.on(MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL, handler);
    };
  },
  onCrossWindowTabDockIncoming(listener: (event: CrossWindowTabDockIncomingEvent) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object' && 'tabPayload' in payload) {
        listener(payload as CrossWindowTabDockIncomingEvent);
      }
    };
    ipcRenderer.on(MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL, handler);
    };
  },
  setProcessAssetDragState(state: ProcessAssetDragBroadcast): void {
    if (!state || typeof state.active !== 'boolean') return;
    ipcRenderer.send(MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL, state);
  },
  onProcessAssetDragState(listener: (state: ProcessAssetDragBroadcast) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object' && 'active' in payload) {
        listener(payload as ProcessAssetDragBroadcast);
      }
    };
    ipcRenderer.on(MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL, handler);
    };
  },
  setWindowHasUnsavedDrafts(dirty: boolean, summary?: string | null): void {
    ipcRenderer.send(MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL, {
      dirty: Boolean(dirty),
      summary: typeof summary === 'string' ? summary.slice(0, 200) : null,
    });
  },
  onWindowCloseRequested(listener: () => void): () => void {
    const handler = () => listener();
    ipcRenderer.on(MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL, handler);
    };
  },
  confirmWindowClose(): void {
    ipcRenderer.send(MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL);
  },
});
