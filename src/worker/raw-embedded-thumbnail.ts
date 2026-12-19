import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
} from 'node:fs';
import path from 'node:path';

/**
 * RAW camera files often contain one or more already-demosaiced camera JPEG
 * previews (in chained IFDs, TIFF SubIFDs 0x014a such as Nikon JpgFromRaw, or
 * Nikon MakerNote PreviewIFD 0x0011).
 *
 * Reading that preview avoids asking LibRaw/OIIO to allocate and demosaic the
 * full sensor frame just to paint a 512px card, and serves as the authoritative
 * full-resolution display source for proprietary RAW streams that open-source
 * LibRaw cannot decode (such as Nikon High Efficiency / High Efficiency*
 * intoPIX TicoRAW / ISO/IEC 21122 JPEG XS codestreams).
 */

export const RAW_EMBEDDED_THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;
export const RAW_EMBEDDED_VIEWER_MAX_BYTES = 64 * 1024 * 1024;

/** Nikon MakerNote NEFCompression values for High Efficiency (13) & High Efficiency* (14). */
export const NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY = 13;
export const NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR = 14;

const TIFF_HEADER_BYTES = 8;
const TIFF_ENTRY_BYTES = 12;
const MAX_IFD_ENTRIES = 4096;
const MAX_IFD_CHAIN = 8;
const MAX_SUB_IFDS = 16;
const MAX_VISITED_IFDS = 32;
const TIFF_HEADER_SCAN_BYTES = 64 * 1024;

/** ISO/IEC 21122 JPEG XS Start-of-Codestream (0xFF10) + Capabilities (0xFF50) markers. */
const JPEG_XS_SOC_CAP_MAGIC = Buffer.from([0xff, 0x10, 0xff, 0x50]);
const NIKON_MAKERNOTE_MAGIC = Buffer.from([0x4e, 0x69, 0x6b, 0x6f, 0x6e, 0x00]); // "Nikon\0"

type TiffByteOrder = 'little' | 'big';

export interface RawEmbeddedThumbnail {
  jpeg: Buffer;
  orientation: number | null;
}

export interface ExtractRawEmbeddedOptions {
  maxBytes?: number;
}

interface JpegCandidateSpan {
  absoluteOffset: number;
  length: number;
  orientation: number | null;
}

interface ParsedIfd {
  orientation: number | null;
  subfileType: number | null;
  compression: number | null;
  jpegOffset: number | null;
  jpegLength: number | null;
  firstStripOffset: number | null;
  singleStripLength: number | null;
  subIfdOffsets: number[];
  exifIfdOffset: number | null;
  makerNoteOffset: number | null;
  makerNoteLength: number | null;
  nextOffset: number;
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
  // Classic TIFF scalar variants: LONG (4), IFD (13), SHORT (3), BYTE (1).
  if (type === 4 || type === 13) return readUInt32(entry, 8, byteOrder);
  if (type === 3) return readUInt16(entry, 8, byteOrder);
  if (type === 1 && entry.length > 8) return entry[8] ?? null;
  return null;
}

function readScalarArray(
  handle: number,
  fileSize: number,
  baseOffset: number,
  entry: Buffer,
  type: number,
  count: number,
  byteOrder: TiffByteOrder,
  maxItems: number,
): number[] {
  if (!Number.isSafeInteger(count) || count <= 0) return [];
  const elemBytes = type === 3 ? 2 : (type === 4 || type === 13) ? 4 : 0;
  if (elemBytes === 0) return [];
  const boundedCount = Math.min(count, maxItems);
  const totalBytes = count * elemBytes;
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) return [];

  let rawValues: Buffer | null;
  if (totalBytes <= 4) {
    rawValues = entry.subarray(8, 8 + boundedCount * elemBytes);
  } else {
    const valueRelOffset = readUInt32(entry, 8, byteOrder);
    if (valueRelOffset === null) return [];
    const valueAbsOffset = safeAdd(baseOffset, valueRelOffset);
    if (valueAbsOffset === null) return [];
    rawValues = readExact(handle, fileSize, valueAbsOffset, boundedCount * elemBytes);
  }
  if (!rawValues) return [];

  const values: number[] = [];
  for (let i = 0; i < boundedCount; i += 1) {
    const item = elemBytes === 2
      ? readUInt16(rawValues, i * 2, byteOrder)
      : readUInt32(rawValues, i * 4, byteOrder);
    if (item !== null && item > 0) values.push(item);
  }
  return values;
}

