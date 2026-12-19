/**
 * Motion-photo ("live photo") container helpers — pure functions over bytes.
 *
 * Android/OEM "motion photos" ship as a single file: a primary still image
 * with a complete MP4 video appended. What varies by vendor is where the
 * video starts and whether the file declares it:
 *
 *  - Google Motion Photo v1 (Pixel, Xiaomi/realme/OPPO in "MicroVideo" mode):
 *    XMP `GCamera:MicroVideoOffset` = video bytes counted from EOF.
 *  - Motion Photo v2 (the open spec; Samsung, newer Xiaomi/OV, and cloud
 *    services like Quark store in this shape): XMP `Container:Directory`
 *    lists an item with `Item:Semantic="MotionPhoto"` and `Item:Mime=
 *    "video/mp4"` plus `Item:Length` (the video's byte length). Primary may
 *    be JPEG or HEIC/HEIF.
 *  - Samsung legacy: JPEG + MP4 + a 48-byte trailer ending in `CE1a1`.
 *  - Honor/Huawei: vendor "offline data" region (JSON manifest ending in
 *    `HiHonor_OfflineData`) between the JPEG EOI and the MP4; some files
 *    carry neither manifest nor trailer at all.
 *
 * Detection layers (each verified against real samples where available):
 *  1. XMP declarations — the authoritative, universal answer when present.
 *  2. JPEG layouts: flush (MP4 at EOI+2) or padded (ftyp within a window of
 *     the EOI, proven by a two-box chain walk).
 *  3. BMFF primary (HEIC): walk the primary's top-level box chain; a second
 *     ftyp chain after it is the appended video.
 *
 * Whenever a walk reaches EOF minus a short trailer (≤1 KiB, e.g. the
 * Samsung CE1a1 block), the video length is trimmed to the last valid box.
 */

/** Max trailing video we accept as a plausible live clip (64 MB). */
export const MOTION_PHOTO_MAX_VIDEO_BYTES = 64 * 1024 * 1024;

/**
 * Vendor "offline data" regions between the EOI and the video are skipped up
 * to this bound (Honor ships ~68 KB; Huawei/vivo manifests run larger, 4 MB
 * is generous headroom and the box-chain check keeps false positives bounded).
 */
export const MOTION_PHOTO_MAX_PADDING_BYTES = 4 * 1024 * 1024;

/** XMP lives in the first APP segments; 256 KB covers every observed sample. */
const XMP_PROBE_BYTES = 256 * 1024;

/** Trailing bytes after the last MP4 box that count as a vendor trailer. */
const TRAILER_TOLERANCE_BYTES = 1024;

/** Box types that may legally open the trailing video payload. */
const VIDEO_TRAILER_BOXES = new Set(['ftyp', 'moov', 'mdat', 'uuid', 'free', 'skip']);

/** ftyp majors that belong to a still-image primary, not an appended video. */
const STILL_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1', 'heif']);

const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const FTYP = 'ftyp';

interface BoxWalk {
  /** Byte offset one past the last fully valid box. */
  end: number;
  /** Number of consecutive valid boxes walked. */
  count: number;
}

/**
 * Walk ISO-BMFF top-level boxes from `start`, honoring the 64-bit extended
 * size encoding (size==1) and the "size==0 means box runs to EOF" rule. The
 * walk stops at the first unparseable box without failing: some vendors emit
 * an mdat whose 32-bit size field is 0/1 in ways a strict reader rejects, and
 * two validated leading boxes are already proof of a real MP4.
 */
function walkMp4Boxes(buffer: Buffer, start: number, maxBoxes = 8): BoxWalk {
  let offset = start;
  let count = 0;
  while (offset + 8 <= buffer.length && count < maxBoxes) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    if (!/^[\x20-\x7e]{4}$/u.test(type)) break;
    if (size === 1) {
      if (offset + 16 > buffer.length) break;
      const extended = buffer.readBigUInt64BE(offset + 8);
      if (extended < 16n || extended > BigInt(buffer.length - offset)) break;
      size = Number(extended);
    } else if (size === 0) {
      size = buffer.length - offset;
    } else if (size < 8 || offset + size > buffer.length) {
      break;
    }
    offset += size;
    count += 1;
  }
  return { end: offset, count };
}

/** ≥2 consecutive valid boxes is the structural proof we demand of "MP4-ish". */
function isMp4ChainAt(buffer: Buffer, start: number): boolean {
  return walkMp4Boxes(buffer, start, 4).count >= 2;
}

/**
 * MP4 payload length starting at `videoStart`: to the last validated box if
 * a short vendor trailer (Samsung CE1a1 etc.) follows, otherwise to EOF.
 */
