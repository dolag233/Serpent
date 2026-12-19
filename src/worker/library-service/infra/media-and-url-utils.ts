import { loadSharp } from '../../../shared/load-sharp';
import { type ExrPlaneDescriptor, LibraryServiceError, type MediaExecutionContext, type MediaNativeMemoryEstimateInput, type OiioArtifactErrorCode, type SharpModule } from './domain-models-and-errors';
import { IMPORTED_THUMBNAIL_GENERATOR_PREFIX, IMPORTED_THUMBNAIL_NORMALIZATION_JOB } from '../../imported-thumbnail-policy';
import path from 'node:path';
import { lstat as lstatAsync } from 'node:fs/promises';
import { readImageDimensions } from '../../image-dimensions';
import { isNikonHighEfficiencyRaw } from '../../raw-embedded-thumbnail';
import { AUDIO_WAVEFORM_COVER_GENERATOR_TAG } from '../../../shared/audio-media';
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE } from '../../media-resource-guard';
import { type IcoPageSize, parseIcoPageSizes } from '../../ico-page';
import { extensionForRemoteContentType } from '../../remote-media-validation';
import { isIP } from 'node:net';
import type { LinkedFolderRule } from '../../../shared/asset-types';

let sharpModule: SharpModule | undefined;

export function requireSharp(): SharpModule {
  if (!sharpModule) {
    try {
      sharpModule = loadSharp() as SharpModule;
      // libvips keeps recently used input files open in its file cache. On
      // Windows an open handle blocks delete/rename, which breaks asset
      // trash/move/rename right after a thumbnail or palette was generated
      // (POSIX unlinks open files, so this never surfaced on macOS). Keep the
      // decoded-operation cache but never hold source files open. Keep the
      // memory cache bounded as well: this Worker is the owner of all open
      // libraries and must not let libvips retain a large batch after a wave.
      sharpModule.cache?.({ files: 0, memory: 32, items: 128 });
      // Two queue jobs are allowed, but each libvips operation gets one native
      // worker. Without this, Sharp's default is roughly one thread per CPU
      // core per image and queue-level bounds still oversubscribe the machine.
      sharpModule.concurrency?.(1);
    } catch (error) {
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'SHARP_UNAVAILABLE',
        cause: error,
      });
    }
  }
  return sharpModule;
}

export const SHARP_VERSION = '0.35.3';

/** Bumped when GIF still-page selection changes so stale black page-0 thumbs requeue. */
export const SHARP_THUMBNAIL_GENERATOR = `sharp@${SHARP_VERSION}-gifstill1`;

/** RAW cards may use a bounded embedded JPEG instead of demosaicing the sensor frame. */
export const RAW_EMBEDDED_THUMBNAIL_GENERATOR = `raw-embedded-jpeg@2;sharp@${SHARP_VERSION};max=512`;

/** Full-resolution embedded camera JPEG viewer artifact for TicoRAW / unsupported-codec RAW files. */
export const RAW_EMBEDDED_VIEWER_GENERATOR_PREFIX = `raw-embedded-viewer-jpeg@1;sharp@${SHARP_VERSION};jpeg95-srgb;`;

/** Eagle/Billfish imports publish a copy immediately, then normalize in the background. */
export const IMPORTED_THUMBNAIL_GENERATOR = `${IMPORTED_THUMBNAIL_GENERATOR_PREFIX};sharp@${SHARP_VERSION};max=512;still1`;

/** Animated imported previews stay byte-for-byte intact but still need a durable completion marker. */
export const IMPORTED_ANIMATED_THUMBNAIL_GENERATOR = `${IMPORTED_THUMBNAIL_GENERATOR_PREFIX};preserved-animated@1`;

export function isTiffExtension(extensionOrFileName: string): boolean {
  const extension = extensionOrFileName.startsWith('.')
    ? extensionOrFileName.toLowerCase()
    : path.extname(extensionOrFileName).toLowerCase();
  return extension === '.tif' || extension === '.tiff';
}

