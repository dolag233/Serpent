import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { AutomationCommandGateway, AutomationExecutionContext } from '../automation/command-gateway';
import { AUTOMATION_API_VERSION } from '../automation/command-registry';
import {
  SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES,
  utf8ByteLength,
} from '../shared/script-sandbox-limits';
import { callSerpentMcpTool, type SerpentMcpPluginToolBridge } from './call-tool';
import { shouldEmitCommandCompleted } from './command-completed-filter';
import type { PluginMcpToolDefinition } from './plugin-tool-catalog';
import { listSerpentMcpTools, mcpExposureAllowsWrite, type SerpentMcpToolExposure } from './tool-catalog';

export type SerpentMcpScriptRunInput = {
  libraryId: string;
  source: string;
  description?: string;
  selectedAssetIds?: readonly string[];
  clientName: string;
  clientCredentialId?: string;
  signal?: AbortSignal;
};

export type SerpentMcpScriptRunResult =
  | {
    ok: true;
    executionId: string;
    logId: string;
    libraryId: string;
    value: unknown;
    output: string[];
    grantedCapabilities: readonly string[];
  }
  | {
    ok: false;
    code: string;
    message: string;
    guestStack?: string;
  };

export interface SerpentMcpScriptRunner {
  runScript(input: SerpentMcpScriptRunInput): Promise<SerpentMcpScriptRunResult>;
}

const SERPENT_SCRIPT_RUN_TOOL = {
  name: 'serpent_script_run',
  description:
    'Run a custom TypeScript/JavaScript automation script in Serpent’s isolated QuickJS sandbox against an explicit open library. Always requires explicit human approval via a desktop dialog before execution.',
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false as const,
    required: ['libraryId', 'source'],
    properties: {
      libraryId: {
        type: 'string',
        minLength: 1,
        maxLength: 255,
        description: 'Explicit libraryId returned by serpent_library_list_open or serpent_library_create.',
      },
      source: {
        type: 'string',
        minLength: 1,
        maxLength: SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES,
        description: 'TypeScript or JavaScript source code using the serpent.* guest API.',
      },
      description: {
        type: 'string',
        maxLength: 500,
        description: 'Short human-readable explanation shown in the desktop approval dialog.',
      },
      selectedAssetIds: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 255 },
        maxItems: 500,
        description: 'Optional selected asset IDs exposed on the script trigger context. When omitted and Desktop has the target library open, inherits the user’s current Desktop selection or active Viewer asset.',
      },
    },
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
};

const serpentScriptRunArgsSchema = z.strictObject({
  libraryId: z.string().trim().min(1).max(255),
  source: z.string().min(1).refine((value) => value.trim().length > 0, {
    message: 'Script source must not be blank.',
  }),
  description: z.string().max(500).optional(),
  selectedAssetIds: z.array(z.string().trim().min(1).max(255)).max(500).optional(),
});

export type SerpentMcpSessionEvent =
  | { type: 'context-changed' }
  | { type: 'tools-changed' }
  | { type: 'library-changed'; libraryId: string; changeSequence: number };

export interface SerpentMcpSessionBackend {
  getExecutionContext(): AutomationExecutionContext | undefined;
  getToolExposure(): SerpentMcpToolExposure;
  getPluginTools(): SerpentMcpPluginToolBridge | undefined;
  getScriptRunner?(): SerpentMcpScriptRunner | undefined;
  /** Last known library change sequence for the response echo (ADR-0031 §2). */
  getLibraryChangeSequence?(libraryId: string): number | undefined;
  subscribe?(listener: (event: SerpentMcpSessionEvent) => void): () => void;
}

