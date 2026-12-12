import type { IpcMain, WebContents } from 'electron';
import { randomUUID } from 'node:crypto';

import type { AutomationCommandGateway } from '../automation/command-gateway';
import {
  automationScriptCancelInputSchema,
  automationScriptCommandInputSchema,
  automationScriptCompleteInputSchema,
  automationScriptExecuteInputSchema,
  automationScriptHistoryInputSchema,
  automationScriptUndoInputSchema,
  automationScriptSaveInputSchema,
  automationScriptStartInputSchema,
  automationRecentScriptOpenInputSchema,
  type AutomationScriptCommandResult,
  type AutomationScriptCommandId,
  type AutomationScriptExecuteResult,
  type AutomationScriptHistoryResult,
  type AutomationScriptStartResult,
  type AutomationScriptUndoResult,
  type AutomationRecentScriptsListResult,
} from '../shared/automation-script-api';
import { createPublicError, toPublicError } from '../shared/protocol/errors';
import {
  automationScriptHostErrorSchema,
  AutomationScriptHostCommandError,
} from '../shared/automation-host-command-error';
import {
  AUTOMATION_SCRIPT_OPEN_CHANNEL,
  AUTOMATION_SCRIPT_SAVE_CHANNEL,
  AUTOMATION_SCRIPT_CANCEL_CHANNEL,
  AUTOMATION_SCRIPT_COMMAND_CHANNEL,
  AUTOMATION_SCRIPT_COMPLETE_CHANNEL,
  AUTOMATION_SCRIPT_EXECUTE_CHANNEL,
  AUTOMATION_SCRIPT_HISTORY_CHANNEL,
  AUTOMATION_SCRIPT_START_CHANNEL,
  AUTOMATION_SCRIPT_UNDO_CHANNEL,
  AUTOMATION_SCRIPT_RECENT_LIST_CHANNEL,
  AUTOMATION_SCRIPT_RECENT_OPEN_CHANNEL,
} from '../shared/protocol/channels';
import type { LibraryWorkerClient } from './worker-client';
import type { DesktopUserState } from '../shared/desktop-user-state';
import type { AutomationExecutionJournal } from './automation-execution-journal';
import type { ScriptRuntimeExecutor } from './script-runtime-supervisor';
import type { AutomationScriptFileService } from './automation-script-file-service';
import { inferScriptCapabilities } from './automation-script-capabilities';
import { normalizeAutomationAssetSearchInput } from './normalize-automation-asset-search-input';

type AppLogger = {
  error(scope: string, error: unknown, context?: Record<string, unknown>): void;
  info(scope: string, message: string, context?: Record<string, unknown>): void;
};

export interface AutomationScriptIpcOptions {
  ipcMain: IpcMain;
  isAuthorizedSender(sender: WebContents): boolean;
  workerClient(): LibraryWorkerClient | undefined;
  journal(): AutomationExecutionJournal | undefined;
  gateway(): AutomationCommandGateway | undefined;
  runtime(): ScriptRuntimeExecutor | undefined;
  scriptFiles?(): AutomationScriptFileService | undefined;
  confirmDesktopWrite(): Promise<boolean>;
  logger(): AppLogger | undefined;
  undoGroup?(): AutomationUndoRecoveryHandler | undefined;
  getDesktopState?(): DesktopUserState | undefined;
}

export interface AutomationUndoRecoveryHandler {
  recover(input: {
    undoGroupId: string;
    libraryId: string;
    items: readonly { kind: string; reference: string; reversible: boolean }[];
  }): Promise<{ undoneCount: number; skippedCount: number }>;
}

/**
 * Renderer code never receives an automation execution context. Each command
 * is checked against Main-owned execution ownership and the journal resolves
 * its real library/capabilities before the Gateway builds a Worker request.
 */
