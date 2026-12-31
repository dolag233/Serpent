export const LIBRARY_REQUEST_CHANNEL = 'serpent:library:request' as const;
/** Renderer → Main: start an OS file drag during dragstart. */
export const ASSET_NATIVE_DRAG_CHANNEL = 'serpent:asset:native-drag' as const;
/** Renderer → Main: warm drag paths before dragstart, without waiting. */
export const ASSET_NATIVE_DRAG_PRIME_CHANNEL = 'serpent:asset:native-drag-prime' as const;
/** Main → Renderer: ids whose validated OS drag paths are cached in Main. */
export const ASSET_NATIVE_DRAG_READINESS_CHANNEL = 'serpent:asset:native-drag-readiness' as const;
export const LIBRARY_LIFECYCLE_CHANNEL = 'serpent:library:lifecycle' as const;
export const ASSET_CHANGE_CHANNEL = 'serpent:asset:changed' as const;
export const LIBRARY_CHANGED_CHANNEL = 'serpent:library:changed' as const;
export const THUMBNAIL_CHANNEL = 'serpent:thumbnail' as const;
export const PROGRESS_CHANNEL = 'serpent:progress' as const;
export const AI_PROGRESS_CHANNEL = 'serpent:ai:progress' as const;
export const AI_COMPLETED_CHANNEL = 'serpent:ai:completed' as const;
export const AI_CLEARED_CHANNEL = 'serpent:ai:cleared' as const;

export const EXTENSION_SAVE_COMPLETED_CHANNEL =
  'serpent:extension:save-completed' as const;
export const ACTIVE_CONTEXT_CHANNEL = 'serpent:active-context' as const;
/** Renderer → Main: effective UI locale for native dialogs (Serpent-bwb). */
export const APP_LOCALE_CHANNEL = 'serpent:app-locale' as const;
export const OPEN_EXTERNAL_URL_CHANNEL = 'serpent:shell:open-external-url' as const;
/** Renderer → Main: inspect the latest public GitHub Release for Serpent. */
export const APP_UPDATE_CHECK_CHANNEL = 'serpent:app-update:check' as const;
/** Renderer → Main: download and open the verified update asset. */
export const APP_UPDATE_INSTALL_CHANNEL = 'serpent:app-update:install' as const;
/** Renderer → Main: cancel an in-flight update download. */
export const APP_UPDATE_CANCEL_CHANNEL = 'serpent:app-update:cancel' as const;
/** Main → Renderer: update download/install progress for the About dialog. */
export const APP_UPDATE_PROGRESS_CHANNEL = 'serpent:app-update:progress' as const;
/** Renderer → Main: read launch-at-login preferences. */
export const SHORTCUT_BINDINGS_GET_CHANNEL = 'serpent:shortcuts:get' as const;
export const SHORTCUT_BINDINGS_SET_CHANNEL = 'serpent:shortcuts:set' as const;
export const SHORTCUT_BINDINGS_EXPORT_CHANNEL = 'serpent:shortcuts:export' as const;
export const SHORTCUT_BINDINGS_IMPORT_CHANNEL = 'serpent:shortcuts:import' as const;

export const STARTUP_PREFERENCES_GET_CHANNEL = 'serpent:startup-preferences:get' as const;
/** Renderer → Main: persist launch-at-login preferences. */
export const STARTUP_PREFERENCES_SET_CHANNEL = 'serpent:startup-preferences:set' as const;
/** Main → Renderer: script/MCP/plugin user-visible toast or blocking dialog. */
export const SHELL_NOTIFY_CHANNEL = 'serpent:shell:notify' as const;
/** Main → Renderer: plugin requested revealing/opening an asset in the desktop shell. */
export const SHELL_REVEAL_ASSET_CHANNEL = 'serpent:shell:reveal-asset' as const;
/** Main → Renderer: plugin requested switching to a plugin view. */
export const SHELL_OPEN_PLUGIN_VIEW_CHANNEL = 'serpent:shell:open-plugin-view' as const;
/** Main → Renderer: programmatic non-blocking workspace navigation / selection control. */
export const SHELL_WORKSPACE_CONTROL_CHANNEL = 'serpent:shell:workspace-control' as const;
/**
 * Main → Renderer: an automation (MCP) command finished executing with a
 * structured result (Serpent-fmbr); the renderer shows the same toast as the
 * equivalent manual operation. Read-only and failed commands are not emitted.
 */
