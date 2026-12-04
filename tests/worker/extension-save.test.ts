import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import { executeAssetIngestionWorkerCommand } from '../../src/worker/handlers/asset-ingestion';
import { executeExtensionWorkerCommand } from '../../src/worker/handlers/extension';
import type { AssetImportedEvent } from '../../src/shared/protocol/responses';
import type { PinnedHttpTransport } from '../../src/worker/secure-http-download';

const temporaryRoots: string[] = [];
const require = createRequire(import.meta.url);
const TestDatabase = require('better-sqlite3') as new (filename: string) => {
  prepare(source: string): {
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): unknown;
  };
  close(): void;
};

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'serpent-test-extension-'));
  temporaryRoots.push(dir);
  return dir;
}

const fetchBackedPinnedTransport: PinnedHttpTransport = async ({ headers, signal, url }) => {
  const response = await fetch(url, { headers, redirect: 'manual', signal });
  const reader = response.body?.getReader();
  return {
    status: response.status,
    headers: response.headers,
    body: reader ? {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      },
    } : null,
    cancel: () => { void reader?.cancel(); },
  };
};

function createTestLibrary(options?: ConstructorParameters<typeof LibraryService>[0]): { service: LibraryService; libraryId: string } {
  const libraryPath = tempDir();
  const service = new LibraryService({ pinnedHttpTransport: fetchBackedPinnedTransport, ...options });
  const library = service.createLibrary({
    displayName: `test-${randomUUID()}`,
    selectedParentPath: libraryPath,
  });
  // Open the library we just created (it was auto-opened by createLibrary)
  service.closeLibrary(library.libraryId);
  const opened = service.openLibrary(
    path.join(libraryPath, library.displayName),
  );
  return { service, libraryId: opened.libraryId };
}

function stubFetch(
  options: {
    status?: number;
    contentType?: string;
    body?: Uint8Array;
    error?: Error;
    contentDisposition?: string;
    contentLength?: string;
    location?: string;
    chunks?: Uint8Array[];
  } = {},
): void {
  const {
    status = 200,
    contentType = 'image/png',
    body,
    error,
    contentDisposition,
    contentLength,
    location,
    chunks,
  } = options;

  if (error) {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    return;
  }

  const magicByContentType: Record<string, number[]> = {
    'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
    'image/gif': [...Buffer.from('GIF89a')],
    'image/tiff': [0x49, 0x49, 0x2a, 0x00],
    'image/webp': [...Buffer.from('RIFF0000WEBP')],
    'image/bmp': [...Buffer.from('BM')],
    'video/mp4': [0, 0, 0, 24, ...Buffer.from('ftypisom')],
    'video/quicktime': [0, 0, 0, 24, ...Buffer.from('ftypqt  ')],
    'video/webm': [0x1a, 0x45, 0xdf, 0xa3],
    'video/x-msvideo': [...Buffer.from('RIFF0000AVI ')],
    'video/x-ms-wmv': [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c],
    'audio/mpeg': [...Buffer.from('ID3'), 0x04, 0x00],
    'audio/mp3': [0xff, 0xfb, 0x90, 0x64],
    'audio/wav': [...Buffer.from('RIFF0000WAVE')],
    'audio/x-wav': [...Buffer.from('RIFF0000WAVE')],
    'audio/wave': [...Buffer.from('RIFF0000WAVE')],
    'audio/ogg': [...Buffer.from('OggS'), 0x00],
    'application/ogg': [...Buffer.from('OggS'), 0x00],
    'audio/opus': [...Buffer.from('OggS'), 0x00],
    'audio/mp4': [0, 0, 0, 24, ...Buffer.from('ftypM4A ')],
    'audio/x-m4a': [0, 0, 0, 24, ...Buffer.from('ftypM4A ')],
    'audio/m4a': [0, 0, 0, 24, ...Buffer.from('ftypM4A ')],
    'audio/aac': [0xff, 0xf1, 0x50, 0x80],
    'audio/x-aac': [0xff, 0xf1, 0x50, 0x80],
    'audio/flac': [...Buffer.from('fLaC'), 0x00],
    'audio/x-flac': [...Buffer.from('fLaC'), 0x00],
    'audio/webm': [0x1a, 0x45, 0xdf, 0xa3],
    'audio/aiff': [...Buffer.from('FORM0000AIFF')],
    'audio/x-aiff': [...Buffer.from('FORM0000AIFC')],
  };
  const defaultBody = new Uint8Array([
    ...(magicByContentType[contentType] ?? [0]),
    0x00, 0x00, 0x00, 0x00,
  ]);

  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers({
        'content-type': contentType,
        ...(contentDisposition ? { 'content-disposition': contentDisposition } : {}),
        ...(contentLength ? { 'content-length': contentLength } : {}),
        ...(location ? { location } : {}),
      }),
      body: {
        getReader() {
          const values = chunks ?? [body ?? defaultBody];
          let index = 0;
          return {
            read() {
              if (index >= values.length) return Promise.resolve({ done: true, value: undefined });
              return Promise.resolve({ done: false, value: values[index++] });
            },
            cancel: vi.fn(),
          };
        },
      },
    }),
  );
}

