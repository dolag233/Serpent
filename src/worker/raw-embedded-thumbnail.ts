import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
} from 'node:fs';
import path from 'node:path';

/**
 * RAW camera files often contain a small, already demosaiced JPEG preview.
 * Reading that preview avoids asking LibRaw/OIIO to allocate and demosaic the
 * full sensor frame just to paint a 512px card. The parser is deliberately
 * conservative: unsupported/malformed containers return null and the caller
 * keeps the OIIO path as the correctness fallback.
 */

export const RAW_EMBEDDED_THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;
export const RAW_EMBEDDED_VIEWER_MAX_BYTES = 32 * 1024 * 1024;

const TIFF_HEADER_BYTES = 8;
const TIFF_ENTRY_BYTES = 12;
const MAX_IFD_ENTRIES = 4096;
const MAX_IFD_CHAIN = 8;
const MAX_SUBIFDS_PER_IFD = 16;
const MAX_SUBIFD_DEPTH = 2;
const MAX_VISITED_IFDS = 32;
const TIFF_HEADER_SCAN_BYTES = 64 * 1024;
const NIKON_MAKERNOTE_HEADER_BYTES = 10; // "Nikon\0" (6) + version/padding (4)

type TiffByteOrder = 'little' | 'big';

export interface RawEmbeddedThumbnail {
  jpeg: Buffer;
  orientation: number | null;
}

interface ParsedIfd {
  orientation: number | null;
  jpegOffset: number | null;
  jpegLength: number | null;
  compression: number | null;
  photometricInterpretation: number | null;
  newSubfileType: number | null;
  firstStripOffset: number | null;
  stripCount: number;
  firstStripByteCount: number | null;
  firstTileOffset: number | null;
  subIfdOffsets: number[];
  exifIfdOffset: number | null;
  makerNoteOffset: number | null;
  makerNoteLength: number | null;
  nefCompression: number | null;
  nikonPreviewIfdOffset: number | null;
  nextOffset: number;
}

interface JpegCandidate {
  absoluteOffset: number;
  length: number;
  orientation: number | null;
}

function readUInt16(buffer: Buffer, offset: number, byteOrder: TiffByteOrder): number | null {
  if (offset < 0 || offset + 2 > buffer.length) return null;
  return byteOrder === 'little'
    ? buffer.readUInt16LE(offset)
    : buffer.readUInt16BE(offset);
}

function readUInt32(buffer: Buffer, offset: number, byteOrder: TiffByteOrder): number | null {
  if (offset < 0 || offset + 4 > buffer.length) return null;
  return byteOrder === 'little'
    ? buffer.readUInt32LE(offset)
    : buffer.readUInt32BE(offset);
}

function safeAdd(left: number, right: number): number | null {
  const result = left + right;
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function readExact(
  handle: number,
  fileSize: number,
  offset: number,
  length: number,
): Buffer | null {
  if (
    !Number.isSafeInteger(offset)
    || !Number.isSafeInteger(length)
    || offset < 0
    || length < 0
  ) return null;
  const end = safeAdd(offset, length);
  if (end === null || end > fileSize) return null;
  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const count = readSync(
      handle,
      buffer,
      bytesRead,
      length - bytesRead,
      offset + bytesRead,
    );
    if (count <= 0) return null;
    bytesRead += count;
  }
  return buffer;
}

function readInlineScalar(
  entry: Buffer,
  type: number,
  count: number,
  byteOrder: TiffByteOrder,
): number | null {
  if (count !== 1) return null;
  // TIFF scalar tags may use LONG (4), IFD (13), SHORT (3), or BYTE (1).
  if (type === 4 || type === 13) return readUInt32(entry, 8, byteOrder);
  if (type === 3) return readUInt16(entry, 8, byteOrder);
  if (type === 1 && entry.length > 8) return entry[8] ?? null;
  return null;
}

