import { createHash, randomUUID } from 'node:crypto';
import {
  fdatasyncSync,
  fsyncSync,
  mkdirSync,
  readSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import {
  IMAGE_DIMENSION_HEADER_BYTES,
  probeImageDimensionsFromHeaderAndFd,
  type ImageDimensions,
} from './image-dimensions';
import { normalizeSearchText } from './search-query';

/**
 * Reusable 1 MiB transfer buffer for single-threaded worker staging copies.
 * Eliminates repeated buffer allocations and completes <= 1 MiB asset copies
 * in a single syscall pair while feeding SHA-256, SHA-1, and header dimension
 * detection from the exact bytes already in L1/L2 cache.
 */
const SHARED_STAGE_COPY_BUFFER = Buffer.allocUnsafe(1024 * 1024);

/**
 * Sub-batch size for `resolveImport` SQLite transactions. Amortizes WAL fsync
 * overhead by up to 250x while keeping per-transaction lock hold times well
 * under ~30ms so interactive read lanes stay responsive.
 */
export const IMPORT_COMMIT_SUB_BATCH_SIZE = 250;

export interface SinglePassStageCopyResult {
  byteSize: number;
  sha256?: string;
  contentFingerprint?: string;
  probedDimensions?: ImageDimensions | null;
}

function flushStageFileDescriptor(fd: number): void {
  try {
    fdatasyncSync(fd);
  } catch {
    fsyncSync(fd);
  }
}

/**
 * Copies `sourceFd` -> `stageFd` in a single streaming pass using explicit file
 * offsets (so random-offset TIFF IFD probes never perturb the sequential read
 * cursor), computing SHA-256 (`revisions.sha256`), SHA-1 (`contentFingerprint`),
 * and image header dimensions while handling short network/FUSE reads cleanly.
 */
export function copyAndHashOpenedSourceToStage(input: {
  sourceFd: number;
  stageFd: number;
  expectedFileSize: number;
  computeHashes: boolean;
  probeImageDimensions: boolean;
  fsyncStage: boolean;
}): SinglePassStageCopyResult {
  const sha256 = input.computeHashes ? createHash('sha256') : undefined;
  const sha1 = input.computeHashes ? createHash('sha1') : undefined;
  let totalCopied = 0;
  let probedDimensions: ImageDimensions | null | undefined = input.probeImageDimensions
    ? null
    : undefined;
  const targetHeaderBytes = input.probeImageDimensions
    ? Math.max(0, Math.min(IMAGE_DIMENSION_HEADER_BYTES, input.expectedFileSize))
    : 0;
  let headerAccumulator: Buffer | undefined;
  let headerOffset = 0;
  let inspectedHeader = !input.probeImageDimensions;

  for (;;) {
    const bytesRead = readSync(
      input.sourceFd,
      SHARED_STAGE_COPY_BUFFER,
      0,
      SHARED_STAGE_COPY_BUFFER.length,
      totalCopied,
    );
    if (bytesRead === 0) break;

    const chunk = SHARED_STAGE_COPY_BUFFER.subarray(0, bytesRead);
    if (sha256) sha256.update(chunk);
    if (sha1) sha1.update(chunk);

    if (!inspectedHeader) {
      if (headerOffset === 0 && bytesRead >= targetHeaderBytes) {
        inspectedHeader = true;
        probedDimensions = probeImageDimensionsFromHeaderAndFd(
          chunk.subarray(0, targetHeaderBytes || bytesRead),
          input.sourceFd,
          input.expectedFileSize,
        );
      } else {
        headerAccumulator ??= Buffer.allocUnsafe(Math.max(1, targetHeaderBytes));
        const toCopy = Math.min(bytesRead, headerAccumulator.length - headerOffset);
        if (toCopy > 0) {
          chunk.copy(headerAccumulator, headerOffset, 0, toCopy);
          headerOffset += toCopy;
        }
        if (headerOffset >= headerAccumulator.length) {
          inspectedHeader = true;
          probedDimensions = probeImageDimensionsFromHeaderAndFd(
            headerAccumulator.subarray(0, headerOffset),
            input.sourceFd,
            input.expectedFileSize,
          );
        }
      }
    }

    let written = 0;
    while (written < bytesRead) {
      written += writeSync(
        input.stageFd,
        SHARED_STAGE_COPY_BUFFER,
        written,
        bytesRead - written,
      );
    }
    totalCopied += bytesRead;
  }

  if (!inspectedHeader && headerAccumulator && headerOffset > 0) {
    probedDimensions = probeImageDimensionsFromHeaderAndFd(
      headerAccumulator.subarray(0, headerOffset),
      input.sourceFd,
      input.expectedFileSize,
    );
  }

  if (input.fsyncStage) {
    flushStageFileDescriptor(input.stageFd);
  }

  return {
    byteSize: totalCopied,
    ...(sha256 ? { sha256: sha256.digest('hex') } : {}),
    ...(sha1 ? { contentFingerprint: sha1.digest('hex') } : {}),
    ...(probedDimensions !== undefined ? { probedDimensions } : {}),
  };
}

export function hashInMemoryBuffer(content: Buffer | string): {
  sha256: string;
  contentFingerprint: string;
} {
  return {
    sha256: createHash('sha256').update(content).digest('hex'),
    contentFingerprint: createHash('sha1').update(content).digest('hex'),
  };
}

export interface PreparedDimensionArtifactFile {
  artifactId: string;
  artifactRelPath: string;
  artifactAbsPath: string;
  byteSize: number;
  width: number;
  height: number;
}

/**
 * Write compact `{width, height}` JSON artifact file outside the SQLite
 * transaction, calculating UTF-8 byte length directly without `statSync` or
 * per-file `mkdirSync`.
 */
export function writeExtractedDimensionArtifactFile(
  artifactsDir: string,
  ensuredDirRef: { ensured: boolean },
  size: ImageDimensions,
): PreparedDimensionArtifactFile | null {
  if (
    !Number.isInteger(size.width)
    || !Number.isInteger(size.height)
    || size.width <= 0
    || size.height <= 0
  ) {
    return null;
  }
  if (!ensuredDirRef.ensured) {
    mkdirSync(artifactsDir, { recursive: true });
    ensuredDirRef.ensured = true;
  }
  const artifactId = randomUUID();
  const artifactRelPath = `${artifactId}.json`;
  const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
  const payload = JSON.stringify({ width: size.width, height: size.height });
  writeFileSync(artifactAbsPath, payload, 'utf-8');
  return {
    artifactId,
    artifactRelPath,
    artifactAbsPath,
    byteSize: Buffer.byteLength(payload, 'utf-8'),
    width: size.width,
    height: size.height,
  };
}

function byteSizeLabel(byteSize: number): string {
  if (byteSize < 1_000_000) return 'small';
  if (byteSize < 10_000_000) return 'medium';
  if (byteSize < 100_000_000) return 'large';
  return 'xlarge';
}

/**
 * Build normalized `asset_search_index` column values directly in memory for a
 * newly created asset that has no prior tags, AI descriptions, or embedded
 * metadata rows — avoiding 3 SQLite SELECTs per imported file.
 */
export function buildFreshImportedAssetSearchRow(input: {
  assetId: string;
  destinationRelativePath: string;
  byteSize: number;
  sourcePageUrl?: string | null;
}): readonly [
  assetId: string,
  filename: string,
  tags: string,
  description: string,
  sourceUrl: string,
  author: string,
  folderPath: string,
  metadataText: string,
] {
  const filename = path.posix.basename(input.destinationRelativePath);
  const dir = path.posix.dirname(input.destinationRelativePath);
  const folderPath = dir === '.' ? '' : dir;
  const ext = path.posix.extname(input.destinationRelativePath).toLowerCase();
  const metaParts: string[] = [];
  if (ext.length > 0) metaParts.push(ext);
  metaParts.push(byteSizeLabel(input.byteSize), 'available');

  return [
    input.assetId,
    normalizeSearchText(filename),
    '',
    '',
    normalizeSearchText(input.sourcePageUrl ?? ''),
    '',
    normalizeSearchText(folderPath),
    normalizeSearchText(metaParts.join(' ')),
  ] as const;
}
