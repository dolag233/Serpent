import { describe, expect, it, vi } from 'vitest';

import {
  buildOnlineAssetFilename,
  classifyOnlineUrl,
  extractHtmlMetadata,
  extractOnlineLinkFromClipboard,
  isUnusableOnlinePageTitle,
  parseInternetShortcutFile,
} from '../../src/shared/online-assets';
import {
  deliverSaveOnline,
} from '../../extension/save-client';

describe('online assets core parsing and extension client', () => {
  it('classifies direct video streams, built-in video platforms, and webpages', () => {
    const mp4 = classifyOnlineUrl('https://cdn.example.com/reel/demo.mp4');
    expect(mp4).toMatchObject({
      kind: 'video',
      provider: 'direct',
      streamKind: 'mp4',
      streamUrl: 'https://cdn.example.com/reel/demo.mp4',
    });

    const hls = classifyOnlineUrl('https://cdn.example.com/live/stream.m3u8');
    expect(hls).toMatchObject({
      kind: 'video',
      provider: 'direct',
      streamKind: 'hls',
    });

    const bili = classifyOnlineUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=1');
    expect(bili).toMatchObject({
      kind: 'video',
      provider: 'bilibili',
      videoId: 'BV1xx411c7mD',
    });
    expect(bili?.embedUrl).toContain('player.bilibili.com');

    const yt = classifyOnlineUrl('https://youtu.be/dQw4w9WgXcQ');
    expect(yt).toMatchObject({
      kind: 'video',
      provider: 'youtube',
      videoId: 'dQw4w9WgXcQ',
    });
    expect(yt?.fallbackCoverUrl).toContain('i.ytimg.com');

    const vimeo = classifyOnlineUrl('https://vimeo.com/123456789');
    expect(vimeo).toMatchObject({
      kind: 'video',
      provider: 'vimeo',
      videoId: '123456789',
    });

    const vimeoUnlisted = classifyOnlineUrl('https://vimeo.com/123456789/ab12cd34ef');
    expect(vimeoUnlisted).toMatchObject({
      kind: 'video',
      provider: 'vimeo',
      videoId: '123456789',
      embedUrl: 'https://player.vimeo.com/video/123456789?h=ab12cd34ef',
    });

    const page = classifyOnlineUrl('https://docs.example.org/getting-started');
    expect(page).toMatchObject({
      kind: 'webpage',
      provider: 'generic',
      site: 'docs.example.org',
    });

    // Multi-site recognition: X, Weibo, ArtStation, TikTok, Dailymotion, Pixiv, Xiaohongshu, Pinterest, Sketchfab
    expect(classifyOnlineUrl('https://x.com/NASA/status/1861820089445224554')).toMatchObject({
      kind: 'webpage',
      provider: 'x',
      site: 'x.com',
      videoId: '1861820089445224554',
    });
    expect(classifyOnlineUrl('https://weibo.com/1642591402/P1v7yFjG0')).toMatchObject({
      kind: 'webpage',
      provider: 'weibo',
      site: 'weibo.com',
      videoId: 'P1v7yFjG0',
    });
    expect(classifyOnlineUrl('https://www.artstation.com/artwork/x3z5eO')).toMatchObject({
      kind: 'webpage',
      provider: 'artstation',
      site: 'artstation.com',
      videoId: 'x3z5eO',
    });
    expect(classifyOnlineUrl('https://www.tiktok.com/@scout2015/video/6718335390845095173')).toMatchObject({
      kind: 'video',
      provider: 'tiktok',
      embedUrl: 'https://www.tiktok.com/player/v1/6718335390845095173',
    });
    expect(classifyOnlineUrl('https://www.dailymotion.com/video/x84sh87')).toMatchObject({
      kind: 'video',
      provider: 'dailymotion',
      embedUrl: 'https://www.dailymotion.com/embed/video/x84sh87',
    });
    expect(classifyOnlineUrl('https://www.pixiv.net/artworks/115000000')).toMatchObject({
      provider: 'pixiv',
      site: 'pixiv.net',
    });
    expect(classifyOnlineUrl('https://www.xiaohongshu.com/explore/660000001')).toMatchObject({
      provider: 'xiaohongshu',
      site: 'xiaohongshu.com',
    });
    expect(classifyOnlineUrl('https://www.pinterest.com/pin/9922061669593262/')).toMatchObject({
      provider: 'pinterest',
      site: 'pinterest.com',
    });
    expect(classifyOnlineUrl('https://sketchfab.com/3d-models/demo-123')).toMatchObject({
      provider: 'sketchfab',
      site: 'sketchfab.com',
    });

    // Rejects WAF/visitor/shell placeholders as unusable titles
    expect(isUnusableOnlinePageTitle('Sina Visitor System')).toBe(true);
    expect(isUnusableOnlinePageTitle('验证码中间页')).toBe(true);
    expect(isUnusableOnlinePageTitle('JavaScript is not available.')).toBe(true);
    expect(isUnusableOnlinePageTitle('Just a moment...')).toBe(true);
    expect(isUnusableOnlinePageTitle('ArtStation')).toBe(true);
    expect(isUnusableOnlinePageTitle('抖音精选电脑版 - 抖音旗下优质视频平台')).toBe(true);
    expect(isUnusableOnlinePageTitle('Sci-Fi Mech Concept - Artist - ArtStation')).toBe(false);

    // Rejects dangerous or credentialed URLs
    expect(classifyOnlineUrl('javascript:alert(1)')).toBeNull();
    expect(classifyOnlineUrl('file:///etc/passwd')).toBeNull();
    expect(classifyOnlineUrl('https://user:pass@example.com/secret')).toBeNull();
  });

  it('extracts OpenGraph metadata and parses Windows .url and macOS .webloc files', () => {
    const html = `
      <html><head>
        <title>Fallback &amp; Title</title>
        <meta property="og:title" content="Awesome &quot;Hero&quot; Reel" />
        <meta property="og:description" content="Lighting &amp; shader breakdown" />
        <meta property="og:image" content="/assets/poster.jpg" />
        <link rel="icon" href="/favicon.ico" />
      </head></html>
    `;
    const meta = extractHtmlMetadata(html, 'https://example.org/reel/1');
    expect(meta).toEqual({
      title: 'Awesome "Hero" Reel',
      pageTitle: 'Fallback & Title',
      description: 'Lighting & shader breakdown',
      coverUrl: 'https://example.org/assets/poster.jpg',
      faviconUrl: 'https://example.org/favicon.ico',
    });

    expect(
      parseInternetShortcutFile(
        'Ref.url',
        '[InternetShortcut]\r\nURL=https://example.org/page\r\n',
      ),
    ).toEqual({ url: 'https://example.org/page', title: 'Ref' });

    expect(
      parseInternetShortcutFile(
        'Reel.webloc',
        '<plist><dict><key>URL</key><string>https://vimeo.com/987654</string></dict></plist>',
      ),
    ).toEqual({ url: 'https://vimeo.com/987654', title: 'Reel' });

    expect(
      buildOnlineAssetFilename('Hero: Reel/2026?', 'https://example.org', 'video'),
    ).toBe('Hero Reel 2026.serpentvideo');

    // Sanitizes Windows reserved names, trailing dots/spaces after truncation, surrogate pairs, and path budget
    expect(
      buildOnlineAssetFilename('  CON  ', 'https://example.org', 'webpage'),
    ).toBe('CON_.serpentweb');
    expect(
      buildOnlineAssetFilename('nul.', 'https://example.org', 'video'),
    ).toBe('nul_.serpentvideo');
    expect(
      buildOnlineAssetFilename('Title\u202E<with>:illegal/chars*and.trailing.dots...', 'https://example.org', 'webpage'),
    ).toBe('Title with illegal chars and.trailing.dots.serpentweb');
    const longEmoji = '🎬'.repeat(60);
    const shortName = buildOnlineAssetFilename(longEmoji, 'https://example.org', 'video', {
      directoryPathLength: 205,
    });
    expect(shortName.endsWith('.serpentvideo')).toBe(true);
    expect(205 + 1 + shortName.length).toBeLessThanOrEqual(245);
    expect(Buffer.byteLength(shortName, 'utf8')).toBeLessThanOrEqual(220);
  });

  it('delivers /save-online requests via deliverSaveOnline across fallback ports', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('http://127.0.0.1:19876')) {
        throw new Error('ECONNREFUSED');
      }
      return {
        status: 202,
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(0),
        text: async () => '{"status":"accepted"}',
        blob: async () => new Blob(),
      };
    });

    const outcome = await deliverSaveOnline(
      {
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        kind: 'video',
        title: 'Demo',
      },
      fetchMock,
    );
    expect(outcome).toEqual({ kind: 'accepted' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://127.0.0.1:19877/save-online');

    const badOutcome = await deliverSaveOnline({ url: 'javascript:alert(1)' }, fetchMock);
    expect(badOutcome).toMatchObject({ kind: 'rejected', status: 400 });
  });

  it('extracts online links from Edge Markdown copy, share snippets, HTML anchors, and plain URLs', () => {
    expect(
      extractOnlineLinkFromClipboard(
        '[专访青年数学家邓煜！_哔哩哔哩_bilibili](https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333.1387.homepage.video_card.click&vd_source=1ce7cd9f6a5e4a7425b5c2845f42a255)',
      ),
    ).toEqual({
      url: 'https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333.1387.homepage.video_card.click&vd_source=1ce7cd9f6a5e4a7425b5c2845f42a255',
      title: '专访青年数学家邓煜！_哔哩哔哩_bilibili',
    });

    expect(
      extractOnlineLinkFromClipboard(
        '【视频标题分享】 https://www.bilibili.com/video/BV1xx411c7mD?p=1',
      ),
    ).toEqual({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
      title: '视频标题分享',
    });

    expect(
      extractOnlineLinkFromClipboard(
        'Bilibili Video',
        '<a href="https://www.bilibili.com/video/BV1xx411c7mD">Bilibili &amp; Co</a>',
      ),
    ).toEqual({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: 'Bilibili & Co',
    });

    expect(
      extractOnlineLinkFromClipboard(
        'https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333',
        '<a href="https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333">专访青年数学家邓煜！_哔哩哔哩_bilibili</a>',
      ),
    ).toEqual({
      url: 'https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333',
      title: '专访青年数学家邓煜！_哔哩哔哩_bilibili',
    });

    expect(
      extractOnlineLinkFromClipboard(
        'https://www.bilibili.com/video/BV1QhYhzMEPk/',
        '',
        {
          url: 'https://www.bilibili.com/video/BV1QhYhzMEPk/',
          title: '专访青年数学家邓煜！_哔哩哔哩_bilibili',
        },
      ),
    ).toEqual({
      url: 'https://www.bilibili.com/video/BV1QhYhzMEPk/',
      title: '专访青年数学家邓煜！_哔哩哔哩_bilibili',
    });

    expect(
      extractOnlineLinkFromClipboard(
        '',
        '<img src="https://example.com/pic.png" />',
      ),
    ).toBeNull();
  });
});
