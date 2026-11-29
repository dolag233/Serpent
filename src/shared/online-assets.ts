import { z } from 'zod';

import {
  ONLINE_VIDEO_EXTENSIONS,
  ONLINE_WEBPAGE_EXTENSIONS,
} from './media-formats';

export const ONLINE_ASSET_KINDS = ['webpage', 'video'] as const;
export type OnlineAssetKind = (typeof ONLINE_ASSET_KINDS)[number];

export const ONLINE_ASSET_PROVIDERS = [
  'direct',
  'bilibili',
  'youtube',
  'vimeo',
  'x',
  'weibo',
  'artstation',
  'tiktok',
  'dailymotion',
  'acfun',
  'pixiv',
  'xiaohongshu',
  'pinterest',
  'behance',
  'dribbble',
  'zcool',
  'huaban',
  'sketchfab',
  'generic',
] as const;
export type OnlineAssetProvider = (typeof ONLINE_ASSET_PROVIDERS)[number];

export const ONLINE_VIDEO_STREAM_KINDS = ['mp4', 'webm', 'm4v', 'hls'] as const;
export type OnlineVideoStreamKind = (typeof ONLINE_VIDEO_STREAM_KINDS)[number];

const safeHttpUrlSchema = z.string().min(1).max(4096).refine((value) => {
  return validateOnlineHttpUrl(value) !== null;
}, { message: 'Expected an http:// or https:// URL without embedded credentials.' });

export const onlineAssetDescriptorSchema = z.strictObject({
  version: z.literal(1),
  kind: z.enum(ONLINE_ASSET_KINDS),
  url: safeHttpUrlSchema,
  title: z.string().min(1).max(512),
  site: z.string().min(1).max(255),
  description: z.string().max(4000).optional(),
  coverUrl: safeHttpUrlSchema.optional(),
  faviconUrl: safeHttpUrlSchema.optional(),
  streamUrl: safeHttpUrlSchema.optional(),
  streamKind: z.enum(ONLINE_VIDEO_STREAM_KINDS).optional(),
  streamExpiresAt: z.string().min(1).max(64).optional(),
  embedUrl: safeHttpUrlSchema.optional(),
  provider: z.enum(ONLINE_ASSET_PROVIDERS).optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  capturedAt: z.string().min(1).max(64),
});

export type OnlineAssetDescriptor = z.infer<typeof onlineAssetDescriptorSchema>;

export function validateOnlineHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

export function extractSiteDomain(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase().replace(/^www\./u, '') || parsed.hostname.toLowerCase();
  } catch {
    return 'web';
  }
}

export interface ClassifiedOnlineUrl {
  kind: OnlineAssetKind;
  provider: OnlineAssetProvider;
  normalizedUrl: string;
  site: string;
  videoId?: string;
  streamUrl?: string;
  streamKind?: OnlineVideoStreamKind;
  embedUrl?: string;
  fallbackCoverUrl?: string;
  suggestedTitle: string;
}

export function inferDirectVideoStreamKind(url: string): OnlineVideoStreamKind | null {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.toLowerCase();
    if (pathname.endsWith('.m3u8')) return 'hls';
    if (pathname.endsWith('.webm')) return 'webm';
    if (pathname.endsWith('.m4v')) return 'm4v';
    if (pathname.endsWith('.mp4')) return 'mp4';
    return null;
  } catch {
    return null;
  }
}

function defaultTitleFromUrl(parsed: URL): string {
  const segments = parsed.pathname.split('/').filter(Boolean);
  const last = segments.at(-1);
  if (last) {
    try {
      const decoded = decodeURIComponent(last).replace(/\.[a-z0-9]{1,8}$/iu, '').trim();
      if (decoded.length > 0) return decoded.slice(0, 120);
    } catch {
      // Ignore malformed percent encoding
    }
  }
  return parsed.hostname.replace(/^www\./u, '');
}

/**
 * Classifies an HTTP(S) URL into `webpage` or `video`, recognizing direct
 * video streams plus built-in platforms (Bilibili, YouTube, Vimeo).
 */
