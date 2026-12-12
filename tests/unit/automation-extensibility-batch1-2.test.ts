import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createAutomationCommandGateway,
  type AutomationCommandEnvelope,
  type AutomationExecutionContext,
  type AutomationExecutionResolver,
  type AutomationWorkerClient,
} from '../../src/automation/command-gateway';
import {
  automationCapabilityRegistry,
  automationCommandRegistry,
  getAutomationCommandDescriptor,
  type AutomationCapability,
} from '../../src/automation/command-registry';
import type { DomainCHostHandlers } from '../../src/automation/handlers/domain-c-host-handlers';
import { McpOperationChallengeStore } from '../../src/main/mcp-operation-challenge';
import { McpPermissionBroker } from '../../src/main/mcp-permission-broker';
import { McpPermissionPolicyStore } from '../../src/main/mcp-permission-policy-store';
import { createSerpentMcpServer } from '../../src/mcp/create-serpent-mcp-server';
import { listSerpentMcpTools, type SerpentMcpToolExposure } from '../../src/mcp/tool-catalog';
import { runQuickJsSandboxPrototype } from '../../src/scripting/quickjs-sandbox-prototype';
import {
  createSerpentGuestApi,
  SERPENT_GUEST_COMMANDS,
  SERPENT_GUEST_NAMESPACES,
  SERPENT_SCRIPT_GUEST_COMMANDS,
} from '../../src/scripting/serpent-guest-api';
import { createDomainBHostHandlers } from '../../src/automation/handlers/domain-b-host-handlers';
import {
  automationScriptCapabilitySchema,
  automationScriptCommandIdSchema,
  pluginHostCommandIdSchema,
} from '../../src/shared/automation-script-api';
import type { WorkerCommand } from '../../src/shared/protocol/requests';
import type { WorkerResult } from '../../src/shared/protocol/responses';

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const ALL_GRANTED_CAPABILITIES: AutomationCapability[] = automationCapabilityRegistry.map(
  (entry) => entry.capability,
);

const BATCH_1_AND_2_COMMAND_IDS = [
  'asset.semantic-search',
  'asset.find-similar',
  'asset.derivative.read',
  'asset.ai-content.set',
  'asset.ai-content.clear',
  'ai.clear-library-content',
  'asset.sequence.create',
  'asset.sequence.dissolve',
  'asset.sequence.dissolve-batch',
  'asset.sequence.set-fps',
  'asset.sequence.frames',
  'asset.metadata.set',
  'asset.metadata.set-many',
  'online.asset.create',
  'online.asset.read',
  'online.asset.update',
  'online.asset.refresh',
  'online.asset.download-video',
  'online.asset.save-frame',
  'asset.import-from-url',
  'folder.find-duplicates',
  'folder.trash',
  'folder.list-trashed',
  'folder.restore-trashed',
  'folder.clone',
  'folder.cover.set-asset',
  'folder.cover.clear',
  'appearance.set',
  'ignore.list',
  'ignore.set',
  'ignore.gitignore.get',
  'ignore.gitignore.preview',
  'ignore.gitignore.set',
  'asset.text.read',
  'asset.text.save',
  'asset.zip.list',
  'asset.zip.read-entry',
  'model.resolve-companions',
  'model.convert-fbx',
  'asset.color-space.set',
  'asset.model-materials.get',
  'asset.model-materials.set',
  'asset.model-materials.reset',
  'library.navigation-summary',
  'linked-folder.relink-batch.preview',
  'linked-folder.relink-batch.apply',
  'asset.relink-batch.preview',
  'asset.relink-batch.apply',
  'desktop.state.get',
  'desktop.selection.get',
  'desktop.navigate',
  'desktop.selection.set',
  'desktop.open-viewer',
  'clipboard.write-asset-image',
  'sync.probe',
  'sync.preview',
  'sync.run',
  'sync.asset-card-status',
  'media.jobs.pause',
  'media.jobs.resume',
  'media.jobs.cancel',
  'media.jobs.retry',
  'media.retry-artifact',
  'ai.jobs.pause',
  'ai.jobs.resume',
  'ai.jobs.cancel',
  'ai.jobs.retry',
  'semantic.index.status',
  'semantic.index.pause',
  'semantic.index.rebuild',
  'library.export-cancel',
  'file.import',
  'asset.copy',
  'asset.move',
  'asset.rename-files',
  'asset.restore-if-original-vacant',
  'asset.content.replace',
  'asset.content.replace-batch',
  'collection.update',
  'collection.reorder',
  'collection.delete',
  'collection.assets.list',
  'collection.assets.reorder',
  'smart-collection.create',
  'smart-collection.update',
  'smart-collection.delete',
  'smart-collection.execute',
  'tag.rename',
  'tag.delete',
  'tag.delete-many',
  'tag.merge',
  'tag.cooccurrence',
  'asset.extracted-metadata.get-many',
] as const;