function readIndirectOffsetArray(
  handle: number,
  fileSize: number,
  baseOffset: number,
  entry: Buffer,
  type: number,
  count: number,
  byteOrder: TiffByteOrder,
  maxItems: number,
): number[] {
  if (count <= 0) return [];
  const boundedCount = Math.min(count, maxItems);
  if (count === 1) {
    const scalar = readInlineScalar(entry, type, count, byteOrder);
    return scalar !== null ? [scalar] : [];
  }
  const unitSize = (type === 4 || type === 13) ? 4 : type === 3 ? 2 : 0;
  if (unitSize === 0) return [];
  if (count === 2 && unitSize === 2) {
    const first = readUInt16(entry, 8, byteOrder);
    const second = readUInt16(entry, 10, byteOrder);
    return [first, second].filter((value): value is number => value !== null);
  }
  const arrayOffset = readUInt32(entry, 8, byteOrder);
  if (arrayOffset === null) return [];
  const absoluteArrayOffset = safeAdd(baseOffset, arrayOffset);
  if (absoluteArrayOffset === null) return [];
  const raw = readExact(handle, fileSize, absoluteArrayOffset, boundedCount * unitSize);
  if (!raw) return [];
  const values: number[] = [];
  for (let index = 0; index < boundedCount; index += 1) {
    const value = unitSize === 4
      ? readUInt32(raw, index * 4, byteOrder)
      : readUInt16(raw, index * 2, byteOrder);
    if (value !== null) values.push(value);
  }
  return values;
}

function parseIfd(
  handle: number,
  fileSize: number,
  baseOffset: number,
  ifdOffset: number,
  byteOrder: TiffByteOrder,
): ParsedIfd | null {
  if (!Number.isSafeInteger(ifdOffset) || ifdOffset <= 0) return null;
  const absoluteOffset = safeAdd(baseOffset, ifdOffset);
  if (absoluteOffset === null) return null;
  const countBuffer = readExact(handle, fileSize, absoluteOffset, 2);
  if (!countBuffer) return null;
  const entryCount = readUInt16(countBuffer, 0, byteOrder);
  if (entryCount === null || entryCount > MAX_IFD_ENTRIES) return null;
  const tableLength = 2 + entryCount * TIFF_ENTRY_BYTES + 4;
  const table = readExact(handle, fileSize, absoluteOffset, tableLength);
  if (!table) return null;

  let orientation: number | null = null;
  let jpegOffset: number | null = null;
  let jpegLength: number | null = null;
  let compression: number | null = null;
  let photometricInterpretation: number | null = null;
  let newSubfileType: number | null = null;
  let firstStripOffset: number | null = null;
  let stripCount = 0;
  let firstStripByteCount: number | null = null;
  let firstTileOffset: number | null = null;
  let subIfdOffsets: number[] = [];
  let exifIfdOffset: number | null = null;
  let makerNoteOffset: number | null = null;
  let makerNoteLength: number | null = null;
  let nefCompression: number | null = null;
  let nikonPreviewIfdOffset: number | null = null;

  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = 2 + index * TIFF_ENTRY_BYTES;
    const tag = readUInt16(table, entryOffset, byteOrder);
    const type = readUInt16(table, entryOffset + 2, byteOrder);
    const count = readUInt32(table, entryOffset + 4, byteOrder);
    if (tag === null || type === null || count === null) return null;

    const entry = table.subarray(entryOffset, entryOffset + TIFF_ENTRY_BYTES);
    switch (tag) {
      case 0x00fe:
        newSubfileType = readInlineScalar(entry, type, count, byteOrder);
        break;
      case 0x0103:
        compression = readInlineScalar(entry, type, count, byteOrder);
        break;
      case 0x0106:
        photometricInterpretation = readInlineScalar(entry, type, count, byteOrder);
        break;
      case 0x0111: {
        stripCount = count;
        const values = readIndirectOffsetArray(handle, fileSize, baseOffset, entry, type, count, byteOrder, 1);
        if (values[0] !== undefined) firstStripOffset = values[0];
        break;
      }
      case 0x0112: {
        const value = readInlineScalar(entry, type, count, byteOrder);
        if (value !== null && value >= 1 && value <= 8) orientation = value;
        break;
      }
      case 0x0117: {
        const values = readIndirectOffsetArray(handle, fileSize, baseOffset, entry, type, count, byteOrder, 1);
        if (values[0] !== undefined) firstStripByteCount = values[0];
        break;
      }
      case 0x0144: {
        const values = readIndirectOffsetArray(handle, fileSize, baseOffset, entry, type, count, byteOrder, 1);
        if (values[0] !== undefined) firstTileOffset = values[0];
        break;
      }
      case 0x014a: {
        if (type === 4 || type === 13) {
          subIfdOffsets = readIndirectOffsetArray(
            handle,
            fileSize,
            baseOffset,
            entry,
            type,
            count,
            byteOrder,
            MAX_SUBIFDS_PER_IFD,
          );
        }
        break;
      }
      case 0x0201:
        jpegOffset = readInlineScalar(entry, type, count, byteOrder);
        break;
      case 0x0202:
        jpegLength = readInlineScalar(entry, type, count, byteOrder);
        break;
      case 0x8769:
        if (type === 4 || type === 13) {
          exifIfdOffset = readInlineScalar(entry, type, count, byteOrder);
        }
        break;
      case 0x927c:
        if ((type === 7 || type === 1) && count >= 18) {
          const offset = readUInt32(entry, 8, byteOrder);
          if (offset !== null) {
            makerNoteOffset = offset;
            makerNoteLength = count;
          }
        }
        break;
      case 0x0011:
        if (type === 4 || type === 13 || type === 3) {
          nikonPreviewIfdOffset = readInlineScalar(entry, type, count, byteOrder);
        }
        break;
      case 0x0093:
        nefCompression = readInlineScalar(entry, type, count, byteOrder);
        break;
      default:
        break;
    }
  }

  const nextOffset = readUInt32(table, table.length - 4, byteOrder);
  return {
    orientation,
    jpegOffset,
    jpegLength,
    compression,
    photometricInterpretation,
    newSubfileType,
    firstStripOffset,
    stripCount,
    firstStripByteCount,
    firstTileOffset,
    subIfdOffsets,
    exifIfdOffset,
    makerNoteOffset,
    makerNoteLength,
    nefCompression,
    nikonPreviewIfdOffset,
    nextOffset: nextOffset ?? 0,
  };
}