export function classifyOnlineUrl(
  rawUrl: string,
  preferredKind?: OnlineAssetKind,
): ClassifiedOnlineUrl | null {
  const normalizedUrl = validateOnlineHttpUrl(rawUrl);
  if (!normalizedUrl) return null;
  const parsed = new URL(normalizedUrl);
  const host = parsed.hostname.toLowerCase();
  const site = extractSiteDomain(normalizedUrl);

  const directKind = inferDirectVideoStreamKind(normalizedUrl);
  if (directKind) {
    return {
      kind: preferredKind ?? 'video',
      provider: 'direct',
      normalizedUrl,
      site,
      streamUrl: normalizedUrl,
      streamKind: directKind,
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Bilibili
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv') {
    const bvMatch = /\/video\/(BV[0-9A-Za-z]+)/u.exec(parsed.pathname);
    const avMatch = /\/video\/av(\d+)/iu.exec(parsed.pathname);
    const bvidParam = parsed.searchParams.get('bvid');
    const rawPage = Number(parsed.searchParams.get('p') ?? '1');
    const pageNum = Number.isInteger(rawPage) && rawPage > 1 ? rawPage : undefined;
    const videoId = bvMatch?.[1] ?? (bvidParam && /^BV[0-9A-Za-z]+$/u.test(bvidParam) ? bvidParam : undefined)
      ?? (avMatch?.[1] ? `av${avMatch[1]}` : undefined);
    const pageSuffix = pageNum ? `&p=${pageNum}` : '';
    const embedUrl = bvMatch?.[1]
      ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvMatch[1])}${pageSuffix}&high_quality=1&autoplay=0`
      : bvidParam && /^BV[0-9A-Za-z]+$/u.test(bvidParam)
        ? `https://player.bilibili.com/player.html?bvid=${encodeURIComponent(bvidParam)}${pageSuffix}&high_quality=1&autoplay=0`
        : avMatch?.[1]
          ? `https://player.bilibili.com/player.html?aid=${encodeURIComponent(avMatch[1])}${pageSuffix}&high_quality=1&autoplay=0`
          : undefined;
    if (videoId || host === 'player.bilibili.com' || host === 'b23.tv') {
      return {
        kind: preferredKind ?? 'video',
        provider: 'bilibili',
        normalizedUrl,
        site: 'bilibili.com',
        ...(videoId ? { videoId } : {}),
        ...(embedUrl ? { embedUrl } : {}),
        suggestedTitle: videoId ? `bilibili-${videoId}` : 'bilibili-video',
      };
    }
  }

  // YouTube
  if (
    host === 'youtube.com'
    || host.endsWith('.youtube.com')
    || host === 'youtu.be'
    || host === 'youtube-nocookie.com'
    || host.endsWith('.youtube-nocookie.com')
  ) {
    let youtubeId: string | undefined;
    if (host === 'youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[A-Za-z0-9_-]{6,20}$/u.test(seg)) youtubeId = seg;
    } else {
      const vParam = parsed.searchParams.get('v');
      if (vParam && /^[A-Za-z0-9_-]{6,20}$/u.test(vParam)) {
        youtubeId = vParam;
      } else {
        const pathMatch = /\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{6,20})/u.exec(parsed.pathname);
        if (pathMatch?.[1]) youtubeId = pathMatch[1];
      }
    }
    if (youtubeId) {
      return {
        kind: preferredKind ?? 'video',
        provider: 'youtube',
        normalizedUrl,
        site: 'youtube.com',
        videoId: youtubeId,
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(youtubeId)}?autoplay=0&rel=0`,
        fallbackCoverUrl: `https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/hqdefault.jpg`,
        suggestedTitle: `youtube-${youtubeId}`,
      };
    }
  }

  // Vimeo
  if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
    const vimeoMatch = /\/(?:video\/)?(\d{5,15})(?:\/([0-9a-f]{6,20}))?/iu.exec(parsed.pathname);
    if (vimeoMatch?.[1]) {
      const hashParam = vimeoMatch[2] ?? parsed.searchParams.get('h') ?? undefined;
      const hashSuffix = hashParam ? `?h=${encodeURIComponent(hashParam)}` : '';
      return {
        kind: preferredKind ?? 'video',
        provider: 'vimeo',
        normalizedUrl,
        site: 'vimeo.com',
        videoId: vimeoMatch[1],
        embedUrl: `https://player.vimeo.com/video/${encodeURIComponent(vimeoMatch[1])}${hashSuffix}`,
        suggestedTitle: `vimeo-${vimeoMatch[1]}`,
      };
    }
  }

  // TikTok
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const tiktokMatch = /\/@[^/]+\/video\/(\d+)/iu.exec(parsed.pathname)
      ?? /\/player\/v1\/(\d+)/iu.exec(parsed.pathname)
      ?? /\/embed\/v2\/(\d+)/iu.exec(parsed.pathname);
    if (tiktokMatch?.[1] || host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
      const videoId = tiktokMatch?.[1];
      return {
        kind: preferredKind ?? 'video',
        provider: 'tiktok',
        normalizedUrl,
        site: 'tiktok.com',
        ...(videoId ? { videoId, embedUrl: `https://www.tiktok.com/player/v1/${encodeURIComponent(videoId)}` } : {}),
        suggestedTitle: videoId ? `tiktok-${videoId}` : 'tiktok-video',
      };
    }
  }

  // Dailymotion
  if (host === 'dailymotion.com' || host.endsWith('.dailymotion.com') || host === 'dai.ly') {
    const dmMatch = host === 'dai.ly'
      ? /^\/([A-Za-z0-9]+)/u.exec(parsed.pathname)
      : /\/(?:embed\/)?video\/([A-Za-z0-9]+)/iu.exec(parsed.pathname);
    if (dmMatch?.[1]) {
      return {
        kind: preferredKind ?? 'video',
        provider: 'dailymotion',
        normalizedUrl,
        site: 'dailymotion.com',
        videoId: dmMatch[1],
        embedUrl: `https://www.dailymotion.com/embed/video/${encodeURIComponent(dmMatch[1])}`,
        suggestedTitle: `dailymotion-${dmMatch[1]}`,
      };
    }
  }

  // AcFun
  if (host === 'acfun.cn' || host.endsWith('.acfun.cn')) {
    const acMatch = /\/v\/ac(\d+)/iu.exec(parsed.pathname);
    if (acMatch?.[1]) {
      return {
        kind: preferredKind ?? 'video',
        provider: 'acfun',
        normalizedUrl,
        site: 'acfun.cn',
        videoId: `ac${acMatch[1]}`,
        suggestedTitle: `acfun-ac${acMatch[1]}`,
      };
    }
  }

  // X / Twitter
  if (
    host === 'x.com'
    || host.endsWith('.x.com')
    || host === 'twitter.com'
    || host.endsWith('.twitter.com')
    || host === 'fxtwitter.com'
    || host === 'vxtwitter.com'
    || host === 'fixupx.com'
  ) {
    const statusMatch = /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/iu.exec(parsed.pathname);
    const idParam = statusMatch?.[2];
    const author = statusMatch?.[1];
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'x',
      normalizedUrl,
      site: 'x.com',
      ...(idParam ? { videoId: idParam } : {}),
      suggestedTitle: author && idParam ? `${author}-${idParam}` : defaultTitleFromUrl(parsed),
    };
  }

  // Weibo
  if (host === 'weibo.com' || host.endsWith('.weibo.com') || host === 'weibo.cn' || host === 'm.weibo.cn') {
    const statusMatch = /\/(?:detail|status|\d+)\/([A-Za-z0-9]+)/iu.exec(parsed.pathname);
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'weibo',
      normalizedUrl,
      site: 'weibo.com',
      ...(statusMatch?.[1] ? { videoId: statusMatch[1] } : {}),
      suggestedTitle: statusMatch?.[1] ? `weibo-${statusMatch[1]}` : defaultTitleFromUrl(parsed),
    };
  }

  // ArtStation
  if (host === 'artstation.com' || host.endsWith('.artstation.com')) {
    const artMatch = /\/(?:artwork|projects)\/([A-Za-z0-9]+)/iu.exec(parsed.pathname);
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'artstation',
      normalizedUrl,
      site: 'artstation.com',
      ...(artMatch?.[1] ? { videoId: artMatch[1] } : {}),
      suggestedTitle: artMatch?.[1] ? `artstation-${artMatch[1]}` : defaultTitleFromUrl(parsed),
    };
  }

  // Pixiv
  if (host === 'pixiv.net' || host.endsWith('.pixiv.net')) {
    const pixMatch = /\/artworks\/(\d+)/iu.exec(parsed.pathname);
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'pixiv',
      normalizedUrl,
      site: 'pixiv.net',
      ...(pixMatch?.[1] ? { videoId: pixMatch[1] } : {}),
      suggestedTitle: pixMatch?.[1] ? `pixiv-${pixMatch[1]}` : defaultTitleFromUrl(parsed),
    };
  }

  // Xiaohongshu
  if (host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com') || host === 'xhslink.com') {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'xiaohongshu',
      normalizedUrl,
      site: 'xiaohongshu.com',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Pinterest
  if (host === 'pinterest.com' || host.includes('.pinterest.') || host === 'pin.it') {
    const pinMatch = /\/pin\/(\d+)/iu.exec(parsed.pathname);
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'pinterest',
      normalizedUrl,
      site: 'pinterest.com',
      ...(pinMatch?.[1] ? { videoId: pinMatch[1] } : {}),
      suggestedTitle: pinMatch?.[1] ? `pinterest-${pinMatch[1]}` : defaultTitleFromUrl(parsed),
    };
  }

  // Behance
  if (host === 'behance.net' || host.endsWith('.behance.net')) {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'behance',
      normalizedUrl,
      site: 'behance.net',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Dribbble
  if (host === 'dribbble.com' || host.endsWith('.dribbble.com')) {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'dribbble',
      normalizedUrl,
      site: 'dribbble.com',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Zcool
  if (host === 'zcool.com.cn' || host.endsWith('.zcool.com.cn')) {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'zcool',
      normalizedUrl,
      site: 'zcool.com.cn',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Huaban
  if (host === 'huaban.com' || host.endsWith('.huaban.com')) {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'huaban',
      normalizedUrl,
      site: 'huaban.com',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  // Sketchfab
  if (host === 'sketchfab.com' || host.endsWith('.sketchfab.com')) {
    return {
      kind: preferredKind ?? 'webpage',
      provider: 'sketchfab',
      normalizedUrl,
      site: 'sketchfab.com',
      suggestedTitle: defaultTitleFromUrl(parsed),
    };
  }

  return {
    kind: preferredKind ?? 'webpage',
    provider: 'generic',
    normalizedUrl,
    site,
    suggestedTitle: defaultTitleFromUrl(parsed),
  };
}

const VERIFICATION_OR_PLACEHOLDER_TITLE_RE =
  /^(?:验证码中间页|安全验证|人机验证|请完成验证|访问受限|正在跳转|loading\.{0,3}|untitled|just a moment\.{0,3}|attention required!?|access denied|checking your browser.*|403 forbidden|404 not found|sina visitor system|javascript is not available\.?|请登录.*|登录\s*[-–|].*|error)$/iu;

const GENERIC_SITE_SHELL_TITLE_RE =
  /^(?:x|twitter|x\.com|twitter\.com|weibo|新浪微博|微博|微博-随时随地发现新鲜事|artstation|behance|dribbble|pinterest|pixiv|插画交流网站\[pixiv\]|zcool|站酷|huaban|花瓣|花瓣网|sketchfab|tiktok|dailymotion|acfun|bilibili|哔哩哔哩|youtube|vimeo|小红书|小红书\s*[-–]\s*你的生活兴趣社区|小红书\s*[-–]\s*你访问的页面不见了|抖音|抖音精选电脑版\s*[-–]\s*抖音旗下优质视频平台|抖音-记录美好生活)$/iu;

/** Returns true when a scraped title is an empty/bot-check/verification placeholder or bare site shell rather than a real page title. */
export function isUnusableOnlinePageTitle(rawTitle: string | undefined): boolean {
  if (!rawTitle) return true;
  const trimmed = rawTitle.replace(/\s+/gu, ' ').trim();
  if (!trimmed) return true;
  if (VERIFICATION_OR_PLACEHOLDER_TITLE_RE.test(trimmed)) return true;
  if (GENERIC_SITE_SHELL_TITLE_RE.test(trimmed)) return true;
  if (/^(?:安全验证|人机验证|验证码|please verify|verify you are human|未找到帖子|404)/iu.test(trimmed)) return true;
  return false;
}

export function onlineExtensionForKind(kind: OnlineAssetKind): string {
  return kind === 'video' ? ONLINE_VIDEO_EXTENSIONS[0] : ONLINE_WEBPAGE_EXTENSIONS[0];
}

const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])$/iu;
const ONLINE_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const ONLINE_WINDOWS_FORBIDDEN_RE = /[<>:"/\\|?*]/gu;

function stripControlCharsToSpace(value: string): string {
  return Array.from(value, (ch) => {
    const cp = ch.codePointAt(0) ?? 0;
    if ((cp >= 0 && cp <= 0x1f) || (cp >= 0x7f && cp <= 0x9f)) {
      return ' ';
    }
    return ch;
  }).join('');
}

function truncateUtf16AndUtf8Safe(value: string, maxChars: number, maxUtf8Bytes: number): string {
  const safeMaxChars = Math.max(1, maxChars);
  const safeMaxBytes = Math.max(4, maxUtf8Bytes);
  const encoder = new TextEncoder();
  let out = '';
  let charCount = 0;
  let byteCount = 0;
  for (const ch of value) {
    if (charCount + ch.length > safeMaxChars) break;
    const chBytes = encoder.encode(ch).length;
    if (byteCount + chBytes > safeMaxBytes) break;
    out += ch;
    charCount += ch.length;
    byteCount += chBytes;
  }
  return out;
}

/**
 * Sanitizes a page/video title into a filesystem-safe base name for Windows & macOS:
 * strips control/bidi/forbidden characters, blocks Windows reserved device names (`CON`, `NUL`, `COM1`, ...),
 * trims leading/trailing dots & spaces before and after codepoint/byte-safe truncation.
 */
export function sanitizeOnlineFilenameBase(
  rawTitle: string,
  fallbackBase: string,
  options?: {
    maxChars?: number;
    maxUtf8Bytes?: number;
  },
): string {
  const maxChars = Math.max(1, options?.maxChars ?? 96);
  const maxUtf8Bytes = Math.max(8, options?.maxUtf8Bytes ?? 180);

  const normalizeCandidate = (raw: string): string => {
    const cleaned = stripControlCharsToSpace(raw)
      .replace(ONLINE_BIDI_RE, ' ')
      .replace(ONLINE_WINDOWS_FORBIDDEN_RE, ' ')
      .replace(/\s+/gu, ' ')
      .replace(/^[. ]+|[. ]+$/gu, '');
    const truncated = truncateUtf16AndUtf8Safe(cleaned, maxChars, maxUtf8Bytes)
      .replace(/^[. ]+|[. ]+$/gu, '');
    if (!truncated) return '';
    if (WINDOWS_RESERVED_BASENAME_RE.test(truncated)) {
      const escaped = `${truncated}_`;
      if (escaped.length <= maxChars && new TextEncoder().encode(escaped).length <= maxUtf8Bytes) {
        return escaped;
      }
      return truncateUtf16AndUtf8Safe(`_${truncated}`, maxChars, maxUtf8Bytes);
    }
    return truncated;
  };

  return (
    normalizeCandidate(rawTitle)
    || normalizeCandidate(fallbackBase)
    || truncateUtf16AndUtf8Safe('online-item', maxChars, maxUtf8Bytes)
  );
}

export function buildOnlineAssetFilename(
  title: string,
  url: string,
  kind: OnlineAssetKind,
  options?: {
    /** Length of the target directory path, used to keep the full Windows path safely below 260 chars. */
    directoryPathLength?: number;
  },
): string {
  const ext = onlineExtensionForKind(kind);
  // Reserve headroom for directory separator, filename, copy suffixes `(99)`, and temp/renamed `.mp4`.
  const windowsPathReserve = 244;
  const availableCharsFromPath =
    options?.directoryPathLength !== undefined && options.directoryPathLength > 0
      ? Math.max(16, windowsPathReserve - options.directoryPathLength - 1 - ext.length)
      : 96;
  const maxChars = Math.min(96, availableCharsFromPath);
  const maxUtf8Bytes = Math.min(180, Math.max(32, 220 - ext.length));
  const base = sanitizeOnlineFilenameBase(title, extractSiteDomain(url), {
    maxChars,
    maxUtf8Bytes,
  });
  return `${base}${ext}`;
}

export function parseOnlineAssetDescriptor(raw: string): OnlineAssetDescriptor | null {
  try {
    const parsed = JSON.parse(raw);
    const result = onlineAssetDescriptorSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function serializeOnlineAssetDescriptor(descriptor: OnlineAssetDescriptor): string {
  const validated = onlineAssetDescriptorSchema.parse(descriptor);
  return `${JSON.stringify(validated, null, 2)}\n`;
}

export function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/gu, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&nbsp;/gu, ' ');
}

function resolveAbsoluteHttpUrl(candidate: string | undefined, baseUrl: string): string | undefined {
  if (!candidate) return undefined;
  try {
    const resolved = new URL(decodeBasicHtmlEntities(candidate.trim()), baseUrl);
    return validateOnlineHttpUrl(resolved.toString()) ?? undefined;
  } catch {
    return undefined;
  }
}

function extractMetaTagAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([a-zA-Z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu;
  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(tag)) !== null) {
    const key = match[1]!.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeBasicHtmlEntities(val).trim();
  }
  return attrs;
}

export interface ExtractedHtmlPageMetadata {
  title?: string;
  /** Literal `<title>` element text (the title displayed in browser tabs). */
  pageTitle?: string;
  description?: string;
  coverUrl?: string;
  faviconUrl?: string;
  videoUrl?: string;
}

/** Extracts title, OG cover, description, favicon, and direct video hints from HTML. */
export function extractHtmlMetadata(html: string, baseUrl: string): ExtractedHtmlPageMetadata {
  const metaMap = new Map<string, string>();
  const metaMatches = html.match(/<meta\b[^>]*>/giu) ?? [];
  for (const tag of metaMatches) {
    const attrs = extractMetaTagAttributes(tag);
    const key = (attrs.property ?? attrs.name ?? attrs.itemprop ?? '').toLowerCase();
    const content = attrs.content;
    if (key && content && !metaMap.has(key)) {
      metaMap.set(key, content);
    }
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  const pageTitle = titleMatch?.[1]
    ? decodeBasicHtmlEntities(titleMatch[1]).replace(/\s+/gu, ' ').trim()
    : undefined;
  const title = metaMap.get('og:title')
    ?? metaMap.get('twitter:title')
    ?? metaMap.get('title')
    ?? pageTitle;

  const description = metaMap.get('og:description')
    ?? metaMap.get('twitter:description')
    ?? metaMap.get('description');

  const coverUrl = resolveAbsoluteHttpUrl(
    metaMap.get('og:image')
      ?? metaMap.get('og:image:secure_url')
      ?? metaMap.get('twitter:image')
      ?? metaMap.get('twitter:image:src'),
    baseUrl,
  );

  let videoUrl = resolveAbsoluteHttpUrl(
    metaMap.get('og:video:secure_url') ?? metaMap.get('og:video:url') ?? metaMap.get('og:video'),
    baseUrl,
  );
  if (!videoUrl) {
    const videoMatch = /<(?:video|source)\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/iu.exec(html);
    const rawVideo = videoMatch?.[1] ?? videoMatch?.[2];
    if (rawVideo) {
      const resolved = resolveAbsoluteHttpUrl(rawVideo, baseUrl);
      if (resolved && inferDirectVideoStreamKind(resolved)) {
        videoUrl = resolved;
      }
    }
  }

  let faviconUrl: string | undefined;
  const linkMatches = html.match(/<link\b[^>]*>/giu) ?? [];
  for (const tag of linkMatches) {
    const attrs = extractMetaTagAttributes(tag);
    const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/u);
    if (rel.includes('icon') && attrs.href) {
      faviconUrl = resolveAbsoluteHttpUrl(attrs.href, baseUrl);
      if (faviconUrl) break;
    }
  }

  return {
    ...(title ? { title: title.slice(0, 512) } : {}),
    ...(pageTitle ? { pageTitle: pageTitle.slice(0, 512) } : {}),
    ...(description ? { description: description.slice(0, 4000) } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    ...(faviconUrl ? { faviconUrl } : {}),
    ...(videoUrl ? { videoUrl } : {}),
  };
}

/** Parses Windows `.url` (`[InternetShortcut]`) or macOS `.webloc` XML plist shortcuts. */
export function parseInternetShortcutFile(
  filename: string,
  content: string,
): { url: string; title: string } | null {
  const lower = filename.toLowerCase();
  const baseTitle = filename.replace(/\.(?:url|webloc)$/iu, '').trim();
  if (lower.endsWith('.url')) {
    const urlMatch = /^\s*URL\s*=\s*(.+)\s*$/imu.exec(content);
    const url = urlMatch?.[1] ? validateOnlineHttpUrl(urlMatch[1]) : null;
    if (!url) return null;
    return { url, title: baseTitle || extractSiteDomain(url) };
  }
  if (lower.endsWith('.webloc')) {
    const plistMatch = /<key>\s*URL\s*<\/key>\s*<string>([\s\S]*?)<\/string>/iu.exec(content);
    const raw = plistMatch?.[1] ? decodeBasicHtmlEntities(plistMatch[1].trim()) : '';
    const url = validateOnlineHttpUrl(raw);
    if (!url) return null;
    return { url, title: baseTitle || extractSiteDomain(url) };
  }
  return null;
}

export function isOnlineStreamLikelyExpired(descriptor: Pick<OnlineAssetDescriptor, 'streamExpiresAt'>): boolean {
  if (!descriptor.streamExpiresAt) return false;
  const expiresMs = Date.parse(descriptor.streamExpiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  return expiresMs <= Date.now() + 60_000;
}

function extractHtmlAnchorLink(html?: string): { url: string; title?: string } | null {
  if (!html || /<img\b/iu.test(html)) return null;
  const anchorMatch = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/iu.exec(html);
  const rawHref = anchorMatch?.[1] ?? anchorMatch?.[2];
  if (!rawHref) return null;
  const candidateUrl = validateOnlineHttpUrl(decodeBasicHtmlEntities(rawHref));
  if (!candidateUrl) return null;
  const innerText = decodeBasicHtmlEntities((anchorMatch?.[3] ?? '').replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 255);
  const meaningfulTitle = innerText && validateOnlineHttpUrl(innerText) !== candidateUrl
    ? innerText
    : undefined;
  return {
    url: candidateUrl,
    ...(meaningfulTitle ? { title: meaningfulTitle } : {}),
  };
}

function urlsShareSameTarget(a: string, b: string): boolean {
  try {
    const urlA = new URL(a);
    const urlB = new URL(b);
    return (
      urlA.origin === urlB.origin
      && urlA.pathname.replace(/\/+$/u, '') === urlB.pathname.replace(/\/+$/u, '')
    );
  } catch {
    return a === b;
  }
}

/**
 * Extracts an HTTP(S) URL (and optional title hint) from clipboard plain text, HTML, or OS bookmark.
 * Supports bare URLs (enriching title from HTML `<a>` or OS bookmark), Markdown links `[Title](https://...)`,
 * social share snippets (`【Title】 https://...`), and HTML `<a href="https://...">Title</a>`.
 */
export function extractOnlineLinkFromClipboard(
  text: string,
  html?: string,
  bookmark?: { url?: string | null; title?: string | null } | null,
): { url: string; title?: string } | null {
  const trimmed = text.trim();
  const htmlAnchor = extractHtmlAnchorLink(html);
  const bookmarkUrl = bookmark?.url ? validateOnlineHttpUrl(bookmark.url) : null;
  const bookmarkTitle = bookmark?.title?.replace(/\s+/gu, ' ').trim().slice(0, 255) || undefined;
  const usableBookmarkTitle = bookmarkTitle && (!bookmarkUrl || validateOnlineHttpUrl(bookmarkTitle) === null)
    ? bookmarkTitle
    : undefined;

  if (trimmed) {
    const directUrl = validateOnlineHttpUrl(trimmed);
    if (directUrl) {
      const matchedHtmlTitle =
        htmlAnchor?.title && urlsShareSameTarget(htmlAnchor.url, directUrl)
          ? htmlAnchor.title
          : undefined;
      const matchedBookmarkTitle =
        usableBookmarkTitle && (!bookmarkUrl || urlsShareSameTarget(bookmarkUrl, directUrl))
          ? usableBookmarkTitle
          : undefined;
      const title = matchedHtmlTitle ?? matchedBookmarkTitle;
      return {
        url: directUrl,
        ...(title ? { title } : {}),
      };
    }

    // Markdown link: [title](https://...)
    const mdMatch = /\[([^\]\r\n]+)\]\(\s*(https?:\/\/[^\s<>\r\n]+)\s*\)/iu.exec(trimmed);
    if (mdMatch?.[2]) {
      const candidateUrl = validateOnlineHttpUrl(mdMatch[2]);
      if (candidateUrl) {
        const title = mdMatch[1]?.trim().slice(0, 255)
          || (htmlAnchor?.title && urlsShareSameTarget(htmlAnchor.url, candidateUrl) ? htmlAnchor.title : undefined)
          || usableBookmarkTitle;
        return {
          url: candidateUrl,
          ...(title ? { title } : {}),
        };
      }
    }

    // Embedded HTTP(S) URL in share text or mixed prose
    const urlMatch = /(https?:\/\/[^\s<>"'`\u3000\]]+)/iu.exec(trimmed);
    if (urlMatch?.[1]) {
      const cleanedRaw = urlMatch[1].replace(/[.,;:!?。，、；：！？」】》)]+$/u, '');
      const candidateUrl = validateOnlineHttpUrl(cleanedRaw) ?? validateOnlineHttpUrl(urlMatch[1]);
      if (candidateUrl) {
        const remaining = trimmed
          .replace(urlMatch[0], '')
          .replace(/^[\s【「《([]+|[\s】」》)]+$/gu, '')
          .replace(/\s+/gu, ' ')
          .trim()
          .slice(0, 255);
        const title = remaining
          || (htmlAnchor?.title && urlsShareSameTarget(htmlAnchor.url, candidateUrl) ? htmlAnchor.title : undefined)
          || (usableBookmarkTitle && (!bookmarkUrl || urlsShareSameTarget(bookmarkUrl, candidateUrl))
            ? usableBookmarkTitle
            : undefined);
        return {
          url: candidateUrl,
          ...(title ? { title } : {}),
        };
      }
    }
  }

  if (htmlAnchor) {
    const titleHint = htmlAnchor.title
      ?? (trimmed && trimmed.length <= 255 && !validateOnlineHttpUrl(trimmed) ? trimmed : undefined)
      ?? (usableBookmarkTitle && (!bookmarkUrl || urlsShareSameTarget(bookmarkUrl, htmlAnchor.url))
        ? usableBookmarkTitle
        : undefined);
    return {
      url: htmlAnchor.url,
      ...(titleHint ? { title: titleHint } : {}),
    };
  }

  if (bookmarkUrl) {
    return {
      url: bookmarkUrl,
      ...(usableBookmarkTitle ? { title: usableBookmarkTitle } : {}),
    };
  }

  return null;
}
