import { type DatabaseConnection, LibraryServiceError, type OpenLibrary } from '../infra/domain-models-and-errors';
import { planTagBranches, type TagBranchMove } from '../../../shared/tag-branches';
import { randomUUID } from 'node:crypto';
import { columnsFor, hasTable, qualify } from '../../lenient-columns';
import { SQLITE_IN_BIND_LIMIT, sqliteAllInChunks, sqliteInChunks, sqliteInPlaceholders, sqliteRunInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { sanitizeEntityAppearance } from '../../../shared/entity-appearance';
import { compareAssetFilenames } from '../../../shared/asset-name-sort';
import { readFileSync } from 'node:fs';
import type { AssetMetadataResult, AssetSummary, CollectionSummary, TagCooccurrenceGraph, TagSummary } from '../../../shared/asset-types';
import type { TagOperationSkip } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';
import type { RepresentativeColor } from '../../palette-extractor';

export interface TagsCollectionsPublic {
  createTag(input: { transient?: boolean; libraryId: string; name: string }): TagSummary;
  listTags(libraryId: string): TagSummary[];
  planTagMoves(libraryId: string, branches: TagBranchMove[]): { tagId: string; name: string }[];
  renameTag(input: { libraryId: string; tagId: string; name: string }): TagSummary;
  deleteTag(input: { libraryId: string; tagId: string }): string;
  deleteTags(input: {
    libraryId: string;
    tagIds: string[];
  }): { deletedTagIds: string[] };
  mergeTags(input: {
    libraryId: string;
    sourceTagIds: string[];
    name: string;
  }): TagSummary;
  getTagCooccurrenceGraph(input: {
    libraryId: string;
    minWeight?: number;
    maxNodes?: number;
    maxEdges?: number;
  }): TagCooccurrenceGraph;
  resolveAssignmentTags(input: { libraryId: string; assetIds: string[]; tagIds: string[] }, names: string[]): string[];
  assignTags(input: {
    libraryId: string;
    assetIds: string[];
    tagIds: string[];
  }): { assignedCount: number; skipped: TagOperationSkip[] };
  removeTags(input: {
    libraryId: string;
    assetIds: string[];
    tagIds: string[];
    layer?: 'user' | 'ai' | 'all';
  }): { removedCount: number; skipped: TagOperationSkip[] };
  createCollection(input: {
    libraryId: string;
    parentId?: string;
    name: string;
  }): CollectionSummary;
  listCollections(libraryId: string): CollectionSummary[];
  updateCollection(input: {
    libraryId: string;
    collectionId: string;
    name?: string;
    parentId?: string | null;
    description?: string | null;
    coverAssetId?: string | null;
    position?: number;
  }): CollectionSummary;
  reorderCollections(input: {
    libraryId: string;
    orderedCollectionIds: string[];
  }): string[];
  deleteCollection(input: { libraryId: string; collectionId: string }): string;
  addCollectionAssets(input: {
    libraryId: string;
    collectionId: string;
    assetIds: string[];
  }): { collectionId: string };
  removeCollectionAssets(input: {
    libraryId: string;
    collectionId: string;
    assetIds: string[];
  }): { collectionId: string };
  reorderCollectionAssets(input: {
    libraryId: string;
    collectionId: string;
    orderedAssetIds: string[];
  }): { collectionId: string };
  listCollectionAssets(input: {
    libraryId: string;
    collectionId: string;
    recursive: boolean;
  }): AssetSummary[];
  listAssetCollectionMemberships(input: {
    libraryId: string;
    assetIds: string[];
  }): Array<{ assetId: string; collectionId: string }>;
  aggregateRecentAssetPalette(input: {
    libraryId: string;
    days: number;
    limit: number;
  }): {
    days: number;
    assetCount: number;
    paletteAssetCount: number;
    colors: Array<{ hex: string; weight: number; assetCount: number }>;
  };
}

export interface TagsCollectionsInternal {
  partitionKnownAssetIds(connection: DatabaseConnection, assetIds: string[]): { eligibleAssetIds: string[]; skipped: TagOperationSkip[] };
  collectionRecursiveAssetCounts(openLibrary: OpenLibrary): Map<string, number>;
  resolvedPaletteFields(openLibrary: OpenLibrary, assetId: string): Pick<AssetMetadataResult, 'automaticPalette' | 'effectivePalette' | 'paletteSource'>;
}

export const tagsCollectionsDomain: TagsCollectionsPublic & TagsCollectionsInternal & ThisType<LibraryServiceHost> = {
  // ── Tags ──────────────────────────────────────────────────────────

    createTag(this: LibraryServiceHost, input: { transient?: boolean; libraryId: string; name: string }): TagSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const trimmed = input.name.trim();
    if (trimmed.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');

    const tagId = randomUUID();
    const now = new Date().toISOString();
    try {
      openLibrary.connection
        .prepare(
          'INSERT INTO tags (tag_id, library_id, name, created_at, keep_empty) VALUES (?, ?, ?, ?, ?)',
        )
        .run(tagId, openLibrary.summary.libraryId, trimmed, now, input.transient ? 0 : 1);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_UNIQUE'
      ) {
        throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    return { tagId, name: trimmed, assetCount: 0 };
  },

  listTags(this: LibraryServiceHost, libraryId: string): TagSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the tag
    // tables degrade to an empty tag list; missing asset-tag join tables
    // just drop that side of the count; a missing created_at sorts by name.
    const connection = openLibrary.connection;
    if (!hasTable(connection, 'tags')) return [];
    const browseSeq = this.effectiveBrowseCacheFence(openLibrary);
    if (
      browseSeq !== undefined
      && openLibrary.tagListCache?.browseChangeSequence === browseSeq
    ) {
      return openLibrary.tagListCache.tags.map((tag) => ({ ...tag }));
    }

    const tagColumns = columnsFor(connection, 'tags');
    const hasCreatedAt = tagColumns.has('created_at');
    const orderBy = hasCreatedAt ? 'ORDER BY t.created_at DESC, t.name' : 'ORDER BY t.name';
    const tagRows = connection
      .prepare(`SELECT t.tag_id, t.name, ${tagColumns.has('keep_empty') ? 't.keep_empty' : '1'} AS keep_empty FROM tags t WHERE t.library_id = ? ${orderBy}`)
      .all(openLibrary.summary.libraryId) as Array<{ tag_id: string; name: string; keep_empty: number }>;
    if (tagRows.length === 0) {
      if (browseSeq !== undefined) {
        openLibrary.tagListCache = { browseChangeSequence: browseSeq, tags: [] };
      }
      return [];
    }

    const countsByTag = new Map<string, number>();
    const hasHuman = hasTable(connection, 'human_asset_tags')
      && connection.prepare('SELECT 1 FROM human_asset_tags LIMIT 1').get() !== undefined;
    const hasAi = hasTable(connection, 'ai_asset_tags')
      && connection.prepare('SELECT 1 FROM ai_asset_tags LIMIT 1').get() !== undefined;

    // Soft deletion preserves relationships for restore, but hides them from navigation.
    const live = columnsFor(connection, 'assets').has('deleted_at')
      ? ' JOIN assets USING(asset_id) WHERE assets.deleted_at IS NULL' : '';
    if (hasHuman) {
      const humanCounts = connection
        .prepare(`SELECT tag_id, COUNT(*) AS cnt FROM human_asset_tags${live} GROUP BY tag_id`)
        .all() as Array<{ tag_id: string; cnt: number }>;
      for (const row of humanCounts) {
        countsByTag.set(row.tag_id, row.cnt);
      }
    }
    if (hasAi) {
      const aiCounts = connection
        .prepare(`SELECT tag_id, COUNT(*) AS cnt FROM ai_asset_tags${live} GROUP BY tag_id`)
        .all() as Array<{ tag_id: string; cnt: number }>;
      for (const row of aiCounts) {
        countsByTag.set(row.tag_id, (countsByTag.get(row.tag_id) ?? 0) + row.cnt);
      }
    }
    if (hasHuman && hasAi) {
      const overlapCounts = connection
        .prepare(
          `SELECT a.tag_id AS tag_id, COUNT(*) AS cnt
             FROM ai_asset_tags a
             JOIN human_asset_tags h
               ON h.asset_id = a.asset_id
              AND h.tag_id = a.tag_id
            ${live ? 'JOIN assets x ON x.asset_id = a.asset_id WHERE x.deleted_at IS NULL' : ''}
            GROUP BY a.tag_id`,
        )
        .all() as Array<{ tag_id: string; cnt: number }>;
      for (const row of overlapCounts) {
        countsByTag.set(row.tag_id, Math.max(0, (countsByTag.get(row.tag_id) ?? 0) - row.cnt));
      }
    }

    // Only hierarchical libraries need branch counts. Group once per cached
    // snapshot, deduplicating assets tagged at multiple levels or by both sources.
    const ancestors = new Map<string, string[]>();
    const branches = new Set<string>();
    for (const { name, tag_id } of tagRows) {
      if (!name.includes('/')) continue;
      const parts = name.split('/');
      if (parts.some(part => !part.trim())) continue;
      const parents = parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
      ancestors.set(tag_id, parents);
      for (const path of parents) branches.add(path);
    }
    const totals = new Map<string, number>();
    if (branches.size && (hasHuman || hasAi)) {
      const paths: [string, string][] = [];
      for (const { tag_id, name } of tagRows) {
        if (!countsByTag.get(tag_id)) continue;
        if (branches.has(name)) paths.push([tag_id, name]);
        for (const path of ancestors.get(tag_id) ?? []) paths.push([tag_id, path]);
      }
      const sources = [hasHuman && 'human_asset_tags', hasAi && 'ai_asset_tags'].filter(Boolean);
      const matches = sources.map(table =>
        `SELECT p.path, t.asset_id FROM paths p JOIN ${table} t ON t.tag_id = p.id${live}`).join(' UNION ALL ');
      const rows = connection.prepare(`
        WITH paths(id, path) AS (
          SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
        )
        SELECT path, COUNT(DISTINCT asset_id) AS cnt FROM (${matches}) GROUP BY path
      `).all(JSON.stringify(paths)) as { path: string; cnt: number }[];
      for (const { path, cnt } of rows) totals.set(path, cnt);
    }

    const summaries: TagSummary[] = tagRows.filter(row => row.keep_empty || countsByTag.get(row.tag_id)).map((row) => ({
      tagId: row.tag_id,
      name: row.name,
      assetCount: countsByTag.get(row.tag_id) ?? 0,
      ...(ancestors.has(row.tag_id) ? {
        ancestorCounts: ancestors.get(row.tag_id)!.map(path => totals.get(path) ?? 0),
      } : {}),
    }));
    if (browseSeq !== undefined && this.effectiveBrowseCacheFence(openLibrary) === browseSeq) {
      openLibrary.tagListCache = { browseChangeSequence: browseSeq, tags: summaries };
    }
    return summaries.map((tag) => ({ ...tag }));
  },

  planTagMoves(this: LibraryServiceHost, libraryId: string, branches: TagBranchMove[]) {
    const db = this.requireOpenLibrary(libraryId).connection;
    // Include names held only by trashed assets. They must still restore under
    // the new parent and cannot be silently overwritten by a visible branch.
    const tags = db.prepare('SELECT tag_id AS tagId, name FROM tags WHERE library_id = ?')
      .all(libraryId) as {tagId: string; name: string}[];
    const plan = planTagBranches(tags, branches);
    if (!plan) throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
    return plan;
  },

  renameTag(this: LibraryServiceHost, input: { libraryId: string; tagId: string; name: string }): TagSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const trimmed = input.name.trim();
    if (trimmed.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');

    const existing = openLibrary.connection
      .prepare('SELECT tag_id FROM tags WHERE tag_id = ? AND library_id = ?')
      .get(input.tagId, openLibrary.summary.libraryId);
    if (!existing) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const affectedAssets = openLibrary.connection
      .prepare(
        `SELECT asset_id FROM human_asset_tags WHERE tag_id = ?
         UNION
         SELECT asset_id FROM ai_asset_tags WHERE tag_id = ?`,
      )
      .all(input.tagId, input.tagId) as Array<{ asset_id: string }>;

    try {
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare('UPDATE tags SET name = ? WHERE tag_id = ?')
          .run(trimmed, input.tagId);
        for (const { asset_id: assetId } of affectedAssets) {
          this.syncAssetSearchContent(openLibrary.connection, assetId);
        }
      })();
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_UNIQUE'
      ) {
        throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

    this.emitClientAssetsChanged(input.libraryId, affectedAssets.length);
    const countRow = openLibrary.connection
      .prepare(
        `SELECT COUNT(*) AS count
           FROM (
             SELECT asset_id FROM human_asset_tags WHERE tag_id = ?
             UNION
             SELECT asset_id FROM ai_asset_tags WHERE tag_id = ?
           )`,
      )
      .get(input.tagId, input.tagId) as { count: number };
    return { tagId: input.tagId, name: trimmed, assetCount: countRow.count };
  },

  deleteTag(this: LibraryServiceHost, input: { libraryId: string; tagId: string }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const existing = openLibrary.connection
      .prepare('SELECT tag_id FROM tags WHERE tag_id = ? AND library_id = ?')
      .get(input.tagId, openLibrary.summary.libraryId);
    if (!existing) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const affectedAssets = openLibrary.connection
      .prepare(
        `SELECT asset_id FROM human_asset_tags WHERE tag_id = ?
         UNION
         SELECT asset_id FROM ai_asset_tags WHERE tag_id = ?`,
      )
      .all(input.tagId, input.tagId) as Array<{ asset_id: string }>;

    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare('DELETE FROM tags WHERE tag_id = ?')
        .run(input.tagId);
      for (const { asset_id: assetId } of affectedAssets) {
        this.syncAssetSearchContent(openLibrary.connection, assetId);
      }
    })();
    this.emitClientAssetsChanged(input.libraryId, affectedAssets.length);
    return input.tagId;
  },

  deleteTags(this: LibraryServiceHost, input: {
    libraryId: string;
    tagIds: string[];
  }): { deletedTagIds: string[] } {
    const uniqueTagIds = [...new Set(input.tagIds)];
    if (uniqueTagIds.length === 0) return { deletedTagIds: [] };

    this.requireOpenLibrary(input.libraryId);
    const deletedTagIds: string[] = [];
    for (const tagId of uniqueTagIds) {
      deletedTagIds.push(this.deleteTag({ libraryId: input.libraryId, tagId }));
    }
    return { deletedTagIds };
  },

  /**
   * Merge multiple tags into a newly named tag (REQ-TAG-012b / Serpent-36il.4).
   * All human/AI links from source tags move to the new tag; sources are removed.
   */
    mergeTags(this: LibraryServiceHost, input: {
    libraryId: string;
    sourceTagIds: string[];
    name: string;
  }): TagSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const trimmed = input.name.trim();
    if (trimmed.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');

    const sourceTagIds = [...new Set(input.sourceTagIds)];
    if (sourceTagIds.length < 2) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME');
    }

    const tagRows = withSqliteInPredicate(
      openLibrary.connection,
      'tag_id',
      sourceTagIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT tag_id FROM tags WHERE ${sql} AND library_id = ?`,
          )
          .all(...params, openLibrary.summary.libraryId) as Array<{
          tag_id: string;
        }>,
    );
    if (tagRows.length !== sourceTagIds.length) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const newTagId = randomUUID();
    const now = new Date().toISOString();
    const affectedAssets = withSqliteInPredicate(
      openLibrary.connection,
      'tag_id',
      sourceTagIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT DISTINCT asset_id FROM (
               SELECT asset_id FROM human_asset_tags WHERE ${sql}
               UNION
               SELECT asset_id FROM ai_asset_tags WHERE ${sql}
             )`,
          )
          .all(...params, ...params) as Array<{ asset_id: string }>,
    );

    try {
      openLibrary.connection.transaction(() => {
        sqliteRunInChunks({
          connection: openLibrary.connection,
          values: sourceTagIds,
          buildSql: (placeholders) =>
            `DELETE FROM human_asset_tags WHERE tag_id IN (${placeholders})`,
        });
        sqliteRunInChunks({
          connection: openLibrary.connection,
          values: sourceTagIds,
          buildSql: (placeholders) =>
            `DELETE FROM ai_asset_tags WHERE tag_id IN (${placeholders})`,
        });
        sqliteRunInChunks({
          connection: openLibrary.connection,
          values: sourceTagIds,
          buildSql: (placeholders) =>
            `DELETE FROM tags WHERE tag_id IN (${placeholders})`,
        });

        openLibrary.connection
          .prepare(
            'INSERT INTO tags (tag_id, library_id, name, created_at, keep_empty) VALUES (?, ?, ?, ?, ?)',
          )
          .run(newTagId, openLibrary.summary.libraryId, trimmed, now, 1);

        const insertHuman = openLibrary.connection.prepare(
          'INSERT OR IGNORE INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)',
        );
        for (const { asset_id: assetId } of affectedAssets) {
          insertHuman.run(assetId, newTagId);
        }

        for (const { asset_id: assetId } of affectedAssets) {
          this.syncAssetSearchContent(openLibrary.connection, assetId);
        }
      })();
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_CONSTRAINT_UNIQUE'
      ) {
        throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

    this.emitClientAssetsChanged(input.libraryId, affectedAssets.length);
    const countRow = openLibrary.connection
      .prepare(
        `SELECT COUNT(*) AS count
           FROM (
             SELECT asset_id FROM human_asset_tags WHERE tag_id = ?
             UNION
             SELECT asset_id FROM ai_asset_tags WHERE tag_id = ?
           )`,
      )
      .get(newTagId, newTagId) as { count: number };
    return { tagId: newTagId, name: trimmed, assetCount: countRow.count };
  },

  /**
   * Tag co-occurrence graph for the management graph view (Serpent-k6g6.1).
   * Limits node/edge counts for large libraries; edges are undirected (a < b).
   */
    getTagCooccurrenceGraph(this: LibraryServiceHost, input: {
    libraryId: string;
    minWeight?: number;
    maxNodes?: number;
    maxEdges?: number;
  }): TagCooccurrenceGraph {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const minWeight = Math.max(1, input.minWeight ?? 1);
    const maxNodes = Math.min(Math.max(1, input.maxNodes ?? 200), 500);
    const maxEdges = Math.min(Math.max(1, input.maxEdges ?? 500), 2_000);

    const totalTags = openLibrary.connection
      .prepare('SELECT COUNT(*) AS count FROM tags WHERE library_id = ?')
      .get(openLibrary.summary.libraryId) as { count: number };

    const nodeRows = openLibrary.connection
      .prepare(
        `SELECT t.tag_id, t.name,
                COUNT(DISTINCT used.asset_id) AS asset_count
           FROM tags t
           LEFT JOIN (
             SELECT asset_id, tag_id FROM human_asset_tags
             UNION
             SELECT asset_id, tag_id FROM ai_asset_tags
           ) used ON used.tag_id = t.tag_id
          WHERE t.library_id = ?
          GROUP BY t.tag_id, t.name
          ORDER BY asset_count DESC, t.name COLLATE NOCASE
          LIMIT ?`,
      )
      .all(openLibrary.summary.libraryId, maxNodes) as Array<{
      tag_id: string;
      name: string;
      asset_count: number;
    }>;

    const nodes = nodeRows.map((row) => ({
      tagId: row.tag_id,
      name: row.name,
      assetCount: row.asset_count,
    }));

    if (nodes.length < 2) {
      return { nodes, edges: [], truncated: totalTags.count > nodes.length };
    }

    const nodeIds = nodes.map((node) => node.tagId);
    const useTable = nodeIds.length * 2 > SQLITE_IN_BIND_LIMIT;
    const edgeRows = withSqliteInPredicate(
      openLibrary.connection,
      'u1.tag_id',
      nodeIds,
      (leftSql, leftParams) =>
        withSqliteInPredicate(
          openLibrary.connection,
          'u2.tag_id',
          nodeIds,
          (rightSql, rightParams) =>
            openLibrary.connection
              .prepare(
                `WITH tag_usage AS (
                   SELECT DISTINCT asset_id, tag_id FROM human_asset_tags
                   UNION
                   SELECT DISTINCT asset_id, tag_id FROM ai_asset_tags
                 )
                 SELECT u1.tag_id AS tag_a, u2.tag_id AS tag_b,
                        COUNT(DISTINCT u1.asset_id) AS weight
                   FROM tag_usage u1
                   JOIN tag_usage u2
                     ON u1.asset_id = u2.asset_id
                    AND u1.tag_id < u2.tag_id
                  WHERE ${leftSql}
                    AND ${rightSql}
                  GROUP BY u1.tag_id, u2.tag_id
                 HAVING weight >= ?
                  ORDER BY weight DESC
                  LIMIT ?`,
              )
              .all(...leftParams, ...rightParams, minWeight, maxEdges) as Array<{
              tag_a: string;
              tag_b: string;
              weight: number;
            }>,
          { forceTable: useTable },
        ),
      { forceTable: useTable },
    );

    const edges = edgeRows.map((row) => ({
      sourceTagId: row.tag_a,
      targetTagId: row.tag_b,
      weight: row.weight,
    }));

    const connectedIds = new Set<string>();
    for (const edge of edges) {
      connectedIds.add(edge.sourceTagId);
      connectedIds.add(edge.targetTagId);
    }
    const visibleNodes =
      edges.length === 0
        ? nodes
        : nodes.filter((node) => connectedIds.has(node.tagId));

    return {
      nodes: visibleNodes,
      edges,
      truncated:
        totalTags.count > maxNodes || edgeRows.length >= maxEdges,
    };
  },

  resolveAssignmentTags(this: LibraryServiceHost, input: { libraryId: string; assetIds: string[]; tagIds: string[] }, names: string[]) {
    const library = this.requireOpenLibrary(input.libraryId);
    if (!this.partitionKnownAssetIds(library.connection, input.assetIds).eligibleAssetIds.length) return input.tagIds;
    const ids = new Set(input.tagIds);
    for (const name of names) ids.add(this.findOrCreateTagByName(library, name.trim()).tagId);
    return [...ids];
  },

  assignTags(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    tagIds: string[];
  }): { assignedCount: number; skipped: TagOperationSkip[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);

    const { eligibleAssetIds, skipped } = this.partitionKnownAssetIds(
      openLibrary.connection,
      input.assetIds,
    );

    const tagRows = sqliteAllInChunks<string, { tag_id: string }>({
      connection: openLibrary.connection,
      values: input.tagIds,
      buildSql: (placeholders) =>
        `SELECT tag_id FROM tags WHERE tag_id IN (${placeholders}) AND library_id = ?`,
      bind: (chunk) => [...chunk, openLibrary.summary.libraryId],
    });
    if (tagRows.length !== input.tagIds.length) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    let assignedCount = 0;
    const insertStmt = openLibrary.connection.prepare(
      'INSERT OR IGNORE INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)',
    );
    openLibrary.connection.transaction(() => {
      for (const assetId of eligibleAssetIds) {
        for (const tagId of input.tagIds) {
          const result = insertStmt.run(assetId, tagId);
          assignedCount += result.changes;
        }
      }
    })();
    for (const assetId of eligibleAssetIds) {
      this.syncAssetSearchContent(openLibrary.connection, assetId);
    }
    this.emitClientAssetsChanged(input.libraryId, assignedCount);
    return { assignedCount, skipped };
  },

  removeTags(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    tagIds: string[];
    layer?: 'user' | 'ai' | 'all';
  }): { removedCount: number; skipped: TagOperationSkip[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);

    const { eligibleAssetIds, skipped } = this.partitionKnownAssetIds(
      openLibrary.connection,
      input.assetIds,
    );
    if (eligibleAssetIds.length === 0) return { removedCount: 0, skipped };

    let removedCount = 0;
    const relationChunkLimit = Math.floor((SQLITE_IN_BIND_LIMIT - 4) / 2);
    for (const assetChunk of sqliteInChunks(eligibleAssetIds, relationChunkLimit)) {
      for (const tagChunk of sqliteInChunks(input.tagIds, relationChunkLimit)) {
        const bind = (chunk: readonly string[]) => [
          ...chunk,
          ...tagChunk,
        ];
        const layer = input.layer ?? 'all';
        if (layer === 'user' || layer === 'all') {
          removedCount += sqliteRunInChunks({
            connection: openLibrary.connection,
            values: assetChunk,
            buildSql: (placeholders) =>
              `DELETE FROM human_asset_tags
                 WHERE asset_id IN (${placeholders})
                   AND tag_id IN (${sqliteInPlaceholders(tagChunk)})`,
            bind,
          });
        }
        if (layer === 'ai' || layer === 'all') {
          removedCount += sqliteRunInChunks({
            connection: openLibrary.connection,
            values: assetChunk,
            buildSql: (placeholders) =>
              `DELETE FROM ai_asset_tags
                 WHERE asset_id IN (${placeholders})
                   AND tag_id IN (${sqliteInPlaceholders(tagChunk)})`,
            bind,
          });
        }
      }
    }
    for (const assetId of eligibleAssetIds) {
      if (removedCount > 0) this.syncAssetSearchContent(openLibrary.connection, assetId);
    }
    this.emitClientAssetsChanged(input.libraryId, removedCount);
    return { removedCount, skipped };
  },

  /**
   * Splits the requested asset ids into the ones that exist in this library
   * and per-id skip entries for the rest, so batch tag operations can apply
   * to the eligible subset instead of failing wholesale (REQ-MENU-007).
   */
    partitionKnownAssetIds(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    assetIds: string[],
  ): { eligibleAssetIds: string[]; skipped: TagOperationSkip[] } {
    const requestedAssetIds = [...new Set(assetIds)];
    const assetRows = sqliteAllInChunks<string, { asset_id: string }>({
      connection,
      values: requestedAssetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id FROM assets WHERE asset_id IN (${placeholders})`,
    });
    const knownAssetIds = new Set(assetRows.map((row) => row.asset_id));
    const eligibleAssetIds: string[] = [];
    const skipped: TagOperationSkip[] = [];
    for (const assetId of requestedAssetIds) {
      if (knownAssetIds.has(assetId)) {
        eligibleAssetIds.push(assetId);
      } else {
        skipped.push({ assetId, reason: 'asset_not_found' });
      }
    }
    return { eligibleAssetIds, skipped };
  },

  // ── Collections ────────────────────────────────────────────────────

    createCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    parentId?: string;
    name: string;
  }): CollectionSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const trimmed = input.name.trim();
    if (trimmed.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');

    if (input.parentId) {
      const parent = openLibrary.connection
        .prepare(
          'SELECT collection_id FROM collections WHERE collection_id = ? AND library_id = ?',
        )
        .get(input.parentId, openLibrary.summary.libraryId);
      if (!parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const maxPosRow = openLibrary.connection
      .prepare(
        input.parentId
          ? 'SELECT COALESCE(MAX(position), -1) AS max_pos FROM collections WHERE parent_id = ? AND library_id = ?'
          : 'SELECT COALESCE(MAX(position), -1) AS max_pos FROM collections WHERE parent_id IS NULL AND library_id = ?',
      )
      .get(
        ...(input.parentId
          ? [input.parentId, openLibrary.summary.libraryId]
          : [openLibrary.summary.libraryId]),
      ) as { max_pos: number };
    const position = maxPosRow.max_pos + 1;

    const collectionId = randomUUID();
    const now = new Date().toISOString();

    openLibrary.connection
      .prepare(
        `INSERT INTO collections
           (collection_id, library_id, parent_id, name, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        collectionId,
        openLibrary.summary.libraryId,
        input.parentId ?? null,
        trimmed,
        position,
        now,
        now,
      );

    return {
      collectionId,
      parentId: input.parentId ?? null,
      name: trimmed,
      description: null,
      coverAssetId: null,
      position,
      assetCount: 0,
      childCollectionCount: 0,
      // Single-row return must match listCollections, which always reports it.
      appearance: null,
    };
  },

  listCollections(this: LibraryServiceHost, libraryId: string): CollectionSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // collections table degrade to an empty list; missing display columns
    // (description/cover_asset_id) fill with null.
    const connection = openLibrary.connection;
    if (!hasTable(connection, 'collections')) return [];
    const collectionColumns = columnsFor(connection, 'collections');
    const selectList = [
      'c.collection_id',
      'c.parent_id',
      'c.name',
      'c.position',
      ...qualify('c', collectionColumns, ['description', 'cover_asset_id', 'appearance_glyph_kind', 'appearance_glyph_value', 'appearance_color_id']),
      `(SELECT COUNT(*) FROM collections ch WHERE ch.parent_id = c.collection_id) AS child_count`,
    ].join(',\n');
    const recursiveAssetCounts = this.collectionRecursiveAssetCounts(openLibrary);
    const rows = connection
      .prepare(
        `SELECT ${selectList}
           FROM collections c
          WHERE c.library_id = ?
          ORDER BY c.position, c.name`,
      )
      .all(openLibrary.summary.libraryId) as Array<{
        collection_id: string;
        parent_id: string | null;
        name: string;
        description: string | null;
        cover_asset_id: string | null;
        position: number;
        child_count: number;
        appearance_glyph_kind?: string | null;
        appearance_glyph_value?: string | null;
        appearance_color_id?: string | null;
      }>;
    return rows.map((row) => ({
      collectionId: row.collection_id,
      parentId: row.parent_id,
      name: row.name,
      description: row.description ?? null,
      coverAssetId: row.cover_asset_id ?? null,
      position: row.position,
      // Recursive collection scope is a set union, not a sum: an asset can
      // be directly assigned to both a parent and one of its descendants.
      assetCount: recursiveAssetCounts.get(row.collection_id) ?? 0,
      childCollectionCount: row.child_count,
      appearance: sanitizeEntityAppearance({
        glyphKind: row.appearance_glyph_kind,
        glyphValue: row.appearance_glyph_value,
        colorId: row.appearance_color_id,
      }),
    }));
  },

  /**
   * Returns the visible asset union for every collection and its descendants.
   * Collections are allowed to overlap, so COUNT(DISTINCT) is required here;
   * the folder count implementation can sum disjoint subtrees instead.
   */
    collectionRecursiveAssetCounts(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
  ): Map<string, number> {
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // collection tables have no recursive counts; callers show zero.
    if (
      !hasTable(openLibrary.connection, 'collections') ||
      !hasTable(openLibrary.connection, 'collection_assets')
    ) {
      return new Map();
    }
    // Serpent-4bdd26 / 0032-E.3: the sidebar re-requests collection summaries
    // after every mutation; derived job/artifact writes do not change
    // collection membership, so use the narrow browse sequence as the cache
    // fence rather than the noisy library-wide sequence.
    const browseChangeSequence = this.getBrowseChangeSequence(openLibrary.summary.libraryId);
    if (openLibrary.collectionCountCache?.browseChangeSequence === browseChangeSequence) {
      return openLibrary.collectionCountCache.counts;
    }
    const hasNestedCollections =
      columnsFor(openLibrary.connection, 'collections').has('parent_id')
      && openLibrary.connection
        .prepare('SELECT 1 FROM collections WHERE library_id = ? AND parent_id IS NOT NULL LIMIT 1')
        .get(openLibrary.summary.libraryId) !== undefined;
    const rows = (hasNestedCollections
      ? openLibrary.connection
          .prepare(
            `WITH RECURSIVE collection_tree(root_collection_id, collection_id) AS (
               SELECT c.collection_id, c.collection_id
                 FROM collections c
                WHERE c.library_id = ?
               UNION ALL
               SELECT tree.root_collection_id, child.collection_id
                 FROM collection_tree tree
                 JOIN collections child ON child.parent_id = tree.collection_id
                WHERE child.library_id = ?
             )
             SELECT tree.root_collection_id AS collection_id,
                    COUNT(DISTINCT ca.asset_id) AS asset_count
               FROM collection_tree tree
               JOIN collection_assets ca ON ca.collection_id = tree.collection_id
               JOIN assets a ON a.asset_id = ca.asset_id
              WHERE a.deleted_at IS NULL
              GROUP BY tree.root_collection_id`,
          )
          .all(openLibrary.summary.libraryId, openLibrary.summary.libraryId)
      : openLibrary.connection
          .prepare(
            `SELECT ca.collection_id AS collection_id,
                    COUNT(*) AS asset_count
               FROM collections c
               JOIN collection_assets ca ON ca.collection_id = c.collection_id
               JOIN assets a ON a.asset_id = ca.asset_id
              WHERE c.library_id = ?
                AND a.deleted_at IS NULL
              GROUP BY ca.collection_id`,
          )
          .all(openLibrary.summary.libraryId)) as Array<{
      collection_id: string;
      asset_count: number;
    }>;
    const counts = new Map(rows.map((row) => [row.collection_id, row.asset_count]));
    openLibrary.collectionCountCache = { browseChangeSequence, counts };
    return counts;
  },

  updateCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    name?: string;
    parentId?: string | null;
    description?: string | null;
    coverAssetId?: string | null;
    position?: number;
  }): CollectionSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const existing = openLibrary.connection
      .prepare(
        `SELECT collection_id, parent_id, name, description, cover_asset_id, position,
                appearance_glyph_kind, appearance_glyph_value, appearance_color_id
           FROM collections
          WHERE collection_id = ? AND library_id = ?`,
      )
      .get(input.collectionId, openLibrary.summary.libraryId) as {
        collection_id: string;
        parent_id: string | null;
        name: string;
        description: string | null;
        cover_asset_id: string | null;
        position: number;
        appearance_glyph_kind?: string | null;
        appearance_glyph_value?: string | null;
        appearance_color_id?: string | null;
      } | undefined;
    if (!existing) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const now = new Date().toISOString();
    const newName =
      input.name !== undefined ? input.name.trim() : existing.name;
    if (newName.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');
    const newParentId = input.parentId !== undefined ? input.parentId : existing.parent_id;
    if (newParentId !== null) {
      const parent = openLibrary.connection
        .prepare('SELECT parent_id FROM collections WHERE collection_id = ? AND library_id = ?')
        .get(newParentId, openLibrary.summary.libraryId) as { parent_id: string | null } | undefined;
      if (!parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      if (newParentId === input.collectionId) throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
      const visited = new Set<string>([input.collectionId]);
      let ancestorId: string | null = newParentId;
      while (ancestorId !== null) {
        if (visited.has(ancestorId)) throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
        visited.add(ancestorId);
        const ancestor = openLibrary.connection
          .prepare('SELECT parent_id FROM collections WHERE collection_id = ? AND library_id = ?')
          .get(ancestorId, openLibrary.summary.libraryId) as { parent_id: string | null } | undefined;
        if (!ancestor) throw new LibraryServiceError('FOLDER_NOT_FOUND');
        ancestorId = ancestor.parent_id;
      }
    }
    const newDescription =
      input.description !== undefined ? input.description : existing.description;
    const newCoverAssetId =
      input.coverAssetId !== undefined ? input.coverAssetId : existing.cover_asset_id;
    const newPosition =
      input.position !== undefined ? input.position : existing.position;

    openLibrary.connection
      .prepare(
        `UPDATE collections
            SET parent_id = ?, name = ?, description = ?, cover_asset_id = ?, position = ?, updated_at = ?
          WHERE collection_id = ?`,
      )
      .run(
        newParentId,
        newName,
        newDescription,
        newCoverAssetId,
        newPosition,
        now,
        input.collectionId,
      );

    const recursiveAssetCounts = this.collectionRecursiveAssetCounts(openLibrary);
    const countRows = openLibrary.connection
      .prepare(
        'SELECT COUNT(*) AS child_count FROM collections WHERE parent_id = ?',
      )
      .get(input.collectionId) as { child_count: number };

    return {
      collectionId: input.collectionId,
      parentId: newParentId,
      name: newName,
      description: newDescription,
      coverAssetId: newCoverAssetId,
      position: newPosition,
      assetCount: recursiveAssetCounts.get(input.collectionId) ?? 0,
      childCollectionCount: countRows.child_count,
      appearance: sanitizeEntityAppearance({
        glyphKind: existing.appearance_glyph_kind,
        glyphValue: existing.appearance_glyph_value,
        colorId: existing.appearance_color_id,
      }),
    };
  },

  reorderCollections(this: LibraryServiceHost, input: {
    libraryId: string;
    orderedCollectionIds: string[];
  }): string[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const uniqueIds = new Set(input.orderedCollectionIds);
    if (uniqueIds.size !== input.orderedCollectionIds.length) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    const rows = sqliteAllInChunks<string, { collection_id: string; parent_id: string | null }>({
      connection: openLibrary.connection,
      values: input.orderedCollectionIds,
      buildSql: (placeholders) =>
        `SELECT collection_id, parent_id
           FROM collections
          WHERE library_id = ? AND collection_id IN (${placeholders})`,
      bind: (chunk) => [openLibrary.summary.libraryId, ...chunk],
    });
    if (rows.length !== input.orderedCollectionIds.length) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    const parentId = rows[0]!.parent_id;
    if (rows.some((row) => row.parent_id !== parentId)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    const siblingCount = openLibrary.connection.prepare(
      `SELECT COUNT(*) AS count
         FROM collections
        WHERE library_id = ? AND parent_id IS ?`,
    ).get(openLibrary.summary.libraryId, parentId) as { count: number };
    if (siblingCount.count !== input.orderedCollectionIds.length) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const now = new Date().toISOString();
    const update = openLibrary.connection.prepare(
      'UPDATE collections SET position = ?, updated_at = ? WHERE collection_id = ? AND library_id = ?',
    );
    openLibrary.connection.transaction(() => {
      input.orderedCollectionIds.forEach((collectionId, position) => {
        const result = update.run(position, now, collectionId, openLibrary.summary.libraryId);
        if (result.changes !== 1) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      });
    })();
    return [...input.orderedCollectionIds];
  },

  deleteCollection(this: LibraryServiceHost, input: { libraryId: string; collectionId: string }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const existing = openLibrary.connection
      .prepare(
        'SELECT collection_id FROM collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId);
    if (!existing) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    openLibrary.connection
      .prepare('DELETE FROM collections WHERE collection_id = ?')
      .run(input.collectionId);
    return input.collectionId;
  },

  addCollectionAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    assetIds: string[];
  }): { collectionId: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const col = openLibrary.connection
      .prepare(
        'SELECT collection_id FROM collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId);
    if (!col) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const assetRows = sqliteAllInChunks<string, { asset_id: string }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id FROM assets WHERE asset_id IN (${placeholders})`,
    });
    if (assetRows.length !== input.assetIds.length) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const maxPosRow = openLibrary.connection
      .prepare(
        'SELECT COALESCE(MAX(position), -1) AS max_pos FROM collection_assets WHERE collection_id = ?',
      )
      .get(input.collectionId) as { max_pos: number };
    let nextPosition = maxPosRow.max_pos + 1;

    const insertStmt = openLibrary.connection.prepare(
      'INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, position) VALUES (?, ?, ?)',
    );
    openLibrary.connection.transaction(() => {
      for (const assetId of input.assetIds) {
        insertStmt.run(input.collectionId, assetId, nextPosition);
        nextPosition += 1;
      }
    })();
    return { collectionId: input.collectionId };
  },

  removeCollectionAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    assetIds: string[];
  }): { collectionId: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `DELETE FROM collection_assets
           WHERE collection_id = ?
             AND asset_id IN (${placeholders})`,
      bind: (chunk) => [input.collectionId, ...chunk],
    });
    return { collectionId: input.collectionId };
  },

  reorderCollectionAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    orderedAssetIds: string[];
  }): { collectionId: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const col = openLibrary.connection
      .prepare(
        'SELECT collection_id FROM collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId);
    if (!col) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare('DELETE FROM collection_assets WHERE collection_id = ?')
        .run(input.collectionId);
      const insertStmt = openLibrary.connection.prepare(
        'INSERT INTO collection_assets (collection_id, asset_id, position) VALUES (?, ?, ?)',
      );
      for (let index = 0; index < input.orderedAssetIds.length; index += 1) {
        insertStmt.run(input.collectionId, input.orderedAssetIds[index]!, index);
      }
    })();
    return { collectionId: input.collectionId };
  },

  listCollectionAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    recursive: boolean;
  }): AssetSummary[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const col = openLibrary.connection
      .prepare(
        'SELECT collection_id FROM collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId);
    if (!col) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    let collectionIds: string[];
    if (input.recursive) {
      const descendantRows = openLibrary.connection
        .prepare(
          `WITH RECURSIVE descendants AS (
             SELECT collection_id FROM collections WHERE collection_id = ?
             UNION ALL
             SELECT c.collection_id FROM collections c JOIN descendants d ON c.parent_id = d.collection_id
           )
           SELECT collection_id FROM descendants`,
        )
        .all(input.collectionId) as Array<{ collection_id: string }>;
      collectionIds = descendantRows.map((row) => row.collection_id);
    } else {
      collectionIds = [input.collectionId];
    }

    const rows = sqliteAllInChunks<string, {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        availability: 'available' | 'missing';
        byte_size: number;
        current_revision_id: string;
        managed_folder_id: string | null;
        modified_at: string;
        relative_file_path: string;
        rating: number;
        favorite: number;
        sprite_sheet?: string | null;
        deleted_at: string | null;
        trashed_from_relative_path: string | null;
        collection_position: number;
      }>({
        connection: openLibrary.connection,
        values: collectionIds,
        buildSql: (placeholders) =>
          `SELECT DISTINCT a.asset_id, a.location_kind, a.managed_folder_id, a.relative_file_path,
                  a.current_revision_id, a.availability, r.byte_size, r.modified_at,
                  COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
                  m.sprite_sheet,
                  a.deleted_at, a.trashed_from_relative_path, ca.position AS collection_position
             FROM collection_assets ca
             JOIN assets a ON a.asset_id = ca.asset_id
             JOIN revisions r ON r.revision_id = a.current_revision_id
             LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
            WHERE ca.collection_id IN (${placeholders})
              AND a.deleted_at IS NULL
            ORDER BY ca.position, a.relative_file_path`,
      });
    rows.sort((left, right) =>
      left.collection_position - right.collection_position ||
      compareAssetFilenames(left.relative_file_path, right.relative_file_path) ||
      left.asset_id.localeCompare(right.asset_id),
    );
    const uniqueRows = [...new Map(rows.map((row) => [row.asset_id, row])).values()];
    return this.withImageSequenceSummaries(
      openLibrary,
      uniqueRows.map((row) => this.assetSummaryFromRow(row)),
    );
  },

  /**
   * Direct collection memberships for the given assets (CU-B4 menu filtering).
   * Scoped to collections that belong to the open library.
   */
    listAssetCollectionMemberships(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
  }): Array<{ assetId: string; collectionId: string }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const uniqueIds = [...new Set(input.assetIds)];
    if (uniqueIds.length === 0) return [];

    const rows = sqliteAllInChunks<string, { asset_id: string; collection_id: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT ca.asset_id, ca.collection_id
           FROM collection_assets ca
           JOIN collections c ON c.collection_id = ca.collection_id
          WHERE ca.asset_id IN (${placeholders})
            AND c.library_id = ?`,
      bind: (chunk) => [...chunk, openLibrary.summary.libraryId],
    });

    return rows.map((row) => ({
      assetId: row.asset_id,
      collectionId: row.collection_id,
    }));
  },

  // ── Asset Metadata ──────────────────────────────────────────────────

    resolvedPaletteFields(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
  ): Pick<AssetMetadataResult, 'automaticPalette' | 'effectivePalette' | 'paletteSource'> {
    let automaticPalette: RepresentativeColor[] = [];
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // artifact status column have no palette artifact to resolve.
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return { automaticPalette: [], effectivePalette: [], paletteSource: null };
    }
    const artifact = openLibrary.connection.prepare(
      `SELECT ra.artifact_id
         FROM assets a
         JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
        WHERE a.asset_id = ?
          AND ra.kind = 'extracted_palette'
          AND ra.status = 'ready'
          AND ra.invalidated_at IS NULL
        LIMIT 1`,
    ).get(assetId) as { artifact_id: string } | undefined;
    if (artifact) {
      try {
        const parsed = JSON.parse(
          readFileSync(
            this.getArtifactAbsolutePath(openLibrary.summary.libraryId, artifact.artifact_id),
            'utf-8',
          ),
        ) as unknown;
        if (!Array.isArray(parsed)) throw new Error('Palette artifact must contain an array.');
        automaticPalette = parsed.map((entry) => {
          if (
            typeof entry !== 'object' || entry === null ||
            !('hex' in entry) || typeof entry.hex !== 'string' ||
            !/^#[0-9A-F]{6}$/u.test(entry.hex) ||
            !('ratio' in entry) || typeof entry.ratio !== 'number' ||
            !Number.isFinite(entry.ratio) || entry.ratio < 0 || entry.ratio > 1
          ) {
            throw new Error('Palette artifact contains an invalid colour entry.');
          }
          return { hex: entry.hex, ratio: entry.ratio };
        });
      } catch (error) {
        this.diagnose('palette.artifact-read', error, {
          assetId,
          artifactId: artifact.artifact_id,
        });
      }
    }

    // Serpent-7pg: stored manual palette is ignored; effective palette is automatic-only.
    if (automaticPalette.length > 0) {
      return {
        automaticPalette,
        effectivePalette: automaticPalette.map((color) => color.hex),
        paletteSource: 'automatic',
      };
    }
    return { automaticPalette: [], effectivePalette: [], paletteSource: null };
  },

  /**
   * Produce a compact, deterministic palette for assets added during a recent
   * time window. This is intentionally a read-only aggregation over completed
   * `extracted_palette` artifacts: the request never schedules extraction or
   * mutates metadata, so an automation script cannot create hidden background
   * work merely by asking for a colour summary.
   */
    aggregateRecentAssetPalette(this: LibraryServiceHost, input: {
    libraryId: string;
    days: number;
    limit: number;
  }): {
    days: number;
    assetCount: number;
    paletteAssetCount: number;
    colors: Array<{ hex: string; weight: number; assetCount: number }>;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const days = Math.max(1, Math.min(3_650, Math.floor(input.days)));
    const limit = Math.max(1, Math.min(24, Math.floor(input.limit)));
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const assetCount = (openLibrary.connection.prepare(
      `SELECT COUNT(*) AS count
         FROM assets
        WHERE deleted_at IS NULL AND created_at >= ?`,
    ).get(cutoff) as { count: number }).count;
    const rows = openLibrary.connection.prepare(
      `SELECT a.asset_id, ra.artifact_id
         FROM assets a
         JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
        WHERE a.deleted_at IS NULL
          AND a.created_at >= ?
          AND ra.kind = 'extracted_palette'
          AND ra.status = 'ready'
          AND ra.invalidated_at IS NULL
        ORDER BY a.asset_id ASC, ra.artifact_id ASC`,
    ).all(cutoff) as Array<{ asset_id: string; artifact_id: string }>;

    const totals = new Map<string, { weight: number; assetIds: Set<string> }>();
    const paletteAssetIds = new Set<string>();
    for (const row of rows) {
      try {
        const parsed = JSON.parse(readFileSync(
          this.getArtifactAbsolutePath(input.libraryId, row.artifact_id),
          'utf8',
        )) as unknown;
        if (!Array.isArray(parsed)) throw new Error('Palette artifact must contain an array.');
        let validEntries = 0;
        for (const entry of parsed) {
          if (
            typeof entry !== 'object' || entry === null
            || !('hex' in entry) || typeof entry.hex !== 'string'
            || !/^#[0-9A-F]{6}$/u.test(entry.hex)
            || !('ratio' in entry) || typeof entry.ratio !== 'number'
            || !Number.isFinite(entry.ratio) || entry.ratio < 0 || entry.ratio > 1
          ) {
            throw new Error('Palette artifact contains an invalid colour entry.');
          }
          const existing = totals.get(entry.hex) ?? { weight: 0, assetIds: new Set<string>() };
          existing.weight += entry.ratio;
          existing.assetIds.add(row.asset_id);
          totals.set(entry.hex, existing);
          validEntries++;
        }
        if (validEntries > 0) paletteAssetIds.add(row.asset_id);
      } catch (error) {
        this.diagnose('palette.aggregate-recent.artifact-read', error, {
          assetId: row.asset_id,
          artifactId: row.artifact_id,
        });
      }
    }
    const totalWeight = [...totals.values()].reduce((sum, entry) => sum + entry.weight, 0);
    const colors = [...totals.entries()]
      .map(([hex, entry]) => ({
        hex,
        weight: totalWeight === 0 ? 0 : entry.weight / totalWeight,
        assetCount: entry.assetIds.size,
      }))
      .sort((left, right) => right.weight - left.weight || right.assetCount - left.assetCount || left.hex.localeCompare(right.hex))
      .slice(0, limit);
    return { days, assetCount, paletteAssetCount: paletteAssetIds.size, colors };
  },
};
