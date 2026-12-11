import { z } from 'zod';

const requestIdSchema = z.string().min(1).max(128);
const contributionIdSchema = z.string().min(1).max(255);
const instanceIdSchema = z.string().min(1).max(255);
const commandIdSchema = z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9._-]{0,63}$/u);
const documentIdSchema = z.string().min(1).max(128).regex(/^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/u);
const assetDataKeySchema = z.string().min(1).max(128).regex(/^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/u);
const assetIdSchema = z.string().min(1).max(255);

const pluginUiCommandContextSchema = z.strictObject({
  assetIds: z.array(z.string().min(1).max(255)).max(10_000).optional(),
  folderIds: z.array(z.string().min(1).max(255)).max(10_000).optional(),
  collectionIds: z.array(z.string().min(1).max(255)).max(10_000).optional(),
});

function isJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 256 && value.every((item) => isJsonValue(item, depth + 1));
  if (typeof value !== 'object') return false;
  const entries = Object.entries(value);
  return entries.length <= 256
    && entries.every(([key, item]) => key.length <= 128 && isJsonValue(item, depth + 1));
}

export const pluginUiStorageValueSchema = z.unknown().refine((value) => {
  if (!isJsonValue(value)) return false;
  const serialized = JSON.stringify(value);
  return serialized !== undefined && new TextEncoder().encode(serialized).length <= 64 * 1024;
}, 'Plugin UI storage values must be bounded JSON data.');

export const PLUGIN_UI_STRUCTURED_VALUE_MAX_BYTES = 64 * 1024 * 1024;
export const PLUGIN_UI_RPC_MAX_BYTES = 512 * 1024 * 1024;

export const pluginUiStructuredValueSchema = z.unknown().refine((value) => {
  if (value === undefined) return false;
  try {
    const serialized = JSON.stringify(value);
    return serialized !== undefined && serialized.length <= PLUGIN_UI_STRUCTURED_VALUE_MAX_BYTES;
  } catch {
    return false;
  }
}, 'Plugin UI document/asset values must be JSON-serializable data within 64 MiB.');

export const pluginUiRpcPayloadSchema = z.unknown().refine((value) => {
  if (value === undefined) return false;
  try {
    const serialized = JSON.stringify(value);
    return serialized !== undefined && serialized.length <= PLUGIN_UI_RPC_MAX_BYTES;
  } catch {
    return false;
  }
}, 'Plugin UI RPC payloads must be JSON-serializable data within 512 MiB.');

/**
 * Host-managed plugin view contract (Serpent-ex46.7).
 *
 * A plugin view is a sandboxed iframe contribution that the Host mounts into
 * one of several surfaces. The Host owns the lifecycle: it announces
 * mount/unmount/resize/state via host→plugin messages, and the plugin
 * confirms readiness with `plugin-ui.ready`. Light/dark changes travel over
 * the existing theme-changed message without reloading the document.
 */
export const PLUGIN_UI_VIEW_TYPES = [
  'sidebar',
  'inspector',
  'workspace',
  'viewer-overlay',
  'format-viewer',
  'hover-preview',
  'settings-page',
  'settings-detail',
  'dialog',
] as const;
export type PluginUiViewType = (typeof PLUGIN_UI_VIEW_TYPES)[number];

export const PLUGIN_UI_VIEW_SCOPES = ['global', 'library'] as const;
export type PluginUiViewScope = (typeof PLUGIN_UI_VIEW_SCOPES)[number];

export const pluginUiViewTypeSchema = z.enum(PLUGIN_UI_VIEW_TYPES);
export const pluginUiViewScopeSchema = z.enum(PLUGIN_UI_VIEW_SCOPES);

/** Arbitrary bounded JSON carried by view state (selection, filters, …). */
export const pluginUiViewStateSchema = z.unknown().refine((value) => {
  if (!isJsonValue(value)) return false;
  const serialized = JSON.stringify(value);
  return serialized !== undefined && new TextEncoder().encode(serialized).length <= 64 * 1024;
}, 'Plugin view state must be bounded JSON data.');

