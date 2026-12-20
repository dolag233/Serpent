import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  extractRawEmbeddedJpegThumbnail,
  extractRawEmbeddedThumbnail,
  extractRawEmbeddedViewerPreview,
  isNikonHighEfficiencyNef,
  RAW_EMBEDDED_THUMBNAIL_MAX_BYTES,
} from '../../src/worker/raw-embedded-thumbnail';
import {
  extractRawImageMetadataDetailed,
  rawOrientationSwapsDimensions,
} from '../../src/worker/raw-image-metadata';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

function buildTiffRaw(
  jpeg: Buffer,
  byteOrder: 'little' | 'big',
  prefix = Buffer.alloc(0),
  orientation?: number,
): Buffer {
  const littleEndian = byteOrder === 'little';
  const tiffBase = prefix.length;
  const firstIfdOffset = 8;
  const secondIfdOffset = orientation === undefined ? 16 : 32;
  const secondIfdLength = 2 + 2 * 12 + 4;
  const jpegOffset = secondIfdOffset + secondIfdLength;
  const output = Buffer.alloc(jpegOffset + jpeg.length + prefix.length);
  prefix.copy(output, 0);
  output.write(byteOrder === 'little' ? 'II' : 'MM', tiffBase, 'ascii');
  if (littleEndian) {
    output.writeUInt16LE(42, tiffBase + 2);
    output.writeUInt32LE(firstIfdOffset, tiffBase + 4);
    output.writeUInt16LE(0, tiffBase + firstIfdOffset);
    output.writeUInt32LE(secondIfdOffset, tiffBase + firstIfdOffset + 2);
    output.writeUInt16LE(2, tiffBase + secondIfdOffset);
    output.writeUInt16LE(0x0201, tiffBase + secondIfdOffset + 2);
    output.writeUInt16LE(4, tiffBase + secondIfdOffset + 4);
    output.writeUInt32LE(1, tiffBase + secondIfdOffset + 6);
    output.writeUInt32LE(jpegOffset, tiffBase + secondIfdOffset + 10);
    output.writeUInt16LE(0x0202, tiffBase + secondIfdOffset + 14);
    output.writeUInt16LE(4, tiffBase + secondIfdOffset + 16);
    output.writeUInt32LE(1, tiffBase + secondIfdOffset + 18);
    output.writeUInt32LE(jpeg.length, tiffBase + secondIfdOffset + 22);
    output.writeUInt32LE(0, tiffBase + secondIfdOffset + 26);
  } else {
    output.writeUInt16BE(42, tiffBase + 2);
    output.writeUInt32BE(firstIfdOffset, tiffBase + 4);
    output.writeUInt16BE(0, tiffBase + firstIfdOffset);
    output.writeUInt32BE(secondIfdOffset, tiffBase + firstIfdOffset + 2);
    output.writeUInt16BE(2, tiffBase + secondIfdOffset);
    output.writeUInt16BE(0x0201, tiffBase + secondIfdOffset + 2);
    output.writeUInt16BE(4, tiffBase + secondIfdOffset + 4);
    output.writeUInt32BE(1, tiffBase + secondIfdOffset + 6);
    output.writeUInt32BE(jpegOffset, tiffBase + secondIfdOffset + 10);
    output.writeUInt16BE(0x0202, tiffBase + secondIfdOffset + 14);
    output.writeUInt16BE(4, tiffBase + secondIfdOffset + 16);
    output.writeUInt32BE(1, tiffBase + secondIfdOffset + 18);
    output.writeUInt32BE(jpeg.length, tiffBase + secondIfdOffset + 22);
    output.writeUInt32BE(0, tiffBase + secondIfdOffset + 26);
  }
  if (orientation !== undefined) {
    const write16 = (v: number, offset: number) => littleEndian ? output.writeUInt16LE(v, offset) : output.writeUInt16BE(v, offset);
    const write32 = (v: number, offset: number) => littleEndian ? output.writeUInt32LE(v, offset) : output.writeUInt32BE(v, offset);
    write16(1, tiffBase + firstIfdOffset);
    write16(0x0112, tiffBase + firstIfdOffset + 2);
    write16(3, tiffBase + firstIfdOffset + 4);
    write32(1, tiffBase + firstIfdOffset + 6);
    write16(orientation, tiffBase + firstIfdOffset + 10);
    write32(secondIfdOffset, tiffBase + firstIfdOffset + 14);
  }
  jpeg.copy(output, tiffBase + jpegOffset);
  return output;
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);

