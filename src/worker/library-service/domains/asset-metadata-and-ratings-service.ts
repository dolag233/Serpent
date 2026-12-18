import { type DatabaseConnection, LibraryServiceError, type MediaExecutionContext, type OpenLibrary, type SharpInstance } from '../infra/domain-models-and-errors';
import { colorSpaceInfoFromName } from '../../image-color-space';
import { LibraryServiceState } from '../service-core';
import { columnsFor, hasTable, selectColumns } from '../../lenient-columns';
import { type AssetMetadataResult, type AssetSummary, type ExtractedMetadataResult, type ExtractedVideoMetadata, extractedVideoMetadataSchema, parseStoredSpriteSheet, type SpriteSheetMetadata, spriteSheetMetadataSchema } from '../../../shared/asset-types';
import { emptyModelMaterialsConfig, emptyResolvedModelMaterialsConfig, MODEL_TEXTURE_SLOTS, type ModelMaterialSlotOverride, type ModelMaterialSlotPatch, type ModelMaterialsConfig, modelMaterialsConfigSchema, parseStoredModelMaterials, type ResolvedModelMaterialSlot, type ResolvedModelMaterialsConfig, type ResolvedModelTexture } from '../../../shared/model-materials';
import { fontMetadataToExtractedFields } from '../../font-file-metadata';
import { modelMetadataToExtractedFields, readModelFileMetadata } from '../../model-file-metadata';
import { existsSync, readFileSync } from 'node:fs';
import { assetAuthorSchema, sourcePageUrlSchema } from '../../../shared/protocol/requests';
import { extractAuthorFromExif } from '../../author-from-exif';
import { buildFileName, buildFolderPath, buildMetadataText, buildSearchDescription, embeddedMetadataFromSearchText } from '../infra/database-migrations';
import { isFtsVirtualTableCorruptionError, rebuildFtsAssetSearchInPlace } from '../infra/database-self-heal';
import { normalizeSearchText } from '../../search-query';
import path from 'node:path';
import { imageMimeForExtension, videoMimeForExtension } from '../../../shared/media-formats';
import { requireSharp } from '../infra/media-and-url-utils';
import { throwIfMediaExecutionAborted } from '../infra/process-and-fs-runtime';
import { buildGifExtractedMetadata } from '../../gif-metadata';
import type { TagOperationSkip } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';

export interface AssetMetadataPublic {
  setAssetColorSpaceOverride(input: {
    libraryId: string;
    assetId: string;
    colorSpace: string | null;
  }): { assetId: string; colorSpaceOverride: string | null };
  getAssetMetadata(input: { libraryId: string; assetId: string }): AssetMetadataResult;
  getExtractedMetadata(input: {
    libraryId: string;
    assetId: string;
  }): ExtractedMetadataResult;
  getExtractedMetadataMany(input: {
    libraryId: string;
    assetIds: string[];
  }): ExtractedMetadataResult[];
  setAssetMetadata(input: {
    libraryId: string;
    assetId: string;
    expectedVersion: number;
    description?: string;
    rating?: number;
    favorite?: boolean;
    palette?: string[];
    sourcePageUrl?: string;
    author?: string;
    spriteSheet?: SpriteSheetMetadata | null;
  }): AssetMetadataResult;
  setAssetsMetadata(input: {
    libraryId: string;
    items: Array<{
      assetId: string;
      expectedVersion: number;
      description?: string;
      rating?: number;
      favorite?: boolean;
      palette?: string[];
      sourcePageUrl?: string;
      author?: string;
    }>;
  }): AssetMetadataResult[];
  backfillAssetMetadata(libraryId: string): { backfilledCount: number };
  setAssetsRating(input: {
    libraryId: string;
    assetIds: string[];
    rating: number;
  }): { updatedCount: number; skipped: TagOperationSkip[] };
  resolveAssetFilePath(libraryId: string, assetId: string): {
    filePath: string;
    mime: string;
    isVideo: boolean;
  };
  isAnimatedGifAsset(libraryId: string, assetId: string, resolvedFilePath?: string): Promise<boolean>;
  listTagNames(libraryId: string): string[];
  listTagNamesForAiPrompt(libraryId: string, folderId: string | null | undefined, limit?: number): string[];
  hasHumanDescription(libraryId: string, assetId: string): boolean;
  getAssetManagedFolderId(libraryId: string, assetId: string): string | null;
  getAssetDisplayName(libraryId: string, assetId: string): string;
  getPluginMediaProviderAsset(libraryId: string, assetId: string): Pick<AssetSummary, 'assetId' | 'displayName' | 'relativeFilePath' | 'currentRevisionId'> | undefined;
  getModelMaterials(input: { libraryId: string; assetId: string }): ResolvedModelMaterialsConfig;
  setModelMaterial(input: {
    libraryId: string;
    assetId: string;
    materialName: string;
    patch: ModelMaterialSlotPatch;
    regenerateThumbnail?: boolean;
  }): ResolvedModelMaterialsConfig;
  resetModelMaterials(input: {
    libraryId: string;
    assetId: string;
    materialName?: string;
    regenerateThumbnail?: boolean;
  }): ResolvedModelMaterialsConfig;
}

export interface AssetMetadataInternal {
  fetchAssetTags(connection: DatabaseConnection, assetId: string): Array<{ id: string; name: string; source: 'user' | 'ai' }>;
  backfillAuthorFromExif(openLibrary: OpenLibrary, assetId: string, absoluteFilePath: string): Promise<void>;
  syncAssetSearchContent(connection: DatabaseConnection, assetId: string, embeddedMetadataText?: string, embeddedMetadataRevisionId?: string): void;
  probeGifMetadataForContactSheet(openLibrary: OpenLibrary, revisionId: string, assetPath: string, execution: MediaExecutionContext): Promise<{ durationMs: number; width: number; height: number } | null>;
}

