import type { ExtensionFolderOption } from './folder-menu';

export const SERPENT_PORTS = [19876, 19877, 19878] as const;

const SERPENT_HOST = 'http://127.0.0.1';
/** Keep in sync with Main MAX_EXTENSION_UPLOAD_BYTES. */
export const MAX_BROWSER_FETCH_BYTES = 500 * 1024 * 1024;

export interface SaveIntent {
  kind: 'image' | 'video' | 'audio';
  sourcePageUrl: string;
  mediaUrl: string;
  targetFolderId?: string | null;
}

export interface SaveOnlineIntent {
  url: string;
  kind?: 'webpage' | 'video';
  title?: string;
  targetFolderId?: string | null;
}

/** Uploads whose bytes were produced by the content script (for example a
 * local `file://` image rendered into a canvas). They intentionally carry no
 * URL metadata because the desktop import contract only needs it for remote
 * media diagnostics. */
export interface LocalUploadIntent {
  kind: SaveIntent['kind'];
  sourcePageUrl?: string;
  mediaUrl?: string;
  targetFolderId?: string | null;
}

export interface ContextMenuMediaInfo {
  mediaType?: 'image' | 'video' | 'audio';
  pageUrl?: string;
  srcUrl?: string;
  linkUrl?: string;
}

export type SaveOutcome =
  | { kind: 'accepted'; assetId?: string; duplicate?: boolean }
  | { kind: 'rejected'; status: number; reason: string }
  | { kind: 'unreachable' }
  | { kind: 'fetch_failed'; reason: string };

export type AssetActionOutcome =
  | { ok: true }
  | { ok: false; reason: string };

export type ConnectionOutcome =
  | { kind: 'connected' }
  | { kind: 'offline' };

export type FolderListOutcome =
  | {
      kind: 'ok';
      folders: ExtensionFolderOption[];
      recentBrowsedFolderIds: string[];
      libraryDisplayName: string;
    }
  | { kind: 'rejected'; status: number; reason: string }
  | { kind: 'unreachable' };

import type { ExtensionSaveBehavior } from './preferences';

export interface UserNotification {
  title: string;
  message: string;
  retryable?: boolean;
}

export interface FetchedMedia {
  body: ArrayBuffer;
  contentType: string;
  filename: string;
}

type FetchHeaders = { get(name: string): string | null };
type FetchResponse = {
  status: number;
  ok: boolean;
  headers: FetchHeaders;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  blob(): Promise<Blob>;
};
type FetchFunction = (
  input: string,
  init?: RequestInit,
) => Promise<FetchResponse>;

function isHttpUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export const AUDIO_LINK_EXTENSIONS = [
  '.mp3',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.m4a',
  '.aac',
  '.flac',
  '.aif',
  '.aiff',
] as const;

export function isAudioUrl(value: string | undefined): boolean {
  if (!isHttpUrl(value)) return false;
  try {
    const pathname = new URL(value).pathname.toLowerCase();
    return AUDIO_LINK_EXTENSIONS.some((ext) => pathname.endsWith(ext));
  } catch {
    return false;
  }
}

export function saveIntentFromContextMenu(
  info: ContextMenuMediaInfo,
): SaveIntent | undefined {
  if (!isHttpUrl(info.pageUrl)) return undefined;

  if (isHttpUrl(info.srcUrl)) {
    const kind: SaveIntent['kind'] =
      info.mediaType === 'video'
        ? 'video'
        : info.mediaType === 'audio'
          ? 'audio'
          : 'image';
    return {
      kind,
      sourcePageUrl: info.pageUrl,
      mediaUrl: info.srcUrl,
    };
  }

  if (isHttpUrl(info.linkUrl) && isAudioUrl(info.linkUrl)) {
    return {
      kind: 'audio',
      sourcePageUrl: info.pageUrl,
      mediaUrl: info.linkUrl,
    };
  }

  return undefined;
}

function rejectionReason(body: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== 'object') return undefined;

    for (const key of ['reason', 'message', 'error']) {
      const value = Reflect.get(parsed, key);
      if (typeof value === 'string' && value.trim()) {
        return value.trim().slice(0, 240);
      }
    }
  } catch {
    const trimmed = body.trim();
    return trimmed ? trimmed.slice(0, 240) : undefined;
  }

  return undefined;
}

