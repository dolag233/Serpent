import { buildCatalogAssetVisibilityPredicates, buildCatalogCollectionScope, buildCatalogExpressionFtsCandidate, buildCatalogExpressionWhere, buildCatalogFilenamePrefixWhere, buildCatalogFilterWhere, buildCatalogFolderScopeClause, buildCatalogFtsQuery, buildCatalogSortOrder, catalogBrowseLayoutEntryFromRow, catalogExpressionRankGroups, isDefaultCatalogBrowseIndexRequest, type CatalogSearchGroup as SearchGroup } from '../../catalog-read';
import { LibraryServiceError, type ManagedRelinkPlacedMarkerV1, type ManagedRelinkPlacementIdentity, type ManagedRelinkPlacementManifestV3, type OpenLibrary, serviceError, SimulatedCrashError } from '../infra/domain-models-and-errors';
import { browseQueryFingerprint, browseSessionIndexComplete, type BrowseSessionLookup, browseSessionPageUsesSnapshot, type BrowseSessionSnapshot } from '../../browse-session-store';
import { BROWSE_SCOPE_MAX_ASSETS } from '../../../shared/browse-scope';
import { columnsFor, degradedDefaults, hasTable, missingColumns, qualify, selectColumns } from '../../lenient-columns';
import { buildContextualSearchWhere, expressionHasPositiveText, expressionUsesSearchIndex, ftsCanNarrowSearchGroups, hasPositiveSearchClause, normalizedSearchGroups } from '../infra/database-migrations';
import { isFtsVirtualTableCorruptionError, rebuildFtsAssetSearchInPlace } from '../infra/database-self-heal';
import { singleDisplayArtifactJoin } from '../infra/media-and-url-utils';
import { formatFilterHasSpriteToken } from '../../../shared/text-media';
import { CatalogOrderCache, type MinimalPathRow } from '../../catalog-order-cache';
import { LibraryServiceState } from '../service-core';
import { randomUUID } from 'node:crypto';
import { sanitizeEntityAppearance } from '../../../shared/entity-appearance';
import { type AssetSummary, type BrowseLayoutEntry, type FilterClause, type SearchExpressionNode, type SearchQuery, type SearchScope, type SmartCollectionQueryDefinition, smartCollectionQueryDefinitionSchema, type SmartCollectionSummary, type SortDefinition } from '../../../shared/asset-types';
import { hasMeaningfulSmartCollectionCondition } from '../../../shared/smart-collection-query';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import path from 'node:path';
import { type BigIntStats, closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, type Stats, statSync, writeSync } from 'node:fs';
import { isMissingPathError, realDirectoryExists, realFileExists, sameSourceSnapshot, sha256DescriptorSync, sourceSnapshot } from '../infra/process-and-fs-runtime';
import type { LibraryServiceHost } from '../service-host';
import type { SearchClause } from '../../search-query';
import type { MissingAssetRecoveryProbe } from '../../../shared/protocol/responses';

export interface BrowseSearchSmartCollectionPublic {
  createBrowseSession(input: {
    libraryId: string;
    libraryGeneration: number;
    query: SearchQuery | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    smartCollectionId?: string | null;
    limit?: number | null;
    showIgnored?: boolean;
  }): {
    session: BrowseSessionSnapshot;
    items: AssetSummary[];
    total: number;
    offset: number;
    snippets?: Array<{ assetId: string; text: string }>;
  };
  readBrowseSessionPage(input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    limit?: number | null;
    offset?: number | null;
  }): | ({ status: 'ready'; session: BrowseSessionSnapshot }
      & Pick<ReturnType<LibraryServiceHost['searchAssets']>, 'items' | 'total' | 'offset' | 'snippets'>)
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }>;
  readBrowseSessionGeometry(input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    startIndex?: number | null;
    limit?: number | null;
  }): | {
        status: 'ready';
        session: BrowseSessionSnapshot;
        startIndex: number;
        entries: Array<{
          index: number;
          assetId: string;
          width: number | null;
          height: number | null;
          previewArtifactId?: string | null;
        }>;
      }
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }>;
  readBrowseSessionAssetIds(input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    filenamePrefix?: string;
  }): | { status: 'ready'; session: BrowseSessionSnapshot; assetIds: string[] }
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }>;
  closeBrowseSession(input: { libraryId: string; sessionId: string }): void;
  searchAssets(input: {
    libraryId: string;
    query?: { clauses: SearchClause[]; groups?: SearchGroup[]; expression?: { version: 1; root: SearchExpressionNode | null } } | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    limit?: number | null;
    offset?: number | null;
    /** Serpent-6w7n: fetch entire browse scope (lightweight rows, capped). */
    scopeMode?: boolean | null;
    /**
     * Serpent-ws4k: fetch only asset ids for the whole scope (select-all /
     * invert). Skips the thumbnail/sequence enrichment and returns `items: []`
     * plus `assetIds` (capped at the browse-scope cap like scopeMode).
     */
    idsOnly?: boolean | null;
    /** Worker-internal bounded page mode; ordinary idsOnly remains full-scope. */
    idsPage?: boolean | null;
    /** Compact full-scope real-asset geometry for virtualized layout. */
    layoutOnly?: boolean | null;
    /** Worker-internal ordered snapshot source for BrowseSession pages. */
    sessionAssetIds?: readonly string[];
    selectedIds?: readonly string[];
    showIgnored?: boolean;
    filenamePrefix?: string;
  }): {
    items: AssetSummary[];
    total: number;
    offset: number;
    snippets?: Array<{ assetId: string; text: string }>;
    assetIds?: string[];
    layout?: BrowseLayoutEntry[];
  };
  createSmartCollection(input: {
    libraryId: string;
    name: string;
    queryDefinitionJson: string;
  }): SmartCollectionSummary;
  listSmartCollections(libraryId: string): SmartCollectionSummary[];
  updateSmartCollection(input: {
    libraryId: string;
    collectionId: string;
    name?: string;
    queryDefinitionJson?: string;
    position?: number;
  }): SmartCollectionSummary;
  deleteSmartCollection(input: {
    libraryId: string;
    collectionId: string;
  }): string;
  executeSmartCollection(input: {
    libraryId: string;
    collectionId: string;
    limit?: number;
    offset?: number;
    scopeMode?: boolean | null;
    idsOnly?: boolean | null;
    layoutOnly?: boolean | null;
    filenamePrefix?: string;
  }): { items: AssetSummary[]; total: number; offset: number; assetIds?: string[]; layout?: BrowseLayoutEntry[] };
  probeMissingAssetRecovery(input: {
    libraryId: string;
    assetId: string;
  }): MissingAssetRecoveryProbe;
}

export interface BrowseSearchSmartCollectionInternal {
  isDefaultBrowseIndexRequest(input: {
    query?: { clauses: SearchClause[]; groups?: SearchGroup[]; expression?: { version: 1; root: SearchExpressionNode | null } } | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    scopeMode?: boolean | null;
    idsOnly?: boolean | null;
    showIgnored?: boolean;
  }): boolean;
  buildFilterWhere(filters: FilterClause[], options?: {
      hasAiContent: boolean;
      hasAiAssetTags: boolean;
      hasAssetCreatedAt?: boolean;
      hasRevisionModifiedAt?: boolean;
      hasNormalizedExtension?: boolean;
      hasRevisionArtifacts?: boolean;
    }): { sql: string; params: unknown[] };
  parseSmartCollectionDefinition(value: string, errorCode: 'INVALID_SMART_COLLECTION_QUERY' | 'LIBRARY_CORRUPT'): SmartCollectionQueryDefinition;
  assertMeaningfulSmartCollectionDefinition(definition: SmartCollectionQueryDefinition): void;
  countSmartCollectionMatches(libraryId: string, definition: SmartCollectionQueryDefinition): number;
  knownRecoveryFilePath(rootPath: string, relativeFilePath: string): string | undefined;
  trashPath(openLibrary: OpenLibrary, assetId: string, filename: string): string;
  assertNotInManagedSpace(openLibrary: OpenLibrary, absolutePath: string): void;
  assertNoSymlinkEscape(absolutePath: string): void;
  placeManagedRelinkFile(openLibrary: OpenLibrary, sourcePath: string, destinationRelativePath: string): {
    destinationPath: string;
    operationPath: string;
    placedIdentity: ManagedRelinkPlacementIdentity;
    stat: Stats;
  };
  managedRelinkPlacementIdentity(filePath: string): ManagedRelinkPlacementIdentity;
  writeManagedRelinkPlacementManifest(operationPath: string, manifest: ManagedRelinkPlacementManifestV3): void;
  writeDurableRelinkJournalFile(operationPath: string, filename: 'manifest.json' | 'placed.json', value: ManagedRelinkPlacementManifestV3 | ManagedRelinkPlacedMarkerV1): void;
  cleanupManagedRelinkPlacement(placement: {
      destinationPath: string;
      operationPath: string;
      placedIdentity: ManagedRelinkPlacementIdentity;
    }, removeDestination: boolean): void;
  recoverOrphanRelinkPlacement(openLibrary: OpenLibrary, operationPath: string): boolean;
  isManagedRelinkPlacementIdentity(value: unknown): value is ManagedRelinkPlacementIdentity;
  matchesManagedRelinkPlacementIdentity(destinationPath: string, expected: ManagedRelinkPlacementIdentity): boolean;
  quarantineManagedRelinkPlacementForRemoval(destinationPath: string, operationPath: string, expected: ManagedRelinkPlacementIdentity): { owned: boolean; preserveOperation: boolean };
}

