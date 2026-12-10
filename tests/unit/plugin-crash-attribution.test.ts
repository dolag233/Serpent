import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PluginCrashAttributionStore,
  classifyPluginCrashReason,
} from '../../src/main/plugin-crash-attribution-store';
import { createPluginPackageRequestHandler } from '../../src/main/plugin-package-ipc';
import type { PluginPackageManager } from '../../src/main/plugin-package-manager';
import type { PluginActivationCoordinator } from '../../src/main/plugin-activation-coordinator';

describe('plugin-crash-attribution', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('classifies crash, hang, and startup failure codes accurately', () => {
    expect(classifyPluginCrashReason('HEARTBEAT_TIMEOUT')).toBe('hung');
    expect(classifyPluginCrashReason('ACTIVATE_FAILED')).toBe('startup-failed');
    expect(classifyPluginCrashReason('RUNTIME_PROCESS_EXITED')).toBe('crashed');
  });

  it('persists crash/hang attribution and surfaces previous-session culprits on next startup', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-crash-attr-'));
    tempDirs.push(userDataDir);

    const storeSession1 = new PluginCrashAttributionStore(userDataDir);
    await storeSession1.record({
      pluginId: 'acme.unstable',
      pluginName: 'Acme Unstable',
      libraryId: 'lib-1',
      packageHash: 'a'.repeat(64),
      failureCode: 'HEARTBEAT_TIMEOUT',
      sessionId: 'session-1',
    });
    await storeSession1.record({
      pluginId: 'acme.crasher',
      pluginName: 'Acme Crasher',
      libraryId: 'lib-1',
      packageHash: 'b'.repeat(64),
      failureCode: 'RUNTIME_PROCESS_EXITED',
      sessionId: 'session-2',
    });

    // Next app launch runs with session-2: only session-1 incidents are surfaced
    const storeSession2 = new PluginCrashAttributionStore(userDataDir);
    const pendingOnSession2 = await storeSession2.listPending({ excludeSessionId: 'session-2' });
    expect(pendingOnSession2).toHaveLength(1);
    expect(pendingOnSession2[0]).toMatchObject({
      pluginId: 'acme.unstable',
      pluginName: 'Acme Unstable',
      reason: 'hung',
      failureCode: 'HEARTBEAT_TIMEOUT',
    });

    // Launching session-3 surfaces both until dismissed
    const pendingOnSession3 = await storeSession2.listPending({ excludeSessionId: 'session-3' });
    expect(pendingOnSession3.map((item) => item.pluginId)).toEqual(['acme.crasher', 'acme.unstable']);

    expect(await storeSession2.dismiss('acme.unstable')).toBe(true);
    const afterDismiss = await storeSession2.listPending({ excludeSessionId: 'session-3' });
    expect(afterDismiss.map((item) => item.pluginId)).toEqual(['acme.crasher']);
  });

  it('handles 1-click disable-crashed-plugin via IPC by tearing down, disabling, and dismissing', async () => {
    const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'serpent-crash-ipc-'));
    tempDirs.push(userDataDir);

    const store = new PluginCrashAttributionStore(userDataDir);
    await store.record({
      pluginId: 'acme.bad-plugin',
      pluginName: 'Bad Plugin',
      libraryId: 'lib-1',
      packageHash: 'c'.repeat(64),
      failureCode: 'HEARTBEAT_TIMEOUT',
      sessionId: 'previous-session',
    });

    const events: string[] = [];
    const manager = {
      disablePlugin: vi.fn(async () => {
        events.push('disablePlugin');
      }),
    } as unknown as PluginPackageManager;
    const coordinator = {
      teardownPlugin: vi.fn(async () => {
        events.push('teardownPlugin');
      }),
    } as unknown as PluginActivationCoordinator;
    const afterMutation = vi.fn(async () => {
      events.push('afterMutation');
    });

    const handler = createPluginPackageRequestHandler({
      manager,
      activationCoordinator: coordinator,
      crashAttributionStore: store,
      currentSessionId: 'current-session',
      resolveLibraryDirectory: async () => '/tmp/lib-1',
      chooseLocalPackage: async () => undefined,
      afterMutation,
    });

    const listResp = await handler({ type: 'plugin-manager.list-crash-attributions' });
    expect(listResp.ok).toBe(true);
    if (listResp.ok && 'crashAttributions' in listResp) {
      expect(listResp.crashAttributions).toHaveLength(1);
      expect(listResp.crashAttributions[0]?.reason).toBe('hung');
    }

    const disableResp = await handler({
      type: 'plugin-manager.disable-crashed-plugin',
      pluginId: 'acme.bad-plugin',
      libraryId: 'lib-1',
    });
    expect(disableResp).toEqual({ ok: true, disabled: true });
    expect(events).toEqual(['teardownPlugin', 'disablePlugin', 'afterMutation']);

    const listAfter = await handler({ type: 'plugin-manager.list-crash-attributions' });
    expect(listAfter.ok).toBe(true);
    if (listAfter.ok && 'crashAttributions' in listAfter) {
      expect(listAfter.crashAttributions).toHaveLength(0);
    }
  });
});