export async function inspectMediaNativeInput(
  assetPath: string,
  execution: MediaExecutionContext,
): Promise<MediaNativeMemoryEstimateInput> {
  let sourceByteSize = execution.sourceByteSize;
  if (!Number.isSafeInteger(sourceByteSize) || sourceByteSize! <= 0) {
    try {
      sourceByteSize = Number((await lstatAsync(assetPath)).size);
    } catch {
      sourceByteSize = null;
    }
  }

  let sourceWidth = execution.sourceWidth;
  let sourceHeight = execution.sourceHeight;
  if (
    !Number.isSafeInteger(sourceWidth)
    || !Number.isSafeInteger(sourceHeight)
    || sourceWidth! <= 0
    || sourceHeight! <= 0
  ) {
    const dimensions = await readImageDimensions(assetPath);
    sourceWidth = dimensions?.width ?? null;
    sourceHeight = dimensions?.height ?? null;
  }

  return { sourceByteSize, width: sourceWidth, height: sourceHeight };
}

// A generator writes the final artifact before committing its DB row. Keep
// recently-created unreferenced files out of the open-time sweep so a live
// media job cannot be mistaken for a crash orphan; the next reconciliation
// will remove it if it never becomes referenced.
export const ORPHAN_ARTIFACT_GRACE_MS = 5 * 60_000;

export const NORMALIZATION_TEMP_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/u;

export const NORMALIZATION_MEMORY_INPUT_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Serpent-x9xu / Serpent-87pd: the current browse/search page size
 * (BROWSE_PAGE_SIZE = 100). The `visible` thumbnail wave must cover the
 * window the user is looking at so a freshly imported library shows the
 * current page first while the import flood (mutation 300) fills in behind.
 * Bounded: a page is never more than this many assets, so the visible wave
 * cannot starve the rest of the catalogue.
 */
export const THUMBNAIL_VISIBLE_PAGE_SIZE = 100;

export const OIIO_VERSION = '3.1.12.0';

export function rawViewerGeneratorPrefix(assetPath: string): string {
  if (isNikonHighEfficiencyRaw(assetPath)) {
    return RAW_EMBEDDED_VIEWER_GENERATOR_PREFIX;
  }
  const arwSettings = path.extname(assetPath).toLowerCase() === '.arw'
    ? '-ppg-neutral-histogram1'
    : '';
  return `oiio@${OIIO_VERSION};raw-viewer-full-jpeg95${arwSettings}-srgb;`;
}

export const FFMPEG_VERSION = '8.1';

/**
 * Serpent-308675: media jobs run under full-decoder CPU saturation, where the
 * single Worker thread can stall well past a 15s lease between heartbeat
 * ticks. Media-job leases use their own longer window (heartbeat = 1/3 of it)
 * so transient stalls don't fail-and-requeue live work. Scoped to media jobs
 * on purpose: the writer lease keeps its short window for fast crash
 * reclaim.
 */
export const MEDIA_JOB_LEASE_DURATION_MS = 60_000;

export const MEDIA_RESOURCE_RETRY_DELAY_MS = 30_000;

export const RAW_IMAGE_METADATA_RETRY_DELAY_MS = 30_000;

export const RAW_IMAGE_METADATA_MAX_ATTEMPTS = 3;

export const EMBEDDED_IMAGE_METADATA_GENERATOR = 'exifr@7.1.3;embedded-image-metadata-v2';

export const FFMPEG_METADATA_GENERATOR = `ffprobe@${FFMPEG_VERSION};embedded-metadata-v1`;

/** Opaque ≈4:3 light-stage covers (Serpent-dxk); stale strip/dark covers requeue. */
export const AUDIO_WAVEFORM_GENERATOR = `ffmpeg@${FFMPEG_VERSION}+${AUDIO_WAVEFORM_COVER_GENERATOR_TAG}`;

export const VIDEO_PROXY_SCALE_FILTER =
  'scale=w=min(720\\,iw):h=min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2';

export const SERPENT_OCIO_CONFIG = 'ocio://studio-config-v4.0.0_aces-v2.0_ocio-v2.5';

/**
 * Escape a local path before embedding it in an FFmpeg filtergraph option.
 *
 * FFmpeg parses filter options after the process has already received the
 * argument, so passing a Windows path as a normal argv value is not enough:
 * the drive-letter colon is treated as an option separator and backslashes
 * are interpreted as filter escapes. Normalising separators and escaping the
 * remaining filter metacharacters keeps bundled font paths valid on both
 * Windows and POSIX.
 */
