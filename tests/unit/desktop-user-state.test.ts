import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createAutomationCommandGateway,
  type AutomationWorkerClient,
} from '../../src/automation/command-gateway';
import {
  AutomationExecutionJournal,
  createJsonFileAutomationExecutionStore,
  type AutomationExecutionAuditLogger,
} from '../../src/main/automation-execution-journal';
import { createDesktopUserStateStore } from '../../src/main/desktop-user-state-store';
import type { EmbeddedMcpWorkerClient } from '../../src/main/embedded-mcp-server';
import {
  RendererMcpScriptApprovalBroker,
  type McpScriptApprovalIpcHost,
  type McpScriptApprovalPromptTarget,
} from '../../src/main/mcp-script-approval-prompt';
import { createMainMcpScriptRunner } from '../../src/main/mcp-script-runner';
import type { ScriptRuntimeExecutor } from '../../src/main/script-runtime-supervisor';
import { createSerpentMcpServer } from '../../src/mcp/create-serpent-mcp-server';
import { buildDesktopUserState } from '../../src/renderer/desktop-user-state';
import { createScriptRuntimeUtilityHandler } from '../../src/scripting/script-runtime-utility';
import type {
  AssetSummary,
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SmartCollectionSummary,
} from '../../src/shared/asset-types';
import {
  emptyDesktopUserState,
  toDesktopUserSelection,
  type DesktopUserState,
} from '../../src/shared/desktop-user-state';
import { LIBRARY_ROOT_FOLDER_ID } from '../../src/shared/library-root-folder';
import {
  MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL,
  MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL,
  type McpScriptApprovalPrompt,
} from '../../src/shared/mcp-script-approval';
import type { WorkerCommand } from '../../src/shared/protocol/requests';
import type { RendererLibrarySummary, WorkerResult } from '../../src/shared/protocol/responses';
import type { ScriptRuntimeChildMessage } from '../../src/shared/script-runtime-utility-protocol';
import { mcpContext, readExposure, writeExposure } from './serpent-mcp-test-fixtures';

const LIB_ID = '00000000-0000-4000-8000-000000000010';
const ASSET_1_ID = '00000000-0000-4000-8000-000000000101';
const ASSET_2_ID = '00000000-0000-4000-8000-000000000102';
const FOLDER_1_ID = '00000000-0000-4000-8000-000000000201';
const LINKED_1_ID = '00000000-0000-4000-8000-000000000301';
const COLLECTION_1_ID = '00000000-0000-4000-8000-000000000401';
const SMART_1_ID = '00000000-0000-4000-8000-000000000501';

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

function sampleLibrary(): RendererLibrarySummary {
  return {
    libraryId: LIB_ID,
    displayName: 'Concept Art',
    displayPath: 'example-library',
  };
}

function sampleAsset(overrides: Partial<AssetSummary> = {}): AssetSummary {
  return {
    assetId: ASSET_1_ID,
    locationKind: 'managed',
    managedFolderId: FOLDER_1_ID,
    linkedFolderId: null,
    relativeFilePath: 'Characters/hero.png',
    displayName: 'hero.png',
    currentRevisionId: 'rev-1',
    byteSize: 2048,
    modifiedAt: '2026-09-01T10:00:00.000Z',
    availability: 'available',
    rating: 4,
    favorite: true,
    deletedAt: null,
    trashedFromPath: null,
    trashedFromTombstoneId: null,
    remainingDays: null,
    thumbnailStatus: 'ready',
    thumbnailArtifactId: 'thumb-1',
    mediaType: 'image',
    width: 1920,
    height: 1080,
    durationMs: null,
    ...overrides,
  };
}

const sampleFolders: ManagedFolderSummary[] = [
  {
    folderId: FOLDER_1_ID,
    parentFolderId: null,
    name: 'Characters',
    relativePath: 'Characters',
    directAssetCount: 1,
    childFolderCount: 0,
  },
];

const sampleLinkedFolders: LinkedFolderSummary[] = [
  {
    folderId: LINKED_1_ID,
    displayName: 'SharedRefs',
    status: 'available',
    assetCount: 4,
    absoluteRootPath: '/example/sensitive-should-not-leak',
    relativePath: '',
  },
];

const sampleCollections: CollectionSummary[] = [
  {
    collectionId: COLLECTION_1_ID,
    parentId: null,
    name: 'Keyframe Picks',
    description: null,
    coverAssetId: null,
    position: 0,
    assetCount: 2,
    childCollectionCount: 0,
  },
];