async function requestSerpent(
  path: string,
  init: RequestInit,
  fetchFn: FetchFunction,
): Promise<FetchResponse | null> {
  for (const port of SERPENT_PORTS) {
    try {
      return await fetchFn(`${SERPENT_HOST}:${port}${path}`, init);
    } catch {
      // Serpent may have selected the next fallback port.
    }
  }
  return null;
}

export async function probeSerpentConnection(
  fetchFn: FetchFunction = fetch,
): Promise<ConnectionOutcome> {
  const ping = await requestSerpent('/ping', { method: 'GET' }, fetchFn);
  if (!ping) return { kind: 'offline' };
  if (ping.status !== 200) return { kind: 'offline' };

  const folders = await requestSerpent('/folders', { method: 'GET' }, fetchFn);
  if (!folders) return { kind: 'offline' };
  // 200 = library open; 503 = app up but no library — still "connected" for icon.
  if (folders.status === 200 || folders.status === 503) return { kind: 'connected' };
  return { kind: 'connected' };
}

function parseFolderList(body: string): {
  folders: ExtensionFolderOption[];
  recentBrowsedFolderIds: string[];
  libraryDisplayName: string;
} {
  const parsed = JSON.parse(body) as unknown;
  if (!parsed || typeof parsed !== 'object') {
    return { folders: [], recentBrowsedFolderIds: [], libraryDisplayName: 'Serpent' };
  }
  const folders = Reflect.get(parsed, 'folders');
  const recentBrowsedFolderIds = Reflect.get(parsed, 'recentBrowsedFolderIds');
  const libraryDisplayNameValue = Reflect.get(parsed, 'libraryDisplayName');
  const libraryDisplayName =
    typeof libraryDisplayNameValue === 'string' && libraryDisplayNameValue.trim()
      ? libraryDisplayNameValue.trim()
      : 'Serpent';
  const folderList = !Array.isArray(folders) ? [] : folders.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const folderId = Reflect.get(entry, 'folderId');
    const name = Reflect.get(entry, 'name');
    const relativePath = Reflect.get(entry, 'relativePath');
    const assetCount = Reflect.get(entry, 'assetCount');
    if (
      typeof folderId !== 'string' ||
      typeof name !== 'string' ||
      typeof relativePath !== 'string'
    ) {
      return [];
    }
    return [{
      folderId,
      name,
      relativePath,
      ...(typeof assetCount === 'number' && Number.isFinite(assetCount)
        ? { assetCount: Math.max(0, Math.floor(assetCount)) }
        : {}),
    }];
  });
  const browsed = Array.isArray(recentBrowsedFolderIds)
    ? recentBrowsedFolderIds.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return { folders: folderList, recentBrowsedFolderIds: browsed, libraryDisplayName };
}

export async function fetchSerpentFolders(
  fetchFn: FetchFunction = fetch,
): Promise<FolderListOutcome> {
  const response = await requestSerpent('/folders', { method: 'GET' }, fetchFn);
  if (!response) return { kind: 'unreachable' };

  let body: string;
  try {
    body = await response.text();
  } catch {
    body = '';
  }

  if (response.status === 200) {
    const parsed = parseFolderList(body);
    return {
      kind: 'ok',
      folders: parsed.folders,
      recentBrowsedFolderIds: parsed.recentBrowsedFolderIds,
      libraryDisplayName: parsed.libraryDisplayName,
    };
  }

  return {
    kind: 'rejected',
    status: response.status,
    reason: rejectionReason(body) ?? `HTTP ${response.status}`,
  };
}

function filenameFromUrl(mediaUrl: string, contentType: string): string {
  try {
    const pathname = new URL(mediaUrl).pathname;
    const base = pathname.split('/').filter(Boolean).pop();
    if (base && base.includes('.')) return decodeURIComponent(base);
  } catch {
    // Fall through.
  }
  if (contentType.startsWith('video/')) return 'video.bin';
  if (contentType.startsWith('audio/')) return 'audio.bin';
  if (contentType === 'image/png') return 'image.png';
  if (contentType === 'image/jpeg') return 'image.jpg';
  if (contentType === 'image/webp') return 'image.webp';
  if (contentType === 'image/gif') return 'image.gif';
  return 'download.bin';
}