export const DISPLAY_PREVIEW_KIND_SQL = `CASE
            WHEN LOWER(a.relative_file_path) LIKE '%.mp4'
              OR LOWER(a.relative_file_path) LIKE '%.webm'
              OR LOWER(a.relative_file_path) LIKE '%.mov'
              OR LOWER(a.relative_file_path) LIKE '%.avi'
              OR LOWER(a.relative_file_path) LIKE '%.wmv'
              OR LOWER(a.relative_file_path) LIKE '%.mkv'
              OR LOWER(a.relative_file_path) LIKE '%.m4v'
              OR LOWER(a.relative_file_path) LIKE '%.flv'
              OR LOWER(a.relative_file_path) LIKE '%.serpentvideo'
            THEN 'video_poster'
            ELSE 'thumbnail'
          END`;

export const DISPLAY_PREVIEW_NORMALIZED_KIND_SQL = `CASE
            WHEN a.normalized_extension IN ('.mp4', '.webm', '.mov', '.avi', '.wmv', '.mkv', '.m4v', '.flv', '.serpentvideo')
            THEN 'video_poster'
            ELSE 'thumbnail'
          END`;

/** One browser-paintable preview per asset. JPEG wins over a 16-bit PNG sibling. */
export function pngBitDepth(filePath: string): number | null {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const header = Buffer.alloc(26);
    if (readSync(fd, header, 0, header.length, 0) < header.length) return null;
    if (header.subarray(0, 8).toString('latin1') !== '\x89PNG\r\n\x1a\n') return null;
    if (header.subarray(12, 16).toString('latin1') !== 'IHDR') return null;
    return header[24] ?? null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function singleDisplayArtifactJoin(
  alias: string,
  statusSql: string,
  hasNormalizedExtension = false,
): string {
  // Prefer a ready display artifact over a later failed/pending row so a
  // terminal model-thumbnail failure stays visible without hiding a good card.
  const statusRank = statusSql.includes('chosen.status')
    ? `CASE chosen.status
                WHEN 'ready' THEN 0
                WHEN 'pending' THEN 1
                WHEN 'generating' THEN 1
                WHEN 'failed' THEN 2
                ELSE 3
              END,`
    : '';
  const previewKindSql = hasNormalizedExtension
    ? DISPLAY_PREVIEW_NORMALIZED_KIND_SQL
    : DISPLAY_PREVIEW_KIND_SQL;
  return `LEFT JOIN revision_artifacts ${alias}
           ON ${alias}.artifact_id = (
             SELECT chosen.artifact_id
               FROM revision_artifacts chosen
              WHERE chosen.revision_id = a.current_revision_id
                AND chosen.kind = ${previewKindSql}
                ${statusSql}
                AND chosen.invalidated_at IS NULL
              ORDER BY ${statusRank}
              CASE chosen.mime_type
                WHEN 'image/jpeg' THEN 0
                WHEN 'image/webp' THEN 1
                WHEN 'image/png' THEN 2
                ELSE 3
              END,
              chosen.rowid DESC
              LIMIT 1
           )`;
}

/**
 * `, source_width, source_height` select columns: the original's pixel size
 * from its extracted-metadata artifact. Scalar subqueries (never a JOIN), so a
 * caller can never see the same asset twice. Used to decide whether a small
 * image is drawn straight from the original file (`isSourceDirectPreview`),
 * which is how the browse grid shows images that have no thumbnail artifact.
 */
export function sourceDimensionColumnsSql(
  artifactColumns: { has(name: string): boolean },
  assetAlias = 'a',
): string {
  if (!artifactColumns.has('width') || !artifactColumns.has('height')) {
    return ', NULL AS source_width, NULL AS source_height';
  }
  const statusSql = artifactColumns.has('status')
    ? "AND source_metadata.status = 'ready'"
    : '';
  const dimension = (column: 'width' | 'height'): string =>
    `(SELECT source_metadata.${column}
        FROM revision_artifacts source_metadata
       WHERE source_metadata.revision_id = ${assetAlias}.current_revision_id
         AND source_metadata.kind = 'extracted_metadata'
         ${statusSql}
         AND source_metadata.invalidated_at IS NULL
       ORDER BY source_metadata.generated_at DESC
       LIMIT 1)`;
  return `,
       ${dimension('width')} AS source_width,
       ${dimension('height')} AS source_height`;
}

export function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replaceAll('\\', '/')
    .replaceAll(':', '\\:')
    .replaceAll("'", "\\'");
}

