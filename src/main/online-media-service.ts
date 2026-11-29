import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  classifyOnlineUrl,
  extractHtmlMetadata,
  inferDirectVideoStreamKind,
  isUnusableOnlinePageTitle,
  validateOnlineHttpUrl,
  type OnlineAssetDescriptor,
  type OnlineAssetKind,
  type OnlineAssetProvider,
  type OnlineVideoStreamKind,
} from '../shared/online-assets';
import type {
  OnlineMediaDownloadVideoRequest,
  OnlineMediaDownloadVideoResponse,
  OnlineMediaResolveRequest,
  OnlineMediaResolveResponse,
  OnlineMediaThumbnailRequest,
  OnlineMediaThumbnailResponse,
} from '../shared/online-asset-protocol';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const DEFAULT_ACCEPT_LANGUAGE = 'zh-CN,zh;q=0.9,en;q=0.8';
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_YOUTUBE_HTML_BYTES = 2 * 1024 * 1024;
const MAX_COVER_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const RESOLVE_TIMEOUT_MS = 12_000;
const COVER_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const BILIBILI_ORIGIN = 'https://www.bilibili.com';
const BILIBILI_REFERER = 'https://www.bilibili.com/';

export type OffscreenWebpageCapture = (input: {
  url: string;
  width: number;
  height: number;
}) => Promise<Buffer | null>;

export type OffscreenWebpageMetadataCapture = (input: {
  url: string;
}) => Promise<{
  png?: Buffer | null;
  pageTitle?: string;
  ogTitle?: string;
  description?: string;
  coverUrl?: string;
} | null>;

export interface OnlineMediaServiceOptions {
  fetchImpl: typeof globalThis.fetch;
  /** Optional raw Node/proxied fetch that preserves Referer/Origin headers & Web ReadableStream compatibility. */
  rawFetchImpl?: typeof globalThis.fetch;
  /** Optional direct fetch used only as fallback when system proxy triggers domestic WAF 412/403 (e.g. Bilibili). */
  directFetchImpl?: typeof globalThis.fetch;
  isSystemProxyMode?: () => boolean;
  captureWebpageScreenshot?: OffscreenWebpageCapture;
  captureWebpageMetadata?: OffscreenWebpageMetadataCapture;
  onError?: (scope: string, error: unknown) => void;
}

function normalizeHttpImageProtocol(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) {
    // Prefer https for known CDN assets; upgrade safely.
    return `https://${trimmed.slice(7)}`;
  }
  return validateOnlineHttpUrl(trimmed) ?? undefined;
}

