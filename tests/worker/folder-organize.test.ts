import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import type { LibraryServiceError } from '../../src/worker/library-service';
import { importNoConflict as importFile } from './import-no-conflict';

const roots: string[] = [];
const services: LibraryService[] = [];

function root(): string {
  const value = mkdtempSync(path.join(tmpdir(), 'serpent-folder-organize-'));
  roots.push(value);
  return value;
}

function newService(): LibraryService {
  const service = new LibraryService();
  services.push(service);
  return service;
}

function expectCode(run: () => unknown, code: LibraryServiceError['code']) {
  expect(run).toThrowError(expect.objectContaining({ code }));
}

afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
  for (const value of roots.splice(0)) rmSync(value, { force: true, recursive: true });
});

describe('cloneManagedFolder / moveManagedFolders (Serpent-vgp)', () => {
  it('clones a folder tree with assets as a sibling copy', () => {
    const temp = root();
    const service = newService();
    const library = service.createLibrary({
      displayName: 'Clone',
      selectedParentPath: temp,
    });
    const parent = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Hero',
    });
    const child = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Props',
      parentFolderId: parent.folderId,
    });
    const source = path.join(temp, 'a.png');
    writeFileSync(source, 'payload-a');
    importFile(service, library.libraryId, source, child.folderId);

    const cloned = service.cloneManagedFolder({
      libraryId: library.libraryId,
      folderId: parent.folderId,
    });
    expect(cloned.folder.name).toBe('Hero copy');
    expect(cloned.folder.parentFolderId).toBeNull();
    expect(cloned.clonedFolderCount).toBe(2);
    expect(cloned.clonedAssetCount).toBe(1);
    expect(
      existsSync(path.join(library.libraryPath, 'Assets', 'Hero', 'Props', 'a.png')),
    ).toBe(true);
    expect(
      existsSync(
        path.join(library.libraryPath, 'Assets', 'Hero copy', 'Props', 'a.png'),
      ),
    ).toBe(true);
    expect(
      readFileSync(
        path.join(library.libraryPath, 'Assets', 'Hero copy', 'Props', 'a.png'),
        'utf8',
      ),
    ).toBe('payload-a');
  });

  it('moves a folder under another parent and rewrites asset paths', () => {
    const temp = root();
    const service = newService();
    const library = service.createLibrary({
      displayName: 'Move',
      selectedParentPath: temp,
    });
    const alpha = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Alpha',
    });
    const beta = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Beta',
    });
    const source = path.join(temp, 'shot.png');
    writeFileSync(source, 'shot');
    const imported = importFile(
      service,
      library.libraryId,
      source,
      alpha.folderId,
    ).assets[0]!;

    const moved = service.moveManagedFolders({
      libraryId: library.libraryId,
      folderIds: [alpha.folderId],
      targetParentFolderId: beta.folderId,
      conflictStrategy: 'keep-both',
    });
    expect(moved.movedCount).toBe(1);
    expect(moved.folders[0]).toMatchObject({
      folderId: alpha.folderId,
      parentFolderId: beta.folderId,
      relativePath: 'Beta/Alpha',
    });
    expect(
      existsSync(path.join(library.libraryPath, 'Assets', 'Beta', 'Alpha', 'shot.png')),
    ).toBe(true);
    const assets = service.listAssets({
      libraryId: library.libraryId,
      folderId: alpha.folderId,
      recursive: true,
    });
    expect(assets.find((item) => item.assetId === imported.assetId)?.relativeFilePath).toBe(
      'Beta/Alpha/shot.png',
    );
  });

  it('refuses moving a folder into its own descendant', () => {
    const temp = root();
    const service = newService();
    const library = service.createLibrary({
      displayName: 'MoveRefuse',
      selectedParentPath: temp,
    });
    const parent = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Parent',
    });
    const child = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Child',
      parentFolderId: parent.folderId,
    });
    expectCode(
      () =>
        service.moveManagedFolders({
          libraryId: library.libraryId,
          folderIds: [parent.folderId],
          targetParentFolderId: child.folderId,
        }),
      'FOLDER_NAME_CONFLICT',
    );
  });

  it('keep-both renames when the destination already has the same folder name', () => {
    const temp = root();
    const service = newService();
    const library = service.createLibrary({
      displayName: 'MoveConflict',
      selectedParentPath: temp,
    });
    const dest = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Dest',
    });
    service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Shared',
      parentFolderId: dest.folderId,
    });
    const source = service.createManagedFolder({
      libraryId: library.libraryId,
      name: 'Shared',
    });

    const moved = service.moveManagedFolders({
      libraryId: library.libraryId,
      folderIds: [source.folderId],
      targetParentFolderId: dest.folderId,
      conflictStrategy: 'keep-both',
    });
    expect(moved.movedCount).toBe(1);
    expect(moved.folders[0]?.name).toBe('Shared copy');
    expect(moved.folders[0]?.relativePath).toBe('Dest/Shared copy');
  });

  it('retries transient EBUSY/EPERM locks when moving a folder and logs sanitized failure diagnostics when locks persist', () => {
    const temp = root();
    const waitDelays: number[] = [];
    let failCount = 2;
    const diagnostics: Array<{ scope: string; context?: Record<string, unknown> }> = [];
    const service = new LibraryService({
      renamePath: (from, to) => {
        if (failCount > 0) {
          failCount -= 1;
          const err = Object.assign(new Error('resource busy or locked'), {
            code: failCount === 1 ? 'EPERM' : 'EBUSY',
          });
          throw err;
        }
        renameSync(from, to);
      },
      fsRetryWaitFn: (ms) => waitDelays.push(ms),
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    services.push(service);

    const library = service.createLibrary({
      displayName: 'RetryMove',
      selectedParentPath: temp,
    });
    const alpha = service.createManagedFolder({ libraryId: library.libraryId, name: 'Alpha' });
    const beta = service.createManagedFolder({ libraryId: library.libraryId, name: 'Beta' });

    const moved = service.moveManagedFolders({
      libraryId: library.libraryId,
      folderIds: [alpha.folderId],
      targetParentFolderId: beta.folderId,
    });
    expect(moved.movedCount).toBe(1);
    expect(waitDelays).toEqual([150, 300]);
    expect(existsSync(path.join(library.libraryPath, 'Assets', 'Beta', 'Alpha'))).toBe(true);

    failCount = 10;
    waitDelays.length = 0;
    expect(() =>
      service.moveManagedFolders({
        libraryId: library.libraryId,
        folderIds: [alpha.folderId],
        targetParentFolderId: null,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LIBRARY_NOT_WRITABLE' }));
    expect(waitDelays).toEqual([150, 300, 450, 600]);
    const failureDiag = diagnostics.find((d) => d.scope === 'folder.move.failed');
    expect(failureDiag?.context).toMatchObject({
      libraryId: library.libraryId,
      folderId: alpha.folderId,
      errno: 'EBUSY',
    });
    expect(JSON.stringify(failureDiag?.context ?? {})).not.toContain(library.libraryPath);
  });

  it('drains and requeues active media jobs inside a moved folder before renaming on disk', async () => {
    const temp = root();
    let activeHandleReleased = false;
    let renameSawReleasedHandle = false;
    const service = new LibraryService({
      renamePath: (from, to) => {
        renameSawReleasedHandle = activeHandleReleased;
        renameSync(from, to);
      },
    });
    services.push(service);

    const library = service.createLibrary({
      displayName: 'DrainMove',
      selectedParentPath: temp,
    });
    const source = service.createManagedFolder({ libraryId: library.libraryId, name: 'Source' });
    const target = service.createManagedFolder({ libraryId: library.libraryId, name: 'Target' });
    const filePath = path.join(temp, 'shot.png');
    writeFileSync(filePath, 'shot');
    const imported = importFile(service, library.libraryId, filePath, source.folderId).assets[0]!;

    const internals = service as unknown as {
      openById: Map<string, { connection: { prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown } } }>;
      activeMediaJobs: Map<string, { controller: AbortController; libraryId: string; assetId: string; settled: Promise<void> }>;
    };
    const conn = internals.openById.get(library.libraryId)!.connection;
    const jobId = 'running-thumb-job-1';
    const now = new Date().toISOString();
    conn
      .prepare(
        `INSERT OR REPLACE INTO jobs
           (job_id, library_id, asset_id, revision_id, kind, status, priority, progress, attempt_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'generate_thumbnail', 'running', 300, 0.2, 1, ?, ?)`,
      )
      .run(jobId, library.libraryId, imported.assetId, imported.currentRevisionId, now, now);

    const controller = new AbortController();
    const settled = new Promise<void>((resolve) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          setTimeout(() => {
            activeHandleReleased = true;
            internals.activeMediaJobs.delete(jobId);
            resolve();
          }, 15);
        },
        { once: true },
      );
    });
    internals.activeMediaJobs.set(jobId, {
      controller,
      libraryId: library.libraryId,
      assetId: imported.assetId,
      settled,
    });

    const moved = await service.moveManagedFoldersAsync({
      libraryId: library.libraryId,
      folderIds: [source.folderId],
      targetParentFolderId: target.folderId,
    });

    expect(moved.movedCount).toBe(1);
    expect(renameSawReleasedHandle).toBe(true);
    const jobRow = conn.prepare('SELECT status FROM jobs WHERE job_id = ?').get(jobId) as { status: string };
    expect(jobRow.status).toBe('queued');
  });
});