/**
 * Keep decoder and filter threads bounded for every bundled FFmpeg invocation.
 * Encoder-specific `-threads` settings remain untouched; this only adds the
 * input decoder and filter limits before the first `-i`. ffprobe is excluded
 * because it does not decode a video frame in these call sites.
 */
export function constrainFfmpegDecoderArgs(command: string, args: string[]): string[] {
  const executable = path.basename(command).toLowerCase();
  if (executable.includes('ffprobe')) return args;
  const inputIndex = args.indexOf('-i');
  if (inputIndex < 0) return args;
  const hasDecoderThreads = args.some((arg, index) => arg === '-threads:v' && index + 1 < args.length);
  const hasFilterThreads = args.some((arg, index) => arg === '-filter_threads' && index + 1 < args.length);
  const hasComplexFilterThreads = args.some((arg, index) => arg === '-filter_complex_threads' && index + 1 < args.length);
  const limits: string[] = [];
  if (!hasDecoderThreads) limits.push('-threads:v', '1');
  if (!hasFilterThreads) limits.push('-filter_threads', '1');
  if (!hasComplexFilterThreads) limits.push('-filter_complex_threads', '1');
  return limits.length === 0
    ? args
    : [...args.slice(0, inputIndex), ...limits, ...args.slice(inputIndex)];
}

export const MEDIA_JOB_KINDS = [
  'generate_thumbnail',
  'generate_video_poster',
  'extract_metadata',
  'generate_contact_sheet',
  'generate_webm_proxy',
  'generate_audio_proxy',
  'extract_palette',
] as const;

export function safeMediaJobErrorDetail(errorCode: string): string {
  switch (errorCode) {
    case MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE:
      return 'The system is under memory pressure. Media previews will retry after the load settles.';
    case 'FFMPEG_REQUIRED':
      return 'The media component needed for video thumbnails is unavailable. Reinstall or repair Serpent.';
    case 'OIIO_REQUIRED':
      return 'The OpenImageIO component is unavailable. Reinstall or repair Serpent.';
    case 'STALE_REVISION':
      return 'The source changed before media processing finished. Retry the current revision.';
    case 'RAW_METADATA_EXTRACTION_FAILED':
      return 'Camera metadata extraction failed; the job will retry after a backoff.';
    case 'PALETTE_SOURCE_NOT_READY':
      return 'The current preview image is not ready. Regenerate the thumbnail or video poster first.';
    case 'PALETTE_EXTRACTION_FAILED':
      return 'Local palette extraction failed. See the local Serpent log for diagnostic details.';
    case IMPORTED_THUMBNAIL_NORMALIZATION_JOB:
      return 'The imported preview could not be normalized. The original imported preview remains available.';
    default:
      return 'Media processing failed. See the local Serpent log for diagnostic details.';
  }
}

/**
 * `oiiotool --info -v -a` reports each EXR part as `subimage N`. Depending on
 * the OIIO version and EXR writer, the name is either on that header in
 * parentheses or in a following `name:`/`oiio:subimagename:` metadata line.
 * Keep the parser deliberately conservative: an unfamiliar OIIO build still
 * gets a usable Part 0 preview rather than a guessed channel name.
 */
