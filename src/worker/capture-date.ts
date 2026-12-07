import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';


/**
 * Unified wall-clock capture date extraction, indexing, and SQL sorting helpers.
 */

export interface CaptureDateDbLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
  transaction?<T>(fn: () => T): () => T;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalWallClock(d: Date): string | null {
  if (Number.isNaN(d.valueOf())) return null;
  const year = d.getFullYear();
  if (year < 1971 || year > 2100) return null;
  return `${year}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Normalize an EXIF / container / ISO date string or Date object into a
 * comparable local wall-clock string `YYYY-MM-DDTHH:mm:ss`.
 */
export function normalizeWallClockDateTime(
  value: unknown,
  options?: { treatUtcZAsWallClock?: boolean },
): string | null {
  if (value instanceof Date) {
    return formatLocalWallClock(value);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^0000[:-]00[:-]00/u.test(trimmed)) return null;

  // 1. Explicit timezone offset: preserve shooting-location wall-clock time directly.
  const withOffset = /^(\d{4})[:-](\d{2})[:-](\d{2})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[+-]\d{2}:?\d{2})$/u.exec(trimmed);
  if (withOffset) {
    const [, y, m, d, hh, mm, ss] = withOffset;
    if (Number(y) < 1971) return null;
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  }

  // 2. Trailing 'Z' (UTC or Panasonic pseudo-UTC):
  const withZ = /^(\d{4})[:-](\d{2})[:-](\d{2})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/iu.exec(trimmed);
  if (withZ) {
    const [, y, m, d, hh, mm, ss] = withZ;
    if (Number(y) < 1971) return null;
    if (options?.treatUtcZAsWallClock) {
      return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    }
    return formatLocalWallClock(new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`));
  }

  // 3. Naive wall-clock timestamp (EXIF "YYYY:MM:DD HH:mm:ss" or ISO):
  const naive = /^(\d{4})[:-](\d{2})[:-](\d{2})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/u.exec(trimmed);
  if (naive) {
    const [, y, m, d, hh, mm, ss] = naive;
    if (Number(y) < 1971) return null;
    return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  }

  // 4. Date-only string:
  const dateOnly = /^(\d{4})[:-](\d{2})[:-](\d{2})$/u.exec(trimmed);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    if (Number(y) < 1971) return null;
    return `${y}-${m}-${d}T00:00:00`;
  }

  return formatLocalWallClock(new Date(trimmed));
}

/** Extract photo capture date from EXIF record with full multi-field fallback. */
export function extractPhotoCaptureDateFromExifRecord(
  record: Record<string, unknown>,
): string | null {
  const keys = [
    'DateTimeOriginal',
    'CreateDate',
    'DateTimeDigitized',
    'DateTime',
    'ModifyDate',
  ];
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) {
      const normalized = normalizeWallClockDateTime(record[key]);
      if (normalized) return normalized;
    }
  }
  return null;
}

const FAST_EXIF_EXTS = new Set(['.jpg', '.jpeg', '.jfif', '.tif', '.tiff', '.rw2', '.orf', '.dng']);

function readIfdAsciiDates(
  buf: Buffer,
  tiffStart: number,
  le: boolean,
  ifdOffset: number,
  out: Map<number, string>,
): number | null {
  const pos = tiffStart + ifdOffset;
  if (pos < tiffStart || pos + 2 > buf.length) return null;
  const count = le ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos);
  let exifSubIfd: number | null = null;
  for (let i = 0; i < count; i += 1) {
    const entry = pos + 2 + i * 12;
    if (entry + 12 > buf.length) break;
    const tag = le ? buf.readUInt16LE(entry) : buf.readUInt16BE(entry);
    const type = le ? buf.readUInt16LE(entry + 2) : buf.readUInt16BE(entry + 2);
    const num = le ? buf.readUInt32LE(entry + 4) : buf.readUInt32BE(entry + 4);
    if (tag === 0x8769) {
      exifSubIfd = le ? buf.readUInt32LE(entry + 8) : buf.readUInt32BE(entry + 8);
      continue;
    }
    if ((tag === 0x9003 || tag === 0x9004 || tag === 0x0132) && type === 2 && num >= 10 && num <= 64) {
      const valOff = num <= 4
        ? entry + 8
        : tiffStart + (le ? buf.readUInt32LE(entry + 8) : buf.readUInt32BE(entry + 8));
      if (valOff >= tiffStart && valOff + num <= buf.length) {
        const text = buf.subarray(valOff, valOff + num).toString('ascii').replace(/\0.*$/u, '').trim();
        if (text) out.set(tag, text);
      }
    }
  }
  return exifSubIfd;
}