export const assetMetadataDomain: AssetMetadataPublic & AssetMetadataInternal & ThisType<LibraryServiceHost> = {
  setAssetColorSpaceOverride(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    colorSpace: string | null;
  }): { assetId: string; colorSpaceOverride: string | null } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const asset = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(input.assetId) as { current_revision_id: string | null } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');

    const normalized = input.colorSpace?.trim() || null;
    if (normalized && !colorSpaceInfoFromName(normalized, 'metadata')) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const now = new Date().toISOString();
    if (normalized) {
      openLibrary.connection.prepare(
        `INSERT INTO asset_color_space_overrides(asset_id, color_space, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET color_space = excluded.color_space,
           updated_at = excluded.updated_at`,
      ).run(input.assetId, normalized, now);
    } else {
      openLibrary.connection
        .prepare('DELETE FROM asset_color_space_overrides WHERE asset_id = ?')
        .run(input.assetId);
    }

    const isImage = LibraryServiceState.detectMediaType(this.resolveAssetPath(input.libraryId, input.assetId)) === 'image';
    if (asset.current_revision_id && isImage) {
      openLibrary.connection.prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE revision_id = ?
            AND kind = 'thumbnail'
            AND invalidated_at IS NULL`,
      ).run(now, asset.current_revision_id);
      this.imageColorSpaceByRevision.delete(asset.current_revision_id);
    }
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: input.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'client',
      nativeDragPathsChanged: true,
    });
    return { assetId: input.assetId, colorSpaceOverride: normalized };
  },

  getAssetMetadata(this: LibraryServiceHost, input: { libraryId: string; assetId: string }): AssetMetadataResult {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    // Serpent-verg.2 — lenient read (0031 §1): libraries predating
    // asset_metadata (or missing individual metadata columns) degrade to the
    // empty-metadata shape instead of failing.
    const connection = openLibrary.connection;
    const present = hasTable(connection, 'asset_metadata')
      ? selectColumns(connection, 'asset_metadata', [
          'asset_id',
          'description',
          'rating',
          'favorite',
          'palette',
          'source_page_url',
          'author',
          'sprite_sheet',
          'entity_version',
          'updated_at',
        ])
      : [];
    const row = present.length === 0
      ? undefined
      : connection
          .prepare(
            `SELECT ${present.join(', ')}
               FROM asset_metadata
              WHERE asset_id = ?`,
          )
          .get(input.assetId) as {
            asset_id?: string;
            description?: string | null;
            rating?: number;
            favorite?: number;
            palette?: string | null;
            source_page_url?: string | null;
            author?: string | null;
            sprite_sheet?: string | null;
            entity_version?: number;
            updated_at?: string;
          } | undefined;

    if (!row) {
      return {
        assetId: input.assetId,
        description: null,
        rating: 0,
        favorite: false,
        palette: null,
        ...this.resolvedPaletteFields(openLibrary, input.assetId),
        sourcePageUrl: null,
        author: null,
        spriteSheet: null,
        tags: this.fetchAssetTags(openLibrary.connection, input.assetId),
        entityVersion: 0,
        updatedAt: new Date(0).toISOString(),
      };
    }

    return {
      assetId: row.asset_id ?? input.assetId,
      description: row.description ?? null,
      rating: row.rating ?? 0,
      favorite: row.favorite !== undefined && row.favorite !== 0,
      palette: row.palette ?? null,
      ...this.resolvedPaletteFields(openLibrary, input.assetId),
      sourcePageUrl: row.source_page_url ?? null,
      author: row.author ?? null,
      spriteSheet: parseStoredSpriteSheet(row.sprite_sheet),
      entityVersion: row.entity_version ?? 0,
      updatedAt: row.updated_at ?? new Date(0).toISOString(),
      tags: this.fetchAssetTags(openLibrary.connection, input.assetId),
    };
  },

  /**
   * Read the current `extracted_metadata` artifact JSON for an asset.
   * Pending / missing / failed return a safe status with null metadata
   * so Inspector can show an empty tech line without throwing (REQ-VIEW-003).
   */
    getExtractedMetadataMany(this: LibraryServiceHost, input: {
      libraryId: string;
      assetIds: string[];
    }): ExtractedMetadataResult[] {
      this.requireOpenLibrary(input.libraryId);
      const uniqueIds = [...new Set(input.assetIds)];
      return uniqueIds.map((assetId) => this.getExtractedMetadata({ libraryId: input.libraryId, assetId }));
    },

    getExtractedMetadata(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): ExtractedMetadataResult {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    // Serpent-485aeb: fonts have no `extracted_metadata` artifact — the facts
    // live in the font file's own `name`/`head`/`OS-2`/`maxp` tables, so they
    // are read on demand (a header parse, not a full decode).
    const absolutePath = this.resolveAssetPath(input.libraryId, input.assetId);
    if (LibraryServiceState.detectMediaType(absolutePath) === 'font') {
      const fontMetadata = this.readAssetFontMetadata(absolutePath);
      if (!fontMetadata) {
        return {
          assetId: input.assetId,
          status: 'failed',
          metadata: null,
          metadataCompleteness: 'complete',
          errorCode: 'FONT_METADATA_UNREADABLE',
        };
      }
      // Run the partial font facts through the shared schema so the result has
      // exactly the same shape as every other extracted-metadata payload.
      const parsedFont = extractedVideoMetadataSchema.safeParse(
        fontMetadataToExtractedFields(fontMetadata),
      );
      return {
        assetId: input.assetId,
        status: parsedFont.success ? 'ready' : 'failed',
        metadata: parsedFont.success ? parsedFont.data : null,
        metadataCompleteness: 'complete',
        errorCode: parsedFont.success ? null : 'EXTRACTED_METADATA_INVALID',
      };
    }

    if (LibraryServiceState.detectMediaType(absolutePath) === 'model') {
      const convertedGlbArtifact = this.getCurrentArtifact(
        input.libraryId,
        input.assetId,
        'model_glb',
      );
      const convertedGlbPath =
        convertedGlbArtifact && convertedGlbArtifact.status === 'ready'
          ? this.getArtifactAbsolutePath(
              input.libraryId,
              convertedGlbArtifact.artifactId,
            )
          : null;
      const modelMetadata = readModelFileMetadata(absolutePath, {
        convertedGlbPath,
      });
      if (!modelMetadata) {
        return {
          assetId: input.assetId,
          status: 'missing',
          metadata: null,
          metadataCompleteness: 'complete',
          errorCode: null,
        };
      }
      const parsedModel = extractedVideoMetadataSchema.safeParse(
        modelMetadataToExtractedFields(modelMetadata),
      );
      return {
        assetId: input.assetId,
        status: parsedModel.success ? 'ready' : 'failed',
        metadata: parsedModel.success ? parsedModel.data : null,
        metadataCompleteness: 'complete',
        errorCode: parsedModel.success ? null : 'EXTRACTED_METADATA_INVALID',
      };
    }

    const artifact = this.getCurrentArtifact(
      input.libraryId,
      input.assetId,
      'extracted_metadata',
    );
    if (!artifact) {
      return {
        assetId: input.assetId,
        status: 'missing',
        metadata: null,
        metadataCompleteness: 'complete',
        errorCode: null,
      };
    }

    const status =
      artifact.status === 'ready'
        ? 'ready'
        : artifact.status === 'failed'
          ? 'failed'
          : 'pending';

    if (status !== 'ready') {
      return {
        assetId: input.assetId,
        status,
        metadata: null,
        metadataCompleteness: 'complete',
        errorCode: artifact.errorCode,
      };
    }

    try {
      const absPath = this.getArtifactAbsolutePath(
        input.libraryId,
        artifact.artifactId,
      );
      const raw = JSON.parse(readFileSync(absPath, 'utf-8')) as unknown;
      const parsed = extractedVideoMetadataSchema.safeParse(raw);
      if (!parsed.success) {
        return {
          assetId: input.assetId,
          status: 'failed',
          metadata: null,
          metadataCompleteness: 'complete',
          errorCode: 'EXTRACTED_METADATA_INVALID',
        };
      }
      return {
        assetId: input.assetId,
        status: 'ready',
        metadata: parsed.data as ExtractedVideoMetadata,
        metadataCompleteness: artifact.generatorVersion.startsWith('image-header@')
          ? 'header-only'
          : 'complete',
        errorCode: null,
      };
    } catch {
      return {
        assetId: input.assetId,
        status: 'failed',
        metadata: null,
        metadataCompleteness: 'complete',
        errorCode: 'EXTRACTED_METADATA_UNREADABLE',
      };
    }
  },

  /** Return tags assigned to an asset from both human and AI sources. */
    fetchAssetTags(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    assetId: string,
  ): Array<{ id: string; name: string; source: 'user' | 'ai' }> {
    const rows = connection
      .prepare(
        `WITH assigned_tags AS (
           SELECT t.tag_id, t.name, 1 AS is_user
             FROM tags t
             JOIN human_asset_tags hat ON hat.tag_id = t.tag_id
            WHERE hat.asset_id = ?
           UNION ALL
           SELECT t.tag_id, t.name, 0 AS is_user
             FROM tags t
             JOIN ai_asset_tags aat ON aat.tag_id = t.tag_id
            WHERE aat.asset_id = ?
         )
         SELECT tag_id, name,
                CASE WHEN MAX(is_user) = 1 THEN 'user' ELSE 'ai' END AS source
           FROM assigned_tags
          GROUP BY tag_id, name
          ORDER BY name COLLATE NOCASE`,
      )
      .all(assetId, assetId) as Array<{
        tag_id: string;
        name: string;
        source: 'user' | 'ai';
      }>;
    return rows.map((r) => ({ id: r.tag_id, name: r.name, source: r.source }));
  },

  setAssetMetadata(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    expectedVersion: number;
    description?: string;
    rating?: number;
    favorite?: boolean;
    palette?: string[];
    sourcePageUrl?: string;
    author?: string;
    spriteSheet?: SpriteSheetMetadata | null;
  }): AssetMetadataResult {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);

    // Validate the asset exists.
    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    // Renderer validation is not a trust boundary. Direct Worker clients must
    // obey the same metadata contract and receive a metadata-specific error.
    if (
      input.description !== undefined && input.description.length > 10_000 ||
      input.rating !== undefined &&
        (!Number.isInteger(input.rating) || input.rating < 0 || input.rating > 5)
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    // Serpent-7pg: ignore palette writes; column retained for older libraries.
    if (input.palette !== undefined) {
      // no-op: manual palette entry removed from product surface
    }

    // Source-page URLs are either the exact empty-string clear operation or a
    // credential-free HTTP(S) URL.
    if (
      input.sourcePageUrl !== undefined &&
      !sourcePageUrlSchema.safeParse(input.sourcePageUrl).success
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    // Author mirrors sourcePageUrl's clear-with-empty-string contract, without
    // the URL-shape constraint (Serpent-7x0).
    if (
      input.author !== undefined &&
      !assetAuthorSchema.safeParse(input.author).success
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    if (
      input.spriteSheet !== undefined &&
      input.spriteSheet !== null &&
      !spriteSheetMetadataSchema.safeParse(input.spriteSheet).success
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const now = new Date().toISOString();

    // Read current state.
    const existing = openLibrary.connection
      .prepare(
        'SELECT entity_version, rating, favorite, description, palette, source_page_url, author, sprite_sheet, updated_at FROM asset_metadata WHERE asset_id = ?',
      )
      .get(input.assetId) as {
        entity_version: number;
        rating: number;
        favorite: number;
        description: string | null;
        palette: string | null;
        source_page_url: string | null;
        author: string | null;
        sprite_sheet: string | null;
        updated_at: string;
      } | undefined;

    if (existing) {
      // Row exists: optimistic lock update.
      const newDescription =
        input.description !== undefined
          ? (input.description.trim() === '' ? null : input.description.trim())
          : existing.description;
      const newRating = input.rating ?? existing.rating;
      const newFavorite = input.favorite !== undefined ? (input.favorite ? 1 : 0) : existing.favorite;
      const newPalette = existing.palette;
      const newSourcePageUrl =
        input.sourcePageUrl !== undefined
          ? (input.sourcePageUrl.trim() === '' ? null : input.sourcePageUrl.trim())
          : existing.source_page_url;
      const newAuthor =
        input.author !== undefined
          ? (input.author.trim() === '' ? null : input.author.trim())
          : existing.author;
      const newSpriteSheet =
        input.spriteSheet !== undefined
          ? (input.spriteSheet === null ? null : JSON.stringify(input.spriteSheet))
          : existing.sprite_sheet;

      const unchanged =
        newDescription === existing.description &&
        newRating === existing.rating &&
        newFavorite === existing.favorite &&
        newPalette === existing.palette &&
        newSourcePageUrl === existing.source_page_url &&
        newAuthor === existing.author &&
        newSpriteSheet === existing.sprite_sheet;
      if (unchanged) {
        // A repeated blur/click of the same inspector fields must not consume
        // another optimistic-lock version. A stale expectedVersion is still a
        // conflict, even when the payload happens to match the current row.
        if (existing.entity_version !== input.expectedVersion) {
          throw new LibraryServiceError('VERSION_CONFLICT', {
            currentEntityVersion: existing.entity_version,
          });
        }
        return {
          assetId: input.assetId,
          description: existing.description,
          rating: existing.rating,
          favorite: existing.favorite !== 0,
          palette: existing.palette,
          ...this.resolvedPaletteFields(openLibrary, input.assetId),
          sourcePageUrl: existing.source_page_url,
          author: existing.author,
          spriteSheet: parseStoredSpriteSheet(existing.sprite_sheet),
          tags: this.fetchAssetTags(openLibrary.connection, input.assetId),
          entityVersion: existing.entity_version,
          updatedAt: existing.updated_at,
        };
      }

      const result = openLibrary.connection
        .prepare(
          `UPDATE asset_metadata
              SET description = ?, rating = ?, favorite = ?,
                  palette = ?, source_page_url = ?, author = ?,
                  sprite_sheet = ?,
                  entity_version = entity_version + 1, updated_at = ?
            WHERE asset_id = ? AND entity_version = ?`,
        )
        .run(
          newDescription,
          newRating,
          newFavorite,
          newPalette,
          newSourcePageUrl,
          newAuthor,
          newSpriteSheet,
          now,
          input.assetId,
          input.expectedVersion,
        );

      if (result.changes === 0) {
        // Version mismatch: return conflict with current version.
        const current = openLibrary.connection
          .prepare('SELECT entity_version FROM asset_metadata WHERE asset_id = ?')
          .get(input.assetId) as { entity_version: number };
        throw new LibraryServiceError('VERSION_CONFLICT', {
          currentEntityVersion: current.entity_version,
        });
      }

      // Fetch back the updated row.
      const updated = openLibrary.connection
        .prepare(
          `SELECT asset_id, description, rating, favorite, palette,
                  source_page_url, author, sprite_sheet, entity_version, updated_at
             FROM asset_metadata WHERE asset_id = ?`,
        )
        .get(input.assetId) as {
          asset_id: string;
          description: string | null;
          rating: number;
          favorite: number;
          palette: string | null;
          source_page_url: string | null;
          author: string | null;
          sprite_sheet: string | null;
          entity_version: number;
          updated_at: string;
        };

      this.syncAssetSearchContent(openLibrary.connection, input.assetId);

      return {
        assetId: updated.asset_id,
        description: updated.description,
        rating: updated.rating,
        favorite: updated.favorite !== 0,
        palette: updated.palette,
        ...this.resolvedPaletteFields(openLibrary, input.assetId),
        sourcePageUrl: updated.source_page_url,
        author: updated.author,
        spriteSheet: parseStoredSpriteSheet(updated.sprite_sheet),
        tags: this.fetchAssetTags(openLibrary.connection, input.assetId),
        entityVersion: updated.entity_version,
        updatedAt: updated.updated_at,
      };
    }

    // No existing row: INSERT. expectedVersion must be 0 for a fresh row.
    if (input.expectedVersion !== 0) {
      throw new LibraryServiceError('VERSION_CONFLICT', { currentEntityVersion: 0 });
    }

    const newDescription =
      input.description !== undefined
        ? (input.description.trim() === '' ? null : input.description.trim())
        : null;
    const newRating = input.rating ?? 0;
    const newFavorite = input.favorite !== undefined && input.favorite ? 1 : 0;
    const newPalette = null;
    const newSourcePageUrl =
      input.sourcePageUrl !== undefined
        ? (input.sourcePageUrl.trim() === '' ? null : input.sourcePageUrl.trim())
        : null;
    const newAuthor =
      input.author !== undefined
        ? (input.author.trim() === '' ? null : input.author.trim())
        : null;
    const newSpriteSheet =
      input.spriteSheet !== undefined && input.spriteSheet !== null
        ? JSON.stringify(input.spriteSheet)
        : null;
    const newEntityVersion = 1;

    openLibrary.connection
      .prepare(
        `INSERT INTO asset_metadata
           (asset_id, description, rating, favorite, palette,
            source_page_url, author, sprite_sheet, entity_version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.assetId,
        newDescription,
        newRating,
        newFavorite,
        newPalette,
        newSourcePageUrl,
        newAuthor,
        newSpriteSheet,
        newEntityVersion,
        now,
      );
    this.syncAssetSearchContent(openLibrary.connection, input.assetId);

    this.emitClientAssetsChanged(input.libraryId, 1);
    return {
      assetId: input.assetId,
      description: newDescription,
      rating: newRating,
      favorite: newFavorite !== 0,
      palette: newPalette,
      ...this.resolvedPaletteFields(openLibrary, input.assetId),
      sourcePageUrl: newSourcePageUrl,
      author: newAuthor,
      spriteSheet: parseStoredSpriteSheet(newSpriteSheet),
      tags: this.fetchAssetTags(openLibrary.connection, input.assetId),
      entityVersion: newEntityVersion,
      updatedAt: now,
    };
  },

  /**
   * Apply optimistic-lock metadata updates as one bounded write. The whole
   * batch is atomic: a stale entity version or invalid asset rolls back every
   * item, so an agent never has to guess which subset was committed.
   */
    setAssetsMetadata(this: LibraryServiceHost, input: {
    libraryId: string;
    items: Array<{
      assetId: string;
      expectedVersion: number;
      description?: string;
      rating?: number;
      favorite?: boolean;
      palette?: string[];
      sourcePageUrl?: string;
      author?: string;
    }>;
  }): AssetMetadataResult[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.items.length === 0 || new Set(input.items.map((item) => item.assetId)).size !== input.items.length) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    // Keep the transaction boundary owned by runBoundedWrite. Calling the
    // single-item implementation here reuses all validation and version
    // conflict semantics without introducing a second mutation path.
    return input.items.map((item) => this.setAssetMetadata({
      libraryId: openLibrary.summary.libraryId,
      ...item,
    }));
  },

  backfillAssetMetadata(this: LibraryServiceHost, libraryId: string): { backfilledCount: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const now = new Date().toISOString();

    const result = openLibrary.connection
      .prepare(
        `INSERT OR IGNORE INTO asset_metadata
           (asset_id, description, rating, favorite, palette,
            source_page_url, author, entity_version, updated_at)
         SELECT asset_id, NULL, 0, 0, NULL, NULL, NULL, 1, ?
           FROM assets a
          WHERE NOT EXISTS (
            SELECT 1 FROM asset_metadata m WHERE m.asset_id = a.asset_id
          )`,
      )
      .run(now);

    return { backfilledCount: result.changes };
  },

  /**
   * Best-effort EXIF/IPTC/XMP author auto-extract (Serpent-7x0). Runs after
   * the first successful thumbnail decode for an image asset. Never
   * overwrites a non-empty author (user edits and prior extractions both
   * win), and — like {@link setAssetsRating} — does not touch entity_version
   * so it never invalidates a Renderer's in-flight optimistic-lock token.
   */
    async backfillAuthorFromExif(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    absoluteFilePath: string,
  ): Promise<void> {
    let author: string | null;
    try {
      author = await extractAuthorFromExif(absoluteFilePath);
    } catch (error) {
      this.diagnose('metadata.author-exif-extract', error, { assetId });
      return;
    }
    if (!author) return;

    const now = new Date().toISOString();
    openLibrary.connection
      .prepare(
        `INSERT INTO asset_metadata
           (asset_id, description, rating, favorite, palette,
            source_page_url, author, entity_version, updated_at)
         VALUES (?, NULL, 0, 0, NULL, NULL, ?, 1, ?)
         ON CONFLICT(asset_id) DO UPDATE SET author = excluded.author
           WHERE asset_metadata.author IS NULL OR asset_metadata.author = ''`,
      )
      .run(assetId, author, now);
    this.syncAssetSearchContent(openLibrary.connection, assetId);
  },

  /**
   * Batch rating write (REQ-MENU-007). Rating is last-write-wins: unlike
   * setAssetMetadata there is no optimistic version check, and only the
   * rating column is written — description, favorite, palette, source URL,
   * entity_version, and updated_at of existing rows are left untouched so a
   * batch rating never invalidates a renderer's cached expectedVersion or
   * overwrites concurrent field edits. Assets without a metadata row yet get
   * one with schema defaults plus the requested rating. Unknown asset ids
   * are skipped per-item, mirroring the batch tag operations.
   */
    setAssetsRating(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    rating: number;
  }): { updatedCount: number; skipped: TagOperationSkip[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    // Renderer validation is not a trust boundary. Direct Worker clients must
    // obey the same rating contract and receive a metadata-specific error.
    if (!Number.isInteger(input.rating) || input.rating < 0 || input.rating > 5) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const { eligibleAssetIds, skipped } = this.partitionKnownAssetIds(
      openLibrary.connection,
      input.assetIds,
    );
    if (eligibleAssetIds.length === 0) return { updatedCount: 0, skipped };

    const now = new Date().toISOString();
    const upsertStmt = openLibrary.connection.prepare(
      `INSERT INTO asset_metadata
         (asset_id, description, rating, favorite, palette,
          source_page_url, author, entity_version, updated_at)
       VALUES (?, NULL, ?, 0, NULL, NULL, NULL, 1, ?)
       ON CONFLICT(asset_id) DO UPDATE SET rating = excluded.rating`,
    );
    openLibrary.connection.transaction(() => {
      for (const assetId of eligibleAssetIds) {
        upsertStmt.run(assetId, input.rating, now);
      }
    })();
    // Rating is not part of the FTS content (see syncAssetSearchContent), so
    // no search-index sync is required here.
    this.emitClientAssetsChanged(input.libraryId, eligibleAssetIds.length);
    return { updatedCount: eligibleAssetIds.length, skipped };
  },

  // ── Smart Collections ────────────────────────────────────────────────

  // ── FTS5 Search Content Sync ───────────────────────────────────────

    syncAssetSearchContent(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    assetId: string,
    embeddedMetadataText?: string,
    embeddedMetadataRevisionId?: string,
  ): void {
    const asset = connection
      .prepare(
        `SELECT a.relative_file_path, a.availability, a.current_revision_id, r.byte_size,
                m.description,
                (SELECT GROUP_CONCAT(value, '\n')
                   FROM ai_content
                  WHERE asset_id = a.asset_id
                    AND field_name = 'description') AS ai_description,
                m.source_page_url, m.author
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
           LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
          WHERE a.asset_id = ?`,
      )
      .get(assetId) as {
        relative_file_path: string;
        availability: string;
        current_revision_id: string | null;
        byte_size: number;
        description: string | null;
        ai_description: string | null;
        source_page_url: string | null;
        author: string | null;
      } | undefined;
    if (!asset) return;

    const existingSearchRow = connection
      .prepare('SELECT metadata_text FROM asset_search_index WHERE asset_id = ?')
      .get(assetId) as { metadata_text: string | null } | undefined;
    const effectiveRevisionId = embeddedMetadataRevisionId ?? asset.current_revision_id;
    const retainedEmbeddedMetadata = embeddedMetadataText === undefined
      ? embeddedMetadataFromSearchText(existingSearchRow?.metadata_text, asset.current_revision_id)
      : embeddedMetadataText;

    const tagRow = connection
      .prepare(
        `SELECT GROUP_CONCAT(all_tags.tag_name, ' ') AS tags
           FROM (
             SELECT t.name AS tag_name
               FROM human_asset_tags hat
               JOIN tags t ON t.tag_id = hat.tag_id
              WHERE hat.asset_id = ?
              UNION
             SELECT t.name AS tag_name
               FROM ai_asset_tags aat
               JOIN tags t ON t.tag_id = aat.tag_id
              WHERE aat.asset_id = ?
           ) AS all_tags`,
      )
      .get(assetId, assetId) as { tags: string | null } | undefined;

    const upsertArgs = [
      assetId,
      normalizeSearchText(buildFileName(asset.relative_file_path)),
      normalizeSearchText(tagRow?.tags ?? ''),
      normalizeSearchText(buildSearchDescription(asset.description, asset.ai_description)),
      normalizeSearchText(asset.source_page_url ?? ''),
      normalizeSearchText(asset.author ?? ''),
      normalizeSearchText(buildFolderPath(asset.relative_file_path)),
      normalizeSearchText(
        buildMetadataText({
          availability: asset.availability,
          byteSize: asset.byte_size,
          relativeFilePath: asset.relative_file_path,
          revisionId: effectiveRevisionId,
          embeddedMetadataText: retainedEmbeddedMetadata,
        }),
      ),
    ] as const;
    const upsertSql = `INSERT INTO asset_search_index
           (asset_id, filename, tags, description, source_url, author, folder_path, metadata_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           filename = excluded.filename,
           tags = excluded.tags,
           description = excluded.description,
           source_url = excluded.source_url,
           author = excluded.author,
           folder_path = excluded.folder_path,
           metadata_text = excluded.metadata_text`;
    try {
      connection.prepare(upsertSql).run(...upsertArgs);
    } catch (error) {
      if (!isFtsVirtualTableCorruptionError(error)) throw error;
      this.diagnose('search-index.fts-self-heal', error, { assetId });
      rebuildFtsAssetSearchInPlace(connection);
      connection.prepare(upsertSql).run(...upsertArgs);
    }
  },

  // ── AI Analysis ────────────────────────────────────────────────────

  /** Return the absolute filesystem path, MIME type, and whether this is a video asset. */
    resolveAssetFilePath(this: LibraryServiceHost, libraryId: string, assetId: string): {
    filePath: string;
    mime: string;
    isVideo: boolean;
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);

    const asset = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.location_kind, a.linked_folder_id,
                a.managed_folder_id, a.relative_file_path
           FROM assets a
          WHERE a.asset_id = ?
            AND a.deleted_at IS NULL`,
      )
      .get(assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        managed_folder_id: string | null;
        relative_file_path: string;
    } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (this.isExplicitlyIgnored(
      openLibrary,
      asset.location_kind,
      asset.linked_folder_id,
      asset.relative_file_path,
      'asset',
    )) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }

    let filePath: string;
    if (asset.location_kind === 'managed') {
      filePath = this.folderPath(openLibrary, asset.relative_file_path);
    } else {
      filePath = this.linkedAssetPath(
        openLibrary,
        asset.linked_folder_id,
        asset.relative_file_path,
      );
    }

    const ext = path.extname(asset.relative_file_path).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
      '.ogg': 'audio/ogg',
      '.oga': 'audio/ogg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.opus': 'audio/ogg',
    };
    const mime = imageMimeForExtension(ext)
      ?? videoMimeForExtension(ext)
      ?? mimeMap[ext]
      ?? 'application/octet-stream';
    const isVideo = mime.startsWith('video/');

    return { filePath, mime, isVideo };
  },

  /**
   * Returns true only for multi-frame animated GIFs; single-frame static GIFs
   * analyze as regular still images instead of expanding into a contact sheet.
   */
    async isAnimatedGifAsset(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    resolvedFilePath?: string,
  ): Promise<boolean> {
    const targetPath = resolvedFilePath ?? this.resolveAssetPath(libraryId, assetId);
    if (!targetPath.toLowerCase().endsWith('.gif')) {
      return false;
    }

    const metadataArtifact = this.getCurrentArtifact(libraryId, assetId, 'extracted_metadata');
    if (metadataArtifact?.status === 'ready') {
      try {
        const parsed = JSON.parse(
          readFileSync(this.getArtifactAbsolutePath(libraryId, metadataArtifact.artifactId), 'utf-8'),
        ) as { frameCount?: unknown; durationMs?: unknown };
        if (typeof parsed.frameCount === 'number' && Number.isFinite(parsed.frameCount)) {
          return parsed.frameCount > 1;
        }
        if (typeof parsed.durationMs === 'number' && Number.isFinite(parsed.durationMs)) {
          return parsed.durationMs > 0;
        }
      } catch {
        // Fall through to lightweight header probe when cached metadata is unreadable.
      }
    }

    let probe: SharpInstance | undefined;
    try {
      const s = requireSharp();
      probe = s(targetPath, { animated: true, limitInputPixels: false });
      const metadata = await probe.metadata();
      return (metadata.pages ?? 1) > 1;
    } catch {
      return false;
    } finally {
      probe?.destroy?.();
    }
  },

  async probeGifMetadataForContactSheet(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    assetPath: string,
    execution: MediaExecutionContext,
  ): Promise<{ durationMs: number; width: number; height: number } | null> {
    throwIfMediaExecutionAborted(execution.signal);
    let probe: SharpInstance | undefined;
    try {
      const s = requireSharp();
      probe = s(assetPath, { animated: true, limitInputPixels: false });
      const metadata = await probe.metadata();
      throwIfMediaExecutionAborted(execution.signal);
      const pages = metadata.pages ?? 1;
      const frameHeight = metadata.pageHeight
        ?? (pages > 1 && metadata.height ? Math.round(metadata.height / pages) : metadata.height)
        ?? 0;
      const gifMeta = buildGifExtractedMetadata({
        width: metadata.width ?? 0,
        height: frameHeight,
        pages,
        delay: metadata.delay,
      });
      if (gifMeta.frameCount <= 1 || gifMeta.durationMs <= 0) {
        return null;
      }
      this.persistGifExtractedMetadata(openLibrary, revisionId, gifMeta);
      return {
        durationMs: gifMeta.durationMs,
        width: gifMeta.width,
        height: gifMeta.height,
      };
    } catch (error) {
      if (execution.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error;
      }
      return null;
    } finally {
      probe?.destroy?.();
    }
  },

  /** List all tag names in a library for AI tag-reuse hinting. */
    listTagNames(this: LibraryServiceHost, libraryId: string): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection
      .prepare('SELECT name FROM tags WHERE library_id = ? ORDER BY name')
      .all(openLibrary.summary.libraryId) as Array<{ name: string }>;
    return rows.map((r) => r.name);
  },

  /**
   * F8: up to 100 tag names for the analysis prompt.
   * Prefer tags used on assets in `folderId` (that folder only, no children),
   * then tags by library-wide usage count.
   */
    listTagNamesForAiPrompt(this: LibraryServiceHost, 
    libraryId: string,
    folderId: string | null | undefined,
    limit = 100,
  ): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const capped = Math.min(100, Math.max(1, limit));
    const conn = openLibrary.connection;
    const libId = openLibrary.summary.libraryId;

    const usageRows = conn
      .prepare(
        `SELECT t.name AS name, COUNT(*) AS usage_count
           FROM tags t
           LEFT JOIN human_asset_tags hat ON hat.tag_id = t.tag_id
           LEFT JOIN ai_asset_tags aat ON aat.tag_id = t.tag_id
          WHERE t.library_id = ?
          GROUP BY t.tag_id
          ORDER BY usage_count DESC, t.name COLLATE NOCASE ASC`,
      )
      .all(libId) as Array<{ name: string; usage_count: number }>;

    if (!folderId) {
      return usageRows.slice(0, capped).map((row) => row.name);
    }

    const folderRows = conn
      .prepare(
        `SELECT t.name AS name, COUNT(*) AS usage_count
           FROM tags t
           INNER JOIN (
             SELECT hat.tag_id AS tag_id FROM human_asset_tags hat
               INNER JOIN assets a ON a.asset_id = hat.asset_id
              WHERE a.managed_folder_id = ?
             UNION ALL
             SELECT aat.tag_id AS tag_id FROM ai_asset_tags aat
               INNER JOIN assets a ON a.asset_id = aat.asset_id
              WHERE a.managed_folder_id = ?
           ) uses ON uses.tag_id = t.tag_id
          WHERE t.library_id = ?
          GROUP BY t.tag_id
          ORDER BY usage_count DESC, t.name COLLATE NOCASE ASC`,
      )
      .all(folderId, folderId, libId) as Array<{ name: string }>;

    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const row of folderRows) {
      if (seen.has(row.name.toLowerCase())) continue;
      seen.add(row.name.toLowerCase());
      ordered.push(row.name);
      if (ordered.length >= capped) return ordered;
    }
    for (const row of usageRows) {
      if (seen.has(row.name.toLowerCase())) continue;
      seen.add(row.name.toLowerCase());
      ordered.push(row.name);
      if (ordered.length >= capped) break;
    }
    return ordered;
  },

  /** True when the asset has a non-empty human description. */
    hasHumanDescription(this: LibraryServiceHost, libraryId: string, assetId: string): boolean {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT description FROM asset_metadata WHERE asset_id = ?`,
      )
      .get(assetId) as { description: string | null } | undefined;
    return Boolean(row?.description?.trim());
  },

  /** Managed folder id for an asset, if any (for AI tag weighting). */
    getAssetManagedFolderId(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
  ): string | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT managed_folder_id FROM assets WHERE asset_id = ?`,
      )
      .get(assetId) as { managed_folder_id: string | null } | undefined;
    return row?.managed_folder_id ?? null;
  },

  /** Display name shown in the UI (basename of the library-relative path). */
    getAssetDisplayName(this: LibraryServiceHost, libraryId: string, assetId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare(`SELECT relative_file_path FROM assets WHERE asset_id = ?`)
      .get(assetId) as { relative_file_path: string } | undefined;
    if (!row?.relative_file_path) return 'asset';
    return path.posix.basename(row.relative_file_path);
  },

  /**
   * Return the small, path-free asset descriptor consumed by a plugin media
   * provider. This is intentionally a point lookup: viewer opens must not
   * materialize the recursive asset list merely to decide whether an opt-in
   * provider can handle one asset.
   */
    getPluginMediaProviderAsset(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
  ): Pick<AssetSummary, 'assetId' | 'displayName' | 'relativeFilePath' | 'currentRevisionId'> | undefined {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path,
                current_revision_id
           FROM assets
          WHERE asset_id = ?
            AND deleted_at IS NULL
            AND current_revision_id IS NOT NULL`,
      )
      .get(assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string;
      } | undefined;
    const linkedIgnored = row && row.location_kind === 'linked'
      && hasTable(openLibrary.connection, 'linked_ignored_assets')
      && openLibrary.connection
        .prepare('SELECT 1 FROM linked_ignored_assets WHERE asset_id = ?')
        .get(row.asset_id) !== undefined;
    if (!row || linkedIgnored || this.isExplicitlyIgnored(
      openLibrary,
      row.location_kind,
      row.linked_folder_id,
      row.relative_file_path,
      'asset',
    )) {
      return undefined;
    }
    return {
      assetId: row.asset_id,
      displayName: buildFileName(row.relative_file_path),
      relativeFilePath: row.relative_file_path,
      currentRevisionId: row.current_revision_id,
    };
  },

  getModelMaterials(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): ResolvedModelMaterialsConfig {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    const stored = readStoredModelMaterials(openLibrary.connection, input.assetId);
    return resolveStoredModelMaterials(this, openLibrary, input.libraryId, stored);
  },

  setModelMaterial(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    materialName: string;
    patch: ModelMaterialSlotPatch;
    regenerateThumbnail?: boolean;
  }): ResolvedModelMaterialsConfig {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);
    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    const materialName = input.materialName.trim();
    if (!materialName) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const current = readStoredModelMaterials(openLibrary.connection, input.assetId);
    const existingSlot = current.materials[materialName] ?? {
      workflow: 'metallic-roughness',
      textures: {},
    };
    const nextTextures = { ...existingSlot.textures };
    if (input.patch.textures) {
      for (const slotKey of MODEL_TEXTURE_SLOTS) {
        const nextSource = input.patch.textures[slotKey];
        if (nextSource === null) {
          delete nextTextures[slotKey];
        } else if (nextSource !== undefined) {
          nextTextures[slotKey] = nextSource;
        }
      }
    }

    const nextSlot: ModelMaterialSlotOverride = {
      workflow: input.patch.workflow ?? existingSlot.workflow,
      textures: nextTextures,
      ...(input.patch.metalness === null
        ? {}
        : input.patch.metalness !== undefined
          ? { metalness: input.patch.metalness }
          : existingSlot.metalness !== undefined
            ? { metalness: existingSlot.metalness }
            : {}),
      ...(input.patch.roughness === null
        ? {}
        : input.patch.roughness !== undefined
          ? { roughness: input.patch.roughness }
          : existingSlot.roughness !== undefined
            ? { roughness: existingSlot.roughness }
            : {}),
      ...(input.patch.glossiness === null
        ? {}
        : input.patch.glossiness !== undefined
          ? { glossiness: input.patch.glossiness }
          : existingSlot.glossiness !== undefined
            ? { glossiness: existingSlot.glossiness }
            : {}),
    };

    const nextConfig: ModelMaterialsConfig = modelMaterialsConfigSchema.parse({
      version: 1,
      materials: {
        ...current.materials,
        [materialName]: nextSlot,
      },
    });

    writeStoredModelMaterials(openLibrary.connection, input.assetId, nextConfig);
    if (input.regenerateThumbnail !== false) {
      try {
        this.enqueueArtifactRetry({
          libraryId: input.libraryId,
          assetId: input.assetId,
          kind: 'thumbnail',
        });
      } catch {
        // Ignore if asset cannot queue a thumbnail (e.g., unavailable).
      }
    }
    this.emitClientAssetsChanged(input.libraryId, 1);
    return resolveStoredModelMaterials(this, openLibrary, input.libraryId, nextConfig);
  },

  resetModelMaterials(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    materialName?: string;
    regenerateThumbnail?: boolean;
  }): ResolvedModelMaterialsConfig {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);
    const assetRow = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId) as { asset_id: string } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');

    const current = readStoredModelMaterials(openLibrary.connection, input.assetId);
    let nextConfig: ModelMaterialsConfig;
    if (input.materialName !== undefined) {
      const targetName = input.materialName.trim();
      if (!targetName) {
        throw new LibraryServiceError('INVALID_ASSET_METADATA');
      }
      const nextMaterials = { ...current.materials };
      delete nextMaterials[targetName];
      nextConfig = { version: 1, materials: nextMaterials };
    } else {
      nextConfig = emptyModelMaterialsConfig();
    }

    writeStoredModelMaterials(
      openLibrary.connection,
      input.assetId,
      Object.keys(nextConfig.materials).length === 0 ? null : nextConfig,
    );
    if (input.regenerateThumbnail !== false) {
      try {
        this.enqueueArtifactRetry({
          libraryId: input.libraryId,
          assetId: input.assetId,
          kind: 'thumbnail',
        });
      } catch {
        // Ignore if asset cannot queue a thumbnail.
      }
    }
    this.emitClientAssetsChanged(input.libraryId, 1);
    return resolveStoredModelMaterials(this, openLibrary, input.libraryId, nextConfig);
  },
};

