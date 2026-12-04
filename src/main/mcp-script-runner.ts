import type { AutomationCommandGateway } from '../automation/command-gateway';
import type {
  SerpentMcpScriptRunInput,
  SerpentMcpScriptRunResult,
  SerpentMcpScriptRunner,
} from '../mcp/create-serpent-mcp-server';
import {
  AutomationScriptHostCommandError,
  automationScriptHostErrorSchema,
} from '../shared/automation-host-command-error';
import { automationScriptCommandIdSchema } from '../shared/automation-script-api';
import { createPublicError } from '../shared/protocol/errors';
import {
  SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES,
  utf8ByteLength,
} from '../shared/script-sandbox-limits';
import {
  AutomationExecutionJournalError,
  type AutomationExecutionJournal,
} from './automation-execution-journal';
import {
  inferScriptCapabilities,
  validateScriptAllowedCapabilities,
} from './automation-script-capabilities';
import type { EmbeddedMcpWorkerClient } from './embedded-mcp-server';
import type { DesktopUserState } from '../shared/desktop-user-state';
import type { McpScriptApprovalRequestInput } from './mcp-script-approval-prompt';
import { normalizeAutomationAssetSearchInput } from './normalize-automation-asset-search-input';
import type { ScriptRuntimeExecutor } from './script-runtime-supervisor';

type MaybeGetter<T> = T | (() => T | undefined);

function resolveMaybeGetter<T>(value: MaybeGetter<T>): T | undefined {
  return typeof value === 'function' ? (value as () => T | undefined)() : value;
}

export interface McpScriptApprovalBrokerLike {
  request(input: McpScriptApprovalRequestInput, signal?: AbortSignal): Promise<boolean>;
}

export interface McpScriptRunnerLogger {
  info(scope: string, message: string, context?: Record<string, unknown>): void;
  error(scope: string, error: unknown, context?: Record<string, unknown>): void;
}

export interface MainMcpScriptRunnerOptions {
  workerClient: MaybeGetter<EmbeddedMcpWorkerClient>;
  journal: MaybeGetter<AutomationExecutionJournal>;
  gateway: MaybeGetter<AutomationCommandGateway>;
  runtime: MaybeGetter<ScriptRuntimeExecutor>;
  approvalBroker: McpScriptApprovalBrokerLike;
  getDesktopState?: MaybeGetter<DesktopUserState>;
  logger?: McpScriptRunnerLogger;
}

async function executeScriptHostCommand(
  gateway: AutomationCommandGateway,
  executionId: string,
  commandId: unknown,
  rawInput: unknown,
): Promise<unknown> {
  const parsedCommand = automationScriptCommandIdSchema.safeParse(commandId);
  if (!parsedCommand.success) {
    throw new AutomationScriptHostCommandError(createPublicError('INTERNAL_ERROR'));
  }
  const commandInput = parsedCommand.data === 'asset.search'
    ? normalizeAutomationAssetSearchInput(rawInput)
    : rawInput;
  if (commandInput === undefined) {
    throw new AutomationScriptHostCommandError(createPublicError('INVALID_SEARCH_QUERY'));
  }
  const result = await gateway.execute({
    apiVersion: 1,
    commandId: parsedCommand.data,
    executionId,
    input: commandInput,
  });
  if (!result.ok) {
    const rawError = 'challenge' in result && result.challenge !== undefined
      ? createPublicError('INTERNAL_ERROR')
      : (result as { error: unknown }).error;
    const failure = automationScriptHostErrorSchema.safeParse(rawError);
    throw new AutomationScriptHostCommandError(
      failure.success ? failure.data : createPublicError('INTERNAL_ERROR'),
    );
  }
  return result.result;
}

async function completeGatewayHistoryGroup(
  gateway: AutomationCommandGateway,
  executionId: string,
  logger?: McpScriptRunnerLogger,
): Promise<void> {
  try {
    const completed = await gateway.completeExecutionHistoryGroup(executionId);
    if (completed === false) {
      logger?.error(
        'mcp.script.history-group-complete-failed',
        new Error('The Worker-owned script history group could not be completed.'),
        { executionId },
      );
    }
  } catch (error) {
    logger?.error('mcp.script.history-group-complete-failed', error, { executionId });
  }
}