const CONTENT_TYPE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/gif': ['.gif'],
  'image/tiff': ['.tif', '.tiff'],
  'image/webp': ['.webp'],
  'image/bmp': ['.bmp'],
  'video/mp4': ['.mp4', '.m4v'],
  'video/quicktime': ['.mov'],
  'video/webm': ['.webm'],
  'video/x-msvideo': ['.avi'],
  'video/x-ms-wmv': ['.wmv'],
  'audio/mpeg': ['.mp3'],
  'audio/mp3': ['.mp3'],
  'audio/wav': ['.wav'],
  'audio/x-wav': ['.wav'],
  'audio/wave': ['.wav'],
  'audio/ogg': ['.ogg', '.oga', '.opus'],
  'application/ogg': ['.ogg', '.oga', '.opus'],
  'audio/opus': ['.opus'],
  'audio/mp4': ['.m4a'],
  'audio/x-m4a': ['.m4a'],
  'audio/m4a': ['.m4a'],
  'audio/aac': ['.aac'],
  'audio/x-aac': ['.aac'],
  'audio/flac': ['.flac'],
  'audio/x-flac': ['.flac'],
  'audio/webm': ['.webm'],
  'audio/aiff': ['.aif', '.aiff'],
  'audio/x-aiff': ['.aif', '.aiff'],
};

const CONTENT_TYPE_PREFERRED_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/tiff': '.tiff',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-msvideo': '.avi',
  'video/x-ms-wmv': '.wmv',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/ogg': '.ogg',
  'application/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/x-aac': '.aac',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/webm': '.webm',
  'audio/aiff': '.aiff',
  'audio/x-aiff': '.aiff',
};

function fileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return '';
  return filename.slice(dot).toLowerCase();
}

/** Align URL-derived filenames with the response Content-Type (Serpent-1jyi). */
export function alignFilenameWithContentType(
  filename: string,
  contentType: string,
): string {
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const allowed = CONTENT_TYPE_EXTENSIONS[normalized];
  const preferred = CONTENT_TYPE_PREFERRED_EXTENSION[normalized];
  if (!allowed || !preferred) return filename;

  const current = fileExtension(filename);
  if (current && allowed.includes(current)) return filename;

  const dot = filename.lastIndexOf('.');
  const base = dot > 0 ? filename.slice(0, dot) : filename;
  return `${base}${preferred}`;
}

function startsWithBytes(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length &&
    signature.every((value, index) => bytes[index] === value);
}

