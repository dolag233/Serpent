import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createAutomationCommandGateway,
  type AutomationWorkerClient,
} from '../../src/automation/command-gateway';
import {
  AutomationExecutionJournal,
  createJsonFileAutomationExecutionStore,
  type AutomationExecutionAuditLogger,
} from '../../src/main/automation-execution-journal';
import type { EmbeddedMcpWorkerClient } from '../../src/main/embedded-mcp-server';
import {
  RendererMcpScriptApprovalBroker,
  type McpScriptApprovalIpcHost,
  type McpScriptApprovalPromptTarget,
} from '../../src/main/mcp-script-approval-prompt';
import { createMainMcpScriptRunner } from '../../src/main/mcp-script-runner';
import type { ScriptRuntimeExecutor } from '../../src/main/script-runtime-supervisor';
import { createSerpentMcpServer } from '../../src/mcp/create-serpent-mcp-server';
import {
  MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL,
  MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL,
  type McpScriptApprovalPrompt,
} from '../../src/shared/mcp-script-approval';
import type { WorkerCommand } from '../../src/shared/protocol/requests';
import type { WorkerResult } from '../../src/shared/protocol/responses';
import { SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES } from '../../src/shared/script-sandbox-limits';
import { mcpContext, readExposure } from './serpent-mcp-test-fixtures';

const LIBRARY_ID = '00000000-0000-4000-8000-000000000001';
const tempRoots: string[] = [];

const silentLogger: AutomationExecutionAuditLogger = {
  info: () => undefined,
  error: () => undefined,
};

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

class FakeIpcMain implements McpScriptApprovalIpcHost {
  readonly handlers = new Map<string, (event: { sender: { id: number } }, input?: unknown) => unknown>();

