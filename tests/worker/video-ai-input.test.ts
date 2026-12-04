import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadVideoAiInput } from '../../src/worker/ai/video-input';

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('loadVideoAiInput', () => {
  it('uses the contact sheet alone and never asks for a video poster', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-video-ai-input-'));
    tempRoots.push(root);
    const sheetPath = path.join(root, 'sheet.jpg');
    writeFileSync(sheetPath, 'contact-sheet');
    const requestedKinds: string[] = [];

    const input = await loadVideoAiInput({
      libraryId: 'library-1',
      assetId: 'asset-1',
      maxEdgePx: 2048,
      service: {
        getCurrentArtifact: (_libraryId, _assetId, kind) => {
          requestedKinds.push(kind);
          if (kind === 'contact_sheet') {
            return {
              artifactId: 'sheet-1',
              mimeType: 'image/jpeg',
              status: 'ready',
              filePath: 'sheet.jpg',
            };
          }
          return null;
        },
        getArtifactAbsolutePath: () => sheetPath,
      },
      encodeImage: async () => ({
        imageBase64: 'encoded-contact-sheet',
        mime: 'image/jpeg',
      }),
    });

    expect(requestedKinds).toEqual(['contact_sheet', 'extracted_metadata']);
    expect(input).toEqual({
      contactSheetBase64: 'encoded-contact-sheet',
      contactSheetMime: 'image/jpeg',
      mime: 'image/jpeg',
      contactSheetDescription: undefined,
    });
  });

  it('formats extracted GifExtractedMetadata clearly without unknown video codec', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-gif-ai-input-'));
    tempRoots.push(root);
    const sheetPath = path.join(root, 'sheet.jpg');
    const metaPath = path.join(root, 'meta.json');
    writeFileSync(sheetPath, 'contact-sheet');
    writeFileSync(
      metaPath,
      JSON.stringify({
        container: 'gif',
        durationMs: 2400,
        frameCount: 24,
        width: 320,
        height: 240,
      }),
    );

    const input = await loadVideoAiInput({
      libraryId: 'library-1',
      assetId: 'asset-gif',
      maxEdgePx: 2048,
      service: {
        getCurrentArtifact: (_libraryId, _assetId, kind) => ({
          artifactId: kind === 'contact_sheet' ? 'sheet-1' : 'meta-1',
          mimeType: kind === 'contact_sheet' ? 'image/jpeg' : 'application/json',
          status: 'ready',
        }),
        getArtifactAbsolutePath: (_libraryId, artifactId) =>
          artifactId === 'sheet-1' ? sheetPath : metaPath,
      },
      encodeImage: async () => ({
        imageBase64: 'encoded-contact-sheet',
        mime: 'image/jpeg',
      }),
    });

    expect(input.contactSheetDescription).toBe(
      'Animated GIF dimensions: 320x240; Duration: 2.4s; Frames: 24',
    );
  });
});