interface TiffHeaderInfo {
  byteOrder: TiffByteOrder;
  firstIfdOffset: number;
}

function readTiffHeader(
  handle: number,
  fileSize: number,
  baseOffset: number,
): TiffHeaderInfo | null {
  const header = readExact(handle, fileSize, baseOffset, TIFF_HEADER_BYTES);
  if (!header) return null;
  const byteOrder = header[0] === 0x49 && header[1] === 0x49
    ? 'little'
    : header[0] === 0x4d && header[1] === 0x4d
      ? 'big'
      : null;
  if (!byteOrder || readUInt16(header, 2, byteOrder) !== 42) return null;
  const firstIfdOffset = readUInt32(header, 4, byteOrder);
  if (firstIfdOffset === null) return null;
  return { byteOrder, firstIfdOffset };
}

interface ParsedNikonMakerNote {
  makerNoteBase: number;
  byteOrder: TiffByteOrder;
  nefCompression: number | null;
  previewIfdOffset: number | null;
}

function parseNikonMakerNote(
  handle: number,
  fileSize: number,
  baseOffset: number,
  makerNoteOffset: number,
  makerNoteLength: number,
): ParsedNikonMakerNote | null {
  if (makerNoteLength < NIKON_MAKERNOTE_HEADER_BYTES + TIFF_HEADER_BYTES) return null;
  const makerHeaderOffset = safeAdd(baseOffset, makerNoteOffset);
  if (makerHeaderOffset === null) return null;
  const prefix = readExact(handle, fileSize, makerHeaderOffset, NIKON_MAKERNOTE_HEADER_BYTES);
  if (!prefix) return null;
  if (
    prefix[0] !== 0x4e // N
    || prefix[1] !== 0x69 // i
    || prefix[2] !== 0x6b // k
    || prefix[3] !== 0x6f // o
    || prefix[4] !== 0x6e // n
    || prefix[5] !== 0x00
  ) {
    return null;
  }
  const makerNoteBase = safeAdd(makerHeaderOffset, NIKON_MAKERNOTE_HEADER_BYTES);
  if (makerNoteBase === null) return null;
  const tiff = readTiffHeader(handle, fileSize, makerNoteBase);
  if (!tiff) return null;
  const ifd = parseIfd(handle, fileSize, makerNoteBase, tiff.firstIfdOffset, tiff.byteOrder);
  if (!ifd) return null;
  return {
    makerNoteBase,
    byteOrder: tiff.byteOrder,
    nefCompression: ifd.nefCompression,
    previewIfdOffset: ifd.nikonPreviewIfdOffset,
  };
}

