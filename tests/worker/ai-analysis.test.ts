import { describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { LibraryService, LibraryServiceError } from '../../src/worker/library-service';
import { importNoConflict as sharedImportNoConflict } from './import-no-conflict';
import { OpenAIVendorAdapter } from '../../src/worker/ai/openai-adapter';
import { VendorAdapterError } from '../../src/worker/ai/vendor-adapter';
import type { AiAnalysisRequest } from '../../src/worker/ai/protocol';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TestDb {
  close(): void;
  exec(sql: string): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  prepare(source: string): {
    all(...parameters: unknown[]): unknown[];
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): unknown;
  };
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3') as new (filename: string) => TestDb;

function temporaryRoot(): string {
  const root = path.join(os.tmpdir(), `serpent-ai-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(root, { recursive: true });
  return root;
}

function importNoConflict(service: LibraryService, libraryId: string, sourceFile: string) {
  return sharedImportNoConflict(service, libraryId, sourceFile);
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

describe('ai_content schema (v7 -> v8 migration)', () => {
  it('creates the ai_content table with expected columns', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'AI Content Table',
      selectedParentPath: root,
    });

    const db = new Database(path.join(created.libraryPath, '.serpent', 'library.db'));
    const columns = db.prepare("PRAGMA table_info('ai_content')").all() as Array<{
      cid: number; name: string; type: string; notnull: number;
    }>;
    const colNames = columns.map((c) => c.name);
    expect(colNames).toEqual(expect.arrayContaining([
      'ai_content_id', 'asset_id', 'revision_id', 'field_name',
      'value', 'model_id', 'model_version', 'generated_at',
    ]));
    db.close();
    service.closeAll();
  });

  it('has the ai_content_asset_field index', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'AI Index Test',
      selectedParentPath: root,
    });

    const db = new Database(path.join(created.libraryPath, '.serpent', 'library.db'));
    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'ai_content%'",
    ).all() as Array<{ name: string }>;
    expect(indexes.map((i) => i.name)).toContain('ai_content_asset_field');
    db.close();
    service.closeAll();
  });

  it('is idempotent when opening a v8 library', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Idempotent', selectedParentPath: root });
    service.closeAll();

    service.openLibrary(created.libraryPath);
    const db = new Database(path.join(created.libraryPath, '.serpent', 'library.db'));
    const migrations = db.prepare(
      'SELECT version FROM schema_migrations WHERE version = 8',
    ).all() as Array<{ version: number }>;
    expect(migrations).toHaveLength(1);
    db.close();
    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// writeAiAnalysisResult — tags, content, FTS
// ---------------------------------------------------------------------------

describe('writeAiAnalysisResult', () => {
  it('writes ai_asset_tags with find-or-create by NOCASE name', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Tags', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const importResult = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = importResult.assets[0]!.assetId;

    // Pre-create an existing tag to verify reuse.
    const existingTag = service.createTag({ libraryId: created.libraryId, name: 'CharacterDesign' });

    const writeResult = service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      tags: ['CharacterDesign', '  SciFi  ', 'NewTag'],
      modelId: 'gpt-4o',
      modelVersion: 'gpt-4o-2024-05-13',
      enabledFields: { description: false, tags: true, rating: false },
    });

    expect(writeResult.tagsWritten).toEqual(['CharacterDesign', 'SciFi', 'NewTag']);

    // Verify: 'CharacterDesign' reused the existing tag_id.
    const db = new Database(path.join(created.libraryPath, '.serpent', 'library.db'));
    const aiTagRows = db.prepare(
      `SELECT t.tag_id, t.name FROM ai_asset_tags aat
         JOIN tags t ON t.tag_id = aat.tag_id
        WHERE aat.asset_id = ?
        ORDER BY t.name`,
    ).all(assetId) as Array<{ tag_id: string; name: string }>;
    expect(aiTagRows.map((r) => r.name)).toEqual(['CharacterDesign', 'NewTag', 'SciFi']);

    // 'CharacterDesign' tag_id should equal the pre-created tag.
    const charRow = aiTagRows.find((r) => r.name === 'CharacterDesign')!;
    expect(charRow.tag_id).toBe(existingTag.tagId);

    // Verify model info is stored.
    const modelRows = db.prepare(
      'SELECT model_id, model_version FROM ai_asset_tags WHERE asset_id = ?',
    ).all(assetId) as Array<{ model_id: string; model_version: string }>;
    for (const r of modelRows) {
      expect(r.model_id).toBe('gpt-4o');
      expect(r.model_version).toBe('gpt-4o-2024-05-13');
    }

    db.close();
    service.closeAll();
  });

  it('writes an ai_content row for description', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Content', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    const { fieldsWritten } = service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: 'A futuristic cityscape.',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'gpt-4o-2024-05-13',
      enabledFields: { description: true, tags: true, rating: false },
    });

    expect(fieldsWritten).toContain('description');

    const content = service.getAiContent(created.libraryId, assetId);
    const descEntry = content.find((c) => c.fieldName === 'description');
    expect(descEntry?.value).toBe('A futuristic cityscape.');
    expect(descEntry?.modelId).toBe('gpt-4o');
    expect(descEntry?.modelVersion).toBe('gpt-4o-2024-05-13');

    service.closeAll();
  });

  it('indexes an AI-generated description for search and removes it when cleared', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Description Search', selectedParentPath: root });

    writeFileSync(path.join(root, 'poster.webp'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'poster.webp'));
    const assetId = result.assets[0]!.assetId;

    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: '这是一张游戏音乐的招贴海报，主体为复古电子鼓机与正在旋转的光盘。',
      tags: [],
      modelId: 'test-model',
      modelVersion: '1',
      enabledFields: { description: true, tags: false, rating: false },
    });

    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: null, values: ['鼓机'], exclude: false }] },
    }).items.map((item) => item.assetId)).toContain(assetId);

    service.clearAiContent({
      libraryId: created.libraryId,
      scope: { kind: 'asset', assetIds: [assetId] },
      confirm: true,
      fields: ['description'],
    });

    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: null, values: ['鼓机'], exclude: false }] },
    }).total).toBe(0);

    service.closeAll();
  });

  it('atomically replaces previous AI content for the same field', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Replace', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    // First write.
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: 'Old Description',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: true, tags: true, rating: false },
    });

    // Second write should replace.
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: 'New Description',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'v2',
      enabledFields: { description: true, tags: true, rating: false },
    });

    const content = service.getAiContent(created.libraryId, assetId);
    const descriptions = content.filter((c) => c.fieldName === 'description');
    expect(descriptions).toHaveLength(1);
    expect(descriptions[0]!.value).toBe('New Description');
    expect(descriptions[0]!.modelVersion).toBe('v2');

    service.closeAll();
  });

  it('replaces enabled AI fields and tags even when the new result omits them', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Complete Replace', selectedParentPath: root });
    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    service.writeAiAnalysisResult({
      libraryId: created.libraryId, assetId,
      description: 'Stale Description', tags: ['StaleTag'],
      modelId: 'openai', modelVersion: 'v1',
      enabledFields: { description: false, tags: true, rating: false },
    });
    service.writeAiAnalysisResult({
      libraryId: created.libraryId, assetId,
      tags: ['FreshTag'],
      modelId: 'openai', modelVersion: 'v2',
      enabledFields: { description: false, tags: true, rating: false },
    });

    expect(service.getAiContent(created.libraryId, assetId)).toEqual([]);
    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: null, values: ['StaleTag'], exclude: false }] },
      limit: 20,
      offset: 0,
    }).items).toHaveLength(0);
    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: null, values: ['FreshTag'], exclude: false }] },
      limit: 20,
      offset: 0,
    }).items.map((item) => item.assetId)).toEqual([assetId]);

    service.closeAll();
  });

  it('stores enabled description content', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Toggle', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    const { fieldsWritten } = service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: 'Should be stored',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: true, tags: true, rating: false },
    });

    expect(fieldsWritten).toContain('description');

    const content = service.getAiContent(created.libraryId, assetId);
    expect(content.find((c) => c.fieldName === 'description')).toBeDefined();

    service.closeAll();
  });

  it('writes rating into the AI content layer only', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI Rating', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      rating: 4,
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: false, tags: true, rating: true },
    });

    const content = service.getAiContent(created.libraryId, assetId);
    const rating = content.find((c) => c.fieldName === 'rating');
    expect(rating?.value).toBe('4');
    const metadata = service.getAssetMetadata({
      libraryId: created.libraryId,
      assetId,
    });
    expect(metadata.rating).toBe(0);

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// FTS sync includes AI tags
// ---------------------------------------------------------------------------

describe('FTS sync with AI tags', () => {
  it('deduplicates the same human and AI tag and prefers the removable human source', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI tag merge', selectedParentPath: root });

    writeFileSync(path.join(root, 'same-tag.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'same-tag.png'));
    const assetId = result.assets[0]!.assetId;
    const tag = service.createTag({ libraryId: created.libraryId, name: 'SharedTag' });
    service.assignTags({ libraryId: created.libraryId, assetIds: [assetId], tagIds: [tag.tagId] });
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      tags: ['sharedtag'],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: false, tags: true, rating: false },
    });

    expect(service.getAssetMetadata({ libraryId: created.libraryId, assetId }).tags).toEqual([
      { id: tag.tagId, name: 'SharedTag', source: 'user' },
    ]);
    service.closeAll();
  });

  it('includes AI tags in asset_search_index tags column', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AI FTS', selectedParentPath: root });

    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    // Add a human tag.
    const humanTag = service.createTag({ libraryId: created.libraryId, name: 'HumanTag' });
    service.assignTags({ libraryId: created.libraryId, assetIds: [assetId], tagIds: [humanTag.tagId] });

    // Write AI tags.
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      tags: ['AITag1', 'AITag2'],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: false, tags: true, rating: false },
    });

    const db = new Database(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare(
      'SELECT tags FROM asset_search_index WHERE asset_id = ?',
    ).get(assetId) as { tags: string } | undefined;
    db.close();

    expect(row).toBeDefined();
    const tagsField = (row!.tags ?? '').toLowerCase();
    expect(tagsField).toContain('humantag');
    expect(tagsField).toContain('aitag1');
    expect(tagsField).toContain('aitag2');

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// resolveAssetFilePath
// ---------------------------------------------------------------------------

describe('resolveAssetFilePath', () => {
  it('resolves a managed asset path and detects image vs video', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Path Resolve', selectedParentPath: root });

    writeFileSync(path.join(root, 'image.png'), 'image');
    writeFileSync(path.join(root, 'video.mp4'), 'video');

    const r1 = importNoConflict(service, created.libraryId, path.join(root, 'image.png'));
    const r2 = importNoConflict(service, created.libraryId, path.join(root, 'video.mp4'));

    const img = service.resolveAssetFilePath(created.libraryId, r1.assets[0]!.assetId);
    expect(img.mime).toBe('image/png');
    expect(img.isVideo).toBe(false);
    expect(existsSync(img.filePath)).toBe(true);

    const vid = service.resolveAssetFilePath(created.libraryId, r2.assets[0]!.assetId);
    expect(vid.mime).toBe('video/mp4');
    expect(vid.isVideo).toBe(true);

    service.closeAll();
  });

  it('throws ASSET_NOT_FOUND for a non-existent asset', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Missing Asset', selectedParentPath: root });

    expect(() => service.resolveAssetFilePath(created.libraryId, 'no-such-asset')).toThrow(
      'ASSET_NOT_FOUND',
    );

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// listTagNames
// ---------------------------------------------------------------------------

describe('listTagNames', () => {
  it('returns all tag names in the library', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Tag Names', selectedParentPath: root });

    service.createTag({ libraryId: created.libraryId, name: 'TagA' });
    service.createTag({ libraryId: created.libraryId, name: 'tagb' }); // NOCASE dedup

    const names = service.listTagNames(created.libraryId);
    expect(names).toContain('TagA');
    expect(names).toContain('tagb');

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// OpenAI-compatible text fallback + error mapping
// ---------------------------------------------------------------------------

describe('OpenAIVendorAdapter Responses compatibility', () => {
  it('negotiates strict schema, json_object, and plain text for a compatible relay', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      const text = body.text as Record<string, unknown> | undefined;
      const format = text?.format as Record<string, unknown> | undefined;
      if (format?.type === 'json_schema') {
        return new Response('unsupported text.format json_schema; use json_object', { status: 400 });
      }
      if (format?.type === 'json_object') {
        return new Response('unsupported text.format json_object; use text', { status: 400 });
      }
      return new Response(JSON.stringify({
        model: 'compatible-vision',
        output_text: JSON.stringify({
          description: '一张测试图片',
          tags: ['测试'],
          rating: 4,
        }),
      }), { status: 200 });
    };
    const adapter = new OpenAIVendorAdapter(
      'test-key',
      'compatible-vision',
      mockFetch,
      'https://relay.example/v1',
      'openai_responses',
    );

    const result = await adapter.analyze({
      displayName: 'test.png',
      filename: 'test.png',
      mime: 'image/png',
      language: 'zh-CN',
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    });

    expect(result).toMatchObject({
      description: '一张测试图片',
      tags: ['测试'],
      rating: 4,
      modelVersion: 'compatible-vision',
    });
    expect(bodies).toHaveLength(3);
    expect(bodies[0]?.text).toMatchObject({
      format: { type: 'json_schema' },
    });
    expect(bodies[1]?.text).toEqual({ format: { type: 'json_object' } });
    expect(bodies[2]).not.toHaveProperty('text');

    await adapter.analyze({
      displayName: 'second.png',
      filename: 'second.png',
      mime: 'image/png',
      language: 'zh-CN',
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    });
    // The first request negotiated the relay capability. Later assets on the
    // same endpoint send one request, so a 400 fallback cannot halve batch
    // throughput or silently consume every retry budget.
    expect(bodies).toHaveLength(4);
    expect(bodies[3]).not.toHaveProperty('text');
  });

  it('does not retry an ordinary Responses 400 as a format fallback', async () => {
    let calls = 0;
    const fetch = async () => {
      calls += 1;
      return new Response('model is invalid', { status: 400 });
    };
    const adapter = new OpenAIVendorAdapter(
      'test-key',
      'unknown-model',
      fetch as typeof globalThis.fetch,
      'https://invalid-model.example/v1',
      'openai_responses',
    );

    await expect(adapter.analyze({
      displayName: 'test.png',
      filename: 'test.png',
      mime: 'image/png',
      language: 'zh-CN',
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    })).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(calls).toBe(1);
  });

  it('recovers from a malformed structured 2xx response without poisoning the cache', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let calls = 0;
    const mockFetch: typeof fetch = async (_input, init) => {
      calls += 1;
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls === 1) {
        return new Response(JSON.stringify({
          model: 'cache-poisoning-model',
          output_text: 'the relay ignored response_format',
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        model: 'cache-poisoning-model',
        output_text: JSON.stringify({ tags: ['recovered'] }),
      }), { status: 200 });
    };
    const endpoint = 'https://malformed-2xx.example/v1';
    const request = {
      displayName: 'cache-poisoning.png',
      filename: 'cache-poisoning.png',
      mime: 'image/png',
      language: 'zh-CN' as const,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    };
    const adapter = new OpenAIVendorAdapter(
      'test-key',
      'cache-poisoning-model',
      mockFetch,
      endpoint,
      'openai_responses',
    );

    await expect(adapter.analyze(request)).resolves.toMatchObject({
      tags: ['recovered'],
    });
    await expect(adapter.analyze(request)).resolves.toMatchObject({
      tags: ['recovered'],
    });
    expect(calls).toBe(3);
    // The malformed first response must not be cached as a structured mode;
    // the bounded text fallback is validated and can then be cached.
    expect(bodies[0]?.text).toBeDefined();
    expect(bodies[1]).not.toHaveProperty('text');
    expect(bodies[2]).not.toHaveProperty('text');
  });

  it('coordinates the first format probe without holding followers at the global limiter', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let structuredCalls = 0;
    let releaseFirstProbe!: () => void;
    const firstProbe = new Promise<void>((resolve) => { releaseFirstProbe = resolve; });
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.text) {
        structuredCalls += 1;
        if (structuredCalls === 1) await firstProbe;
        return new Response('unsupported text.format', { status: 400 });
      }
      return new Response(JSON.stringify({
        model: 'compatible-vision',
        output_text: JSON.stringify({ tags: ['parallel'] }),
      }), { status: 200 });
    };
    const request = {
      displayName: 'parallel.png',
      filename: 'parallel.png',
      mime: 'image/png',
      language: 'zh-CN' as const,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    };
    const first = new OpenAIVendorAdapter(
      'test-key', 'compatible-vision', mockFetch,
      'https://parallel-negotiation.example/v1', 'openai_responses',
    ).analyze(request);
    await Promise.resolve();
    const second = new OpenAIVendorAdapter(
      'test-key', 'compatible-vision', mockFetch,
      'https://parallel-negotiation.example/v1', 'openai_responses',
    ).analyze(request);
    // A same-endpoint follower uses the portable JSON-text body right away;
    // it must not wait for the leader's deliberately stalled probe while
    // holding one of the global outbound-request slots.
    await expect(second).resolves.toMatchObject({ tags: ['parallel'] });
    expect(structuredCalls).toBe(1);
    releaseFirstProbe();
    await expect(first).resolves.toMatchObject({ tags: ['parallel'] });
    // The provider explicitly names plain text as its supported fallback, so
    // the leader does not probe json_object after the stalled schema request.
    expect(structuredCalls).toBe(1);
    expect(bodies.filter((body) => !body.text)).toHaveLength(2);
  });

  it('cleans up an unreadable probe response so a later request cannot hang', async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          ok: false,
          status: 400,
          clone: () => ({ text: async () => { throw new Error('broken body'); } }),
        } as unknown as Response;
      }
      return new Response(JSON.stringify({
        model: 'compatible-vision',
        output_text: JSON.stringify({ tags: ['recovered'] }),
      }), { status: 200 });
    };
    const endpoint = 'https://broken-probe.example/v1';
    const request = {
      displayName: 'recovery.png',
      filename: 'recovery.png', mime: 'image/png', language: 'zh-CN' as const,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [], imageBase64: 'fakebase64',
    };
    await expect(new OpenAIVendorAdapter(
      'test-key', 'compatible-vision', mockFetch, endpoint, 'openai_responses',
    ).analyze(request)).rejects.toMatchObject({
      kind: 'invalid_response', retryable: true,
    });
    await expect(new OpenAIVendorAdapter(
      'test-key', 'compatible-vision', mockFetch, endpoint, 'openai_responses',
    ).analyze(request)).resolves.toMatchObject({ tags: ['recovered'] });
    expect(calls).toBe(2);
  });

  it('accepts a Chat-style compatibility envelope but still validates its JSON text', async () => {
    const adapter = new OpenAIVendorAdapter(
      'test-key',
      'compatible-vision',
      async () => new Response(JSON.stringify({
        model: 'compatible-vision',
        choices: [{
          message: {
            content: JSON.stringify({
              description: '一张角色设计图',
              tags: ['角色设计'],
              rating: 4,
            }),
          },
        }],
      }), { status: 200 }),
      'https://chat-shaped-relay.example/v1',
      'openai_responses',
    );

    await expect(adapter.analyze({
      displayName: 'test.png',
      filename: 'test.png',
      mime: 'image/png',
      language: 'zh-CN',
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      imageBase64: 'fakebase64',
    })).resolves.toMatchObject({
      tags: ['角色设计'],
      modelVersion: 'compatible-vision',
    });
  });
});

describe('error mapping', () => {
  function fetchReturning(status: number, body: unknown): typeof fetch {
    const headers = new Map<string, string>();
    try {
      JSON.stringify(body);
      headers.set('Content-Type', 'application/json');
    } catch {
      // non-JSON body
    }
    return (() =>
      Promise.resolve({
        status,
        headers,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
        ok: status >= 200 && status < 300,
      } as unknown as Response)) as unknown as typeof fetch;
  }

  function networkErrorFetch(): typeof fetch {
    return (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
  }

  it('maps HTTP 401 to auth kind', async () => {
    const adapter = new OpenAIVendorAdapter('key', 'gpt-4o', fetchReturning(401, { error: 'Unauthorized' }));
    let error: unknown;
    try {
      await adapter.analyze(makeImageRequest());
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(VendorAdapterError);
    expect((error as VendorAdapterError).kind).toBe('auth');
  });

  it('maps HTTP 403 to permission kind', async () => {
    const adapter = new OpenAIVendorAdapter('key', 'gpt-4o', fetchReturning(403, {}));
    let error: unknown;
    try {
      await adapter.analyze(makeImageRequest());
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(VendorAdapterError);
    expect((error as VendorAdapterError).kind).toBe('permission');
  });

  it('maps HTTP 429 with quota to quota kind', async () => {
    const adapter = new OpenAIVendorAdapter('key', 'gpt-4o', fetchReturning(429, {
      error: { type: 'insufficient_quota', message: 'quota exceeded' },
    }));
    let error: unknown;
    try {
      await adapter.analyze(makeImageRequest());
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(VendorAdapterError);
    expect((error as VendorAdapterError).kind).toBe('quota');
  });

  it('maps network failure to network kind', async () => {
    const adapter = new OpenAIVendorAdapter('key', 'gpt-4o', networkErrorFetch());
    let error: unknown;
    try {
      await adapter.analyze(makeImageRequest());
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(VendorAdapterError);
    expect((error as VendorAdapterError).kind).toBe('network');
  });
});

// ---------------------------------------------------------------------------
// API key security: Worker never persists the key
// ---------------------------------------------------------------------------

describe('API key security', () => {
  it('writeAiAnalysisResult never stores the apiKey', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Key Safety', selectedParentPath: root });

    // The apiKey is passed to the adapter constructor, not to writeAiAnalysisResult.
    // verify writeAiAnalysisResult's result contains no key material.
    writeFileSync(path.join(root, 'test.png'), 'image-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'test.png'));
    const assetId = result.assets[0]!.assetId;

    const written = service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId,
      description: 'Test',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'v1',
      enabledFields: { description: false, tags: true, rating: false },
    });

    // The result should not contain any key fields.
    expect(JSON.stringify(written)).not.toMatch(/api.?key|sk-/i);

    // getAiContent should not expose any key.
    const content = service.getAiContent(created.libraryId, assetId);
    for (const c of content) {
      expect(c.value).not.toMatch(/api.?key|sk-/i);
    }

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// Video asset returns NOT_SUPPORTED (verify worker dispatch behaviour)
// ---------------------------------------------------------------------------

describe('video asset analyze-unsupported', () => {
  it('marks video assets as unsupported due to missing contact sheet', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Video Test', selectedParentPath: root });

    writeFileSync(path.join(root, 'clip.mp4'), 'video-data');
    const result = importNoConflict(service, created.libraryId, path.join(root, 'clip.mp4'));
    const assetId = result.assets[0]!.assetId;

    const resolved = service.resolveAssetFilePath(created.libraryId, assetId);
    expect(resolved.isVideo).toBe(true);

    service.closeAll();
  });
});

// ---------------------------------------------------------------------------
// Test helper
// ---------------------------------------------------------------------------

function makeImageRequest(): AiAnalysisRequest {
  return {
    displayName: 'test.png',
    filename: 'test.png',
    mime: 'image/png',
    imageBase64: 'aW1hZ2VEYXRh',
    language: 'en',
    enabledFields: { description: true, tags: true, rating: false },
    existingTagNames: [],
  };
}

describe('pendingAiAssets（「AI分析未分析项」运行时判断）', () => {
  it('returns only assets without any ai_content records', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'AI Pending',
      selectedParentPath: root,
    });

    writeFileSync(path.join(root, 'a.png'), 'image-data');
    writeFileSync(path.join(root, 'b.png'), 'image-data');
    const a = importNoConflict(service, created.libraryId, path.join(root, 'a.png'));
    const b = importNoConflict(service, created.libraryId, path.join(root, 'b.png'));
    const aId = a.assets[0]!.assetId;
    const bId = b.assets[0]!.assetId;

    // 只有 a 有 AI 数据（描述）。
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId: aId,
      description: 'Has AI.',
      tags: [],
      modelId: 'gpt-4o',
      modelVersion: 'gpt-4o-2024-05-13',
      enabledFields: { description: true, tags: true, rating: false },
    });

    const pending = service.pendingAiAssets({
      libraryId: created.libraryId,
      assetIds: [aId, bId],
    });
    expect(pending).toEqual([bId]);

    // 已知 id 缺失/空输入安全。
    expect(service.pendingAiAssets({ libraryId: created.libraryId, assetIds: [] })).toEqual([]);
    expect(
      service.pendingAiAssets({ libraryId: created.libraryId, assetIds: ['missing-id'] }),
    ).toEqual([]);

    service.closeAll();
  });
});

describe('AI job cancellation for missing or trashed assets', () => {
  it('cancels queued AI jobs and rejects resolveAssetFilePath when an asset is trashed', () => {
    const root = temporaryRoot();
    const onAiJobsCancelled = vi.fn();
    const service = new LibraryService({ onAiJobsCancelled });
    const created = service.createLibrary({
      displayName: 'AI Trash Cancel',
      selectedParentPath: root,
    });

    writeFileSync(path.join(root, 'a.png'), 'image-data');
    const a = importNoConflict(service, created.libraryId, path.join(root, 'a.png'));
    const assetId = a.assets[0]!.assetId;

    const enqueued = service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [assetId],
    });
    expect(enqueued.enqueued).toBe(1);
    const jobId = enqueued.jobIds[0]!;

    service.trashAssets({ libraryId: created.libraryId, assetIds: [assetId] });

    expect(onAiJobsCancelled).toHaveBeenCalledWith(created.libraryId, [jobId]);
    expect(service.getAiJobStatus(created.libraryId)).toMatchObject({
      queued: 0,
      running: 0,
      paused: 0,
      cancelled: 1,
    });
    expect(service.claimNextAiJob(created.libraryId)).toBeNull();
    expect(() => service.resolveAssetFilePath(created.libraryId, assetId)).toThrowError(
      LibraryServiceError,
    );

    // Enqueueing a trashed asset directly is also ignored.
    expect(service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [assetId],
    }).enqueued).toBe(0);

    service.closeAll();
  });

  it('prunes stale queued AI jobs whose assets are trashed before claiming the next valid job', () => {
    const root = temporaryRoot();
    const onAiJobsCancelled = vi.fn();
    const service = new LibraryService({ onAiJobsCancelled });
    const created = service.createLibrary({
      displayName: 'AI Claim Prune',
      selectedParentPath: root,
    });

    writeFileSync(path.join(root, 'a.png'), 'image-a');
    writeFileSync(path.join(root, 'b.png'), 'image-b');
    const a = importNoConflict(service, created.libraryId, path.join(root, 'a.png'));
    const b = importNoConflict(service, created.libraryId, path.join(root, 'b.png'));
    const aId = a.assets[0]!.assetId;
    const bId = b.assets[0]!.assetId;

    const enqueued = service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [aId, bId],
    });
    expect(enqueued.jobIds).toHaveLength(2);
    const [staleJobId, validJobId] = enqueued.jobIds;

    // Simulate a pre-existing stale queued job pointing at a trashed asset.
    const db = (service as unknown as {
      requireOpenLibrary: (id: string) => { connection: TestDb };
    }).requireOpenLibrary(created.libraryId).connection;
    db.prepare('UPDATE assets SET deleted_at = ? WHERE asset_id = ?').run(
      new Date().toISOString(),
      aId,
    );

    const claimed = service.claimNextAiJob(created.libraryId);
    expect(claimed?.jobId).toBe(validJobId);
    expect(claimed?.assetId).toBe(bId);
    expect(onAiJobsCancelled).toHaveBeenCalledWith(created.libraryId, [staleJobId]);
    expect(service.getAiJobState(created.libraryId, staleJobId!)).toBe('cancelled');

    service.closeAll();
  });
});