/**
 * Ultra-fast (~0.1ms) capture-date reader for JPG/TIFF/RAW/HEIC without spawning
 * external tools: reads the first 128KB EXIF header, falling back to phone
 * IMG/VID filename timestamps (e.g. `IMG20210624105327.heic`).
 */
export function readFastPhotoCaptureDate(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (FAST_EXIF_EXTS.has(ext)) {
    let fd: number | undefined;
    try {
      fd = openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(131_072);
      const bytesRead = readSync(fd, buf, 0, buf.length, 0);
      const slice = buf.subarray(0, bytesRead);

      let tiffStart = -1;
      if (
        bytesRead >= 8
        && ((slice[0] === 0x49 && slice[1] === 0x49 && (slice[2] === 0x2a || slice[2] === 0x55))
          || (slice[0] === 0x4d && slice[1] === 0x4d && slice[3] === 0x2a))
      ) {
        tiffStart = 0;
      } else {
        const marker = slice.indexOf(Buffer.from('Exif\0\0', 'ascii'));
        if (marker >= 0 && marker + 14 <= bytesRead) {
          tiffStart = marker + 6;
        }
      }

      if (tiffStart >= 0 && tiffStart + 8 <= bytesRead) {
        const b0 = slice[tiffStart];
        const b1 = slice[tiffStart + 1];
        if ((b0 === 0x49 && b1 === 0x49) || (b0 === 0x4d && b1 === 0x4d)) {
          const le = b0 === 0x49;
          const ifd0Offset = le ? slice.readUInt32LE(tiffStart + 4) : slice.readUInt32BE(tiffStart + 4);
          const dates = new Map<number, string>();
          const exifSub = readIfdAsciiDates(slice, tiffStart, le, ifd0Offset, dates);
          if (exifSub !== null) {
            readIfdAsciiDates(slice, tiffStart, le, exifSub, dates);
          }
          for (const tag of [0x9003, 0x9004, 0x0132]) {
            const raw = dates.get(tag);
            if (raw) {
              const normalized = normalizeWallClockDateTime(raw);
              if (normalized) return normalized;
            }
          }
        }
      }
    } catch {
      // Fall through to filename timestamp.
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
    }
  }

  // Phone filename pattern: IMG20210624105327.heic / VID20211001074318.mp4 / IMG_20250620_143015.jpg
  const base = path.basename(filePath);
  const fnMatch = /(?:IMG|VID|PXL)[_-]?(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/iu.exec(base);
  if (fnMatch) {
    const [, y, m, d, hh, mm, ss] = fnMatch;
    if (Number(y) >= 1971 && Number(y) <= 2100) {
      return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
    }
  }
  return null;
}

function collectProbeTagRecords(probe: unknown): Record<string, unknown>[] {
  if (!probe || typeof probe !== 'object') return [];
  const root = probe as Record<string, unknown>;
  const out: Record<string, unknown>[] = [];
  const format = root.format;
  if (format && typeof format === 'object' && 'tags' in format) {
    const tags = (format as Record<string, unknown>).tags;
    if (tags && typeof tags === 'object') out.push(tags as Record<string, unknown>);
  }
  const streams = root.streams;
  if (Array.isArray(streams)) {
    for (const s of streams) {
      if (s && typeof s === 'object' && 'tags' in s) {
        const tags = (s as Record<string, unknown>).tags;
        if (tags && typeof tags === 'object') out.push(tags as Record<string, unknown>);
      }
    }
  }
  return out;
}

function findTagValue(records: readonly Record<string, unknown>[], names: readonly string[]): string | null {
  const want = new Set(names.map((n) => n.toLowerCase()));
  for (const rec of records) {
    for (const [k, v] of Object.entries(rec)) {
      if (want.has(k.toLowerCase()) && typeof v === 'string' && v.trim()) {
        return v.trim();
      }
    }
  }
  return null;
}

/**
 * Extract video wall-clock capture date from ffprobe JSON + optional filename:
 * 1. Panasonic Semi-Pro XML `<StartDate>` (explicit offset -> local wall-clock)
 * 2. Phone filename `VIDYYYYMMDDHHMMSS`
 * 3. Container `creation_time` / `date` (Panasonic pseudo-UTC vs true UTC handled)
 */
export function extractVideoCaptureDateFromProbe(
  probe: unknown,
  filename?: string,
): string | null {
  const records = collectProbeTagRecords(probe);

  const panasonicXml = findTagValue(records, ['com.panasonic.Semi-Pro.metadata.xml']);
  if (panasonicXml) {
    const match = /<StartDate>\s*([^<\s]+)\s*<\/StartDate>/iu.exec(panasonicXml);
    if (match?.[1]) {
      const normalized = normalizeWallClockDateTime(match[1]);
      if (normalized) return normalized;
    }
  }

  if (filename) {
    const vidMatch = /VID[_-]?(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/iu.exec(filename);
    if (vidMatch) {
      const [, y, m, d, hh, mm, ss] = vidMatch;
      if (Number(y) >= 1971 && Number(y) <= 2100) {
        return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
      }
    }
  }

  const rawCreation = findTagValue(records, [
    'com.apple.quicktime.creationdate',
    'creation_time',
    'date',
    'encoded_date',
  ]);
  if (!rawCreation) return null;

  const hasPanasonicTag = Boolean(panasonicXml)
    || records.some((r) =>
      Object.keys(r).some((k) => k.toLowerCase().includes('panasonic')),
    );
  const encoder = findTagValue(records, ['encoder']) ?? '';
  const isReencoded = /davinci|blackmagic|lavf|ffmpeg|handbrake|x264|x265|nvidia/iu.test(encoder);
  const isPanasonicPseudoUtc = hasPanasonicTag
    || (!isReencoded && Boolean(filename && /^PANA\d+\.mov$/iu.test(path.basename(filename))));

  return normalizeWallClockDateTime(rawCreation, {
    treatUtcZAsWallClock: isPanasonicPseudoUtc,
  });
}

/** Ensure the `asset_capture_dates` sidecar table exists. */
export function ensureCaptureDateTable(connection: CaptureDateDbLike): void {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS asset_capture_dates (
      revision_id TEXT PRIMARY KEY,
      captured_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_asset_capture_dates_captured_at
      ON asset_capture_dates (captured_at);
  `);
}

/** Upsert a normalized wall-clock capture date for a revision. */
export function upsertCapturedAt(
  connection: CaptureDateDbLike,
  revisionId: string,
  capturedAt: string | null | undefined,
): void {
  if (!capturedAt) return;
  const normalized = normalizeWallClockDateTime(capturedAt);
  if (!normalized) return;
  try {
    ensureCaptureDateTable(connection);
    connection
      .prepare(
        `INSERT INTO asset_capture_dates (revision_id, captured_at)
         VALUES (?, ?)
         ON CONFLICT(revision_id) DO UPDATE SET captured_at = excluded.captured_at`,
      )
      .run(revisionId, normalized);
  } catch {
    // Non-fatal on read-only connections.
  }
}

/**
 * On library open, ensure `asset_capture_dates` exists, backfill from any ready
 * `extracted_metadata` JSON artifacts, AND fast-scan EXIF headers / filenames
 * for all managed photos/HEICs not yet in `asset_capture_dates`.
 */
export function ensureAndBackfillCaptureDates(
  connection: CaptureDateDbLike,
  artifactsDir: string,
  libraryRoot?: string,
): void {
  try {
    ensureCaptureDateTable(connection);
    const stmt = connection.prepare(
      `INSERT OR IGNORE INTO asset_capture_dates (revision_id, captured_at) VALUES (?, ?)`,
    );

    // 1. Backfill from existing extracted_metadata artifacts.
    const missingArtifacts = connection
      .prepare(
        `SELECT ra.revision_id, ra.file_path
           FROM revision_artifacts ra
           JOIN assets a ON a.current_revision_id = ra.revision_id
          WHERE ra.kind = 'extracted_metadata'
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL
            AND ra.file_path IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM asset_capture_dates mcd WHERE mcd.revision_id = ra.revision_id
            )`,
      )
      .all() as Array<{ revision_id: string; file_path: string }>;

    const runArtifactBackfill = () => {
      for (const row of missingArtifacts) {
        try {
          const raw = readFileSync(path.join(artifactsDir, row.file_path), 'utf-8');
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          const candidate = parsed.captureDate ?? parsed.date;
          const normalized = normalizeWallClockDateTime(candidate);
          if (normalized) stmt.run(row.revision_id, normalized);
        } catch {
          // Ignore individual unreadable artifact JSON files.
        }
      }
    };
    if (missingArtifacts.length > 0) {
      if (connection.transaction) connection.transaction(runArtifactBackfill)();
      else runArtifactBackfill();
    }

    // 2. Fast EXIF header + filename scan for managed assets still missing from asset_capture_dates.
    if (libraryRoot) {
      const missingManaged = connection
        .prepare(
          `SELECT a.current_revision_id AS revision_id, a.relative_file_path
             FROM assets a
            WHERE a.location_kind = 'managed'
              AND a.deleted_at IS NULL
              AND a.current_revision_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM asset_capture_dates mcd WHERE mcd.revision_id = a.current_revision_id
              )`,
        )
        .all() as Array<{ revision_id: string; relative_file_path: string }>;

      const runFastBackfill = () => {
        for (const row of missingManaged) {
          const abs = path.join(libraryRoot, ...row.relative_file_path.split('/'));
          const captured = readFastPhotoCaptureDate(abs);
          if (captured) stmt.run(row.revision_id, captured);
        }
      };
      if (missingManaged.length > 0) {
        if (connection.transaction) connection.transaction(runFastBackfill)();
        else runFastBackfill();
      }
    }

    // 3. Re-arm Serpent's background exifr backfill when JPG/HEIC assets still lack full EXIF.
    try {
      connection
        .prepare(
          `DELETE FROM raw_metadata_backfill_state
            WHERE exhausted = 1
              AND EXISTS (
                SELECT 1 FROM assets a
                 WHERE a.deleted_at IS NULL
                   AND a.current_revision_id IS NOT NULL
                   AND a.availability = 'available'
                   AND (lower(a.relative_file_path) LIKE '%.jpg'
                        OR lower(a.relative_file_path) LIKE '%.jpeg'
                        OR lower(a.relative_file_path) LIKE '%.heic'
                        OR lower(a.relative_file_path) LIKE '%.heif')
                   AND NOT EXISTS (
                     SELECT 1 FROM revision_artifacts ra
                      WHERE ra.revision_id = a.current_revision_id
                        AND ra.kind = 'extracted_metadata'
                        AND ra.status = 'ready'
                        AND ra.invalidated_at IS NULL
                        AND ra.generator_version LIKE 'exifr@%'
                   )
              )`,
        )
        .run();
    } catch {
      // Table may not exist on older schemas; ignore.
    }
  } catch {
    // Non-fatal on read-only or degraded libraries.
  }
}

/** SQL scalar expression returning wall-clock captured_at or null. */
export const CAPTURED_AT_SELECT_EXPR =
  '(SELECT mcd.captured_at FROM asset_capture_dates mcd WHERE mcd.revision_id = a.current_revision_id)';

/** Build the SQL ORDER BY expression for `captured_at` with file-mtime fallback. */
export function buildCapturedAtSortSql(
  direction: 'ASC' | 'DESC',
  hasModifiedAt: boolean,
): string {
  const fallback = hasModifiedAt
    ? "COALESCE(strftime('%Y-%m-%dT%H:%M:%S', r.modified_at, 'localtime'), r.modified_at)"
    : "COALESCE(strftime('%Y-%m-%dT%H:%M:%S', a.created_at, 'localtime'), a.created_at)";
  return `COALESCE(${CAPTURED_AT_SELECT_EXPR}, ${fallback}) ${direction}, a.asset_id ASC`;
}