interface TiffTraversalResult {
  candidates: JpegCandidate[];
  nefCompression: number | null;
  rawIfdStreamOffsets: number[];
}

function collectTiffStructure(
  handle: number,
  fileSize: number,
  baseOffset: number,
  maxBytes: number,
): TiffTraversalResult | null {
  const header = readTiffHeader(handle, fileSize, baseOffset);
  if (!header) return null;

  const candidates: JpegCandidate[] = [];
  const rawIfdStreamOffsets: number[] = [];
  let nefCompression: number | null = null;
  const visitedIfds = new Set<number>();
  let sourceOrientation: number | null = null;

  const recordCandidate = (
    offsetBase: number,
    offset: number,
    length: number,
    orientation: number | null,
  ): void => {
    const absoluteOffset = safeAdd(offsetBase, offset);
    if (
      absoluteOffset !== null
      && length > 0
      && length <= maxBytes
      && safeAdd(absoluteOffset, length) !== null
      && absoluteOffset + length <= fileSize
    ) {
      candidates.push({
        absoluteOffset,
        length,
        orientation: orientation ?? sourceOrientation,
      });
    }
  };

  const inspectIfdTree = (
    ifdBase: number,
    startOffset: number,
    byteOrder: TiffByteOrder,
    subIfdDepth: number,
  ): void => {
    let currentOffset = startOffset;
    for (let depth = 0; depth < MAX_IFD_CHAIN && currentOffset > 0; depth += 1) {
      if (visitedIfds.size >= MAX_VISITED_IFDS) return;
      const absoluteIfdOffset = safeAdd(ifdBase, currentOffset);
      if (absoluteIfdOffset === null || visitedIfds.has(absoluteIfdOffset)) return;
      visitedIfds.add(absoluteIfdOffset);

      const ifd = parseIfd(handle, fileSize, ifdBase, currentOffset, byteOrder);
      if (!ifd) return;
      if (subIfdDepth === 0 && depth === 0 && ifdBase === baseOffset) {
        sourceOrientation = ifd.orientation;
      }

      if (ifd.jpegOffset !== null && ifd.jpegLength !== null) {
        recordCandidate(ifdBase, ifd.jpegOffset, ifd.jpegLength, ifd.orientation);
      } else if (
        (ifd.compression === 6 || ifd.compression === 7)
        && ifd.stripCount === 1
        && ifd.firstStripOffset !== null
        && ifd.firstStripByteCount !== null
      ) {
        recordCandidate(ifdBase, ifd.firstStripOffset, ifd.firstStripByteCount, ifd.orientation);
      }

      const isNonJpegRawIfd = ifd.compression !== 6
        && ifd.compression !== 7
        && ifd.jpegOffset === null
        && (
          ifd.photometricInterpretation === 32803
          || ifd.compression === 34713
          || ifd.compression === 34892
          || ifd.newSubfileType === 0
        );
      if (isNonJpegRawIfd) {
        const streamOffset = ifd.firstStripOffset ?? ifd.firstTileOffset;
        if (streamOffset !== null) {
          const absoluteStreamOffset = safeAdd(ifdBase, streamOffset);
          if (absoluteStreamOffset !== null) {
            rawIfdStreamOffsets.push(absoluteStreamOffset);
          }
        }
      }

      if (subIfdDepth < MAX_SUBIFD_DEPTH) {
        for (const subOffset of ifd.subIfdOffsets) {
          inspectIfdTree(ifdBase, subOffset, byteOrder, subIfdDepth + 1);
        }
      }

      if (ifdBase === baseOffset && subIfdDepth === 0 && ifd.exifIfdOffset !== null) {
        const exifIfd = parseIfd(handle, fileSize, ifdBase, ifd.exifIfdOffset, byteOrder);
        if (exifIfd?.makerNoteOffset !== null && exifIfd?.makerNoteOffset !== undefined && exifIfd.makerNoteLength !== null) {
          const makerNote = parseNikonMakerNote(
            handle,
            fileSize,
            ifdBase,
            exifIfd.makerNoteOffset,
            exifIfd.makerNoteLength,
          );
          if (makerNote) {
            if (makerNote.nefCompression !== null) {
              nefCompression = makerNote.nefCompression;
            }
            if (makerNote.previewIfdOffset !== null) {
              const previewIfd = parseIfd(
                handle,
                fileSize,
                makerNote.makerNoteBase,
                makerNote.previewIfdOffset,
                makerNote.byteOrder,
              );
              if (previewIfd) {
                if (previewIfd.jpegOffset !== null && previewIfd.jpegLength !== null) {
                  recordCandidate(
                    makerNote.makerNoteBase,
                    previewIfd.jpegOffset,
                    previewIfd.jpegLength,
                    previewIfd.orientation,
                  );
                } else if (
                  previewIfd.stripCount === 1
                  && previewIfd.firstStripOffset !== null
                  && previewIfd.firstStripByteCount !== null
                ) {
                  recordCandidate(
                    makerNote.makerNoteBase,
                    previewIfd.firstStripOffset,
                    previewIfd.firstStripByteCount,
                    previewIfd.orientation,
                  );
                }
              }
            }
          }
        }
      }

      currentOffset = ifd.nextOffset;
    }
  };

  inspectIfdTree(baseOffset, header.firstIfdOffset, header.byteOrder, 0);
  return { candidates, nefCompression, rawIfdStreamOffsets };
}