export const COMMAND_COMPLETED_CHANNEL = 'serpent:command:completed' as const;
export const REVEAL_APP_LOG_CHANNEL = 'serpent:shell:reveal-app-log' as const;
export const READ_APP_LOG_CHANNEL = 'serpent:shell:read-app-log' as const;
export const SHOW_EDIT_CONTEXT_MENU_CHANNEL =
  'serpent:shell:show-edit-context-menu' as const;
export const SHELL_SWIPE_CHANNEL = 'serpent:shell:swipe' as const;
export const WINDOW_CONTROL_CHANNEL = 'serpent:shell:window-control' as const;
/** Renderer → Main: begin frameless edge resize (Linux). */
export const WINDOW_EDGE_RESIZE_CHANNEL = 'serpent:shell:window-edge-resize' as const;
/** Renderer → Main: setBounds fallback while dragging a resize edge. */
export const WINDOW_SET_BOUNDS_CHANNEL = 'serpent:shell:window-set-bounds' as const;
/** Renderer → Main: read current window bounds (Linux edge-resize fallback). */
export const WINDOW_GET_BOUNDS_CHANNEL = 'serpent:shell:window-get-bounds' as const;
/** Main → Renderer: trigger invert selection (macOS Edit menu, Serpent-te8p). */
export const INVERT_SELECTION_CHANNEL = 'serpent:shell:invert-selection' as const;
/** Main → Renderer: Edit Copy (⌘C) — file copy when assets selected (Serpent-166q). */
export const COPY_SELECTION_CHANNEL = 'serpent:shell:copy-selection' as const;
/** Main → Renderer: dispatch a native menu command through the app menu model. */
export const APPLICATION_MENU_COMMAND_CHANNEL =
  'serpent:shell:application-menu-command' as const;
/** Renderer → Main: sync a native menu item's enabled state (Serpent-q0b1). */
export const APPLICATION_MENU_ITEM_STATE_CHANNEL =
  'serpent:shell:application-menu-item-state' as const;
/** Renderer → Main: whether linked-folder browse includes missing source files. */
export const LINKED_MISSING_VISIBILITY_CHANNEL =
  'serpent:shell:linked-missing-visibility' as const;
/** Renderer → Main: fall back to Chromium text copy when no asset file copy. */
export const NATIVE_EDIT_COPY_CHANNEL = 'serpent:shell:native-edit-copy' as const;
export const NATIVE_EDIT_COMMAND_CHANNEL = 'serpent:shell:native-edit-command' as const;
export const CLIPBOARD_WRITE_IMAGE_DATA_URL_CHANNEL = 'serpent:shell:clipboard-write-image-data-url' as const;
export const CLIPBOARD_CAN_PASTE_CHANNEL = 'serpent:shell:clipboard-can-paste' as const;
export const CLIPBOARD_WRITE_TEXT_CHANNEL = 'serpent:shell:clipboard-write-text' as const;
export const WINDOW_MAXIMIZED_CHANNEL =
  'serpent:shell:window-maximized' as const;
/** Main → Renderer: BrowserWindow focus state (macOS traffic lights / shell chrome). */
export const WINDOW_FOCUS_CHANNEL = 'serpent:shell:window-focus' as const;
/** Renderer → Main: enable Main before-input capture for video letter keys. */
export const VIEWER_VIDEO_SHORTCUTS_ACTIVE_CHANNEL =
  'serpent:viewer:video-shortcuts-active' as const;
/** Main → Renderer: video letter shortcut (D/F/X/C) after before-input. */
export const VIEWER_VIDEO_SHORTCUT_CHANNEL =
  'serpent:viewer:video-shortcut' as const;
/** Renderer → Main: viewer lifetime enables Escape forwarding from embedded frames. */
export const VIEWER_ESCAPE_HANDLING_ACTIVE_CHANNEL =
  'serpent:viewer:escape-handling-active' as const;
/** Main → Renderer: an embedded page did not consume its Escape key. */
export const VIEWER_ESCAPE_REQUEST_CHANNEL =
  'serpent:viewer:escape-request' as const;
/** Main → Renderer: Windows F2 / Delete / Shift+Delete (Serpent-g8u9). */
export const BROWSE_SHORTCUT_CHANNEL =
  'serpent:shell:browse-shortcut' as const;