export type SerpentMcpServerOptions = {
  backend: SerpentMcpSessionBackend;
  gateway: AutomationCommandGateway;
  scriptRunner?: SerpentMcpScriptRunner;
  serverName?: string;
  serverVersion?: string;
  /**
   * Desktop feedback for MCP tool results (Serpent-fmbr): fired only when a
   * non-read command actually executed (two-phase challenge reports excluded),
   * with the structured result so the renderer can show the same toast as the
   * manual operation. Read-only and failed calls deliberately emit nothing.
   */
  onCommandCompleted?: (input: {
    commandId: string;
    result: unknown;
  }) => void;
};

/**
 * MCP clients receive this during initialize, so an Agent does not have to
 * infer Serpent's targeting and confirmation rules from tool names alone.
 */
export const SERPENT_MCP_INSTRUCTIONS = [
  'After initialize, call tools/list to discover the available Serpent tools.',
  'Call serpent_desktop_selection_get or serpent_desktop_state_get to inspect the user’s current Desktop library, active view/folder/search, selected assets/folders, and Viewer asset.',
  'Call serpent_library_list_open or serpent_library_list_recent to obtain a libraryId.',
  'Every library-scoped tool call must include that explicit libraryId; desktop focus is never an implicit target.',
  'Critical operations first return an exact challenge and require a second confirmation call.',
].join(' ');

export const DERIVATIVE_BASE64_OMITTED_PLACEHOLDER =
  '[omitted from text block; attached as MCP image content]' as const;

type McpToolContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

function toolResultText(payload: unknown): {
  content: McpToolContentBlock[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
} {
  const serialized = JSON.stringify(payload, null, 2);
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return {
      content: [{ type: 'text', text: serialized }],
      structuredContent: payload as Record<string, unknown>,
    };
  }
  return { content: [{ type: 'text', text: serialized }] };
}

function tryFormatDerivativeMultimodalResult(envelope: {
  ok: true;
  toolName: string;
  commandId?: string;
  plugin?: unknown;
  libraryId?: string;
  libraryChangeSequence?: number;
  result: unknown;
  historyEntryId?: string;
  undoGroupId?: string;
}): {
  content: McpToolContentBlock[];
  structuredContent: Record<string, unknown>;
} | undefined {
  if (envelope.commandId !== 'asset.derivative.read') return undefined;
  if (envelope.result === null || typeof envelope.result !== 'object' || Array.isArray(envelope.result)) {
    return undefined;
  }
  const record = envelope.result as Record<string, unknown>;
  const dataBase64 = record.dataBase64;
  const mimeType = record.mimeType;
  if (
    typeof dataBase64 !== 'string'
    || dataBase64.length === 0
    || typeof mimeType !== 'string'
    || !mimeType.startsWith('image/')
  ) {
    return undefined;
  }
  const compactResult: Record<string, unknown> = {
    ...record,
    dataBase64: DERIVATIVE_BASE64_OMITTED_PLACEHOLDER,
  };
  const compactEnvelope: Record<string, unknown> = {
    ok: true,
    toolName: envelope.toolName,
    commandId: envelope.commandId,
    ...(envelope.plugin === undefined ? {} : { plugin: envelope.plugin }),
    ...(envelope.libraryId === undefined ? {} : { libraryId: envelope.libraryId }),
    ...(envelope.libraryChangeSequence === undefined
      ? {}
      : { libraryChangeSequence: envelope.libraryChangeSequence }),
    result: compactResult,
    ...(envelope.historyEntryId === undefined ? {} : { historyEntryId: envelope.historyEntryId }),
    ...(envelope.undoGroupId === undefined ? {} : { undoGroupId: envelope.undoGroupId }),
  };
  return {
    content: [
      { type: 'text', text: JSON.stringify(compactEnvelope, null, 2) },
      { type: 'image', data: dataBase64, mimeType },
    ],
    structuredContent: compactEnvelope,
  };
}