function temporaryFile(bytes: Buffer, filename = 'sample.ARW'): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-raw-embedded-'));
  temporaryRoots.push(root);
  const filePath = path.join(root, filename);
  writeFileSync(filePath, bytes);
  return filePath;
}

interface SubIfdEntrySpec {
  jpeg?: Buffer;
  useStripTags?: boolean;
  rawStream?: Buffer;
  compression?: number;
  photometric?: number;
  newSubfileType?: number;
  tileStream?: Buffer;
}

interface NikonNefFixtureOptions {
  byteOrder?: 'little' | 'big';
  orientation?: number;
  subIfds?: SubIfdEntrySpec[];
  makerNoteNefCompression?: number;
  makerNotePreviewJpeg?: Buffer;
}

function buildNikonNefFixture(options: NikonNefFixtureOptions): Buffer {
  const byteOrder = options.byteOrder ?? 'little';
  const le = byteOrder === 'little';
  const chunks: Buffer[] = [];
  let cursor = 0;

  const alloc = (size: number): { buf: Buffer; offset: number } => {
    const buf = Buffer.alloc(size);
    const offset = cursor;
    chunks.push(buf);
    cursor += size;
    return { buf, offset };
  };
  const write16 = (buf: Buffer, off: number, val: number) =>
    le ? buf.writeUInt16LE(val, off) : buf.writeUInt16BE(val, off);
  const write32 = (buf: Buffer, off: number, val: number) =>
    le ? buf.writeUInt32LE(val, off) : buf.writeUInt32BE(val, off);

  const setEntry = (
    table: Buffer,
    index: number,
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number,
  ) => {
    const off = 2 + index * 12;
    write16(table, off, tag);
    write16(table, off + 2, type);
    write32(table, off + 4, count);
    if (count === 1 && type === 3) {
      write16(table, off + 8, valueOrOffset);
    } else {
      write32(table, off + 8, valueOrOffset);
    }
  };

  // TIFF Header at 0 (first IFD at 8)
  const { buf: header } = alloc(8);
  header.write(le ? 'II' : 'MM', 0, 'ascii');
  write16(header, 2, 42);
  write32(header, 4, 8);

  const subIfdSpecs = options.subIfds ?? [];
  const hasMakerNote = options.makerNoteNefCompression !== undefined || options.makerNotePreviewJpeg !== undefined;
  const ifd0Tags: Array<{ tag: number; type: number; count: number; val: number }> = [];
  if (options.orientation !== undefined) {
    ifd0Tags.push({ tag: 0x0112, type: 3, count: 1, val: options.orientation });
  }
  if (subIfdSpecs.length > 0) {
    ifd0Tags.push({ tag: 0x014a, type: 4, count: subIfdSpecs.length, val: 0 });
  }
  if (hasMakerNote) {
    ifd0Tags.push({ tag: 0x8769, type: 4, count: 1, val: 0 });
  }

  const { buf: ifd0Table, offset: ifd0Offset } = alloc(2 + ifd0Tags.length * 12 + 4);
  write16(ifd0Table, 0, ifd0Tags.length);
  write32(ifd0Table, ifd0Table.length - 4, 0);

  // Build SubIFDs
  const subIfdOffsets: number[] = [];
  for (const spec of subIfdSpecs) {
    const entries: Array<{ tag: number; type: number; count: number; val: number }> = [];
    if (spec.newSubfileType !== undefined) {
      entries.push({ tag: 0x00fe, type: 4, count: 1, val: spec.newSubfileType });
    }
    if (spec.compression !== undefined) {
      entries.push({ tag: 0x0103, type: 3, count: 1, val: spec.compression });
    }
    if (spec.photometric !== undefined) {
      entries.push({ tag: 0x0106, type: 3, count: 1, val: spec.photometric });
    }
    if (spec.jpeg) {
      const { buf: jpegBuf, offset: jpegOff } = alloc(spec.jpeg.length);
      spec.jpeg.copy(jpegBuf, 0);
      if (spec.useStripTags) {
        entries.push({ tag: 0x0111, type: 4, count: 1, val: jpegOff });
        entries.push({ tag: 0x0117, type: 4, count: 1, val: spec.jpeg.length });
      } else {
        entries.push({ tag: 0x0201, type: 4, count: 1, val: jpegOff });
        entries.push({ tag: 0x0202, type: 4, count: 1, val: spec.jpeg.length });
      }
    }
    if (spec.rawStream) {
      const { buf: streamBuf, offset: streamOff } = alloc(spec.rawStream.length);
      spec.rawStream.copy(streamBuf, 0);
      entries.push({ tag: 0x0111, type: 4, count: 1, val: streamOff });
      entries.push({ tag: 0x0117, type: 4, count: 1, val: spec.rawStream.length });
    }
    if (spec.tileStream) {
      const { buf: tileBuf, offset: tileOff } = alloc(spec.tileStream.length);
      spec.tileStream.copy(tileBuf, 0);
      entries.push({ tag: 0x0144, type: 4, count: 1, val: tileOff });
    }
    const { buf: subTable, offset: subOffset } = alloc(2 + entries.length * 12 + 4);
    write16(subTable, 0, entries.length);
    entries.forEach((entry, idx) => setEntry(subTable, idx, entry.tag, entry.type, entry.count, entry.val));
    write32(subTable, subTable.length - 4, 0);
    subIfdOffsets.push(subOffset);
  }

  let subIfdTagVal = 0;
  if (subIfdOffsets.length === 1) {
    subIfdTagVal = subIfdOffsets[0]!;
  } else if (subIfdOffsets.length > 1) {
    const { buf: arrBuf, offset: arrOff } = alloc(subIfdOffsets.length * 4);
    subIfdOffsets.forEach((off, idx) => write32(arrBuf, idx * 4, off));
    subIfdTagVal = arrOff;
  }

  let exifIfdOffset = 0;
  if (hasMakerNote) {
    const makerStart = cursor;
    // "Nikon\0" + 4 version/pad bytes + internal TIFF header
    const makerNoteBase = makerStart + 10;
    const { buf: makerHeader } = alloc(10 + 8);
    makerHeader.write('Nikon\0', 0, 'ascii');
    makerHeader.write(le ? 'II' : 'MM', 10, 'ascii');
    write16(makerHeader, 12, 42);
    write32(makerHeader, 14, 8); // maker IFD0 at relative offset 8

    const makerEntries: Array<{ tag: number; type: number; count: number; val: number }> = [];
    if (options.makerNoteNefCompression !== undefined) {
      makerEntries.push({ tag: 0x0093, type: 3, count: 1, val: options.makerNoteNefCompression });
    }
    let previewIfdRelOffset = 0;
    if (options.makerNotePreviewJpeg) {
      makerEntries.push({ tag: 0x0011, type: 4, count: 1, val: 0 });
    }
    const makerIfdOffset = cursor;
    const { buf: makerIfd } = alloc(2 + makerEntries.length * 12 + 4);
    write16(makerIfd, 0, makerEntries.length);
    write32(makerIfd, makerIfd.length - 4, 0);

    if (options.makerNotePreviewJpeg) {
      const { buf: pJpegBuf, offset: pJpegAbs } = alloc(options.makerNotePreviewJpeg.length);
      options.makerNotePreviewJpeg.copy(pJpegBuf, 0);
      const { buf: pIfdBuf, offset: pIfdAbs } = alloc(2 + 2 * 12 + 4);
      previewIfdRelOffset = pIfdAbs - makerNoteBase;
      write16(pIfdBuf, 0, 2);
      setEntry(pIfdBuf, 0, 0x0201, 4, 1, pJpegAbs - makerNoteBase);
      setEntry(pIfdBuf, 1, 0x0202, 4, 1, options.makerNotePreviewJpeg.length);
      write32(pIfdBuf, pIfdBuf.length - 4, 0);
    }

    makerEntries.forEach((entry, idx) => {
      const val = entry.tag === 0x0011 ? previewIfdRelOffset : entry.val;
      setEntry(makerIfd, idx, entry.tag, entry.type, entry.count, val);
    });
    const makerEnd = cursor;
    const makerLength = makerEnd - makerStart;
    void makerIfdOffset;

    const { buf: exifBuf, offset: exifOff } = alloc(2 + 12 + 4);
    exifIfdOffset = exifOff;
    write16(exifBuf, 0, 1);
    setEntry(exifBuf, 0, 0x927c, 7, makerLength, makerStart);
    write32(exifBuf, exifBuf.length - 4, 0);
  }

  ifd0Tags.forEach((entry, idx) => {
    const val = entry.tag === 0x014a
      ? subIfdTagVal
      : entry.tag === 0x8769
        ? exifIfdOffset
        : entry.val;
    setEntry(ifd0Table, idx, entry.tag, entry.type, entry.count, val);
  });
  void ifd0Offset;
  return Buffer.concat(chunks);
}

