import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import { executeOnlineWorkerCommand } from '../../src/worker/handlers/online';
import { importNoConflict } from './import-no-conflict';

const temporaryRoots: string[] = [];
const openServices: LibraryService[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-online-worker-'));
  temporaryRoots.push(root);
  return root;
}

function trackService(service: LibraryService): LibraryService {
  openServices.push(service);
  return service;
}

afterEach(async () => {
  for (const service of openServices.splice(0)) {
    await service.closeAllAsync();
  }
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

// Minimal valid ftyp+moov stub bytes sufficient for SHA-256 and non-empty staging checks in unit tests
const FAKE_MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
]);

describe('online webpage and online video worker workflows', () => {
  it('creates .serpentweb and generates both fetched and offline fallback thumbnails', async () => {
    const root = temporaryRoot();
    const service = trackService(new LibraryService({
      onlineMediaResolver: async (req) => ({
        type: 'online-media.resolve.response',
        requestId: req.requestId,
        result: {
          ok: true,
          kind: 'webpage',
          url: req.url,
          title: 'Design Reference Guide',
          site: 'example.com',
          provider: 'generic',
          description: 'Curated visual direction reference',
          coverUrl: 'https://example.com/cover.png',
        },
      }),
      onlineThumbnailGenerator: async (req) => ({
        type: 'online-media.thumbnail.response',
        requestId: req.requestId,
        result: {
          status: 'ready',
          imageBytes: new Uint8Array(VALID_1X1_PNG),
          mimeType: 'image/png',
          width: 1,
          height: 1,
        },
      }),
    }));

    const lib = service.createLibrary({ displayName: 'OnlineWeb', selectedParentPath: root });
    const created = await service.createOnlineAsset({
      libraryId: lib.libraryId,
      url: 'https://example.com/guide',
      tags: ['UI', 'Reference'],
    });

    expect(created.asset.mediaType).toBe('webpage');
    expect(created.asset.relativeFilePath.endsWith('.serpentweb')).toBe(true);
    expect(created.descriptor.kind).toBe('webpage');
    expect(created.descriptor.title).toBe('Design Reference Guide');

    const thumb = await service.generateThumbnail({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
    });
    expect(thumb?.artifactId).toBeTruthy();

    const preview = service.getPreviewArtifact(lib.libraryId, created.asset.assetId, 'viewer');
    expect(preview.mediaType).toBe('webpage');
    expect(preview.status).toBe('ready');
    expect(preview.artifactId).toBe(thumb?.artifactId);
    expect(preview.playbackMode).toBe('source');
    const realRead = await service.readOnlineAsset({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
    });
    expect(realRead.isFallbackThumbnail).toBe(false);

    // Also test offline fallback thumbnail generation when cover fetch falls back.
    const offlineService = trackService(new LibraryService({
      onlineThumbnailGenerator: async (req) => ({
        type: 'online-media.thumbnail.response',
        requestId: req.requestId,
        result: { status: 'fallback', reason: 'OFFLINE' },
      }),
    }));
    const root2 = temporaryRoot();
    const lib2 = offlineService.createLibrary({ displayName: 'OfflineWeb', selectedParentPath: root2 });
    const offlineCreated = await offlineService.createOnlineAsset({
      libraryId: lib2.libraryId,
      url: 'https://offline.example.com/article',
      skipResolve: true,
    });
    const fallbackThumb = await offlineService.generateThumbnail({
      libraryId: lib2.libraryId,
      assetId: offlineCreated.asset.assetId,
    });
    expect(fallbackThumb?.artifactId).toBeTruthy();
    const offlineRead = await offlineService.readOnlineAsset({
      libraryId: lib2.libraryId,
      assetId: offlineCreated.asset.assetId,
    });
    expect(offlineRead.isFallbackThumbnail).toBe(true);
  });

  it('creates .serpentvideo, updates/refreshes metadata, saves a captured frame, and converts to local video preserving tags & collections', async () => {
    const root = temporaryRoot();
    let resolveCount = 0;
    const service = trackService(new LibraryService({
      onlineMediaResolver: async (req) => {
        resolveCount += 1;
        return {
          type: 'online-media.resolve.response',
          requestId: req.requestId,
          result: {
            ok: true,
            kind: 'video',
            url: req.url,
            title: resolveCount === 1 ? 'Shader Showcase' : 'Shader Showcase Updated',
            site: 'cdn.example.com',
            provider: 'direct',
            streamUrl: 'https://cdn.example.com/showcase.mp4',
            streamKind: 'mp4',
            durationMs: 42_000,
            width: 1920,
            height: 1080,
          },
        };
      },
      onlineVideoDownloader: async (req) => {
        writeFileSync(req.destinationPath, FAKE_MP4_BYTES);
        return {
          type: 'online-media.download-video.response',
          requestId: req.requestId,
          result: {
            ok: true,
            filePath: req.destinationPath,
            extension: '.mp4',
            contentType: 'video/mp4',
            byteSize: FAKE_MP4_BYTES.byteLength,
          },
        };
      },
    }));

    const lib = service.createLibrary({ displayName: 'OnlineVideo', selectedParentPath: root });
    const folder = service.createManagedFolder({ libraryId: lib.libraryId, name: 'Motion' });
    const created = await service.createOnlineAsset({
      libraryId: lib.libraryId,
      folderId: folder.folderId,
      url: 'https://cdn.example.com/showcase.mp4',
      kind: 'video',
      tags: ['Shader', 'VFX'],
    });
    expect(created.asset.mediaType).toBe('video');
    expect(created.asset.relativeFilePath.endsWith('.serpentvideo')).toBe(true);

    const collection = service.createCollection({ libraryId: lib.libraryId, name: 'Favorites' });
    service.addCollectionAssets({
      libraryId: lib.libraryId,
      collectionId: collection.collectionId,
      assetIds: [created.asset.assetId],
    });
    const metaBefore = service.getAssetMetadata({ libraryId: lib.libraryId, assetId: created.asset.assetId });
    service.setAssetMetadata({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
      expectedVersion: metaBefore.entityVersion,
      rating: 5,
      favorite: true,
    });

    const thumb = await service.generateThumbnail({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
    });
    expect(thumb?.artifactId).toBeTruthy();

    const preview = service.getPreviewArtifact(lib.libraryId, created.asset.assetId, 'viewer');
    expect(preview.mediaType).toBe('video');
    expect(preview.sourceMimeType).toBe('application/json');
    expect(preview.posterArtifactId).toBe(thumb?.artifactId);

    const frame = await service.saveOnlineVideoFrame({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
      imageBase64: `data:image/png;base64,${VALID_1X1_PNG.toString('base64')}`,
      mimeType: 'image/png',
      timestampMs: 5000,
    });
    expect(frame.asset.mediaType).toBe('image');
    expect(frame.asset.relativeFilePath).toMatch(/^Motion\/.*-frame-5s\.png$/u);

    const refreshed = await service.refreshOnlineAsset({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
    });
    expect(refreshed.descriptor.title).toBe('Shader Showcase Updated');

    const oldOnlinePath = path.join(lib.libraryPath, 'Assets', ...created.asset.relativeFilePath.split('/'));
    const refreshedOnlinePath = path.join(lib.libraryPath, 'Assets', ...refreshed.asset.relativeFilePath.split('/'));
    expect(refreshed.asset.relativeFilePath).not.toBe(created.asset.relativeFilePath);
    expect(existsSync(oldOnlinePath)).toBe(false);
    expect(existsSync(refreshedOnlinePath)).toBe(true);

    const downloaded = await service.downloadOnlineVideo({
      libraryId: lib.libraryId,
      assetId: created.asset.assetId,
    });
    expect(downloaded.asset.assetId).toBe(created.asset.assetId);
    expect(downloaded.asset.relativeFilePath.endsWith('.mp4')).toBe(true);
    expect(existsSync(refreshedOnlinePath)).toBe(false);

    const newLocalPath = path.join(lib.libraryPath, 'Assets', ...downloaded.asset.relativeFilePath.split('/'));
    expect(existsSync(newLocalPath)).toBe(true);

    const metaAfter = service.getAssetMetadata({ libraryId: lib.libraryId, assetId: created.asset.assetId });
    expect(metaAfter.rating).toBe(5);
    expect(metaAfter.favorite).toBe(true);
    expect(metaAfter.tags.map((tag) => tag.name).sort()).toEqual(['Shader', 'VFX']);
    expect(metaAfter.sourcePageUrl).toBe('https://cdn.example.com/showcase.mp4');
    const colAssets = service.listCollectionAssets({
      libraryId: lib.libraryId,
      collectionId: collection.collectionId,
      recursive: true,
    });
    expect(colAssets.map((a) => a.assetId)).toContain(created.asset.assetId);
  });

  it('converts imported .url and .webloc files into .serpentweb / .serpentvideo assets', async () => {
    const root = temporaryRoot();
    const importSourceDir = path.join(root, 'shortcuts');
    const urlPath = path.join(importSourceDir, 'Concept Art.url');
    const weblocPath = path.join(importSourceDir, 'Animation Reel.webloc');
    const service = trackService(new LibraryService({}));
    const lib = service.createLibrary({ displayName: 'ShortcutImport', selectedParentPath: root });

    // Create shortcut files in temporary source directory
    await import('node:fs').then(({ mkdirSync }) => {
      mkdirSync(importSourceDir, { recursive: true });
      writeFileSync(urlPath, '[InternetShortcut]\r\nURL=https://artstation.com/artwork/demo\r\n', 'utf-8');
      writeFileSync(
        weblocPath,
        '<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>URL</key><string>https://www.bilibili.com/video/BV1xx411c7mD</string></dict></plist>',
        'utf-8',
      );
    });

    importNoConflict(service, lib.libraryId, urlPath);
    importNoConflict(service, lib.libraryId, weblocPath);

    const assets = service.listAssets({ libraryId: lib.libraryId, recursive: true });
    const webAsset = assets.find((a) => a.relativeFilePath.endsWith('.serpentweb'));
    const videoAsset = assets.find((a) => a.relativeFilePath.endsWith('.serpentvideo'));
    expect(webAsset?.mediaType).toBe('webpage');
    expect(videoAsset?.mediaType).toBe('video');

    const loadedWeb = await service.readOnlineAsset({ libraryId: lib.libraryId, assetId: webAsset!.assetId });
    expect(loadedWeb.descriptor.url).toBe('https://artstation.com/artwork/demo');

    const loadedVideo = await service.readOnlineAsset({ libraryId: lib.libraryId, assetId: videoAsset!.assetId });
    expect(loadedVideo.descriptor.provider).toBe('bilibili');
  });

  it('dispatches online.asset.* commands through executeOnlineWorkerCommand', async () => {
    const root = temporaryRoot();
    const service = trackService(new LibraryService({}));
    const lib = service.createLibrary({ displayName: 'CmdDispatch', selectedParentPath: root });
    const scheduled: string[] = [];

    const created = await executeOnlineWorkerCommand(
      service,
      {
        requestId: 'req-1',
        command: {
          type: 'online.asset.create',
          libraryId: lib.libraryId,
          url: 'https://example.org/docs',
          skipResolve: true,
        },
      },
      {
        scheduleMutationThumbnails: (_libraryId, ids) => scheduled.push(...ids),
      },
    );
    expect(created?.ok).toBe(true);
    if (created?.ok && created.type === 'online.asset.created') {
      expect(scheduled).toContain(created.asset.assetId);
      const updated = await executeOnlineWorkerCommand(
        service,
        {
          requestId: 'req-2',
          command: {
            type: 'online.asset.update',
            libraryId: lib.libraryId,
            assetId: created.asset.assetId,
            title: 'Renamed Docs',
          },
        },
        {
          scheduleMutationThumbnails: (_libraryId, ids) => scheduled.push(...ids),
        },
      );
      expect(updated?.ok).toBe(true);
      if (updated?.ok && updated.type === 'online.asset.updated') {
        expect(updated.descriptor.title).toBe('Renamed Docs');
      }
    }
  });
});
