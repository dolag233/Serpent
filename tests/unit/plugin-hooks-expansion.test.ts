import { describe, expect, it, vi } from 'vitest';

import {
  createAutomationCommandGateway,
  type AutomationCommandEnvelope,
  type AutomationExecutionResolver,
  type AutomationWorkerClient,
} from '../../src/automation/command-gateway';
import {
  PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS,
  PluginHookBlockedError,
  aggregatePluginHookDecisions,
  buildPluginHookSummary,
  pluginHookEventForCommand,
  pluginHookEventSchema,
} from '../../src/plugins/plugin-hooks';
import { PluginActivationCoordinator } from '../../src/main/plugin-activation-coordinator';
import type { PluginPackageManager } from '../../src/main/plugin-package-manager';
import type { PluginRuntimeSupervisor } from '../../src/main/plugin-runtime-supervisor';
import type { WorkerCommand } from '../../src/shared/protocol/requests';
import type { WorkerResult } from '../../src/shared/protocol/responses';

function makeAssetSummary(assetId: string, displayName = `${assetId}.png`) {
  return {
    assetId,
    locationKind: 'managed' as const,
    managedFolderId: null,
    relativeFilePath: displayName,
    displayName,
    currentRevisionId: `revision-${assetId}`,
    byteSize: 128,
    modifiedAt: '2026-12-01T00:00:00.000Z',
    availability: 'available' as const,
    rating: 0,
    favorite: false,
    deletedAt: null,
    trashedFromPath: null,
    trashedFromTombstoneId: null,
    remainingDays: null,
    thumbnailStatus: 'ready' as const,
    thumbnailArtifactId: `thumb-${assetId}`,
    mediaType: 'image' as const,
    width: 100,
    height: 100,
    durationMs: null,
  };
}

function makePlan() {
  return {
    planHash: 'a'.repeat(64),
    expectedChangeSequence: 10,
    assetStates: [{ assetId: 'asset-1', stateToken: 'b'.repeat(64) }],
  };
}

function makeResolver(): AutomationExecutionResolver {
  return {
    resolve: (executionId) => executionId === 'execution-1'
      ? {
        executionId: 'execution-1',
        source: 'test',
        libraryId: 'library-1',
        grantedCapabilities: ['library.read', 'asset.read', 'folder.read', 'file.move', 'file.rename', 'trash.write'],
      }
      : undefined,
  };
}

function makeEnvelope(commandId: string, input: unknown): AutomationCommandEnvelope {
  return {
    apiVersion: 1,
    commandId,
    executionId: 'execution-1',
    input,
  };
}