function mp4PayloadSize(buffer: Buffer, videoStart: number): number {
  const walk = walkMp4Boxes(buffer, videoStart, 32);
  const tail = buffer.length - walk.end;
  if (walk.count >= 2 && tail > 0 && tail <= TRAILER_TOLERANCE_BYTES) {
    return walk.end - videoStart;
  }
  return Math.min(buffer.length - videoStart, MOTION_PHOTO_MAX_VIDEO_BYTES);
}

function isValidTrailerBox(buffer: Buffer, offset: number): boolean {
  if (offset + 12 > buffer.length) return false;
  const size = buffer.readUInt32BE(offset);
  if (size !== 0 && (size < 8 || offset + size > buffer.length)) return false;
  const type = buffer.toString('ascii', offset + 4, offset + 8);
  return VIDEO_TRAILER_BOXES.has(type);
}

export interface MotionPhotoTrailer {
  /** Byte offset of the first FF of the JPEG `FF D9` EOI; -1 for BMFF/XMP. */
  eoiOffset: number;
  /** First video byte. */
  videoStart: number;
  /** Byte length of the trailing video payload (vendor trailer trimmed). */
  videoSize: number;
  /** Bytes skipped between the primary's end and the first video box. */
  paddingBytes: number;
  /** Major brand of the video's ftyp box (e.g. 'isom', 'mp42'). */
  brand: string | null;
  /** Which layer proved it, for diagnostics. */
  source: 'xmp-microvideo' | 'xmp-container' | 'jpeg-flush' | 'jpeg-padded' | 'bmff-primary';
}

function sanitizeBrand(buffer: Buffer, brandOffset: number): string | null {
  if (brandOffset + 4 > buffer.length) return null;
  const brand = buffer.toString('ascii', brandOffset, brandOffset + 4);
  return /^[\x20-\x7e]{4}$/u.test(brand) ? brand : null;
}

function trailerFromDeclaredStart(
  buffer: Buffer,
  fileSize: number,
  videoStart: number,
  source: MotionPhotoTrailer['source'],
): MotionPhotoTrailer | null {
  if (videoStart <= 0 || videoStart >= fileSize - 8) return null;
  if (!isValidTrailerBox(buffer, videoStart)) return null;
  const firstType = buffer.toString('ascii', videoStart + 4, videoStart + 8);
  return {
    eoiOffset: -1,
    videoStart,
    videoSize: Math.min(mp4PayloadSize(buffer, videoStart), fileSize - videoStart),
    paddingBytes: 0,
    brand: firstType === FTYP ? sanitizeBrand(buffer, videoStart + 8) : null,
    source,
  };
}

/**
 * Layer 1: the file's own XMP manifest. `MicroVideoOffset` (v1) counts the
 * video bytes from EOF; a `MotionPhoto`/`Video` item with
 * `Mime="video/mp4"` (v2) carries its `Item:Length`. Both must land on a
 * plausible ISO-BMFF box, so a bogus or stale declaration falls through to
 * the structural layers instead of corrupting the crop.
 */
function findXmpTrailer(buffer: Buffer, fileSize: number): MotionPhotoTrailer | null {
  const probeEnd = Math.min(buffer.length, XMP_PROBE_BYTES);
  const text = buffer.toString('latin1', 0, probeEnd);

  const micro = text.match(/(?:"\s|\s)\w*:?MicroVideoOffset="(\d+)"/u);
  if (micro) {
    const declared = Number(micro[1]);
    if (Number.isSafeInteger(declared) && declared > 0) {
      const trailer = trailerFromDeclaredStart(
        buffer, fileSize, fileSize - declared, 'xmp-microvideo',
      );
      if (trailer) return trailer;
    }
  }

  const itemRe = /<Container:Item\b[^>]*>/gu;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(text)) !== null) {
    const tag = match[0];
    if (!/Item:Semantic="(?:MotionPhoto|Video)"/u.test(tag)) continue;
    if (!/Item:Mime="video\/mp4"/u.test(tag)) continue;
    const lengthMatch = tag.match(/Item:Length="(\d+)"/u);
    if (!lengthMatch) continue;
    const declared = Number(lengthMatch[1]);
    if (Number.isSafeInteger(declared) && declared > 0) {
      const trailer = trailerFromDeclaredStart(
        buffer, fileSize, fileSize - declared, 'xmp-container',
      );
      if (trailer) return trailer;
    }
  }
  return null;
}