function readStoredModelMaterials(
  connection: DatabaseConnection,
  assetId: string,
): ModelMaterialsConfig {
  if (!columnsFor(connection, 'asset_metadata').has('model_materials')) {
    return emptyModelMaterialsConfig();
  }
  const row = connection
    .prepare('SELECT model_materials FROM asset_metadata WHERE asset_id = ?')
    .get(assetId) as { model_materials: string | null } | undefined;
  return parseStoredModelMaterials(row?.model_materials ?? null);
}

function writeStoredModelMaterials(
  connection: DatabaseConnection,
  assetId: string,
  config: ModelMaterialsConfig | null,
): void {
  if (!columnsFor(connection, 'asset_metadata').has('model_materials')) {
    throw new LibraryServiceError('INVALID_ASSET_METADATA');
  }
  const now = new Date().toISOString();
  const serialized = config && Object.keys(config.materials).length > 0
    ? JSON.stringify(config)
    : null;
  connection
    .prepare(
      `INSERT INTO asset_metadata
         (asset_id, description, rating, favorite, palette,
          source_page_url, author, model_materials, entity_version, updated_at)
       VALUES (?, NULL, 0, 0, NULL, NULL, NULL, ?, 1, ?)
       ON CONFLICT(asset_id) DO UPDATE SET
         model_materials = excluded.model_materials,
         updated_at = excluded.updated_at`,
    )
    .run(assetId, serialized, now);
}