export const pluginUiIframeMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('plugin-ui.ready'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    /** Optional contract check: the Host verifies the frame is the expected view. */
    viewType: pluginUiViewTypeSchema.optional(),
    scope: pluginUiViewScopeSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.invoke-command'),
    requestId: requestIdSchema,
    commandId: commandIdSchema,
    context: pluginUiCommandContextSchema.default({}),
    input: pluginUiRpcPayloadSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.storage.get'),
    requestId: requestIdSchema,
    key: z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9._-]{0,126}[a-z0-9]$/u),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.storage.set'),
    requestId: requestIdSchema,
    key: z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9._-]{0,126}[a-z0-9]$/u),
    value: pluginUiStorageValueSchema,
  }),
  z.strictObject({
    type: z.literal('plugin-ui.document.read'),
    requestId: requestIdSchema,
    documentId: documentIdSchema,
    scope: z.enum(['library', 'user']).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.document.write'),
    requestId: requestIdSchema,
    documentId: documentIdSchema,
    value: pluginUiStructuredValueSchema,
    scope: z.enum(['library', 'user']).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.document.delete'),
    requestId: requestIdSchema,
    documentId: documentIdSchema,
    scope: z.enum(['library', 'user']).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.document.list'),
    requestId: requestIdSchema,
    scope: z.enum(['library', 'user']).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.asset-data.get'),
    requestId: requestIdSchema,
    assetId: assetIdSchema,
    key: assetDataKeySchema,
  }),
  z.strictObject({
    type: z.literal('plugin-ui.asset-data.set'),
    requestId: requestIdSchema,
    assetId: assetIdSchema,
    key: assetDataKeySchema,
    value: pluginUiStructuredValueSchema,
  }),
  z.strictObject({
    type: z.literal('plugin-ui.asset-data.delete'),
    requestId: requestIdSchema,
    assetId: assetIdSchema,
    key: assetDataKeySchema,
  }),
  z.strictObject({
    type: z.literal('plugin-ui.asset-data.list'),
    requestId: requestIdSchema,
    assetId: assetIdSchema,
  }),
  /** View reports dynamic content height so surfaces such as Inspector auto-fit. */
  z.strictObject({
    type: z.literal('plugin-ui.view-content-size'),
    height: z.number().int().min(48).max(1_600),
  }),
  /**
   * Dialog-only: the plugin dialog completed and hands its JSON result back to
   * the Host (which resolves the pending `serpent.ui.openDialog` call).
   */
  z.strictObject({
    type: z.literal('plugin-ui.dialog-complete'),
    result: z.unknown().optional(),
  }),
  /** Dialog-only: the plugin dialog was dismissed without a result. */
  z.strictObject({
    type: z.literal('plugin-ui.dialog-cancelled'),
  }),
  /** Dialog-only: the iframe reports content size so the host can avoid a fixed height. */
  z.strictObject({
    type: z.literal('plugin-ui.dialog-content-size'),
    width: z.number().int().nonnegative().max(4_000),
    height: z.number().int().positive().max(4_000),
  }),
  /** View reports unsaved changes so the host can display `*` and confirm before leaving. */
  z.strictObject({
    type: z.literal('plugin-ui.dirty-state'),
    dirty: z.boolean(),
    label: z.string().min(1).max(255).optional(),
  }),
  /** View replies to `plugin-ui.request-save` with whether saving succeeded. */
  z.strictObject({
    type: z.literal('plugin-ui.save-result'),
    requestId: requestIdSchema,
    ok: z.boolean(),
  }),
  /** View asks the Host to toggle the main left/right side panels (`Ctrl+B` / `Cmd+B`). */
  z.strictObject({
    type: z.literal('plugin-ui.toggle-side-panels'),
  }),
  /** View asks the Host to open Serpent Settings directly on this plugin's settings panel. */
  z.strictObject({
    type: z.literal('plugin-ui.open-plugin-settings'),
    pluginId: z.string().min(1).max(255).optional(),
  }),
  /** View asks the Host to write a rendered PNG/image data URL to the system clipboard. */
  z.strictObject({
    type: z.literal('plugin-ui.copy-image-clipboard'),
    dataUrl: z.string().startsWith('data:image/').max(128 * 1024 * 1024),
  }),
  /** View asks the Host to write plain text to the system clipboard (e.g. internal copy marker). */
  z.strictObject({
    type: z.literal('plugin-ui.write-text-clipboard'),
    text: z.string().max(65_536),
  }),
]);
export type PluginUiIframeMessage = z.infer<typeof pluginUiIframeMessageSchema>;