function asciiAtBytes(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

/** Sniff media type when servers return application/octet-stream or omit it. */
export function sniffContentType(
  body: ArrayBuffer,
  kindHint?: SaveIntent['kind'],
): string | undefined {
  const bytes = new Uint8Array(body, 0, Math.min(32, body.byteLength));
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (asciiAtBytes(bytes, 0, 'GIF87a') || asciiAtBytes(bytes, 0, 'GIF89a')) {
    return 'image/gif';
  }
  if (asciiAtBytes(bytes, 0, 'RIFF')) {
    if (asciiAtBytes(bytes, 8, 'WEBP')) return 'image/webp';
    if (asciiAtBytes(bytes, 8, 'WAVE')) return 'audio/wav';
  }
  if (asciiAtBytes(bytes, 0, 'BM')) return 'image/bmp';
  if (bytes.length >= 12 && asciiAtBytes(bytes, 4, 'ftyp')) {
    if (
      kindHint === 'audio' ||
      asciiAtBytes(bytes, 8, 'M4A ') ||
      asciiAtBytes(bytes, 8, 'M4B ')
    ) {
      return 'audio/mp4';
    }
    return 'video/mp4';
  }
  if (startsWithBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return kindHint === 'audio' ? 'audio/webm' : 'video/webm';
  }
  if (asciiAtBytes(bytes, 0, 'ID3')) return 'audio/mpeg';
  if (asciiAtBytes(bytes, 0, 'OggS')) return 'audio/ogg';
  if (asciiAtBytes(bytes, 0, 'fLaC')) return 'audio/flac';
  if (
    asciiAtBytes(bytes, 0, 'FORM') &&
    (asciiAtBytes(bytes, 8, 'AIFF') || asciiAtBytes(bytes, 8, 'AIFC'))
  ) {
    return 'audio/aiff';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff) {
    const second = bytes[1] ?? 0;
    if ((second & 0xf6) === 0xf0) return 'audio/aac';
    if ((second & 0xe0) === 0xe0) return 'audio/mpeg';
  }
  return undefined;
}

function defaultContentTypeForKind(kind: SaveIntent['kind']): string {
  if (kind === 'video') return 'video/mp4';
  if (kind === 'audio') return 'audio/mpeg';
  return 'image/jpeg';
}

/**
 * Fetch media in the browser with cookies + page referrer (Serpent-1jyi).
 * This is the anti-hotlink path; Serpent no longer re-downloads the URL.
 */
export async function fetchMediaInBrowser(
  intent: SaveIntent,
  fetchFn: FetchFunction = fetch,
): Promise<FetchedMedia | { error: string }> {
  let response: FetchResponse;
  try {
    response = await fetchFn(intent.mediaUrl, {
      method: 'GET',
      credentials: 'include',
      referrer: intent.sourcePageUrl,
      referrerPolicy: 'unsafe-url',
      cache: 'no-store',
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: message.slice(0, 200) || 'network error' };
  }

  if (!response.ok) {
    return { error: `HTTP ${response.status}` };
  }

  const contentTypeHeader = response.headers.get('content-type') ?? '';
  const headerContentType = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BROWSER_FETCH_BYTES) {
    return { error: 'file too large' };
  }

  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: message.slice(0, 200) || 'read failed' };
  }

  if (body.byteLength === 0) return { error: 'empty body' };
  if (body.byteLength > MAX_BROWSER_FETCH_BYTES) return { error: 'file too large' };

  let contentType = headerContentType;
  if (!contentType || contentType === 'application/octet-stream') {
    contentType =
      sniffContentType(body, intent.kind) ?? defaultContentTypeForKind(intent.kind);
  }

  const filename = alignFilenameWithContentType(
    filenameFromUrl(intent.mediaUrl, contentType),
    contentType,
  );

  return {
    body,
    contentType,
    filename,
  };
}

async function parseAcceptedOutcome(
  response: FetchResponse,
): Promise<Extract<SaveOutcome, { kind: 'accepted' }>> {
  let body: string;
  try {
    body = await response.text();
  } catch {
    return { kind: 'accepted' };
  }
  if (!body.trim()) return { kind: 'accepted' };
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!parsed || typeof parsed !== 'object') return { kind: 'accepted' };
    const assetId = Reflect.get(parsed, 'assetId');
    const duplicate = Reflect.get(parsed, 'duplicate');
    return {
      kind: 'accepted',
      ...(typeof assetId === 'string' && assetId.trim() ? { assetId: assetId.trim() } : {}),
      ...(duplicate === true ? { duplicate: true } : {}),
    };
  } catch {
    return { kind: 'accepted' };
  }
}

export async function undoSavedAsset(
  assetId: string,
  fetchFn: FetchFunction = fetch,
): Promise<AssetActionOutcome> {
  const response = await requestSerpent(
    '/assets/undo',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId }),
    },
    fetchFn,
  );
  if (!response) return { ok: false, reason: '桌面端 Serpent 未启动，无法撤回。' };
  if (response.ok) return { ok: true };
  let body = '';
  try {
    body = await response.text();
  } catch {
    // ignore
  }
  return {
    ok: false,
    reason: rejectionReason(body) ?? `撤回失败（HTTP ${response.status}）`,
  };
}

