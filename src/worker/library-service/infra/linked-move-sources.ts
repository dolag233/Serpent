import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import type { AssetSummary } from '../../../shared/asset-types';
import { sameSourceSnapshot, sha256FileAtPath, sourceSnapshot } from './process-and-fs-runtime';
import { portablePathIdentity } from '../../library-rules';
import { sqliteAllInChunks } from '../../sqlite-in';
import type { LibraryServiceHost } from '../service-host';
import { LibraryServiceError, type OpenLibrary } from './domain-models-and-errors';

/** A linked cover represents real, separately owned files. Verify the entire
 * destination before retiring even the first frame of the original. */
export async function moveLinkedSource(
  host: LibraryServiceHost,
  library: OpenLibrary,
  source: AssetSummary,
  input: Parameters<LibraryServiceHost['moveAssets']>[0],
  target: { folder_id: string; relative_path: string } | null,
  registeredIds: string[],
): Promise<AssetSummary[] | undefined> {
  const { libraryId, targetFolderId, conflictStrategy = 'keep-both' } = input;
  const frames = source.sequence?.frames ?? [source];
  const assetIds = frames.map(frame => frame.assetId);
  if (!target && conflictStrategy === 'skip' && source.sequence) {
    const directory = host.targetFolder(library, targetFolderId ?? undefined)?.relative_path ?? '';
    const paths = frames.map(frame => path.posix.join(directory, path.posix.basename(frame.relativeFilePath)));
    if (paths.some(relative => existsSync(host.folderPath(library, relative)))) return;
    const indexed = sqliteAllInChunks<string, { asset_id: string }>({
      connection: library.connection, values: paths.map(portablePathIdentity),
      buildSql: ids => `SELECT asset_id FROM assets WHERE location_kind = 'managed'
        AND deleted_at IS NULL AND path_identity IN (${ids}) LIMIT 1`,
    });
    if (indexed.length) return;
  }
  if (assetIds.length > 1) await host.drainActiveMediaJobsForAssets(library, assetIds);
  const originals = frames.map(frame => {
    const sourcePath = host.resolveAssetPath(libraryId, frame.assetId);
    const stat = lstatSync(sourcePath, { bigint: true });
    if (!stat.isFile()) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return {
      assetId: frame.assetId, sourcePath, clipboardMoveSource: sourcePath,
      sourceSnapshot: sourceSnapshot(stat), byteSize: Number(stat.size), sha256: sha256FileAtPath(sourcePath),
    };
  });
  const copied: { registeredIds?: string[]; copiedCount: number; assets: AssetSummary[] } = target
    ? host.copyAssetsToLinkedFolder({
        libraryId, folderId: target.folder_id, relativePath: target.relative_path,
        assetIds, conflictStrategy, moving: true,
      })
    : host.copyLinkedAssetsToManagedFolder({ libraryId, assetIds, targetFolderId, moveConflictStrategy: conflictStrategy });
  const ids = copied.registeredIds ?? copied.assets.map(asset => asset.assetId);
  registeredIds.push(...ids);
  if (copied.copiedCount !== originals.length || ids.length !== originals.length) return;

  // IMPORT and SQLite need not preserve selection order. A content multimap
  // also handles keep-both names and repeated identical animation frames.
  const destinations = new Map<string, Array<{ assetId: string; destinationPath: string }>>();
  for (const assetId of ids) {
    const destinationPath = host.resolveAssetPath(libraryId, assetId);
    const key = source.sequence ? sha256FileAtPath(destinationPath) : originals[0]!.sha256;
    const bucket = destinations.get(key) ?? [];
    bucket.push({ assetId, destinationPath });
    destinations.set(key, bucket);
  }
  const pairs = [];
  for (const original of originals) {
    const destination = destinations.get(original.sha256)?.shift();
    if (!destination || host.transferPathKey(original.sourcePath) === host.transferPathKey(destination.destinationPath) ||
        !sameSourceSnapshot(original.sourceSnapshot, sourceSnapshot(lstatSync(original.sourcePath, { bigint: true })))) return;
    pairs.push({ original, destination });
  }
  let assets = copied.assets;
  if (!target && source.sequence) {
    const { fps, frames } = source.sequence;
    const members = pairs.map(({ destination }, index) => ({
      assetId: destination.assetId, frameNumber: frames[index]!.frameNumber,
    }));
    library.connection.transaction(() => host.insertImageSequence(library, members, fps))();
    assets = host.listAssetSummariesByIds(library, [members[0]!.assetId]);
  }
  const removed: string[] = [];
  for (const { original, destination } of pairs) {
    if (!host.finishClipboardMoveSource({
      ...original, destinationRelativePath: path.basename(destination.destinationPath),
    }, destination.destinationPath)) break;
    removed.push(original.assetId);
  }
  for (let i = 0; i < removed.length; i += 20) {
    await host.deleteLinkedAssets({ libraryId, assetIds: removed.slice(i, i + 20), deleteSourceFile: false });
  }
  return removed.length === originals.length ? assets : undefined;
}