function parseTiffHeader(
  handle: number,
  fileSize: number,
  baseOffset: number,
): { byteOrder: TiffByteOrder; firstIfdOffset: number } | null {
  const header = readExact(handle, fileSize, baseOffset, TIFF_HEADER_BYTES);
  if (!header) return null;
  const byteOrder: TiffByteOrder | null = header[0] === 0x49 && header[1] === 0x49
    ? 'little'
    : header[0] === 0x4d && header[1] === 0x4d
      ? 'big'
      : null;
  if (!byteOrder || readUInt16(header, 2, byteOrder) !== 42) return null;
  const firstIfdOffset = readUInt32(header, 4, byteOrder);
  if (firstIfdOffset === null || firstIfdOffset <= 0) return null;
  return { byteOrder, firstIfdOffset };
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
  let subfileType: number | null = null;
  let compression: number | null = null;
  let jpegOffset: number | null = null;
  let jpegLength: number | null = null;
  let firstStripOffset: number | null = null;
  let singleStripLength: number | null = null;
  let subIfdOffsets: number[] = [];
  let exifIfdOffset: number | null = null;
  let makerNoteOffset: number | null = null;
  let makerNoteLength: number | null = null;

  for (let index = 0; index < entryCount; index += 1) {
    const entryOffset = 2 + index * TIFF_ENTRY_BYTES;
    const tag = readUInt16(table, entryOffset, byteOrder);
    const type = readUInt16(table, entryOffset + 2, byteOrder);
    const count = readUInt32(table, entryOffset + 4, byteOrder);
    if (tag === null || type === null || count === null) return null;
    const entrySlice = table.subarray(entryOffset, entryOffset + TIFF_ENTRY_BYTES);

    switch (tag) {
      case 0x00fe: // NewSubfileType / SubfileType
        subfileType = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x0103: // Compression
        compression = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x0111: // StripOffsets
      case 0x0144: { // TileOffsets
        if (firstStripOffset === null) {
          const offsets = readScalarArray(
            handle,
            fileSize,
            baseOffset,
            entrySlice,
            type,
            count,
            byteOrder,
            1,
          );
          if (offsets.length > 0) firstStripOffset = offsets[0]!;
        }
        break;
      }
      case 0x0112: { // Orientation
        const value = readInlineScalar(entrySlice, type, count, byteOrder);
        if (value !== null && value >= 1 && value <= 8) orientation = value;
        break;
      }
      case 0x0117: // StripByteCounts (single-strip embedded JPEG variant)
        singleStripLength = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x014a: // SubIFDs (Nikon NEF stores full-size JpgFromRaw & sensor RAW here)
        subIfdOffsets = readScalarArray(
          handle,
          fileSize,
          baseOffset,
          entrySlice,
          type,
          count,
          byteOrder,
          MAX_SUB_IFDS,
        );
        break;
      case 0x0201: // JPEGInterchangeFormat / JpgFromRawStart
        jpegOffset = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x0202: // JPEGInterchangeFormatLength / JpgFromRawLength
        jpegLength = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x8769: // ExifIFD
        exifIfdOffset = readInlineScalar(entrySlice, type, count, byteOrder);
        break;
      case 0x927c: { // MakerNote (inside ExifIFD)
        if ((type === 7 || type === 1) && count >= 18) {
          const relOffset = readUInt32(entrySlice, 8, byteOrder);
          if (relOffset !== null && relOffset > 0) {
            makerNoteOffset = relOffset;
            makerNoteLength = count;
          }
        }
        break;
      }
      default:
        break;
    }
  }

  const nextOffset = readUInt32(table, table.length - 4, byteOrder);
  return {
    orientation,
    subfileType,
    compression,
    jpegOffset,
    jpegLength,
    firstStripOffset,
    singleStripLength,
    subIfdOffsets,
    exifIfdOffset,
    makerNoteOffset,
    makerNoteLength,
    nextOffset: nextOffset ?? 0,
  };
}