function resolveStoredModelMaterials(
  host: LibraryServiceHost,
  openLibrary: OpenLibrary,
  libraryId: string,
  config: ModelMaterialsConfig,
): ResolvedModelMaterialsConfig {
  const entries = Object.entries(config.materials);
  if (entries.length === 0) {
    return emptyResolvedModelMaterialsConfig();
  }
  const resolvedMaterials: Record<string, ResolvedModelMaterialSlot> = {};
  for (const [materialName, slot] of entries) {
    const resolvedTextures: ResolvedModelMaterialSlot['textures'] = {};
    for (const slotKey of MODEL_TEXTURE_SLOTS) {
      const src = slot.textures[slotKey];
      if (!src) continue;
      if (src.kind === 'asset') {
        resolvedTextures[slotKey] = resolveAssetTextureSource(
          host,
          openLibrary,
          libraryId,
          src.assetId,
          src.displayName,
        );
      } else {
        const exists = existsSync(src.path);
        resolvedTextures[slotKey] = {
          kind: 'external',
          externalPath: src.path,
          displayName: src.displayName ?? (path.basename(src.path) || src.path),
          missing: !exists,
        };
      }
    }
    resolvedMaterials[materialName] = {
      workflow: slot.workflow,
      textures: resolvedTextures,
      ...(slot.metalness !== undefined ? { metalness: slot.metalness } : {}),
      ...(slot.roughness !== undefined ? { roughness: slot.roughness } : {}),
      ...(slot.glossiness !== undefined ? { glossiness: slot.glossiness } : {}),
    };
  }
  return {
    version: 1,
    materials: resolvedMaterials,
  };
}

