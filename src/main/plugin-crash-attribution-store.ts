import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { pluginIdSchema } from '../plugins/plugin-manifest';

const ATTRIBUTION_FILE_VERSION = 1 as const;
const MAX_ATTRIBUTION_RECORDS = 20;

export const pluginCrashAttributionReasonSchema = z.enum(['crashed', 'hung', 'startup-failed']);
export type PluginCrashAttributionReason = z.infer<typeof pluginCrashAttributionReasonSchema>;

export const pluginCrashAttributionRecordSchema = z.strictObject({
  pluginId: pluginIdSchema,
  pluginName: z.string().min(1).max(255),
  libraryId: z.string().min(1).max(255),
  packageHash: z.string().min(1).max(128),
  reason: pluginCrashAttributionReasonSchema,
  failureCode: z.string().min(1).max(128),
  occurredAt: z.string().min(1).max(64),
  sessionId: z.string().min(1).max(128),
});
export type PluginCrashAttributionRecord = z.infer<typeof pluginCrashAttributionRecordSchema>;

const attributionStoreDocumentSchema = z.strictObject({
  version: z.literal(ATTRIBUTION_FILE_VERSION),
  records: z.array(pluginCrashAttributionRecordSchema).max(MAX_ATTRIBUTION_RECORDS),
});

export function classifyPluginCrashReason(failureCode: string): PluginCrashAttributionReason {
  const normalized = failureCode.trim().toUpperCase();
  if (normalized.includes('HEARTBEAT') || normalized.includes('HANG') || normalized.includes('TIMEOUT')) {
    return 'hung';
  }
  if (normalized.includes('STARTUP') || normalized.includes('ACTIVATE')) {
    return 'startup-failed';
  }
  return 'crashed';
}

/**
 * Persists plugin crash/hang/startup-failure attribution in userData so the
 * next app launch can name the exact culprit plugin and offer 1-click disable.
 */
export class PluginCrashAttributionStore {
  readonly #filePath: string;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataDirectory: string) {
    this.#filePath = path.join(userDataDirectory, 'plugin-crash-attribution.json');
  }

  async record(input: {
    pluginId: string;
    pluginName: string;
    libraryId: string;
    packageHash: string;
    failureCode: string;
    reason?: PluginCrashAttributionReason;
    sessionId: string;
    occurredAt?: Date;
  }): Promise<PluginCrashAttributionRecord> {
    const record = pluginCrashAttributionRecordSchema.parse({
      pluginId: input.pluginId,
      pluginName: input.pluginName.trim() || input.pluginId,
      libraryId: input.libraryId,
      packageHash: input.packageHash,
      reason: input.reason ?? classifyPluginCrashReason(input.failureCode),
      failureCode: input.failureCode.trim().toUpperCase(),
      occurredAt: (input.occurredAt ?? new Date()).toISOString(),
      sessionId: input.sessionId,
    });
    await this.#enqueueWrite(async () => {
      const existing = await this.#readRecords();
      const filtered = existing.filter((entry) => entry.pluginId !== record.pluginId);
      const next = [record, ...filtered].slice(0, MAX_ATTRIBUTION_RECORDS);
      await this.#writeRecords(next);
    });
    return record;
  }

  async listPending(options?: { excludeSessionId?: string }): Promise<PluginCrashAttributionRecord[]> {
    const records = await this.#readRecords();
    if (options?.excludeSessionId === undefined) return records;
    return records.filter((record) => record.sessionId !== options.excludeSessionId);
  }

  async dismiss(pluginId: string): Promise<boolean> {
    let removed = false;
    await this.#enqueueWrite(async () => {
      const existing = await this.#readRecords();
      const next = existing.filter((record) => record.pluginId !== pluginId);
      removed = next.length !== existing.length;
      if (removed) {
        await this.#writeRecords(next);
      }
    });
    return removed;
  }

  async clearAll(): Promise<void> {
    await this.#enqueueWrite(async () => {
      await this.#writeRecords([]);
    });
  }

  async #enqueueWrite(task: () => Promise<void>): Promise<void> {
    const next = this.#writeQueue.then(task, task);
    this.#writeQueue = next.then(() => undefined, () => undefined);
    await next;
  }

  async #readRecords(): Promise<PluginCrashAttributionRecord[]> {
    try {
      const raw = await readFile(this.#filePath, 'utf8');
      const parsed = attributionStoreDocumentSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data.records : [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      return [];
    }
  }

  async #writeRecords(records: readonly PluginCrashAttributionRecord[]): Promise<void> {
    await mkdir(path.dirname(this.#filePath), { recursive: true });
    const serialized = `${JSON.stringify({
      version: ATTRIBUTION_FILE_VERSION,
      records,
    }, null, 2)}\n`;
    const stagingPath = `${this.#filePath}.staging-${randomUUID()}`;
    try {
      await writeFile(stagingPath, serialized, { encoding: 'utf8', mode: 0o600 });
      await rename(stagingPath, this.#filePath);
    } finally {
      await rm(stagingPath, { force: true });
    }
  }
}