interface ParsedNikonMakerNote {
  nefCompression: number | null;
  previewJpeg: JpegCandidateSpan | null;
}

/**
 * Parse Nikon Type-3 MakerNote ("Nikon\0" + 4-byte version + embedded TIFF at +10).
 * Inspects:
 * - 0x0011 (PreviewIFD -> 0x0201 / 0x0202 medium JPEG preview)
 * - 0x0051 (MakerNotes0x51 -> uint16 at +10 relocated NEFCompression on Z9/Z8/Zf/Z6III/Z5II/Z50II/ZR)
 * - 0x0093 (classic NEFCompression uint16)
 */
function parseNikonMakerNote(
  handle: number,
  fileSize: number,
  makerNoteAbsOffset: number,
  makerNoteLength: number,
  outerOrientation: number | null,
): ParsedNikonMakerNote | null {
  if (makerNoteLength < 18) return null;
  const prefix = readExact(handle, fileSize, makerNoteAbsOffset, 10);
  if (!prefix || !prefix.subarray(0, 6).equals(NIKON_MAKERNOTE_MAGIC)) return null;

  const makerTiffBase = safeAdd(makerNoteAbsOffset, 10);
  if (makerTiffBase === null) return null;
  const makerHeader = parseTiffHeader(handle, fileSize, makerTiffBase);
  if (!makerHeader) return null;

  const absoluteIfdOffset = safeAdd(makerTiffBase, makerHeader.firstIfdOffset);
  if (absoluteIfdOffset === null) return null;
  const countBuffer = readExact(handle, fileSize, absoluteIfdOffset, 2);
  if (!countBuffer) return null;
  const entryCount = readUInt16(countBuffer, 0, makerHeader.byteOrder);
  if (entryCount === null || entryCount > MAX_IFD_ENTRIES) return null;
  const table = readExact(
    handle,
    fileSize,
    absoluteIfdOffset,
    2 + entryCount * TIFF_ENTRY_BYTES + 4,
  );
  if (!table) return null;

  let nefCompression: number | null = null;
  let previewIfdRelOffset: number | null = null;

  for (let i = 0; i < entryCount; i += 1) {
    const entryOffset = 2 + i * TIFF_ENTRY_BYTES;
    const tag = readUInt16(table, entryOffset, makerHeader.byteOrder);
    const type = readUInt16(table, entryOffset + 2, makerHeader.byteOrder);
    const count = readUInt32(table, entryOffset + 4, makerHeader.byteOrder);
    if (tag === null || type === null || count === null) break;
    const entrySlice = table.subarray(entryOffset, entryOffset + TIFF_ENTRY_BYTES);

    if (tag === 0x0011) {
      previewIfdRelOffset = readInlineScalar(entrySlice, type, count, makerHeader.byteOrder);
    } else if (tag === 0x0093) {
      const value = readInlineScalar(entrySlice, type, count, makerHeader.byteOrder);
      if (value !== null) nefCompression = value;
    } else if (tag === 0x0051 && (type === 7 || type === 1) && count >= 12) {
      const blockRelOffset = readUInt32(entrySlice, 8, makerHeader.byteOrder);
      const blockAbsOffset = blockRelOffset !== null ? safeAdd(makerTiffBase, blockRelOffset) : null;
      const block = blockAbsOffset !== null ? readExact(handle, fileSize, blockAbsOffset, 12) : null;
      if (block) {
        const relocated = readUInt16(block, 10, makerHeader.byteOrder);
        if (relocated !== null && relocated > 0) nefCompression = relocated;
      }
    }
  }

  let previewJpeg: JpegCandidateSpan | null = null;
  if (previewIfdRelOffset !== null && previewIfdRelOffset > 0) {
    const previewIfd = parseIfd(
      handle,
      fileSize,
      makerTiffBase,
      previewIfdRelOffset,
      makerHeader.byteOrder,
    );
    if (
      previewIfd
      && previewIfd.jpegOffset !== null
      && previewIfd.jpegLength !== null
      && previewIfd.jpegLength > 0
    ) {
      const absJpegOffset = safeAdd(makerTiffBase, previewIfd.jpegOffset);
      if (absJpegOffset !== null) {
        previewJpeg = {
          absoluteOffset: absJpegOffset,
          length: previewIfd.jpegLength,
          orientation: previewIfd.orientation ?? outerOrientation,
        };
      }
    }
  }

  return { nefCompression, previewJpeg };
}

