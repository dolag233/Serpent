import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { loadSharp } from '../../src/shared/load-sharp';
import { readImageDimensions, readImageDimensionsSync } from '../../src/worker/image-dimensions';
import { LibraryService } from '../../src/worker/library-service';
import {
  extractRawEmbeddedThumbnail,
  isNikonHighEfficiencyRaw,
  NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY,
  NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR,
  RAW_EMBEDDED_VIEWER_MAX_BYTES,
} from '../../src/worker/raw-embedded-thumbnail';
import { importNoConflict } from './import-no-conflict';

const require = createRequire(import.meta.url);

interface RawSqliteDb {
  close(): void;
  prepare(source: string): {
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): { changes: number };
  };
}

const Database = require('better-sqlite3') as new (filename: string) => RawSqliteDb;

type SharpFactory = (input?: Buffer | string | {
  create: {
    width: number;
    height: number;
    channels: 3;
    background: { r: number; g: number; b: number };
  };
}) => {
  jpeg(options?: { quality?: number }): { toBuffer(): Promise<Buffer> };
  metadata(): Promise<{ width?: number; height?: number; format?: string }>;
  raw(): { toBuffer(): Promise<Buffer> };
};

const sharp = loadSharp() as unknown as SharpFactory;

interface SyntheticNikonNefOptions {
  fullJpeg: Buffer;
  smallPreviewJpeg?: Buffer;
  makerPreviewJpeg?: Buffer;
  nefCompression?: number | null;
  useRelocated0x51?: boolean;
  jpegXsBitstream?: boolean;
  orientation?: number;
  sensorWidth?: number;
  sensorHeight?: number;
}

/**
 * Construct a spec-accurate little-endian Nikon NEF container matching Z8/Z9/Zf/Z6III:
 * - IFD#0: SubfileType=1 (160x120), Orientation, SubIFDs (0x014a -> [SubIFD#0, SubIFD#1, SubIFD#2]), ExifIFD (0x8769)
 * - SubIFD#0: SubfileType=1, Compression=6, JpgFromRawStart (0x0201), JpgFromRawLength (0x0202) -> fullJpeg
 * - SubIFD#1: SubfileType=0, ImageWidth, ImageHeight, Compression=34713, StripOffsets (0x0111) -> RAW bitstream
 * - SubIFD#2 (optional): smaller reduced-resolution JPEG preview
 * - ExifIFD -> 0x927c "Nikon\0" Type-3 MakerNote (embedded TIFF at +10) with 0x0051 / 0x0093 NEFCompression & 0x0011 PreviewIFD
 */