/** Renderer → Main: disable hidden F2/Delete accelerators in text fields. */
export const BROWSE_SHORTCUT_MENU_ENABLED_CHANNEL =
  'serpent:shell:browse-shortcut-menu-enabled' as const;
/** Renderer → Main: enable app accelerators independently of browse/viewer scope. */
export const APPLICATION_SHORTCUTS_ENABLED_CHANNEL =
  'serpent:shell:application-shortcuts-enabled' as const;
/** Renderer → Main: sanitized live desktop workspace, selection, and viewer state. */
export const DESKTOP_STATE_SYNC_CHANNEL =
  'serpent:shell:desktop-state-sync' as const;

/** Renderer Desktop Console → Main-owned Automation Execution/Gateway bridge. */
export const AUTOMATION_SCRIPT_OPEN_CHANNEL = 'serpent:automation:script-open' as const;
export const AUTOMATION_SCRIPT_SAVE_CHANNEL = 'serpent:automation:script-save' as const;
export const AUTOMATION_SCRIPT_START_CHANNEL = 'serpent:automation:script-start' as const;
/** Renderer Desktop Console → Main: run an already Main-authorized execution. */
export const AUTOMATION_SCRIPT_EXECUTE_CHANNEL = 'serpent:automation:script-execute' as const;
export const AUTOMATION_SCRIPT_COMMAND_CHANNEL = 'serpent:automation:script-command' as const;
export const AUTOMATION_SCRIPT_COMPLETE_CHANNEL = 'serpent:automation:script-complete' as const;
export const AUTOMATION_SCRIPT_CANCEL_CHANNEL = 'serpent:automation:script-cancel' as const;
export const AUTOMATION_SCRIPT_HISTORY_CHANNEL = 'serpent:automation:script-history' as const;
export const AUTOMATION_SCRIPT_UNDO_CHANNEL = 'serpent:automation:script-undo' as const;
export const AUTOMATION_SCRIPT_RECENT_LIST_CHANNEL = 'serpent:automation:script-recent-list' as const;
export const AUTOMATION_SCRIPT_RECENT_OPEN_CHANNEL = 'serpent:automation:script-recent-open' as const;
/** Renderer ↔ Main: device-level embedded MCP service settings. */
export const MCP_SETTINGS_REQUEST_CHANNEL = 'serpent:mcp:settings-request' as const;
export const MCP_SETTINGS_EVENT_CHANNEL = 'serpent:mcp:settings-event' as const;
export const MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL = 'serpent:mcp:script-approval-prompt' as const;
export const MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL = 'serpent:mcp:script-approval-respond' as const;
/** Critical confirmation child window: the preload exposes only these two calls. */
export const CRITICAL_CONFIRMATION_GET_CHANNEL = 'serpent:critical-confirmation:get' as const;
export const CRITICAL_CONFIRMATION_DECIDE_CHANNEL = 'serpent:critical-confirmation:decide' as const;
/** Main → renderer: show the themed in-app critical confirmation dialog. */
export const CRITICAL_CONFIRMATION_PROMPT_CHANNEL = 'serpent:critical-confirmation:prompt' as const;
/** Renderer → Main: the in-app dialog's cancel/confirm decision. */
export const CRITICAL_CONFIRMATION_RESPOND_CHANNEL = 'serpent:critical-confirmation:respond' as const;
/** Renderer plugin manager → Main. File paths remain Main-owned. */
export const PLUGIN_MANAGER_CHANNEL = 'serpent:plugin-manager:request' as const;
/** Main → Renderer: progress and terminal state for a GitHub plugin install. */
export const PLUGIN_INSTALL_PROGRESS_CHANNEL = 'serpent:plugin:install-progress' as const;
/** Main → Renderer: semantic model / runtime download progress. */
export const EMBEDDING_INSTALL_PROGRESS_CHANNEL = 'serpent:embedding:install-progress' as const;
/** Main → Renderer: plugin contributions changed after install/enable/refresh. */
export const PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL =
  'serpent:plugin:contributions-changed' as const;
/** Main → Renderer: active plugin input capture sessions for fan-in gating. */
export const PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL =
  'serpent:plugin:input-capture-sessions' as const;
/** Renderer → Main: DOM input capture fan-in event. */
export const PLUGIN_INPUT_CAPTURE_EVENT_CHANNEL =
  'serpent:plugin:input-capture-event' as const;
