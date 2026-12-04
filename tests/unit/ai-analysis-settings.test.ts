import { describe, expect, it, vi } from 'vitest';

import {
  buildAiAnalysisSystemPrompt,
  DEFAULT_AI_ANALYSIS_SETTINGS,
  normalizeAiAnalysisSettings,
  normalizeAiMaxDescriptionCharsZh,
  normalizeAiMaxTags,
  sanitizeAiDescription,
  toWireAiAnalysisSettings,
} from '../../src/shared/ai-analysis-settings';
import { AnthropicVendorAdapter } from '../../src/worker/ai/anthropic-adapter';
import { DashScopeVendorAdapter } from '../../src/worker/ai/dashscope-adapter';
import { GeminiVendorAdapter } from '../../src/worker/ai/gemini-adapter';
import { OpenAIVendorAdapter } from '../../src/worker/ai/openai-adapter';
import { buildAiAnalysisUserTextLines, type AiAnalysisRequest } from '../../src/worker/ai/protocol';

describe('normalizeAiAnalysisSettings', () => {
  it('preserves cleared empty prompts instead of snapping back to built-in defaults, while initializing omitted fields', () => {
    const cleared = normalizeAiAnalysisSettings({
      customDescriptionPrompt: '',
      customTagPrompt: '   ',
      ratingRubric: '',
    });
    expect(cleared.customDescriptionPrompt).toBe('');
    expect(cleared.customTagPrompt).toBe('');
    expect(cleared.ratingRubric).toBe('');

    const initialized = normalizeAiAnalysisSettings({});
    expect(initialized.customDescriptionPrompt).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.customDescriptionPrompt,
    );
    expect(initialized.customTagPrompt).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.customTagPrompt,
    );
    expect(initialized.ratingRubric).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric,
    );
  });

  it('clamps numeric bounds and defaults missing fields', () => {
    const settings = normalizeAiAnalysisSettings({
      maxTags: 99,
      maxDescriptionCharsZh: 5,
      maxDescriptionWordsEn: 500,
      outputStyle: 'nope' as 'normal',
      forceExistingTags: true,
    });
    expect(settings.maxTags).toBe(32);
    expect(settings.maxDescriptionCharsZh).toBe(20);
    expect(settings.maxDescriptionWordsEn).toBe(200);
    expect(settings.outputStyle).toBe('normal');
    expect(settings.forceExistingTags).toBe(true);
  });
});

describe('normalizeAiMaxTags', () => {
  it('parses string drafts on blur-style commit', () => {
    expect(normalizeAiMaxTags('12')).toBe(12);
    expect(normalizeAiMaxTags('')).toBe(DEFAULT_AI_ANALYSIS_SETTINGS.maxTags);
    expect(normalizeAiMaxTags('abc')).toBe(DEFAULT_AI_ANALYSIS_SETTINGS.maxTags);
  });
});

describe('normalizeAiMaxDescriptionCharsZh', () => {
  it('parses string drafts on blur-style commit', () => {
    expect(normalizeAiMaxDescriptionCharsZh('220')).toBe(220);
    expect(normalizeAiMaxDescriptionCharsZh('')).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.maxDescriptionCharsZh,
    );
  });
});

describe('toWireAiAnalysisSettings', () => {
  it('omits field-enable flags from the wire payload', () => {
    const wire = toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS);
    expect(wire).toEqual({
      forceExistingTags: false,
      maxTags: 8,
      maxDescriptionCharsZh: 100,
      maxDescriptionWordsEn: 60,
      outputStyle: 'normal',
      ratingRubric: DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric,
      customDescriptionPrompt: DEFAULT_AI_ANALYSIS_SETTINGS.customDescriptionPrompt,
      customTagPrompt: DEFAULT_AI_ANALYSIS_SETTINGS.customTagPrompt,
    });
    expect(wire).not.toHaveProperty('descriptionEnabled');
  });
});