describe('extractRawEmbeddedJpegThumbnail', () => {
  it('recognizes numeric and translated camera orientation without treating 180 degrees as portrait', () => {
    for (const value of [5, 6, 7, 8, '6', 'Rotate 90 CW', 'Rotate 270 CW', 'Mirror horizontal and rotate 270 CW']) {
      expect(rawOrientationSwapsDimensions(value)).toBe(true);
    }
    for (const value of [null, 0, 1, 2, 3, 4, 'Rotate 180', 'Horizontal (normal)', '90', '9']) {
      expect(rawOrientationSwapsDimensions(value)).toBe(false);
    }
  });
  it.each(['little', 'big'] as const)('retains outer orientation in %s endian containers', order => {
    const file = temporaryFile(buildTiffRaw(JPEG, order, Buffer.alloc(0), 6));
    expect(extractRawEmbeddedThumbnail(file)).toEqual({ jpeg: JPEG, orientation: 6 });
    const invalid = temporaryFile(buildTiffRaw(JPEG, order, Buffer.alloc(0), 9));
    expect(extractRawEmbeddedThumbnail(invalid)).toEqual({ jpeg: JPEG, orientation: null });
  });
  it('reads the standard IFD1 JPEG preview in little-endian RAW/TIFF files', () => {
    const filePath = temporaryFile(buildTiffRaw(JPEG, 'little'));

    expect(extractRawEmbeddedJpegThumbnail(filePath)).toEqual(JPEG);
  });

  it('reads big-endian previews and TIFF headers embedded after a prefix', () => {
    const filePath = temporaryFile(buildTiffRaw(JPEG, 'big', Buffer.alloc(32, 0x7f)));

    expect(extractRawEmbeddedJpegThumbnail(filePath)).toEqual(JPEG);
  });

  it('rejects malformed, non-JPEG, out-of-range, and oversized previews', () => {
    const nonJpegPath = temporaryFile(buildTiffRaw(Buffer.from('not-jpeg'), 'little'));
    expect(extractRawEmbeddedJpegThumbnail(nonJpegPath)).toBeNull();

    const malformed = buildTiffRaw(JPEG, 'little');
    malformed.writeUInt32LE(malformed.length + 1, 38);
    const malformedPath = temporaryFile(malformed);
    expect(extractRawEmbeddedJpegThumbnail(malformedPath)).toBeNull();

    const oversized = buildTiffRaw(Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.alloc(RAW_EMBEDDED_THUMBNAIL_MAX_BYTES),
    ]), 'little');
    const oversizedPath = temporaryFile(oversized);
    expect(extractRawEmbeddedJpegThumbnail(oversizedPath)).toBeNull();
  });
});