/** Layer 2a: flush layout — MP4 starts exactly at EOI+2. */
function flushTrailer(buffer: Buffer, eoi: number): MotionPhotoTrailer | null {
  const videoStart = eoi + 2;
  if (!isValidTrailerBox(buffer, videoStart)) return null;
  // `hit` is the index of the `ftyp` fourcc; the major brand follows it.
  const firstType = buffer.toString('ascii', videoStart + 4, videoStart + 8);
  let hit = -1;
  if (firstType === FTYP) {
    hit = videoStart + 4;
  } else {
    const windowEnd = Math.min(buffer.length, videoStart + 64 * 1024);
    const candidate = buffer.indexOf(FTYP, videoStart + 8, 'ascii');
    if (candidate >= 0 && candidate + 4 <= windowEnd) hit = candidate;
  }
  if (hit < 0) return null;
  return {
    eoiOffset: eoi,
    videoStart,
    videoSize: Math.min(mp4PayloadSize(buffer, videoStart), buffer.length - videoStart),
    paddingBytes: 0,
    brand: sanitizeBrand(buffer, hit + 4),
    source: 'jpeg-flush',
  };
}

/** Layer 2b: padded layout — vendor region, then an exact ftyp chain. */
function paddedJpegTrailer(buffer: Buffer, eoi: number): MotionPhotoTrailer | null {
  const windowEnd = Math.min(buffer.length, eoi + 2 + MOTION_PHOTO_MAX_PADDING_BYTES);
  const hit = buffer.indexOf(FTYP, eoi + 2, 'ascii');
  if (hit < 0 || hit + 4 > windowEnd) return null;
  const videoStart = hit - 4;
  if (videoStart < eoi + 2) return null;
  if (!isMp4ChainAt(buffer, videoStart)) return null;
  // The matching EOI may be an embedded thumbnail's (its 4 MB window can
  // still see the video); report padding from the closest EOI before the box
  // so diagnostics read true.
  let closestEoi = eoi;
  for (;;) {
    const next = buffer.indexOf(JPEG_EOI, closestEoi + 2);
    if (next < 0 || next + 2 > videoStart) break;
    closestEoi = next;
  }
  return {
    eoiOffset: closestEoi,
    videoStart,
    videoSize: Math.min(mp4PayloadSize(buffer, videoStart), buffer.length - videoStart),
    paddingBytes: videoStart - (closestEoi + 2),
    brand: sanitizeBrand(buffer, hit + 4),
    source: 'jpeg-padded',
  };
}

/** Layer 3: HEIC/HEIF primary with an appended MP4 (no JPEG markers). */
function bmffPrimaryTrailer(buffer: Buffer): MotionPhotoTrailer | null {
  const firstType = buffer.toString('ascii', 4, 8);
  if (firstType !== FTYP) return null;
  const primaryBrand = buffer.toString('ascii', 8, 12).toLowerCase();
  // Only still-image primaries can be motion photos; a bare video file is
  // not one, and neither is anything we can't attribute to HEIF.
  if (!STILL_BRANDS.has(primaryBrand)) return null;
  const primary = walkMp4Boxes(buffer, 0, 64);
  // The primary chain must stop with a substantial region left over.
  if (buffer.length - primary.end <= 12) return null;
  const videoStart = primary.end;
  if (buffer.toString('ascii', videoStart + 4, videoStart + 8) !== FTYP) return null;
  const videoBrand = buffer.toString('ascii', videoStart + 8, videoStart + 12).toLowerCase();
  if (STILL_BRANDS.has(videoBrand)) return null;
  if (!isMp4ChainAt(buffer, videoStart)) return null;
  return {
    eoiOffset: -1,
    videoStart,
    videoSize: Math.min(mp4PayloadSize(buffer, videoStart), buffer.length - videoStart),
    paddingBytes: videoStart - primary.end,
    brand: sanitizeBrand(buffer, videoStart + 8),
    source: 'bmff-primary',
  };
}

/**
 * Detect the motion-photo video trailer. `fileSize` defaults to the buffer
 * length; the probe chunk case passes the real size so XMP-declared offsets
 * that land beyond the chunk still resolve.
 */
export function findMotionPhotoTrailer(
  buffer: Buffer,
  fileSize: number = buffer.length,
): MotionPhotoTrailer | null {
  if (buffer.length < 16 || fileSize < buffer.length) return null;

  const xmp = findXmpTrailer(buffer, fileSize);
  if (xmp) return xmp;

  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let search = 0;
    for (;;) {
      const eoi = buffer.indexOf(JPEG_EOI, search);
      if (eoi < 0 || eoi + 2 >= buffer.length) return null;
      search = eoi + 2;
      const flush = flushTrailer(buffer, eoi);
      if (flush) return flush;
      const padded = paddedJpegTrailer(buffer, eoi);
      if (padded) return padded;
    }
  }

  if (buffer.length >= 12) {
    const bmff = bmffPrimaryTrailer(buffer);
    if (bmff) return bmff;
  }
  return null;
}
