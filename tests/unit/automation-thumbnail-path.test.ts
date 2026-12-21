import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { createDomainCHostHandlers, type DomainCWorkerRequester } from '../../src/automation/handlers/domain-c-host-handlers';
import { createDesktopUserStateStore } from '../../src/main/desktop-user-state-store';

vi.mock('electron', () => ({ clipboard: {}, nativeImage: {} }));
vi.mock('../../src/shared/load-sharp', () => ({ loadSharp: () => sharp }));
vi.mock('sharp', () => ({ default: vi.fn() }));

const libraryId = 'library';
const assetId = 'model';
const absolutePath = path.resolve('test-library', 'artifacts', 'cached.png');

function setup({ missing = false, stale = false } = {}) {
  const encode = vi.mocked(sharp);
  encode.mockReset();
  encode.mockReturnValue({
    rotate() { return this; },
    resize() { return this; },
    png() { return this; },
    async toBuffer() {
      return { data: Buffer.from('thumbnail'), info: { width: 32, height: 24 } };
    },
  } as unknown as ReturnType<typeof sharp>);
  let ready = !missing;
  const request = vi.fn(async ({ type }: { type: string }) => {
    switch (type) {
      case 'asset.list':
        return { ok: true, type: 'asset.list', assets: [{ assetId, deletedAt: null, mediaType: 'model' }] };
      case 'media.get-thumbnail-artifact':
        return ready
          ? { ok: true, type: 'media.thumbnail-artifact', artifactId: 'cached', filePath: 'cached.png', width: 32, height: 24 }
          : { ok: false, error: { code: 'ASSET_NOT_FOUND' } };
      case 'media.generate-thumbnail':
        ready = true;
        return { ok: true };
      case 'media.get-artifact-path':
        return stale
          ? { ok: false, error: { code: 'ASSET_NOT_FOUND' } }
          : { ok: true, type: 'media.artifact-path', artifactId: 'cached', absolutePath };
      default:
        throw new Error('Unexpected request: ' + type);
    }
  });
  const handlers = createDomainCHostHandlers({
    getWorkerClient: () => ({ request: request as unknown as DomainCWorkerRequester['request'] }),
    getWindowTarget: () => null,
    desktopUserStateStore: createDesktopUserStateStore(),
  });
  const read = () => handlers.readAssetDerivative({
    libraryId,
    input: { assetId, kind: 'thumbnail', maxEdgePx: 512, format: 'png', quality: 82, generateIfMissing: true },
  });
  return { read, request, encode };
}

describe('asset.derivative.read thumbnail paths', () => {
  it.each([false, true])('resolves the ready artifact by ID (initially missing: %s)', async (missing) => {
    const { read, request, encode } = setup({ missing });
    await expect(read()).resolves.toMatchObject({ width: 32, height: 24, mimeType: 'image/png' });
    expect(request.mock.calls.map(([command]) => command.type)).toEqual([
      'asset.list', 'media.get-thumbnail-artifact',
      ...(missing ? ['media.generate-thumbnail', 'media.get-thumbnail-artifact'] : []),
      'media.get-artifact-path',
    ]);
    expect(request.mock.calls.at(-1)?.[0]).toEqual({
      type: 'media.get-artifact-path', libraryId, artifactId: 'cached', usage: 'preview',
    });
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode.mock.calls[0]?.[0]).toBe(absolutePath);
  });

  it('never opens a relative filename when the worker rejects a stale artifact', async () => {
    const { read, encode } = setup({ stale: true });
    await expect(read()).rejects.toMatchObject({ code: 'DERIVATIVE_NOT_READY' });
    expect(encode).not.toHaveBeenCalled();
  });
});