  handle(channel: string, listener: (event: { sender: { id: number } }, input?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  invoke(senderId: number, input?: unknown): unknown {
    const handler = this.handlers.get(MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL);
    if (handler === undefined) throw new Error('Missing approval respond handler');
    return handler({ sender: { id: senderId } }, input);
  }
}

class FakePromptTarget implements McpScriptApprovalPromptTarget {
  readonly id: number;
  readonly sent: McpScriptApprovalPrompt[] = [];
  destroyed = false;
  readonly #listeners = new Set<() => void>();

  constructor(id: number) {
    this.id = id;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  send(channel: string, body: McpScriptApprovalPrompt): void {
    expect(channel).toBe(MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL);
    this.sent.push(body);
  }

  once(_event: 'destroyed', listener: () => void): void {
    this.#listeners.add(listener);
  }

  removeListener(_event: 'destroyed', listener: () => void): void {
    this.#listeners.delete(listener);
  }

  destroy(): void {
    this.destroyed = true;
    for (const listener of [...this.#listeners]) listener();
  }
}

function createJournal(): AutomationExecutionJournal {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-mcp-script-'));
  tempRoots.push(root);
  return new AutomationExecutionJournal({
    store: createJsonFileAutomationExecutionStore(path.join(root, 'executions.json')),
    logger: silentLogger,
  });
}

function createWorkerStub(libraries: Array<{ libraryId: string; displayName: string; libraryPath: string }>) {
  const commands: WorkerCommand[] = [];
  const worker: EmbeddedMcpWorkerClient & AutomationWorkerClient = {
    async request(command: WorkerCommand): Promise<WorkerResult> {
      commands.push(command);
      if (command.type === 'library.list') {
        return { ok: true, type: 'library.list', libraries };
      }
      if (command.type === 'asset.search') {
        return {
          ok: true,
          type: 'asset.search.result',
          items: [],
          total: 0,
          offset: 0,
        };
      }
      if (command.type === 'tag.create') {
        return {
          ok: true,
          type: 'tag.created',
          tag: { tagId: 'tag-1', name: command.name, assetCount: 0 },
        };
      }
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Unsupported test command.' } };
    },
    onLibraryChanged: () => () => undefined,
  };
  return { worker, commands };
}

async function connectMcpClient(options: {
  scriptRunner?: ReturnType<typeof createMainMcpScriptRunner>;
  clientName?: string;
  onCommandCompleted?: (input: { commandId: string; result: unknown }) => void;
}) {
  const journal = createJournal();
  const { worker } = createWorkerStub([]);
  const gateway = createAutomationCommandGateway(worker, journal);
  const server = createSerpentMcpServer({
    gateway,
    ...(options.scriptRunner === undefined ? {} : { scriptRunner: options.scriptRunner }),
    ...(options.onCommandCompleted === undefined ? {} : { onCommandCompleted: options.onCommandCompleted }),
    backend: {
      getExecutionContext: () => ({
        ...mcpContext(readExposure),
        clientName: options.clientName ?? 'Claude Desktop',
      }),
      getToolExposure: () => readExposure,
      getPluginTools: () => undefined,
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: options.clientName ?? 'Claude Desktop', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('RendererMcpScriptApprovalBroker', () => {
  it('verifies sender and requestId, calls onShowWindow, and serializes queued prompts', async () => {
    const ipcMain = new FakeIpcMain();
    const target = new FakePromptTarget(11);
    const onShowWindow = vi.fn();
    const broker = new RendererMcpScriptApprovalBroker({
      getTarget: () => target,
      ipcMain,
      onShowWindow,
    });

    const first = broker.request({
      clientName: 'Cursor',
      libraryId: LIBRARY_ID,
      libraryName: 'Design Vault',
      description: 'Search PNG assets',
      source: 'await serpent.assets.search({ query: "type:png" });',
      capabilities: ['library.read', 'asset.read'],
    });
    const second = broker.request({
      clientName: 'Claude',
      libraryId: LIBRARY_ID,
      libraryName: 'Design Vault',
      source: 'return 42;',
      capabilities: [],
    });

    expect(target.sent).toHaveLength(1);
    expect(onShowWindow).toHaveBeenCalledTimes(1);
    const firstPrompt = target.sent[0]!;
    expect(firstPrompt.clientName).toBe('Cursor');
    expect(firstPrompt.capabilities).toEqual(['library.read', 'asset.read']);

    expect(ipcMain.invoke(99, { requestId: firstPrompt.requestId, decision: 'approve' })).toBe(false);
    expect(ipcMain.invoke(11, {
      requestId: '00000000-0000-4000-8000-000000000099',
      decision: 'approve',
    })).toBe(false);
    expect(ipcMain.invoke(11, { requestId: firstPrompt.requestId, decision: 'approve' })).toBe(true);
    await expect(first).resolves.toBe(true);

    expect(target.sent).toHaveLength(2);
    expect(onShowWindow).toHaveBeenCalledTimes(2);
    const secondPrompt = target.sent[1]!;
    expect(ipcMain.invoke(11, { requestId: secondPrompt.requestId, decision: 'deny' })).toBe(true);
    await expect(second).resolves.toBe(false);
    broker.dispose();
  });

  it('fails closed when target window is destroyed, aborted, timed out, or disposed', async () => {
    const ipcMain = new FakeIpcMain();
    const target = new FakePromptTarget(5);
    const broker = new RendererMcpScriptApprovalBroker({
      getTarget: () => target,
      ipcMain,
      timeoutMs: 25,
    });

    const timedOut = broker.request({
      clientName: 'Agent',
      libraryId: LIBRARY_ID,
      libraryName: 'Vault',
      source: 'return 1;',
      capabilities: [],
    });
    await expect(timedOut).resolves.toBe(false);

    const abortController = new AbortController();
    const aborted = broker.request({
      clientName: 'Agent',
      libraryId: LIBRARY_ID,
      libraryName: 'Vault',
      source: 'return 2;',
      capabilities: [],
    }, abortController.signal);
    abortController.abort();
    await expect(aborted).resolves.toBe(false);

    const destroyedPrompt = broker.request({
      clientName: 'Agent',
      libraryId: LIBRARY_ID,
      libraryName: 'Vault',
      source: 'return 3;',
      capabilities: [],
    });
    target.destroy();
    await expect(destroyedPrompt).resolves.toBe(false);

    const liveTarget = new FakePromptTarget(6);
    const disposeBroker = new RendererMcpScriptApprovalBroker({
      getTarget: () => liveTarget,
      ipcMain: new FakeIpcMain(),
    });
    const pendingBeforeDispose = disposeBroker.request({
      clientName: 'Agent',
      libraryId: LIBRARY_ID,
      libraryName: 'Vault',
      source: 'return 4;',
      capabilities: [],
    });
    disposeBroker.dispose();
    await expect(pendingBeforeDispose).resolves.toBe(false);
    broker.dispose();
  });
});

describe('MCP serpent_script_run & createMainMcpScriptRunner', () => {
  it('exposes serpent_script_run in listTools only when scriptRunner is provided', async () => {
    const withoutRunner = await connectMcpClient({});
    const withoutNames = (await withoutRunner.client.listTools()).tools.map((tool) => tool.name);
    expect(withoutNames).not.toContain('serpent_script_run');
    await withoutRunner.close();

    const journal = createJournal();
    const { worker } = createWorkerStub([]);
    const gateway = createAutomationCommandGateway(worker, journal);
    const runner = createMainMcpScriptRunner({
      workerClient: worker,
      journal,
      gateway,
      runtime: { run: vi.fn() },
      approvalBroker: { request: async () => false },
    });
    const withRunner = await connectMcpClient({ scriptRunner: runner });
    const withNames = (await withRunner.client.listTools()).tools.map((tool) => tool.name);
    expect(withNames).toContain('serpent_script_run');
    await withRunner.close();
  });

  it('runs approved script through gateway and returns value, output, and capabilities', async () => {
    const journal = createJournal();
    const { worker, commands } = createWorkerStub([
      { libraryId: LIBRARY_ID, displayName: 'Game Art', libraryPath: '/libraries/game-art' },
    ]);
    const gateway = createAutomationCommandGateway(worker, journal);
    const completeGroupSpy = vi.spyOn(gateway, 'completeExecutionHistoryGroup');
    const approvalRequest = vi.fn(async () => true);
    const runtimeRun = vi.fn(async (input) => {
      const searchResult = await input.host.execute('asset.search', { query: 'name:hero', limit: 10 });
      return {
        ok: true as const,
        value: { searchResult, done: true },
        output: ['searched hero'],
        transpiledJavaScript: '',
      };
    });
    const runtime: ScriptRuntimeExecutor = { run: runtimeRun };
    const runner = createMainMcpScriptRunner({
      workerClient: worker,
      journal,
      gateway,
      runtime,
      approvalBroker: { request: approvalRequest },
    });
    const onCommandCompleted = vi.fn();
    const mcp = await connectMcpClient({
      scriptRunner: runner,
      clientName: 'Cursor',
      onCommandCompleted,
    });

    const source = 'const res = await serpent.assets.search({ query: "name:hero" }); console.log("searched hero"); return res;';
    const response = await mcp.client.callTool({
      name: 'serpent_script_run',
      arguments: {
        libraryId: LIBRARY_ID,
        source,
        description: 'Find hero assets',
      },
    });

    expect(response.isError).not.toBe(true);
    expect(approvalRequest).toHaveBeenCalledWith(
      {
        clientName: 'Cursor',
        libraryId: LIBRARY_ID,
        libraryName: 'Game Art',
        description: 'Find hero assets',
        source,
        capabilities: ['asset.read', 'library.read'],
      },
      expect.any(AbortSignal),
    );
    expect(runtimeRun).toHaveBeenCalledTimes(1);
    expect(completeGroupSpy).toHaveBeenCalledTimes(1);
    expect(commands).toContainEqual(expect.objectContaining({
      type: 'asset.search',
      libraryId: LIBRARY_ID,
      limit: 10,
    }));
    expect(onCommandCompleted).toHaveBeenCalledWith({
      commandId: 'mcp.script.run',
      result: expect.objectContaining({
        ok: true,
        libraryId: LIBRARY_ID,
        output: ['searched hero'],
        grantedCapabilities: ['asset.read', 'library.read'],
      }),
    });
    expect(response.structuredContent).toMatchObject({
      ok: true,
      toolName: 'serpent_script_run',
      libraryId: LIBRARY_ID,
      value: { done: true },
      output: ['searched hero'],
      grantedCapabilities: ['asset.read', 'library.read'],
    });
    const journalRecords = journal.list(LIBRARY_ID);
    expect(journalRecords).toHaveLength(1);
    expect(journalRecords[0]).toMatchObject({
      source: 'mcp',
      clientName: 'Cursor',
      status: 'succeeded',
      grantedCapabilities: ['asset.read', 'library.read'],
    });

    await mcp.close();
  });

  it('never runs the runtime when human approval is declined', async () => {
    const journal = createJournal();
    const { worker } = createWorkerStub([
      { libraryId: LIBRARY_ID, displayName: 'Game Art', libraryPath: '/libraries/game-art' },
    ]);
    const gateway = createAutomationCommandGateway(worker, journal);
    const runtimeRun = vi.fn();
    const onCommandCompleted = vi.fn();
    const runner = createMainMcpScriptRunner({
      workerClient: worker,
      journal,
      gateway,
      runtime: { run: runtimeRun },
      approvalBroker: { request: async () => false },
    });
    const mcp = await connectMcpClient({ scriptRunner: runner, onCommandCompleted });

    const response = await mcp.client.callTool({
      name: 'serpent_script_run',
      arguments: {
        libraryId: LIBRARY_ID,
        source: 'await serpent.tags.create("unused");',
      },
    });

    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({
      ok: false,
      code: 'MCP_SCRIPT_APPROVAL_DENIED',
    });
    expect(runtimeRun).not.toHaveBeenCalled();
    expect(onCommandCompleted).not.toHaveBeenCalled();
    expect(journal.list(LIBRARY_ID)).toHaveLength(0);
    await mcp.close();
  });

  it('rejects oversized scripts and missing libraries without prompting or running runtime', async () => {
    const journal = createJournal();
    const { worker } = createWorkerStub([
      { libraryId: LIBRARY_ID, displayName: 'Game Art', libraryPath: '/libraries/game-art' },
    ]);
    const gateway = createAutomationCommandGateway(worker, journal);
    const approvalRequest = vi.fn(async () => true);
    const runtimeRun = vi.fn();
    const runner = createMainMcpScriptRunner({
      workerClient: worker,
      journal,
      gateway,
      runtime: { run: runtimeRun },
      approvalBroker: { request: approvalRequest },
    });
    const mcp = await connectMcpClient({ scriptRunner: runner });

    const oversized = await mcp.client.callTool({
      name: 'serpent_script_run',
      arguments: {
        libraryId: LIBRARY_ID,
        source: 'a'.repeat(SCRIPT_SANDBOX_PREVIEW_MAX_SOURCE_BYTES + 1),
      },
    });
    expect(oversized.isError).toBe(true);
    expect(oversized.structuredContent).toMatchObject({
      ok: false,
      code: 'SOURCE_TOO_LARGE',
    });

    const missingLibrary = await mcp.client.callTool({
      name: 'serpent_script_run',
      arguments: {
        libraryId: '00000000-0000-4000-8000-000000000999',
        source: 'return 1;',
      },
    });
    expect(missingLibrary.isError).toBe(true);
    expect(missingLibrary.structuredContent).toMatchObject({
      ok: false,
      code: 'LIBRARY_NOT_FOUND',
    });

    expect(approvalRequest).not.toHaveBeenCalled();
    expect(runtimeRun).not.toHaveBeenCalled();
    await mcp.close();
  });
});