/** Creates the only MCP protocol implementation used by Serpent. */
export function createSerpentMcpServer(options: SerpentMcpServerOptions): Server {
  const { backend, gateway } = options;
  const server = new Server(
    {
      name: options.serverName ?? 'serpent',
      version: options.serverVersion ?? String(AUTOMATION_API_VERSION),
    },
    {
      capabilities: { tools: { listChanged: true }, logging: {} },
      instructions: SERPENT_MCP_INSTRUCTIONS,
    },
  );

  const currentExposure = (): SerpentMcpToolExposure => backend.getToolExposure();
  const pluginTools = (): readonly PluginMcpToolDefinition[] => {
    const exposure = currentExposure();
    const writeEnabled = mcpExposureAllowsWrite(exposure);
    if (!writeEnabled) return [];
    // Plugin tools are part of the static credential catalogue. A library
    // target, when required, is supplied in the individual call.
    const listed = backend.getPluginTools()?.list(undefined) ?? [];
    return listed;
  };

  const resolveScriptRunner = (): SerpentMcpScriptRunner | undefined => (
    options.scriptRunner ?? backend.getScriptRunner?.()
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const listed = listSerpentMcpTools(currentExposure());
    const pluginDefinitions = pluginTools();
    const extraTools = resolveScriptRunner() === undefined ? [] : [SERPENT_SCRIPT_RUN_TOOL];
    const names = new Set(listed.tools.map((tool) => tool.name));
    for (const tool of pluginDefinitions) {
      if (names.has(tool.name)) throw new Error(`Duplicate MCP tool name: ${tool.name}`);
      names.add(tool.name);
    }
    for (const tool of extraTools) {
      if (names.has(tool.name)) throw new Error(`Duplicate MCP tool name: ${tool.name}`);
      names.add(tool.name);
    }
    return {
      tools: [
        ...listed.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        })),
        ...extraTools,
        ...pluginDefinitions.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        })),
      ],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const progressToken = request.params._meta?.progressToken;
    const reportProgress = progressToken === undefined
      ? undefined
      : async (progress: number, total = 1, message?: string): Promise<void> => {
        try {
          await extra.sendNotification({
            method: 'notifications/progress',
            params: {
              progressToken,
              progress,
              total,
              ...(message === undefined ? {} : { message }),
            },
          });
        } catch {
          // Progress is advisory. A disconnected notification stream must not
          // turn the underlying Gateway result into a second failure.
        }
      };
    await reportProgress?.(0, 1, 'Serpent is running the tool.');
    if (request.params.name === 'serpent_script_run') {
      const scriptRunner = resolveScriptRunner();
      if (scriptRunner !== undefined) {
        const parsedArgs = serpentScriptRunArgsSchema.safeParse(request.params.arguments ?? {});
        if (!parsedArgs.success) {
          await reportProgress?.(1, 1, 'Serpent rejected the tool call.');
          return {
            ...toolResultText({
              ok: false,
              code: 'AUTOMATION_INVALID_REQUEST',
              message: 'Invalid arguments for serpent_script_run. Provide libraryId and non-empty source.',
            }),
            isError: true,
          };
        }
        if (utf8ByteLength(parsedArgs.data.source) > SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES) {
          await reportProgress?.(1, 1, 'Serpent rejected the tool call.');
          return {
            ...toolResultText({
              ok: false,
              code: 'SOURCE_TOO_LARGE',
              message: 'The script exceeds the 64 KB source limit.',
            }),
            isError: true,
          };
        }
        const executionContext = backend.getExecutionContext();
        const clientName = executionContext?.clientName?.trim() || 'MCP Client';
        const clientCredentialId = executionContext?.clientCredentialId;
        const runResult = await scriptRunner.runScript({
          libraryId: parsedArgs.data.libraryId,
          source: parsedArgs.data.source,
          ...(parsedArgs.data.description === undefined ? {} : { description: parsedArgs.data.description }),
          ...(parsedArgs.data.selectedAssetIds === undefined ? {} : { selectedAssetIds: parsedArgs.data.selectedAssetIds }),
          clientName,
          ...(clientCredentialId === undefined ? {} : { clientCredentialId }),
          ...(extra.signal === undefined ? {} : { signal: extra.signal }),
        });
        await reportProgress?.(
          1,
          1,
          runResult.ok ? 'Serpent completed the tool.' : 'Serpent rejected the tool call.',
        );
        if (!runResult.ok) {
          return {
            ...toolResultText({
              ok: false,
              code: runResult.code,
              message: runResult.message,
              ...(runResult.guestStack === undefined ? {} : { guestStack: runResult.guestStack }),
            }),
            isError: true,
          };
        }
        options.onCommandCompleted?.({ commandId: 'mcp.script.run', result: runResult });
        const libraryChangeSequence = backend.getLibraryChangeSequence?.(runResult.libraryId);
        return toolResultText({
          ok: true,
          toolName: 'serpent_script_run',
          executionId: runResult.executionId,
          logId: runResult.logId,
          libraryId: runResult.libraryId,
          ...(libraryChangeSequence === undefined ? {} : { libraryChangeSequence }),
          value: runResult.value,
          output: runResult.output,
          grantedCapabilities: runResult.grantedCapabilities,
        });
      }
    }
    const result = await callSerpentMcpTool({
      toolName: request.params.name,
      arguments: request.params.arguments ?? {},
      context: backend.getExecutionContext(),
      exposure: currentExposure(),
      gateway,
      pluginTools: backend.getPluginTools(),
      signal: extra.signal,
      ...(backend.getLibraryChangeSequence === undefined
        ? {}
        : { getLibraryChangeSequence: backend.getLibraryChangeSequence }),
    });
    await reportProgress?.(1, 1, result.ok ? 'Serpent completed the tool.' : 'Serpent rejected the tool call.');
    if (result.ok && result.commandId !== undefined && result.plugin === undefined) {
      // Serpent-fmbr: only executed non-read commands surface on the desktop;
      // read calls and phase-1 challenge reports (nothing executed yet) stay quiet.
      if (shouldEmitCommandCompleted(result.commandId, result.result)) {
        const completedResult = result.result !== null
          && typeof result.result === 'object'
          && !Array.isArray(result.result)
          && result.historyEntryId !== undefined
          ? { ...(result.result as Record<string, unknown>), historyEntryId: result.historyEntryId }
          : result.result;
        options.onCommandCompleted?.({ commandId: result.commandId, result: completedResult });
      }
    }
    if (!result.ok) {
      return {
        ...toolResultText({ ok: false, code: result.code, message: result.message, gateway: result.gateway }),
        isError: true,
      };
    }
    const envelope = {
      ok: true as const,
      toolName: result.toolName,
      commandId: result.commandId,
      ...(result.plugin === undefined ? {} : { plugin: result.plugin }),
      ...(result.libraryId === undefined ? {} : { libraryId: result.libraryId }),
      ...(result.libraryChangeSequence === undefined
        ? {}
        : { libraryChangeSequence: result.libraryChangeSequence }),
      result: result.result,
      ...(result.historyEntryId === undefined ? {} : { historyEntryId: result.historyEntryId }),
      ...(result.undoGroupId === undefined ? {} : { undoGroupId: result.undoGroupId }),
    };
    const multimodal = tryFormatDerivativeMultimodalResult(envelope);
    if (multimodal !== undefined) {
      return multimodal;
    }
    return toolResultText(envelope);
  });

  const unsubscribe = backend.subscribe?.((event) => {
    if (event.type === 'tools-changed') {
      void server.sendToolListChanged().catch(() => undefined);
    }
    if (event.type === 'library-changed') {
      void server.sendLoggingMessage({
        level: 'info',
        logger: 'serpent.library',
        data: { type: 'library.changed', libraryId: event.libraryId, changeSequence: event.changeSequence },
      }).catch(() => undefined);
    }
  });
  const close = server.close.bind(server);
  server.close = async () => {
    unsubscribe?.();
    await close();
  };
  return server;
}
