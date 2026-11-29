import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createExtensionServer, type ExtensionServer } from '../../src/main/extension-server';

const tempDirs: string[] = [];
const activeServers: ExtensionServer[] = [];

afterEach(async () => {
  for (const srv of activeServers.splice(0)) {
    await new Promise<void>((resolve) => srv.server.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('extension server POST /save-online', () => {
  it('validates body and forwards online link intents to onSaveOnline', async () => {
    const uploadRoot = mkdtempSync(path.join(tmpdir(), 'serpent-ext-online-'));
    tempDirs.push(uploadRoot);

    const onSaveOnline = vi.fn(async () => ({ accepted: true as const }));
    const srv = await createExtensionServer({
      port: 29876,
      uploadStagingRoot: uploadRoot,
      onListFolders: () => ({
        ok: true,
        folders: [],
        recentBrowsedFolderIds: [],
        libraryDisplayName: 'TestLib',
      }),
      onListCollections: () => ({
        ok: true,
        collections: [],
        libraryDisplayName: 'TestLib',
      }),
      onSaveIntent: () => ({ accepted: true }),
      onSaveUpload: () => ({ accepted: true }),
      onSaveOnline,
    });
    activeServers.push(srv);

    const okRes = await fetch(`http://127.0.0.1:${srv.port}/save-online`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
      body: JSON.stringify({
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        kind: 'video',
        title: 'BV Demo',
      }),
    });
    expect(okRes.status).toBe(202);
    expect(onSaveOnline).toHaveBeenCalledWith({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      kind: 'video',
      title: 'BV Demo',
    });

    const badOrigin = await fetch(`http://127.0.0.1:${srv.port}/save-online`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ url: 'https://example.org' }),
    });
    expect(badOrigin.status).toBe(403);

    const badBody = await fetch(`http://127.0.0.1:${srv.port}/save-online`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'javascript:alert(1)' }),
    });
    expect(badBody.status).toBe(400);
  });
});