function unstubFetch(): void {
  vi.unstubAllGlobals();
}

describe('saveAssetFromUrl', () => {
  let service: LibraryService;
  let libraryId = '';

  beforeEach(() => {
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
    });
    service = lib.service;
    libraryId = lib.libraryId;
  });

  afterEach(() => {
    try {
      service.closeAll();
    } catch {
      // Best effort.
    }
    unstubFetch();
    vi.useRealTimers();
    for (const root of temporaryRoots.splice(0)) {
      try { rmSync(root, { recursive: true, force: true }); } catch { /* ok */ }
    }
  });

  it('downloads an image and imports it as a managed asset', async () => {
    stubFetch({ contentType: 'image/png' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/gallery',
      mediaUrl: 'https://example.com/photo.png',
    });

    expect(result.asset).toBeDefined();
    expect(result.asset.assetId).toBeTruthy();
    expect(result.asset.displayName).toBe('photo.png');
    expect(result.asset.availability).toBe('available');

    // Verify the asset appears in the listing.
    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(1);
    expect(assets[0]!.assetId).toBe(result.asset.assetId);

    // Verify source_page_url metadata was set.
    const metadata = service.getAssetMetadata({ libraryId, assetId: result.asset.assetId });
    expect(metadata.sourcePageUrl).toBe('https://example.com/gallery');
  });

  it('imports an ordinary browser drag without inventing a source page URL', async () => {
    stubFetch({ contentType: 'image/png' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      mediaUrl: 'https://cdn.example.com/photo.png',
      mediaType: 'image',
    });

    expect(result.asset.displayName).toBe('photo.png');
    expect(service.getAssetMetadata({ libraryId, assetId: result.asset.assetId }).sourcePageUrl).toBeNull();
  });

  it('rolls back the downloaded file and asset when source-page metadata cannot commit', async () => {
    service.closeAll();
    const diagnostics: Array<{ context?: Record<string, unknown> }> = [];
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      failAt: 'after-import-metadata',
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    service = lib.service;
    libraryId = lib.libraryId;
    stubFetch({ contentType: 'image/png' });

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/gallery?token=secret#private',
      mediaUrl: 'https://cdn.example.com/photo.png?signature=secret#private',
    })).rejects.toMatchObject({ code: 'IMPORT_APPLY_FAILED' });

    expect(service.listAssets({ libraryId, recursive: true })).toEqual([]);
    const library = service.listLibraries().find((candidate) => candidate.libraryId === libraryId)!;
    expect(readdirSync(path.join(library.libraryPath, 'Assets'))).toEqual([]);
    expect(diagnostics.at(-1)?.context).toMatchObject({
      sourcePageUrl: 'https://example.com/gallery',
      mediaUrl: 'https://cdn.example.com/photo.png',
    });
    expect(JSON.stringify(diagnostics)).not.toContain('secret');
  });

  it('recovers a URL import on reopen after a crash between file placement and database commit', async () => {
    service.closeAll();
    const crashingLibrary = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      failAt: 'crash-after-place',
    });
    service = crashingLibrary.service;
    libraryId = crashingLibrary.libraryId;
    stubFetch({ contentType: 'image/png' });
    const library = service.listLibraries().find((candidate) => candidate.libraryId === libraryId)!;

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/gallery',
      mediaUrl: 'https://cdn.example.com/photo.png',
    })).rejects.toMatchObject({ code: 'IMPORT_APPLY_FAILED' });

    expect(readFileSync(path.join(library.libraryPath, 'Assets', 'photo.png'))).toBeDefined();
    expect(readdirSync(path.join(library.libraryPath, '.serpent', 'operations'))).toHaveLength(1);
    service.closeAll();

    const recovered = new LibraryService();
    const reopened = recovered.openLibrary(library.libraryPath);
    expect(recovered.listAssets({ libraryId: reopened.libraryId, recursive: true })).toEqual([]);
    expect(readdirSync(path.join(reopened.libraryPath, 'Assets'))).toEqual([]);
    expect(existsSync(path.join(reopened.libraryPath, '.serpent', 'operations'))).toBe(false);
    recovered.closeAll();
  });

  it('downloads a video with mediaType and sets correct filename', async () => {
    stubFetch({ contentType: 'video/mp4' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/watch',
      mediaUrl: 'https://example.com/clip.mp4',
      mediaType: 'video/mp4',
    });

    expect(result.asset.displayName).toBe('clip.mp4');
    expect(result.asset.availability).toBe('available');
  });

  it('uses Content-Disposition filename when present', async () => {
    stubFetch({
      contentType: 'image/jpeg',
      contentDisposition: 'attachment; filename="renamed.jpg"',
    });

    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/some-id/raw',
    });

    expect(result.asset.displayName).toBe('renamed.jpg');
  });

  it('derives extension from Content-Type when URL has no extension', async () => {
    stubFetch({ contentType: 'image/webp' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/raw-image',
    });

    expect(result.asset.displayName).toBe('raw-image.webp');
  });

  it('rejects non-2xx HTTP responses', async () => {
    stubFetch({ status: 404, contentType: 'text/html' });

    await expect(
      service.saveAssetFromUrl({
        libraryId,
        sourcePageUrl: 'https://example.com/page',
        mediaUrl: 'https://example.com/not-found.png',
      }),
    ).rejects.toThrow();

    // No asset should exist.
    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(0);
  });

  it('rejects unsupported Content-Type', async () => {
    stubFetch({ contentType: 'application/pdf' });

    await expect(
      service.saveAssetFromUrl({
        libraryId,
        sourcePageUrl: 'https://example.com/page',
        mediaUrl: 'https://example.com/doc.pdf',
      }),
    ).rejects.toThrow();

    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(0);
  });

  it('rejects a missing Content-Type with a specific reason', async () => {
    stubFetch({ contentType: '' });
    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    })).rejects.toMatchObject({ reason: 'MIME_TYPE_MISSING' });
  });

  it('rejects an extension that conflicts with the declared MIME type', async () => {
    stubFetch({ contentType: 'image/png' });
    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.jpg',
    })).rejects.toMatchObject({ reason: 'MIME_EXTENSION_MISMATCH' });
  });

  it('rejects forged media whose magic bytes conflict with its MIME type', async () => {
    stubFetch({
      contentType: 'image/png',
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    });
    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    })).rejects.toMatchObject({ reason: 'MAGIC_BYTES_MISMATCH' });
  });

  it('rejects forged magic from the prefix without consuming the complete response', async () => {
    service.closeAll();
    let chunksRead = 0;
    const transport: PinnedHttpTransport = async () => ({
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: {
        async *[Symbol.asyncIterator]() {
          chunksRead += 1;
          yield new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
          chunksRead += 1;
          yield new Uint8Array(1024 * 1024);
        },
      },
      cancel: vi.fn(),
    });
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      pinnedHttpTransport: transport,
    });
    service = lib.service;
    libraryId = lib.libraryId;

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    })).rejects.toMatchObject({ reason: 'MAGIC_BYTES_MISMATCH' });
    expect(chunksRead).toBe(1);
  });

  it.each([
    ['image/png', 'asset.png'],
    ['image/jpeg', 'asset.jpeg'],
    ['image/jpeg', 'asset.jfif'],
    ['image/gif', 'asset.gif'],
    ['image/tiff', 'asset.tif'],
    ['image/webp', 'asset.webp'],
    ['image/bmp', 'asset.bmp'],
    ['video/mp4', 'asset.mp4'],
    ['video/webm', 'asset.webm'],
    ['video/quicktime', 'asset.mov'],
    ['audio/mpeg', 'asset.mp3'],
    ['audio/mp3', 'asset.mp3'],
    ['audio/wav', 'asset.wav'],
    ['audio/ogg', 'asset.ogg'],
    ['audio/opus', 'asset.opus'],
    ['audio/mp4', 'asset.m4a'],
    ['audio/aac', 'asset.aac'],
    ['audio/flac', 'asset.flac'],
    ['audio/aiff', 'asset.aiff'],
  ])('accepts matching MIME, extension, and magic for %s', async (contentType, filename) => {
    stubFetch({ contentType });
    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: `https://example.com/${filename}`,
    });
    expect(result.asset.displayName).toBe(filename);
    if (contentType.startsWith('audio/')) {
      expect(result.asset.mediaType).toBe('audio');
    }
  });

  it('accepts chunked ID3 MP3, raw MPEG sync, and rejects WEBP disguised as WAV', async () => {
    stubFetch({
      contentType: 'audio/mpeg',
      chunks: [Buffer.from('ID'), Buffer.from('3\x04\x00\x00')],
    });
    const chunkedMp3 = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/listen',
      mediaUrl: 'https://example.com/chunked.mp3',
    });
    expect(chunkedMp3.asset.mediaType).toBe('audio');

    stubFetch({
      contentType: 'audio/wav',
      body: Buffer.from('RIFF0000WEBP'),
    });
    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/listen',
      mediaUrl: 'https://example.com/forged.wav',
    })).rejects.toMatchObject({ reason: 'MAGIC_BYTES_MISMATCH' });
  });

  it('rejects network errors', async () => {
    stubFetch({ error: new Error('ECONNREFUSED') });

    await expect(
      service.saveAssetFromUrl({
        libraryId,
        sourcePageUrl: 'https://example.com/page',
        mediaUrl: 'https://example.com/photo.png',
      }),
    ).rejects.toThrow();

    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(0);
  });

  it('rejects abort/timeout errors', async () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    stubFetch({ error: abortError });

    await expect(
      service.saveAssetFromUrl({
        libraryId,
        sourcePageUrl: 'https://example.com/page',
        mediaUrl: 'https://example.com/photo.png',
      }),
    ).rejects.toThrow();

    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(0);
  });

  it('saves to a target folder when specified', async () => {
    // Create a managed folder.
    const folder = service.createManagedFolder({ libraryId, name: 'MyFolder' });
    stubFetch({ contentType: 'image/png' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      targetFolderId: folder.folderId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });

    expect(result.asset.managedFolderId).toBe(folder.folderId);

    // Listing assets by folder should include it.
    const folderAssets = service.listAssets({ libraryId, folderId: folder.folderId, recursive: false });
    expect(folderAssets).toHaveLength(1);
    expect(folderAssets[0]!.assetId).toBe(result.asset.assetId);
  });

  it('saves to Assets/ root when no target folder specified', async () => {
    stubFetch({ contentType: 'image/png' });

    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });

    expect(result.asset.managedFolderId).toBeNull();

    // Asset should appear in root listing.
    const rootAssets = service.listAssets({ libraryId, recursive: false });
    expect(rootAssets).toHaveLength(1);
  });

  it('handles same-name conflict with keep-both (auto-rename)', async () => {
    stubFetch({ contentType: 'image/png' });

    // Import first asset.
    const first = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });

    // Import second asset with the same filename but different bytes.
    stubFetch({
      contentType: 'image/png',
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]),
    });
    const second = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page2',
      mediaUrl: 'https://example.com/photo.png',
    });

    // Both should exist.
    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(2);

    // They should have different file names.
    const firstAsset = assets.find((a) => a.assetId === first.asset.assetId);
    const secondAsset = assets.find((a) => a.assetId === second.asset.assetId);
    expect(firstAsset).toBeDefined();
    expect(secondAsset).toBeDefined();
    expect(secondAsset!.displayName).not.toBe(firstAsset!.displayName);

    // First asset has correct source page URL.
    const meta1 = service.getAssetMetadata({ libraryId, assetId: first.asset.assetId });
    expect(meta1.sourcePageUrl).toBe('https://example.com/page');

    const meta2 = service.getAssetMetadata({ libraryId, assetId: second.asset.assetId });
    expect(meta2.sourcePageUrl).toBe('https://example.com/page2');
  });

  it('skips library-level duplicate content and returns the existing asset', async () => {
    stubFetch({ contentType: 'image/png' });

    const first = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });

    // Free destination basename + identical bytes → content-duplicate skip
    // (IMPORT-007: same basename would be name-conflict instead).
    const second = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page-again',
      mediaUrl: 'https://example.com/photo-copy.png',
    });

    expect(second.asset.assetId).toBe(first.asset.assetId);
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(1);
  });

  it('rejects non-http scheme for mediaUrl (defense in depth)', async () => {
    await expect(
      service.saveAssetFromUrl({
        libraryId,
        sourcePageUrl: 'https://example.com/page',
        mediaUrl: 'file:///etc/passwd',
      }),
    ).rejects.toThrow();

    const assets = service.listAssets({ libraryId, recursive: true });
    expect(assets).toHaveLength(0);
  });

  it('rejects a URL whose DNS result is private before fetch', async () => {
    service.closeAll();
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    service = lib.service;
    libraryId = lib.libraryId;
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://attacker.example/photo.png',
    })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('pins the validated public address into the socket transport without a second DNS lookup', async () => {
    service.closeAll();
    const dnsLookup = vi.fn()
      .mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    const transport = vi.fn(fetchBackedPinnedTransport);
    const lib = createTestLibrary({ dnsLookup, pinnedHttpTransport: transport });
    service = lib.service;
    libraryId = lib.libraryId;
    stubFetch({ contentType: 'image/png' });

    await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://rebind.example/photo.png',
    });

    expect(dnsLookup).toHaveBeenCalledTimes(1);
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({
      address: '8.8.8.8',
      family: 4,
      url: expect.objectContaining({ hostname: 'rebind.example' }),
    }));
  });

  it.each([
    'http://127.0.0.1/a.png',
    'http://10.0.0.1/a.png',
    'http://169.254.169.254/a.png',
    'http://192.0.2.1/a.png',
    'http://198.51.100.1/a.png',
    'http://203.0.113.1/a.png',
    'http://0.0.0.0/a.png',
    'http://224.0.0.1/a.png',
    'http://[::1]/a.png',
    'http://[fe80::1]/a.png',
    'http://[fec0::1]/a.png',
    'http://[fc00::1]/a.png',
    'http://[2001:db8::1]/a.png',
    'http://[ff02::1]/a.png',
  ])('rejects prohibited literal network target %s', async (mediaUrl) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl,
    })).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('revalidates every redirect target and blocks a redirect to private DNS', async () => {
    service.closeAll();
    const dnsLookup = vi.fn(async (hostname: string) => hostname === 'public.example'
      ? [{ address: '8.8.8.8', family: 4 as const }]
      : [{ address: '169.254.169.254', family: 4 as const }]);
    const lib = createTestLibrary({ dnsLookup });
    service = lib.service;
    libraryId = lib.libraryId;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 302,
      headers: new Headers({ location: 'http://metadata.example/latest' }),
      body: null,
    }));

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://public.example/photo.png',
    })).rejects.toThrow();
    expect(dnsLookup).toHaveBeenCalledTimes(2);
  });

  it('pins a separately validated address on every redirect hop', async () => {
    service.closeAll();
    const dnsLookup = vi.fn(async (hostname: string) => [{
      address: hostname === 'one.example' ? '8.8.8.8' : '1.1.1.1',
      family: 4,
    }]);
    const transport = vi.fn(fetchBackedPinnedTransport);
    const lib = createTestLibrary({ dnsLookup, pinnedHttpTransport: transport });
    service = lib.service;
    libraryId = lib.libraryId;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce({
        status: 302,
        headers: new Headers({ location: 'https://two.example/final.png' }),
        body: null,
      })
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        body: new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).body,
      }));

    await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://one.example/start.png',
    });

    expect(dnsLookup.mock.calls.map(([hostname]) => hostname)).toEqual(['one.example', 'two.example']);
    expect(transport.mock.calls.map(([request]) => request.address))
      .toEqual(['8.8.8.8', '1.1.1.1']);
  });

  it('redacts query and fragment from source-page diagnostics', async () => {
    service.closeAll();
    const diagnostics: Array<{ context?: Record<string, unknown> }> = [];
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    service = lib.service;
    libraryId = lib.libraryId;
    stubFetch({ status: 500, contentType: 'image/png' });

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/gallery?token=secret#private',
      mediaUrl: 'https://example.com/photo.png',
    })).rejects.toThrow();

    const metadataDiagnostic = diagnostics.find((item) => item.context?.sourcePageUrl);
    expect(metadataDiagnostic?.context?.sourcePageUrl).toBe('https://example.com/gallery');
  });

  it('redacts query and fragment from nested network errors before logging', async () => {
    service.closeAll();
    const diagnostics: Array<{ error: unknown; context?: Record<string, unknown> }> = [];
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    });
    service = lib.service;
    libraryId = lib.libraryId;
    stubFetch({
      error: new Error('request failed for https://cdn.example.com/photo.png?signature=secret#private'),
    });

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/gallery?token=secret#private',
      mediaUrl: 'https://cdn.example.com/photo.png?signature=secret#private',
    })).rejects.toThrow();

    const serialized = JSON.stringify(diagnostics);
    expect(serialized).toContain('https://cdn.example.com/photo.png');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('#private');
  });

  it('rejects an oversized Content-Length before reading the body', async () => {
    const read = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-type': 'image/png',
        'content-length': String(500 * 1024 * 1024 + 1),
      }),
      body: { getReader: () => ({ read, cancel: vi.fn() }) },
    }));

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    })).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the 30 second deadline active while reading the response body', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, init?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: {
        getReader: () => ({
          read: () => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
          cancel: vi.fn(),
        }),
      },
    })));

    const pending = service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });
    const rejection = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(30_001);
    await rejection;
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(0);
  });

  it('streams multiple response chunks to the imported file intact', async () => {
    const chunks = [
      new Uint8Array([0x89, 0x50, 0x4e]),
      new Uint8Array([0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
    ];
    stubFetch({ contentType: 'image/png', chunks });
    const result = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/photo.png',
    });
    const library = service.listLibraries().find((item) => item.libraryId === libraryId)!;
    expect(readFileSync(path.join(library.libraryPath, 'Assets', result.asset.displayName)))
      .toEqual(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
  });

  it('does not truncate an over-limit server filename and reports the filesystem path limit', async () => {
    const oversizedName = `${'a'.repeat(300)}.png`;
    stubFetch({
      contentType: 'image/png',
      contentDisposition: `attachment; filename="${oversizedName}"`,
    });

    await expect(service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://example.com/download',
    })).rejects.toMatchObject({ reason: 'PATH_LIMIT_EXCEEDED' });
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(0);
  });

  it('realigns a browser-upload filename when the URL extension disagrees with Content-Type', async () => {
    const pngBody = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    const stagedPath = path.join(tempDir(), 'cdn-thumb.jpg');
    writeFileSync(stagedPath, pngBody);

    const result = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: stagedPath,
      contentType: 'image/png',
      filename: 'cdn-thumb.jpg',
      sourcePageUrl: 'https://example.com/page',
      mediaUrl: 'https://cdn.example.com/cdn-thumb.jpg',
    });

    expect(result.asset.displayName).toBe('cdn-thumb.png');
  });

  it('imports browser-uploaded audio and realigns mismatched extensions cleanly', async () => {
    const mp3Path = path.join(tempDir(), 'stream.bin');
    writeFileSync(mp3Path, Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00]));
    const mp3Result = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: mp3Path,
      contentType: 'audio/mpeg',
      filename: 'stream.bin',
      sourcePageUrl: 'https://example.com/listen',
      mediaUrl: 'https://cdn.example.com/stream.bin',
    });
    expect(mp3Result.asset.displayName).toBe('stream.mp3');
    expect(mp3Result.asset.mediaType).toBe('audio');

    const m4aPath = path.join(tempDir(), 'track.mp4');
    writeFileSync(m4aPath, Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypM4A '), 0, 0, 0, 0]));
    const m4aResult = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: m4aPath,
      contentType: 'audio/mp4',
      filename: 'track.mp4',
      sourcePageUrl: 'https://example.com/listen',
      mediaUrl: 'https://cdn.example.com/track.mp4',
    });
    expect(m4aResult.asset.displayName).toBe('track.m4a');
    expect(m4aResult.asset.mediaType).toBe('audio');
  });

  it('uses the common import conflict policy for browser uploads', async () => {
    const firstBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10, 0x11,
    ]);
    const firstPath = path.join(tempDir(), 'first.png');
    writeFileSync(firstPath, firstBytes);

    const first = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: firstPath,
      contentType: 'image/png',
      filename: 'photo.png',
      sourcePageUrl: 'https://example.com/first',
    });

    const duplicatePath = path.join(tempDir(), 'duplicate.png');
    writeFileSync(duplicatePath, firstBytes);
    const duplicate = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: duplicatePath,
      contentType: 'image/png',
      filename: 'another-name.png',
      sourcePageUrl: 'https://example.com/duplicate',
    });

    expect(duplicate.asset.assetId).toBe(first.asset.assetId);
    expect(duplicate.duplicate).toBe(true);
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(1);

    const sameNameSameBytesPath = path.join(tempDir(), 'same-name-same-bytes.png');
    writeFileSync(sameNameSameBytesPath, firstBytes);
    const sameNameDuplicate = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: sameNameSameBytesPath,
      contentType: 'image/png',
      filename: 'photo.png',
      sourcePageUrl: 'https://example.com/same-name-duplicate',
    });
    expect(sameNameDuplicate).toMatchObject({ asset: { assetId: first.asset.assetId }, duplicate: true });
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(1);

    stubFetch({ contentType: 'image/png', body: firstBytes });
    const urlDuplicate = await service.saveAssetFromUrl({
      libraryId,
      sourcePageUrl: 'https://example.com/from-url',
      mediaUrl: 'https://example.com/url-copy.png',
    });
    expect(urlDuplicate).toMatchObject({ asset: { assetId: first.asset.assetId }, duplicate: true });
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(1);

    const targetFolder = service.createManagedFolder({ libraryId, name: 'Duplicate target' });
    const folderDuplicatePath = path.join(tempDir(), 'folder-target-copy.png');
    writeFileSync(folderDuplicatePath, firstBytes);
    const folderDuplicate = await service.saveAssetFromFile({
      libraryId,
      targetFolderId: targetFolder.folderId,
      stagedFilePath: folderDuplicatePath,
      contentType: 'image/png',
      filename: 'inside-folder.png',
      sourcePageUrl: 'https://example.com/folder-target-copy',
    });
    expect(folderDuplicate).toMatchObject({ asset: { assetId: first.asset.assetId }, duplicate: true });
    expect(folderDuplicate.asset.managedFolderId).toBe(first.asset.managedFolderId);
    expect(service.listAssets({ libraryId, folderId: targetFolder.folderId, recursive: false })).toHaveLength(0);
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(1);

    const secondPath = path.join(tempDir(), 'second.png');
    writeFileSync(secondPath, Buffer.from([...firstBytes, 0x12]));
    const second = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: secondPath,
      contentType: 'image/png',
      filename: 'photo.png',
      sourcePageUrl: 'https://example.com/second',
    });

    expect(second.asset.assetId).not.toBe(first.asset.assetId);
    expect(second.asset.displayName).not.toBe(first.asset.displayName);
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(2);
    expect(service.getAssetMetadata({ libraryId, assetId: first.asset.assetId }).sourcePageUrl)
      .toBe('https://example.com/first');
    expect(service.getAssetMetadata({ libraryId, assetId: second.asset.assetId }).sourcePageUrl)
      .toBe('https://example.com/second');
  });

  it('compares original revisions and ignores matching thumbnail artifact bytes', async () => {
    const originalBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x10, 0x11,
    ]);
    const thumbnailBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x21,
    ]);
    const originalPath = path.join(tempDir(), 'original.png');
    writeFileSync(originalPath, originalBytes);
    const original = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: originalPath,
      contentType: 'image/png',
      filename: 'original.png',
    });

    const libraryPath = service.listLibraries().find((library) => library.libraryId === libraryId)!.libraryPath;
    const artifactsPath = path.join(libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactsPath, { recursive: true });
    const artifactId = randomUUID();
    const artifactFilename = `${artifactId}.png`;
    writeFileSync(path.join(artifactsPath, artifactFilename), thumbnailBytes);
    const database = new TestDatabase(path.join(libraryPath, '.serpent', 'library.db'));
    try {
      const revision = database.prepare(
        'SELECT current_revision_id FROM assets WHERE asset_id = ?',
      ).get(original.asset.assetId) as { current_revision_id: string };
      database.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, generated_at)
         VALUES (?, ?, 'thumbnail', 'image/png', ?, ?, 'test', 'ready', ?)`,
      ).run(
        artifactId,
        revision.current_revision_id,
        thumbnailBytes.length,
        artifactFilename,
        new Date().toISOString(),
      );
    } finally {
      database.close();
    }

    const thumbnailSourcePath = path.join(tempDir(), 'thumbnail-bytes-as-source.png');
    writeFileSync(thumbnailSourcePath, thumbnailBytes);
    const imported = await service.saveAssetFromFile({
      libraryId,
      stagedFilePath: thumbnailSourcePath,
      contentType: 'image/png',
      filename: 'thumbnail-bytes-as-source.png',
    });

    expect(imported.duplicate).toBeUndefined();
    expect(imported.asset.assetId).not.toBe(original.asset.assetId);
    expect(service.listAssets({ libraryId, recursive: true })).toHaveLength(2);
  });

  it('emits asset.imported events for new extension, file-import, script, and linked-folder assets only', async () => {
    service.closeAll();
    const emitted: AssetImportedEvent[] = [];
    let watchNow = 10_000;
    const lib = createTestLibrary({
      dnsLookup: async () => [{ address: '8.8.8.8', family: 4 }],
      onAssetsImported: (event) => emitted.push(event),
      watchNotifyClock: { now: () => watchNow },
    });
    service = lib.service;
    libraryId = lib.libraryId;

    const extBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x51, 0x52]);
    const extPath = path.join(tempDir(), 'ext.png');
    writeFileSync(extPath, extBytes);

    const extResult = await executeExtensionWorkerCommand(
      service,
      {
        requestId: randomUUID(),
        command: {
          type: 'extension.save-from-file',
          libraryId,
          stagedFilePath: extPath,
          contentType: 'image/png',
          filename: 'ext.png',
          kind: 'image',
        },
      },
      {
        scheduleMutationThumbnails: () => undefined,
        emitAssetsImported: (event) => emitted.push(event),
      },
    );
    expect(extResult).toMatchObject({ ok: true, type: 'extension.asset-saved' });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      type: 'asset.imported',
      libraryId,
      source: 'extension',
      assetIds: [(extResult as { asset: { assetId: string } }).asset.assetId],
    });

    // Duplicate extension upload must not emit asset.imported
    const dupPath = path.join(tempDir(), 'ext-dup.png');
    writeFileSync(dupPath, extBytes);
    const dupResult = await executeExtensionWorkerCommand(
      service,
      {
        requestId: randomUUID(),
        command: {
          type: 'extension.save-from-file',
          libraryId,
          stagedFilePath: dupPath,
          contentType: 'image/png',
          filename: 'ext-dup.png',
          kind: 'image',
        },
      },
      {
        scheduleMutationThumbnails: () => undefined,
        emitAssetsImported: (event) => emitted.push(event),
      },
    );
    expect(dupResult).toMatchObject({ ok: true, duplicate: true });
    expect(emitted).toHaveLength(1);

    // File import (desktop) vs script-initiated file.import
    const fileImportPath = path.join(tempDir(), 'local-import.png');
    writeFileSync(fileImportPath, Buffer.from([...extBytes, 0x77]));
    await executeAssetIngestionWorkerCommand(
      service,
      {
        requestId: randomUUID(),
        command: {
          type: 'asset.import.prepare',
          libraryId,
          sourceKind: 'files',
          sourcePaths: [fileImportPath],
        },
      },
      {
        scheduleThumbnails: () => undefined,
        withMediaSchedulingSuspended: async (_id, op) => op(),
      },
    );
    expect(emitted).toHaveLength(2);
    expect(emitted[1]).toMatchObject({
      type: 'asset.imported',
      libraryId,
      source: 'file-import',
    });
    expect(emitted[1]!.assetIds).toHaveLength(1);

    const scriptImportPath = path.join(tempDir(), 'script-import.png');
    writeFileSync(scriptImportPath, Buffer.from([...extBytes, 0x88]));
    await executeAssetIngestionWorkerCommand(
      service,
      {
        requestId: randomUUID(),
        command: {
          type: 'asset.import.prepare',
          libraryId,
          sourceKind: 'files',
          sourcePaths: [scriptImportPath],
        },
        historyContext: {
          source: 'script',
          sourceReference: 'exec-script-1',
        },
      },
      {
        scheduleThumbnails: () => undefined,
        withMediaSchedulingSuspended: async (_id, op) => op(),
      },
    );
    expect(emitted).toHaveLength(3);
    expect(emitted[2]).toMatchObject({
      type: 'asset.imported',
      libraryId,
      source: 'script',
    });

    // Linked folder import emits linked-folder event with targetFolderId
    const linkedDir = tempDir();
    writeFileSync(path.join(linkedDir, 'linked-one.png'), Buffer.from([...extBytes, 0x99]));
    const linked = await service.importFolderAsLinked({
      libraryId,
      sourceRootPath: linkedDir,
    });
    expect(emitted).toHaveLength(4);
    expect(emitted[3]).toMatchObject({
      type: 'asset.imported',
      libraryId,
      source: 'linked-folder',
      targetFolderId: linked.folderId,
    });
    expect(emitted[3]!.assetIds).toHaveLength(1);

    // Watcher / disk refresh emits watcher asset.imported for newly discovered files only
    watchNow += 5_000;
    writeFileSync(path.join(linkedDir, 'linked-two.png'), Buffer.from([...extBytes, 0xaa]));
    const discovered: Array<{ assetId: string; linkedFolderId?: string }> = [];
    service.refreshManagedAssets(libraryId, {
      onDiscoveredNewAssets: (items) => discovered.push(...items),
    });
    expect(discovered).toHaveLength(1);
    service.notifyWatcherDiscoveredAssets(libraryId, discovered);
    expect(emitted).toHaveLength(5);
    expect(emitted[4]).toMatchObject({
      type: 'asset.imported',
      libraryId,
      source: 'watcher',
      targetFolderId: linked.folderId,
      assetIds: [discovered[0]!.assetId],
    });

    // Chunks batches larger than 500 assetIds into bounded events
    const bulkItems = Array.from({ length: 505 }, () => ({ assetId: randomUUID() }));
    service.notifyWatcherDiscoveredAssets(libraryId, bulkItems);
    expect(emitted).toHaveLength(7);
    expect(emitted[5]!.assetIds).toHaveLength(500);
    expect(emitted[6]!.assetIds).toHaveLength(5);
  });
});