export async function moveSavedAsset(
  assetId: string,
  targetFolderId: string | null,
  fetchFn: FetchFunction = fetch,
): Promise<AssetActionOutcome> {
  const response = await requestSerpent(
    '/assets/move',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assetId, targetFolderId }),
    },
    fetchFn,
  );
  if (!response) return { ok: false, reason: '桌面端 Serpent 未启动，无法移动文件。' };
  if (response.ok) return { ok: true };
  let body = '';
  try {
    body = await response.text();
  } catch {
    // ignore
  }
  return {
    ok: false,
    reason: rejectionReason(body) ?? `移动失败（HTTP ${response.status}）`,
  };
}

export async function deliverSaveUpload(
  intent: SaveIntent | LocalUploadIntent,
  media: FetchedMedia,
  behavior: ExtensionSaveBehavior,
  fetchFn: FetchFunction = fetch,
): Promise<SaveOutcome> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(media.body.byteLength),
    'X-Serpent-Kind': intent.kind,
    'X-Serpent-Content-Type': media.contentType,
    'X-Serpent-Filename': encodeURIComponent(media.filename),
    'X-Serpent-Focus-App-After-Save': String(behavior.focusAppAfterSave),
    'X-Serpent-Reveal-In-Library': String(behavior.revealInLibraryAfterSave),
  };
  if (intent.sourcePageUrl) {
    headers['X-Serpent-Source-Page-Url'] = encodeURIComponent(intent.sourcePageUrl);
  }
  if (intent.mediaUrl) {
    headers['X-Serpent-Media-Url'] = encodeURIComponent(intent.mediaUrl);
  }
  if (!intent.sourcePageUrl && !intent.mediaUrl) {
    headers['X-Serpent-Local-File'] = 'true';
  }
  if (intent.targetFolderId !== undefined) {
    headers['X-Serpent-Target-Folder-Id'] =
      intent.targetFolderId === null ? 'null' : encodeURIComponent(intent.targetFolderId);
  }

  const response = await requestSerpent(
    '/save-upload',
    {
      method: 'POST',
      headers,
      body: media.body,
    },
    fetchFn,
  );
  if (!response) return { kind: 'unreachable' };

  if (response.status === 202) {
    return parseAcceptedOutcome(response);
  }

  let body = '';
  try {
    body = await response.text();
  } catch {
    // Status alone is still actionable.
  }

  return {
    kind: 'rejected',
    status: response.status,
    reason: rejectionReason(body) ?? `HTTP ${response.status}`,
  };
}

export async function deliverSaveOnline(
  intent: SaveOnlineIntent,
  fetchFn: FetchFunction = fetch,
): Promise<SaveOutcome> {
  if (!isHttpUrl(intent.url)) {
    return {
      kind: 'rejected',
      status: 400,
      reason: '这个页面或链接不是有效的 HTTP(S) 地址。',
    };
  }
  const response = await requestSerpent(
    '/save-online',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(intent),
    },
    fetchFn,
  );
  if (!response) return { kind: 'unreachable' };
  if (response.status === 202) return parseAcceptedOutcome(response);
  let body = '';
  try {
    body = await response.text();
  } catch {
    // Status alone is still actionable.
  }
  return {
    kind: 'rejected',
    status: response.status,
    reason: rejectionReason(body) ?? `HTTP ${response.status}`,
  };
}

/** Preferred path: browser fetch + upload. Falls back is not used (anti-hotlink). */
export async function saveMediaViaBrowser(
  intent: SaveIntent,
  behavior: ExtensionSaveBehavior,
  fetchFn: FetchFunction = fetch,
): Promise<SaveOutcome> {
  const fetched = await fetchMediaInBrowser(intent, fetchFn);
  if ('error' in fetched) {
    return { kind: 'fetch_failed', reason: fetched.error };
  }
  return deliverSaveUpload(intent, fetched, behavior, fetchFn);
}

export function isRetryableOutcome(outcome: SaveOutcome): boolean {
  return notificationForOutcome(outcome).retryable === true;
}

