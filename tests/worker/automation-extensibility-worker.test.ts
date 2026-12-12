import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { WorkerCommand } from '../../src/shared/protocol/requests';
import type { WorkerResult } from '../../src/shared/protocol/responses';
import {
  executeAutomationReadOnlyWorkerCommand,
  isAutomationReadOnlyWorkerCommand,
} from '../../src/worker/automation-readonly-command-executor';
import { LibraryService } from '../../src/worker/library-service';
import { bytesFromHex, GBK_ZH_README_HEX } from '../fixtures/text-encoding/legacy-text-samples';
import { importNoConflict } from './import-no-conflict';

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const ALT_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const roots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) {
    service.closeAll();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 6 });
  }
});

function createTempLibrary(displayName = 'Batch Extensibility Worker Test') {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-ext-worker-'));
  roots.push(root);
  const service = new LibraryService();
  services.push(service);
  const library = service.createLibrary({
    displayName,
    selectedParentPath: root,
  });
  return { root, service, library };
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

async function execReadOnly(
  service: LibraryService,
  command: WorkerCommand,
): Promise<Extract<WorkerResult, { ok: true }>> {
  const res = await executeAutomationReadOnlyWorkerCommand(service, command);
  if (!res || !res.ok) {
    throw new Error(`Expected readonly worker command ${command.type} to succeed`);
  }
  return res;
}

describe('Batch 1 & Batch 2 Worker & SQLite Integration', () => {
  it('supports duplicate detection (1-6), non-empty folder trash/restore/clone/covers/appearance (1-7), ignore rules + showIgnored (1-8), and health summary (2-1)', async () => {
    const { root, service, library } = createTempLibrary();
    const libraryId = library.libraryId;

    const dupA = path.join(root, 'hero_a.png');
    const dupB = path.join(root, 'hero_b.png');
    const ignoredFile = path.join(root, 'draft_wip.png');
    writeFileSync(dupA, VALID_1X1_PNG);
    writeFileSync(dupB, VALID_1X1_PNG);
    writeFileSync(ignoredFile, ALT_1X1_PNG);

    const folder = service.createManagedFolder({
      libraryId,
      name: 'Characters',
    });
    const impA = importNoConflict(service, libraryId, dupA, folder.folderId);
    const impB = importNoConflict(service, libraryId, dupB, folder.folderId);
    const impIgnored = importNoConflict(service, libraryId, ignoredFile, folder.folderId);
    const assetA = impA.assets[0]!;
    const assetB = impB.assets[0]!;
    expect(impIgnored.assets).toHaveLength(1);

    const dupRead = await execReadOnly(service, {
      type: 'folder.find-duplicates',
      libraryId,
      folderId: folder.folderId,
    });
    expect(dupRead.type).toBe('folder.duplicates');
    if (dupRead.type === 'folder.duplicates') {
      expect(dupRead.groups).toHaveLength(1);
      expect(dupRead.groups[0]?.items.map((item) => item.assetId).sort()).toEqual(
        [assetA.assetId, assetB.assetId].sort(),
      );
    }

    service.setFolderCustomCoverFromAsset({
      libraryId,
      folderIds: [folder.folderId],
      assetId: assetA.assetId,
    });
    service.setEntityAppearance({
      libraryId,
      target: { kind: 'managed-folder', id: folder.folderId },
      appearance: { glyphKind: 'emoji', glyphValue: '😀', colorId: 'indigo' },
    });

    const cloned = service.cloneManagedFolder({
      libraryId,
      folderId: folder.folderId,
    });
    expect(cloned.folder.folderId).toBeTruthy();

    const trashed = await service.trashManagedFolderAsync({
      libraryId,
      folderId: cloned.folder.folderId,
    });
    expect(trashed.rootTombstoneId).toBeTruthy();

    const trashedList = await execReadOnly(service, {
      type: 'folder.list-trashed',
      libraryId,
    });
    expect(trashedList.type).toBe('folder.list-trashed');
    if (trashedList.type === 'folder.list-trashed') {
      expect(trashedList.folders.some((entry) => entry.tombstoneId === trashed.rootTombstoneId)).toBe(true);
    }

    const restored = service.restoreTrashedManagedFolder({
      libraryId,
      tombstoneId: trashed.rootTombstoneId!,
    });
    expect(restored.restoredAssetCount).toBe(3);

    const preview = await execReadOnly(service, {
      type: 'ignore.gitignore.preview',
      libraryId,
      content: '*_wip.png\n',
    });
    if (preview.type === 'ignore.gitignore.preview') {
      expect(preview.preview.addedCount).toBeGreaterThanOrEqual(2);
    }

    service.setGitignore({
      libraryId,
      content: '*_wip.png\n',
    });

    const visibleList = await execReadOnly(service, {
      type: 'asset.list',
      libraryId,
      folderId: folder.folderId,
      recursive: false,
      showIgnored: false,
    });
    const allList = await execReadOnly(service, {
      type: 'asset.list',
      libraryId,
      folderId: folder.folderId,
      recursive: false,
      showIgnored: true,
    });
    if (visibleList.type === 'asset.list' && allList.type === 'asset.list') {
      expect(visibleList.assets).toHaveLength(2);
      expect(allList.assets).toHaveLength(3);
    }

    const dbPath = path.join(library.libraryPath, '.serpent', 'library.db');
    const beforeDigest = sha256File(dbPath);
    const navSummary = await execReadOnly(service, {
      type: 'library.navigation-summary',
      libraryId,
    });
    if (navSummary.type === 'library.navigation-summary') {
      expect(navSummary.summary.allAssetCount).toBe(4);
    }
    expect(sha256File(dbPath)).toBe(beforeDigest);
  });

  it('supports dedicated AI content layer writes without overwriting human metadata (1-2), tag layer removal, image sequences (1-3), and sprite sheets (1-4)', async () => {
    const { root, service, library } = createTempLibrary();
    const libraryId = library.libraryId;

    const thirdPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGNgYGCoBwAAFAAB42m9PAAAAABJRU5ErkJggg==',
      'base64',
    );
    const frame1Path = path.join(root, 'walk_0001.png');
    const frame2Path = path.join(root, 'walk_0002.png');
    const frame3Path = path.join(root, 'walk_0003.png');
    const spritePath = path.join(root, 'explosion_sheet.png');
    writeFileSync(frame1Path, VALID_1X1_PNG);
    writeFileSync(frame2Path, ALT_1X1_PNG);
    writeFileSync(frame3Path, thirdPng);
    writeFileSync(spritePath, VALID_1X1_PNG);

    const frame1 = importNoConflict(service, libraryId, frame1Path).assets[0]!;
    const frame2 = importNoConflict(service, libraryId, frame2Path).assets[0]!;
    const frame3 = importNoConflict(service, libraryId, frame3Path).assets[0]!;
    const spriteAsset = importNoConflict(service, libraryId, spritePath).assets[0]!;

    const meta0 = service.getAssetMetadata({ libraryId, assetId: spriteAsset.assetId });
    service.setAssetMetadata({
      libraryId,
      assetId: spriteAsset.assetId,
      expectedVersion: meta0.entityVersion,
      description: 'Hand-crafted VFX sprite sheet',
      rating: 5,
      spriteSheet: { rows: 4, cols: 4, frameCount: 16, fps: 24 },
    });
    const userTag = service.createTag({ libraryId, name: 'vfx-approved' });
    service.assignTags({
      libraryId,
      assetIds: [spriteAsset.assetId],
      tagIds: [userTag.tagId],
    });

    const aiSaved = service.setAiContent({
      libraryId,
      assetId: spriteAsset.assetId,
      description: 'AI generated explosion sequence on transparent background',
      tags: ['explosion', 'fire-vfx'],
      rating: 4,
      modelVersion: 'gemini-2.5-pro-mcp',
    });
    expect(aiSaved).toEqual({
      assetId: spriteAsset.assetId,
      description: 'AI generated explosion sequence on transparent background',
      tags: ['explosion', 'fire-vfx'],
      rating: 4,
      modelVersion: 'gemini-2.5-pro-mcp',
    });

    const afterAiMeta = service.getAssetMetadata({ libraryId, assetId: spriteAsset.assetId });
    expect(afterAiMeta.description).toBe('Hand-crafted VFX sprite sheet');
    expect(afterAiMeta.rating).toBe(5);
    expect(afterAiMeta.spriteSheet).toEqual({ rows: 4, cols: 4, frameCount: 16, fps: 24 });
    expect(afterAiMeta.tags.map((t) => `${t.name}:${t.source}`).sort()).toEqual([
      'explosion:ai',
      'fire-vfx:ai',
      'vfx-approved:user',
    ]);

    service.removeTags({
      libraryId,
      assetIds: [spriteAsset.assetId],
      tagIds: [userTag.tagId],
      layer: 'ai',
    });
    const stillHasUserTag = service.getAssetMetadata({ libraryId, assetId: spriteAsset.assetId });
    expect(stillHasUserTag.tags.some((t) => t.id === userTag.tagId && t.source === 'user')).toBe(true);

    service.clearAiContent({
      libraryId,
      scope: { kind: 'selection', assetIds: [spriteAsset.assetId] },
      confirm: false,
    });
    const afterClear = service.getAssetMetadata({ libraryId, assetId: spriteAsset.assetId });
    expect(afterClear.description).toBe('Hand-crafted VFX sprite sheet');
    expect(afterClear.tags.map((t) => `${t.name}:${t.source}`)).toEqual(['vfx-approved:user']);

    const seq = service.createImageSequence({
      libraryId,
      assetIds: [frame1.assetId, frame2.assetId, frame3.assetId],
      fps: 12,
    });
    expect(seq.sequence?.frameCount).toBe(3);
    const sequenceId = seq.sequence!.sequenceId;

    const framesResult = await execReadOnly(service, {
      type: 'asset.sequence.frames',
      libraryId,
      assetId: seq.assetId,
    });
    if (framesResult.type === 'asset.sequence.frames') {
      expect(framesResult.frames).toHaveLength(3);
      expect(framesResult.frames.map((item) => item.assetId)).toEqual([
        frame1.assetId,
        frame2.assetId,
        frame3.assetId,
      ]);
    }

    const updatedSeq = service.setImageSequenceFps({
      libraryId,
      sequenceId,
      fps: 30,
    });
    expect(updatedSeq.fps).toBe(30);

    const dissolvedId = service.dissolveImageSequence({
      libraryId,
      sequenceId,
    });
    expect(dissolvedId).toBe(sequenceId);
  });

  it('supports GBK/UTF-8 text read/save and zero-extract ZIP inspection (1-9), color space override (2-0), and atomic cross-format replaceContent with Undo (2-7)', async () => {
    const { root, service, library } = createTempLibrary();
    const libraryId = library.libraryId;

    const gbkPath = path.join(root, 'readme_gbk.txt');
    writeFileSync(gbkPath, bytesFromHex(GBK_ZH_README_HEX));

    const zipPath = path.join(root, 'bundle.zip');
    const zip = new AdmZip();
    zip.addFile('docs/manifest.json', Buffer.from(JSON.stringify({ name: 'bundle', version: 1 }), 'utf8'));
    zip.addFile('textures/albedo.png', VALID_1X1_PNG);
    zip.writeZip(zipPath);

    const imgPath = path.join(root, 'render_pass.png');
    writeFileSync(imgPath, VALID_1X1_PNG);

    const textAsset = importNoConflict(service, libraryId, gbkPath).assets[0]!;
    const zipAsset = importNoConflict(service, libraryId, zipPath).assets[0]!;
    const imageAsset = importNoConflict(service, libraryId, imgPath).assets[0]!;

    expect(isAutomationReadOnlyWorkerCommand({
      type: 'asset.text.read',
      libraryId,
      assetId: textAsset.assetId,
    })).toBe(true);
    const readGbk = await execReadOnly(service, {
      type: 'asset.text.read',
      libraryId,
      assetId: textAsset.assetId,
    });
    expect(readGbk.type).toBe('asset.text.read');
    if (readGbk.type === 'asset.text.read') {
      expect(readGbk.content.length).toBeGreaterThan(4);
      const savedText = service.saveTextAsset({
        libraryId,
        assetId: textAsset.assetId,
        content: 'Updated UTF-8 shader notes',
      });
      expect(savedText.byteSize).toBe(Buffer.byteLength('Updated UTF-8 shader notes', 'utf8'));
    }

    const zipListed = await execReadOnly(service, {
      type: 'asset.zip.list',
      libraryId,
      assetId: zipAsset.assetId,
    });
    if (zipListed.type === 'asset.zip.listed') {
      const manifestEntry = zipListed.files.find((entry) => entry.name === 'docs/manifest.json');
      expect(manifestEntry).toBeDefined();
      const entryRead = await execReadOnly(service, {
        type: 'asset.zip.read-entry',
        libraryId,
        assetId: zipAsset.assetId,
        index: manifestEntry!.index,
      });
      if (entryRead.type === 'asset.zip.entry') {
        const rawText = entryRead.text ?? Buffer.from(entryRead.bytesBase64 ?? '', 'base64').toString('utf8');
        const decoded = JSON.parse(rawText) as { name: string };
        expect(decoded.name).toBe('bundle');
      }
    }

    const colorRes = service.setAssetColorSpaceOverride({
      libraryId,
      assetId: imageAsset.assetId,
      colorSpace: 'ACEScg',
    });
    expect(colorRes.colorSpaceOverride).toBe('ACEScg');

    const originalDiskPath = service.resolveAssetPath(libraryId, imageAsset.assetId);
    expect(existsSync(originalDiskPath)).toBe(true);

    const replaced = service.replaceManagedAssetContent({
      libraryId,
      assetId: imageAsset.assetId,
      dataBase64: ALT_1X1_PNG.toString('base64'),
      expectedRevisionId: imageAsset.currentRevisionId,
      newFileName: 'render_pass.webp',
    });
    expect(replaced.assetId).toBe(imageAsset.assetId);
    const historyStatus = service.getOperationHistoryStatus(libraryId);
    const replaceHistoryId = historyStatus.undoTop?.historyEntryId;
    expect(replaceHistoryId).toBeTruthy();

    const afterReplaceSummary = service.listAssets({
      libraryId,
      recursive: true,
      assetIds: [imageAsset.assetId],
    })[0]!;
    expect(afterReplaceSummary.displayName).toBe('render_pass.webp');
    expect(afterReplaceSummary.relativeFilePath.endsWith('render_pass.webp')).toBe(true);
    const convertedDiskPath = service.resolveAssetPath(libraryId, imageAsset.assetId);
    expect(existsSync(convertedDiskPath)).toBe(true);
    expect(existsSync(originalDiskPath)).toBe(false);

    const undoReplace = await service.undoOperationHistory({
      libraryId,
      expectedHistoryEntryId: replaceHistoryId!,
    });
    expect(undoReplace.historyEntryId).toBe(replaceHistoryId);
    const afterUndoSummary = service.listAssets({
      libraryId,
      recursive: true,
      assetIds: [imageAsset.assetId],
    })[0]!;
    expect(afterUndoSummary.displayName).toBe('render_pass.png');
    expect(existsSync(originalDiskPath)).toBe(true);
    expect(readFileSync(originalDiskPath).equals(VALID_1X1_PNG)).toBe(true);
  });

  it('supports batch extracted metadata reads, tag merge/delete-many/cooccurrence, and setAssetsMetadata (2-8 & 2-9)', async () => {
    const { root, service, library } = createTempLibrary();
    const libraryId = library.libraryId;

    const p1 = path.join(root, 'item1.png');
    const p2 = path.join(root, 'item2.png');
    writeFileSync(p1, VALID_1X1_PNG);
    writeFileSync(p2, ALT_1X1_PNG);

    const a1 = importNoConflict(service, libraryId, p1).assets[0]!;
    const a2 = importNoConflict(service, libraryId, p2).assets[0]!;

    const m1 = service.getAssetMetadata({ libraryId, assetId: a1.assetId });
    const m2 = service.getAssetMetadata({ libraryId, assetId: a2.assetId });
    const batchUpdated = service.setAssetsMetadata({
      libraryId,
      items: [
        { assetId: a1.assetId, expectedVersion: m1.entityVersion, rating: 4, author: 'Studio A' },
        { assetId: a2.assetId, expectedVersion: m2.entityVersion, rating: 5, author: 'Studio B' },
      ],
    });
    expect(batchUpdated).toHaveLength(2);

    const extractedBatch = await execReadOnly(service, {
      type: 'asset.extracted-metadata.get-many',
      libraryId,
      assetIds: [a1.assetId, a2.assetId],
    });
    expect(extractedBatch.type).toBe('asset.extracted-metadata.got-many');
    if (extractedBatch.type === 'asset.extracted-metadata.got-many') {
      expect(extractedBatch.items).toHaveLength(2);
    }

    const t1 = service.createTag({ libraryId, name: 'sci-fi' });
    const t2 = service.createTag({ libraryId, name: 'scifi-legacy' });
    const t3 = service.createTag({ libraryId, name: 'mecha' });
    const t4 = service.createTag({ libraryId, name: 'temp-unused' });
    service.assignTags({ libraryId, assetIds: [a1.assetId], tagIds: [t1.tagId, t3.tagId] });
    service.assignTags({ libraryId, assetIds: [a2.assetId], tagIds: [t2.tagId, t3.tagId] });

    const merged = service.mergeTags({
      libraryId,
      sourceTagIds: [t1.tagId, t2.tagId],
      name: 'sci-fi',
    });
    expect(merged.assetCount).toBe(2);

    const cooc = await execReadOnly(service, {
      type: 'tag.cooccurrence',
      libraryId,
      maxNodes: 10,
    });
    if (cooc.type === 'tag.cooccurrence') {
      expect(cooc.graph.nodes.some((entry) => entry.tagId === t3.tagId)).toBe(true);
    }

    const deletedMany = service.deleteTags({
      libraryId,
      tagIds: [t4.tagId],
    });
    expect(deletedMany.deletedTagIds).toEqual([t4.tagId]);
  });
});