function buildSyntheticNikonNef(options: SyntheticNikonNefOptions): Buffer {
  const sensorWidth = options.sensorWidth ?? 8280;
  const sensorHeight = options.sensorHeight ?? 5520;
  const orientation = options.orientation ?? 1;
  const rawBitstream = options.jpegXsBitstream
    ? Buffer.from([0xff, 0x10, 0xff, 0x50, 0x00, 0x08, 0x01, 0x02, 0x03, 0x04, 0xff, 0x51])
    : Buffer.from([0x49, 0x92, 0xa4, 0x33, 0x7c, 0x18, 0x00, 0xe1, 0x55, 0xaa, 0x12, 0x34]);

  const chunks: Buffer[] = [];
  let cursor = 0;
  const alloc = (size: number): { buf: Buffer; offset: number } => {
    const aligned = size + (size % 2);
    const buf = Buffer.alloc(aligned);
    const offset = cursor;
    chunks.push(buf);
    cursor += aligned;
    return { buf, offset };
  };

  const writeEntry = (
    table: Buffer,
    index: number,
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number,
  ) => {
    const pos = 2 + index * 12;
    table.writeUInt16LE(tag, pos);
    table.writeUInt16LE(type, pos + 2);
    table.writeUInt32LE(count, pos + 4);
    if (type === 3 && count === 1) {
      table.writeUInt16LE(valueOrOffset, pos + 8);
    } else {
      table.writeUInt32LE(valueOrOffset, pos + 8);
    }
  };

  // TIFF Header at 0
  const header = alloc(8);
  header.buf.write('II', 0, 'ascii');
  header.buf.writeUInt16LE(42, 2);

  // Payloads first so offsets are finalized
  const fullJpegSlot = alloc(options.fullJpeg.length);
  options.fullJpeg.copy(fullJpegSlot.buf);

  const smallJpegSlot = options.smallPreviewJpeg
    ? alloc(options.smallPreviewJpeg.length)
    : null;
  if (smallJpegSlot && options.smallPreviewJpeg) {
    options.smallPreviewJpeg.copy(smallJpegSlot.buf);
  }

  const rawSlot = alloc(rawBitstream.length);
  rawBitstream.copy(rawSlot.buf);

  // SubIFD#0: Full-resolution JpgFromRaw
  const subIfd0 = alloc(2 + 4 * 12 + 4);
  subIfd0.buf.writeUInt16LE(4, 0);
  writeEntry(subIfd0.buf, 0, 0x00fe, 4, 1, 1);
  writeEntry(subIfd0.buf, 1, 0x0103, 3, 1, 6);
  writeEntry(subIfd0.buf, 2, 0x0201, 4, 1, fullJpegSlot.offset);
  writeEntry(subIfd0.buf, 3, 0x0202, 4, 1, options.fullJpeg.length);

  // SubIFD#1: Full-resolution sensor RAW frame
  const subIfd1 = alloc(2 + 5 * 12 + 4);
  subIfd1.buf.writeUInt16LE(5, 0);
  writeEntry(subIfd1.buf, 0, 0x00fe, 4, 1, 0);
  writeEntry(subIfd1.buf, 1, 0x0100, 4, 1, sensorWidth);
  writeEntry(subIfd1.buf, 2, 0x0101, 4, 1, sensorHeight);
  writeEntry(subIfd1.buf, 3, 0x0103, 3, 1, 34713);
  writeEntry(subIfd1.buf, 4, 0x0111, 4, 1, rawSlot.offset);

  // SubIFD#2 (optional): smaller preview JPEG to verify largest-JPEG preference
  let subIfd2Offset: number | null = null;
  if (smallJpegSlot && options.smallPreviewJpeg) {
    const subIfd2 = alloc(2 + 4 * 12 + 4);
    subIfd2.buf.writeUInt16LE(4, 0);
    writeEntry(subIfd2.buf, 0, 0x00fe, 4, 1, 1);
    writeEntry(subIfd2.buf, 1, 0x0103, 3, 1, 6);
    writeEntry(subIfd2.buf, 2, 0x0201, 4, 1, smallJpegSlot.offset);
    writeEntry(subIfd2.buf, 3, 0x0202, 4, 1, options.smallPreviewJpeg.length);
    subIfd2Offset = subIfd2.offset;
  }

  const subIfdOffsets = subIfd2Offset !== null
    ? [subIfd2Offset, subIfd0.offset, subIfd1.offset] // intentionally put small SubIFD2 BEFORE SubIFD0!
    : [subIfd0.offset, subIfd1.offset];
  const subIfdArray = alloc(subIfdOffsets.length * 4);
  subIfdOffsets.forEach((off, idx) => subIfdArray.buf.writeUInt32LE(off, idx * 4));

  // Nikon Type-3 MakerNote
  let exifIfdOffset = 0;
  if (options.nefCompression !== undefined || options.makerPreviewJpeg) {
    const makerEntries: Array<{ tag: number; type: number; count: number; val: number }> = [];
    // Build MakerNote buffer relative to its own internal TIFF base (makerStart + 10)
    const makerParts: Buffer[] = [];
    let makerCursor = 0;
    const allocMaker = (size: number): { buf: Buffer; relOffset: number } => {
      const aligned = size + (size % 2);
      const buf = Buffer.alloc(aligned);
      const relOffset = makerCursor;
      makerParts.push(buf);
      makerCursor += aligned;
      return { buf, relOffset };
    };

    const makerTiffHeader = allocMaker(8);
    makerTiffHeader.buf.write('II', 0, 'ascii');
    makerTiffHeader.buf.writeUInt16LE(42, 2);

    if (options.makerPreviewJpeg) {
      const previewJpegSlot = allocMaker(options.makerPreviewJpeg.length);
      options.makerPreviewJpeg.copy(previewJpegSlot.buf);
      const previewIfd = allocMaker(2 + 2 * 12 + 4);
      previewIfd.buf.writeUInt16LE(2, 0);
      writeEntry(previewIfd.buf, 0, 0x0201, 4, 1, previewJpegSlot.relOffset);
      writeEntry(previewIfd.buf, 1, 0x0202, 4, 1, options.makerPreviewJpeg.length);
      makerEntries.push({ tag: 0x0011, type: 4, count: 1, val: previewIfd.relOffset });
    }

    if (options.nefCompression !== null && options.nefCompression !== undefined) {
      if (options.useRelocated0x51 !== false) {
        const block0x51 = allocMaker(24);
        block0x51.buf.write('01010500', 0, 'ascii');
        block0x51.buf.writeUInt16LE(options.nefCompression, 10);
        makerEntries.push({ tag: 0x0051, type: 7, count: 24, val: block0x51.relOffset });
      } else {
        makerEntries.push({ tag: 0x0093, type: 3, count: 1, val: options.nefCompression });
      }
    }

    makerEntries.sort((a, b) => a.tag - b.tag);
    const makerIfd = allocMaker(2 + makerEntries.length * 12 + 4);
    makerIfd.buf.writeUInt16LE(makerEntries.length, 0);
    makerEntries.forEach((entry, idx) => {
      writeEntry(makerIfd.buf, idx, entry.tag, entry.type, entry.count, entry.val);
    });
    makerTiffHeader.buf.writeUInt32LE(makerIfd.relOffset, 4);

    const makerPrefix = Buffer.from([
      0x4e, 0x69, 0x6b, 0x6f, 0x6e, 0x00, // "Nikon\0"
      0x02, 0x10, 0x00, 0x00,
    ]);
    const makerFull = Buffer.concat([makerPrefix, ...makerParts]);
    const makerSlot = alloc(makerFull.length);
    makerFull.copy(makerSlot.buf);

    const exifIfd = alloc(2 + 1 * 12 + 4);
    exifIfd.buf.writeUInt16LE(1, 0);
    writeEntry(exifIfd.buf, 0, 0x927c, 7, makerFull.length, makerSlot.offset);
    exifIfdOffset = exifIfd.offset;
  }

  // IFD#0: 160x120 SubfileType=1 reduced preview + Orientation + SubIFDs + ExifIFD
  const ifd0EntryCount = exifIfdOffset > 0 ? 6 : 5;
  const ifd0 = alloc(2 + ifd0EntryCount * 12 + 4);
  ifd0.buf.writeUInt16LE(ifd0EntryCount, 0);
  writeEntry(ifd0.buf, 0, 0x00fe, 4, 1, 1);
  writeEntry(ifd0.buf, 1, 0x0100, 4, 1, 160);
  writeEntry(ifd0.buf, 2, 0x0101, 4, 1, 120);
  writeEntry(ifd0.buf, 3, 0x0112, 3, 1, orientation);
  writeEntry(ifd0.buf, 4, 0x014a, 4, subIfdOffsets.length, subIfdArray.offset);
  if (exifIfdOffset > 0) {
    writeEntry(ifd0.buf, 5, 0x8769, 4, 1, exifIfdOffset);
  }
  header.buf.writeUInt32LE(ifd0.offset, 4);

  return Buffer.concat(chunks);
}