function recordIfdJpegCandidates(
  ifd: ParsedIfd,
  baseOffset: number,
  fallbackOrientation: number | null,
  maxBytes: number,
  candidates: JpegCandidateSpan[],
): void {
  const orientation = ifd.orientation ?? fallbackOrientation;
  if (
    ifd.jpegOffset !== null
    && ifd.jpegLength !== null
    && ifd.jpegLength > 0
    && ifd.jpegLength <= maxBytes
  ) {
    const absoluteOffset = safeAdd(baseOffset, ifd.jpegOffset);
    if (absoluteOffset !== null) {
      candidates.push({ absoluteOffset, length: ifd.jpegLength, orientation });
    }
  } else if (
    (ifd.compression === 6 || ifd.compression === 7)
    && ifd.firstStripOffset !== null
    && ifd.singleStripLength !== null
    && ifd.singleStripLength > 0
    && ifd.singleStripLength <= maxBytes
  ) {
    const absoluteOffset = safeAdd(baseOffset, ifd.firstStripOffset);
    if (absoluteOffset !== null) {
      candidates.push({ absoluteOffset, length: ifd.singleStripLength, orientation });
    }
  }
}

function extractFromTiffBase(
  handle: number,
  fileSize: number,
  baseOffset: number,
  maxBytes: number,
): RawEmbeddedThumbnail | null {
  const tiff = parseTiffHeader(handle, fileSize, baseOffset);
  if (!tiff) return null;

  const candidates: JpegCandidateSpan[] = [];
  const visitedOffsets = new Set<number>();
  const subIfdQueue: number[] = [];
  let exifIfdOffset: number | null = null;
  let sourceOrientation: number | null = null;

  let currentOffset = tiff.firstIfdOffset;
  for (let depth = 0; depth < MAX_IFD_CHAIN && currentOffset > 0; depth += 1) {
    if (visitedOffsets.has(currentOffset) || visitedOffsets.size >= MAX_VISITED_IFDS) break;
    visitedOffsets.add(currentOffset);

    const ifd = parseIfd(handle, fileSize, baseOffset, currentOffset, tiff.byteOrder);
    if (!ifd) break;
    if (depth === 0) {
      sourceOrientation = ifd.orientation;
      exifIfdOffset = ifd.exifIfdOffset;
    }
    recordIfdJpegCandidates(ifd, baseOffset, sourceOrientation, maxBytes, candidates);
    for (const subOffset of ifd.subIfdOffsets) {
      if (!visitedOffsets.has(subOffset)) subIfdQueue.push(subOffset);
    }
    currentOffset = ifd.nextOffset;
  }

  // Follow TIFF SubIFDs (0x014a), where Nikon NEF & DNG writers store full-size JpgFromRaw.
  while (subIfdQueue.length > 0 && visitedOffsets.size < MAX_VISITED_IFDS) {
    const subOffset = subIfdQueue.shift()!;
    if (visitedOffsets.has(subOffset)) continue;
    visitedOffsets.add(subOffset);
    const subIfd = parseIfd(handle, fileSize, baseOffset, subOffset, tiff.byteOrder);
    if (!subIfd) continue;
    recordIfdJpegCandidates(subIfd, baseOffset, sourceOrientation, maxBytes, candidates);
  }

  // Follow ExifIFD -> Nikon MakerNote -> PreviewIFD (0x0011) if present.
  if (exifIfdOffset !== null && exifIfdOffset > 0 && !visitedOffsets.has(exifIfdOffset)) {
    visitedOffsets.add(exifIfdOffset);
    const exifIfd = parseIfd(handle, fileSize, baseOffset, exifIfdOffset, tiff.byteOrder);
    if (exifIfd && exifIfd.makerNoteOffset !== null && exifIfd.makerNoteLength !== null) {
      const makerAbs = safeAdd(baseOffset, exifIfd.makerNoteOffset);
      if (makerAbs !== null) {
        const nikon = parseNikonMakerNote(
          handle,
          fileSize,
          makerAbs,
          exifIfd.makerNoteLength,
          sourceOrientation,
        );
        if (
          nikon?.previewJpeg
          && nikon.previewJpeg.length > 0
          && nikon.previewJpeg.length <= maxBytes
        ) {
          candidates.push(nikon.previewJpeg);
        }
      }
    }
  }

  if (candidates.length === 0) return null;

  // Prefer the highest-resolution / largest valid JPEG preview (e.g. SubIFD#0
  // 8256x5504 JpgFromRaw over 1620x1080 PreviewIFD or 160x120 IFD thumbnail).
  candidates.sort((left, right) => right.length - left.length);

  for (const candidate of candidates) {
    const soi = readExact(handle, fileSize, candidate.absoluteOffset, Math.min(3, candidate.length));
    if (!soi || soi.length < 3 || soi[0] !== 0xff || soi[1] !== 0xd8 || soi[2] !== 0xff) {
      continue;
    }
    const jpeg = readExact(handle, fileSize, candidate.absoluteOffset, candidate.length);
    if (jpeg && jpeg.length >= 3) {
      return { jpeg, orientation: candidate.orientation };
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
 * Extract a bounded embedded JPEG preview from a classic TIFF-based RAW file
 * (including SubIFDs 0x014a and Nikon MakerNote PreviewIFD).
 * CR3/ISO-BMFF and maker-specific previews that do not use IFD JPEG tags
 * intentionally return null and continue through the OIIO/LibRaw fallback.
 */
export function extractRawEmbeddedThumbnail(
  absoluteFilePath: string,
  options?: ExtractRawEmbeddedOptions,
): RawEmbeddedThumbnail | null {
  const maxBytes = options?.maxBytes !== undefined
    && Number.isSafeInteger(options.maxBytes)
    && options.maxBytes > 0
    ? options.maxBytes
    : RAW_EMBEDDED_THUMBNAIL_MAX_BYTES;
  let handle: number | undefined;
  try {
    handle = openSync(absoluteFilePath, 'r');
    const fileSize = fstatSync(handle).size;
    if (!Number.isSafeInteger(fileSize) || fileSize < TIFF_HEADER_BYTES) return null;

    const direct = extractFromTiffBase(handle, fileSize, 0, maxBytes);
    if (direct) return direct;

    const scanLength = Math.min(fileSize, TIFF_HEADER_SCAN_BYTES);
    const scan = readExact(handle, fileSize, 0, scanLength);
    if (!scan) return null;
    for (let offset = 1; offset + TIFF_HEADER_BYTES <= scan.length; offset += 1) {
      if (!tiffSignatureAt(scan, offset)) continue;
      const jpeg = extractFromTiffBase(handle, fileSize, offset, maxBytes);
      if (jpeg) return jpeg;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** Keep tone probing on the original camera JPEG bytes. */
export function extractRawEmbeddedJpegThumbnail(filePath: string): Buffer | null {
  return extractRawEmbeddedThumbnail(filePath)?.jpeg ?? null;
}

function hasJpegXsCodestreamMagic(
  handle: number,
  fileSize: number,
  baseOffset: number,
  ifd: ParsedIfd,
): boolean {
  if (ifd.firstStripOffset === null) return false;
  if (ifd.compression !== 34713 && ifd.subfileType !== 0) return false;
  const stripAbsOffset = safeAdd(baseOffset, ifd.firstStripOffset);
  if (stripAbsOffset === null) return false;
  const magic = readExact(handle, fileSize, stripAbsOffset, JPEG_XS_SOC_CAP_MAGIC.length);
  return Boolean(magic && magic.equals(JPEG_XS_SOC_CAP_MAGIC));
}

function isHighEfficiencyNefCompressionValue(value: number | null): boolean {
  return (
    value === NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY
    || value === NIKON_NEF_COMPRESSION_HIGH_EFFICIENCY_STAR
  );
}

/**
 * Detect Nikon High Efficiency (HE) and High Efficiency* (HE*) NEF files
 * encoded with intoPIX TicoRAW (ISO/IEC 21122 JPEG XS codestream).
 *
 * Bundled open-source LibRaw/OIIO cannot decode TicoRAW: LibRaw 0.21 routes
 * Compression=34713 into its legacy Nikon Huffman decoder and succeeds (exit 0)
 * with garbled colour static, while newer LibRaw stubs fail with unsupported.
 * Detecting TicoRAW via both the RAW strip JPEG XS markers (0xFF 0x10 0xFF 0x50)
 * and Nikon MakerNote NEFCompression (13 = HE, 14 = HE* in 0x0051+10 or 0x0093)
 * lets Serpent serve the camera's full-resolution embedded JPEG cleanly while
 * keeping Lossless / Uncompressed NEF files on full LibRaw demosaicing.
 */
export function isNikonHighEfficiencyRaw(absoluteFilePath: string): boolean {
  const extension = path.extname(absoluteFilePath).toLowerCase();
  if (extension !== '.nef' && extension !== '.nrw') return false;

  let handle: number | undefined;
  try {
    handle = openSync(absoluteFilePath, 'r');
    const fileSize = fstatSync(handle).size;
    if (!Number.isSafeInteger(fileSize) || fileSize < TIFF_HEADER_BYTES) return false;

    const tiff = parseTiffHeader(handle, fileSize, 0);
    if (!tiff) return false;

    const visitedOffsets = new Set<number>();
    const subIfdQueue: number[] = [];
    let exifIfdOffset: number | null = null;

    let currentOffset = tiff.firstIfdOffset;
    for (let depth = 0; depth < MAX_IFD_CHAIN && currentOffset > 0; depth += 1) {
      if (visitedOffsets.has(currentOffset) || visitedOffsets.size >= MAX_VISITED_IFDS) break;
      visitedOffsets.add(currentOffset);
      const ifd = parseIfd(handle, fileSize, 0, currentOffset, tiff.byteOrder);
      if (!ifd) break;
      if (hasJpegXsCodestreamMagic(handle, fileSize, 0, ifd)) return true;
      if (depth === 0) exifIfdOffset = ifd.exifIfdOffset;
      for (const subOffset of ifd.subIfdOffsets) {
        if (!visitedOffsets.has(subOffset)) subIfdQueue.push(subOffset);
      }
      currentOffset = ifd.nextOffset;
    }

    while (subIfdQueue.length > 0 && visitedOffsets.size < MAX_VISITED_IFDS) {
      const subOffset = subIfdQueue.shift()!;
      if (visitedOffsets.has(subOffset)) continue;
      visitedOffsets.add(subOffset);
      const subIfd = parseIfd(handle, fileSize, 0, subOffset, tiff.byteOrder);
      if (!subIfd) continue;
      if (hasJpegXsCodestreamMagic(handle, fileSize, 0, subIfd)) return true;
    }

    if (exifIfdOffset !== null && exifIfdOffset > 0 && !visitedOffsets.has(exifIfdOffset)) {
      const exifIfd = parseIfd(handle, fileSize, 0, exifIfdOffset, tiff.byteOrder);
      if (exifIfd && exifIfd.makerNoteOffset !== null && exifIfd.makerNoteLength !== null) {
        const nikon = parseNikonMakerNote(
          handle,
          fileSize,
          exifIfd.makerNoteOffset,
          exifIfd.makerNoteLength,
          null,
        );
        if (isHighEfficiencyNefCompressionValue(nikon?.nefCompression ?? null)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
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