export const browseSearchSmartCollectionDomain: BrowseSearchSmartCollectionPublic & BrowseSearchSmartCollectionInternal & ThisType<LibraryServiceHost> = {
  isDefaultBrowseIndexRequest(this: LibraryServiceHost, input: {
    query?: { clauses: SearchClause[]; groups?: SearchGroup[]; expression?: { version: 1; root: SearchExpressionNode | null } } | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    scopeMode?: boolean | null;
    idsOnly?: boolean | null;
    showIgnored?: boolean;
  }): boolean {
    return this.showMissingLinkedFiles && isDefaultCatalogBrowseIndexRequest(input);
  },

  buildFilterWhere(this: LibraryServiceHost, 
    filters: FilterClause[],
    options: {
      hasAiContent: boolean;
      hasAiAssetTags: boolean;
      hasAssetCreatedAt?: boolean;
      hasRevisionModifiedAt?: boolean;
      hasNormalizedExtension?: boolean;
      hasRevisionArtifacts?: boolean;
    } = {
      hasAiContent: true,
      hasAiAssetTags: true,
      hasNormalizedExtension: false,
    },
  ): { sql: string; params: unknown[] } {
    return buildCatalogFilterWhere(filters, options);
  },

  createBrowseSession(this: LibraryServiceHost, input: {
    libraryId: string;
    libraryGeneration: number;
    query: SearchQuery | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    smartCollectionId?: string | null;
    limit?: number | null;
    showIgnored?: boolean;
  }): {
    session: BrowseSessionSnapshot;
    items: AssetSummary[];
    total: number;
    offset: number;
    snippets?: Array<{ assetId: string; text: string }>;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    let query = input.query;
    let filters = input.filters ?? null;
    let sort = input.sort ?? null;
    if (input.smartCollectionId) {
      const row = openLibrary.connection
        .prepare(
          'SELECT query_definition_json FROM smart_collections WHERE collection_id = ? AND library_id = ?',
        )
        .get(input.smartCollectionId, input.libraryId) as {
          query_definition_json: string;
        } | undefined;
      if (!row) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      const smartCollection = this.parseSmartCollectionDefinition(
        row.query_definition_json,
        'LIBRARY_CORRUPT',
      );
      query = smartCollection.search ?? null;
      filters = smartCollection.filters ?? null;
      sort = smartCollection.sort ?? null;
    }
    const definition = {
      smartCollectionId: input.smartCollectionId ?? null,
      query,
      filters,
      scope: input.scope ?? null,
      sort,
      showIgnored: input.showIgnored === true,
      showMissingLinked: this.showMissingLinkedFiles,
    };
    // PERF2-04 / Serpent-52eed4: paint the bounded first window before enumerating
    // every id. Full-scope idsOnly on a network library occupied the only
    // interactive slot for seconds, so folder clicks looked dead until it finished.
    const page = this.searchAssets({
      libraryId: input.libraryId,
      query: definition.query,
      filters: definition.filters,
      scope: definition.scope,
      sort: definition.sort,
      showIgnored: definition.showIgnored,
      limit: input.limit ?? 100,
      offset: 0,
    });
    const changeSequence = this.getBrowseChangeSequence(input.libraryId);
    const cachedBrowse = openLibrary.browseIndexCache;
    const firstPageIds = page.items.map((item) => item.assetId);
    const resolvedOrder = openLibrary.lastResolvedOrderedIds;
    const cachedIds = resolvedOrder !== undefined
      && resolvedOrder.sequence === changeSequence
      && resolvedOrder.assetIds.length === page.total
      ? resolvedOrder.assetIds
      : cachedBrowse !== undefined
        && cachedBrowse.browseChangeSequence === changeSequence
        && this.isDefaultBrowseIndexRequest({
          query: definition.query,
          filters: definition.filters,
          scope: definition.scope,
          sort: definition.sort,
          showIgnored: definition.showIgnored,
        })
        && cachedBrowse.assetIds.length === page.total
        ? cachedBrowse.assetIds
        : undefined;
    const session = this.browseSessionStore.create({
      libraryId: input.libraryId,
      libraryGeneration: input.libraryGeneration,
      changeSequence,
      queryFingerprint: browseQueryFingerprint(definition),
      query: definition.query,
      filters: definition.filters,
      scope: definition.scope,
      sort: definition.sort,
      showIgnored: definition.showIgnored,
      declaredTotal: page.total,
      assetIds: cachedIds ?? firstPageIds,
    });
    return {
      session,
      items: page.items,
      total: page.total,
      offset: 0,
      ...(page.snippets ? { snippets: page.snippets } : {}),
    };
  },

  readBrowseSessionPage(this: LibraryServiceHost, input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    limit?: number | null;
    offset?: number | null;
  }):
    | ({ status: 'ready'; session: BrowseSessionSnapshot }
      & Pick<ReturnType<LibraryServiceHost['searchAssets']>, 'items' | 'total' | 'offset' | 'snippets'>)
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }> {
    const lookup = this.browseSessionStore.lookup({
      libraryId: input.libraryId,
      sessionId: input.sessionId,
      libraryGeneration: input.libraryGeneration,
      changeSequence: this.getBrowseChangeSequence(input.libraryId),
    });
    if (lookup.status !== 'ready') return lookup;
    const offset = Math.max(0, input.offset ?? 0);
    const limit = Math.min(500, Math.max(1, input.limit ?? 100));
    const session = lookup.session;
    const useSnapshot = browseSessionPageUsesSnapshot(session, offset, limit);
    const page = this.searchAssets({
      libraryId: input.libraryId,
      query: session.query,
      ...(useSnapshot
        ? { sessionAssetIds: session.assetIds }
        : {
            filters: session.filters ? [...session.filters] : null,
            scope: session.scope,
          }),
      sort: session.sort,
      showIgnored: session.showIgnored,
      limit,
      offset,
    });
    return {
      status: 'ready',
      session,
      items: page.items,
      total: session.declaredTotal,
      offset,
      ...(page.snippets ? { snippets: page.snippets } : {}),
    };
  },

  /**
   * Bounded geometry-block read for one BrowseSession window.
   *
   * CANVAS-038: the Renderer no longer requests geometry blocks — a scope now
   * commits its complete compact index once (`asset.search` with `layoutOnly`),
   * because streaming 128-row blocks rewrote heights and identities mid-scroll.
   * The `browse.session.geometry` protocol message, its schemas and the Main /
   * preload forwarding were deleted with it, so **nothing in production reaches
   * this method**.
   *
   * It is retained deliberately as the measurement seam for the 20k worker
   * baseline (`browseSessionGeometryMs` in `tests/worker/large-library-performance.test.ts`,
   * recorded in the CANVAS-038 design log) rather than deleted together with the
   * baseline it produces. Do not re-wire it into a render path without also
   * restoring the identity guarantees that the one-shot index provides.
   */
    readBrowseSessionGeometry(this: LibraryServiceHost, input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    startIndex?: number | null;
    limit?: number | null;
  }):
    | {
        status: 'ready';
        session: BrowseSessionSnapshot;
        startIndex: number;
        entries: Array<{
          index: number;
          assetId: string;
          width: number | null;
          height: number | null;
          previewArtifactId?: string | null;
        }>;
      }
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }> {
    const lookup = this.browseSessionStore.lookup({
      libraryId: input.libraryId,
      sessionId: input.sessionId,
      libraryGeneration: input.libraryGeneration,
      changeSequence: this.getBrowseChangeSequence(input.libraryId),
    });
    if (lookup.status !== 'ready') return lookup;

    const session = lookup.session;
    const startIndex = Math.min(
      session.declaredTotal,
      Math.max(0, input.startIndex ?? 0),
    );
    const limit = Math.min(500, Math.max(1, input.limit ?? 128));
    const useSnapshot = browseSessionPageUsesSnapshot(session, startIndex, limit);
    if (!useSnapshot) {
      const page = this.searchAssets({
        libraryId: input.libraryId,
        query: session.query,
        filters: session.filters ? [...session.filters] : null,
        scope: session.scope,
        sort: session.sort,
        showIgnored: session.showIgnored,
        limit,
        offset: startIndex,
      });
      return {
        status: 'ready',
        session,
        startIndex,
        entries: page.items.map((item, index) => ({
          index: startIndex + index,
          assetId: item.assetId,
          width: item.width,
          height: item.height,
          ...(item.thumbnailArtifactId !== undefined
            ? { previewArtifactId: item.thumbnailArtifactId }
            : {}),
        })),
      };
    }
    const page = this.searchAssets({
      libraryId: input.libraryId,
      query: null,
      sessionAssetIds: session.assetIds,
      layoutOnly: true,
      limit,
      offset: startIndex,
    });
    const entries = (page.layout ?? []).map((entry, index) => ({
      index: startIndex + index,
      assetId: entry.assetId,
      width: entry.width,
      height: entry.height,
      ...(entry.previewArtifactId !== undefined
        ? { previewArtifactId: entry.previewArtifactId }
        : {}),
      ...(entry.previewKind !== undefined
        ? { previewKind: entry.previewKind }
        : {}),
      ...(entry.previewRevisionId !== undefined
        ? { previewRevisionId: entry.previewRevisionId }
        : {}),
    }));
    return {
      status: 'ready',
      session,
      startIndex,
      entries,
    };
  },

  readBrowseSessionAssetIds(this: LibraryServiceHost, input: {
    libraryId: string;
    libraryGeneration: number;
    sessionId: string;
    filenamePrefix?: string;
  }):
    | { status: 'ready'; session: BrowseSessionSnapshot; assetIds: string[] }
    | Extract<BrowseSessionLookup, { status: 'missing' | 'stale' }> {
    const lookup = this.browseSessionStore.lookup({
      libraryId: input.libraryId,
      sessionId: input.sessionId,
      libraryGeneration: input.libraryGeneration,
      changeSequence: this.getBrowseChangeSequence(input.libraryId),
    });
    if (lookup.status !== 'ready') return lookup;
    let session = lookup.session;
    if (!browseSessionIndexComplete(session)) {
      const completed = this.searchAssets({
        libraryId: input.libraryId,
        query: session.query,
        filters: session.filters ? [...session.filters] : null,
        scope: session.scope,
        sort: session.sort,
        showIgnored: session.showIgnored,
        idsOnly: true,
        limit: null,
        offset: 0,
      });
      session = this.browseSessionStore.replaceAssetIds(
        input.libraryId,
        input.sessionId,
        completed.assetIds ?? [],
      ) ?? session;
    }
    if (input.filenamePrefix) {
      const matches = this.searchAssets({
        libraryId: input.libraryId,
        query: null,
        sessionAssetIds: session.assetIds,
        idsOnly: true,
        filenamePrefix: input.filenamePrefix,
        limit: BROWSE_SCOPE_MAX_ASSETS,
        offset: 0,
      });
      return {
        status: 'ready',
        session,
        assetIds: matches.assetIds ?? [],
      };
    }
    return {
      status: 'ready',
      session,
      assetIds: [...session.assetIds],
    };
  },

  closeBrowseSession(this: LibraryServiceHost, input: { libraryId: string; sessionId: string }): void {
    this.requireOpenLibrary(input.libraryId);
    this.browseSessionStore.close(input.libraryId, input.sessionId);
  },

  searchAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    query?: { clauses: SearchClause[]; groups?: SearchGroup[]; expression?: { version: 1; root: SearchExpressionNode | null } } | null;
    filters?: FilterClause[] | null;
    scope?: SearchScope | null;
    sort?: SortDefinition | null;
    limit?: number | null;
    offset?: number | null;
    /** Serpent-6w7n: fetch entire browse scope (lightweight rows, capped). */
    scopeMode?: boolean | null;
    /**
     * Serpent-ws4k: fetch only asset ids for the whole scope (select-all /
     * invert). Skips the thumbnail/sequence enrichment and returns `items: []`
     * plus `assetIds` (capped at the browse-scope cap like scopeMode).
     */
    idsOnly?: boolean | null;
    /** Worker-internal bounded page mode; ordinary idsOnly remains full-scope. */
    idsPage?: boolean | null;
    /** Compact full-scope real-asset geometry for virtualized layout. */
    layoutOnly?: boolean | null;
    /** Worker-internal ordered snapshot source for BrowseSession pages. */
    sessionAssetIds?: readonly string[];
    selectedIds?: readonly string[];
    showIgnored?: boolean;
    filenamePrefix?: string;
  }): {
    items: AssetSummary[];
    total: number;
    offset: number;
    snippets?: Array<{ assetId: string; text: string }>;
    assetIds?: string[];
    layout?: BrowseLayoutEntry[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const runSearchAttempt = () => {
    const connection = openLibrary.connection;
    // Serpent-verg.2 — lenient read (0031 §1): display/derived columns and
    // auxiliary tables added after the earliest supported schema are
    // whitelisted; missing ones degrade the query instead of failing.
    const assetColumns = columnsFor(connection, 'assets');
    const revisionColumns = columnsFor(connection, 'revisions');
    const metadataColumns = columnsFor(connection, 'asset_metadata');
    const artifactColumns = columnsFor(connection, 'revision_artifacts');
    const hasNormalizedExtension = assetColumns.has('normalized_extension');
    const visibilityPresence = this.catalogVisibilityPresence(openLibrary);
    const hasIgnoreTable = visibilityPresence.linkedIgnored;
    const hasAiContent = hasTable(connection, 'ai_content');
    const hasAiAssetTags = hasTable(connection, 'ai_asset_tags');
    const hasSequenceFrames = visibilityPresence.sequenceFrames;
    const hasAnyPathIgnores = visibilityPresence.explicitIgnored || visibilityPresence.gitignoreIgnored;
    const hasSearchIndex = hasTable(connection, 'asset_search_index');
    const hasSearchFts = hasTable(connection, 'asset_search');
    const scopeMode = input.scopeMode === true;
    const idsOnly = input.idsOnly === true;
    const idsPage = idsOnly && input.idsPage === true;
    const layoutOnly = input.layoutOnly === true;
    openLibrary.lastResolvedOrderedIds = undefined;
    const sessionAssetIds = input.sessionAssetIds;
    const sessionMode = sessionAssetIds !== undefined;
    const readCacheActive = Boolean(openLibrary.networkMetadataCache?.readThrough.readCacheActive);
    const defaultBrowseIndexRequest =
      !input.selectedIds && !sessionMode && !input.filenamePrefix && this.isDefaultBrowseIndexRequest(input);
    const browseIndexSequenceBefore = defaultBrowseIndexRequest
      ? (this.effectiveBrowseCacheFence(openLibrary) ?? (!readCacheActive ? this.getBrowseChangeSequence(input.libraryId) : undefined))
      : undefined;
    const browseIndexCache = openLibrary.browseIndexCache;
    let cachedBrowseAssetIds: string[] | undefined;
    if (
      defaultBrowseIndexRequest
      && browseIndexCache !== undefined
      && browseIndexCache.browseChangeSequence === browseIndexSequenceBefore
    ) {
      cachedBrowseAssetIds = browseIndexCache.assetIds;
    }
    const sessionPrefixIdsOnly = sessionMode && idsOnly && Boolean(input.filenamePrefix);
    const limit = sessionMode
      ? sessionPrefixIdsOnly
        ? Math.min(BROWSE_SCOPE_MAX_ASSETS, Math.max(1, input.limit ?? BROWSE_SCOPE_MAX_ASSETS))
        : Math.min(500, Math.max(1, input.limit ?? 100))
      : idsPage
        ? Math.min(BROWSE_SCOPE_MAX_ASSETS, Math.max(1, input.limit ?? BROWSE_SCOPE_MAX_ASSETS))
        : scopeMode || idsOnly || layoutOnly
          ? BROWSE_SCOPE_MAX_ASSETS
          : (input.limit ?? 50);
    const offset = sessionMode
      ? Math.max(0, input.offset ?? 0)
      : idsPage
        ? Math.max(0, input.offset ?? 0)
        : scopeMode || idsOnly || layoutOnly ? 0 : (input.offset ?? 0);

    const searchGroups = input.query ? normalizedSearchGroups(input.query) : [];
    const searchExpression = input.query?.expression?.root ?? null;
    const filenamePrefixWhere = input.filenamePrefix
      ? buildCatalogFilenamePrefixWhere(input.filenamePrefix, hasSearchIndex)
      : null;
    const hasQuery = searchGroups.length > 0 || searchExpression !== null;
    const hasPositiveQuery = searchExpression
      ? expressionHasPositiveText(searchExpression)
      : hasPositiveSearchClause(searchGroups);
    // Serpent-verg.2 — lenient read: the trigram FTS path requires the FTS
    // tables to exist; older libraries fall back to the contextual substring
    // search instead of referencing a missing MATCH table.
    const expressionFtsCandidate = searchExpression
      ? buildCatalogExpressionFtsCandidate(searchExpression)
      : null;
    const useTrigramIndex = hasQuery && hasSearchIndex && hasSearchFts
      && (ftsCanNarrowSearchGroups(searchGroups) || expressionFtsCandidate !== null);
    const fts5Query = useTrigramIndex
      ? expressionFtsCandidate ?? buildCatalogFtsQuery(searchGroups)
      : null;
    const legacySearchWhere = hasQuery && searchGroups.length > 0
      ? buildContextualSearchWhere(searchGroups, !hasSearchIndex)
      : { sql: '', params: [] };
    const expressionSearchWhere = searchExpression
      ? buildCatalogExpressionWhere(searchExpression, { assetOnly: !hasSearchIndex, includeAiTags: hasAiAssetTags })
      : { sql: '', params: [] };
    const contextualSearchWhere = [legacySearchWhere.sql, expressionSearchWhere.sql].filter(Boolean).join(' AND ');
    const contextualSearchParams = [...legacySearchWhere.params, ...expressionSearchWhere.params];
    const { sql: filterWhere, params: filterParams } = this.buildFilterWhere(
      input.filters ?? [],
      {
        hasAiContent,
        hasAiAssetTags,
        hasNormalizedExtension,
        hasAssetCreatedAt: assetColumns.has('created_at'),
        hasRevisionModifiedAt: revisionColumns.has('modified_at'),
        hasRevisionArtifacts: artifactColumns.has('status') && artifactColumns.has('invalidated_at'),
      },
    );

    // A collection browse is a relational scope, not an asset-id list. Build
    // that scope once per SQL statement so the recursive tree walk and the
    // collection-position lookup are shared by COUNT, first-page, ids-only,
    // and layout queries. The old shape repeated the recursive CTE inside a
    // correlated ORDER BY subquery for every candidate asset, which made a
    // recursive collection disproportionately slower than an equivalent
    // folder browse on large libraries.
    const collectionScopeResult = input.scope?.kind === 'collection'
      ? buildCatalogCollectionScope(connection, {
          libraryId: openLibrary.summary.libraryId,
          collectionId: input.scope.collectionId,
          recursive: input.scope.recursive,
        })
      : null;
    if (collectionScopeResult?.status === 'missing') {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    const collectionScope = collectionScopeResult?.status === 'ready'
      ? collectionScopeResult.scope
      : null;

    // Collection CTE bindings precede WHERE bindings; relevance bindings are
    // appended after them in the data query.
    const { sql: orderBy, params: orderParams } = buildCatalogSortOrder({
      hasPositiveQuery,
      searchGroups: searchExpression
        ? [...searchGroups, ...catalogExpressionRankGroups(searchExpression)]
        : searchGroups,
      hasSearchIndex,
      sort: input.sort,
      revisionColumns,
      metadataColumns,
      artifactColumns,
      hasAiContent,
      sessionMode,
      collectionScoped: collectionScope !== null,
      trashScope: input.scope?.kind === 'trash',
    });

    // Keep the ordinary browse/count path narrow. These artifact joins used
    // to run for every browse and search request even though they are only
    // needed by technical filters or technical sorts. On a large library the
    // COUNT query and the data query therefore both scanned the artifact
    // table before the renderer even asked for thumbnail rows.
    const filterFields = new Set((input.filters ?? []).map((filter) => filter.field));
    const needsDurationMeta =
      filterFields.has('width') ||
      filterFields.has('height') ||
      filterFields.has('duration_ms') ||
      filterFields.has('long_edge') ||
      filterFields.has('aspect_ratio') ||
      input.sort?.field === 'duration' ||
      input.sort?.field === 'long_edge';
    const needsPaletteMeta =
      filterFields.has('color') || input.sort?.field === 'color';
    const needsTechnicalThumbnail =
      filterFields.has('width') ||
      filterFields.has('height') ||
      filterFields.has('long_edge') ||
      filterFields.has('aspect_ratio') ||
      input.sort?.field === 'long_edge';
    const durationMetaJoin = needsDurationMeta
      ? `LEFT JOIN revision_artifacts duration_meta
           ON duration_meta.revision_id = a.current_revision_id
          AND duration_meta.kind = 'extracted_metadata'
          ${artifactColumns.has('status') ? "AND duration_meta.status = 'ready'" : ''}
          AND duration_meta.invalidated_at IS NULL`
      : '';
    const paletteMetaJoin = needsPaletteMeta
      ? `LEFT JOIN revision_artifacts palette_meta
           ON palette_meta.revision_id = a.current_revision_id
          AND palette_meta.kind = 'extracted_palette'
          ${artifactColumns.has('status') ? "AND palette_meta.status = 'ready'" : ''}
          AND palette_meta.invalidated_at IS NULL`
      : '';
    const technicalThumbnailJoin = needsTechnicalThumbnail
      ? singleDisplayArtifactJoin(
          'technical_thumbnail',
          artifactColumns.has('status') ? "AND chosen.status = 'ready'" : '',
        )
      : '';
    const needsSearchIndex = searchGroups.length > 0
      || filenamePrefixWhere !== null
      || (searchExpression !== null && expressionUsesSearchIndex(searchExpression));
    const searchJoins = needsSearchIndex && hasSearchIndex
      ? `JOIN asset_search_index sc ON a.asset_id = sc.asset_id
         ${useTrigramIndex && hasSearchFts ? 'JOIN asset_search s ON sc.rowid = s.rowid' : ''}`
      : '';
    const hasLayoutDimensions =
      artifactColumns.has('width') && artifactColumns.has('height');
    const layoutArtifactJoins = layoutOnly && hasLayoutDimensions
      ? `LEFT JOIN revision_artifacts layout_metadata
           ON layout_metadata.revision_id = a.current_revision_id
          AND layout_metadata.kind = 'extracted_metadata'
          ${artifactColumns.has('status') ? "AND layout_metadata.status = 'ready'" : ''}
          AND layout_metadata.invalidated_at IS NULL
         ${singleDisplayArtifactJoin(
            'layout_preview',
            artifactColumns.has('status') ? "AND chosen.status = 'ready'" : '',
            hasNormalizedExtension,
          )}`
      : '';
    const collectionScopeJoin = collectionScope?.join ?? '';
    const dataFrom = `FROM assets a
         ${collectionScopeJoin}
         LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
         LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
         ${durationMetaJoin}
         ${paletteMetaJoin}
         ${technicalThumbnailJoin}
         ${layoutArtifactJoins}
         ${searchJoins}`;
    // COUNT only retains joins referenced by the WHERE clause. Revisions are
    // display-only, while metadata is needed only for rating/favourite/URL
    // filters; this makes the sidebar count materially cheaper than the data
    // page without changing the result set.
    const needsMetadataForFilter =
      filterFields.has('rating') ||
      filterFields.has('favorite') ||
      filterFields.has('source_url') ||
      (input.filters ?? []).some(
        (filter) =>
          filter.field === 'format' &&
          formatFilterHasSpriteToken(filter.values),
      );
    const needsModifiedDate = (input.filters ?? []).some(
      (filter) => filter.field === 'asset_date' && filter.dateField === 'modified_at',
    );
    const countFrom = `FROM assets a
         ${collectionScopeJoin}
         ${needsModifiedDate ? 'LEFT JOIN revisions r ON r.revision_id = a.current_revision_id' : ''}
         ${needsMetadataForFilter ? 'LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id' : ''}
         ${durationMetaJoin}
         ${paletteMetaJoin}
         ${technicalThumbnailJoin}
         ${searchJoins}`;

    // WHERE clause.
    const whereParts: string[] = [];
    const allParams: unknown[] = [];

    if (hasQuery) {
      if (useTrigramIndex) {
        whereParts.push('asset_search MATCH ?');
        allParams.push(fts5Query!);
      }
      whereParts.push(contextualSearchWhere);
      allParams.push(...contextualSearchParams);
    }

    if (filenamePrefixWhere) {
      whereParts.push(filenamePrefixWhere.sql);
      allParams.push(...filenamePrefixWhere.params);
    }

    const sessionPageAssetIds = sessionMode
      ? [...new Set(sessionPrefixIdsOnly
          ? sessionAssetIds.slice(0, limit)
          : sessionAssetIds.slice(offset, offset + limit))]
      : undefined;
    if (sessionMode) {
      const pageAssetIds = sessionPageAssetIds!;
      whereParts.push(
        pageAssetIds.length === 0
          ? '1 = 0'
          : `a.asset_id IN (${pageAssetIds.map(() => '?').join(',')})`,
      );
      allParams.push(...pageAssetIds);
    } else {
      whereParts.push(...buildCatalogAssetVisibilityPredicates({
        scopeKind: input.scope?.kind === 'trash' ? 'trash' : 'all',
        showIgnored: input.showIgnored === true,
        showMissingLinked: this.showMissingLinkedFiles,
        explicitIgnoreSql: hasAnyPathIgnores
          ? this.explicitIgnoreSql(connection, 'a', input.showIgnored === true)
          : '1 = 1',
        hasLinkedIgnoredAssets: hasIgnoreTable,
        hasSequenceFrames,
      }));

      if (input.selectedIds) {
        whereParts.push('a.asset_id IN (SELECT value FROM json_each(?))');
        allParams.push(JSON.stringify(input.selectedIds));
      }
      if (filterWhere.length > 0) {
        whereParts.push(filterWhere);
        allParams.push(...filterParams);
      }

    if (input.scope?.kind === 'folder') {
      const folderScope = buildCatalogFolderScopeClause(connection, {
        libraryId: openLibrary.summary.libraryId,
        scope: input.scope,
      });
      if (folderScope.status === 'missing') {
        throw new LibraryServiceError('FOLDER_NOT_FOUND');
      }
      whereParts.push(folderScope.sql);
      allParams.push(...folderScope.params);
    }
    }

    const whereClause =
      whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

    // Columns for data query. Display/derived columns are whitelisted per
    // table (Serpent-verg.2): missing columns on older libraries are omitted
    // here and filled with degraded defaults on the result rows.
    const dataColumns = [
      'a.asset_id',
      'a.location_kind',
      'a.managed_folder_id',
      'a.linked_folder_id',
      'a.relative_file_path',
      "CASE WHEN r.revision_id IS NULL THEN 'corrupt:' || a.asset_id ELSE a.current_revision_id END AS current_revision_id",
      "CASE WHEN r.revision_id IS NULL THEN 'missing' ELSE a.availability END AS availability",
      'a.deleted_at',
      ...(revisionColumns.has('byte_size')
        ? ['COALESCE(r.byte_size, 0) AS byte_size']
        : ['0 AS byte_size']),
      ...(revisionColumns.has('modified_at')
        ? ["COALESCE(r.modified_at, '1970-01-01T00:00:00.000Z') AS modified_at"]
        : ["'1970-01-01T00:00:00.000Z' AS modified_at"]),
      ...(metadataColumns.has('rating') ? ['COALESCE(m.rating, 0) AS rating'] : []),
      ...(metadataColumns.has('favorite') ? ['COALESCE(m.favorite, 0) AS favorite'] : []),
      ...(metadataColumns.has('sprite_sheet') ? ['m.sprite_sheet AS sprite_sheet'] : []),
      ...qualify('a', assetColumns, ['trashed_from_relative_path', 'trashed_from_tombstone_id']),
      ...(useTrigramIndex && hasSearchFts
        ? ["snippet(asset_search, -1, '<b>', '</b>', '...', 32) AS snippet_text"]
        : []),
    ].join(',\n');

    const usesPureNaturalNameSort =
      !input.selectedIds && !sessionMode
      && !useTrigramIndex
      && (
        input.sort?.field === 'name'
        || (
          input.sort == null
          && !hasPositiveQuery
          && collectionScope === null
          && input.scope?.kind !== 'trash'
        )
      );
    const usesBroadOrderFence =
      needsDurationMeta
      || needsPaletteMeta
      || needsTechnicalThumbnail
      || (needsSearchIndex && hasSearchIndex);
    const hasBroadChangeSequenceTable =
      !readCacheActive && hasTable(connection, 'library_change_sequence');
    const orderFenceBrowseSeq = !usesBroadOrderFence
      ? this.effectiveBrowseCacheFence(openLibrary)
      : undefined;
    const orderFenceSeq = orderFenceBrowseSeq
      ?? (usesBroadOrderFence && hasBroadChangeSequenceTable
          ? this.getChangeSequence(input.libraryId)
          : undefined);

    if (usesPureNaturalNameSort && cachedBrowseAssetIds === undefined && orderFenceSeq !== undefined) {
      const nameDirection: 'asc' | 'desc' = input.sort?.order === 'desc' ? 'desc' : 'asc';
      const orderCache = (openLibrary.catalogOrderCache ??= new CatalogOrderCache());
      const scopeOrderKey = JSON.stringify([
        usesBroadOrderFence ? 'broad' : 'browse',
        nameDirection,
        collectionScope?.queryPrefix ?? '',
        collectionScope?.params ?? [],
        countFrom,
        whereClause,
        allParams,
      ]);
      let orderedIds = orderCache.getOrderedAssetIds(scopeOrderKey, orderFenceSeq);
      if (orderedIds === undefined) {
        const minimalSql = `${collectionScope?.queryPrefix ?? ''}SELECT a.asset_id, a.relative_file_path ${countFrom} ${whereClause}`;
        const minimalRows = connection
          .prepare(minimalSql)
          .all(...(collectionScope?.params ?? []), ...allParams) as MinimalPathRow[];
        orderedIds = orderCache.sortMinimalPathRowsByName(minimalRows, nameDirection);
        const seqAfter = !usesBroadOrderFence
          ? this.effectiveBrowseCacheFence(openLibrary)
          : (hasBroadChangeSequenceTable ? this.getChangeSequence(input.libraryId) : undefined);
        if (seqAfter === orderFenceSeq) {
          orderCache.setOrderedAssetIds(scopeOrderKey, orderFenceSeq, orderedIds);
          if (defaultBrowseIndexRequest && orderFenceBrowseSeq !== undefined) {
            openLibrary.browseIndexCache = {
              browseChangeSequence: orderFenceBrowseSeq,
              assetIds: orderedIds as string[],
            };
          }
        }
      }
      cachedBrowseAssetIds = orderedIds as string[];
      if (orderFenceBrowseSeq !== undefined) {
        openLibrary.lastResolvedOrderedIds = {
          sequence: orderFenceBrowseSeq,
          assetIds: orderedIds,
        };
      }
    } else if (
      cachedBrowseAssetIds !== undefined
      && browseIndexSequenceBefore !== undefined
    ) {
      openLibrary.lastResolvedOrderedIds = {
        sequence: browseIndexSequenceBefore,
        assetIds: cachedBrowseAssetIds,
      };
    }

    if (idsOnly && cachedBrowseAssetIds !== undefined) {
      return {
        items: [],
        total: cachedBrowseAssetIds.length,
        offset,
        assetIds: cachedBrowseAssetIds.slice(offset, offset + limit),
      };
    }

    // Total count query.
    const total = sessionMode
      ? sessionAssetIds.length
      : cachedBrowseAssetIds !== undefined
      ? cachedBrowseAssetIds.length
      : (() => {
          const countSql = `${collectionScope?.queryPrefix ?? ''}SELECT COUNT(*) AS total ${countFrom} ${whereClause}`;
          const countRow = connection
            .prepare(countSql)
            .get(...(collectionScope?.params ?? []), ...allParams) as {
            total: number;
          };
          return countRow.total;
        })();

    // Data query. ids-only mode (Serpent-ws4k) fetches just the stable id
    // column so select-all/invert can cover the whole scope without shipping
    // AssetSummary rows over three process hops.
    const layoutColumns = hasLayoutDimensions
      ? `a.asset_id,
         a.current_revision_id AS layout_revision_id,
         a.availability AS layout_availability,
         a.deleted_at AS layout_deleted_at,
         a.relative_file_path,
         r.byte_size AS layout_byte_size,
         r.modified_at AS layout_modified_at,
         m.rating AS layout_rating,
         CASE
           WHEN layout_metadata.width > 0 AND layout_metadata.height > 0 THEN layout_metadata.width
           ELSE layout_preview.width
         END AS layout_width,
         CASE
           WHEN layout_metadata.width > 0 AND layout_metadata.height > 0 THEN layout_metadata.height
           ELSE layout_preview.height
         END AS layout_height,
         layout_preview.artifact_id AS layout_preview_artifact_id`
      : `a.asset_id, a.current_revision_id AS layout_revision_id, a.availability AS layout_availability, a.deleted_at AS layout_deleted_at, a.relative_file_path, r.byte_size AS layout_byte_size, r.modified_at AS layout_modified_at, m.rating AS layout_rating, NULL AS layout_width, NULL AS layout_height, NULL AS layout_preview_artifact_id`;
    const dataColumnsForFetch = idsOnly
      ? 'a.asset_id'
      : layoutOnly
        ? layoutColumns
        : dataColumns;

    const canCacheFullLayout =
      layoutOnly
      && !sessionMode
      && offset === 0
      && !openLibrary.networkMetadataCache?.readThrough.readCacheActive
      && hasTable(connection, 'library_change_sequence');
    const layoutChangeSequence = canCacheFullLayout
      ? this.getChangeSequence(input.libraryId)
      : undefined;
    const layoutBrowseSequence = canCacheFullLayout
      ? (this.tryGetBrowseChangeSequence(openLibrary) ?? -1)
      : undefined;
    const layoutCacheKey = canCacheFullLayout
      ? JSON.stringify([
          input.sort ?? null,
          orderBy,
          orderParams,
          hasLayoutDimensions,
          collectionScope?.queryPrefix ?? '',
          collectionScope?.params ?? [],
          whereClause,
          allParams,
        ])
      : undefined;
    if (
      canCacheFullLayout
      && layoutCacheKey !== undefined
      && openLibrary.layoutIndexCache !== undefined
      && openLibrary.layoutIndexCache.key === layoutCacheKey
      && openLibrary.layoutIndexCache.changeSequence === layoutChangeSequence
      && openLibrary.layoutIndexCache.browseChangeSequence === layoutBrowseSequence
      && limit >= openLibrary.layoutIndexCache.total
    ) {
      return {
        items: [],
        total: openLibrary.layoutIndexCache.total,
        offset: 0,
        layout: openLibrary.layoutIndexCache.layout.slice(),
      };
    }

    // Never slice 100k IDs into an SQL IN (?, ?, ...) list when layoutOnly is true;
    // SQLite bind parameter limits cap IN clauses well below 100k.
    let cachedPageAssetIds = sessionMode || layoutOnly
      ? undefined
      : cachedBrowseAssetIds?.slice(offset, offset + limit);

    const canUseDeferredJoin =
      !sessionMode
      && !idsOnly
      && !layoutOnly
      && cachedPageAssetIds === undefined
      && !(useTrigramIndex && hasSearchFts);
    if (canUseDeferredJoin) {
      if (total === 0 || offset >= total) {
        cachedPageAssetIds = [];
      } else {
        const needsRevisionsInPhase1 = /\br\./.test(whereClause) || /\br\./.test(orderBy);
        const needsMetadataInPhase1 =
          needsMetadataForFilter || /\bm\./.test(whereClause) || /\bm\./.test(orderBy);
        const phase1From = `FROM assets a
             ${collectionScopeJoin}
             ${needsRevisionsInPhase1 ? 'LEFT JOIN revisions r ON r.revision_id = a.current_revision_id' : ''}
             ${needsMetadataInPhase1 ? 'LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id' : ''}
             ${durationMetaJoin}
             ${paletteMetaJoin}
             ${technicalThumbnailJoin}
             ${searchJoins}`;
        const phase1Sql = `${collectionScope?.queryPrefix ?? ''}SELECT a.asset_id ${phase1From} ${whereClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
        const phase1Rows = connection
          .prepare(phase1Sql)
          .all(
            ...(collectionScope?.params ?? []),
            ...allParams,
            ...orderParams,
            limit,
            offset,
          ) as Array<{ asset_id: string }>;
        cachedPageAssetIds = phase1Rows.map((row) => row.asset_id);
      }
    }

    const hydrateByPkOnly =
      cachedPageAssetIds !== undefined
      && !layoutOnly
      && !(useTrigramIndex && hasSearchFts);
    const cachedPageWhereClause = cachedPageAssetIds === undefined
      ? whereClause
      : cachedPageAssetIds.length === 0
        ? ''
        : hydrateByPkOnly
          ? `WHERE a.asset_id IN (${cachedPageAssetIds.map(() => '?').join(',')})`
          : `${whereClause}${whereClause.length > 0 ? ' AND ' : 'WHERE '}a.asset_id IN (${cachedPageAssetIds.map(() => '?').join(',')})`;
    const dataFromForHydrate = hydrateByPkOnly
      ? `FROM assets a
         LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
         LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id`
      : dataFrom;
    const skipSqlSortForFullLayout =
      layoutOnly
      && !sessionMode
      && cachedBrowseAssetIds !== undefined
      && offset === 0
      && limit >= cachedBrowseAssetIds.length;
    const dataSql = skipSqlSortForFullLayout
      ? `${collectionScope?.queryPrefix ?? ''}SELECT ${dataColumnsForFetch} ${dataFrom} ${whereClause}`
      : cachedPageAssetIds === undefined
        ? `${collectionScope?.queryPrefix ?? ''}SELECT ${dataColumnsForFetch} ${dataFrom} ${whereClause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
        : cachedPageAssetIds.length === 0
          ? ''
          : `${hydrateByPkOnly ? '' : (collectionScope?.queryPrefix ?? '')}SELECT ${dataColumnsForFetch} ${dataFromForHydrate} ${cachedPageWhereClause}`;
    let rows = dataSql === ''
      ? []
      : connection
        .prepare(dataSql)
        .all(
          ...(hydrateByPkOnly ? [] : [...(collectionScope?.params ?? []), ...allParams]),
          ...(cachedPageAssetIds ?? []),
          ...(cachedPageAssetIds === undefined && !skipSqlSortForFullLayout
            ? [
                ...orderParams,
                sessionMode ? Math.min(limit, Math.max(0, sessionPageAssetIds!.length)) : limit,
                sessionMode ? 0 : offset,
              ]
            : []),
        ) as Array<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
        managed_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string;
        availability: 'available' | 'missing';
        byte_size: number;
        modified_at: string;
        rating: number;
        favorite: number;
        sprite_sheet?: string | null;
        deleted_at?: string | null;
        trashed_from_relative_path?: string | null;
        trashed_from_tombstone_id?: string | null;
        snippet_text?: string;
        layout_width?: number | null;
        layout_height?: number | null;
        layout_preview_artifact_id?: string | null;
        layout_revision_id?: string | null;
        layout_byte_size?: number | null;
        layout_availability?: 'available' | 'missing' | null;
        layout_deleted_at?: string | null;
      layout_modified_at?: string | null;
      layout_rating?: number | null;
      }>;

    const orderedPageAssetIds = sessionMode
      ? sessionPageAssetIds
      : skipSqlSortForFullLayout
        ? cachedBrowseAssetIds
        : cachedPageAssetIds;
    if (orderedPageAssetIds !== undefined && rows.length > 1) {
      const rowById = new Map(rows.map((row) => [row.asset_id, row] as const));
      rows = orderedPageAssetIds.flatMap((assetId) => {
        const row = rowById.get(assetId);
        return row === undefined ? [] : [row];
      });
    }

    if (idsOnly) {
      return {
        items: [],
        total: sessionPrefixIdsOnly ? rows.length : total,
        offset,
        assetIds: rows.map((row) => row.asset_id),
      };
    }

    if (layoutOnly) {
      // Serpent-4bdd26: per-row conditional spreads allocate a throwaway
      // object each; direct assignment measured ~2x faster over 20k rows.
      const layout = new Array<object>(rows.length);
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const mediaType = LibraryServiceState.toSummaryMediaType(
          LibraryServiceState.detectMediaType(row.relative_file_path),
        );
        layout[index] = catalogBrowseLayoutEntryFromRow(row, mediaType);
      }
      if (defaultBrowseIndexRequest) {
        const browseIndexSequenceAfter = this.getBrowseChangeSequence(input.libraryId);
        // layoutOnly is capped at BROWSE_SCOPE_MAX_ASSETS. Only memoize it as
        // a reusable ordered index when it covers the complete visible scope;
        // otherwise a library above the cap would report the truncated length
        // as its total and deep pages beyond the cap would disappear.
        if (browseIndexSequenceAfter === browseIndexSequenceBefore && rows.length === total) {
          openLibrary.browseIndexCache = {
            browseChangeSequence: browseIndexSequenceAfter,
            assetIds: rows.map((row) => row.asset_id),
          };
        } else {
          // A concurrent writer changed the scope while the full layout was
          // being read. Do not turn a mixed snapshot into a reusable index.
          openLibrary.browseIndexCache = undefined;
        }
      }
      const typedLayout = layout as BrowseLayoutEntry[];
      if (
        canCacheFullLayout
        && layoutCacheKey !== undefined
        && layoutChangeSequence !== undefined
        && layoutBrowseSequence !== undefined
        && typedLayout.length === total
      ) {
        const changeSeqAfter = this.getChangeSequence(input.libraryId);
        const browseSeqAfter = this.tryGetBrowseChangeSequence(openLibrary) ?? -1;
        if (changeSeqAfter === layoutChangeSequence && browseSeqAfter === layoutBrowseSequence) {
          openLibrary.layoutIndexCache = {
            key: layoutCacheKey,
            changeSequence: changeSeqAfter,
            browseChangeSequence: browseSeqAfter,
            total,
            layout: typedLayout,
          };
        }
      }
      return {
        items: [],
        total,
        offset: 0,
        layout: typedLayout,
      };
    }

    // Serpent-verg.2 — fill degraded defaults for whitelisted columns that
    // an older library does not have (0031 §1.1); defaults come from the
    // shared registry.
    const degradedFill: Record<string, unknown> = {
      ...degradedDefaults('assets', missingColumns(connection, 'assets', ['trashed_from_relative_path', 'trashed_from_tombstone_id'])),
      ...degradedDefaults('revisions', missingColumns(connection, 'revisions', ['byte_size', 'modified_at'])),
      ...degradedDefaults('asset_metadata', missingColumns(connection, 'asset_metadata', ['rating', 'favorite', 'sprite_sheet'])),
    };

    const artifactMap = this.thumbnailArtifactMap(
      input.libraryId,
      rows.map((row) => row.asset_id),
    );
    const items = this.withImageSequenceSummaries(
      openLibrary,
      rows
        .map((row) => ({ ...degradedFill, ...row }) as typeof row)
        .map((row) => {
      const artifact = artifactMap.get(row.asset_id);
      const detectedMediaType = LibraryServiceState.detectMediaType(row.relative_file_path);
      return this.assetSummaryFromRow({
        ...row,
        thumbnail_status: artifact?.status ?? null,
        thumbnail_artifact_id: artifact?.artifactId ?? null,
        has_custom_cover: artifact?.hasCustomCover ?? false,
        is_live_photo: artifact?.isLivePhoto ?? false,
        artifact_width: artifact?.width ?? null,
        artifact_height: artifact?.height ?? null,
        artifact_duration_ms: artifact?.durationMs ?? null,
        media_type: LibraryServiceState.toSummaryMediaType(detectedMediaType),
      });
    }));

    const snippets: Array<{ assetId: string; text: string }> | undefined =
      useTrigramIndex
        ? rows
            .filter((r) => r.snippet_text && r.snippet_text.length > 0)
            .map((r) => ({ assetId: r.asset_id, text: r.snippet_text! }))
        : undefined;

    return { items, total, offset, snippets };
    };
    try {
      return runSearchAttempt();
    } catch (error) {
      if (openLibrary.readOnly || !isFtsVirtualTableCorruptionError(error)) {
        throw error;
      }
      this.diagnose('search-assets.fts-self-heal', error, { libraryId: input.libraryId });
      rebuildFtsAssetSearchInPlace(openLibrary.writeConnection);
      openLibrary.networkMetadataCache?.readThrough.invalidateReadConnection();
      return runSearchAttempt();
    }
  },

  // ── Smart Collections (v6) ──────────────────────────────────────────

    createSmartCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    name: string;
    queryDefinitionJson: string;
  }): SmartCollectionSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const trimmed = input.name.trim();
    if (trimmed.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');

    // Serpent-era: create may start as a draft with empty `{}` query; the
    // settings dialog attaches a meaningful condition afterwards. Updates that
    // change the query still assert via updateSmartCollection.
    const definition = this.parseSmartCollectionDefinition(
      input.queryDefinitionJson,
      'INVALID_SMART_COLLECTION_QUERY',
    );

    const collectionId = randomUUID();
    const now = new Date().toISOString();

    try {
      openLibrary.connection
        .prepare(
          `INSERT INTO smart_collections
             (collection_id, library_id, name, query_definition_json, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          collectionId,
          openLibrary.summary.libraryId,
          trimmed,
          input.queryDefinitionJson,
          now,
          now,
        );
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

    return {
      collectionId,
      name: trimmed,
      queryDefinition: input.queryDefinitionJson,
      position: 0,
      assetCount: this.countSmartCollectionMatches(input.libraryId, definition),
      // Single-row return must match listSmartCollections.
      appearance: null,
    };
  },

  listSmartCollections(this: LibraryServiceHost, libraryId: string): SmartCollectionSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // smart_collections table degrade to an empty list; whitelisted columns
    // fill with defaults.
    const connection = openLibrary.connection;
    if (!hasTable(connection, 'smart_collections')) return [];
    const present = selectColumns(connection, 'smart_collections', [
      'collection_id',
      'name',
      'query_definition_json',
      'position',
      'appearance_glyph_kind',
      'appearance_glyph_value',
      'appearance_color_id',
    ]);
    if (present.length === 0) return [];
    const orderBy = present.includes('position') && present.includes('name')
      ? 'ORDER BY position, name'
      : present.includes('name')
        ? 'ORDER BY name'
        : '';
    const rows = connection
      .prepare(
        `SELECT ${present.join(', ')}
           FROM smart_collections
          WHERE library_id = ?
          ${orderBy}`,
      )
      .all(openLibrary.summary.libraryId) as Array<{
        collection_id?: string;
        name?: string;
        query_definition_json?: string;
        position?: number;
        appearance_glyph_kind?: string | null;
        appearance_glyph_value?: string | null;
        appearance_color_id?: string | null;
      }>;
    // Batch counts inside one list call so the renderer avoids N+1 execute RPCs (CU-M6).
    return rows.map((row) => {
      let assetCount: number;
      try {
        const definition = this.parseSmartCollectionDefinition(
          row.query_definition_json ?? '{}',
          'LIBRARY_CORRUPT',
        );
        assetCount = this.countSmartCollectionMatches(libraryId, definition);
      } catch {
        assetCount = 0;
      }
      return {
        collectionId: row.collection_id ?? '',
        name: row.name ?? '',
        queryDefinition: row.query_definition_json ?? '',
        position: row.position ?? 0,
        assetCount,
        appearance: sanitizeEntityAppearance({
          glyphKind: row.appearance_glyph_kind,
          glyphValue: row.appearance_glyph_value,
          colorId: row.appearance_color_id,
        }),
      };
    });
  },

  updateSmartCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    name?: string;
    queryDefinitionJson?: string;
    position?: number;
  }): SmartCollectionSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const existing = openLibrary.connection
      .prepare(
        'SELECT collection_id, name, query_definition_json, position, appearance_glyph_kind, appearance_glyph_value, appearance_color_id FROM smart_collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId) as {
        collection_id: string;
        name: string;
        query_definition_json: string;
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
    const newQueryDefinitionJson =
      input.queryDefinitionJson ?? existing.query_definition_json;
    const newPosition = input.position ?? existing.position;

    // Validate queryDefinitionJson if provided (CU-M5: require search/filter).
    let definition: SmartCollectionQueryDefinition | null = null;
    if (input.queryDefinitionJson !== undefined) {
      definition = this.parseSmartCollectionDefinition(
        input.queryDefinitionJson,
        'INVALID_SMART_COLLECTION_QUERY',
      );
      this.assertMeaningfulSmartCollectionDefinition(definition);
    }

    try {
      openLibrary.connection
        .prepare(
          `UPDATE smart_collections
              SET name = ?, query_definition_json = ?, position = ?, updated_at = ?
            WHERE collection_id = ?`,
        )
        .run(newName, newQueryDefinitionJson, newPosition, now, input.collectionId);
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

    let assetCount: number;
    try {
      const counted =
        definition ??
        this.parseSmartCollectionDefinition(
          newQueryDefinitionJson,
          'LIBRARY_CORRUPT',
        );
      assetCount = this.countSmartCollectionMatches(input.libraryId, counted);
    } catch {
      assetCount = 0;
    }

    return {
      collectionId: input.collectionId,
      name: newName,
      queryDefinition: newQueryDefinitionJson,
      position: newPosition,
      assetCount,
      appearance: sanitizeEntityAppearance({
        glyphKind: existing.appearance_glyph_kind,
        glyphValue: existing.appearance_glyph_value,
        colorId: existing.appearance_color_id,
      }),
    };
  },

  deleteSmartCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
  }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const existing = openLibrary.connection
      .prepare(
        'SELECT collection_id FROM smart_collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId);
    if (!existing) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    openLibrary.connection
      .prepare('DELETE FROM smart_collections WHERE collection_id = ?')
      .run(input.collectionId);
    return input.collectionId;
  },

  executeSmartCollection(this: LibraryServiceHost, input: {
    libraryId: string;
    collectionId: string;
    limit?: number;
    offset?: number;
    scopeMode?: boolean | null;
    idsOnly?: boolean | null;
    layoutOnly?: boolean | null;
    filenamePrefix?: string;
  }): { items: AssetSummary[]; total: number; offset: number; assetIds?: string[]; layout?: BrowseLayoutEntry[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const sc = openLibrary.connection
      .prepare(
        'SELECT collection_id, query_definition_json FROM smart_collections WHERE collection_id = ? AND library_id = ?',
      )
      .get(input.collectionId, openLibrary.summary.libraryId) as {
        collection_id: string;
        query_definition_json: string;
      } | undefined;
    if (!sc) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const definition = this.parseSmartCollectionDefinition(sc.query_definition_json, 'LIBRARY_CORRUPT');

    return this.searchAssets({
      libraryId: input.libraryId,
      query: definition.search ?? null,
      filters: definition.filters ?? null,
      sort: definition.sort ?? null,
      scopeMode: input.scopeMode ?? false,
      idsOnly: input.idsOnly ?? false,
      layoutOnly: input.layoutOnly ?? false,
      filenamePrefix: input.filenamePrefix,
      limit: input.scopeMode ? null : (input.limit ?? 50),
      offset: input.scopeMode ? 0 : (input.offset ?? 0),
    });
  },

  parseSmartCollectionDefinition(this: LibraryServiceHost, 
    value: string,
    errorCode: 'INVALID_SMART_COLLECTION_QUERY' | 'LIBRARY_CORRUPT',
  ): SmartCollectionQueryDefinition {
    if (value.length > 65_536) throw new LibraryServiceError(errorCode);
    try {
      return smartCollectionQueryDefinitionSchema.parse(JSON.parse(value));
    } catch {
      throw new LibraryServiceError(errorCode);
    }
  },

  assertMeaningfulSmartCollectionDefinition(this: LibraryServiceHost, 
    definition: SmartCollectionQueryDefinition,
  ): void {
    if (!hasMeaningfulSmartCollectionCondition(definition)) {
      throw new LibraryServiceError('INVALID_SMART_COLLECTION_QUERY');
    }
  },

  /** Count-only search (limit 0) for sidebar badges without fetching rows. */
    countSmartCollectionMatches(this: LibraryServiceHost, 
    libraryId: string,
    definition: SmartCollectionQueryDefinition,
  ): number {
    return this.searchAssets({
      libraryId,
      query: definition.search ?? null,
      filters: definition.filters ?? null,
      sort: null,
      limit: 0,
      offset: 0,
    }).total;
  },

  // ── Trash & Relink (v7) ───────────────────────────────────────────

    knownRecoveryFilePath(this: LibraryServiceHost, 
    rootPath: string,
    relativeFilePath: string,
  ): string | undefined {
    let normalized: string;
    try {
      normalized = normalizeRelativeAssetPath(relativeFilePath);
    } catch {
      return undefined;
    }
    const root = path.resolve(rootPath);
    const target = path.resolve(root, ...normalized.split('/'));
    const relation = path.relative(root, target);
    if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
      return undefined;
    }
    let cursor = root;
    const components = relation.split(path.sep).filter(Boolean);
    for (const [index, component] of components.entries()) {
      cursor = path.join(cursor, component);
      try {
        const entry = lstatSync(cursor);
        if (entry.isSymbolicLink()) return undefined;
        if (index === components.length - 1) {
          return entry.isFile() ? cursor : undefined;
        }
        if (!entry.isDirectory()) return undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  },

  probeMissingAssetRecovery(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): MissingAssetRecoveryProbe {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT a.location_kind, a.linked_folder_id, a.relative_file_path,
                a.current_revision_id, a.availability, a.deleted_at,
                r.revision_id AS revision_row_id, r.byte_size,
                r.content_fingerprint
           FROM assets a
           LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.asset_id = ?`,
      )
      .get(input.assetId) as {
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
        revision_row_id: string | null;
        byte_size: number | null;
        content_fingerprint: string | null;
      } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if ((row.availability !== 'missing' && row.revision_row_id !== null) || row.deleted_at !== null) {
      return {
        status: 'not-missing',
        candidateKind: null,
        contentVerified: false,
        checkedLocations: 0,
      };
    }

    const candidates: Array<{
      kind: 'managed-source' | 'trash' | 'linked-source';
      path: string;
      allowUnverifiedRecovery: boolean;
    }> = [];
    if (row.location_kind === 'managed') {
      try {
        const destination = this.portableDiskDestination(
          openLibrary,
          row.relative_file_path,
        );
        if (destination) {
          const sourcePath = path.join(
            this.assetsPath(openLibrary),
            ...destination.actualRelativePath.split('/'),
          );
          candidates.push({
            kind: 'managed-source',
            path: sourcePath,
            // A dangling revision is repaired from the source on the next
            // refresh; there is no historical fingerprint to compare yet.
            allowUnverifiedRecovery: row.revision_row_id === null,
          });
        }
      } catch {
        // A malformed or ambiguous managed path is not an automatic match.
      }
      candidates.push({
        kind: 'trash',
        path: this.trashPath(
          openLibrary,
          input.assetId,
          path.posix.basename(row.relative_file_path),
        ),
        allowUnverifiedRecovery: false,
      });
    } else if (row.linked_folder_id) {
      const linkedFolder = openLibrary.connection
        .prepare('SELECT absolute_root_path FROM linked_folders WHERE folder_id = ?')
        .get(row.linked_folder_id) as { absolute_root_path: string } | undefined;
      if (linkedFolder && realDirectoryExists(linkedFolder.absolute_root_path)) {
        const sourcePath = this.knownRecoveryFilePath(
          linkedFolder.absolute_root_path,
          row.relative_file_path,
        );
        if (sourcePath) {
          candidates.push({
            kind: 'linked-source',
            path: sourcePath,
            allowUnverifiedRecovery: row.revision_row_id === null,
          });
        }
      }
    }

    let unverifiedCandidateKind: 'managed-source' | 'trash' | 'linked-source' | null = null;
    let checkedLocations = 0;
    for (const candidate of candidates) {
      checkedLocations += 1;
      if (!realFileExists(candidate.path)) continue;
      if (row.content_fingerprint) {
        try {
          if (this.computeContentFingerprint(candidate.path) === row.content_fingerprint) {
            return {
              status: 'recoverable',
              candidateKind: candidate.kind,
              contentVerified: true,
              checkedLocations,
            };
          }
        } catch {
          // Treat an unreadable candidate as unavailable and continue probing.
        }
        continue;
      }
      unverifiedCandidateKind ??= candidate.kind;
      if (candidate.allowUnverifiedRecovery) {
        return {
          status: 'recoverable',
          candidateKind: candidate.kind,
          contentVerified: false,
          checkedLocations,
        };
      }
    }
    return {
      status: 'needs-location',
      candidateKind: unverifiedCandidateKind,
      contentVerified: false,
      checkedLocations,
    };
  },

  trashPath(this: LibraryServiceHost, openLibrary: OpenLibrary, assetId: string, filename: string): string {
    return path.join(openLibrary.summary.libraryPath, '.serpent', 'trash', assetId, filename);
  },

  assertNotInManagedSpace(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    absolutePath: string,
  ): void {
    const assetsPath = this.assetsPath(openLibrary);
    const relation = path.relative(assetsPath, absolutePath);
    if (relation === '' || (!relation.startsWith(`..${path.sep}`) && !path.isAbsolute(relation))) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'NAME_NOT_SUPPORTED',
      });
    }
  },

  assertNoSymlinkEscape(this: LibraryServiceHost, absolutePath: string): void {
    const filePath = absolutePath;
    try {
      const lstat = lstatSync(filePath);
      if (lstat.isSymbolicLink()) throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
      });
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      if (isMissingPathError(error)) return;
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    const directory = path.dirname(absolutePath);
    try {
      const resolved = realpathSync(directory);
      const dirName = path.basename(directory);
      let current = resolved;
      for (const component of dirName.split(path.sep).filter(Boolean)) {
        current = path.join(current, component);
        try {
          if (lstatSync(current).isSymbolicLink()) {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            });
          }
        } catch (error) {
          if (error instanceof LibraryServiceError) throw error;
          if (isMissingPathError(error)) break;
          throw error;
        }
      }
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
  },

  placeManagedRelinkFile(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    sourcePath: string,
    destinationRelativePath: string,
  ): {
    destinationPath: string;
    operationPath: string;
    placedIdentity: ManagedRelinkPlacementIdentity;
    stat: Stats;
  } {
    const destinationPath = this.folderPath(openLibrary, destinationRelativePath);
    if (existsSync(destinationPath)) {
      throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
    }

    let sourceStat: BigIntStats;
    try {
      sourceStat = lstatSync(sourcePath, { bigint: true });
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: sourceStat.isSymbolicLink()
          ? 'SYMBOLIC_LINK_NOT_ALLOWED'
          : 'UNSUPPORTED_FILE_ENTRY',
      });
    }

    const operationPath = path.join(
      openLibrary.summary.libraryPath,
      '.serpent',
      'operations',
      `relink-${randomUUID()}`,
    );
    const stagedPath = path.join(operationPath, 'replacement');
    let stagedIdentity: ManagedRelinkPlacementIdentity;
    try {
      mkdirSync(operationPath, { recursive: true });
      this.copySourceSnapshot({
        byteSize: Number(sourceStat.size),
        destinationRelativePath,
        sourcePath,
        sourceSnapshot: sourceSnapshot(sourceStat),
      }, stagedPath);
      stagedIdentity = this.managedRelinkPlacementIdentity(stagedPath);
      this.failAt('crash-relink-before-manifest-write');
      this.writeManagedRelinkPlacementManifest(operationPath, {
        version: 3,
        kind: 'managed-relink-placement',
        phase: 'staged',
        destinationRelativePath,
        stagedIdentity,
      });
      this.failAt('crash-relink-after-manifest-before-placement');
    } catch (error) {
      if (error instanceof SimulatedCrashError) throw error;
      rmSync(operationPath, { force: true, recursive: true });
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    let placed = false;
    try {
      mkdirSync(path.dirname(destinationPath), { recursive: true });
      // Re-validate after creating a missing original directory hierarchy so a
      // symlink introduced between validation and placement cannot escape Assets/.
      if (this.folderPath(openLibrary, destinationRelativePath) !== destinationPath) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      if (existsSync(destinationPath)) {
        throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
      }
      renameSync(stagedPath, destinationPath);
      placed = true;
      this.failAt('crash-relink-after-placement-before-manifest-update');
      const placedIdentity = this.managedRelinkPlacementIdentity(destinationPath);
      this.writeDurableRelinkJournalFile(operationPath, 'placed.json', {
        version: 1,
        kind: 'managed-relink-placement-complete',
        placedIdentity,
      } satisfies ManagedRelinkPlacedMarkerV1);
      return {
        destinationPath,
        operationPath,
        placedIdentity,
        stat: statSync(destinationPath),
      };
    } catch (error) {
      if (error instanceof SimulatedCrashError) throw error;
      if (placed) {
        // No durable placed marker means ownership is ambiguous. A concurrent
        // writer may already have replaced or modified the path, so preserve it.
        this.diagnose('asset.relink.placement-marker-failed', error, {
          destinationPath,
        });
      }
      rmSync(operationPath, { force: true, recursive: true });
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  managedRelinkPlacementIdentity(this: LibraryServiceHost, filePath: string): ManagedRelinkPlacementIdentity {
    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
    const descriptor = openSync(filePath, flags);
    try {
      const before = fstatSync(descriptor, { bigint: true });
      const pathEntry = lstatSync(filePath, { bigint: true });
      if (
        !before.isFile() || !pathEntry.isFile() || pathEntry.isSymbolicLink() ||
        !sameSourceSnapshot(sourceSnapshot(before), sourceSnapshot(pathEntry))
      ) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', {
          reason: pathEntry.isSymbolicLink() ? 'SYMBOLIC_LINK_NOT_ALLOWED' : 'SOURCE_CHANGED',
        });
      }
      const sha256 = sha256DescriptorSync(descriptor);
      const after = fstatSync(descriptor, { bigint: true });
      if (!sameSourceSnapshot(sourceSnapshot(before), sourceSnapshot(after))) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: 'SOURCE_CHANGED' });
      }
      return {
        ctimeNs: String(after.ctimeNs),
        dev: String(after.dev),
        ino: String(after.ino),
        mtimeNs: String(after.mtimeNs),
        sha256,
        size: String(after.size),
      };
    } finally {
      closeSync(descriptor);
    }
  },

  writeManagedRelinkPlacementManifest(this: LibraryServiceHost, 
    operationPath: string,
    manifest: ManagedRelinkPlacementManifestV3,
  ): void {
    this.writeDurableRelinkJournalFile(operationPath, 'manifest.json', manifest);
  },

  writeDurableRelinkJournalFile(this: LibraryServiceHost, 
    operationPath: string,
    filename: 'manifest.json' | 'placed.json',
    value: ManagedRelinkPlacementManifestV3 | ManagedRelinkPlacedMarkerV1,
  ): void {
    const finalPath = path.join(operationPath, filename);
    const temporaryPath = path.join(operationPath, `${filename}.tmp`);
    const payload = Buffer.from(JSON.stringify(value), 'utf8');
    let descriptor: number | undefined;
    try {
      descriptor = openSync(
        temporaryPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        0o600,
      );
      let written = 0;
      while (written < payload.length) {
        written += writeSync(descriptor, payload, written, payload.length - written);
      }
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      // Both journal records are immutable and created exactly once. Renaming
      // onto an absent path avoids platform-specific replace semantics.
      renameSync(temporaryPath, finalPath);

      // Directory fsync makes both the manifest rename and the newly-created
      // relink operation directory durable on filesystems that support it.
      // Windows does not provide a portable directory fsync through Node.
      if (process.platform !== 'win32') {
        for (const directoryPath of [operationPath, path.dirname(operationPath)]) {
          let directoryDescriptor: number | undefined;
          try {
            directoryDescriptor = openSync(directoryPath, constants.O_RDONLY);
            fsyncSync(directoryDescriptor);
          } finally {
            if (directoryDescriptor !== undefined) closeSync(directoryDescriptor);
          }
        }
      }
    } catch (error) {
      if (descriptor !== undefined) closeSync(descriptor);
      rmSync(temporaryPath, { force: true });
      throw error;
    }
  },

  cleanupManagedRelinkPlacement(this: LibraryServiceHost, 
    placement: {
      destinationPath: string;
      operationPath: string;
      placedIdentity: ManagedRelinkPlacementIdentity;
    },
    removeDestination: boolean,
  ): void {
    let preserveOperation = false;
    if (removeDestination) {
      try {
        const removal = this.quarantineManagedRelinkPlacementForRemoval(
          placement.destinationPath,
          placement.operationPath,
          placement.placedIdentity,
        );
        preserveOperation = removal.preserveOperation;
        if (!removal.owned) {
          this.diagnose(
            'asset.relink.rollback-file-mismatch',
            new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: 'SOURCE_CHANGED' }),
            { destinationPath: placement.destinationPath },
          );
        }
      } catch (error) {
        this.diagnose('asset.relink.rollback-file', error, {
          destinationPath: placement.destinationPath,
        });
      }
    }
    if (preserveOperation) return;
    try {
      rmSync(placement.operationPath, { force: true, recursive: true });
    } catch (error) {
      this.diagnose('asset.relink.cleanup-operation', error, {
        operationPath: placement.operationPath,
      });
    }
  },

  recoverOrphanRelinkPlacement(this: LibraryServiceHost, openLibrary: OpenLibrary, operationPath: string): boolean {
    const manifestPath = path.join(operationPath, 'manifest.json');
    if (!existsSync(manifestPath)) return false;
    let destinationRelativePath: string;
    let placedIdentity: ManagedRelinkPlacementIdentity | undefined;
    let manifestVersion: 1 | 2 | 3;
    let phase: 'legacy' | 'staged' | 'placed' = 'legacy';
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
      if (
        typeof parsed !== 'object' || parsed === null ||
        typeof (parsed as { destinationRelativePath?: unknown }).destinationRelativePath !== 'string'
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const version = (parsed as { version?: unknown }).version;
      if (version !== 1 && version !== 2 && version !== 3) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      manifestVersion = version;
      const rawPath = (parsed as { destinationRelativePath: string }).destinationRelativePath;
      destinationRelativePath = normalizeRelativeAssetPath(rawPath);
      if (destinationRelativePath !== rawPath) throw new LibraryServiceError('LIBRARY_CORRUPT');
      if (version === 3) {
        const candidate = parsed as {
          kind?: unknown;
          phase?: unknown;
          stagedIdentity?: unknown;
        };
        if (
          candidate.kind !== 'managed-relink-placement' ||
          candidate.phase !== 'staged' ||
          !this.isManagedRelinkPlacementIdentity(candidate.stagedIdentity)
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        phase = 'staged';
      }
    } catch (error) {
      // A malformed/partially-written relink manifest can never authorize a
      // destination deletion. Preserve all files and discard only the isolated
      // operation directory so one bad journal cannot prevent the library opening.
      this.diagnose('asset.relink.recovery-manifest-invalid', error, {
        libraryId: openLibrary.summary.libraryId,
        operationPath,
      });
      rmSync(operationPath, { force: true, recursive: true });
      return true;
    }

    if (manifestVersion === 3) {
      const placedMarkerPath = path.join(operationPath, 'placed.json');
      if (existsSync(placedMarkerPath)) {
        try {
          const marker = JSON.parse(readFileSync(placedMarkerPath, 'utf8')) as {
            kind?: unknown;
            placedIdentity?: unknown;
            version?: unknown;
          };
          if (
            marker.version !== 1 ||
            marker.kind !== 'managed-relink-placement-complete' ||
            !this.isManagedRelinkPlacementIdentity(marker.placedIdentity)
          ) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          placedIdentity = marker.placedIdentity;
          phase = 'placed';
        } catch (error) {
          // A missing or malformed completion marker means the rename cannot be
          // proven. Keep phase=staged so the destination is preserved.
          this.diagnose('asset.relink.recovery-marker-invalid', error, {
            libraryId: openLibrary.summary.libraryId,
            destinationRelativePath,
          });
        }
      }
    }

    const destinationPath = this.folderPath(openLibrary, destinationRelativePath);
    const destinationExists = existsSync(destinationPath);
    let ownsDestination = false;
    if (destinationExists && manifestVersion === 3 && phase === 'placed' && placedIdentity) {
      try {
        ownsDestination = this.matchesManagedRelinkPlacementIdentity(
          destinationPath,
          placedIdentity,
        );
      } catch (error) {
        this.diagnose('asset.relink.recovery-file-mismatch', error, {
          libraryId: openLibrary.summary.libraryId,
          destinationRelativePath,
        });
      }
      if (!ownsDestination) {
        this.diagnose(
          'asset.relink.recovery-file-mismatch',
          new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: 'SOURCE_CHANGED' }),
          { libraryId: openLibrary.summary.libraryId, destinationRelativePath },
        );
      }
    } else if (destinationExists) {
      // v1/v2 journals and v3 staged journals do not carry durable post-rename
      // ownership. They may be leftovers from the historical rename->v2 crash
      // window, or another writer may have created the path. Preserve the file.
      this.diagnose(
        'asset.relink.recovery-ownership-unknown',
        new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: 'SOURCE_CHANGED' }),
        {
          libraryId: openLibrary.summary.libraryId,
          destinationRelativePath,
          manifestVersion,
          phase,
        },
      );
    }

    const asset = openLibrary.connection
      .prepare(
        `SELECT availability FROM assets
          WHERE location_kind = 'managed' AND path_identity = ? AND deleted_at IS NULL`,
      )
      .get(portablePathIdentity(destinationRelativePath)) as { availability: 'available' | 'missing' } | undefined;
    const databaseCommitted = asset?.availability === 'available';
    let preserveOperation = false;
    if (destinationExists && ownsDestination && !databaseCommitted) {
      const removal = this.quarantineManagedRelinkPlacementForRemoval(
        destinationPath,
        operationPath,
        placedIdentity!,
      );
      ownsDestination = removal.owned;
      preserveOperation = removal.preserveOperation;
    }
    if (!preserveOperation) rmSync(operationPath, { force: true, recursive: true });
    if (destinationExists && !ownsDestination) {
      openLibrary.preservedRelinkPathIdentities.add(
        portablePathIdentity(destinationRelativePath),
      );
    }
    this.diagnose(
      databaseCommitted
        ? 'asset.relink.recovered-committed-placement'
        : ownsDestination
          ? 'asset.relink.recovered-orphan-placement'
          : 'asset.relink.recovered-preserved-placement',
      new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: 'IO_ERROR' }),
      { libraryId: openLibrary.summary.libraryId, destinationRelativePath },
    );
    return true;
  },

  isManagedRelinkPlacementIdentity(this: LibraryServiceHost, 
    value: unknown,
  ): value is ManagedRelinkPlacementIdentity {
    if (typeof value !== 'object' || value === null) return false;
    const identity = value as Partial<Record<keyof ManagedRelinkPlacementIdentity, unknown>>;
    const decimal = /^\d+$/;
    return (
      typeof identity.ctimeNs === 'string' && decimal.test(identity.ctimeNs) &&
      typeof identity.dev === 'string' && decimal.test(identity.dev) &&
      typeof identity.ino === 'string' && decimal.test(identity.ino) &&
      typeof identity.mtimeNs === 'string' && decimal.test(identity.mtimeNs) &&
      typeof identity.size === 'string' && decimal.test(identity.size) &&
      typeof identity.sha256 === 'string' && /^[a-f0-9]{64}$/.test(identity.sha256)
    );
  },

  matchesManagedRelinkPlacementIdentity(this: LibraryServiceHost, 
    destinationPath: string,
    expected: ManagedRelinkPlacementIdentity,
  ): boolean {
    // Some network/removable filesystems report inode or device as zero. In that
    // case identity is ambiguous, so recovery must preserve rather than delete.
    if (expected.dev === '0' || expected.ino === '0') return false;
    const current = this.managedRelinkPlacementIdentity(destinationPath);
    return (
      current.ctimeNs === expected.ctimeNs &&
      current.dev === expected.dev &&
      current.ino === expected.ino &&
      current.mtimeNs === expected.mtimeNs &&
      current.size === expected.size &&
      current.sha256 === expected.sha256
    );
  },

  quarantineManagedRelinkPlacementForRemoval(this: LibraryServiceHost, 
    destinationPath: string,
    operationPath: string,
    expected: ManagedRelinkPlacementIdentity,
  ): { owned: boolean; preserveOperation: boolean } {
    if (!this.matchesManagedRelinkPlacementIdentity(destinationPath, expected)) {
      return { owned: false, preserveOperation: false };
    }

    const candidatePath = path.join(operationPath, 'rollback-candidate');
    try {
      renameSync(destinationPath, candidatePath);
    } catch {
      // The path changed after verification or could not be moved. It remains in
      // place, so preserving it and cleaning the journal is safe.
      return { owned: false, preserveOperation: false };
    }

    const candidateOwned = (() => {
      try {
        const candidate = this.managedRelinkPlacementIdentity(candidatePath);
        // Moving into quarantine changes ctime on several filesystems. The stable
        // inode/device plus size, mtime and content hash prove this is the same
        // verified file; any path replacement races produce a different inode.
        return (
          candidate.dev === expected.dev &&
          candidate.ino === expected.ino &&
          candidate.mtimeNs === expected.mtimeNs &&
          candidate.size === expected.size &&
          candidate.sha256 === expected.sha256
        );
      } catch {
        return false;
      }
    })();
    if (candidateOwned) return { owned: true, preserveOperation: false };

    // A writer won the verification->rename race. Restore the moved file when
    // possible. If the original path was claimed again, retain the entire
    // operation under .serpent/recovered so neither file is overwritten.
    if (!existsSync(destinationPath)) {
      try {
        renameSync(candidatePath, destinationPath);
        return { owned: false, preserveOperation: false };
      } catch {
        // Fall through to preserving the operation directory.
      }
    }
    const recoveredRoot = path.join(path.dirname(path.dirname(operationPath)), 'recovered');
    try {
      mkdirSync(recoveredRoot, { recursive: true });
      renameSync(operationPath, path.join(recoveredRoot, path.basename(operationPath)));
    } catch {
      // Leave the operation directory in place. The caller must not remove it.
    }
    return { owned: false, preserveOperation: true };
  },
};