export function createMainMcpScriptRunner(
  options: MainMcpScriptRunnerOptions,
): SerpentMcpScriptRunner {
  return {
    async runScript(input: SerpentMcpScriptRunInput): Promise<SerpentMcpScriptRunResult> {
      if (input.signal?.aborted) {
        return {
          ok: false,
          code: 'CANCELLED',
          message: 'The MCP script execution was cancelled.',
        };
      }
      const libraryId = typeof input.libraryId === 'string' ? input.libraryId.trim() : '';
      if (libraryId.length === 0) {
        return {
          ok: false,
          code: 'MCP_LIBRARY_TARGET_REQUIRED',
          message: 'serpent_script_run requires a non-empty libraryId.',
        };
      }
      if (typeof input.source !== 'string' || input.source.trim().length === 0) {
        return {
          ok: false,
          code: 'AUTOMATION_INVALID_REQUEST',
          message: 'serpent_script_run requires non-empty script source.',
        };
      }
      if (utf8ByteLength(input.source) > SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES) {
        return {
          ok: false,
          code: 'SOURCE_TOO_LARGE',
          message: 'The script exceeds the 64 KB source limit.',
        };
      }

      const worker = resolveMaybeGetter(options.workerClient);
      const journal = resolveMaybeGetter(options.journal);
      const gateway = resolveMaybeGetter(options.gateway);
      const runtime = resolveMaybeGetter(options.runtime);
      if (!worker || !journal || !gateway || !runtime) {
        return {
          ok: false,
          code: 'WORKER_UNAVAILABLE',
          message: 'Serpent automation services are unavailable.',
        };
      }

      let librariesResult: Awaited<ReturnType<EmbeddedMcpWorkerClient['request']>>;
      try {
        librariesResult = await worker.request({ type: 'library.list' });
      } catch (error) {
        options.logger?.error('mcp.script.library-list-failed', error, { libraryId });
        return {
          ok: false,
          code: 'WORKER_UNAVAILABLE',
          message: 'The library service could not be reached.',
        };
      }

      if (
        !librariesResult.ok
        || librariesResult.type !== 'library.list'
        || !Array.isArray(librariesResult.libraries)
      ) {
        return {
          ok: false,
          code: 'LIBRARY_NOT_FOUND',
          message: 'The requested library could not be verified.',
        };
      }
      const targetLibrary = librariesResult.libraries.find(
        (candidate) => candidate.libraryId === libraryId,
      );
      if (!targetLibrary) {
        return {
          ok: false,
          code: 'LIBRARY_NOT_FOUND',
          message: 'The requested library is not open in Serpent.',
        };
      }
      if (input.signal?.aborted) {
        return {
          ok: false,
          code: 'CANCELLED',
          message: 'The MCP script execution was cancelled.',
        };
      }

      const inferredCapabilities = inferScriptCapabilities(input.source);
      const capabilityCheck = validateScriptAllowedCapabilities(inferredCapabilities);
      if (!capabilityCheck.ok) {
        return {
          ok: false,
          code: 'AUTOMATION_CAPABILITY_DENIED',
          message: `The script requests disallowed capabilities: ${capabilityCheck.rejected.join(', ')}.`,
        };
      }
      const capabilities = capabilityCheck.capabilities;

      const clientName = input.clientName.trim().slice(0, 128) || 'MCP Client';
      const libraryName = targetLibrary.displayName.trim().slice(0, 255) || libraryId;
      const trimmedDescription = input.description?.trim();
      const description = trimmedDescription && trimmedDescription.length > 0
        ? trimmedDescription.slice(0, 500)
        : undefined;

      const approved = await options.approvalBroker.request(
        {
          clientName,
          libraryId,
          libraryName,
          ...(description === undefined ? {} : { description }),
          source: input.source,
          capabilities,
        },
        input.signal,
      );
      if (!approved) {
        return {
          ok: false,
          code: 'MCP_SCRIPT_APPROVAL_DENIED',
          message: 'Script execution was declined or timed out by the desktop user.',
        };
      }
      if (input.signal?.aborted) {
        return {
          ok: false,
          code: 'CANCELLED',
          message: 'The MCP script execution was cancelled.',
        };
      }

      let executionId: string;
      let logId: string;
      try {
        const created = journal.create({
          source: 'mcp',
          libraryId,
          clientName,
          ...(input.clientCredentialId === undefined ? {} : { clientCredentialId: input.clientCredentialId }),
          scriptSource: input.source,
          declaredCapabilities: capabilities,
          initialGrantedCapabilities: capabilities,
        });
        executionId = created.executionId;
        logId = created.logId;
        journal.start(executionId);
      } catch (error) {
        options.logger?.error('mcp.script.journal-create-failed', error, { libraryId, clientName });
        if (error instanceof AutomationExecutionJournalError) {
          return {
            ok: false,
            code: error.code,
            message: error.message,
          };
        }
        return {
          ok: false,
          code: 'INTERNAL_ERROR',
          message: 'Could not create an automation execution record.',
        };
      }

      const execContext = journal.resolve(executionId);
      if (!execContext || !execContext.resourceBudget) {
        journal.cancel(executionId);
        return {
          ok: false,
          code: 'INTERNAL_ERROR',
          message: 'Automation execution context is unavailable.',
        };
      }

      const combinedSignal = input.signal === undefined
        ? execContext.abortSignal
        : execContext.abortSignal === undefined
          ? input.signal
          : AbortSignal.any([execContext.abortSignal, input.signal]);

      const desktopState = options.getDesktopState === undefined
        ? undefined
        : resolveMaybeGetter(options.getDesktopState);
      const effectiveSelectedAssetIds = input.selectedAssetIds && input.selectedAssetIds.length > 0
        ? [...input.selectedAssetIds]
        : desktopState && desktopState.hasOpenLibrary && desktopState.libraryId === libraryId
          ? desktopState.viewer.open && desktopState.viewer.asset
            ? [desktopState.viewer.asset.assetId]
            : [...desktopState.selectedAssetIds]
          : [];

      try {
        const runResult = await runtime.run({
          executionId,
          source: input.source,
          context: {
            trigger: 'manual',
            libraryId,
            ...(effectiveSelectedAssetIds.length > 0
              ? { selectedAssetIds: effectiveSelectedAssetIds }
              : {}),
            ...(desktopState === undefined ? {} : { desktopState }),
          },
          ...(combinedSignal === undefined ? {} : { signal: combinedSignal }),
          limits: {
            cpuTimeoutMs: execContext.resourceBudget.maxCpuTimeMs,
            wallTimeoutMs: execContext.resourceBudget.maxWallTimeMs,
            memoryLimitBytes: execContext.resourceBudget.maxMemoryBytes,
            maxOutputBytes: execContext.resourceBudget.maxOutputBytes,
            maxPendingHostCalls: execContext.resourceBudget.maxConcurrentCommands,
            maxPendingGuestPromises: execContext.resourceBudget.maxPendingPromises,
          },
          host: {
            execute: (commandId, commandInput) => executeScriptHostCommand(
              gateway,
              executionId,
              commandId,
              commandInput,
            ),
          },
        });

        await completeGatewayHistoryGroup(gateway, executionId, options.logger);
        const record = journal.get(executionId);
        if (record?.status === 'running' || record?.status === 'awaiting-approval') {
          if (runResult.ok) {
            const status = record.failedCommandCount > 0 ? 'partially-succeeded' : 'succeeded';
            journal.complete(executionId, {
              status,
              summary: {
                succeeded: record.succeededCommandCount,
                failed: record.failedCommandCount,
              },
            });
          } else if (runResult.error.code === 'CANCELLED') {
            journal.cancel(executionId);
          } else if (runResult.error.code === 'WALL_TIMEOUT') {
            journal.complete(executionId, {
              status: 'timed-out',
              failureCode: 'AUTOMATION_TIMED_OUT',
              summary: {
                succeeded: record.succeededCommandCount,
                failed: record.failedCommandCount,
              },
            });
          } else {
            journal.complete(executionId, {
              status: 'failed',
              summary: {
                succeeded: record.succeededCommandCount,
                failed: record.failedCommandCount,
              },
            });
          }
        }

        if (!runResult.ok) {
          return {
            ok: false,
            code: runResult.error.code,
            message: runResult.error.message,
            ...(runResult.error.guestStack === undefined ? {} : { guestStack: runResult.error.guestStack }),
          };
        }

        return {
          ok: true,
          executionId,
          logId,
          libraryId,
          value: runResult.value,
          output: runResult.output,
          grantedCapabilities: capabilities,
        };
      } catch (error) {
        options.logger?.error('mcp.script.runtime-failed', error, { executionId });
        await completeGatewayHistoryGroup(gateway, executionId, options.logger);
        const record = journal.get(executionId);
        if (record?.status === 'running' || record?.status === 'awaiting-approval') {
          journal.complete(executionId, {
            status: 'failed',
            summary: {
              succeeded: record.succeededCommandCount,
              failed: record.failedCommandCount,
            },
          });
        }
        return {
          ok: false,
          code: 'RUNTIME_ERROR',
          message: 'The isolated script runtime could not complete.',
        };
      }
    },
  };
}