/** Renderer → Main: system modal pause seam (dialogs outrank plugins). */
export const PLUGIN_INPUT_CAPTURE_SYSTEM_MODAL_CHANNEL =
  'serpent:plugin:input-capture-system-modal' as const;

/**
 * Offscreen model-thumbnail renderer channels (slice E, Serpent-hnmg).
 * Main → offscreen window: a render job (payload = model-thumbnail.render-request).
 * Offscreen window → Main: the rendered frame (payload = model-thumbnail.render-response).
 */
export const OFFSCREEN_THUMBNAIL_RENDER_CHANNEL =
  'serpent:offscreen-thumbnail:render' as const;
export const OFFSCREEN_THUMBNAIL_FRAME_CHANNEL =
  'serpent:offscreen-thumbnail:frame' as const;

export const WORKER_READY_MESSAGE_TYPE = 'worker.ready' as const;
export const WORKER_SHUTDOWN_MESSAGE_TYPE = 'worker.shutdown' as const;
export const WORKER_SHUTDOWN_ACK_MESSAGE_TYPE = 'worker.shutdown.ack' as const;

/** Renderer ↔ Main: global network proxy & webpage security settings. */
export const NETWORK_SETTINGS_GET_CHANNEL = 'serpent:network:get' as const;
export const NETWORK_SETTINGS_SAVE_PROXY_CHANNEL = 'serpent:network:save-proxy' as const;
export const NETWORK_SETTINGS_TEST_PROXY_CHANNEL = 'serpent:network:test-proxy' as const;
export const NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL =
  'serpent:network:set-allow-any-webpage' as const;
export const NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL =
  'serpent:network:add-trusted-domain' as const;
export const NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL =
  'serpent:network:remove-trusted-domain' as const;
export const NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL =
  'serpent:network:read-clipboard-online-link' as const;
export const NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL =
  'serpent:network:resolve-online-link-preview' as const;
export const NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL =
  'serpent:network:resolve-embed-frame-url' as const;

/** Multi-window lifecycle, cross-window tab tear-off/docking & asset drag coordination. */
export const WINDOW_ALWAYS_ON_TOP_CHANNEL =
  'serpent:shell:window-always-on-top' as const;
export const MULTI_WINDOW_BOOTSTRAP_CHANNEL =
  'serpent:multi-window:bootstrap' as const;
export const MULTI_WINDOW_ACK_BOOTSTRAP_CHANNEL =
  'serpent:multi-window:ack-bootstrap' as const;
export const MULTI_WINDOW_PRIMARY_PROMOTED_CHANNEL =
  'serpent:multi-window:primary-promoted' as const;
export const MULTI_WINDOW_COUNT_CHANGED_CHANNEL =
  'serpent:multi-window:window-count-changed' as const;
export const MULTI_WINDOW_OPEN_NEW_CHANNEL =
  'serpent:multi-window:open-new' as const;
export const MULTI_WINDOW_SYNC_LAYOUT_CHANNEL =
  'serpent:multi-window:sync-layout' as const;
export const MULTI_WINDOW_SET_TITLE_CHANNEL =
  'serpent:multi-window:set-title' as const;
export const MULTI_WINDOW_TAB_DRAG_UPDATE_CHANNEL =
  'serpent:multi-window:tab-drag-update' as const;
export const MULTI_WINDOW_TAB_DRAG_CANCEL_CHANNEL =
  'serpent:multi-window:tab-drag-cancel' as const;
export const MULTI_WINDOW_TAB_DRAG_DROP_CHANNEL =
  'serpent:multi-window:tab-drag-drop' as const;
export const MULTI_WINDOW_TAB_DRAG_HOVER_CHANNEL =
  'serpent:multi-window:tab-drag-hover' as const;
export const MULTI_WINDOW_TAB_DOCK_INCOMING_CHANNEL =
  'serpent:multi-window:tab-dock-incoming' as const;
export const MULTI_WINDOW_ASSET_DRAG_STATE_CHANNEL =
  'serpent:multi-window:asset-drag-state' as const;
export const MULTI_WINDOW_CLOSE_GUARD_STATE_CHANNEL =
  'serpent:multi-window:close-guard-state' as const;
export const MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL =
  'serpent:multi-window:close-requested' as const;
export const MULTI_WINDOW_CONFIRM_CLOSE_CHANNEL =
  'serpent:multi-window:confirm-close' as const;