async function readTextCapped(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const next = await reader.read();
      if (next.done) break;
      const slice = total + next.value.byteLength > maxBytes
        ? next.value.subarray(0, maxBytes - total)
        : next.value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBytesCapped(response: Response, maxBytes: number): Promise<Buffer | null> {
  if (!response.body) {
    const ab = await response.arrayBuffer();
    return ab.byteLength <= maxBytes ? Buffer.from(ab) : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function detectImageMime(bytes: Buffer, contentTypeHeader: string | null): string | null {
  const header = (contentTypeHeader ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (bytes.length >= 6 && bytes.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif';
  }
  if (header.startsWith('image/') && !header.includes('svg')) {
    return header;
  }
  return null;
}

function extensionForVideoDownload(url: string, contentType: string | null, preferredKind?: OnlineVideoStreamKind): '.mp4' | '.webm' | '.m4v' {
  const mime = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'video/webm') return '.webm';
  if (mime === 'video/x-m4v') return '.m4v';
  if (mime === 'video/mp4') return '.mp4';
  const kind = inferDirectVideoStreamKind(url);
  if (kind === 'webm') return '.webm';
  if (kind === 'm4v') return '.m4v';
  if (preferredKind === 'webm') return '.webm';
  if (preferredKind === 'm4v') return '.m4v';
  return '.mp4';
}

/**
 * Resolves metadata, covers, and playable streams for online webpages and online videos.
 * All outbound requests go through Main's injected `fetchImpl` (`NetworkService.fetch`)
 * so user proxy settings apply consistently.
 */
export class OnlineMediaService {
  readonly #fetch: typeof globalThis.fetch;
  readonly #rawFetch: typeof globalThis.fetch;
  readonly #directFetch?: typeof globalThis.fetch;
  readonly #isSystemProxyMode?: () => boolean;
  readonly #captureScreenshot?: OffscreenWebpageCapture;
  readonly #captureMetadata?: OffscreenWebpageMetadataCapture;
  readonly #onError?: (scope: string, error: unknown) => void;
  #biliCookieHeader?: string;
  #biliCookiePending?: Promise<string | undefined>;
  readonly #offscreenScreenshotCache = new Map<string, { png: Buffer; expiresAt: number }>();

  constructor(options: OnlineMediaServiceOptions) {
    this.#fetch = options.fetchImpl;
    this.#rawFetch = options.rawFetchImpl ?? options.fetchImpl;
    this.#directFetch = options.directFetchImpl;
    this.#isSystemProxyMode = options.isSystemProxyMode;
    this.#captureScreenshot = options.captureWebpageScreenshot;
    this.#captureMetadata = options.captureWebpageMetadata;
    this.#onError = options.onError;
  }

  #cacheOffscreenPng(url: string, png: Buffer | null | undefined): void {
    if (!png || png.byteLength === 0) return;
    if (this.#offscreenScreenshotCache.size >= 16) {
      const oldestKey = this.#offscreenScreenshotCache.keys().next().value;
      if (oldestKey) this.#offscreenScreenshotCache.delete(oldestKey);
    }
    this.#offscreenScreenshotCache.set(url, {
      png,
      expiresAt: Date.now() + 30_000,
    });
  }

  #consumeCachedOffscreenPng(url: string): Buffer | undefined {
    const entry = this.#offscreenScreenshotCache.get(url);
    if (!entry) return undefined;
    this.#offscreenScreenshotCache.delete(url);
    return entry.expiresAt >= Date.now() ? entry.png : undefined;
  }

  async #fetchResilient(url: string, init: RequestInit = {}, timeoutMs = RESOLVE_TIMEOUT_MS): Promise<Response> {
    const candidates: Array<typeof globalThis.fetch> = [this.#fetch];
    if (this.#rawFetch !== this.#fetch) candidates.push(this.#rawFetch);
    let lastError: unknown;
    let lastResponse: Response | undefined;
    for (const fetcher of candidates) {
      try {
        const res = await fetcher(url, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok || res.status === 404) {
          return res;
        }
        if (lastResponse) await lastResponse.body?.cancel().catch(() => undefined);
        lastResponse = res;
      } catch (error) {
        lastError = error;
      }
    }
    if (lastResponse) return lastResponse;
    throw lastError instanceof Error ? lastError : new Error('Network request failed.');
  }

  async #hydrateFromOffscreenBrowser(url: string): Promise<{
    title?: string;
    description?: string;
    coverUrl?: string;
  }> {
    if (!this.#captureMetadata) return {};
    const browserMeta = await this.#captureMetadata({ url }).catch(() => null);
    if (!browserMeta) return {};
    this.#cacheOffscreenPng(url, browserMeta.png);
    const renderedTitle = [browserMeta.pageTitle, browserMeta.ogTitle]
      .map((item) => item?.trim())
      .find((item) => item && !isUnusableOnlinePageTitle(item));
    return {
      ...(renderedTitle ? { title: renderedTitle } : {}),
      ...(browserMeta.description ? { description: browserMeta.description } : {}),
      ...(browserMeta.coverUrl ? { coverUrl: validateOnlineHttpUrl(browserMeta.coverUrl) ?? undefined } : {}),
    };
  }

  #canBypassSystemProxy(): boolean {
    if (!this.#directFetch) return false;
    return this.#isSystemProxyMode ? this.#isSystemProxyMode() : true;
  }

  async #ensureBilibiliCookieHeader(): Promise<string | undefined> {
    if (this.#biliCookieHeader) return this.#biliCookieHeader;
    if (this.#biliCookiePending) return this.#biliCookiePending;

    this.#biliCookiePending = (async () => {
      const fetchers = this.#canBypassSystemProxy() && this.#directFetch
        ? [this.#rawFetch, this.#directFetch]
        : [this.#rawFetch];
      for (const fetcher of fetchers) {
        try {
          const res = await fetcher('https://api.bilibili.com/x/frontend/finger/spi', {
            headers: {
              'User-Agent': DEFAULT_USER_AGENT,
              Accept: 'application/json, text/plain, */*',
              'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
              Referer: BILIBILI_REFERER,
              Origin: BILIBILI_ORIGIN,
            },
            signal: AbortSignal.timeout(5_000),
          });
          if (!res.ok) continue;
          const payload = (await res.json()) as {
            code?: number;
            data?: { b_3?: string; b_4?: string };
          };
          if (payload.code === 0 && payload.data?.b_3) {
            const parts = [`buvid3=${payload.data.b_3}`];
            if (payload.data.b_4) parts.push(`buvid4=${payload.data.b_4}`);
            this.#biliCookieHeader = parts.join('; ');
            return this.#biliCookieHeader;
          }
        } catch {
          // Non-fatal: requests can still proceed with or without buvid3.
        }
      }
      return undefined;
    })().finally(() => {
      this.#biliCookiePending = undefined;
    });

    return this.#biliCookiePending;
  }

  async #fetchBilibili(url: string | URL | Request, init: RequestInit = {}, timeoutMs = RESOLVE_TIMEOUT_MS): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has('User-Agent')) headers.set('User-Agent', DEFAULT_USER_AGENT);
    if (!headers.has('Accept-Language')) headers.set('Accept-Language', DEFAULT_ACCEPT_LANGUAGE);
    if (!headers.has('Referer')) headers.set('Referer', BILIBILI_REFERER);
    if (!headers.has('Origin')) headers.set('Origin', BILIBILI_ORIGIN);
    if (!headers.has('Cookie')) {
      const cookie = this.#biliCookieHeader ?? await this.#ensureBilibiliCookieHeader();
      if (cookie) headers.set('Cookie', cookie);
    }

    const canBypass = this.#canBypassSystemProxy() && Boolean(this.#directFetch);
    const proxyTimeoutMs = canBypass ? Math.min(timeoutMs, 4_000) : timeoutMs;
    const buildAttemptInit = (attemptTimeoutMs: number): RequestInit => ({
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(attemptTimeoutMs),
    });

    try {
      const response = await this.#rawFetch(url, {
        ...init,
        headers,
        signal: init.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(proxyTimeoutMs)])
          : AbortSignal.timeout(proxyTimeoutMs),
      });
      if ((response.status === 412 || response.status === 403) && canBypass && this.#directFetch) {
        await response.body?.cancel().catch(() => undefined);
        return await this.#directFetch(url, buildAttemptInit(timeoutMs));
      }
      return response;
    } catch (error) {
      if (canBypass && this.#directFetch && !init.signal?.aborted) {
        return await this.#directFetch(url, buildAttemptInit(timeoutMs));
      }
      throw error;
    }
  }

  async resolveUrl(request: Pick<OnlineMediaResolveRequest, 'url' | 'preferredKind'>): Promise<OnlineMediaResolveResponse['result']> {
    let classified = classifyOnlineUrl(request.url, request.preferredKind);
    if (!classified) {
      return { ok: false, errorCode: 'ONLINE_INVALID_URL', reason: 'Unsupported or malformed URL.' };
    }

    if (classified.provider === 'bilibili' && !classified.videoId) {
      try {
        const expandedRes = await this.#fetchBilibili(classified.normalizedUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: {
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
        });
        const finalUrl = expandedRes.url ? validateOnlineHttpUrl(expandedRes.url) : null;
        await expandedRes.body?.cancel().catch(() => undefined);
        if (finalUrl) {
          const reclassified = classifyOnlineUrl(finalUrl, request.preferredKind);
          if (reclassified) {
            classified = reclassified;
          }
        }
      } catch {
        // Keep original b23.tv classification cleanly when expansion fails.
      }
    }

    let kind: OnlineAssetKind = classified.kind;
    let url = classified.normalizedUrl;
    let title = classified.suggestedTitle;
    let site = classified.site;
    const provider: OnlineAssetProvider = classified.provider;
    let description: string | undefined;
    let coverUrl = classified.fallbackCoverUrl;
    let faviconUrl: string | undefined;
    let streamUrl = classified.streamUrl;
    let streamKind = classified.streamKind;
    let streamExpiresAt: string | undefined;
    let embedUrl = classified.embedUrl;
    let durationMs: number | null | undefined;
    let width: number | null | undefined;
    let height: number | null | undefined;

    try {
      if (provider === 'direct' && streamUrl) {
        try {
          const head = await this.#fetch(streamUrl, {
            method: 'HEAD',
            redirect: 'follow',
            headers: { 'User-Agent': DEFAULT_USER_AGENT },
            signal: AbortSignal.timeout(8_000),
          });
          if (head.url) {
            const safeFinal = validateOnlineHttpUrl(head.url);
            if (safeFinal) url = safeFinal;
          }
        } catch {
          // Direct links still save even if HEAD fails or is disallowed.
        }
      } else if (provider === 'bilibili' && classified.videoId) {
        const bili = await this.#resolveBilibili(classified.videoId, classified.normalizedUrl);
        if (bili.title) title = bili.title;
        if (bili.description) description = bili.description;
        if (bili.coverUrl) coverUrl = bili.coverUrl;
        if (bili.embedUrl) embedUrl = bili.embedUrl;
        if (bili.streamUrl) {
          streamUrl = bili.streamUrl;
          streamKind = 'mp4';
          streamExpiresAt = new Date(Date.now() + 90 * 60_000).toISOString();
        }
        if (bili.durationMs !== undefined) durationMs = bili.durationMs;
        if (bili.width) width = bili.width;
        if (bili.height) height = bili.height;
      } else if (provider === 'youtube' && classified.videoId) {
        const yt = await this.#resolveYouTube(classified.normalizedUrl, classified.videoId);
        if (yt.title) title = yt.title;
        if (yt.coverUrl) coverUrl = yt.coverUrl;
        if (yt.width) width = yt.width;
        if (yt.height) height = yt.height;
        if (yt.durationMs !== undefined) durationMs = yt.durationMs;
      } else if (provider === 'vimeo' && classified.videoId) {
        const vimeo = await this.#resolveOEmbed(
          `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(classified.normalizedUrl)}`,
        );
        if (vimeo.title) title = vimeo.title;
        if (vimeo.coverUrl) coverUrl = vimeo.coverUrl;
        if (vimeo.durationMs !== undefined) durationMs = vimeo.durationMs;
        if (vimeo.width) width = vimeo.width;
        if (vimeo.height) height = vimeo.height;
      } else if (provider === 'tiktok') {
        const tt = await this.#resolveOEmbed(
          `https://www.tiktok.com/oembed?url=${encodeURIComponent(classified.normalizedUrl)}`,
          'TikTok',
        );
        if (tt.title) title = tt.title;
        if (tt.coverUrl) coverUrl = tt.coverUrl;
        if (tt.width) width = tt.width;
        if (tt.height) height = tt.height;
        if (tt.embedUrl && !embedUrl) embedUrl = tt.embedUrl;
        if (isUnusableOnlinePageTitle(title)) {
          const hydrated = await this.#hydrateFromOffscreenBrowser(classified.normalizedUrl);
          if (hydrated.title) title = hydrated.title;
          if (!coverUrl && hydrated.coverUrl) coverUrl = hydrated.coverUrl;
        }
      } else if (provider === 'dailymotion' && classified.videoId) {
        const dm = await this.#resolveOEmbed(
          `https://www.dailymotion.com/services/oembed?url=${encodeURIComponent(classified.normalizedUrl)}`,
        );
        if (dm.title) title = dm.title;
        if (dm.coverUrl) coverUrl = dm.coverUrl;
        if (dm.durationMs !== undefined) durationMs = dm.durationMs;
        if (dm.width) width = dm.width;
        if (dm.height) height = dm.height;
      } else if (provider === 'sketchfab') {
        const sf = await this.#resolveOEmbed(
          `https://sketchfab.com/oembed?url=${encodeURIComponent(classified.normalizedUrl)}`,
        );
        if (sf.title) title = sf.title;
        if (sf.coverUrl) coverUrl = sf.coverUrl;
        if (sf.width) width = sf.width;
        if (sf.height) height = sf.height;
      } else if (provider === 'x') {
        const xPost = await this.#resolveX(classified.normalizedUrl);
        if (xPost.title) title = xPost.title;
        if (xPost.description) description = xPost.description;
        if (xPost.coverUrl) coverUrl = xPost.coverUrl;
        if (xPost.width) width = xPost.width;
        if (xPost.height) height = xPost.height;
        if (xPost.durationMs !== undefined) durationMs = xPost.durationMs;
        if (xPost.streamUrl) {
          streamUrl = xPost.streamUrl;
          streamKind = 'mp4';
          if (request.preferredKind === undefined) kind = 'video';
        }
      } else if (provider === 'weibo') {
        const wb = await this.#resolveWeibo(classified.normalizedUrl, classified.videoId);
        if (wb.title) title = wb.title;
        if (wb.description) description = wb.description;
        if (wb.coverUrl) coverUrl = wb.coverUrl;
        if (wb.streamUrl) {
          streamUrl = wb.streamUrl;
          streamKind = 'mp4';
          if (request.preferredKind === undefined) kind = 'video';
        }
      } else if (provider === 'artstation') {
        const art = await this.#resolveArtStation(classified.normalizedUrl, classified.videoId);
        if (art.title) title = art.title;
        if (art.description) description = art.description;
        if (art.coverUrl) coverUrl = art.coverUrl;
      } else {
        const page = await this.#resolveGenericPage(classified.normalizedUrl);
        if (page.finalUrl) {
          url = page.finalUrl;
          const reclassified = classifyOnlineUrl(page.finalUrl, request.preferredKind);
          if (reclassified) site = reclassified.site;
        }
        const candidateTitle = [page.pageTitle, page.title]
          .map((item) => item?.trim())
          .find((item) => item && !isUnusableOnlinePageTitle(item));
        if (candidateTitle) {
          title = candidateTitle;
        }
        if (page.description) description = page.description;
        if (page.coverUrl) coverUrl = page.coverUrl;
        if (page.faviconUrl) faviconUrl = page.faviconUrl;
        if (kind === 'video' && page.videoUrl) {
          streamUrl = page.videoUrl;
          streamKind = inferDirectVideoStreamKind(page.videoUrl) ?? 'mp4';
        }

        if (!candidateTitle) {
          const hydrated = await this.#hydrateFromOffscreenBrowser(url);
          if (hydrated.title) title = hydrated.title;
          if (!description && hydrated.description) description = hydrated.description;
          if (!coverUrl && hydrated.coverUrl) coverUrl = hydrated.coverUrl;
        }
      }
    } catch (error) {
      this.#onError?.('online-media.resolve', error);
    }

    return {
      ok: true,
      kind,
      url,
      title: title.slice(0, 512) || site,
      site,
      provider,
      ...(description ? { description } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(faviconUrl ? { faviconUrl } : {}),
      ...(streamUrl ? { streamUrl } : {}),
      ...(streamKind ? { streamKind } : {}),
      ...(streamExpiresAt ? { streamExpiresAt } : {}),
      ...(embedUrl ? { embedUrl } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    };
  }

  async #resolveBilibili(videoId: string, pageUrl?: string): Promise<{
    title?: string;
    description?: string;
    coverUrl?: string;
    embedUrl?: string;
    streamUrl?: string;
    durationMs?: number;
    width?: number;
    height?: number;
  }> {
    const query = videoId.startsWith('av')
      ? `aid=${encodeURIComponent(videoId.slice(2))}`
      : `bvid=${encodeURIComponent(videoId)}`;
    const htmlPageTarget =
      pageUrl && !pageUrl.includes('player.bilibili.com')
        ? pageUrl
        : `https://www.bilibili.com/video/${encodeURIComponent(videoId)}/`;
    const requestedPart = (() => {
      try {
        if (!pageUrl) return 1;
        const p = Number(new URL(pageUrl).searchParams.get('p') ?? '1');
        return Number.isInteger(p) && p >= 1 ? p : 1;
      } catch {
        return 1;
      }
    })();

    const [apiResult, htmlMeta] = await Promise.all([
      (async () => {
        try {
          const viewRes = await this.#fetchBilibili(
            `https://api.bilibili.com/x/web-interface/view?${query}`,
            {
              headers: {
                Accept: 'application/json, text/plain, */*',
                Referer: BILIBILI_REFERER,
                Origin: BILIBILI_ORIGIN,
              },
            },
          );
          if (!viewRes.ok) return null;
          const payload = (await viewRes.json()) as {
            code?: number;
            data?: {
              bvid?: string;
              aid?: number;
              cid?: number;
              title?: string;
              desc?: string;
              pic?: string;
              duration?: number;
              dimension?: { width?: number; height?: number };
              pages?: Array<{
                cid?: number;
                page?: number;
                part?: string;
                duration?: number;
                dimension?: { width?: number; height?: number };
              }>;
            };
          };
          return payload.code === 0 && payload.data ? payload.data : null;
        } catch {
          return null;
        }
      })(),
      this.#resolveGenericPage(
        htmlPageTarget,
        (target, reqInit) => {
          const nextInit: RequestInit = { ...reqInit };
          delete nextInit.signal;
          return this.#fetchBilibili(target, nextInit);
        },
      ).catch(() => null),
    ]);

    const data = apiResult;
    const htmlPageTitle = htmlMeta?.pageTitle?.trim();
    const isBiliPlaceholderTitle = (value: string | undefined): boolean =>
      !value || /^(?:出错|视频去哪|页面不存在|哔哩哔哩\s*\()/u.test(value);
    const preferredTitle =
      (!isBiliPlaceholderTitle(htmlPageTitle) ? htmlPageTitle : undefined)
      ?? (data?.title?.trim() ? data.title.trim() : undefined)
      ?? (!isBiliPlaceholderTitle(htmlMeta?.title) ? htmlMeta?.title?.trim() : undefined);

    if (!data) {
      const bvid = videoId.startsWith('BV') ? videoId : undefined;
      const pSuffix = requestedPart > 1 ? `&p=${requestedPart}` : '';
      return {
        ...(preferredTitle ? { title: preferredTitle } : {}),
        ...(htmlMeta?.description ? { description: htmlMeta.description } : {}),
        ...(htmlMeta?.coverUrl ? { coverUrl: htmlMeta.coverUrl } : {}),
        ...(bvid
          ? { embedUrl: `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}${pSuffix}&high_quality=1&autoplay=0` }
          : {}),
      };
    }

    const matchedPart = requestedPart > 1
      ? data.pages?.find((item) => item.page === requestedPart)
      : data.pages?.[0];
    const bvid = data.bvid ?? (videoId.startsWith('BV') ? videoId : undefined);
    const aid = data.aid ?? (videoId.startsWith('av') ? Number(videoId.slice(2)) : undefined);
    const cid = matchedPart?.cid ?? data.cid;
    const coverUrl = normalizeHttpImageProtocol(data.pic) ?? htmlMeta?.coverUrl;
    const partParam = requestedPart > 1 ? `&p=${requestedPart}` : '';
    const embedUrl = bvid && cid
      ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}&cid=${cid}${partParam}&high_quality=1&autoplay=0`
      : bvid
        ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvid)}${partParam}&high_quality=1&autoplay=0`
        : aid && cid
          ? `https://player.bilibili.com/player.html?aid=${encodeURIComponent(String(aid))}&cid=${cid}${partParam}&high_quality=1&autoplay=0`
          : undefined;

    const refererForVideo = bvid
      ? `https://www.bilibili.com/video/${bvid}`
      : htmlPageTarget;
    let streamUrl: string | undefined;
    if ((bvid || aid) && cid) {
      const idQuery = bvid
        ? `bvid=${encodeURIComponent(bvid)}`
        : `avid=${encodeURIComponent(String(aid))}`;
      const playQueries = [
        `https://api.bilibili.com/x/player/playurl?${idQuery}&cid=${cid}&qn=80&fnval=1&platform=html5&high_quality=1`,
        `https://api.bilibili.com/x/player/playurl?${idQuery}&cid=${cid}&qn=64&fnval=1&high_quality=1`,
      ];
      for (const playUrlEndpoint of playQueries) {
        try {
          const playRes = await this.#fetchBilibili(playUrlEndpoint, {
            headers: {
              Accept: 'application/json, text/plain, */*',
              Referer: refererForVideo,
              Origin: BILIBILI_ORIGIN,
            },
          }, 8_000);
          if (!playRes.ok) continue;
          const playJson = (await playRes.json()) as {
            code?: number;
            data?: { durl?: Array<{ url?: string }> };
          };
          const candidate = playJson.data?.durl?.[0]?.url;
          if (candidate) {
            streamUrl = validateOnlineHttpUrl(candidate) ?? undefined;
            if (streamUrl) break;
          }
        } catch {
          // Try next format or keep embedUrl fallback cleanly.
        }
      }
    }

    const partDurationSec = matchedPart?.duration ?? data.duration;
    const dimWidth = matchedPart?.dimension?.width ?? data.dimension?.width;
    const dimHeight = matchedPart?.dimension?.height ?? data.dimension?.height;

    return {
      ...(preferredTitle ? { title: preferredTitle } : {}),
      ...(data.desc ? { description: data.desc.trim().slice(0, 4000) } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(embedUrl ? { embedUrl } : {}),
      ...(streamUrl ? { streamUrl } : {}),
      ...(typeof partDurationSec === 'number' && partDurationSec > 0
        ? { durationMs: Math.round(partDurationSec * 1000) }
        : {}),
      ...(dimWidth && dimWidth > 0 ? { width: dimWidth } : {}),
      ...(dimHeight && dimHeight > 0 ? { height: dimHeight } : {}),
    };
  }

  async #resolveYouTube(url: string, videoId: string): Promise<{
    title?: string;
    coverUrl?: string;
    durationMs?: number;
    width?: number;
    height?: number;
  }> {
    let title: string | undefined;
    let coverUrl: string | undefined = videoId
      ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
      : undefined;
    let width: number | undefined;
    let height: number | undefined;
    try {
      const oembedRes = await this.#rawFetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
        {
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
        },
      );
      if (oembedRes.ok) {
        const json = (await oembedRes.json()) as {
          title?: string;
          thumbnail_url?: string;
          thumbnail_width?: number;
          thumbnail_height?: number;
        };
        if (json.title?.trim()) title = `${json.title.trim()} - YouTube`;
        if (json.thumbnail_url) {
          coverUrl = validateOnlineHttpUrl(json.thumbnail_url) ?? undefined;
        }
        if (typeof json.thumbnail_width === 'number' && json.thumbnail_width > 0) {
          width = json.thumbnail_width;
        }
        if (typeof json.thumbnail_height === 'number' && json.thumbnail_height > 0) {
          height = json.thumbnail_height;
        }
      }
    } catch {
      // Fallback to watch page metadata below.
    }

    const isYouTubePlaceholder = (value: string | undefined): boolean =>
      !value || /^(?:-\s*)?YouTube$/iu.test(value.trim());

    let durationMs: number | undefined;
    try {
      const htmlRes = await this.#rawFetch(url, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (htmlRes.ok) {
        const html = await readTextCapped(htmlRes, MAX_YOUTUBE_HTML_BYTES);
        const meta = extractHtmlMetadata(html, url);
        if (!isYouTubePlaceholder(meta.pageTitle)) {
          title = meta.pageTitle!.trim();
        } else if (!title && !isYouTubePlaceholder(meta.title)) {
          title = meta.title!.trim();
        }
        coverUrl ??= meta.coverUrl;
        const lengthMatch = /"lengthSeconds":"(\d+)"/u.exec(html);
        const approxMatch = !lengthMatch ? /"approxDurationMs":"(\d+)"/u.exec(html) : null;
        const isoMatch = !lengthMatch && !approxMatch
          ? /<meta\b[^>]*\bitemprop=["']duration["'][^>]*\bcontent=["']PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?["']/iu.exec(html)
          : null;
        if (lengthMatch?.[1]) {
          const secs = Number(lengthMatch[1]);
          if (Number.isFinite(secs) && secs > 0) durationMs = secs * 1000;
        } else if (approxMatch?.[1]) {
          const ms = Number(approxMatch[1]);
          if (Number.isFinite(ms) && ms > 0) durationMs = ms;
        } else if (isoMatch) {
          const h = Number(isoMatch[1] ?? 0);
          const m = Number(isoMatch[2] ?? 0);
          const s = Number(isoMatch[3] ?? 0);
          const total = (h * 3600 + m * 60 + s) * 1000;
          if (Number.isFinite(total) && total > 0) durationMs = total;
        }
      }
    } catch {
      // Optional enrichment failure stays non-fatal.
    }

    return {
      ...(title ? { title } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    };
  }

  async #resolveOEmbed(endpointUrl: string, siteSuffix?: string): Promise<{
    title?: string;
    coverUrl?: string;
    embedUrl?: string;
    durationMs?: number;
    width?: number;
    height?: number;
  }> {
    try {
      const res = await this.#fetchResilient(endpointUrl, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Accept: 'application/json, text/plain, */*',
        },
      });
      if (!res.ok) return {};
      const json = (await res.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
        duration?: number;
        width?: number | string;
        height?: number | string;
        html?: string;
      };
      const rawTitle = json.title?.trim();
      const author = json.author_name?.trim();
      const fullTitle = rawTitle
        ? (siteSuffix && !rawTitle.includes(siteSuffix)
          ? (author ? `${rawTitle} - ${author} - ${siteSuffix}` : `${rawTitle} - ${siteSuffix}`)
          : rawTitle)
        : undefined;
      const iframeSrcMatch = json.html ? /<iframe\b[^>]*\bsrc=["']([^"']+)["']/iu.exec(json.html) : null;
      const embedUrl = iframeSrcMatch?.[1] ? (validateOnlineHttpUrl(iframeSrcMatch[1]) ?? undefined) : undefined;
      const w = Number(json.width);
      const h = Number(json.height);
      return {
        ...(fullTitle && !isUnusableOnlinePageTitle(fullTitle) ? { title: fullTitle } : {}),
        ...(json.thumbnail_url ? { coverUrl: validateOnlineHttpUrl(json.thumbnail_url) ?? undefined } : {}),
        ...(embedUrl ? { embedUrl } : {}),
        ...(typeof json.duration === 'number' && json.duration > 0 ? { durationMs: Math.round(json.duration * 1000) } : {}),
        ...(Number.isFinite(w) && w > 0 ? { width: Math.round(w) } : {}),
        ...(Number.isFinite(h) && h > 0 ? { height: Math.round(h) } : {}),
      };
    } catch {
      return {};
    }
  }

  async #resolveX(url: string): Promise<{
    title?: string;
    description?: string;
    coverUrl?: string;
    streamUrl?: string;
    durationMs?: number;
    width?: number;
    height?: number;
  }> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return {};
    }
    const statusMatch = /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/iu.exec(parsed.pathname);
    if (statusMatch?.[1] && statusMatch?.[2]) {
      try {
        const fxRes = await this.#fetchResilient(
          `https://api.fxtwitter.com/${encodeURIComponent(statusMatch[1])}/status/${encodeURIComponent(statusMatch[2])}`,
          {
            headers: {
              'User-Agent': DEFAULT_USER_AGENT,
              Accept: 'application/json, text/plain, */*',
            },
          },
          8_000,
        );
        if (fxRes.ok) {
          const payload = (await fxRes.json()) as {
            code?: number;
            tweet?: {
              text?: string;
              author?: { name?: string; screen_name?: string };
              media?: {
                videos?: Array<{ url?: string; thumbnail_url?: string; width?: number; height?: number; duration?: number }>;
                photos?: Array<{ url?: string; width?: number; height?: number }>;
              };
            };
          };
          const tweet = payload.tweet;
          if (tweet) {
            const screen = tweet.author?.screen_name?.trim() || statusMatch[1];
            const cleanText = (tweet.text ?? '').replace(/\s+/gu, ' ').trim();
            const snippet = cleanText.slice(0, 80);
            const title = snippet
              ? `@${screen}: ${snippet} - X`
              : `${tweet.author?.name?.trim() || screen} (@${screen}) - X`;
            const video = tweet.media?.videos?.[0];
            const photo = tweet.media?.photos?.[0];
            const coverUrl = normalizeHttpImageProtocol(video?.thumbnail_url ?? photo?.url);
            const streamUrl = video?.url ? (validateOnlineHttpUrl(video.url) ?? undefined) : undefined;
            const w = video?.width ?? photo?.width;
            const h = video?.height ?? photo?.height;
            return {
              title,
              ...(cleanText ? { description: tweet.text?.trim().slice(0, 4000) } : {}),
              ...(coverUrl ? { coverUrl } : {}),
              ...(streamUrl ? { streamUrl } : {}),
              ...(typeof video?.duration === 'number' && video.duration > 0
                ? { durationMs: Math.round(video.duration * 1000) }
                : {}),
              ...(w && w > 0 ? { width: w } : {}),
              ...(h && h > 0 ? { height: h } : {}),
            };
          }
        }
      } catch {
        // Fallback to Twitter oEmbed / muted browser hydration below.
      }

      try {
        const canonicalX = `https://x.com/${encodeURIComponent(statusMatch[1])}/status/${encodeURIComponent(statusMatch[2])}`;
        const oeRes = await this.#fetchResilient(
          `https://publish.twitter.com/oembed?url=${encodeURIComponent(canonicalX)}`,
          { headers: { 'User-Agent': DEFAULT_USER_AGENT, Accept: 'application/json' } },
          6_000,
        );
        if (oeRes.ok) {
          const oe = (await oeRes.json()) as { author_name?: string; html?: string };
          const pMatch = oe.html ? /<p[^>]*>([\s\S]*?)<\/p>/iu.exec(oe.html) : null;
          const plain = pMatch?.[1]?.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
          const author = oe.author_name?.trim() || statusMatch[1];
          const title = plain ? `${author}: ${plain.slice(0, 80)} - X` : `${author} - X`;
          return {
            title,
            ...(plain ? { description: plain.slice(0, 4000) } : {}),
          };
        }
      } catch {
        // Fallback cleanly to muted browser hydration below.
      }
    }

    return this.#hydrateFromOffscreenBrowser(url);
  }

  async #resolveWeibo(url: string, statusId?: string): Promise<{
    title?: string;
    description?: string;
    coverUrl?: string;
    streamUrl?: string;
  }> {
    if (statusId) {
      const apiUrl = `https://m.weibo.cn/statuses/show?id=${encodeURIComponent(statusId)}`;
      const headers = {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
        Referer: 'https://m.weibo.cn/',
        'X-Requested-With': 'XMLHttpRequest',
      };
      const fetchers: Array<typeof globalThis.fetch> = [
        this.#rawFetch,
        ...(this.#canBypassSystemProxy() && this.#directFetch ? [this.#directFetch] : []),
      ];
      for (const fetcher of fetchers) {
        try {
          const res = await fetcher(apiUrl, { headers, signal: AbortSignal.timeout(5_000) });
          if (!res.ok) continue;
          const payload = (await res.json()) as {
            ok?: number;
            data?: {
              text?: string;
              user?: { screen_name?: string };
              pics?: Array<{ large?: { url?: string }; url?: string }>;
              page_info?: {
                page_pic?: { url?: string };
                media_info?: { stream_url_hd?: string; stream_url?: string };
              };
            };
          };
          const d = payload.data;
          if (d) {
            const plain = (d.text ?? '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
            const author = d.user?.screen_name?.trim();
            const title = plain
              ? `${author ? `@${author}: ` : ''}${plain.slice(0, 80)} - 微博`
              : (author ? `@${author} - 微博` : undefined);
            const coverRaw = d.pics?.[0]?.large?.url ?? d.pics?.[0]?.url ?? d.page_info?.page_pic?.url;
            const streamRaw = d.page_info?.media_info?.stream_url_hd ?? d.page_info?.media_info?.stream_url;
            if (title) {
              return {
                title,
                ...(plain ? { description: plain.slice(0, 4000) } : {}),
                ...(coverRaw ? { coverUrl: normalizeHttpImageProtocol(coverRaw) } : {}),
                ...(streamRaw ? { streamUrl: validateOnlineHttpUrl(streamRaw) ?? undefined } : {}),
              };
            }
          }
        } catch {
          // Try direct or fall back to offscreen browser hydration below.
        }
      }
    }
    return this.#hydrateFromOffscreenBrowser(url);
  }

  async #resolveArtStation(url: string, artworkId?: string): Promise<{
    title?: string;
    description?: string;
    coverUrl?: string;
  }> {
    if (artworkId) {
      try {
        const res = await this.#fetchResilient(
          `https://www.artstation.com/projects/${encodeURIComponent(artworkId)}.json`,
          {
            headers: {
              'User-Agent': DEFAULT_USER_AGENT,
              Accept: 'application/json, text/plain, */*',
              Referer: url,
            },
          },
          6_000,
        );
        const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
        if (res.ok && ctype.includes('json')) {
          const json = (await res.json()) as {
            title?: string;
            description?: string;
            cover_url?: string;
            user?: { full_name?: string; username?: string };
            assets?: Array<{ image_url?: string }>;
          };
          const artTitle = json.title?.trim();
          const author = json.user?.full_name?.trim() || json.user?.username?.trim();
          const title = artTitle
            ? (author ? `${artTitle} - ${author} - ArtStation` : `${artTitle} - ArtStation`)
            : undefined;
          const coverUrl = normalizeHttpImageProtocol(json.cover_url ?? json.assets?.[0]?.image_url);
          const desc = json.description?.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
          if (title && !isUnusableOnlinePageTitle(title)) {
            return {
              title,
              ...(desc ? { description: desc.slice(0, 4000) } : {}),
              ...(coverUrl ? { coverUrl } : {}),
            };
          }
        }
      } catch {
        // Cloudflare or network failure falls back to muted browser hydration below.
      }
    }
    return this.#hydrateFromOffscreenBrowser(url);
  }

  async #resolveGenericPage(
    url: string,
    fetcher?: typeof globalThis.fetch,
  ): Promise<{
    finalUrl?: string;
    title?: string;
    pageTitle?: string;
    description?: string;
    coverUrl?: string;
    faviconUrl?: string;
    videoUrl?: string;
  }> {
    const reqInit: RequestInit = {
      redirect: 'follow',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': DEFAULT_ACCEPT_LANGUAGE,
      },
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    };
    const res = fetcher
      ? await fetcher(url, reqInit)
      : await this.#fetchResilient(url, reqInit, RESOLVE_TIMEOUT_MS);
    const finalUrl = res.url ? (validateOnlineHttpUrl(res.url) ?? url) : url;
    const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!res.ok || (ctype && !ctype.includes('html') && !ctype.includes('xml') && !ctype.includes('text/'))) {
      return { finalUrl };
    }
    const html = await readTextCapped(res, MAX_HTML_BYTES);
    return {
      finalUrl,
      ...extractHtmlMetadata(html, finalUrl),
    };
  }

  async captureThumbnail(
    request: Pick<OnlineMediaThumbnailRequest, 'descriptor'>,
  ): Promise<OnlineMediaThumbnailResponse['result']> {
    const descriptor: OnlineAssetDescriptor = request.descriptor;
    const targetCoverUrl = normalizeHttpImageProtocol(descriptor.coverUrl);

    // 1) Try coverUrl directly first (OG image / platform cover), sending real Referer via rawFetch.
    if (targetCoverUrl) {
      const coverReferer = descriptor.provider === 'bilibili' ? BILIBILI_REFERER : descriptor.url;
      const originHeader = (() => {
        try {
          return new URL(coverReferer).origin;
        } catch {
          return undefined;
        }
      })();
      const fetchers: Array<typeof globalThis.fetch> = [];
      for (const candidate of [
        this.#rawFetch,
        this.#fetch,
        ...(this.#canBypassSystemProxy() && this.#directFetch ? [this.#directFetch] : []),
      ]) {
        if (!fetchers.includes(candidate)) fetchers.push(candidate);
      }
      for (const fetcher of fetchers) {
        try {
          const res = await fetcher(targetCoverUrl, {
            redirect: 'follow',
            headers: {
              'User-Agent': DEFAULT_USER_AGENT,
              Referer: coverReferer,
              ...(originHeader ? { Origin: originHeader } : {}),
            },
            signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
          });
          if (res.ok) {
            const bytes = await readBytesCapped(res, MAX_COVER_IMAGE_BYTES);
            if (bytes && bytes.length > 0) {
              const mime = detectImageMime(bytes, res.headers.get('content-type'));
              if (mime) {
                return {
                  status: 'ready',
                  imageBytes: new Uint8Array(bytes),
                  mimeType: mime,
                };
              }
            }
          }
        } catch {
          // Try next fetch path or fall through cleanly.
        }
      }
    }

    // 2) For webpages (or missing cover on page), reuse recent hydrated offscreen PNG or capture freshly.
    if (descriptor.kind === 'webpage') {
      const cachedPng = this.#consumeCachedOffscreenPng(descriptor.url);
      if (cachedPng && cachedPng.byteLength > 0) {
        return {
          status: 'ready',
          imageBytes: new Uint8Array(cachedPng),
          mimeType: 'image/png',
          width: 1280,
          height: 800,
        };
      }
      if (this.#captureScreenshot) {
        try {
          const png = await this.#captureScreenshot({
            url: descriptor.url,
            width: 1280,
            height: 800,
          });
          if (png && png.length > 0) {
            return {
              status: 'ready',
              imageBytes: new Uint8Array(png),
              mimeType: 'image/png',
              width: 1280,
              height: 800,
            };
          }
        } catch (error) {
          this.#onError?.('online-media.screenshot', error);
        }
      }
    }

    return { status: 'fallback', reason: 'Remote cover unavailable; using local placeholder.' };
  }

  async downloadVideoToStaging(
    request: Omit<OnlineMediaDownloadVideoRequest, 'type' | 'requestId'>,
  ): Promise<OnlineMediaDownloadVideoResponse['result']> {
    let targetStreamUrl = request.streamUrl;
    let streamKind = request.streamKind;
    let pageReferer = request.url;

    const refreshStream = async () => {
      const refreshed = await this.resolveUrl({ url: request.url, preferredKind: 'video' });
      if (refreshed.ok) {
        pageReferer = refreshed.url;
        if (refreshed.streamUrl) {
          targetStreamUrl = refreshed.streamUrl;
          streamKind = refreshed.streamKind;
          return true;
        }
      }
      return false;
    };

    if (!targetStreamUrl || streamKind === 'hls') {
      await refreshStream();
    }

    if (!targetStreamUrl) {
      return {
        ok: false,
        errorCode: 'ONLINE_VIDEO_STREAM_UNAVAILABLE',
        reason: 'This video platform only allows embedded playback without a direct downloadable video stream.',
      };
    }

    const resolveHls = (candidateUrl: string, kind: OnlineVideoStreamKind | undefined): boolean =>
      kind === 'hls' || inferDirectVideoStreamKind(candidateUrl) === 'hls';

    if (resolveHls(targetStreamUrl, streamKind)) {
      return {
        ok: false,
        errorCode: 'ONLINE_VIDEO_HLS_REQUIRES_WORKER_FFMPEG',
        reason: targetStreamUrl,
      };
    }

    const fetchVideoStream = async (streamTarget: string, refererUrl: string): Promise<Response> => {
      const originHeader = (() => {
        try {
          return new URL(refererUrl).origin;
        } catch {
          return undefined;
        }
      })();
      const init: RequestInit = {
        redirect: 'follow',
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: refererUrl,
          ...(originHeader ? { Origin: originHeader } : {}),
        },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      };
      try {
        const res = await this.#rawFetch(streamTarget, init);
        if (
          (res.status === 403 || res.status === 412)
          && request.provider === 'bilibili'
          && this.#canBypassSystemProxy()
          && this.#directFetch
        ) {
          await res.body?.cancel().catch(() => undefined);
          return await this.#directFetch(streamTarget, init);
        }
        return res;
      } catch (error) {
        if (request.provider === 'bilibili' && this.#canBypassSystemProxy() && this.#directFetch) {
          return await this.#directFetch(streamTarget, init);
        }
        throw error;
      }
    };

    const tempPath = `${request.destinationPath}.part`;
    await mkdir(path.dirname(request.destinationPath), { recursive: true });
    try {
      let response = await fetchVideoStream(targetStreamUrl, pageReferer);
      if ((!response.ok || !response.body) && (response.status === 403 || response.status === 410 || response.status === 404)) {
        const refreshedOk = await refreshStream();
        if (refreshedOk && targetStreamUrl) {
          if (resolveHls(targetStreamUrl, streamKind as OnlineVideoStreamKind | undefined)) {
            return {
              ok: false,
              errorCode: 'ONLINE_VIDEO_HLS_REQUIRES_WORKER_FFMPEG',
              reason: targetStreamUrl,
            };
          }
          response = await fetchVideoStream(targetStreamUrl, pageReferer);
        }
      }
      if (!response.ok || !response.body) {
        return {
          ok: false,
          errorCode: 'ONLINE_VIDEO_DOWNLOAD_FAILED',
          reason: `Video download returned HTTP ${response.status}.`,
        };
      }

      const contentType = response.headers.get('content-type') ?? 'video/mp4';
      const declaredLengthHeader = response.headers.get('content-length');
      const declaredLength = declaredLengthHeader ? Number(declaredLengthHeader) : 0;
      if (Number.isFinite(declaredLength) && declaredLength > MAX_VIDEO_DOWNLOAD_BYTES) {
        return {
          ok: false,
          errorCode: 'ONLINE_VIDEO_TOO_LARGE',
          reason: 'Remote video exceeds maximum download limit (2 GiB).',
        };
      }

      const reader = response.body.getReader();
      const out = createWriteStream(tempPath);
      let bytesWritten = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          bytesWritten += value.byteLength;
          if (bytesWritten > MAX_VIDEO_DOWNLOAD_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new Error('Remote video download exceeded 2 GiB limit.');
          }
          if (!out.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                out.off('error', onErr);
                resolve();
              };
              const onErr = (err: Error) => {
                out.off('drain', onDrain);
                reject(err);
              };
              out.once('drain', onDrain);
              out.once('error', onErr);
            });
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.end(() => resolve());
          out.once('error', reject);
        });
      } catch (streamError) {
        out.destroy();
        await reader.cancel().catch(() => undefined);
        throw streamError;
      }

      const extension = extensionForVideoDownload(response.url || targetStreamUrl, contentType, streamKind);
      await rename(tempPath, request.destinationPath);
      const info = await stat(request.destinationPath);
      return {
        ok: true,
        filePath: request.destinationPath,
        extension,
        contentType: contentType.split(';')[0]?.trim() || 'video/mp4',
        byteSize: info.size,
      };
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      await rm(request.destinationPath, { force: true }).catch(() => undefined);
      return {
        ok: false,
        errorCode: 'ONLINE_VIDEO_DOWNLOAD_FAILED',
        reason: error instanceof Error ? error.message : 'Failed to download remote video.',
      };
    }
  }
}
