import { z } from 'zod';

import { pluginCauseChainSchema } from './plugin-domain-events';

/**
 * Phase D blocking onWill hooks. Decisions run during Execution Plan preflight,
 * never inside SQLite write transactions or filesystem critical sections.
 */

export const PLUGIN_HOOK_DEFAULT_TIMEOUT_MS = 2_000;
export const PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS = 500;

/** Plan-gated preflight hook events evaluated before SQLite/filesystem mutations. */
export const pluginHookEventSchema = z.enum(['asset.trash', 'asset.move', 'asset.rename']);
export type PluginHookEvent = z.infer<typeof pluginHookEventSchema>;

/** Map a plan-gated automation command ID to its preflight plugin hook event. */
export function pluginHookEventForCommand(commandId: string): PluginHookEvent | undefined {
  switch (commandId) {
    case 'asset.trash':
      return 'asset.trash';
    case 'asset.move':
      return 'asset.move';
    case 'asset.rename-file':
    case 'asset.rename-files':
      return 'asset.rename';
    default:
      return undefined;
  }
}

function isPathLikeValue(value: string): boolean {
  return value.includes('/') || value.includes('\\') || /^[A-Za-z]:/u.test(value);
}

function extractSafeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.trim().length > 0 && !isPathLikeValue(entry)) {
      result.push(entry);
    }
  }
  return result;
}

/**
 * Build a transport-safe summary payload for an onWill hook invocation.
 * Never exposes filesystem paths or raw filenames; caps `assetIds` at 500.
 */
export function buildPluginHookSummary(commandId: string, input: unknown): Record<string, unknown> {
  const record = input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};

  switch (commandId) {
    case 'asset.trash': {
      const assetIds = extractSafeIdList(record.assetIds);
      return {
        assetCount: assetIds.length,
        assetIds: assetIds.slice(0, PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS),
      };
    }
    case 'asset.move': {
      const assetIds = extractSafeIdList(record.assetIds);
      const rawTarget = record.targetFolderId;
      const hasSafeTarget = rawTarget === null
        || (typeof rawTarget === 'string' && rawTarget.trim().length > 0 && !isPathLikeValue(rawTarget));
      return {
        assetCount: assetIds.length,
        assetIds: assetIds.slice(0, PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS),
        ...(hasSafeTarget ? { targetFolderId: rawTarget } : {}),
      };
    }
    case 'asset.rename-file': {
      const rawId = record.assetId;
      const assetIds = typeof rawId === 'string' && rawId.trim().length > 0 && !isPathLikeValue(rawId)
        ? [rawId]
        : [];
      const hasNewName = (typeof record.newBaseName === 'string' && record.newBaseName.trim().length > 0)
        || (typeof record.newFileName === 'string' && record.newFileName.trim().length > 0);
      return {
        assetCount: assetIds.length,
        assetIds,
        newNameCount: hasNewName ? 1 : 0,
      };
    }
    case 'asset.rename-files': {
      const items = Array.isArray(record.items) ? record.items : [];
      const assetIds: string[] = [];
      let newNameCount = 0;
      for (const item of items) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
        const itemRecord = item as Record<string, unknown>;
        const rawId = itemRecord.assetId;
        if (typeof rawId === 'string' && rawId.trim().length > 0 && !isPathLikeValue(rawId)) {
          assetIds.push(rawId);
        }
        if (
          (typeof itemRecord.newBaseName === 'string' && itemRecord.newBaseName.trim().length > 0)
          || (typeof itemRecord.newFileName === 'string' && itemRecord.newFileName.trim().length > 0)
        ) {
          newNameCount += 1;
        }
      }
      return {
        assetCount: assetIds.length,
        assetIds: assetIds.slice(0, PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS),
        newNameCount,
      };
    }
    default:
      return {
        assetCount: 0,
        assetIds: [],
      };
  }
}

export const pluginHookDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('allow') }),
  z.strictObject({
    action: z.literal('warn'),
    message: z.string().min(1).max(512),
  }),
  z.strictObject({
    action: z.literal('block'),
    code: z.string().min(1).max(128),
    message: z.string().min(1).max(512),
  }),
]);
export type PluginHookDecision = z.infer<typeof pluginHookDecisionSchema>;