describe('buildAiAnalysisSystemPrompt', () => {
  it('includes force-existing-tag rule and rating rubric when enabled', () => {
    const prompt = buildAiAnalysisSystemPrompt({
      language: 'zh-CN, en',
      settings: {
        ...DEFAULT_AI_ANALYSIS_SETTINGS,
        forceExistingTags: true,
        maxTags: 5,
      },
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: ['角色', '场景'],
    });
    expect(prompt).toContain('只能从已有标签列表中选择');
    expect(prompt).toContain('不超过 5 个');
    expect(prompt).toContain('角色, 场景');
    expect(prompt).toContain(DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric);
    expect(prompt).toContain('"rating"');
  });

  it('omits tag and rating sections when those fields are disabled', () => {
    const prompt = buildAiAnalysisSystemPrompt({
      language: 'en',
      settings: DEFAULT_AI_ANALYSIS_SETTINGS,
      enabledFields: { description: true, tags: false, rating: false },
      existingTagNames: ['unused'],
    });
    expect(prompt).toContain('description');
    expect(prompt).not.toContain('关于标签');
    expect(prompt).not.toContain('关于评分');
  });

  it('hard-constrains Chinese tags when language is zh-CN (Serpent-sbnt)', () => {
    const prompt = buildAiAnalysisSystemPrompt({
      language: 'Chinese (zh-CN)',
      settings: DEFAULT_AI_ANALYSIS_SETTINGS,
      enabledFields: { description: true, tags: true, rating: false },
      existingTagNames: [],
    });
    expect(prompt).toContain('标签语言硬约束');
    expect(prompt).toContain('禁止输出纯拉丁字母的英文标签');
    expect(prompt).toContain('每一个标签都必须使用该语言');
  });

  it('prioritizes customTagPrompt cleanly without injecting prefer-existing-tags or cross-language bypass', () => {
    const prompt = buildAiAnalysisSystemPrompt({
      language: 'English (en)',
      settings: {
        ...DEFAULT_AI_ANALYSIS_SETTINGS,
        forceExistingTags: false,
        customTagPrompt: '标签就只返回一个“测试”即可',
      },
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: ['光影效果', '写实', '几何'],
    });
    expect(prompt).toContain('标签就只返回一个“测试”即可');
    expect(prompt).toContain('用户已自定义标签规则，必须严格优先按以下规则生成 tags');
    expect(prompt).not.toContain('输出标签尽量使用已有标签');
    expect(prompt).not.toContain('光影效果');
    expect(prompt).not.toContain('unless that exact string already appears');
  });

  it('includes anti-collage contact-sheet frame-timestamp guidance only for video/gif', () => {
    const imagePrompt = buildAiAnalysisSystemPrompt({
      language: 'Chinese (zh-CN)',
      settings: DEFAULT_AI_ANALYSIS_SETTINGS,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      mediaType: 'image',
    });
    expect(imagePrompt).not.toContain('Contact Sheet');
    expect(imagePrompt).not.toContain('HH:MM:SS.mmm');

    const videoPrompt = buildAiAnalysisSystemPrompt({
      language: 'Chinese (zh-CN)',
      settings: DEFAULT_AI_ANALYSIS_SETTINGS,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      mediaType: 'video',
    });
    expect(videoPrompt).toContain('Contact Sheet');
    expect(videoPrompt).toContain('HH:MM:SS.mmm');
    expect(videoPrompt).toContain('并非单张多格拼贴画');

    const gifPrompt = buildAiAnalysisSystemPrompt({
      language: 'Chinese (zh-CN)',
      settings: DEFAULT_AI_ANALYSIS_SETTINGS,
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
      mediaType: 'gif',
    });
    expect(gifPrompt).toContain('动态 GIF');
    expect(gifPrompt).toContain('HH:MM:SS.mmm');
    expect(gifPrompt).toContain('并非单张多格拼贴画');

    const gifUserLines = buildAiAnalysisUserTextLines({
      displayName: 'bounce.gif',
      filename: 'bounce.gif',
      mime: 'image/jpeg',
      mediaType: 'gif',
      contactSheetBase64: 'AAA',
      contactSheetMime: 'image/jpeg',
      language: 'Chinese (zh-CN)',
      enabledFields: { description: true, tags: true, rating: true },
      existingTagNames: [],
    });
    expect(gifUserLines.join('\n')).toContain('animated GIF');
    expect(gifUserLines.join('\n')).toContain('HH:MM:SS.mmm');
  });

  it('forwards mediaType to buildAiAnalysisSystemPrompt across all four vendor adapters', async () => {
    const baseRequest: AiAnalysisRequest = {
      displayName: 'loop.gif',
      filename: 'loop.gif',
      mime: 'image/jpeg',
      mediaType: 'gif',
      contactSheetBase64: 'ZmFrZQ==',
      contactSheetMime: 'image/jpeg',
      language: 'Chinese (zh-CN)',
      enabledFields: { description: true, tags: true, rating: false },
      existingTagNames: [],
    };

    const capturedBodies: string[] = [];

    const openAiFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({
        model: 'gpt-4o',
        choices: [{ message: { content: JSON.stringify({ description: '动图', tags: ['动画'] }) } }],
      }), { status: 200 });
    });
    await new OpenAIVendorAdapter('k', 'gpt-4o', openAiFetch as unknown as typeof fetch).analyze(baseRequest);

    const geminiFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({
        modelVersion: 'gemini-2.5-flash',
        candidates: [{ content: { parts: [{ text: JSON.stringify({ description: '动图', tags: ['动画'] }) }] } }],
      }), { status: 200 });
    });
    await new GeminiVendorAdapter('k', 'gemini-2.5-flash', geminiFetch as unknown as typeof fetch).analyze(baseRequest);

    const anthropicFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({
        model: 'claude-sonnet',
        content: [{ type: 'tool_use', id: '1', name: 'serpent_classify_asset', input: { description: '动图', tags: ['动画'] } }],
      }), { status: 200 });
    });
    await new AnthropicVendorAdapter('k', 'claude-sonnet', anthropicFetch as unknown as typeof fetch).analyze(baseRequest);

    const dashscopeFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({
        output: { choices: [{ message: { content: [{ text: JSON.stringify({ description: '动图', tags: ['动画'] }) }] } }] },
      }), { status: 200 });
    });
    await new DashScopeVendorAdapter('k', 'qwen-vl', dashscopeFetch as unknown as typeof fetch).analyze(baseRequest);

    expect(capturedBodies).toHaveLength(4);
    for (const body of capturedBodies) {
      expect(body).toContain('HH:MM:SS.mmm');
      expect(body).toContain('Contact Sheet');
    }
  });
});

describe('sanitizeAiDescription', () => {
  it('strips trailing description XML tags and fences', () => {
    expect(sanitizeAiDescription('城市夜景</description>')).toBe('城市夜景');
    expect(sanitizeAiDescription('<description>城市夜景</description>')).toBe(
      '城市夜景',
    );
    expect(sanitizeAiDescription('```\n城市夜景\n```')).toBe('城市夜景');
  });
});