function resolveAssetTextureSource(
  host: LibraryServiceHost,
  openLibrary: OpenLibrary,
  libraryId: string,
  assetId: string,
  fallbackDisplayName?: string,
): ResolvedModelTexture {
  const row = openLibrary.connection
    .prepare(
      `SELECT asset_id, location_kind, linked_folder_id, relative_file_path,
              current_revision_id, availability
         FROM assets
        WHERE asset_id = ?
          AND deleted_at IS NULL`,
    )
    .get(assetId) as {
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      current_revision_id: string | null;
      availability: 'available' | 'missing';
    } | undefined;

  if (!row || !row.current_revision_id || row.availability !== 'available') {
    return {
      kind: 'asset',
      assetId,
      displayName: row ? path.posix.basename(row.relative_file_path) : (fallbackDisplayName ?? assetId),
      missing: true,
    };
  }
  const linkedIgnored = row.location_kind === 'linked'
    && hasTable(openLibrary.connection, 'linked_ignored_assets')
    && openLibrary.connection
      .prepare('SELECT 1 FROM linked_ignored_assets WHERE asset_id = ?')
      .get(row.asset_id) !== undefined;
  if (
    linkedIgnored
    || host.isExplicitlyIgnored(
      openLibrary,
      row.location_kind,
      row.linked_folder_id,
      row.relative_file_path,
      'asset',
    )
  ) {
    return {
      kind: 'asset',
      assetId,
      displayName: path.posix.basename(row.relative_file_path),
      missing: true,
    };
  }

  let filePath: string;
  try {
    filePath = row.location_kind === 'managed'
      ? host.folderPath(openLibrary, row.relative_file_path)
      : host.linkedAssetPath(openLibrary, row.linked_folder_id, row.relative_file_path);
  } catch {
    return {
      kind: 'asset',
      assetId,
      displayName: path.posix.basename(row.relative_file_path),
      missing: true,
    };
  }

  const missing = !existsSync(filePath);
  return {
    kind: 'asset',
    assetId,
    revisionId: row.current_revision_id,
    ...(missing ? {} : {
      url: `serpent://source/${encodeURIComponent(libraryId)}/${encodeURIComponent(assetId)}?revision=${encodeURIComponent(row.current_revision_id)}`,
    }),
    displayName: path.posix.basename(row.relative_file_path),
    missing,
  };
}