const roots: string[] = [];
const services: LibraryService[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-nikon-he-raw-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const service of services.splice(0)) {
    service.closeAll();
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe('Nikon High Efficiency / High Efficiency* TicoRAW NEF preview (Issue #112)', () => {
  it('detects HE / HE* / JPEG-XS TicoRAW NEF, reads full-frame SubIFD dimensions, and prefers the largest SubIFD JpgFromRaw', async () => {
    const root = temporaryRoot();
    const fullJpeg = await sharp({
      create: { width: 1600, height: 1066, channels: 3, background: { r: 32, g: 118, b: 210 } },
    }).jpeg({ quality: 92 }).toBuffer();
    const smallJpeg = await sharp({
      create: { width: 320, height: 213, channels: 3, background: { r: 32, g: 118, b: 210 } },
    }).jpeg({ quality: 70 }).toBuffer();

    const hePath = path.join(root, 'Z8_HE.NEF');
    const heStarPath = path.join(root, 'Z9_HE_STAR.NEF');
    const futureBodyJpegXsPath = path.join(root, 'Z_FUTURE_HE.NEF');
    const losslessPath = path.join(root, 'Z8_LOSSLESS.NEF');

    writeFileSync(
      hePath,
      buildSyntheticNikonNef({
        fullJpeg,
        smallPreviewJpeg: smallJpeg,
        nefCompression: NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY,
        jpegXsBitstream: true,
        orientation: 6,
      }),
    );
    writeFileSync(
      heStarPath,
      buildSyntheticNikonNef({
        fullJpeg,
        nefCompression: NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR,
        useRelocated0x51: false,
        jpegXsBitstream: false,
      }),
    );
    writeFileSync(
      futureBodyJpegXsPath,
      buildSyntheticNikonNef({
        fullJpeg,
        nefCompression: null,
        jpegXsBitstream: true,
      }),
    );
    writeFileSync(
      losslessPath,
      buildSyntheticNikonNef({
        fullJpeg,
        nefCompression: 3, // Nikon Lossless Compressed
        jpegXsBitstream: false,
      }),
    );

    expect(isNikonHighEfficiencyRaw(hePath)).toBe(true);
    expect(isNikonHighEfficiencyRaw(heStarPath)).toBe(true);
    expect(isNikonHighEfficiencyRaw(futureBodyJpegXsPath)).toBe(true);
    expect(isNikonHighEfficiencyRaw(losslessPath)).toBe(false);

    // Must select the 1600x1066 SubIFD#0 JpgFromRaw even when smaller SubIFD#2 precedes it in SubIFDs!
    const extracted = extractRawEmbeddedThumbnail(hePath, {
      maxBytes: RAW_EMBEDDED_VIEWER_MAX_BYTES,
    });
    expect(extracted).not.toBeNull();
    expect(extracted!.orientation).toBe(6);
    expect(extracted!.jpeg.length).toBe(fullJpeg.length);

    // Dimension probe must return SubIFD#1 full sensor dimensions (8280x5520), not IFD#0 (160x120).
    expect(readImageDimensionsSync(hePath)).toEqual({ width: 8280, height: 5520 });
    await expect(readImageDimensions(hePath)).resolves.toEqual({ width: 8280, height: 5520 });
  });

  it('renders crisp oriented viewer & card previews for HE and HE* NEFs without invoking garbled oiiotool, while keeping Lossless NEF on oiiotool viewer decode', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const oiioFilesSeen: string[] = [];

    // Simulate LibRaw 0.21 returning exitCode=0 with garbled magenta/green noise on TicoRAW,
    // and valid demosaiced output on Lossless NEF.
    const garbledNoiseJpeg = await sharp({
      create: { width: 640, height: 480, channels: 3, background: { r: 255, g: 0, b: 255 } },
    }).jpeg().toBuffer();
    const losslessDemosaicJpeg = await sharp({
      create: { width: 1800, height: 1200, channels: 3, background: { r: 40, g: 135, b: 95 } },
    }).jpeg().toBuffer();

    const service = new LibraryService({
      rawImageMetadataParser: { parse: async () => ({ Make: 'NIKON CORPORATION', Model: 'NIKON Z 8' }) },
      spawnFn: async (_command, args) => {
        const nefArg = args.find((arg) => arg.toLowerCase().endsWith('.nef'));
        if (nefArg) oiioFilesSeen.push(path.basename(nefArg));
        const out = args.at(-1);
        if (out?.endsWith('.jpg') || out?.endsWith('.png')) {
          mkdirSync(path.dirname(out), { recursive: true });
          const isLossless = nefArg?.includes('LOSSLESS');
          writeFileSync(out, isLossless ? losslessDemosaicJpeg : garbledNoiseJpeg);
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    services.push(service);

    const library = service.createLibrary({ displayName: 'NikonRawModes', selectedParentPath: root });
    // Portrait shot stored unrotated (1800x1200) in JpgFromRaw with outer NEF IFD#0 Orientation=6 (90 CW -> 1200x1800)
    const cleanCameraJpeg = await sharp({
      create: { width: 1800, height: 1200, channels: 3, background: { r: 24, g: 98, b: 186 } },
    }).jpeg({ quality: 95 }).toBuffer();

    const heFile = path.join(root, 'DSC_0001_HE.NEF');
    const heStarFile = path.join(root, 'DSC_0002_HE_STAR.NEF');
    const losslessFile = path.join(root, 'DSC_0003_LOSSLESS.NEF');

    writeFileSync(
      heFile,
      buildSyntheticNikonNef({
        fullJpeg: cleanCameraJpeg,
        nefCompression: NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY,
        jpegXsBitstream: true,
        orientation: 6,
      }),
    );
    writeFileSync(
      heStarFile,
      buildSyntheticNikonNef({
        fullJpeg: cleanCameraJpeg,
        nefCompression: NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR,
        jpegXsBitstream: true,
        orientation: 1,
      }),
    );
    writeFileSync(
      losslessFile,
      buildSyntheticNikonNef({
        fullJpeg: cleanCameraJpeg,
        nefCompression: 3,
        jpegXsBitstream: false,
        orientation: 1,
      }),
    );

    const heAsset = importNoConflict(service, library.libraryId, heFile).assets[0]!;
    const heStarAsset = importNoConflict(service, library.libraryId, heStarFile).assets[0]!;
    const losslessAsset = importNoConflict(service, library.libraryId, losslessFile).assets[0]!;

    for (const asset of [heAsset, heStarAsset, losslessAsset]) {
      await service.generateThumbnail({ libraryId: library.libraryId, assetId: asset.assetId });
    }

    const hePreview = await service.resolvePreviewArtifact(library.libraryId, heAsset.assetId, undefined, undefined, 'viewer');
    const heStarPreview = await service.resolvePreviewArtifact(library.libraryId, heStarAsset.assetId, undefined, undefined, 'viewer');
    const losslessPreview = await service.resolvePreviewArtifact(library.libraryId, losslessAsset.assetId, undefined, undefined, 'viewer');

    expect(hePreview).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    expect(heStarPreview).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    expect(losslessPreview).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });

    // oiiotool must NEVER be invoked on High Efficiency or High Efficiency* NEFs!
    expect(oiioFilesSeen).not.toContain('DSC_0001_HE.NEF');
    expect(oiioFilesSeen).not.toContain('DSC_0002_HE_STAR.NEF');
    // Lossless NEF must still use oiiotool for full RAW viewer demosaicing.
    expect(oiioFilesSeen).toContain('DSC_0003_LOSSLESS.NEF');

    // Verify HE viewer artifact has outer Orientation=6 applied (1200x1800) and preserves camera blue pixels (not garbled magenta!)
    const heViewerPath = service.getArtifactAbsolutePath(library.libraryId, hePreview.artifactId!);
    const heViewerMeta = await sharp(heViewerPath).metadata();
    expect(heViewerMeta).toMatchObject({ format: 'jpeg', width: 1200, height: 1800 });
    const hePixels = await sharp(heViewerPath).raw().toBuffer();
    expect(hePixels[0]).toBeLessThan(60); // R (~24, NOT 255 garbled magenta)
    expect(hePixels[1]).toBeGreaterThan(70); // G (~98, NOT 0)
    expect(hePixels[2]).toBeGreaterThan(150); // B (~186)
  });

  it('automatically invalidates and replaces legacy v0.4.0 garbled oiio viewer_image and thumbnail caches on upgrade', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: { parse: async () => ({}) },
      spawnFn: async () => {
        throw new Error('oiiotool should not be called when repairing a Nikon HE* NEF');
      },
    });
    services.push(service);

    const library = service.createLibrary({ displayName: 'NikonUpgradeCacheHeal', selectedParentPath: root });
    const cleanCameraJpeg = await sharp({
      create: { width: 2048, height: 1365, channels: 3, background: { r: 18, g: 140, b: 72 } },
    }).jpeg({ quality: 92 }).toBuffer();

    const heStarFile = path.join(root, 'LEGACY_GARBLED_HE_STAR.NEF');
    writeFileSync(
      heStarFile,
      buildSyntheticNikonNef({
        fullJpeg: cleanCameraJpeg,
        nefCompression: NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR,
        jpegXsBitstream: true,
      }),
    );
    const asset = importNoConflict(service, library.libraryId, heStarFile).assets[0]!;

    // Seed garbled v0.4.0 oiio@3.1.12.0 thumbnail & viewer_image rows as 'ready'
    const artifactsDir = path.join(library.libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactsDir, { recursive: true });
    const staleThumbId = randomUUID();
    const staleViewerId = randomUUID();
    writeFileSync(path.join(artifactsDir, `${staleThumbId}.png`), Buffer.from('garbled-v040-thumb'));
    writeFileSync(path.join(artifactsDir, `${staleViewerId}.jpg`), Buffer.from('garbled-v040-viewer'));

    const db = new Database(path.join(library.libraryPath, '.serpent', 'library.db'));
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'thumbnail', 'image/png', 18, ?, ?, 'ready', ?)`,
    ).run(
      staleThumbId,
      asset.currentRevisionId,
      `${staleThumbId}.png`,
      'oiio@3.1.12.0;raw-default-srgb;subimage=0;display-uint8;literal-paths-v1',
      now,
    );
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'viewer_image', 'image/jpeg', 19, ?, ?, 'ready', ?)`,
    ).run(
      staleViewerId,
      asset.currentRevisionId,
      `${staleViewerId}.jpg`,
      'oiio@3.1.12.0;raw-viewer-full-jpeg95-srgb;subimage=0;display-uint8;literal-paths-v1',
      now,
    );
    db.close();

    // 1. Visible thumbnail enqueue should detect the stale oiio@... thumbnail on a Nikon HE* NEF and requeue it
    expect(service.enqueueThumbnailJobs(library.libraryId, {
      assetIds: [asset.assetId],
    })).toBe(1);
    await service.processThumbnailQueue(library.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });
    const repairedThumb = service.getCurrentArtifact(library.libraryId, asset.assetId, 'thumbnail');
    expect(repairedThumb?.artifactId).not.toBe(staleThumbId);
    expect(repairedThumb?.generatorVersion).toContain('raw-embedded-jpeg@2');

    // 2. Opening in viewer should invalidate stale oiio@... viewer_image and replace with crisp embedded viewer JPEG
    const repairedViewer = await service.resolvePreviewArtifact(
      library.libraryId,
      asset.assetId,
      undefined,
      undefined,
      'viewer',
    );
    expect(repairedViewer.status).toBe('ready');
    expect(repairedViewer.artifactId).not.toBe(staleViewerId);
    const currentViewerRow = service.getCurrentArtifact(library.libraryId, asset.assetId, 'viewer_image');
    expect(currentViewerRow?.generatorVersion).toContain('raw-embedded-viewer-jpeg@1');
    const meta = await sharp(
      service.getArtifactAbsolutePath(library.libraryId, repairedViewer.artifactId!),
    ).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 2048, height: 1365 });
  });

  it('falls back to embedded full-size viewer JPEG when oiiotool exits non-zero on an unsupported camera RAW body', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: { parse: async () => ({}) },
      spawnFn: async () => ({
        stdout: Buffer.alloc(0),
        stderr: 'LibRaw: unsupported camera format',
        exitCode: 1,
      }),
    });
    services.push(service);

    const library = service.createLibrary({ displayName: 'UnsupportedRawFallback', selectedParentPath: root });
    const cleanCameraJpeg = await sharp({
      create: { width: 1500, height: 1000, channels: 3, background: { r: 60, g: 120, b: 190 } },
    }).jpeg({ quality: 92 }).toBuffer();

    const arwFile = path.join(root, 'NEW_BODY.ARW');
    writeFileSync(
      arwFile,
      buildSyntheticNikonNef({
        fullJpeg: cleanCameraJpeg,
        nefCompression: null,
        jpegXsBitstream: false,
      }),
    );
    const asset = importNoConflict(service, library.libraryId, arwFile).assets[0]!;
    await service.generateThumbnail({ libraryId: library.libraryId, assetId: asset.assetId });

    const viewer = await service.resolvePreviewArtifact(
      library.libraryId,
      asset.assetId,
      undefined,
      undefined,
      'viewer',
    );
    expect(viewer).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    const meta = await sharp(
      service.getArtifactAbsolutePath(library.libraryId, viewer.artifactId!),
    ).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1500, height: 1000 });
  });
});