export function registerAutomationScriptIpc(options: AutomationScriptIpcOptions): void {
  const owners = new Map<string, {
    senderId: number;
    source: string;
    libraryId: string | null;
    selectedAssetIds?: readonly string[];
  }>();
  const completedOwners = new Map<string, number>();
  const sessionsBySender = new Map<number, string>();
  const observedSenders = new Set<number>();
  const runningRuntimeExecutionIds = new Set<string>();

  /**
   * A Console execution is only valid while its renderer session exists. This
   * covers renderer crashes, dev reloads and application shutdown paths that
   * cannot send the normal `complete`/`cancel` IPC request. `cancel` aborts
   * any Gateway wait through the journal-owned AbortSignal before the owner
   * entry is released.
   */
  const endSenderSession = (senderId: number): void => {
    sessionsBySender.delete(senderId);
    observedSenders.delete(senderId);
    options.scriptFiles?.()?.releaseSender(senderId);
    const journal = options.journal();
    for (const [executionId, owner] of owners) {
      if (owner.senderId !== senderId) continue;
      journal?.cancel(executionId);
      const gateway = options.gateway();
      if (gateway) void gateway.completeExecutionHistoryGroup(executionId);
      owners.delete(executionId);
    }
    for (const [executionId, ownerSenderId] of completedOwners) {
      if (ownerSenderId === senderId) completedOwners.delete(executionId);
    }
  };

  const observeSender = (sender: WebContents): void => {
    if (observedSenders.has(sender.id)) return;
    observedSenders.add(sender.id);
    sender.once('destroyed', () => endSenderSession(sender.id));
  };

  const sessionFor = (senderId: number): string => {
    const existing = sessionsBySender.get(senderId);
    if (existing) return existing;
    const sessionId = randomUUID();
    sessionsBySender.set(senderId, sessionId);
    return sessionId;
  };

  const owned = (executionId: string, senderId: number): boolean => owners.get(executionId)?.senderId === senderId;

  options.ipcMain.handle(AUTOMATION_SCRIPT_OPEN_CHANNEL, async (event): Promise<unknown> => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, code: 'io-failed' };
    observeSender(event.sender);
    const files = options.scriptFiles?.();
    return files ? files.open(event.sender.id) : { ok: false, code: 'io-failed' };
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_SAVE_CHANNEL, async (event, input: unknown): Promise<unknown> => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, code: 'io-failed' };
    observeSender(event.sender);
    const parsed = automationScriptSaveInputSchema.safeParse(input);
    const files = options.scriptFiles?.();
    if (!parsed.success || !files) return { ok: false, code: 'io-failed' };
    return files.save({ senderId: event.sender.id, source: parsed.data.source });
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_RECENT_LIST_CHANNEL, (event): AutomationRecentScriptsListResult => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, code: 'io-failed' };
    observeSender(event.sender);
    const files = options.scriptFiles?.();
    if (!files) return { ok: false, code: 'io-failed' };
    return { ok: true, entries: files.listRecent() };
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_RECENT_OPEN_CHANNEL, async (event, input: unknown): Promise<unknown> => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, code: 'io-failed' };
    observeSender(event.sender);
    const parsed = automationRecentScriptOpenInputSchema.safeParse(input);
    const files = options.scriptFiles?.();
    if (!parsed.success || !files) return { ok: false, code: 'io-failed' };
    return files.openRecent(event.sender.id, parsed.data.handle);
  });

  /**
   * Every Sandbox → host call still goes through the same renderer-facing
   * command policy. Keeping this parsing beside the legacy explicit-command
   * endpoint prevents the two execution paths from drifting on search syntax,
   * Gateway errors, or authorization.
   */
  const executeOwnedCommand = async (
    executionId: string,
    commandId: AutomationScriptCommandId,
    rawInput: unknown,
  ): Promise<AutomationScriptCommandResult> => {
    const gateway = options.gateway();
    if (!gateway) {
      options.logger()?.error(
        'automation.script.gateway-unavailable',
        new Error('The command gateway is not available; script command was rejected.'),
        { executionId, commandId },
      );
      return { ok: false, error: createPublicError('INTERNAL_ERROR') };
    }
    const commandInput = commandId === 'asset.search'
      ? normalizeAutomationAssetSearchInput(rawInput)
      : rawInput;
    if (commandInput === undefined) {
      return { ok: false, error: createPublicError('INVALID_SEARCH_QUERY') };
    }
    const result = await gateway.execute({
      apiVersion: 1,
      commandId,
      executionId,
      input: commandInput,
    });
    if (!result.ok) {
      // Serpent-8b5b.2: critical operations are MCP-only by registry
      // declaration, so scripts cannot receive a challenge outcome; map any
      // such outcome defensively instead of dereferencing a missing error.
      let error: unknown;
      if ('challenge' in result && result.challenge !== undefined) {
        error = createPublicError('INTERNAL_ERROR');
      } else {
        error = (result as { error: unknown }).error;
      }
      const failure = automationScriptHostErrorSchema.safeParse(error);
      if (!failure.success) {
        options.logger()?.error('automation.script.invalid-command-error', failure.error, {
          executionId,
          commandId,
        });
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      return { ok: false, error: failure.data };
    }
    return {
      ok: true,
      result: result.result,
      ...(result.historyEntryId === undefined ? {} : { historyEntryId: result.historyEntryId }),
      ...(result.undoGroupId === undefined ? {} : { undoGroupId: result.undoGroupId }),
    };
  };

  const completeHistoryGroup = async (executionId: string): Promise<void> => {
    const gateway = options.gateway();
    if (!gateway) return;
    const completed = await gateway.completeExecutionHistoryGroup(executionId);
    if (completed === false) {
      options.logger()?.error(
        'automation.history-group.complete-failed',
        new Error('The Worker-owned script history group could not be completed.'),
        { executionId },
      );
    }
  };

  options.ipcMain.handle(AUTOMATION_SCRIPT_START_CHANNEL, async (event, input: unknown): Promise<AutomationScriptStartResult> => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, error: createPublicError('INTERNAL_ERROR') };
    observeSender(event.sender);
    const parsed = automationScriptStartInputSchema.safeParse(input);
    const worker = options.workerClient();
    const journal = options.journal();
    if (!parsed.success || !worker || !journal || !options.gateway() || !options.runtime()) {
      return { ok: false, error: createPublicError('INTERNAL_ERROR') };
    }
    try {
      if (parsed.data.libraryId !== null) {
        const libraries = await worker.request({ type: 'library.list' });
        if (!libraries.ok || libraries.type !== 'library.list'
          || !libraries.libraries.some((library) => library.libraryId === parsed.data.libraryId)) {
          return { ok: false, error: createPublicError('LIBRARY_NOT_OPEN') };
        }
      }
      const savedScript = parsed.data.scriptId === undefined
        ? undefined
        : options.scriptFiles?.()?.resolveForExecution({
          senderId: event.sender.id,
          scriptId: parsed.data.scriptId,
          source: parsed.data.source,
        });
      if (parsed.data.scriptId !== undefined && savedScript === undefined) {
        options.logger()?.error(
          'automation.script.resolve-failed',
          new Error('A saved script referenced by id could not be resolved for execution.'),
          { scriptId: parsed.data.scriptId },
        );
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      const source = savedScript === undefined ? 'desktop-console' : 'script';
      const sessionId = source === 'desktop-console' ? sessionFor(event.sender.id) : undefined;
      const inferredCapabilities = inferScriptCapabilities(parsed.data.source);
      const declaredCapabilities = [
        'library.read',
        'history.write',
        'folder.read',
        'folder.write',
        'asset.read',
        'content.read',
        ...(inferredCapabilities.includes('content.write') ? (['content.write'] as const) : []),
        'metadata.read',
        'tag.read',
        'tag.write',
        'collection.read',
        'collection.write',
        'job.read',
        'job.manage',
        'ai.enqueue',
        'metadata.write',
        'file.rename',
        'file.move',
        'trash.write',
        'clipboard.write',
        'library.create',
        'file.import',
        'ui.notify',
        'ui.workspace',
      ] as const;
      const created = journal.create({
        source,
        libraryId: parsed.data.libraryId,
        scriptSource: parsed.data.source,
        ...(sessionId === undefined ? {} : { sessionId }),
        declaredCapabilities,
      });
      const started = journal.start(created.executionId);
      if (started?.status === 'awaiting-authorization') {
        // Main creates an auditable execution before asking the user. If the
        // dialog is declined it is explicitly cancelled rather than silently
        // vanishing; saved scripts retain a grant only after this confirmation.
        if (!await options.confirmDesktopWrite()) {
          journal.cancel(created.executionId);
          return { ok: false, error: createPublicError('CANCELLED') };
        }
        const authorized = journal.authorizeFromDesktop({
          executionId: created.executionId,
          persistence: source === 'script' ? 'saved-script' : 'session',
        });
        if (!authorized.ok) return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      if (journal.get(created.executionId)?.status !== 'running') {
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      owners.set(created.executionId, {
        senderId: event.sender.id,
        source: parsed.data.source,
        libraryId: parsed.data.libraryId,
        ...(parsed.data.selectedAssetIds === undefined ? {} : { selectedAssetIds: parsed.data.selectedAssetIds }),
      });
      return {
        ok: true,
        executionId: created.executionId,
        logId: created.logId,
        capabilities: [...declaredCapabilities],
      };
    } catch (error) {
      options.logger()?.error('automation.script.start-failed', error, { senderId: event.sender.id });
      return { ok: false, error: toPublicError(error) };
    }
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_EXECUTE_CHANNEL, async (event, input: unknown): Promise<AutomationScriptExecuteResult> => {
    if (!options.isAuthorizedSender(event.sender)) {
      return { ok: false, error: { code: 'RUNTIME_ERROR', message: 'The automation execution is unavailable.' } };
    }
    const parsed = automationScriptExecuteInputSchema.safeParse(input);
    const journal = options.journal();
    const runtime = options.runtime();
    if (!parsed.success || !journal || !runtime || !owned(parsed.data.executionId, event.sender.id)) {
      return { ok: false, error: { code: 'RUNTIME_ERROR', message: 'The automation execution is unavailable.' } };
    }
    const executionId = parsed.data.executionId;
    const owner = owners.get(executionId)!;
    if (runningRuntimeExecutionIds.has(executionId)) {
      return { ok: false, error: { code: 'RUNTIME_ERROR', message: 'The automation execution is already running.' } };
    }
    const context = journal.resolve(executionId);
    if (!context || !context.resourceBudget) {
      return { ok: false, error: { code: 'CANCELLED', message: 'The automation execution is no longer active.' } };
    }
    runningRuntimeExecutionIds.add(executionId);
    try {
      const desktopState = options.getDesktopState?.();
      const effectiveSelectedAssetIds = owner.selectedAssetIds && owner.selectedAssetIds.length > 0
        ? [...owner.selectedAssetIds]
        : desktopState && desktopState.hasOpenLibrary && desktopState.libraryId === owner.libraryId
          ? desktopState.viewer.open && desktopState.viewer.asset
            ? [desktopState.viewer.asset.assetId]
            : [...desktopState.selectedAssetIds]
          : [];

      const result = await runtime.run({
        executionId,
        source: owner.source,
        context: {
          trigger: 'manual',
          libraryId: owner.libraryId,
          ...(effectiveSelectedAssetIds.length > 0
            ? { selectedAssetIds: effectiveSelectedAssetIds }
            : {}),
          ...(desktopState === undefined ? {} : { desktopState }),
        },
        signal: context.abortSignal,
        limits: {
          cpuTimeoutMs: context.resourceBudget.maxCpuTimeMs,
          wallTimeoutMs: context.resourceBudget.maxWallTimeMs,
          memoryLimitBytes: context.resourceBudget.maxMemoryBytes,
          maxOutputBytes: context.resourceBudget.maxOutputBytes,
          maxPendingHostCalls: context.resourceBudget.maxConcurrentCommands,
          maxPendingGuestPromises: context.resourceBudget.maxPendingPromises,
        },
        host: {
          execute: async (commandId, commandInput) => {
            const command = await executeOwnedCommand(executionId, commandId, commandInput);
            if (!command.ok) throw new AutomationScriptHostCommandError(command.error);
            return command.result;
          },
        },
      });
      const record = journal.get(executionId);
      if (record?.status === 'running' || record?.status === 'awaiting-approval') {
        if (result.ok) {
          const status = record.failedCommandCount > 0 ? 'partially-succeeded' : 'succeeded';
          await completeHistoryGroup(executionId);
          journal.complete(executionId, {
            status,
            summary: { succeeded: record.succeededCommandCount, failed: record.failedCommandCount },
          });
        } else if (result.error.code === 'CANCELLED') {
          await completeHistoryGroup(executionId);
          journal.cancel(executionId);
        } else if (result.error.code === 'WALL_TIMEOUT') {
          await completeHistoryGroup(executionId);
          journal.complete(executionId, {
            status: 'timed-out',
            failureCode: 'AUTOMATION_TIMED_OUT',
            summary: { succeeded: record.succeededCommandCount, failed: record.failedCommandCount },
          });
        } else {
          await completeHistoryGroup(executionId);
          journal.complete(executionId, {
            status: 'failed',
            summary: { succeeded: record.succeededCommandCount, failed: record.failedCommandCount },
          });
        }
      }
      return result.ok
        ? { ok: true, value: result.value, output: result.output }
        : { ok: false, error: result.error };
    } catch (error) {
      options.logger()?.error('automation.script.runtime-failed', error, { executionId });
      const record = journal.get(executionId);
      if (record?.status === 'running' || record?.status === 'awaiting-approval') {
        await completeHistoryGroup(executionId);
        journal.complete(executionId, {
          status: 'failed',
          summary: { succeeded: record.succeededCommandCount, failed: record.failedCommandCount },
        });
      }
      return { ok: false, error: { code: 'RUNTIME_ERROR', message: 'The isolated script runtime could not complete.' } };
    } finally {
      runningRuntimeExecutionIds.delete(executionId);
      completedOwners.set(executionId, event.sender.id);
      owners.delete(executionId);
    }
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_COMMAND_CHANNEL, async (event, input: unknown): Promise<AutomationScriptCommandResult> => {
    if (!options.isAuthorizedSender(event.sender)) return { ok: false, error: createPublicError('INTERNAL_ERROR') };
    const parsed = automationScriptCommandInputSchema.safeParse(input);
    if (!parsed.success || !owned(parsed.data.executionId, event.sender.id)) {
      return { ok: false, error: createPublicError('INTERNAL_ERROR') };
    }
    return executeOwnedCommand(parsed.data.executionId, parsed.data.commandId, parsed.data.input);
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_COMPLETE_CHANNEL, async (event, input: unknown): Promise<void> => {
    if (!options.isAuthorizedSender(event.sender)) return;
    const parsed = automationScriptCompleteInputSchema.safeParse(input);
    const journal = options.journal();
    if (!parsed.success || !journal || !owned(parsed.data.executionId, event.sender.id)
      || runningRuntimeExecutionIds.has(parsed.data.executionId)) return;
    const record = journal.get(parsed.data.executionId);
    if (!record) return;
    await completeHistoryGroup(parsed.data.executionId);
    journal.complete(parsed.data.executionId, {
      status: parsed.data.cancelled ? 'cancelled' : (parsed.data.succeeded ? 'succeeded' : 'failed'),
      summary: {
        succeeded: record.succeededCommandCount,
        failed: record.failedCommandCount,
      },
    });
    completedOwners.set(parsed.data.executionId, event.sender.id);
    owners.delete(parsed.data.executionId);
  });

  options.ipcMain.handle(AUTOMATION_SCRIPT_CANCEL_CHANNEL, async (event, input: unknown): Promise<void> => {
    if (!options.isAuthorizedSender(event.sender)) return;
    const parsed = automationScriptCancelInputSchema.safeParse(input);
    const journal = options.journal();
    if (!parsed.success || !journal || !owned(parsed.data.executionId, event.sender.id)) return;
    await completeHistoryGroup(parsed.data.executionId);
    journal.cancel(parsed.data.executionId);
    owners.delete(parsed.data.executionId);
  });

  options.ipcMain.handle(
    AUTOMATION_SCRIPT_UNDO_CHANNEL,
    async (event, input: unknown): Promise<AutomationScriptUndoResult> => {
      if (!options.isAuthorizedSender(event.sender)) {
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      const parsed = automationScriptUndoInputSchema.safeParse(input);
      const journal = options.journal();
      const worker = options.workerClient();
      if (!parsed.success || !journal) {
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      const senderId = owners.get(parsed.data.executionId)?.senderId
        ?? completedOwners.get(parsed.data.executionId);
      if (senderId !== event.sender.id) {
        return { ok: false, error: createPublicError('AUTOMATION_UNDO_GROUP_NOT_FOUND') };
      }

      // Unified history is the primary route.  A script execution records
      // only Worker-owned receipts in Main; undoing them goes back through the
      // same public history command used by Desktop and MCP.  The legacy
      // UndoGroup branch below remains solely for
      // persisted executions created before the Worker history migration.
      const historyEntryIds = [...new Set(journal.listHistoryEntryIds(parsed.data.executionId))];
      if (parsed.data.undoGroupId === undefined && historyEntryIds.length > 0) {
        const record = journal.get(parsed.data.executionId);
        if (!worker || record?.libraryId === null || record?.libraryId === undefined) {
          return { ok: false, error: createPublicError('AUTOMATION_UNDO_NOT_AVAILABLE') };
        }
        if (historyEntryIds.length !== 1) {
          // A current execution has exactly one Worker-owned group receipt.
          // Multiple receipts only describe a legacy execution; never replay
          // inverse operations from Main to approximate grouped undo.
          return { ok: false, error: createPublicError('AUTOMATION_UNDO_NOT_AVAILABLE') };
        }
        const historyEntryId = historyEntryIds[0]!;
        try {
          const result = await worker.request({
            type: 'history.undo',
            libraryId: record.libraryId,
            expectedHistoryEntryId: historyEntryId,
          });
          if (!result.ok || result.type !== 'history.undone') {
            throw new Error('The Worker could not undo the script history group.');
          }
          journal.consumeHistoryEntry(parsed.data.executionId, historyEntryId);
          return {
            ok: true,
            historyEntryIds: [historyEntryId],
            undoneCount: result.affectedCount,
            skippedCount: 0,
          };
        } catch (error) {
          options.logger()?.error('automation.history-undo.failed', error, {
            executionId: parsed.data.executionId,
            requestedCount: historyEntryIds.length,
          });
          return { ok: false, error: createPublicError('AUTOMATION_UNDO_STALE') };
        }
      }

      const recovery = options.undoGroup?.();
      if (!recovery) {
        return { ok: false, error: createPublicError('AUTOMATION_UNDO_GROUP_NOT_FOUND') };
      }
      const group = parsed.data.undoGroupId === undefined
        ? journal.listUndoGroups()
          .filter((candidate) => candidate.executionId === parsed.data.executionId)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0]
        : journal.getUndoGroup(parsed.data.undoGroupId);
      if (!group || group.executionId !== parsed.data.executionId) {
        return { ok: false, error: createPublicError('AUTOMATION_UNDO_GROUP_NOT_FOUND') };
      }
      if (!group.undoable) {
        return { ok: false, error: createPublicError('AUTOMATION_UNDO_NOT_AVAILABLE') };
      }
      try {
        const result = await recovery.recover({
          undoGroupId: group.undoGroupId,
          libraryId: group.libraryId,
          items: group.items,
        });
        journal.consumeUndoGroup(group.undoGroupId);
        return { ok: true, undoGroupId: group.undoGroupId, ...result };
      } catch (error) {
        options.logger()?.error('automation.undo.failed', error, {
          executionId: group.executionId,
          undoGroupId: group.undoGroupId,
        });
        return { ok: false, error: createPublicError('AUTOMATION_UNDO_STALE') };
      }
    },
  );

  options.ipcMain.handle(
    AUTOMATION_SCRIPT_HISTORY_CHANNEL,
    (event, input: unknown): AutomationScriptHistoryResult => {
      if (!options.isAuthorizedSender(event.sender)) {
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      const parsed = automationScriptHistoryInputSchema.safeParse(input);
      const journal = options.journal();
      if (!parsed.success || !journal) {
        return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
      const entries = journal.list(parsed.data.libraryId)
        .slice()
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, parsed.data.limit)
        .map((record) => ({
          executionId: record.executionId,
          logId: record.logId,
          source: record.source,
          status: record.status,
          commandCount: record.commandCount,
          succeededCommandCount: record.succeededCommandCount,
          failedCommandCount: record.failedCommandCount,
          failureCode: record.failureCode,
          createdAt: record.createdAt,
          finishedAt: record.finishedAt,
        }));
      return { ok: true, entries };
    },
  );
}
