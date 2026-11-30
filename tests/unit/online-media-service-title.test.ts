import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  OnlineEmbedHostServer,
  validateOnlineEmbedTargetUrl,
} from '../../src/main/online-embed-host';
import { OnlineMediaService } from '../../src/main/online-media-service';

describe('OnlineMediaService browser title and download recovery', () => {
  it('prefers the HTML <title> browser tab title for generic webpages', async () => {
    const fetchMock = vi.fn(async () => new Response(
      `<html><head>
        <title>Docs &amp; Guide - Example Site</title>
        <meta property="og:title" content="Docs &amp; Guide" />
      </head></html>`,
      {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    )) as unknown as typeof globalThis.fetch;

    const service = new OnlineMediaService({ fetchImpl: fetchMock });
    const result = await service.resolveUrl({ url: 'https://example.com/docs' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.title).toBe('Docs & Guide - Example Site');
    }
  });

  it('picks the browser <title> for Bilibili even if the view API is blocked', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.includes('api.bilibili.com')) {
        return new Response('{"code":-412}', { status: 412 });
      }
      return new Response(
        `<html><head>
          <title>专访青年数学家邓煜！_哔哩哔哩_bilibili</title>
          <meta property="og:image" content="https://i0.hdslb.com/cover.jpg" />
        </head></html>`,
        {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        },
      );
    }) as unknown as typeof globalThis.fetch;

    const service = new OnlineMediaService({ fetchImpl: fetchMock });
    const result = await service.resolveUrl({
      url: 'https://www.bilibili.com/video/BV1QhYhzMEPk/?spm_id_from=333',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.title).toBe('专访青年数学家邓煜！_哔哩哔哩_bilibili');
      expect(result.coverUrl).toBe('https://i0.hdslb.com/cover.jpg');
    }
  });

  it('refreshes expired/403 Bilibili CDN stream URLs and downloads via rawFetchImpl', async () => {
    const rawFetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      if (target.includes('expired.bilivideo.com')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (target.includes('api.bilibili.com/x/web-interface/view')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { bvid: 'BV1iaRCBQECX', cid: 999, title: 'Demo Video', pic: 'https://i0.hdslb.com/pic.jpg' },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (target.includes('api.bilibili.com/x/player/playurl')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { durl: [{ url: 'https://fresh.bilivideo.com/video.mp4' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (target.includes('fresh.bilivideo.com')) {
        expect(headers.get('referer')).toContain('bilibili.com');
        expect(headers.get('origin')).toBe('https://www.bilibili.com');
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      return new Response('<html><title>Demo Video_哔哩哔哩_bilibili</title></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as unknown as typeof globalThis.fetch;

    const service = new OnlineMediaService({
      fetchImpl: rawFetchMock,
      rawFetchImpl: rawFetchMock,
    });
    const stageDir = mkdtempSync(path.join(tmpdir(), 'serpent-dl-test-'));
    try {
      const destPath = path.join(stageDir, 'out.mp4');
      const dl = await service.downloadVideoToStaging({
        url: 'https://www.bilibili.com/video/BV1iaRCBQECX',
        streamUrl: 'https://expired.bilivideo.com/old.mp4',
        streamKind: 'mp4',
        provider: 'bilibili',
        destinationPath: destPath,
      });
      expect(dl.ok).toBe(true);
      if (dl.ok) {
        expect(dl.byteSize).toBe(4);
        expect(Array.from(readFileSync(dl.filePath))).toEqual([1, 2, 3, 4]);
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  });

  it('keeps YouTube oEmbed title when watch page returns empty "- YouTube" placeholder shell', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.includes('youtube.com/oembed')) {
        return new Response(
          JSON.stringify({
            title: 'Giant DIY 600 Gallon Jungle Vivarium',
            thumbnail_url: 'https://i.ytimg.com/vi/RI7G8LydRn8/hqdefault.jpg',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('<html><head><title> - YouTube</title></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as unknown as typeof globalThis.fetch;

    const service = new OnlineMediaService({
      fetchImpl: fetchMock,
      rawFetchImpl: fetchMock,
    });
    const res = await service.resolveUrl({ url: 'https://www.youtube.com/watch?v=RI7G8LydRn8' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.title).toBe('Giant DIY 600 Gallon Jungle Vivarium - YouTube');
      expect(res.embedUrl).toBe('https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0&rel=0');
    }
  });

  it('falls back to directFetchImpl on Bilibili 412 proxy block and resolves b23.tv + multi-part CID', async () => {
    const proxiedFetch = vi.fn(async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.includes('b23.tv')) {
        const res = new Response('', { status: 200 });
        Object.defineProperty(res, 'url', {
          value: 'https://www.bilibili.com/video/BV1testParts1/?p=2',
        });
        return res;
      }
      return new Response('<html>412 Precondition Failed</html>', { status: 412 });
    }) as unknown as typeof globalThis.fetch;

    const directFetch = vi.fn(async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.includes('finger/spi')) {
        return new Response(JSON.stringify({ code: 0, data: { b_3: 'b3-tok', b_4: 'b4-tok' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (target.includes('x/web-interface/view')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              bvid: 'BV1testParts1',
              cid: 101,
              title: 'Multi Part Video',
              pic: 'http://i1.hdslb.com/bfs/archive/part-cover.jpg',
              duration: 120,
              pages: [
                { page: 1, cid: 101, part: 'Intro', duration: 30 },
                { page: 2, cid: 202, part: 'Main', duration: 90, dimension: { width: 1920, height: 1080 } },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (target.includes('x/player/playurl')) {
        expect(target).toContain('cid=202');
        return new Response(
          JSON.stringify({
            code: 0,
            data: { durl: [{ url: 'https://upos.bilivideo.com/part2.mp4' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        '<html><head><title>Multi Part Video - P2_哔哩哔哩_bilibili</title></head></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }) as unknown as typeof globalThis.fetch;

    const service = new OnlineMediaService({
      fetchImpl: proxiedFetch,
      rawFetchImpl: proxiedFetch,
      directFetchImpl: directFetch,
      isSystemProxyMode: () => true,
    });

    const res = await service.resolveUrl({ url: 'https://b23.tv/short123' });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.url).toBe('https://www.bilibili.com/video/BV1testParts1/?p=2');
      expect(res.coverUrl).toBe('https://i1.hdslb.com/bfs/archive/part-cover.jpg');
      expect(res.streamUrl).toBe('https://upos.bilivideo.com/part2.mp4');
      expect(res.embedUrl).toContain('cid=202');
      expect(res.embedUrl).toContain('p=2');
      expect(res.durationMs).toBe(90_000);
      expect(res.width).toBe(1920);
      expect(res.height).toBe(1080);
    }
  });

  it('serves validated iframe wrapper HTML via OnlineEmbedHostServer', async () => {
    expect(validateOnlineEmbedTargetUrl('https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0')).toBe(
      'https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0',
    );
    expect(validateOnlineEmbedTargetUrl('https://evil.example.com/embed/1')).toBeNull();
    expect(validateOnlineEmbedTargetUrl('https://www.youtube.com/watch?v=RI7G8LydRn8')).toBeNull();

    const host = new OnlineEmbedHostServer();
    try {
      const wrappedUrl = await host.resolveFrameUrl('https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0');
      expect(wrappedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/embed\?src=/u);
      const res = await fetch(wrappedUrl!);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('<iframe src="https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0"');
      expect(html).toContain('referrerpolicy="strict-origin-when-cross-origin"');
    } finally {
      await host.close();
    }
  });

  it('ignores captcha intermediate page titles and recovers CSR browser title via captureWebpageMetadata', async () => {
    const fetchMock = vi.fn(async () => new Response(
      '<html><head><title>验证码中间页</title></head></html>',
      {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    )) as unknown as typeof globalThis.fetch;

    const captureWebpageMetadata = vi.fn(async () => ({
      pageTitle: '奶龙落子无悔想赢也不怕输@暴暴龙Bombloong',
      coverUrl: 'https://p3.douyinpic.com/cover.jpg',
    }));

    const service = new OnlineMediaService({
      fetchImpl: fetchMock,
      captureWebpageMetadata,
    });
    const res = await service.resolveUrl({
      url: 'https://www.douyin.com/jingxuan?modal_id=7712737964660477224',
    });
    expect(captureWebpageMetadata).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.title).toBe('奶龙落子无悔想赢也不怕输@暴暴龙Bombloong');
      expect(res.coverUrl).toBe('https://p3.douyinpic.com/cover.jpg');
    }
  });

  it('resolves X video posts, ArtStation Cloudflare 403 hydration with cached cover, Weibo API, and TikTok oEmbed', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (target.includes('api.fxtwitter.com/NASA/status/999')) {
        return new Response(
          JSON.stringify({
            code: 200,
            tweet: {
              text: 'Orion launch test clip',
              author: { name: 'NASA', screen_name: 'NASA' },
              media: {
                videos: [{
                  url: 'https://video.twimg.com/demo.mp4',
                  thumbnail_url: 'https://pbs.twimg.com/thumb.jpg',
                  width: 1280,
                  height: 720,
                  duration: 14.5,
                }],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (target.includes('artstation.com/projects/abc123.json')) {
        return new Response('<html>Cloudflare 403</html>', { status: 403, headers: { 'content-type': 'text/html' } });
      }
      if (target.includes('m.weibo.cn/statuses/show')) {
        return new Response(
          JSON.stringify({
            ok: 1,
            data: {
              text: '<a href="#">#CG#</a> 新场景概念图',
              user: { screen_name: '画师A' },
              pics: [{ large: { url: 'http://wx1.sinaimg.cn/large/demo.jpg' } }],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (target.includes('tiktok.com/oembed')) {
        return new Response(
          JSON.stringify({
            title: 'Motion Reel',
            author_name: 'Studio',
            thumbnail_url: 'https://p16.tiktokcdn.com/thumb.jpg',
            width: 325,
            height: 578,
            html: '<iframe src="https://www.tiktok.com/player/v1/6718335390845095173"></iframe>',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('<html><head><title>X</title><meta property="og:title" content="Specific Post Title" /></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }) as unknown as typeof globalThis.fetch;

    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const captureWebpageMetadata = vi.fn(async () => ({
      png: fakePng,
      pageTitle: 'Cyberpunk Alley - Concept Artist - ArtStation',
      description: 'Concept environment breakdown',
    }));

    const service = new OnlineMediaService({
      fetchImpl: fetchMock,
      rawFetchImpl: fetchMock,
      captureWebpageMetadata,
    });

    const xRes = await service.resolveUrl({ url: 'https://x.com/NASA/status/999' });
    expect(xRes.ok).toBe(true);
    if (xRes.ok) {
      expect(xRes.kind).toBe('video');
      expect(xRes.provider).toBe('x');
      expect(xRes.title).toBe('@NASA: Orion launch test clip - X');
      expect(xRes.streamUrl).toBe('https://video.twimg.com/demo.mp4');
      expect(xRes.coverUrl).toBe('https://pbs.twimg.com/thumb.jpg');
      expect(xRes.durationMs).toBe(14500);
    }

    const artRes = await service.resolveUrl({ url: 'https://www.artstation.com/artwork/abc123' });
    expect(artRes.ok).toBe(true);
    if (artRes.ok) {
      expect(artRes.provider).toBe('artstation');
      expect(artRes.title).toBe('Cyberpunk Alley - Concept Artist - ArtStation');
      expect(artRes.description).toBe('Concept environment breakdown');
      const thumb = await service.captureThumbnail({
        descriptor: {
          version: 1,
          kind: artRes.kind,
          url: artRes.url,
          title: artRes.title,
          site: artRes.site,
          provider: artRes.provider,
          capturedAt: '2026-11-29T00:00:00Z',
        },
      });
      expect(thumb).toMatchObject({ status: 'ready', mimeType: 'image/png' });
    }

    const wbRes = await service.resolveUrl({ url: 'https://weibo.com/1642591402/P1v7yFjG0' });
    expect(wbRes.ok).toBe(true);
    if (wbRes.ok) {
      expect(wbRes.provider).toBe('weibo');
      expect(wbRes.title).toBe('@画师A: #CG# 新场景概念图 - 微博');
      expect(wbRes.coverUrl).toBe('https://wx1.sinaimg.cn/large/demo.jpg');
    }

    const ttRes = await service.resolveUrl({ url: 'https://www.tiktok.com/@studio/video/6718335390845095173' });
    expect(ttRes.ok).toBe(true);
    if (ttRes.ok) {
      expect(ttRes.kind).toBe('video');
      expect(ttRes.provider).toBe('tiktok');
      expect(ttRes.title).toBe('Motion Reel - Studio - TikTok');
      expect(ttRes.embedUrl).toBe('https://www.tiktok.com/player/v1/6718335390845095173');
    }

    // Generic fallback picks specific og:title when <title> is a generic site shell like "X"
    const genericShellRes = await service.resolveUrl({ url: 'https://example.org/shell' });
    expect(genericShellRes.ok).toBe(true);
    if (genericShellRes.ok) {
      expect(genericShellRes.title).toBe('Specific Post Title');
    }
  });
});