function describeRejectedOutcome(
  status: number,
  rawReason: string,
): UserNotification {
  const lower = rawReason.toLowerCase();
  if (
    status === 503 &&
    (lower.includes('no active library') || lower.includes('library_not_open'))
  ) {
    return {
      title: '当前未打开资源库',
      message: '请在 Serpent 桌面端打开一个资源库后点击重试。',
      retryable: true,
    };
  }
  if (status === 503 && lower.includes('worker unavailable')) {
    return {
      title: 'Serpent 正在初始化',
      message: '桌面端服务暂未就绪，请稍后重试。',
      retryable: true,
    };
  }
  if (status === 507 || lower.includes('disk space') || lower.includes('disk_full')) {
    return {
      title: '磁盘空间不足',
      message: '目标磁盘剩余空间不足，请清理空间后再保存。',
      retryable: false,
    };
  }
  if (status === 413 || lower.includes('too large')) {
    return {
      title: '文件体积超出限制',
      message: '该媒体超过 500 MB 上限，无法通过扩展保存。',
      retryable: false,
    };
  }
  if (status === 409) {
    return {
      title: '当前资源库已切换',
      message: '桌面端活动资源库已变更，请重试保存到当前资源库。',
      retryable: true,
    };
  }
  if (status === 403) {
    return {
      title: '保存请求被拒绝',
      message: '桌面端拒绝了扩展请求（来源校验未通过）。',
      retryable: false,
    };
  }
  if (status >= 500) {
    return {
      title: '桌面端处理失败',
      message: 'Serpent 保存时发生异常，请稍后重试。',
      retryable: true,
    };
  }
  return {
    title: '无法保存到 Serpent',
    message: rawReason || `请求未被接受（HTTP ${status}）。`,
    retryable: false,
  };
}

function describeFetchFailedOutcome(rawReason: string): UserNotification {
  const lower = rawReason.toLowerCase();
  if (rawReason.startsWith('HTTP 403') || rawReason.startsWith('HTTP 401')) {
    return {
      title: '防盗链受限，无法下载',
      message: '该站点启用了防盗链或登录限制，浏览器无法直接拉取此媒体。',
      retryable: true,
    };
  }
  if (rawReason.startsWith('HTTP 404') || rawReason.startsWith('HTTP 410')) {
    return {
      title: '媒体链接已失效',
      message: '原地址已不存在或已过期，无法下载。',
      retryable: false,
    };
  }
  if (rawReason.startsWith('HTTP 429')) {
    return {
      title: '请求过于频繁',
      message: '目标站点暂时限流，请稍后点击重试。',
      retryable: true,
    };
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('abort') ||
    lower.includes('etimedout')
  ) {
    return {
      title: '请求超时',
      message: '下载该媒体超时，请检查网络后点击重试。',
      retryable: true,
    };
  }
  if (lower.includes('too large')) {
    return {
      title: '文件体积超出限制',
      message: '该媒体超过 500 MB 上限，无法保存。',
      retryable: false,
    };
  }
  if (lower.includes('empty body')) {
    return {
      title: '媒体内容为空',
      message: '目标地址返回了空文件，请稍后重试。',
      retryable: true,
    };
  }
  if (/^HTTP 5\d\d/u.test(rawReason)) {
    return {
      title: '源站服务异常',
      message: '目标网站暂时无法响应，请稍后点击重试。',
      retryable: true,
    };
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('err_') ||
    lower.includes('econn')
  ) {
    return {
      title: '网络连接失败',
      message: '无法拉取该媒体，请检查网络状态后点击重试。',
      retryable: true,
    };
  }
  return {
    title: '无法下载该媒体',
    message: `拉取失败（${rawReason}），可点击重试。`,
    retryable: true,
  };
}

export function notificationForOutcome(outcome: SaveOutcome): UserNotification {
  switch (outcome.kind) {
    case 'accepted':
      return {
        title: outcome.duplicate ? '资源库中已存在' : '已保存到 Serpent',
        message: outcome.duplicate
          ? '该文件已在当前资源库中，未重复导入。'
          : '已成功保存到当前资源库。',
        retryable: false,
      };
    case 'rejected':
      return describeRejectedOutcome(outcome.status, outcome.reason);
    case 'unreachable':
      return {
        title: '桌面端 Serpent 未启动',
        message: '请先启动 Serpent 桌面应用并打开资源库，再点击重试。',
        retryable: true,
      };
    case 'fetch_failed':
      return describeFetchFailedOutcome(outcome.reason);
  }
}