export const pluginHookContextSchema = z.strictObject({
  event: pluginHookEventSchema,
  libraryId: z.string().min(1).max(255),
  summary: z.record(z.string(), z.unknown()).default({}),
  causeChain: pluginCauseChainSchema,
});
export type PluginHookContext = z.infer<typeof pluginHookContextSchema>;

export const pluginHookInvokeSchema = z.strictObject({
  invokeId: z.string().uuid(),
  event: pluginHookEventSchema,
  context: pluginHookContextSchema,
});
export type PluginHookInvoke = z.infer<typeof pluginHookInvokeSchema>;

export function normalizePluginHookDecision(raw: unknown): PluginHookDecision {
  const parsed = pluginHookDecisionSchema.safeParse(raw);
  if (!parsed.success) return { action: 'allow' };
  return parsed.data;
}

export type PluginHookDecisionEntry = {
  pluginId: string;
  blockingDeclared: boolean;
  hasBlockingPermission: boolean;
  decision: PluginHookDecision;
  timedOut: boolean;
};

export type AggregatedPluginHookResult =
  | { outcome: 'allow'; warnings: string[] }
  | {
    outcome: 'block';
    warnings: string[];
    block: { pluginId: string; code: string; message: string };
  };

/**
 * Stable order: pluginId ascending. First authorized block wins; timeouts are
 * fail-open. Block without `hook.blocking` permission is ignored.
 */
export function aggregatePluginHookDecisions(
  entries: readonly PluginHookDecisionEntry[],
): AggregatedPluginHookResult {
  const ordered = [...entries].sort((left, right) => left.pluginId.localeCompare(right.pluginId));
  const warnings: string[] = [];
  for (const entry of ordered) {
    if (entry.timedOut) continue;
    if (entry.decision.action === 'warn') {
      warnings.push(`[${entry.pluginId}] ${entry.decision.message}`);
      continue;
    }
    if (entry.decision.action !== 'block') continue;
    if (!entry.blockingDeclared || !entry.hasBlockingPermission) continue;
    return {
      outcome: 'block',
      warnings,
      block: {
        pluginId: entry.pluginId,
        code: entry.decision.code,
        message: entry.decision.message,
      },
    };
  }
  return { outcome: 'allow', warnings };
}

export class PluginHookBlockedError extends Error {
  readonly publicCode = 'PLUGIN_HOOK_BLOCKED' as const;
  readonly pluginId: string;
  readonly hookCode: string;

  constructor(input: { pluginId: string; hookCode: string; message: string }) {
    super(input.message);
    this.name = 'PluginHookBlockedError';
    this.pluginId = input.pluginId;
    this.hookCode = input.hookCode;
  }
}

/**
 * Bounded queue for Host → guest hook invokes. Waiters receive null on close so
 * `hooks.__nextInvoke` can exit during deactivate.
 */
export function createPluginHookInvokeQueue(options?: {
  maxBuffered?: number;
}): {
  push(invoke: PluginHookInvoke): void;
  next(): Promise<PluginHookInvoke | null>;
  close(): void;
} {
  const maxBuffered = options?.maxBuffered ?? 16;
  const buffered: PluginHookInvoke[] = [];
  const waiters: Array<(value: PluginHookInvoke | null) => void> = [];
  let closed = false;

  return {
    push(invoke: PluginHookInvoke): void {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        waiter(invoke);
        return;
      }
      if (buffered.length >= maxBuffered) {
        buffered.shift();
      }
      buffered.push(invoke);
    },
    next(): Promise<PluginHookInvoke | null> {
      if (closed) return Promise.resolve(null);
      const bufferedInvoke = buffered.shift();
      if (bufferedInvoke !== undefined) return Promise.resolve(bufferedInvoke);
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    close(): void {
      if (closed) return;
      closed = true;
      buffered.length = 0;
      while (waiters.length > 0) {
        waiters.shift()?.(null);
      }
    },
  };
}