const pluginUiThemeTokenNameSchema = z.string().regex(
  /^--(?:(?:ui|island)-[a-z0-9-]+|serpent-plugin-(?:ref|token)-[a-z][a-z0-9.-]*)$/u,
);
const pluginUiThemeTokensSchema = z.record(
  pluginUiThemeTokenNameSchema,
  z.string().max(128),
).refine((tokens) => Object.keys(tokens).length <= 128);

export const pluginUiHostMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('plugin-ui.theme-changed'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    theme: z.enum(['light', 'dark']),
    contrast: z.enum(['normal', 'high']),
    revision: z.number().int().nonnegative(),
    tokens: pluginUiThemeTokensSchema,
  }),
  /** The Host has mounted this view into a surface; the plugin should render. */
  z.strictObject({
    type: z.literal('plugin-ui.view-mounted'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    viewType: pluginUiViewTypeSchema,
    scope: pluginUiViewScopeSchema,
    libraryId: z.string().min(1).max(255).optional(),
    state: pluginUiViewStateSchema.optional(),
  }),
  /** Host-side view context changed (e.g. active library); no reload needed. */
  z.strictObject({
    type: z.literal('plugin-ui.view-state-changed'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    state: pluginUiViewStateSchema,
  }),
  /** The Host resized the view (debounced); the plugin may relayout. */
  z.strictObject({
    type: z.literal('plugin-ui.view-resized'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    width: z.number().int().nonnegative(),
    height: z.number().int().nonnegative(),
  }),
  /** The Host unmounted the view (surface closed, scope changed, app quit). */
  z.strictObject({
    type: z.literal('plugin-ui.view-unmounted'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
  }),
  /**
   * Dialog-only: the Host hands the `serpent.ui.openDialog` payload to the
   * freshly-ready dialog frame.
   */
  z.strictObject({
    type: z.literal('plugin-ui.dialog-payload'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
    payload: pluginUiViewStateSchema,
  }),
  /** Dialog-only: the host footer asked the iframe to submit its current form. */
  z.strictObject({
    type: z.literal('plugin-ui.dialog-request-submit'),
    contributionId: contributionIdSchema,
    instanceId: instanceIdSchema,
  }),
  z.strictObject({
    type: z.literal('plugin-ui.command-result'),
    requestId: requestIdSchema,
    ok: z.boolean(),
    data: pluginUiRpcPayloadSchema.optional(),
    errorCode: z.string().min(1).max(128).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin-ui.storage.result'),
    requestId: requestIdSchema,
    ok: z.boolean(),
    value: pluginUiStructuredValueSchema.optional(),
    deleted: z.boolean().optional(),
    keys: z.array(z.string().min(1).max(128)).optional(),
    documents: z.array(z.string().min(1).max(128)).optional(),
    errorCode: z.string().min(1).max(128).optional(),
  }),
  /** Host requests the plugin view to flush unsaved changes before leaving or closing. */
  z.strictObject({
    type: z.literal('plugin-ui.request-save'),
    requestId: requestIdSchema,
  }),
]);
export type PluginUiHostMessage = z.infer<typeof pluginUiHostMessageSchema>;

export function parsePluginUiIframeMessage(input: unknown): PluginUiIframeMessage {
  return pluginUiIframeMessageSchema.parse(input);
}

export function parsePluginUiHostMessage(input: unknown): PluginUiHostMessage {
  return pluginUiHostMessageSchema.parse(input);
}

/**
 * Sandboxed iframes without allow-same-origin normally report an opaque
 * `null` origin. Chromium custom-scheme documents (serpent-plugin://) may
 * instead report the scheme+host origin even inside allow-scripts sandboxes.
 * Source identity remains mandatory either way.
 */
export function isTrustedPluginUiMessage(input: {
  origin: string;
  source: unknown;
  expectedOrigin: string;
  expectedSource: unknown;
  /** Optional `serpent-plugin://<pluginId>` origin accepted from plugin UI frames. */
  expectedPluginOrigin?: string;
}): boolean {
  if (input.source !== input.expectedSource) return false;
  if (input.origin === input.expectedOrigin) return true;
  if (input.expectedPluginOrigin !== undefined && input.origin === input.expectedPluginOrigin) {
    return true;
  }
  return false;
}