function extractFromTiffBase(
  handle: number,
  fileSize: number,
  baseOffset: number,
  maxBytes: number,
): RawEmbeddedThumbnail | null {
  const structure = collectTiffStructure(handle, fileSize, baseOffset, maxBytes);
  if (!structure || structure.candidates.length === 0) return null;

  const sorted = [...structure.candidates].sort((left, right) => right.length - left.length);
  for (const candidate of sorted) {
    const magic = readExact(handle, fileSize, candidate.absoluteOffset, 3);
    if (magic && magic[0] === 0xff && magic[1] === 0xd8 && magic[2] === 0xff) {
      const jpeg = readExact(handle, fileSize, candidate.absoluteOffset, candidate.length);
      if (jpeg) {
        return { jpeg, orientation: candidate.orientation };
      }
    }
  }
  return null;
}

function tiffSignatureAt(buffer: Buffer, offset: number): boolean {
  return (
    offset >= 0
    && offset + TIFF_HEADER_BYTES <= buffer.length
    && (
      (buffer[offset] === 0x49 && buffer[offset + 1] === 0x49)
      || (buffer[offset] === 0x4d && buffer[offset + 1] === 0x4d)
    )
    && (
      buffer[offset + 2] === 42
      || buffer[offset + 2] === 0
    )
  );
}

/**
 * Extract a bounded embedded JPEG preview from a classic TIFF-based RAW file.
 * Traverses IFD0/IFD1, SubIFDs (0x014a), and Nikon MakerNote PreviewIFD (0x0011)
 * and picks the largest valid JPEG within `maxBytes`.
 * CR3/ISO-BMFF and maker-specific previews that do not use IFD JPEG tags
 * intentionally return null and continue through the OIIO/LibRaw fallback.
 */
