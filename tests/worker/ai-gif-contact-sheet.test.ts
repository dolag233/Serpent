import { listenOnLoopback } from '../helpers/listen-on-loopback';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from '../../src/shared/ai-analysis-settings';
import { loadSharp } from '../../src/shared/load-sharp';
import { executeAiWorkerCommand, type AiRuntime } from '../../src/worker/handlers/ai';
import { AiJobAbortRegistry } from '../../src/worker/ai/job-abort-registry';
import { ProviderConcurrencyLimiter } from '../../src/worker/ai/provider-concurrency-limiter';
import { importNoConflict } from './import-no-conflict';

const tempRoots: string[] = [];
const openServices: LibraryService[] = [];
const openServers: http.Server[] = [];

afterEach(async () => {
  for (const service of openServices.splice(0)) {
    service.closeAll();
  }
  await Promise.all(
    openServers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 40, retryDelay: 150 });
  }
});

function createRuntime(): AiRuntime {
  return {
    analysisControls: new Map(),
    publishAiProgress: () => undefined,
    aiJobAbortRegistry: new AiJobAbortRegistry(),
    providerConcurrencyLimiter: new ProviderConcurrencyLimiter(),
    aiProcessBatchAbortControllers: new Map(),
    parentPort: undefined,
    runWithoutAdmission: (_requestId, work) => Promise.resolve().then(work),
  };
}

async function startMockOpenAiServer() {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
      capturedBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  description: '循环测试动画。',
                  tags: ['动图', '循环'],
                  rating: 4,
                }),
              },
            },
          ],
        }),
      );
    });
  });
  await listenOnLoopback(server);
  openServers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected ephemeral TCP port');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    capturedBodies,
  };
}

const VALID_1X1_STATIC_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

describe('GIF AI analysis contact sheet pipeline', () => {
  it('splits animated GIFs into a contact sheet and sends anti-collage frame-timestamp prompts', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'serpent-ai-gif-'));
    tempRoots.push(root);
    const service = new LibraryService();
    openServices.push(service);
    const created = service.createLibrary({
      displayName: 'GifAiLibrary',
      selectedParentPath: root,
    });

    const animGifSource = path.join(root, 'animated-loop.gif');
    // The bundled FFmpeg omits the synthetic lavfi input device.
    const sharp = loadSharp();
    const width = 240;
    const pageHeight = 180;
    const frames = Array.from({ length: 12 }, (_, index) =>
      Buffer.alloc(width * pageHeight * 3, index * 20),
    );
    await sharp(Buffer.concat(frames), {
      raw: { width, height: pageHeight * frames.length, pageHeight, channels: 3 },
    }).gif({ delay: 100, loop: 0 }).toFile(animGifSource);
    expect(await sharp(animGifSource, { animated: true }).metadata()).toMatchObject({
      width, pageHeight, pages: frames.length,
    });

    const imported = importNoConflict(service, created.libraryId, animGifSource);
    expect(imported.assets).toHaveLength(1);
    const assetId = imported.assets[0]!.assetId;

    const mockServer = await startMockOpenAiServer();
    const result = await executeAiWorkerCommand(
      service,
      {
        requestId: 'req-anim-gif',
        command: {
          type: 'asset.analyze',
          libraryId: created.libraryId,
          assetId,
          apiFormat: 'openai_chat',
          model: 'gpt-4o-mini',
          apiKey: 'test-key',
          baseUrl: mockServer.baseUrl,
          enabledFields: { description: true, tags: true, rating: true },
          analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
          languages: ['zh-CN'],
          maxAnalysisImageEdgePx: 1024,
        },
      },
      createRuntime(),
    );

    expect(result).toMatchObject({
      ok: true,
      type: 'asset.analyzed',
      assetId,
    });

    const contactSheet = service.getCurrentArtifact(created.libraryId, assetId, 'contact_sheet');
    expect(contactSheet).not.toBeNull();
    expect(contactSheet?.status).toBe('ready');
    expect(contactSheet?.mimeType).toBe('image/jpeg');

    expect(mockServer.capturedBodies).toHaveLength(1);
    const sent = JSON.stringify(mockServer.capturedBodies[0]);
    expect(sent).toContain('HH:MM:SS.mmm');
    expect(sent).toContain('动态 GIF');
    expect(sent).toContain('并非单张多格拼贴画');
    expect(sent).toContain('Animated GIF dimensions: 240x180');
  });

  it('keeps single-frame static GIFs on the regular image AI path without generating a contact sheet', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'serpent-ai-static-gif-'));
    tempRoots.push(root);
    const service = new LibraryService();
    openServices.push(service);
    const created = service.createLibrary({
      displayName: 'StaticGifAiLibrary',
      selectedParentPath: root,
    });

    const staticGifSource = path.join(root, 'still.gif');
    writeFileSync(staticGifSource, VALID_1X1_STATIC_GIF);

    const imported = importNoConflict(service, created.libraryId, staticGifSource);
    const assetId = imported.assets[0]!.assetId;

    const mockServer = await startMockOpenAiServer();
    const result = await executeAiWorkerCommand(
      service,
      {
        requestId: 'req-static-gif',
        command: {
          type: 'asset.analyze',
          libraryId: created.libraryId,
          assetId,
          apiFormat: 'openai_chat',
          model: 'gpt-4o-mini',
          apiKey: 'test-key',
          baseUrl: mockServer.baseUrl,
          enabledFields: { description: true, tags: true, rating: true },
          analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
          languages: ['zh-CN'],
          maxAnalysisImageEdgePx: 1024,
        },
      },
      createRuntime(),
    );

    expect(result).toMatchObject({
      ok: true,
      type: 'asset.analyzed',
      assetId,
    });

    const contactSheet = service.getCurrentArtifact(created.libraryId, assetId, 'contact_sheet');
    expect(contactSheet).toBeNull();

    expect(mockServer.capturedBodies).toHaveLength(1);
    const sent = JSON.stringify(mockServer.capturedBodies[0]);
    expect(sent).not.toContain('Contact Sheet');
    expect(sent).not.toContain('HH:MM:SS.mmm');
  });
});