const sampleSmartCollections: SmartCollectionSummary[] = [
  {
    collectionId: SMART_1_ID,
    name: 'Five Stars',
    queryDefinition: '{}',
    position: 0,
    assetCount: 3,
  },
];

function createJournal(): AutomationExecutionJournal {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-desktop-state-'));
  tempRoots.push(root);
  return new AutomationExecutionJournal({
    store: createJsonFileAutomationExecutionStore(path.join(root, 'executions.json')),
    logger: silentLogger,
  });
}

function createWorkerStub() {
  const worker: EmbeddedMcpWorkerClient & AutomationWorkerClient = {
    async request(command: WorkerCommand): Promise<WorkerResult> {
      if (command.type === 'library.list') {
        return {
          ok: true,
          type: 'library.list',
          libraries: [{ libraryId: LIB_ID, displayName: 'Concept Art', libraryPath: '/example/lib' }],
        };
      }
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Unsupported test command.' } };
    },
    onLibraryChanged: () => () => undefined,
  };
  return worker;
}

class FakeIpcMain implements McpScriptApprovalIpcHost {
  readonly handlers = new Map<string, (event: { sender: { id: number } }, input?: unknown) => unknown>();
  handle(channel: string, listener: (event: { sender: { id: number } }, input?: unknown) => unknown): void {
    this.handlers.set(channel, listener);
  }
  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }
  invoke(senderId: number, input?: unknown): unknown {
    return this.handlers.get(MCP_SCRIPT_APPROVAL_RESPOND_CHANNEL)?.({ sender: { id: senderId } }, input);
  }
}

class FakePromptTarget implements McpScriptApprovalPromptTarget {
  readonly id = 77;
  readonly sent: McpScriptApprovalPrompt[] = [];
  destroyed = false;
  isDestroyed(): boolean { return this.destroyed; }
  send(channel: string, body: McpScriptApprovalPrompt): void {
    expect(channel).toBe(MCP_SCRIPT_APPROVAL_PROMPT_CHANNEL);
    this.sent.push(body);
  }
  once(): void {}
  removeListener(): void {}
}

async function waitForMessage(
  messages: readonly ScriptRuntimeChildMessage[],
  predicate: (message: ScriptRuntimeChildMessage) => boolean,
): Promise<ScriptRuntimeChildMessage> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const message = messages.find(predicate);
    if (message !== undefined) return message;
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('Timed out waiting for ScriptRuntimeChildMessage.');
}