export function parseExrPlaneDescriptors(output: string): ExrPlaneDescriptor[] {
  const planes = new Map<number, { index: number; name?: string }>();
  let currentIndex: number | null = null;
  for (const line of output.split(/\r?\n/u)) {
    const header = /^\s*subimage\s+(\d+)(?:\s*\(([^)]+)\))?\s*:?/iu.exec(line);
    if (header) {
      const index = Number(header[1]);
      if (!Number.isSafeInteger(index) || index < 0) {
        currentIndex = null;
        continue;
      }
      const name = header[2]?.trim();
      planes.set(index, { index, ...(name ? { name } : {}) });
      currentIndex = index;
      continue;
    }

    if (currentIndex === null) continue;
    const metadataName = /^\s*(?:name|oiio:subimagename):\s*"([^"]+)"\s*$/iu.exec(line);
    const name = metadataName?.[1]?.trim();
    if (name) planes.set(currentIndex, { index: currentIndex, name });
  }
  return planes.size > 0
    ? [...planes.values()]
      .sort((left, right) => left.index - right.index)
      .map(({ index, name }) => ({
        index,
        label: name ? `Part ${index}: ${name}` : `Part ${index}`,
      }))
    : [{ index: 0, label: 'Part 0' }];
}

export function readIcoPageSizesFromPath(assetPath: string): IcoPageSize[] {
  const handle = openSync(assetPath, 'r');
  try {
    const header = Buffer.alloc(6);
    if (readSync(handle, header, 0, header.length, 0) !== header.length) return [];
    const count = header.readUInt16LE(4);
    // An ICO directory is tiny. Guard the allocation if a malformed file
    // contains an unreasonable entry count.
    if (count === 0 || count > 1024) return [];
    const directory = Buffer.alloc(6 + count * 16);
    header.copy(directory, 0);
    if (readSync(handle, directory, 6, count * 16, 6) !== count * 16) return [];
    return parseIcoPageSizes(directory);
  } finally {
    closeSync(handle);
  }
}

export class OiioInvocationError extends Error {
  constructor(
    readonly artifactErrorCode: OiioArtifactErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'OiioInvocationError';
  }
}

export const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;

export const DOWNLOAD_TIMEOUT_MS = 30_000;

export const MAX_DOWNLOAD_REDIRECTS = 30;

export function extensionForContentType(contentType: string): string | undefined {
  return extensionForRemoteContentType(contentType.toLowerCase());
}

export function cleanFilename(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\x00-\x1f<>:"/\\|?*\x7f]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim() || 'download';
}

export function prohibitedIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224;
}

export function prohibitedIpAddress(rawAddress: string): boolean {
  const address = rawAddress.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0]!;
  const family = isIP(address);
  if (family === 4) return prohibitedIpv4(address);
  if (family !== 6) return true;

  let normalized = address;
  const dottedTail = normalized.match(/(\d+\.\d+\.\d+\.\d+)$/u)?.[1];
  if (dottedTail) {
    const octets = dottedTail.split('.').map(Number);
    normalized = normalized.slice(0, -dottedTail.length) +
      `${((octets[0]! << 8) | octets[1]!).toString(16)}:${((octets[2]! << 8) | octets[3]!).toString(16)}`;
  }
  const [leftText, rightText = ''] = normalized.split('::');
  const left = leftText ? leftText.split(':') : [];
  const right = rightText ? rightText.split(':') : [];
  const missing = 8 - left.length - right.length;
  const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right]
    .map((group) => Number.parseInt(group || '0', 16));
  if (groups.length !== 8 || groups.some((group) => !Number.isInteger(group))) return true;
  if (groups.every((group) => group === 0)) return true;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
  const first = groups[0]!;
  if ((first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xffc0) === 0xfec0 ||
      (first & 0xff00) === 0xff00 ||
      (first === 0x2001 && groups[1] === 0x0db8)) return true;
  const embeddedV4 = groups.slice(0, 5).every((group) => group === 0) &&
    (groups[5] === 0 || groups[5] === 0xffff);
  if (embeddedV4) {
    const ipv4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
    return prohibitedIpv4(ipv4);
  }
  return false;
}

export function parseContentDispositionFilename(header: string): string | undefined {
  const utf8Match = header.match(/filename\*=(?:UTF-8'')?([^;]+)/i);
  if (utf8Match?.[1]) {
    return decodeURIComponent(utf8Match[1].trim());
  }
  const match = header.match(/filename="?([^";\n]+)"?/i);
  if (match?.[1]) {
    return match[1].trim();
  }
  return undefined;
}

