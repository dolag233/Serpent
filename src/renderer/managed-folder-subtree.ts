export interface ManagedFolderTreeEntry {
  readonly folderId: string;
  readonly parentFolderId: string | null;
  readonly directAssetCount: number;
}

export interface ManagedFolderSubtree {
  readonly folderIds: ReadonlySet<string>;
  readonly assetCount: number;
}

export function managedFolderSubtree(
  folderId: string,
  folders: readonly ManagedFolderTreeEntry[],
): ManagedFolderSubtree {
  const folderIds = new Set([folderId]);
  let added = true;
  while (added) {
    added = false;
    for (const folder of folders) {
      if (folder.parentFolderId && folderIds.has(folder.parentFolderId) && !folderIds.has(folder.folderId)) {
        folderIds.add(folder.folderId);
        added = true;
      }
    }
  }

  const assetCount = folders.reduce(
    (count, folder) => folderIds.has(folder.folderId) ? count + folder.directAssetCount : count,
    0,
  );
  return { assetCount, folderIds };
}
