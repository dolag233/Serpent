import path from 'node:path';
import { encodeLinkedVirtualFolderId, linkedAssetDirectory } from '../../../shared/linked-folder-tree';
import { buildCatalogAssetVisibilityPredicates } from '../../catalog-read';
import { portablePathIdentity } from '../../library-rules';
import { sqliteAllInChunks } from '../../sqlite-in';
import type { LibraryServiceHost } from '../service-host';
import type { AssetsChangedEvent, ManagedMoveOperationManifest, OpenLibrary } from './domain-models-and-errors';

type FinishCounts = (registeredIds?: readonly string[]) => AssetsChangedEvent['folderCountDeltas'];

/** Managed moves preserve IDs. Cross-location moves create new IDs and
 * remove the originals only after verifying the copy. Read both sets so
 * skipped and retained sources cancel out without guessing at file counts. */
export function prepareMoveCounts(
  host: LibraryServiceHost,
  library: OpenLibrary,
  sources: { files: ManagedMoveOperationManifest['files'] } | {
    assetIds: string[];
    replaceIn?: { folder_id: string | null; relative_path: string } | null;
  },
): FinishCounts {
  const changes = new Map<string | null, { visible: number; total: number }>();
  const add = (folderId: string | null, count: number, visible = count) => {
    const change = changes.get(folderId) ?? { visible: 0, total: 0 };
    change.visible += visible;
    change.total += count;
    changes.set(folderId, change);
  };
  const result = () => Array.from(changes, ([folderId, { visible, total }]) => ({
    folderId,
    delta: visible,
    ...(visible === total ? {} : { includingIgnoredDelta: total }),
  })).filter(change => change.delta || change.includingIgnoredDelta);
  const report = (error: unknown) => {
    host.diagnose('asset.move.counts', error, { libraryId: library.summary.libraryId });
    return undefined;
  };
  try {
    const flags = host.catalogVisibilityPresence(library);
    if ('files' in sources && !flags.sequenceFrames && !flags.linkedIgnored && !flags.explicitIgnored && !flags.gitignoreIgnored) {
      for (const file of sources.files) {
        add(file.sourceFolderId, -1);
        add(file.destinationFolderId, 1);
        if (file.destinationConflict?.assetId) add(file.destinationConflict.managedFolderId, -1);
        if (file.restoreConflict?.assetId) add(file.restoreConflict.managedFolderId, 1);
      }
      return result;
    }

    // Visibility can depend on both the old and the new path. Read only
    // affected IDs, with the same hidden-frame and ignore rules as navigation.
    const ids = new Set<string>();
    if ('files' in sources) {
      for (const file of sources.files) {
        ids.add(file.assetId);
        if (file.destinationConflict?.assetId) ids.add(file.destinationConflict.assetId);
        if (file.restoreConflict?.assetId) ids.add(file.restoreConflict.assetId);
      }
    } else {
      const members = flags.sequenceFrames
        ? host.expandAssetIdsToSequenceMembers(library, sources.assetIds) : sources.assetIds;
      for (const id of members) ids.add(id);
      // A replacement keeps the destination's identity. Include its old
      // membership so an already-visible file doesn't count as an arrival.
      const target = sources.replaceIn;
      if (target) {
        const paths = sqliteAllInChunks<string, { relative_file_path: string }>({
          connection: library.connection, values: members,
          buildSql: values => `SELECT relative_file_path FROM assets WHERE asset_id IN (${values})`,
        });
        const existing = sqliteAllInChunks<string, { asset_id: string }>({
          connection: library.connection,
          values: paths.map(row => portablePathIdentity(path.posix.join(target.relative_path, path.posix.basename(row.relative_file_path)))),
          buildSql: values => target.folder_id === null
            ? `SELECT asset_id FROM assets WHERE location_kind = 'managed' AND path_identity IN (${values})`
            : `SELECT asset_id FROM assets WHERE location_kind = 'linked'
               AND linked_folder_id = ? AND path_identity IN (${values})`,
          bind: chunk => target.folder_id === null ? [...chunk] : [target.folder_id, ...chunk],
        });
        for (const row of existing) ids.add(row.asset_id);
      }
    }
    const connection = library.connection;
    const visible = host.explicitIgnoreSql(connection, 'a', false);
    const predicates = buildCatalogAssetVisibilityPredicates({
      showIgnored: true, showMissingLinked: host.showMissingLinkedFiles, explicitIgnoreSql: visible,
      hasLinkedIgnoredAssets: flags.linkedIgnored, hasSequenceFrames: flags.sequenceFrames,
    });
    const read = (sign: number) => {
      const rows = sqliteAllInChunks<string, {
        folder: string | null; linked: string | null; linked_path: string | null; total: number; visible: number;
      }>({
        connection, values: [...ids],
        buildSql: placeholders => `SELECT a.managed_folder_id AS folder, a.linked_folder_id AS linked,
            CASE WHEN a.linked_folder_id IS NOT NULL THEN a.relative_file_path END AS linked_path,
            COUNT(*) AS total,
            SUM(CASE WHEN ${visible} THEN 1 ELSE 0 END) AS visible
          FROM assets a WHERE a.asset_id IN (${placeholders}) AND ${predicates.join(' AND ')}
          GROUP BY a.managed_folder_id, a.linked_folder_id, linked_path`,
      });
      for (const row of rows) {
        const folderId = row.linked && row.linked_path
          ? encodeLinkedVirtualFolderId(row.linked, linkedAssetDirectory(row.linked_path)) : row.folder;
        add(folderId, sign * row.total, sign * row.visible);
      }
    };
    read(-1);
    return (registeredIds = []) => {
      try {
        for (const id of registeredIds) ids.add(id);
        read(1);
        return result();
      } catch (error) {
        // A read-model failure must not turn a committed move into an error.
        return report(error);
      }
    };
  } catch (error) {
    report(error);
    return () => undefined;
  }
}