describe('extractRawImageMetadataDetailed', () => {
  it('separates empty metadata from parser failures', async () => {
    await expect(extractRawImageMetadataDetailed(
      '/tmp/metadata-empty.ARW',
      { parse: async () => ({}) },
    )).resolves.toEqual({ status: 'empty' });

    const failure = new Error('parser failed');
    await expect(extractRawImageMetadataDetailed(
      '/tmp/metadata-failed.ARW',
      { parse: async () => { throw failure; } },
    )).resolves.toMatchObject({ status: 'failed', error: failure });
  });

  it('lets queue cancellation release the caller before a non-cancellable parser settles', async () => {
    let release!: () => void;
    const parserGate = new Promise<void>((resolve) => { release = resolve; });
    const controller = new AbortController();
    const parsing = extractRawImageMetadataDetailed(
      '/tmp/metadata-cancelled.ARW',
      {
        parse: async () => {
          await parserGate;
          return { Make: 'Sony' };
        },
      },
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    await expect(parsing).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
});

describe('Nikon NEF SubIFD/MakerNote extraction and High Efficiency detection (issue #112)', () => {
  it.each(['little', 'big'] as const)(
    'extracts the largest valid JPEG across SubIFDs (inline and indirect array) in %s endian containers',
    (byteOrder) => {
      const smallPreview = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]);
      const mediumPreview = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04, 0xff, 0xd9]);
      const largePreview = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xff, 0xd9,
      ]);

      const inlineSubIfd = temporaryFile(
        buildNikonNefFixture({
          byteOrder,
          orientation: 6,
          subIfds: [{ jpeg: mediumPreview }],
        }),
        'inline.NEF',
      );
      expect(extractRawEmbeddedThumbnail(inlineSubIfd)).toEqual({
        jpeg: mediumPreview,
        orientation: 6,
      });

      const arraySubIfd = temporaryFile(
        buildNikonNefFixture({
          byteOrder,
          orientation: 8,
          subIfds: [
            { jpeg: smallPreview },
            { rawStream: Buffer.from([0xff, 0x10, 0xff, 0x50, 0x00, 0x01]), compression: 34892, photometric: 32803 },
            { jpeg: largePreview, useStripTags: true, compression: 7 },
          ],
        }),
        'array.NEF',
      );
      expect(extractRawEmbeddedThumbnail(arraySubIfd)).toEqual({
        jpeg: largePreview,
        orientation: 8,
      });
    },
  );

  it('extracts Nikon MakerNote PreviewIFD JPEG when SubIFDs lack one', () => {
    const previewJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xaa, 0xbb, 0xff, 0xd9]);
    const nefFile = temporaryFile(
      buildNikonNefFixture({
        orientation: 3,
        makerNoteNefCompression: 13,
        makerNotePreviewJpeg: previewJpeg,
      }),
      'makernote.NEF',
    );
    expect(extractRawEmbeddedThumbnail(nefFile)).toEqual({
      jpeg: previewJpeg,
      orientation: 3,
    });
  });

  it('keeps card thumbnails bounded at 8 MiB while extractRawEmbeddedViewerPreview reads full previews > 8 MiB', () => {
    const cardPreview = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(256, 0x11),
      Buffer.from([0xff, 0xd9]),
    ]);
    const fullPreview = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(RAW_EMBEDDED_THUMBNAIL_MAX_BYTES + 1024, 0x22),
      Buffer.from([0xff, 0xd9]),
    ]);
    const nefFile = temporaryFile(
      buildNikonNefFixture({
        orientation: 1,
        makerNoteNefCompression: 14,
        subIfds: [
          { jpeg: cardPreview },
          { jpeg: fullPreview, compression: 7, useStripTags: true },
        ],
      }),
      'large_preview.NEF',
    );
    const cardResult = extractRawEmbeddedThumbnail(nefFile);
    expect(cardResult?.orientation).toBe(1);
    expect(cardResult?.jpeg.equals(cardPreview)).toBe(true);

    const viewerResult = extractRawEmbeddedViewerPreview(nefFile);
    expect(viewerResult?.orientation).toBe(1);
    expect(viewerResult?.jpeg.equals(fullPreview)).toBe(true);
  });

  it('detects Nikon HE/HE* NEF via MakerNote NEFCompression (13/14) or JPEG-XS stream magic', () => {
    const heByMakerNote = temporaryFile(
      buildNikonNefFixture({ makerNoteNefCompression: 13 }),
      'he_maker.NEF',
    );
    const heStarByMakerNote = temporaryFile(
      buildNikonNefFixture({ makerNoteNefCompression: 14 }),
      'hestar_maker.NEF',
    );
    const heByStreamStrip = temporaryFile(
      buildNikonNefFixture({
        subIfds: [
          {
            rawStream: Buffer.from([0xff, 0x10, 0xff, 0x50, 0x00, 0x00]),
            compression: 34892,
            photometric: 32803,
          },
        ],
      }),
      'he_strip.NEF',
    );
    const heByTileStream = temporaryFile(
      buildNikonNefFixture({
        subIfds: [
          {
            tileStream: Buffer.from([0xff, 0x10, 0xff, 0x50, 0x00, 0x00]),
            compression: 34892,
            newSubfileType: 0,
          },
        ],
      }),
      'he_tile.NEF',
    );
    const losslessNef = temporaryFile(
      buildNikonNefFixture({
        makerNoteNefCompression: 3,
        subIfds: [
          {
            rawStream: Buffer.from([0x12, 0x34, 0x56, 0x78]),
            compression: 34713,
            photometric: 32803,
          },
        ],
      }),
      'lossless.NEF',
    );
    const nonNefWithHeBytes = temporaryFile(
      buildNikonNefFixture({ makerNoteNefCompression: 14 }),
      'not_nikon.ARW',
    );
    const emptyNef = temporaryFile(Buffer.alloc(0), 'empty.NEF');

    expect(isNikonHighEfficiencyNef(heByMakerNote)).toBe(true);
    expect(isNikonHighEfficiencyNef(heStarByMakerNote)).toBe(true);
    expect(isNikonHighEfficiencyNef(heByStreamStrip)).toBe(true);
    expect(isNikonHighEfficiencyNef(heByTileStream)).toBe(true);
    expect(isNikonHighEfficiencyNef(losslessNef)).toBe(false);
    expect(isNikonHighEfficiencyNef(nonNefWithHeBytes)).toBe(false);
    expect(isNikonHighEfficiencyNef(emptyNef)).toBe(false);
  });
});