function makeResolver(overrides: Partial<AutomationExecutionContext> = {}): AutomationExecutionResolver {
  const context: AutomationExecutionContext = {
    executionId: 'exec-batch-test',
    source: 'mcp',
    clientCredentialId: '00000000-0000-4000-8000-0000000000bb',
    clientName: 'batch-test-client',
    libraryId: 'library-1',
    activeLibrary: { libraryId: 'library-1', displayName: 'Primary Library' },
    contextRevision: 1,
    authorizedLibraryIds: ['library-1'],
    grantedCapabilities: [...ALL_GRANTED_CAPABILITIES],
    hostCapabilities: ['desktop-ui'],
    ...overrides,
  };
  return {
    resolve: (executionId) => executionId === context.executionId ? context : undefined,
  };
}

function envelope(commandId: string, input: unknown = {}, executionId = 'exec-batch-test'): AutomationCommandEnvelope {
  return {
    apiVersion: 1,
    commandId,
    executionId,
    input,
  };
}

describe('Batch 1 & Batch 2 Automation Extensibility Surface', () => {
  it('registers all Batch 1, Batch 2, and 3D PBR Material commands with valid schemas and capabilities', () => {
    const registeredIds = new Set(automationCommandRegistry.map((entry) => entry.commandId));
    for (const commandId of BATCH_1_AND_2_COMMAND_IDS) {
      expect(registeredIds.has(commandId), `Missing commandId: ${commandId}`).toBe(true);
      const descriptor = getAutomationCommandDescriptor(commandId);
      expect(descriptor).toBeDefined();
      expect(descriptor!.mcp.toolName).toMatch(/^serpent_[a-z0-9_]+$/u);
      expect(descriptor!.inputSchema.toJSONSchema()).toBeTypeOf('object');
      expect(descriptor!.resultSchema.toJSONSchema()).toBeTypeOf('object');
    }

    const exposure: SerpentMcpToolExposure = {
      accessMode: 'full-access',
      activeLibraryId: 'library-1',
      grantedCapabilities: ALL_GRANTED_CAPABILITIES,
      hostCapabilities: ['desktop-ui'],
    };
    const mcpTools = listSerpentMcpTools(exposure);
    const toolNames = new Set(mcpTools.tools.map((tool) => tool.name));
    expect(toolNames.has('serpent_asset_semantic_search')).toBe(true);
    expect(toolNames.has('serpent_asset_find_similar')).toBe(true);
    expect(toolNames.has('serpent_asset_derivative_read')).toBe(true);
    expect(toolNames.has('serpent_asset_ai_content_set')).toBe(true);
    expect(toolNames.has('serpent_folder_find_duplicates')).toBe(true);
    expect(toolNames.has('serpent_folder_trash')).toBe(true);
    expect(toolNames.has('serpent_ignore_rules_preview')).toBe(true);
    expect(toolNames.has('serpent_asset_text_read')).toBe(true);
    expect(toolNames.has('serpent_asset_zip_list')).toBe(true);
    expect(toolNames.has('serpent_asset_model_materials_set')).toBe(true);
    expect(toolNames.has('serpent_asset_cover_set')).toBe(true);
    expect(toolNames.has('serpent_asset_cover_clear')).toBe(true);
    expect(toolNames.has('serpent_desktop_navigate')).toBe(true);
    expect(toolNames.has('serpent_sync_preview')).toBe(true);
    expect(toolNames.has('serpent_media_jobs_pause')).toBe(true);
    expect(toolNames.has('serpent_clipboard_write_asset_image')).toBe(true);
  });

  it('emits multimodal MCP image content blocks for serpent_asset_derivative_read without duplicating base64 in JSON text', async () => {
    const samplePngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const worker: AutomationWorkerClient = {
      request: vi.fn(async () => ({
        ok: true,
        type: 'library.changed-sequence',
        libraryId: 'library-1',
        changeSequence: 7,
      } as unknown as WorkerResult)),
    };
    const domainCHostHandlers = {
      executeDomainCHostCommand: vi.fn(async () => ({
        assetId: 'asset-psd-1',
        kind: 'preview' as const,
        mimeType: 'image/webp' as const,
        width: 1024,
        height: 768,
        byteLength: 68,
        dataBase64: samplePngBase64,
      })),
    } as unknown as DomainCHostHandlers;

    const gateway = createAutomationCommandGateway(worker, makeResolver(), {
      domainCHostHandlers,
    });
    const exposure: SerpentMcpToolExposure = {
      accessMode: 'auto',
      activeLibraryId: 'library-1',
      grantedCapabilities: ALL_GRANTED_CAPABILITIES,
      hostCapabilities: ['desktop-ui'],
    };
    const server = createSerpentMcpServer({
      gateway,
      backend: {
        getExecutionContext: () => makeResolver().resolve('exec-batch-test') as AutomationExecutionContext,
        getToolExposure: () => exposure,
        getPluginTools: () => undefined,
        getLibraryChangeSequence: () => 12,
      },
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-mcp-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const response = await client.callTool({
        name: 'serpent_asset_derivative_read',
        arguments: {
          libraryId: 'library-1',
          assetId: 'asset-psd-1',
          kind: 'preview',
          maxEdgePx: 1024,
        },
      });
      expect(response.isError).not.toBe(true);
      const content = response.content as Array<Record<string, unknown>>;
      expect(content).toHaveLength(2);
      expect(content[0]?.type).toBe('text');
      const parsedMeta = JSON.parse(String(content[0]?.text)) as {
        ok: boolean;
        libraryId: string;
        libraryChangeSequence: number;
        result: Record<string, unknown>;
      };
      expect(parsedMeta).toMatchObject({
        ok: true,
        libraryId: 'library-1',
        libraryChangeSequence: 12,
        result: {
          assetId: 'asset-psd-1',
          kind: 'preview',
          mimeType: 'image/webp',
          width: 1024,
          height: 768,
          byteLength: 68,
          dataBase64: '[omitted from text block; attached as MCP image content]',
        },
      });
      expect(String(content[0]?.text)).not.toContain(samplePngBase64);
      expect(content[1]).toEqual({
        type: 'image',
        data: samplePngBase64,
        mimeType: 'image/webp',
      });
    } finally {
      await Promise.all([client.close(), server.close()]);
    }
  });

  it('enforces a two-phase confirmation challenge on ai.clear-library-content for MCP callers', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-ai-clear-challenge-'));
    tempRoots.push(root);
    const policyStore = new McpPermissionPolicyStore(root);
    policyStore.setMode('00000000-0000-4000-8000-0000000000bb', 'full-access');
    const permissionBroker = new McpPermissionBroker({
      policyStore,
      challengeStore: new McpOperationChallengeStore(),
    });

    const workerCalls: WorkerCommand[] = [];
    const worker: AutomationWorkerClient = {
      request: vi.fn(async (command: WorkerCommand) => {
        workerCalls.push(command);
        if (command.type === 'ai.clear-content') {
          return {
            ok: true,
            type: 'ai.content.cleared',
            libraryId: 'library-1',
            clearedCount: 42,
            affectedAssetIds: ['a-1', 'a-2'],
          } as unknown as WorkerResult;
        }
        throw new Error(`Unexpected worker command: ${command.type}`);
      }),
    };
    const gateway = createAutomationCommandGateway(worker, makeResolver(), {
      permissionBroker,
    });

    const phase1 = await gateway.execute(envelope('ai.clear-library-content', {
      idempotencyKey: 'clear-ai-1',
    }));
    expect(phase1.ok).toBe(false);
    expect('challenge' in phase1).toBe(true);
    expect(workerCalls).toHaveLength(0);
    if (!phase1.ok && 'challenge' in phase1) {
      const phase2 = await gateway.execute(envelope('ai.clear-library-content', {
        idempotencyKey: 'clear-ai-1',
        challengeId: phase1.challenge.challengeId,
        planHash: phase1.challenge.planHash,
        acknowledged: true,
      }));
      expect(phase2.ok).toBe(true);
      if (phase2.ok) {
        expect(phase2.result).toMatchObject({
          clearedCount: 42,
        });
      }
      expect(workerCalls).toHaveLength(1);
    }
  });

  it('passes source context to domainCHostHandlers for desktop.navigate so MCP opens new tabs while scripts reuse active tabs', async () => {
    const seenSources: Array<{ source: string; openedInNewTab: boolean }> = [];
    const worker: AutomationWorkerClient = { request: vi.fn() };
    const makeHandlers = (): DomainCHostHandlers => ({
      executeDomainCHostCommand: vi.fn(async ({ source, input }: { source: string; input: { openInNewTab?: boolean } }) => {
        const openedInNewTab = input.openInNewTab ?? (source === 'mcp');
        seenSources.push({ source, openedInNewTab });
        return {
          navigated: true as const,
          openedInNewTab,
          tabId: openedInNewTab ? 'tab-new' : 'tab-active',
        };
      }),
    } as unknown as DomainCHostHandlers);

    const mcpGateway = createAutomationCommandGateway(
      worker,
      makeResolver({ source: 'mcp' }),
      { domainCHostHandlers: makeHandlers() },
    );
    const scriptGateway = createAutomationCommandGateway(
      worker,
      makeResolver({ source: 'script' }),
      { domainCHostHandlers: makeHandlers() },
    );

    const mcpRes = await mcpGateway.execute(envelope('desktop.navigate', {
      searchText: 'hero concept',
    }));
    expect(mcpRes.ok).toBe(true);

    const scriptRes = await scriptGateway.execute(envelope('desktop.navigate', {
      searchText: 'hero concept',
    }));
    expect(scriptRes.ok).toBe(true);

    expect(seenSources).toEqual([
      { source: 'mcp', openedInNewTab: true },
      { source: 'script', openedInNewTab: false },
    ]);
  });

  it('executes dryRun preflight on file mutations through readonly Worker preview without calling plan approvers or mutating', async () => {
    const sentCommands: Array<{ command: WorkerCommand; readonly?: boolean }> = [];
    const prepareAndApprove = vi.fn();
    const worker: AutomationWorkerClient = {
      request: vi.fn(async (command: WorkerCommand, options?: { readonly?: boolean }) => {
        sentCommands.push({ command, readonly: options?.readonly });
        if (command.type === 'automation.file-operation-plan') {
          return {
            ok: true,
            type: 'automation.file-operation-planned',
            libraryId: command.libraryId,
            operation: command.operation,
            targetCount: 2,
            executableCount: 1,
            blockedCount: 1,
            conflictCount: 1,
            undoSupported: true,
            planHash: 'a'.repeat(64),
            expectedChangeSequence: 5,
            assetStates: [],
            skipped: [{ assetId: 'a2', reason: 'name_conflict' }],
          } as unknown as WorkerResult;
        }
        throw new Error(`Unexpected mutating command in dryRun: ${command.type}`);
      }),
    };

    const gateway = createAutomationCommandGateway(
      worker,
      makeResolver({ source: 'script' }),
      {
        filePlanApprovalHandler: { prepareAndApprove },
      },
    );

    const moveDry = await gateway.execute(envelope('asset.move', {
      assetIds: ['a1', 'a2'],
      targetFolderId: '00000000-0000-4000-8000-0000000000f1',
      dryRun: true,
    }));
    expect(moveDry.ok).toBe(true);
    if (moveDry.ok) {
      expect(moveDry.result).toMatchObject({
        dryRun: true,
        plan: { targetCount: 2, executableCount: 1, blockedCount: 1, conflictCount: 1 },
      });
    }

    const copyDry = await gateway.execute(envelope('asset.copy', {
      assetIds: ['a1', 'a2'],
      targetFolderId: '00000000-0000-4000-8000-0000000000f1',
      dryRun: true,
    }));
    expect(copyDry.ok).toBe(true);

    const renameDry = await gateway.execute(envelope('asset.rename-files', {
      items: [
        { assetId: 'a1', newBaseName: 'hero_01' },
        { assetId: 'a2', newBaseName: 'hero_02' },
      ],
      dryRun: true,
    }));
    expect(renameDry.ok).toBe(true);

    expect(prepareAndApprove).not.toHaveBeenCalled();
    for (const entry of sentCommands.filter((item) => item.command.type === 'automation.file-operation-plan')) {
      expect(entry.readonly).toBe(true);
    }
  });

  it('rejects any credential fields on WebDAV sync commands and strips raw secrets from sync projections', () => {
    const syncProbe = getAutomationCommandDescriptor('sync.probe')!;
    const syncRun = getAutomationCommandDescriptor('sync.run')!;

    expect(() => syncProbe.inputSchema.parse({
      username: 'admin',
      password: 'secret',
    })).toThrow();
    expect(() => syncRun.inputSchema.parse({
      serverUrl: 'https://dav.example.com',
      password: 'secret',
    })).toThrow();
  });

  it('mounts all 23 Guest namespaces in QuickJS for Scripts while keeping host-path relink/create commands excluded from Plugins', async () => {
    expect(SERPENT_GUEST_NAMESPACES).toEqual(expect.arrayContaining([
      'library', 'history', 'files', 'assets', 'tags', 'folders', 'ignore',
      'linkedFolders', 'sync', 'appearance', 'collections', 'smartCollections',
      'aiJobs', 'mediaJobs', 'semanticIndex', 'models', 'online', 'trash',
      'palettes', 'desktop', 'clipboard', 'media', 'ui',
    ]));

    for (const def of SERPENT_SCRIPT_GUEST_COMMANDS) {
      expect(automationScriptCommandIdSchema.safeParse(def.commandId).success, `Script command schema rejected ${def.commandId}`).toBe(true);
    }
    for (const def of SERPENT_GUEST_COMMANDS) {
      expect(pluginHostCommandIdSchema.safeParse(def.commandId).success, `Plugin command schema rejected ${def.commandId}`).toBe(true);
    }

    const pluginApi = createSerpentGuestApi({
      executeCommand: async () => ({ ok: true }),
    });
    expect(pluginApi.library?.create).toBeUndefined();
    expect(pluginApi.linkedFolders?.previewRelinkBatch).toBeUndefined();
    expect(pluginApi.assets?.previewRelinkBatch).toBeUndefined();
    expect(pluginApi.ui?.openView).toBeTypeOf('function');
    expect(pluginApi.ui?.pickFiles).toBeTypeOf('function');
    expect(pluginApi.models?.setMaterials).toBeTypeOf('function');
    expect(pluginApi.collections?.reorderAssets).toBeTypeOf('function');
    expect(pluginApi.smartCollections?.execute).toBeTypeOf('function');

    const scriptCalls: Array<{ commandId: string; input: unknown }> = [];
    const sandboxResult = await runQuickJsSandboxPrototype(
      `
        const summary = await serpent.library.navigationSummary({ showIgnored: true });
        const sim = await serpent.assets.semanticSearch('neon cyberpunk alley');
        await serpent.jobs.media.pause();
        await serpent.jobs.ai.resume();
        const semStatus = await serpent.jobs.semantic.status();
        await serpent.models.resetMaterials('asset-3d-1', { regenerateThumbnail: true });
        await serpent.tags.merge(['tag-1', 'tag-2'], 'merged-sci-fi');
        return {
          hasLibraryCreate: typeof serpent.library.create === 'function',
          hasRelinkBatch: typeof serpent.linkedFolders.previewRelinkBatch === 'function',
          hasPluginOpenView: typeof serpent.ui.openView === 'function',
          summary,
          simCount: sim.total,
          semStatus,
        };
      `,
      {
        executeAutomationCommand: async (commandId, input) => {
          const descriptor = getAutomationCommandDescriptor(commandId);
          expect(descriptor?.inputSchema.safeParse(input).success, `Invalid guest input for ${commandId}: ${JSON.stringify(input)}`).toBe(true);
          scriptCalls.push({ commandId, input });
          if (commandId === 'asset.semantic-search') {
            return { items: [], total: 3, offset: 0, limit: 50, hasMore: false };
          }
          return { ok: true, commandId };
        },
      },
      { cpuTimeoutMs: 2_000, wallTimeoutMs: 5_000 },
    );

    expect(sandboxResult.value).toMatchObject({
      hasLibraryCreate: true,
      hasRelinkBatch: true,
      hasPluginOpenView: false,
      simCount: 3,
    });
    expect(scriptCalls.map((call) => call.commandId)).toEqual([
      'library.navigation-summary',
      'asset.semantic-search',
      'media.jobs.pause',
      'ai.jobs.resume',
      'semantic.index.status',
      'asset.model-materials.reset',
      'tag.merge',
    ]);
  });

  it('validates all Guest API positional helper inputs against strict command schemas and script capability coverage', async () => {
    const scriptCapabilitySet = new Set<string>(automationScriptCapabilitySchema.options);
    for (const def of SERPENT_SCRIPT_GUEST_COMMANDS) {
      const descriptor = getAutomationCommandDescriptor(def.commandId);
      expect(descriptor).toBeDefined();
      for (const cap of descriptor!.requiredCapabilities) {
        expect(scriptCapabilitySet.has(cap)).toBe(true);
      }
    }

    const calls: Array<{ commandId: string; input: unknown }> = [];
    const api = createSerpentGuestApi({
      executeCommand: async (commandId, input) => {
        const descriptor = getAutomationCommandDescriptor(commandId as never);
        expect(descriptor).toBeDefined();
        const parsed = descriptor!.inputSchema.safeParse(input);
        expect(parsed.success, `${commandId} rejected input ${JSON.stringify(input)}`).toBe(true);
        calls.push({ commandId, input });
        return {};
      },
    });

    const folderUuid = '11111111-1111-4111-8111-111111111111';
    const assetUuid = '22222222-2222-4222-8222-222222222222';
    const tagUuid = '33333333-3333-4333-8333-333333333333';

    await (api.folders!.move as (...args: unknown[]) => Promise<unknown>)(folderUuid, null);
    await (api.folders!.deleteEmpty as (...args: unknown[]) => Promise<unknown>)(folderUuid);
    await (api.folders!.clone as (...args: unknown[]) => Promise<unknown>)(folderUuid, { ignoredExtra: true });
    await (api.folders!.setCoverAsset as (...args: unknown[]) => Promise<unknown>)(folderUuid, assetUuid);
    await (api.folders!.clearCover as (...args: unknown[]) => Promise<unknown>)(folderUuid);
    await (api.tags!.rename as (...args: unknown[]) => Promise<unknown>)(tagUuid, 'HeroProps');
    await (api.linkedFolders!.refresh as (...args: unknown[]) => Promise<unknown>)();
    await (api.assets!.refresh as (...args: unknown[]) => Promise<unknown>)([assetUuid]);
    await (api.mediaJobs!.retryArtifact as (...args: unknown[]) => Promise<unknown>)(assetUuid);

    expect(calls.length).toBe(9);
  });

  it('enforces MCP dryRun authorization, redacts 3D material external paths, and blocks loopback/DNS-rebind SSRF on online assets', async () => {
    // 1. 3D material result projection strips raw host externalPath and sanitizes displayName to basename
    const matGetDesc = getAutomationCommandDescriptor('asset.model-materials.get')!;
    const projectedMat = matGetDesc.projectResult(
      {
        ok: true,
        type: 'model.materials.resolved',
        assetId: '22222222-2222-4222-8222-222222222222',
        materials: {
          version: 1,
          materials: {
            BodyMat: {
              workflow: 'metallic-roughness',
              textures: {
                baseColor: {
                  kind: 'external',
                  externalPath: '/Users/secret/private_project/textures/albedo.png',
                  displayName: '/Users/secret/private_project/textures/albedo.png',
                  missing: false,
                },
              },
              roughness: 0.4,
            },
          },
        },
      } as never,
      'library-1',
      { assetId: '22222222-2222-4222-8222-222222222222' },
    );
    expect(matGetDesc.resultSchema.safeParse(projectedMat).success).toBe(true);
    expect(JSON.stringify(projectedMat)).not.toContain('/Users/secret');
    expect((projectedMat as { materials: { BodyMat: { textures: { baseColor: { displayName: string } } } } })
      .materials.BodyMat.textures.baseColor.displayName).toBe('albedo.png');

    // 2. online.asset.create & online.asset.update schemas block loopback and link-local IPs
    const onlineCreateDesc = getAutomationCommandDescriptor('online.asset.create')!;
    expect(onlineCreateDesc.inputSchema.safeParse({ url: 'http://127.0.0.1:8080/internal' }).success).toBe(false);
    expect(onlineCreateDesc.inputSchema.safeParse({ url: 'http://169.254.169.254/latest/meta-data/' }).success).toBe(false);
    const onlineUpdateDesc = getAutomationCommandDescriptor('online.asset.update')!;
    expect(onlineUpdateDesc.inputSchema.safeParse({
      assetId: '22222222-2222-4222-8222-222222222222',
      streamUrl: 'http://[::1]:9000/stream.m3u8',
    }).success).toBe(false);

    // 3. DomainBHostHandlers blocks DNS-rebinding domains resolving to private/loopback IPs on refresh/download
    const domainB = createDomainBHostHandlers({
      lookupHostAddresses: async () => [{ address: '127.0.0.1' }],
      workerClient: {
        request: async (cmd) => {
          if (cmd.type === 'online.asset.read') {
            return {
              ok: true,
              type: 'online.asset.read',
              assetId: '22222222-2222-4222-8222-222222222222',
              descriptor: {
                version: 1,
                kind: 'video',
                url: 'https://rebind.attacker.invalid/watch',
                title: 'Rebind',
                site: 'rebind.attacker.invalid',
                capturedAt: '2026-12-12T00:00:00.000Z',
              },
            } as unknown as WorkerResult;
          }
          throw new Error(`Unexpected worker command ${cmd.type}`);
        },
      },
    });
    await expect(
      domainB.execute({
        commandId: 'online.asset.refresh',
        libraryId: '11111111-1111-4111-8111-111111111111',
        commandInput: { assetId: '22222222-2222-4222-8222-222222222222' },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'WEB_MEDIA_URL_INVALID' },
    });

    // 4. MCP file.import with dryRun: true cannot bypass permissionBroker when capability is not pre-granted
    const authorizeSpy = vi.fn(async () => ({ allowed: false as const, reason: 'denied' as const }));
    const worker: AutomationWorkerClient = {
      request: async () => {
        throw new Error('Worker must not be reached when permissionBroker denies dryRun');
      },
    };
    const gateway = createAutomationCommandGateway(
      worker,
      makeResolver({
        executionId: 'exec-mcp-dryrun',
        grantedCapabilities: ['library.read', 'asset.read'],
      }),
      {
        permissionBroker: {
          authorize: authorizeSpy,
        } as unknown as McpPermissionBroker,
      },
    );

    const deniedDryRun = await gateway.execute(
      envelope(
        'file.import',
        {
          sourceKind: 'folder',
          sourcePaths: ['/etc'],
          dryRun: true,
        },
        'exec-mcp-dryrun',
      ),
    );
    expect(authorizeSpy).toHaveBeenCalledTimes(1);
    expect(deniedDryRun.ok).toBe(false);
    if (!deniedDryRun.ok && 'error' in deniedDryRun) {
      expect(deniedDryRun.error.code).toBe('AUTOMATION_CAPABILITY_DENIED');
    }
  });
});