export function filenameFromUrl(urlString: string, contentType?: string): string {
  try {
    const url = new URL(urlString);
    const name = path.posix.basename(url.pathname);
    if (name && name !== '/') return cleanFilename(name);
  } catch {
    // Invalid URL; fall through to default.
  }
  const ext = contentType ? (extensionForContentType(contentType) ?? '') : '';
  return `download${ext}`;
}

export function sanitizedUrlForDiagnostic(urlString: string): string {
  try {
    const url = new URL(urlString);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

export function sanitizedUrlDiagnosticText(value: string): string {
  return value.replace(/https?:\/\/[^\s"'<>]+/giu, (candidate) =>
    sanitizedUrlForDiagnostic(candidate));
}

export function sanitizedUrlDiagnosticError(error: unknown, depth = 0): Error {
  if (depth > 5) return new Error('URL import error chain truncated.');
  if (!(error instanceof Error)) {
    return new Error(sanitizedUrlDiagnosticText(String(error)));
  }
  const sanitized = new Error(sanitizedUrlDiagnosticText(error.message));
  sanitized.name = error.name;
  if (error.stack) sanitized.stack = sanitizedUrlDiagnosticText(error.stack);
  const original = error as Error & { code?: unknown; reason?: unknown };
  const copy = sanitized as Error & { code?: string; reason?: string; cause?: unknown };
  if (typeof original.code === 'string') copy.code = original.code;
  if (typeof original.reason === 'string') copy.reason = original.reason;
  if (error.cause !== undefined) {
    copy.cause = sanitizedUrlDiagnosticError(error.cause, depth + 1);
  }
  return sanitized;
}

export const DEFAULT_LINKED_FOLDER_RULES: ReadonlyArray<Omit<LinkedFolderRule, 'ruleId'>> = [
  ...['.git', 'node_modules', '.svn', '.hg', '__pycache__'].map((pattern) => ({
    action: 'exclude' as const, target: 'folder' as const, pattern, enabled: true,
  })),
  ...['.DS_Store', 'Thumbs.db', 'desktop.ini'].map((pattern) => ({
    action: 'exclude' as const, target: 'filename' as const, pattern, enabled: true,
  })),
];

export const DEFAULT_IGNORED_ASSET_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '__pycache__',
  'node_modules',
]);

export const DEFAULT_IGNORED_ASSET_FILES = new Set([
  '.ds_store',
  'desktop.ini',
  'thumbs.db',
]);

export const ALWAYS_IGNORED_ASSET_FILES = new Set([
  '.ds_store',
  'desktop.ini',
  'thumbs.db',
]);

export function isDefaultIgnoredAssetEntry(name: string, kind: 'directory' | 'file'): boolean {
  const normalized = name.toLocaleLowerCase('en-US');
  if (kind === 'directory') return DEFAULT_IGNORED_ASSET_DIRECTORIES.has(normalized);
  if (normalized.startsWith('.serpent-text-edit-') && normalized.endsWith('.tmp')) {
    return true;
  }
  return DEFAULT_IGNORED_ASSET_FILES.has(normalized) || normalized.startsWith('._');
}

export function isAlwaysIgnoredAssetPath(relativePath: string): boolean {
  const filename = relativePath.replaceAll('\\', '/').split('/').filter(Boolean).at(-1);
  if (!filename) return false;
  const normalized = filename.toLocaleLowerCase('en-US');
  return ALWAYS_IGNORED_ASSET_FILES.has(normalized) || normalized.startsWith('._');
}

/**
 * Rescue happens only after the normal database and verified backups failed,
 * so counting the physical source files here is both useful for the report
 * and outside the large-library open/import hot path. Symlinks and Serpent's
 * filesystem noise are excluded to match the managed-source reconciler.
 */
export function countRecoverableAssetFiles(assetsRoot: string): number {
  let count = 0;
  const visit = (directory: string, relativeDirectory: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory() && isDefaultIgnoredAssetEntry(entry.name, 'directory')) continue;
      const relativePath = relativeDirectory === ''
        ? entry.name
        : `${relativeDirectory}/${entry.name}`;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath, relativePath);
      } else if (entry.isFile() && !isAlwaysIgnoredAssetPath(relativePath)) {
        count += 1;
      }
    }
  };
  visit(assetsRoot, '');
  return count;
}
