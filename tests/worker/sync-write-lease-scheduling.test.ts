import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { performanceLaneForCommand } from '../../src/shared/performance-contract';
import type { WorkerCommand } from '../../src/shared/protocol/requests';
import { InteractiveScheduler } from '../../src/worker/interactive-scheduler';
import { LibraryService } from '../../src/worker/library-service';
import { createWorkerRequestDispatcher } from '../../src/worker/runtime/request-dispatcher';
import { WebDAVDriver } from '../../src/worker/sync/webdav-driver';

const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-sync-lease-'));
  const service = new LibraryService();
  cleanups.push(() => {
    service.closeAll();
    rmSync(root, { recursive: true, force: true });
  });
  const { libraryId } = service.createLibrary({ displayName: 'Lease', selectedParentPath: root });
  const scheduler = new InteractiveScheduler();
  const dispatcher = createWorkerRequestDispatcher({
    libraryService: service,
    interactiveScheduler: scheduler,
  } as unknown as Parameters<typeof createWorkerRequestDispatcher>[0]);
  let sequence = 0;
  const send = (command: WorkerCommand) => {
    const requestId = `request-${++sequence}`;
    return scheduler.schedule(
      { requestId, lane: performanceLaneForCommand(command), libraryId },
      () => dispatcher.handleRequest({ requestId, command }),
    );
  };
  return { service, libraryId, send };
}

/** Resolve with 'pending' instead of hanging the test when nothing settles. */
function settleWithin(work: Promise<unknown>, milliseconds = 2_000): Promise<unknown> {
  return Promise.race([
    work,
    new Promise((resolve) => setTimeout(() => resolve('pending'), milliseconds)),
  ]);
}

/** Start `sync.run` and park it on its first network request. */
function startSync(libraryId: string, send: ReturnType<typeof setup>['send']) {
  let finishNetwork!: () => void;
  vi.spyOn(WebDAVDriver.prototype, 'probe').mockImplementation(
    () => new Promise((_resolve, reject) => {
      finishNetwork = () => reject(new Error('network finished'));
    }),
  );
  const sync = send({
    type: 'sync.run',
    libraryId,
    baseUrl: 'https://dav.example.test/',
    deviceId: 'device-a',
  }).catch((error: Error) => error.message);
  return { sync, finishNetwork: () => finishNetwork() };
}

describe('writes sent while a sync is waiting on the network', () => {
  it('runs the write after the sync instead of deadlocking with it', async () => {
    const { libraryId, send } = setup();
    const { sync, finishNetwork } = startSync(libraryId, send);

    const completed: string[] = [];
    const write = send({ type: 'tag.create', libraryId, name: 'during-sync' });
    void write.then(() => completed.push('first'));
    await new Promise((resolve) => setTimeout(resolve, 70));
    const laterWrite = send({ type: 'tag.create', libraryId, name: 'also-during-sync' });
    void laterWrite.then(() => completed.push('second'));
    // The waiting writes must not hold back reads either.
    await expect(settleWithin(send({ type: 'library.list' })))
      .resolves.toMatchObject({ ok: true });
    await expect(settleWithin(write, 200)).resolves.toBe('pending');

    finishNetwork();
    await expect(settleWithin(sync)).resolves.toBe('network finished');
    await expect(settleWithin(write)).resolves.toMatchObject({ ok: true, type: 'tag.created' });
    await expect(settleWithin(laterWrite)).resolves.toMatchObject({ ok: true, type: 'tag.created' });
    expect(completed).toEqual(['first', 'second']);
  });

  it('fails a waiting write when its library is closed', async () => {
    const { service, libraryId, send } = setup();
    await service.acquireWriteLease(libraryId);
    const write = send({ type: 'tag.create', libraryId, name: 'during-close' })
      .catch((error: { code?: string }) => error.code);

    service.closeLibrary(libraryId);

    await expect(settleWithin(write)).resolves.toBe('LIBRARY_NOT_OPEN');
  });
});