export function extractRawEmbeddedThumbnail(
  absoluteFilePath: string,
  options?: { maxBytes?: number },
): RawEmbeddedThumbnail | null {
  const maxBytes = options?.maxBytes ?? RAW_EMBEDDED_THUMBNAIL_MAX_BYTES;
  let handle: number | undefined;
  try {
    handle = openSync(absoluteFilePath, 'r');
    const fileSize = fstatSync(handle).size;
    if (!Number.isSafeInteger(fileSize) || fileSize < TIFF_HEADER_BYTES) return null;

    const scanLength = Math.min(fileSize, TIFF_HEADER_SCAN_BYTES);
    const scan = readExact(handle, fileSize, 0, scanLength);
    if (!scan) return null;
    const candidates = [0];
    for (let offset = 1; offset + TIFF_HEADER_BYTES <= scan.length; offset += 1) {
      if (tiffSignatureAt(scan, offset)) candidates.push(offset);
    }
    for (const candidate of candidates) {
      const jpeg = extractFromTiffBase(handle, fileSize, candidate, maxBytes);
      if (jpeg) return jpeg;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** Extract the largest embedded JPEG preview (up to 32 MiB) for full-resolution viewer fallback. */
export function extractRawEmbeddedViewerPreview(absoluteFilePath: string): RawEmbeddedThumbnail | null {
  return extractRawEmbeddedThumbnail(absoluteFilePath, {
    maxBytes: RAW_EMBEDDED_VIEWER_MAX_BYTES,
  });
}

/**
 * Detect Nikon High Efficiency (HE, NEFCompression=13) and High Efficiency★
 * (HE*, NEFCompression=14) compressed NEF files whose JPEG-XS/TicoRAW
 * codestreams (FF 10 FF 50) are unsupported by bundled LibRaw 0.22.1.
 */
export function isNikonHighEfficiencyNef(absoluteFilePath: string): boolean {
  if (path.extname(absoluteFilePath).toLowerCase() !== '.nef') return false;
  let handle: number | undefined;
  try {
    handle = openSync(absoluteFilePath, 'r');
    const fileSize = fstatSync(handle).size;
    if (!Number.isSafeInteger(fileSize) || fileSize < TIFF_HEADER_BYTES) return false;
    const structure = collectTiffStructure(handle, fileSize, 0, RAW_EMBEDDED_VIEWER_MAX_BYTES);
    if (!structure) return false;
    if (structure.nefCompression === 13 || structure.nefCompression === 14) {
      return true;
    }
    for (const streamOffset of structure.rawIfdStreamOffsets) {
      const magic = readExact(handle, fileSize, streamOffset, 4);
      if (
        magic
        && magic[0] === 0xff
        && magic[1] === 0x10
        && magic[2] === 0xff
        && magic[3] === 0x50
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** Keep tone probing on the original camera JPEG bytes. */
export function extractRawEmbeddedJpegThumbnail(filePath: string): Buffer | null {
  return extractRawEmbeddedThumbnail(filePath)?.jpeg ?? null;
}

/** Add a minimal EXIF block without decoding/re-encoding camera colours.
 * Call only after confirming the JPEG has no valid orientation of its own.
 */
export function jpegWithFallbackOrientation(jpeg: Buffer, orientation: number): Buffer {
  const segment = Buffer.alloc(36);
  segment.writeUInt16BE(0xffe1, 0);
  segment.writeUInt16BE(34, 2);
  segment.write('Exif\0\0', 4, 'binary');
  segment.write('II', 10, 'ascii');
  segment.writeUInt16LE(42, 12);
  segment.writeUInt32LE(8, 14);
  segment.writeUInt16LE(1, 18);
  segment.writeUInt16LE(0x0112, 20);
  segment.writeUInt16LE(3, 22);
  segment.writeUInt32LE(1, 24);
  segment.writeUInt16LE(orientation, 28);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}