describe('plugin hooks expansion', () => {
  it('validates expanded hook events', () => {
    expect(pluginHookEventSchema.parse('asset.trash')).toBe('asset.trash');
    expect(pluginHookEventSchema.parse('asset.move')).toBe('asset.move');
    expect(pluginHookEventSchema.parse('asset.rename')).toBe('asset.rename');
    expect(pluginHookEventSchema.safeParse('asset.unknown').success).toBe(false);
  });

  it('maps plan-gated commands to plugin hook events', () => {
    expect(pluginHookEventForCommand('asset.trash')).toBe('asset.trash');
    expect(pluginHookEventForCommand('asset.move')).toBe('asset.move');
    expect(pluginHookEventForCommand('asset.rename-file')).toBe('asset.rename');
    expect(pluginHookEventForCommand('asset.rename-files')).toBe('asset.rename');
    expect(pluginHookEventForCommand('asset.rating.set')).toBeUndefined();
    expect(pluginHookEventForCommand('tag.assign')).toBeUndefined();
  });

  it('builds transport-safe hook summaries without leaking paths or filenames', () => {
    const moveSummary = buildPluginHookSummary('asset.move', {
      assetIds: ['asset-1', 'asset-2'],
      targetFolderId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      sourcePaths: ['/example/secret/path.png'],
      libraryPath: '/example/library-root',
    });
    expect(moveSummary).toEqual({
      assetCount: 2,
      assetIds: ['asset-1', 'asset-2'],
      targetFolderId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    });
    expect(JSON.stringify(moveSummary)).not.toContain('/example/');

    const rootMoveSummary = buildPluginHookSummary('asset.move', {
      assetIds: ['asset-1'],
      targetFolderId: null,
    });
    expect(rootMoveSummary).toEqual({
      assetCount: 1,
      assetIds: ['asset-1'],
      targetFolderId: null,
    });

    const renameSingleSummary = buildPluginHookSummary('asset.rename-file', {
      assetId: 'asset-1',
      newFileName: 'secret-name.png',
      filePath: '/example/secret/file.png',
    });
    expect(renameSingleSummary).toEqual({
      assetCount: 1,
      assetIds: ['asset-1'],
      newNameCount: 1,
    });
    expect(JSON.stringify(renameSingleSummary)).not.toContain('secret-name.png');
    expect(JSON.stringify(renameSingleSummary)).not.toContain('/example/');

    const renameBatchInput = {
      items: Array.from({ length: PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS + 25 }, (_, index) => ({
        assetId: `asset-${index}`,
        newBaseName: `renamed-${index}`,
      })),
    };
    const renameBatchSummary = buildPluginHookSummary('asset.rename-files', renameBatchInput);
    expect(renameBatchSummary.assetCount).toBe(PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS + 25);
    expect(renameBatchSummary.newNameCount).toBe(PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS + 25);
    expect((renameBatchSummary.assetIds as string[]).length).toBe(PLUGIN_HOOK_SUMMARY_MAX_ASSET_IDS);
    expect(JSON.stringify(renameBatchSummary)).not.toContain('renamed-0');

    expect(buildPluginHookSummary('asset.rating.set', { assetIds: ['a1'] })).toEqual({
      assetCount: 0,
      assetIds: [],
    });
  });

  it('aggregates hook decisions for allow, warn, authorized block, unauthorized block, and timeout', () => {
    const allowedWithWarnings = aggregatePluginHookDecisions([
      {
        pluginId: 'com.z.warn',
        blockingDeclared: false,
        hasBlockingPermission: false,
        decision: { action: 'warn', message: 'second' },
        timedOut: false,
      },
      {
        pluginId: 'com.a.warn',
        blockingDeclared: false,
        hasBlockingPermission: false,
        decision: { action: 'warn', message: 'first' },
        timedOut: false,
      },
      {
        pluginId: 'com.m.unauth',
        blockingDeclared: true,
        hasBlockingPermission: false,
        decision: { action: 'block', code: 'NO_PERM', message: 'ignored' },
        timedOut: false,
      },
      {
        pluginId: 'com.n.undeclared',
        blockingDeclared: false,
        hasBlockingPermission: true,
        decision: { action: 'block', code: 'NOT_DECLARED', message: 'ignored' },
        timedOut: false,
      },
      {
        pluginId: 'com.p.timeout',
        blockingDeclared: true,
        hasBlockingPermission: true,
        decision: { action: 'block', code: 'TIMED_OUT', message: 'ignored' },
        timedOut: true,
      },
    ]);
    expect(allowedWithWarnings).toEqual({
      outcome: 'allow',
      warnings: ['[com.a.warn] first', '[com.z.warn] second'],
    });

    const blocked = aggregatePluginHookDecisions([
      {
        pluginId: 'com.b.block',
        blockingDeclared: true,
        hasBlockingPermission: true,
        decision: { action: 'block', code: 'SECOND', message: 'second block' },
        timedOut: false,
      },
      {
        pluginId: 'com.a.block',
        blockingDeclared: true,
        hasBlockingPermission: true,
        decision: { action: 'block', code: 'FIRST', message: 'first block' },
        timedOut: false,
      },
    ]);
    expect(blocked).toEqual({
      outcome: 'block',
      warnings: [],
      block: { pluginId: 'com.a.block', code: 'FIRST', message: 'first block' },
    });
  });

  describe('Gateway preflight hook evaluation', () => {
    const folderId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    it.each([
      {
        label: 'asset.move',
        commandId: 'asset.move',
        expectedEvent: 'asset.move',
        input: { assetIds: ['asset-1'], targetFolderId: folderId },
        workerResponse: {
          ok: true as const,
          type: 'asset.moved' as const,
          movedCount: 1,
          skippedCount: 0,
          operationId: 'op-move-1',
          assets: [makeAssetSummary('asset-1')],
        },
      },
      {
        label: 'asset.rename-file',
        commandId: 'asset.rename-file',
        expectedEvent: 'asset.rename',
        input: { assetId: 'asset-1', newBaseName: 'renamed' },
        workerResponse: {
          ok: true as const,
          type: 'asset.file-renamed' as const,
          asset: makeAssetSummary('asset-1', 'renamed.png'),
        },
      },
      {
        label: 'asset.rename-files',
        commandId: 'asset.rename-files',
        expectedEvent: 'asset.rename',
        input: { items: [{ assetId: 'asset-1', newBaseName: 'renamed' }] },
        workerResponse: {
          ok: true as const,
          type: 'asset.files-renamed' as const,
          renamedCount: 1,
          skipped: [],
          assets: [makeAssetSummary('asset-1', 'renamed.png')],
        },
      },
    ])('evaluates allow, warn, authorized block, and unauthorized block for $label', async ({
      commandId,
      expectedEvent,
      input,
      workerResponse,
    }) => {
      // 1. allow
      const workerAllowCommands: WorkerCommand[] = [];
      const workerAllow: AutomationWorkerClient = {
        request: async (command): Promise<WorkerResult> => {
          workerAllowCommands.push(command);
          return workerResponse;
        },
      };
      const seenHookInputs: unknown[] = [];
      const gatewayAllow = createAutomationCommandGateway(workerAllow, makeResolver(), {
        filePlanApprovalHandler: {
          prepareAndApprove: async () => makePlan(),
        },
        runWillHooks: async (hookInput) => {
          seenHookInputs.push(hookInput);
          return aggregatePluginHookDecisions([{
            pluginId: 'com.example.guard',
            blockingDeclared: true,
            hasBlockingPermission: true,
            decision: { action: 'allow' },
            timedOut: false,
          }]);
        },
      });
      await expect(gatewayAllow.execute(makeEnvelope(commandId, input))).resolves.toMatchObject({ ok: true });
      expect(seenHookInputs).toHaveLength(1);
      expect(seenHookInputs[0]).toMatchObject({
        event: expectedEvent,
        commandId,
        libraryId: 'library-1',
        summary: { assetCount: 1, assetIds: ['asset-1'] },
      });
      expect(workerAllowCommands).toHaveLength(1);

      // 2. warn (forwarded into plan approval handler)
      const approvalInputs: Array<{ hookWarnings?: readonly string[] }> = [];
      const gatewayWarn = createAutomationCommandGateway(workerAllow, makeResolver(), {
        filePlanApprovalHandler: {
          prepareAndApprove: async (planInput) => {
            approvalInputs.push(planInput);
            return makePlan();
          },
        },
        runWillHooks: async () => aggregatePluginHookDecisions([{
          pluginId: 'com.example.warn',
          blockingDeclared: false,
          hasBlockingPermission: false,
          decision: { action: 'warn', message: 'double-check target' },
          timedOut: false,
        }]),
      });
      await expect(gatewayWarn.execute(makeEnvelope(commandId, input))).resolves.toMatchObject({ ok: true });
      expect(approvalInputs[0]?.hookWarnings).toEqual(['[com.example.warn] double-check target']);

      // 3. authorized block (must abort BEFORE filePlanApprovalHandler or workerClient)
      const blockedPlanPrepare = vi.fn(async () => makePlan());
      const blockedWorkerCall = vi.fn(async (): Promise<WorkerResult> => workerResponse);
      const gatewayBlock = createAutomationCommandGateway(
        { request: blockedWorkerCall },
        makeResolver(),
        {
          filePlanApprovalHandler: { prepareAndApprove: blockedPlanPrepare },
          runWillHooks: async () => {
            const aggregated = aggregatePluginHookDecisions([{
              pluginId: 'com.example.block',
              blockingDeclared: true,
              hasBlockingPermission: true,
              decision: { action: 'block', code: 'LOCKED_ASSET', message: 'Protected asset.' },
              timedOut: false,
            }]);
            if (aggregated.outcome === 'block') {
              throw new PluginHookBlockedError({
                pluginId: aggregated.block.pluginId,
                hookCode: aggregated.block.code,
                message: aggregated.block.message,
              });
            }
            return aggregated;
          },
        },
      );
      await expect(gatewayBlock.execute(makeEnvelope(commandId, input))).resolves.toMatchObject({
        ok: false,
        error: { code: 'PLUGIN_HOOK_BLOCKED' },
      });
      expect(blockedPlanPrepare).not.toHaveBeenCalled();
      expect(blockedWorkerCall).not.toHaveBeenCalled();

      // 4. unauthorized block is ignored -> command proceeds
      const workerUnauthCalls: WorkerCommand[] = [];
      const gatewayUnauth = createAutomationCommandGateway(
        {
          request: async (command): Promise<WorkerResult> => {
            workerUnauthCalls.push(command);
            return workerResponse;
          },
        },
        makeResolver(),
        {
          filePlanApprovalHandler: { prepareAndApprove: async () => makePlan() },
          runWillHooks: async () => aggregatePluginHookDecisions([{
            pluginId: 'com.example.unauth',
            blockingDeclared: true,
            hasBlockingPermission: false,
            decision: { action: 'block', code: 'UNAUTH', message: 'Cannot block without permission.' },
            timedOut: false,
          }]),
        },
      );
      await expect(gatewayUnauth.execute(makeEnvelope(commandId, input))).resolves.toMatchObject({ ok: true });
      expect(workerUnauthCalls).toHaveLength(1);
    });
  });

  it('runs Coordinator runWillHooksForCommand for asset.move and asset.rename with timeout fail-open and authorized block', async () => {
    const manifestBase = {
      manifestVersion: 1 as const,
      version: '1.0.0',
      name: 'Hook Probe',
      description: 'Test hook plugin',
      author: 'Test',
      license: 'MIT',
      engines: { serpent: '>=0.1.0 <1.0.0', pluginApi: 1 as const },
      runtime: { mode: 'restricted' as const, entry: 'entry/main.js', instanceScope: 'library' as const },
    };

    const installed = [
      {
        status: 'valid' as const,
        package: {
          scope: 'library' as const,
          packageDirectory: 'fixture-dir',
          lock: {
            pluginId: 'com.example.blocker',
            version: '1.0.0',
            packageHash: 'a'.repeat(64),
            sourceFingerprint: 'test',
            installedAt: '2026-12-01T00:00:00.000Z',
          },
          manifest: {
            ...manifestBase,
            id: 'com.example.blocker',
            permissions: ['hook.blocking' as const],
            contributes: {
              commands: [],
              menus: {},
              toolbar: [],
              inspector: [],
              viewerActions: [],
              shortcuts: [],
              views: [],
              settings: [],
              hooks: [
                { id: 'block-move', event: 'asset.move', blocking: true },
                { id: 'block-rename', event: 'asset.rename', blocking: true },
              ],
              jobs: [],
              providers: [],
              themes: [],
            },
          },
        },
      },
    ];

    let nextHookResponse: { decision: { action: 'allow' } | { action: 'block'; code: string; message: string }; timedOut: boolean } = {
      decision: { action: 'allow' },
      timedOut: true,
    };

    const packageManager = {
      getSafeMode: async () => false,
      listInstalled: async ({ scope }: { scope: 'user' | 'library' }) => (scope === 'library' ? installed : []),
      resolve: async ({ pluginId }: { pluginId: string }) => pluginId === 'com.example.blocker'
        ? { status: 'resolved' as const, package: installed[0]!.package }
        : { status: 'not-installed' as const },
    } as unknown as PluginPackageManager;

    const invokedEvents: string[] = [];
    const supervisor = {
      activate: async () => undefined,
      deactivate: () => undefined,
      deactivateLibrary: () => undefined,
      deliverDomainEvent: () => undefined,
      invokeHook: async ({ invoke }: { invoke: { event: string } }) => {
        invokedEvents.push(invoke.event);
        return nextHookResponse;
      },
    } as unknown as PluginRuntimeSupervisor;

    const coordinator = new PluginActivationCoordinator({
      packageManager,
      supervisor,
      readEntryFile: async () => 'exports.setup = () => {};',
    });

    await coordinator.onLibraryOpened({
      libraryId: 'library-1',
      libraryDirectory: 'library-dir',
    });

    // Timeout fails open on asset.move
    await expect(coordinator.runWillHooksForCommand({
      commandId: 'asset.move',
      libraryId: 'library-1',
      commandInput: { assetIds: ['asset-1'], targetFolderId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
    })).resolves.toEqual({ outcome: 'allow', warnings: [] });

    // Authorized block throws PluginHookBlockedError on asset.rename-file
    nextHookResponse = {
      decision: { action: 'block', code: 'RENAME_LOCKED', message: 'Cannot rename.' },
      timedOut: false,
    };
    await expect(coordinator.runWillHooksForCommand({
      commandId: 'asset.rename-file',
      libraryId: 'library-1',
      commandInput: { assetId: 'asset-1', newBaseName: 'next-name' },
    })).rejects.toBeInstanceOf(PluginHookBlockedError);

    expect(invokedEvents).toEqual(['asset.move', 'asset.rename']);
  });
});