describe('Desktop user state (renderer, store, MCP, and QuickJS scripts)', () => {
  it('builds privacy-safe DesktopUserState across browse scopes and viewer without leaking OS paths', () => {
    const empty = buildDesktopUserState({
      library: null,
      assetScope: 'all',
      folders: [],
      linkedFolders: [],
      collections: [],
      smartCollections: [],
      activeCollectionId: null,
      activeSmartCollectionId: null,
      folderRecursive: false,
      collectionRecursive: true,
      searchValue: '',
      showIgnoredItems: false,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [ASSET_1_ID],
      visibleAssets: [sampleAsset()],
      selectedFolderIds: [],
      previewAsset: null,
      updatedAt: '2026-09-01T00:00:00.000Z',
    });
    expect(empty.hasOpenLibrary).toBe(false);
    expect(empty.view).toBe('none');
    expect(empty.selectedAssetIds).toEqual([]);

    const asset1 = sampleAsset();
    const asset2 = sampleAsset({
      assetId: ASSET_2_ID,
      locationKind: 'linked',
      managedFolderId: null,
      linkedFolderId: LINKED_1_ID,
      displayName: 'villain.webp',
      mediaType: 'image',
      rating: 5,
      favorite: false,
    });

    const folderState = buildDesktopUserState({
      library: sampleLibrary(),
      assetScope: FOLDER_1_ID,
      folders: sampleFolders,
      linkedFolders: sampleLinkedFolders,
      collections: sampleCollections,
      smartCollections: sampleSmartCollections,
      activeCollectionId: null,
      activeSmartCollectionId: null,
      folderRecursive: true,
      collectionRecursive: true,
      searchValue: '  hero  ',
      showIgnoredItems: true,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [ASSET_1_ID, ASSET_2_ID],
      visibleAssets: [asset1, asset2],
      selectedFolderIds: [FOLDER_1_ID],
      previewAsset: asset2,
      updatedAt: '2026-09-01T12:00:00.000Z',
    });

    expect(folderState).toMatchObject({
      hasOpenLibrary: true,
      libraryId: LIB_ID,
      libraryName: 'Concept Art',
      view: 'folder',
      activeFolder: { id: FOLDER_1_ID, name: 'Characters', locationKind: 'managed' },
      activeCollection: null,
      searchQuery: 'hero',
      includeSubfolders: true,
      showIgnored: true,
      selectedAssetIds: [ASSET_1_ID, ASSET_2_ID],
      selectedFolderIds: [FOLDER_1_ID],
      viewer: {
        open: true,
        asset: { assetId: ASSET_2_ID, displayName: 'villain.webp', rating: 5, favorite: false },
      },
    });
    expect(folderState.selectedAssets).toHaveLength(2);
    expect(JSON.stringify(folderState)).not.toContain('sensitive-should-not-leak');

    const virtualLinkedState = buildDesktopUserState({
      library: sampleLibrary(),
      assetScope: `lfv:${LINKED_1_ID}/Props/Weapons`,
      folders: sampleFolders,
      linkedFolders: sampleLinkedFolders,
      collections: [],
      smartCollections: [],
      activeCollectionId: null,
      activeSmartCollectionId: null,
      folderRecursive: false,
      collectionRecursive: true,
      searchValue: '',
      showIgnoredItems: false,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [],
      visibleAssets: [],
      selectedFolderIds: [],
      previewAsset: null,
    });
    expect(virtualLinkedState.view).toBe('linked-folder');
    expect(virtualLinkedState.activeFolder).toEqual({
      id: `lfv:${LINKED_1_ID}/Props/Weapons`,
      name: 'Weapons',
      locationKind: 'linked',
    });

    const collectionState = buildDesktopUserState({
      library: sampleLibrary(),
      assetScope: LIBRARY_ROOT_FOLDER_ID,
      folders: [],
      linkedFolders: [],
      collections: sampleCollections,
      smartCollections: [],
      activeCollectionId: COLLECTION_1_ID,
      activeSmartCollectionId: null,
      folderRecursive: false,
      collectionRecursive: false,
      searchValue: '',
      showIgnoredItems: false,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [],
      visibleAssets: [],
      selectedFolderIds: [],
      previewAsset: null,
    });
    expect(collectionState.view).toBe('collection');
    expect(collectionState.activeCollection).toEqual({
      id: COLLECTION_1_ID,
      name: 'Keyframe Picks',
      kind: 'collection',
    });
    expect(collectionState.includeSubfolders).toBe(false);
  });

  it('validates renderer snapshots in DesktopUserStateStore and resets cleanly', () => {
    const store = createDesktopUserStateStore();
    expect(store.get().hasOpenLibrary).toBe(false);

    const invalid = store.setFromRenderer({ ...emptyDesktopUserState(), unexpectedField: 'bad' });
    expect(invalid).toBeNull();

    const validSnapshot = buildDesktopUserState({
      library: sampleLibrary(),
      assetScope: 'all',
      folders: [],
      linkedFolders: [],
      collections: [],
      smartCollections: [],
      activeCollectionId: null,
      activeSmartCollectionId: null,
      folderRecursive: false,
      collectionRecursive: true,
      searchValue: '',
      showIgnoredItems: false,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [ASSET_1_ID],
      visibleAssets: [sampleAsset()],
      selectedFolderIds: [],
      previewAsset: null,
    });
    expect(store.setFromRenderer(validSnapshot)).toEqual(validSnapshot);
    expect(store.get()).toEqual(validSnapshot);

    store.reset();
    expect(store.get().hasOpenLibrary).toBe(false);
    expect(store.get().selectedAssetIds).toEqual([]);
  });

  it.each([readExposure, writeExposure])(
    'exposes serpent_desktop_state_get and serpent_desktop_selection_get via MCP (mode %#)',
    async (exposure) => {
      const worker = createWorkerStub();
      const store = createDesktopUserStateStore();
      const snapshot = buildDesktopUserState({
        library: sampleLibrary(),
        assetScope: FOLDER_1_ID,
        folders: sampleFolders,
        linkedFolders: [],
        collections: [],
        smartCollections: [],
        activeCollectionId: null,
        activeSmartCollectionId: null,
        folderRecursive: false,
        collectionRecursive: true,
        searchValue: 'hero',
        showIgnoredItems: false,
        showTrash: false,
        showTagManagement: false,
        showPluginSidebarView: false,
        selectedAssetIds: [ASSET_1_ID],
        visibleAssets: [sampleAsset()],
        selectedFolderIds: [FOLDER_1_ID],
        previewAsset: sampleAsset(),
      });
      store.setFromRenderer(snapshot);

      const gateway = createAutomationCommandGateway(
        worker,
        {
          resolve: (executionId) =>
            executionId === mcpContext(exposure).executionId ? mcpContext(exposure) : undefined,
        },
        {
          desktopStateHandler: { getState: () => store.get() },
        },
      );
      const server = createSerpentMcpServer({
        gateway,
        backend: {
          getExecutionContext: () => mcpContext(exposure),
          getToolExposure: () => exposure,
          getPluginTools: () => undefined,
        },
      });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'Test Agent', version: '1.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      try {
        const listed = await client.listTools();
        const names = listed.tools.map((tool) => tool.name);
        expect(names).toContain('serpent_desktop_state_get');
        expect(names).toContain('serpent_desktop_selection_get');

        const stateCall = await client.callTool({ name: 'serpent_desktop_state_get', arguments: {} });
        expect(stateCall.isError).not.toBe(true);
        expect(stateCall.structuredContent).toEqual({
          ok: true,
          toolName: 'serpent_desktop_state_get',
          commandId: 'desktop.state.get',
          result: snapshot,
        });

        const selectionCall = await client.callTool({ name: 'serpent_desktop_selection_get', arguments: {} });
        expect(selectionCall.isError).not.toBe(true);
        expect(selectionCall.structuredContent).toEqual({
          ok: true,
          toolName: 'serpent_desktop_selection_get',
          commandId: 'desktop.selection.get',
          result: toDesktopUserSelection(snapshot),
        });
      } finally {
        await client.close();
        await server.close();
      }
    },
  );

  it('auto-inherits desktop selection or viewer asset and injects desktopState into serpent_script_run', async () => {
    const journal = createJournal();
    const worker = createWorkerStub();
    const store = createDesktopUserStateStore();
    const gateway = createAutomationCommandGateway(worker, journal, {
      desktopStateHandler: { getState: () => store.get() },
    });

    const recordedContexts: Array<{
      libraryId: string | null;
      selectedAssetIds?: readonly string[];
      desktopState?: DesktopUserState;
    }> = [];
    const runtime: ScriptRuntimeExecutor = {
      async run(request) {
        recordedContexts.push({
          libraryId: request.context?.libraryId ?? null,
          selectedAssetIds: request.context?.selectedAssetIds,
          desktopState: request.context?.desktopState,
        });
        return {
          ok: true,
          value: { inherited: request.context?.selectedAssetIds ?? [] },
          output: [],
          transpiledJavaScript: request.source,
        };
      },
    };
    const ipcMain = new FakeIpcMain();
    const target = new FakePromptTarget();
    const approvalBroker = new RendererMcpScriptApprovalBroker({
      ipcMain,
      getTarget: () => target,
    });
    const scriptRunner = createMainMcpScriptRunner({
      workerClient: worker,
      journal,
      gateway,
      runtime,
      approvalBroker,
      getDesktopState: () => store.get(),
      logger: silentLogger,
    });

    const server = createSerpentMcpServer({
      gateway,
      scriptRunner,
      backend: {
        getExecutionContext: () => ({ ...mcpContext(readExposure), clientName: 'Test Agent' }),
        getToolExposure: () => readExposure,
        getPluginTools: () => undefined,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'Test Agent', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // Case 1: browse selection inherited automatically when selectedAssetIds is omitted
      const browseState = buildDesktopUserState({
        library: sampleLibrary(),
        assetScope: 'all',
        folders: [],
        linkedFolders: [],
        collections: [],
        smartCollections: [],
        activeCollectionId: null,
        activeSmartCollectionId: null,
        folderRecursive: false,
        collectionRecursive: true,
        searchValue: '',
        showIgnoredItems: false,
        showTrash: false,
        showTagManagement: false,
        showPluginSidebarView: false,
        selectedAssetIds: [ASSET_1_ID, ASSET_2_ID],
        visibleAssets: [sampleAsset(), sampleAsset({ assetId: ASSET_2_ID })],
        selectedFolderIds: [],
        previewAsset: null,
      });
      store.setFromRenderer(browseState);

      const pending1 = client.callTool({
        name: 'serpent_script_run',
        arguments: {
          libraryId: LIB_ID,
          description: 'Read inherited selection',
          source: 'return serpent.context.selectedAssetIds;',
        },
      });
      while (target.sent.length < 1) await new Promise((r) => setTimeout(r, 2));
      expect(ipcMain.invoke(target.id, { requestId: target.sent[0]!.requestId, decision: 'approve' })).toBe(true);
      const res1 = await pending1;
      expect(res1.isError).not.toBe(true);
      expect(recordedContexts[0]?.selectedAssetIds).toEqual([ASSET_1_ID, ASSET_2_ID]);
      expect(recordedContexts[0]?.desktopState).toEqual(browseState);

      // Case 2: active viewer asset takes precedence when selectedAssetIds is omitted
      const viewerState: DesktopUserState = {
        ...browseState,
        viewer: { open: true, asset: browseState.selectedAssets[1]! },
      };
      store.setFromRenderer(viewerState);
      const pending2 = client.callTool({
        name: 'serpent_script_run',
        arguments: {
          libraryId: LIB_ID,
          description: 'Read viewer asset',
          source: 'return serpent.context.selectedAssetIds;',
        },
      });
      while (target.sent.length < 2) await new Promise((r) => setTimeout(r, 2));
      expect(ipcMain.invoke(target.id, { requestId: target.sent[1]!.requestId, decision: 'approve' })).toBe(true);
      await pending2;
      expect(recordedContexts[1]?.selectedAssetIds).toEqual([ASSET_2_ID]);

      // Case 3: explicit selectedAssetIds overrides desktop fallback
      const pending3 = client.callTool({
        name: 'serpent_script_run',
        arguments: {
          libraryId: LIB_ID,
          description: 'Use explicit selection',
          selectedAssetIds: [ASSET_1_ID],
          source: 'return serpent.context.selectedAssetIds;',
        },
      });
      while (target.sent.length < 3) await new Promise((r) => setTimeout(r, 2));
      expect(ipcMain.invoke(target.id, { requestId: target.sent[2]!.requestId, decision: 'approve' })).toBe(true);
      await pending3;
      expect(recordedContexts[2]?.selectedAssetIds).toEqual([ASSET_1_ID]);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('exposes desktopState on serpent.context and async serpent.desktop APIs in QuickJS sandbox', async () => {
    const desktopState = buildDesktopUserState({
      library: sampleLibrary(),
      assetScope: FOLDER_1_ID,
      folders: sampleFolders,
      linkedFolders: [],
      collections: [],
      smartCollections: [],
      activeCollectionId: null,
      activeSmartCollectionId: null,
      folderRecursive: false,
      collectionRecursive: true,
      searchValue: 'hero',
      showIgnoredItems: false,
      showTrash: false,
      showTagManagement: false,
      showPluginSidebarView: false,
      selectedAssetIds: [ASSET_1_ID],
      visibleAssets: [sampleAsset()],
      selectedFolderIds: [],
      previewAsset: null,
    });
    const messages: ScriptRuntimeChildMessage[] = [];
    const handler = createScriptRuntimeUtilityHandler({ postMessage: (message) => messages.push(message) });

    try {
      handler.handle({
        type: 'script-runtime.run',
        executionId: 'exec-desktop-api',
        context: {
          trigger: 'manual',
          libraryId: LIB_ID,
          selectedAssetIds: [ASSET_1_ID],
          desktopState,
        },
        source: `
          const liveState = await serpent.desktop.getState();
          const liveSelection = await serpent.desktop.getSelection();
          return {
            syncView: serpent.context.desktopState?.view ?? null,
            syncSearch: serpent.context.desktopState?.searchQuery ?? null,
            liveView: liveState.view,
            selectedCount: liveSelection.selectedCount,
            firstSelectedId: liveSelection.selectedAssetIds[0] ?? null,
          };
        `,
      });

      const cmd1 = await waitForMessage(messages, (m) => m.type === 'script-runtime.host-command' && m.commandId === 'desktop.state.get');
      if (cmd1.type !== 'script-runtime.host-command') throw new Error('Expected desktop.state.get');
      handler.handle({
        type: 'script-runtime.host-result',
        executionId: cmd1.executionId,
        requestId: cmd1.requestId,
        ok: true,
        result: desktopState,
      });

      const cmd2 = await waitForMessage(messages, (m) => m.type === 'script-runtime.host-command' && m.commandId === 'desktop.selection.get');
      if (cmd2.type !== 'script-runtime.host-command') throw new Error('Expected desktop.selection.get');
      handler.handle({
        type: 'script-runtime.host-result',
        executionId: cmd2.executionId,
        requestId: cmd2.requestId,
        ok: true,
        result: toDesktopUserSelection(desktopState),
      });

      const completed = await waitForMessage(messages, (m) => m.type === 'script-runtime.completed');
      expect(completed).toMatchObject({
        executionId: 'exec-desktop-api',
        value: {
          syncView: 'folder',
          syncSearch: 'hero',
          liveView: 'folder',
          selectedCount: 1,
          firstSelectedId: ASSET_1_ID,
        },
      });
    } finally {
      handler.dispose();
    }
  });
});
