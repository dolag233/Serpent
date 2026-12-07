import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import {
  extractPhotoCaptureDateFromExifRecord,
  extractVideoCaptureDateFromProbe,
  upsertCapturedAt,
} from '../../src/worker/capture-date';
import { DEFAULT_SORT_FIELD, PRIMARY_SORT_FIELDS } from '../../src/renderer/SortModeControl';

const tempRoots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  while (services.length > 0) {
    try { services.pop()!.closeAll(); } catch { /* best effort */ }
  }
  while (tempRoots.length > 0) {
    try { rmSync(tempRoots.pop()!, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

describe('unified capture date extraction & sort', () => {
  it('registers captured_at in primary sorts while preserving upstream default sort', () => {
    expect(DEFAULT_SORT_FIELD).toBe('name');
    expect(PRIMARY_SORT_FIELDS).toContain('captured_at');
  });

  it('extracts photo EXIF dates with multi-field fallback and rejects zero dates', () => {
    expect(extractPhotoCaptureDateFromExifRecord({
      DateTimeOriginal: '2025:06:20 14:30:15',
      DateTime: '2026:12:06 00:00:00',
    })).toBe('2025-06-20T14:30:15');

    expect(extractPhotoCaptureDateFromExifRecord({
      DateTimeOriginal: '0000:00:00 00:00:00',
      DateTimeDigitized: '2025:03:11 09:05:00',
    })).toBe('2025-03-11T09:05:00');

    expect(extractPhotoCaptureDateFromExifRecord({
      ModifyDate: '2024:10:01 18:22:33',
    })).toBe('2024-10-01T18:22:33');
  });

  it('extracts video wall-clock capture dates across Panasonic XML, phone VID, and UTC', () => {
    // 1. Panasonic Semi-Pro XML <StartDate> (preserves shooting location wall-clock)
    expect(extractVideoCaptureDateFromProbe({
      format: {
        tags: {
          creation_time: '2026-02-21T16:48:45.000000Z',
          'com.panasonic.Semi-Pro.metadata.xml': '<ClipMain><Shoot><StartDate>2026-02-21T16:48:45+08:00</StartDate></Shoot></ClipMain>',
        },
      },
    }, 'PANA1261.MOV')).toBe('2026-02-21T16:48:45');

    // 2. Panasonic raw camera .MOV pseudo-UTC without XML
    expect(extractVideoCaptureDateFromProbe({
      format: { tags: { creation_time: '2026-02-21T16:48:45.000000Z' } },
    }, 'PANA1261.MOV')).toBe('2026-02-21T16:48:45');

    // 2b. DaVinci/FFmpeg re-exported PANA*.mp4 uses true UTC (not Panasonic pseudo-UTC)
    const davinciExpected = new Date('2026-02-21T12:56:04.000000Z');
    const pad2 = (n: number) => String(n).padStart(2, '0');
    const davinciLocal = `${davinciExpected.getFullYear()}-${pad2(davinciExpected.getMonth() + 1)}-${pad2(davinciExpected.getDate())}T${pad2(davinciExpected.getHours())}:${pad2(davinciExpected.getMinutes())}:${pad2(davinciExpected.getSeconds())}`;
    expect(extractVideoCaptureDateFromProbe({
      format: {
        tags: {
          creation_time: '2026-02-21T12:56:04.000000Z',
          encoder: 'Blackmagic Design DaVinci Resolve Studio',
        },
      },
    }, 'PANA1323.mp4')).toBe(davinciLocal);

    // 3. Phone VID filename
    expect(extractVideoCaptureDateFromProbe({
      format: { tags: { creation_time: '2021-09-30T23:43:18.000000Z' } },
    }, 'VID20211001074318.mp4')).toBe('2021-10-01T07:43:18');

    // 4. Explicit timezone offset
    expect(extractVideoCaptureDateFromProbe({
      format: { tags: { creation_time: '2025-05-03T15:10:00+02:00' } },
    }, 'P5030375.mp4')).toBe('2025-05-03T15:10:00');
  });

  it('sorts assets by captured_at with file-mtime fallback for unstamped files', () => {
    const parentDir = mkdtempSync(path.join(tmpdir(), 'serpent-capture-date-'));
    tempRoots.push(parentDir);

    const service = new LibraryService();
    services.push(service);

    const created = service.createLibrary({
      displayName: '相册测试',
      selectedParentPath: parentDir,
    });
    const libPath = created.libraryPath;
    mkdirSync(path.join(libPath, 'Assets', '2025'), { recursive: true });

    const pEarly = path.join(libPath, 'Assets', '2025', 'z_early.jpg');
    const pMid = path.join(libPath, 'Assets', '2025', 'm_screenshot.png');
    const pLate = path.join(libPath, 'Assets', '2025', 'a_late.jpg');

    writeFileSync(pEarly, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    writeFileSync(pMid, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(pLate, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    // Intentionally invert mtimes vs capture dates:
    // z_early has newest mtime (2026-12-06) but earliest capture date (2025-06-20)
    utimesSync(pEarly, new Date('2026-12-06T12:00:00Z'), new Date('2026-12-06T12:00:00Z'));
    // m_screenshot has NO capture date, so it falls back to mtime (2025-11-22)
    utimesSync(pMid, new Date('2025-11-22T04:00:00Z'), new Date('2025-11-22T04:00:00Z'));
    // a_late has oldest mtime (2025-01-01) but latest capture date (2026-02-21)
    utimesSync(pLate, new Date('2025-01-01T00:00:00Z'), new Date('2025-01-01T00:00:00Z'));

    const refreshed = service.refreshManagedAssets(created.libraryId, { includeAssets: true });
    const byName = new Map(refreshed.assets.map((a) => [a.displayName, a]));

    // Populate asset_capture_dates for z_early and a_late (leaving m_screenshot unstamped).
    const conn = (service as unknown as {
      openById: Map<string, { connection: Parameters<typeof upsertCapturedAt>[0] }>;
    }).openById.get(created.libraryId)!.connection;

    upsertCapturedAt(conn, byName.get('z_early.jpg')!.currentRevisionId, '2025-06-20T10:00:00');
    upsertCapturedAt(conn, byName.get('a_late.jpg')!.currentRevisionId, '2026-02-21T16:48:45');

    const asc = service.searchAssets({
      libraryId: created.libraryId,
      sort: { field: 'captured_at', order: 'asc' },
    });
    expect(asc.items.map((i) => i.displayName)).toEqual([
      'z_early.jpg',
      'm_screenshot.png',
      'a_late.jpg',
    ]);

    const desc = service.searchAssets({
      libraryId: created.libraryId,
      sort: { field: 'captured_at', order: 'desc' },
    });
    expect(desc.items.map((i) => i.displayName)).toEqual([
      'a_late.jpg',
      'm_screenshot.png',
      'z_early.jpg',
    ]);
  });
});
