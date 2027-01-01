import { recoverLinkedCopy } from '../infra/linked-copy-journal';
import { removePathWithSyncRetry } from '../../windows-fs-retry';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type ContentReplaceBatchOperationManifest, type DatabaseConnection, DEFAULT_IMPORT_EXPIRY_CLOCK, type ExistingDestination, FINALIZED_IMPORT_RETENTION_MS, type ImportSourceEntry, LibraryServiceError, type LinkedTrashOperationManifest, type ManagedCopyOperationManifest, type ManagedFolderToLinkedOperationManifest, type ManagedFolderTrashOperationManifest, type ManagedMoveConflict, type ManagedMoveOperationManifest, type OpenLibrary, type OperationManifest, type OperationRow, type PendingImport, type PersistedOperationManifest, type RawMetadataBackfillAdmissionState, type RestoreOperationManifest, serviceError, UUID } from '../infra/domain-models-and-errors';
import { ImportSourceFailurePause, type SkippedImportSource, toImportSourceFailurePlan } from '../../import-source-failure';
import { isImportConflictPlan, isImportSourceFailurePlan } from '../../../shared/import-outcome';
import { normalizeAssetFileBaseName, portablePathIdentity } from '../../library-rules';
import { CONTENT_REPLACE_BATCH_MAX_ITEMS } from '../../../shared/content-replace';
import { databasePath, directoryExists, gitignorePath, isMissingPathError, readGitignoreText, realDirectoryExists, realFileExists, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { type AcquireLibraryWriteLeaseOptions, isSQLiteWriteContention, type LibraryJobLease, LibraryWriteCoordinator, LibraryWriteCoordinatorError, type LibraryWriteLease } from '../../library-write-coordinator';
import { sqliteAllInChunks } from '../../sqlite-in';
import { pathIsWithin } from '../../path-utils';
import { hasTable } from '../../lenient-columns';
import { gitignoreMatchesPath, parseGitignore } from '../../gitignore';
import { closeIgnoringFailure, openConfiguredDatabase, readLibraryIdentity } from '../infra/database-migrations';
import { hasRawMetadataBackfillStateSchema } from '../infra/sql-schemas';
import type { ImportCompletion, ImportConflictPlan, ImportSourceFailurePlan } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';
import type { NameConflictDecision, SuspectedDuplicateDecision } from '../../../shared/protocol/requests';
import type { LinkedFolderRule } from '../../../shared/asset-types';

export interface DurableOperationPublic {
  retryPendingLinkedCopies(libraryId: string): void;
  continueAfterSourceFailure(input: {
    importId: string;
    applyToRest: boolean;
    yieldTransferCheckpoints?: boolean;
  }): ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan;
  continueAfterSourceFailureCancellable(input: {
    importId: string;
    applyToRest: boolean;
  }): Promise<ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan>;
  isLibraryOpen(libraryId: string): boolean;
  hasOpenLibrary(libraryId: string): boolean;
  reconcileLinkedWatchersForLibrary(libraryId: string): void;
  acquireWriteLease(libraryId: string, options?: AcquireLibraryWriteLeaseOptions): Promise<LibraryWriteLease>;
  hasLiveWriteLease(libraryId: string): boolean;
  acquireJobLease(libraryId: string, jobId: string, options?: AcquireLibraryWriteLeaseOptions): Promise<LibraryJobLease>;
  runBoundedWrite<T>(libraryId: string, operation: () => T, options?: AcquireLibraryWriteLeaseOptions): Promise<T>;
  getChangeSequence(libraryId: string): number;
  getBrowseChangeSequence(libraryId: string): number;
  getRawMetadataBackfillAdmissionState(libraryId: string): RawMetadataBackfillAdmissionState | null;
}

export interface DurableOperationInternal {
  removeOperation(operationPath: string): void;
  cancelImportExpiry(pending: PendingImport): void;
  pruneFinalizedImportIds(now?: number): void;
  rememberFinalizedImport(importId: string): void;
  isFinalizedImport(importId: string): boolean;
  updateImportOperation(pending: PendingImport, status: 'failed' | 'rolled_back', errorCode: string): void;
  scheduleImportExpiry(_importId: string, pending: PendingImport): void;
  parkPendingImportSourceFailure(input: {
    importId: string;
    input: Parameters<LibraryServiceHost['prepareImport']>[0];
    directories: string[];
    stagedEntries: ImportSourceEntry[];
    remainingEntries: ImportSourceEntry[];
    skipped: SkippedImportSource[];
    failed: SkippedImportSource[];
    operationPath: string;
    stagePath: string;
    skipContentHash: boolean;
    destinationIndex?: Map<string, ExistingDestination>;
    preparingManifest?: OperationManifest;
  }): ImportSourceFailurePlan;
  finishImportWithoutUserDecision(prepared: ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan, decisions: {
      suspectedDuplicate: SuspectedDuplicateDecision;
      nameConflict: NameConflictDecision;
    }): ImportCompletion;
  parseOperationManifest(serialized: string): PersistedOperationManifest;
  recoverLinkedTrashOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: LinkedTrashOperationManifest): void;
  recoverRestoreOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: RestoreOperationManifest, operationPath: string): void;
  moveConflictHoldingPath(openLibrary: OpenLibrary, conflict: ManagedMoveConflict): string;
  recoverManagedMoveOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: ManagedMoveOperationManifest, operationPath: string): void;
  recoverManagedCopyOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: ManagedCopyOperationManifest, operationPath: string): void;
  recoverContentReplaceBatchOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: ContentReplaceBatchOperationManifest, operationPath: string): void;
  recoverFileOperations(openLibrary: OpenLibrary): void;
  recoverManagedFolderTrashOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: ManagedFolderTrashOperationManifest, operationPath: string): void;
  recoverManagedFolderToLinkedOperation(openLibrary: OpenLibrary, row: OperationRow, manifest: ManagedFolderToLinkedOperationManifest, operationPath: string): boolean;
  gitignoreMaterializationHasWork(openLibrary: OpenLibrary, rules: ReturnType<typeof parseGitignore>, rawRuleText?: string): boolean;
  syncGitignore(openLibrary: OpenLibrary, text?: string): void;
  invalidateNavigationSummary(openLibrary: OpenLibrary): void;
  syncLinkedGitignoreHiddenAssets(openLibrary: OpenLibrary): void;
  migrateLegacyManagedIgnoreRules(openLibrary: OpenLibrary, text: string): string;
  requireOpenLibrary(libraryId: string): OpenLibrary;
  sqlitePrimaryIsOpen(openLibrary: OpenLibrary): boolean;
  sqliteConnectionIsRegisteredPrimary(connection: DatabaseConnection | undefined): boolean;
  findLibraryIdOwningSqliteConnection(connection: DatabaseConnection | undefined): string | undefined;
  evictDeadOpenLibrary(libraryId: string, openLibrary: OpenLibrary): void;
  probeCatalogIdentity(canonicalPath: string): string | undefined;
  prepareCached<T>(openLibrary: OpenLibrary, sql: string): T;
  dropPreparedStatementCache(libraryId: string): void;
  assertLibraryWritable(openLibrary: OpenLibrary): void;
  rawMetadataBackfillToken(openLibrary: OpenLibrary): string | null;
  rawMetadataBackfillPostTokenMatchesOwnWrites(beforeToken: string | null, afterToken: string): boolean;
  persistRawMetadataBackfillAdmissionState(openLibrary: OpenLibrary, state: RawMetadataBackfillAdmissionState): void;
}

export const durableOperationDomain: DurableOperationPublic & DurableOperationInternal & ThisType<LibraryServiceHost> = {
  removeOperation(this: LibraryServiceHost, operationPath: string): void {
    this.assertSafeOperationPath(operationPath);
    // Windows: a Defender scan of just-moved staged files (or any lingering
    // child handle) makes recursive rm throw EBUSY/EPERM/ENOTEMPTY for a
    // short moment; retry transient locks before reporting failure.
    removePathWithSyncRetry(operationPath);
    try {
      rmdirSync(path.dirname(operationPath));
    } catch {
      // A sibling operation may still exist; removing this operation is sufficient.
    }
  },

  cancelImportExpiry(this: LibraryServiceHost, pending: PendingImport): void {
    if (pending.expiryHandle === undefined) return;
    try {
      (this.options.importClock ?? DEFAULT_IMPORT_EXPIRY_CLOCK).cancel(pending.expiryHandle);
    } catch {
      // Token consumption and cleanup remain authoritative if timer cancellation fails.
    }
    pending.expiryHandle = undefined;
  },

  pruneFinalizedImportIds(this: LibraryServiceHost, now = Date.now()): void {
    for (const [importId, finalizedAt] of this.finalizedImportIds) {
      if (now - finalizedAt > FINALIZED_IMPORT_RETENTION_MS) {
        this.finalizedImportIds.delete(importId);
      }
    }
  },

  rememberFinalizedImport(this: LibraryServiceHost, importId: string): void {
    const now = Date.now();
    this.pruneFinalizedImportIds(now);
    this.finalizedImportIds.set(importId, now);
  },

  isFinalizedImport(this: LibraryServiceHost, importId: string): boolean {
    const finalizedAt = this.finalizedImportIds.get(importId);
    if (finalizedAt === undefined) return false;
    if (Date.now() - finalizedAt > FINALIZED_IMPORT_RETENTION_MS) {
      this.finalizedImportIds.delete(importId);
      return false;
    }
    return true;
  },

  updateImportOperation(this: LibraryServiceHost, 
    pending: PendingImport,
    status: 'failed' | 'rolled_back',
    errorCode: string,
  ): void {
    const openLibrary = this.openById.get(pending.libraryId);
    if (!openLibrary) return;
    try {
      openLibrary.connection
        .prepare('UPDATE file_operations SET status = ?, error_code = ?, updated_at = ? WHERE operation_id = ?')
        .run(status, errorCode, new Date().toISOString(), path.basename(pending.operationPath));
    } catch {
      // Recovery can audit and finish a still-preparing row on the next open.
    }
  },

  scheduleImportExpiry(this: LibraryServiceHost, _importId: string, pending: PendingImport): void {
    // §5.5: parked conflict / source-failure / sequence decisions stay until
    // resolve, abandon, or closeLibrary. Do not silently discard staging
    // while the user is still looking at a dialog.
    this.cancelImportExpiry(pending);
  },

  parkPendingImportSourceFailure(this: LibraryServiceHost, input: {
    importId: string;
    input: Parameters<LibraryServiceHost['prepareImport']>[0];
    directories: string[];
    stagedEntries: ImportSourceEntry[];
    remainingEntries: ImportSourceEntry[];
    skipped: SkippedImportSource[];
    failed: SkippedImportSource[];
    operationPath: string;
    stagePath: string;
    skipContentHash: boolean;
    destinationIndex?: Map<string, ExistingDestination>;
    preparingManifest?: OperationManifest;
  }): ImportSourceFailurePlan {
    if (input.stagedEntries.length === 0 && input.remainingEntries.length === 0) {
      this.removeOperation(input.operationPath);
      const first = input.failed[0] ?? input.skipped[0];
      throw new LibraryServiceError(
        'INVALID_IMPORT_SOURCE',
        first?.reason === undefined ? undefined : { reason: first.reason },
      );
    }
    const existing = this.pendingImports.get(input.importId);
    if (existing) this.cancelImportExpiry(existing);
    const pending: PendingImport = {
      directories: input.directories,
      entries: input.stagedEntries,
      libraryId: input.input.libraryId,
      operationPath: input.operationPath,
      unstagedEntries: input.remainingEntries,
      skippedSources: input.skipped,
      awaitingSourceFailureDecision: true,
      stagePath: input.stagePath,
      prepareInput: input.input,
      skipContentHash: input.skipContentHash,
      ...(input.destinationIndex ? { destinationIndex: input.destinationIndex } : {}),
      ...(input.input.createImageSequence !== undefined
        ? { createImageSequence: input.input.createImageSequence }
        : {}),
      ...(input.input.imageSequenceFps !== undefined
        ? { imageSequenceFps: input.input.imageSequenceFps }
        : {}),
      ...(input.input.suppressAssetChangeEvents === true
        ? { suppressAssetChangeEvents: true }
        : {}),
      ...(input.input.dedupeSameNameByContent === true
        ? { dedupeSameNameByContent: true }
        : {}),
      ...(input.input.skipLibraryDuplicateScan === true
        ? { skipLibraryDuplicateScan: true }
        : {}),
      ...(input.preparingManifest ? { preparingManifest: input.preparingManifest } : {}),
    };
    this.pendingImports.set(input.importId, pending);
    this.scheduleImportExpiry(input.importId, pending);
    return toImportSourceFailurePlan({
      importId: input.importId,
      failed: input.failed,
      remainingCount: input.remainingEntries.length + input.stagedEntries.length,
    });
  },

  continueAfterSourceFailure(this: LibraryServiceHost, input: {
    importId: string;
    applyToRest: boolean;
    yieldTransferCheckpoints?: boolean;
  }): ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan {
    const pending = this.pendingImports.get(input.importId);
    if (!pending?.awaitingSourceFailureDecision || !pending.prepareInput || !pending.stagePath) {
      throw new LibraryServiceError('IMPORT_NOT_FOUND');
    }
    pending.awaitingSourceFailureDecision = false;
    if (input.applyToRest) pending.skipRemainingSourceFailures = true;
    const openLibrary = this.requireOpenLibrary(pending.libraryId);
    const remaining = pending.unstagedEntries ?? [];
    const alreadyStaged = pending.entries;
    const skipped = pending.skippedSources ?? [];
    const skipContentHash = pending.skipContentHash === true;
    const trackProgress = this.activeImports.has(input.importId);
    const finishStaged = (newlyStaged: ImportSourceEntry[]): ImportConflictPlan | ImportCompletion => {
      const stagedEntries = [...alreadyStaged, ...newlyStaged];
      pending.entries = stagedEntries;
      pending.unstagedEntries = [];
      pending.skippedSources = skipped;
      const conflictPlan = this.completePreparedImport({
        input: pending.prepareInput!,
        openLibrary,
        importId: input.importId,
        operationPath: pending.operationPath,
        directories: pending.directories,
        stagedEntries,
        skipContentHash,
        destinationIndex: pending.destinationIndex,
        preparingManifest: pending.preparingManifest ?? {
          version: 1,
          files: [],
          directories: pending.directories.map((relativePath) => ({
            existed: false,
            relativePath,
          })),
        },
        skippedSources: skipped,
      });
      if (conflictPlan.suspectedDuplicateCount !== 0 || conflictPlan.nameConflictCount !== 0) {
        return conflictPlan;
      }
      return this.resolveImport({
        importId: input.importId,
        suspectedDuplicate: 'skip',
        nameConflict: 'keep-both',
      });
    };
    const parkPause = (error: ImportSourceFailurePause): ImportSourceFailurePlan => {
      return this.parkPendingImportSourceFailure({
        importId: input.importId,
        input: pending.prepareInput!,
        directories: pending.directories,
        stagedEntries: [...alreadyStaged, ...(error.stagedEntries as ImportSourceEntry[])],
        remainingEntries: error.remainingEntries as ImportSourceEntry[],
        skipped: error.skipped,
        failed: error.failed,
        operationPath: pending.operationPath,
        stagePath: pending.stagePath!,
        skipContentHash,
        destinationIndex: pending.destinationIndex,
        preparingManifest: pending.preparingManifest,
      });
    };
    if (remaining.length === 0) return finishStaged([]);
    try {
      const stagedResult = this.stageImportSourceEntries({
        openLibrary,
        entries: remaining,
        stagePath: pending.stagePath,
        skipContentHash,
        importId: trackProgress ? input.importId : undefined,
        totalFiles: remaining.length + alreadyStaged.length,
        totalBytes:
          remaining.reduce((total, entry) => total + entry.byteSize, 0)
          + alreadyStaged.reduce((total, entry) => total + entry.byteSize, 0),
        cancelState: this.activeImports.get(input.importId),
        yieldCheckpoints: input.yieldTransferCheckpoints === true,
        skipRemainingSourceFailures: pending.skipRemainingSourceFailures === true,
        stageNameOffset: alreadyStaged.length,
        skipped,
      });
      if (typeof (stagedResult as Promise<ImportSourceEntry[]>).then === 'function') {
        return (stagedResult as Promise<ImportSourceEntry[]>).then(
          (resolved) => finishStaged(resolved),
          (error: unknown) => {
            if (error instanceof ImportSourceFailurePause) return parkPause(error);
            this.pendingImports.delete(input.importId);
            this.cancelImportExpiry(pending);
            this.failPreparedImport(error, {
              importId: input.importId,
              operationPath: pending.operationPath,
              openLibrary,
              trackProgress,
            });
          },
        ) as unknown as ImportConflictPlan;
      }
      return finishStaged(stagedResult as ImportSourceEntry[]);
    } catch (error) {
      if (error instanceof ImportSourceFailurePause) return parkPause(error);
      this.pendingImports.delete(input.importId);
      this.cancelImportExpiry(pending);
      this.failPreparedImport(error, {
        importId: input.importId,
        operationPath: pending.operationPath,
        openLibrary,
        trackProgress,
      });
    }
  },

  async continueAfterSourceFailureCancellable(this: LibraryServiceHost, input: {
    importId: string;
    applyToRest: boolean;
  }): Promise<ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan> {
    if (!this.activeImports.has(input.importId)) {
      this.activeImports.set(input.importId, { cancelled: false });
    }
    try {
      return await Promise.resolve(this.continueAfterSourceFailure({
        ...input,
        yieldTransferCheckpoints: true,
      }));
    } catch (error) {
      this.activeImports.delete(input.importId);
      throw error;
    }
  },

  finishImportWithoutUserDecision(this: LibraryServiceHost, 
    prepared: ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan,
    decisions: {
      suspectedDuplicate: SuspectedDuplicateDecision;
      nameConflict: NameConflictDecision;
    },
  ): ImportCompletion {
    let current: ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan = prepared;
    if (isImportSourceFailurePlan(current)) {
      current = this.continueAfterSourceFailure({
        importId: current.importId,
        applyToRest: true,
      });
    }
    if (isImportSourceFailurePlan(current)) {
      this.abandonImport(current.importId);
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
    }
    if (isImportConflictPlan(current)) {
      return this.resolveImport({
        importId: current.importId,
        suspectedDuplicate: decisions.suspectedDuplicate,
        nameConflict: decisions.nameConflict,
      });
    }
    return current;
  },

  parseOperationManifest(this: LibraryServiceHost, serialized: string): PersistedOperationManifest {
    let value: unknown;
    try {
      value = JSON.parse(serialized);
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }
    if (
      typeof value !== 'object' ||
      value === null ||
      !('version' in value)
    ) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    if (value.version === 2) {
      const candidate = value as Record<string, unknown>;
      const assetIds = candidate.assetIds;
      const trashedAssetIds = candidate.trashedAssetIds;
      if (
        candidate.kind !== 'linked-trash' ||
        !Array.isArray(assetIds) ||
        !assetIds.every((assetId) => typeof assetId === 'string' && UUID.test(assetId)) ||
        new Set(assetIds).size !== assetIds.length ||
        !Array.isArray(trashedAssetIds) ||
        !trashedAssetIds.every((assetId) => typeof assetId === 'string' && UUID.test(assetId)) ||
        new Set(trashedAssetIds).size !== trashedAssetIds.length ||
        trashedAssetIds.some((assetId) => !assetIds.includes(assetId)) ||
        !('inFlightAssetId' in candidate) ||
        (candidate.inFlightAssetId !== null && (
          typeof candidate.inFlightAssetId !== 'string' ||
          !assetIds.includes(candidate.inFlightAssetId)
        ))
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      return value as unknown as LinkedTrashOperationManifest;
    }
    if (value.version === 3) {
      const candidate = value as Record<string, unknown>;
      if (candidate.kind !== 'restore' || !Array.isArray(candidate.files)) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const assetIds = new Set<string>();
      const backupNames = new Set<string>();
      const destinationIdentities = new Set<string>();
      for (const file of candidate.files) {
        if (typeof file !== 'object' || file === null) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const entry = file as Record<string, unknown>;
        const relativePaths = [entry.destinationRelativePath];
        if (entry.backupDestinationRelativePath !== null) {
          relativePaths.push(entry.backupDestinationRelativePath);
        }
        if (
          typeof entry.assetId !== 'string' || !UUID.test(entry.assetId) ||
          assetIds.has(entry.assetId) ||
          typeof entry.destinationRelativePath !== 'string' ||
          typeof entry.backupName !== 'string' ||
          entry.backupName.length === 0 ||
          backupNames.has(entry.backupName) ||
          path.posix.basename(entry.backupName) !== entry.backupName ||
          path.win32.basename(entry.backupName) !== entry.backupName ||
          typeof entry.trashFilename !== 'string' ||
          entry.trashFilename.length === 0 ||
          path.posix.basename(entry.trashFilename) !== entry.trashFilename ||
          path.win32.basename(entry.trashFilename) !== entry.trashFilename ||
          typeof entry.hadDestination !== 'boolean' ||
          (entry.backupDestinationRelativePath !== null &&
            typeof entry.backupDestinationRelativePath !== 'string') ||
          entry.hadDestination !== (entry.backupDestinationRelativePath !== null) ||
          (entry.conflictingAssetId !== null &&
            (typeof entry.conflictingAssetId !== 'string' || !UUID.test(entry.conflictingAssetId))) ||
          relativePaths.some((relativePath) =>
            typeof relativePath !== 'string' ||
            relativePath.length === 0 ||
            relativePath.includes('\\') ||
            path.posix.isAbsolute(relativePath) ||
            path.posix.normalize(relativePath) !== relativePath ||
            relativePath.split('/').some((segment) => segment === '.' || segment === '..')
          )
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const destinationIdentity = portablePathIdentity(entry.destinationRelativePath);
        if (destinationIdentities.has(destinationIdentity)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        assetIds.add(entry.assetId);
        backupNames.add(entry.backupName);
        destinationIdentities.add(destinationIdentity);
      }
      return value as unknown as RestoreOperationManifest;
    }
    if (value.version === 5) {
      const candidate = value as Record<string, unknown>;
      if (
        (candidate.kind !== 'managed-copy' && candidate.kind !== 'managed-copy-undo') ||
        !Array.isArray(candidate.files) ||
        (candidate.originalOperationId !== null &&
          (typeof candidate.originalOperationId !== 'string' || !UUID.test(candidate.originalOperationId))) ||
        (candidate.kind === 'managed-copy' && candidate.originalOperationId !== null) ||
        (candidate.kind === 'managed-copy-undo' && candidate.originalOperationId === null)
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const newAssetIds = new Set<string>();
      const destinationIdentities = new Set<string>();
      const validRelativePath = (relativePath: unknown): relativePath is string =>
        typeof relativePath === 'string' && relativePath.length > 0 &&
        !relativePath.includes('\\') && !path.posix.isAbsolute(relativePath) &&
        path.posix.normalize(relativePath) === relativePath &&
        !relativePath.split('/').some((segment) => segment === '.' || segment === '..');
      const validConflict = (conflict: unknown): boolean => {
        if (conflict === null) return true;
        if (typeof conflict !== 'object') return false;
        const entry = conflict as Record<string, unknown>;
        return (entry.kind === 'managed' || entry.kind === 'untracked') &&
          validRelativePath(entry.relativePath) &&
          typeof entry.backupName === 'string' && entry.backupName.length > 0 &&
          path.posix.basename(entry.backupName) === entry.backupName &&
          path.win32.basename(entry.backupName) === entry.backupName &&
          (entry.assetId === null || (typeof entry.assetId === 'string' && UUID.test(entry.assetId))) &&
          (entry.managedFolderId === null || (typeof entry.managedFolderId === 'string' && UUID.test(entry.managedFolderId))) &&
          typeof entry.operationId === 'string' && UUID.test(entry.operationId) &&
          (entry.trashFilename === null || (
            typeof entry.trashFilename === 'string' && entry.trashFilename.length > 0 &&
            path.posix.basename(entry.trashFilename) === entry.trashFilename &&
            path.win32.basename(entry.trashFilename) === entry.trashFilename
          )) &&
          (entry.sourceExists === undefined || typeof entry.sourceExists === 'boolean') &&
          (entry.kind !== 'managed' || (entry.assetId !== null && entry.trashFilename !== null));
      };
      for (const file of candidate.files) {
        if (typeof file !== 'object' || file === null) throw new LibraryServiceError('LIBRARY_CORRUPT');
        const entry = file as Record<string, unknown>;
        if (
          typeof entry.sourceAssetId !== 'string' || !UUID.test(entry.sourceAssetId) ||
          typeof entry.newAssetId !== 'string' || !UUID.test(entry.newAssetId) ||
          newAssetIds.has(entry.newAssetId) ||
          !validRelativePath(entry.sourceRelativePath) || !validRelativePath(entry.destinationRelativePath) ||
          (entry.destinationFolderId !== null &&
            (typeof entry.destinationFolderId !== 'string' || !UUID.test(entry.destinationFolderId))) ||
          !validConflict(entry.destinationConflict)
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const destinationIdentity = portablePathIdentity(entry.destinationRelativePath);
        if (destinationIdentities.has(destinationIdentity)) throw new LibraryServiceError('LIBRARY_CORRUPT');
        newAssetIds.add(entry.newAssetId);
        destinationIdentities.add(destinationIdentity);
      }
      return value as unknown as ManagedCopyOperationManifest;
    }
    if (value.version === 6) {
      const candidate = value as Record<string, unknown>;
      if (
        candidate.kind !== 'content-replace-batch' ||
        !Array.isArray(candidate.files) ||
        candidate.files.length === 0 ||
        candidate.files.length > CONTENT_REPLACE_BATCH_MAX_ITEMS
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const assetIds = new Set<string>();
      const destinationIdentities = new Set<string>();
      const validRelativePath = (relativePath: unknown): relativePath is string =>
        typeof relativePath === 'string' && relativePath.length > 0 &&
        !relativePath.includes('\\') && !path.posix.isAbsolute(relativePath) &&
        path.posix.normalize(relativePath) === relativePath &&
        !relativePath.split('/').some((segment) => segment === '.' || segment === '..');
      for (const file of candidate.files) {
        if (typeof file !== 'object' || file === null) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const entry = file as Record<string, unknown>;
        if (
          typeof entry.assetId !== 'string' || !UUID.test(entry.assetId) || assetIds.has(entry.assetId) ||
          (entry.renamedFileName !== undefined && (typeof entry.renamedFileName !== 'string' ||
            normalizeAssetFileBaseName(entry.renamedFileName) !== entry.renamedFileName)) ||
          !validRelativePath(entry.destinationRelativePath) ||
          typeof entry.backupName !== 'string' || path.posix.basename(entry.backupName) !== entry.backupName ||
          path.win32.basename(entry.backupName) !== entry.backupName ||
          typeof entry.stageName !== 'string' || path.posix.basename(entry.stageName) !== entry.stageName ||
          path.win32.basename(entry.stageName) !== entry.stageName ||
          typeof entry.newRevisionId !== 'string' || !UUID.test(entry.newRevisionId) ||
          typeof entry.originalModifiedAt !== 'string' || !Number.isFinite(Date.parse(entry.originalModifiedAt)) ||
          typeof entry.originalSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.originalSha256) ||
          typeof entry.previousRevisionId !== 'string' || !UUID.test(entry.previousRevisionId) ||
          typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const destinationIdentity = portablePathIdentity(entry.destinationRelativePath);
        if (destinationIdentities.has(destinationIdentity)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        assetIds.add(entry.assetId);
        destinationIdentities.add(destinationIdentity);
      }
      return value as unknown as ContentReplaceBatchOperationManifest;
    }
    if (value.version === 7) {
      const candidate = value as Record<string, unknown>;
      const validId = (entry: unknown): entry is string => typeof entry === 'string' && UUID.test(entry);
      const validRelativePath = (entry: unknown): entry is string =>
        typeof entry === 'string'
        && entry.length > 0
        && !entry.includes('\\')
        && !path.posix.isAbsolute(entry)
        && path.posix.normalize(entry) === entry
        && !entry.split('/').some((segment) => segment === '.' || segment === '..');
      const validFolder = (entry: unknown): boolean => {
        if (typeof entry !== 'object' || entry === null) return false;
        const folder = entry as Record<string, unknown>;
        return validId(folder.folderId)
          && typeof folder.name === 'string'
          && (folder.parentFolderId === null || validId(folder.parentFolderId))
          && validRelativePath(folder.relativePath)
          && folder.pathIdentity === portablePathIdentity(folder.relativePath);
      };
      const validTombstone = (entry: unknown): boolean => {
        if (typeof entry !== 'object' || entry === null) return false;
        const tombstone = entry as Record<string, unknown>;
        return validId(tombstone.tombstoneId)
          && validId(tombstone.folderId)
          && validRelativePath(tombstone.relativePath)
          && (tombstone.parentRelativePath === null || validRelativePath(tombstone.parentRelativePath))
          && typeof tombstone.name === 'string'
          && Number.isInteger(tombstone.trashedAssetCount)
          && (tombstone.trashedAssetCount as number) >= 0;
      };
      if (
        candidate.kind !== 'folder-trash'
        || !Array.isArray(candidate.assetIds)
        || !candidate.assetIds.every(validId)
        || new Set(candidate.assetIds).size !== candidate.assetIds.length
        || (candidate.assetOperationId !== null && !validId(candidate.assetOperationId))
        || !validFolder(candidate.folder)
        || !Array.isArray(candidate.descendants)
        || !candidate.descendants.every(validFolder)
        || !Array.isArray(candidate.tombstones)
        || !candidate.tombstones.every(validTombstone)
        || typeof candidate.trashedAt !== 'string'
        || !Number.isFinite(Date.parse(candidate.trashedAt))
        || !['prepared', 'assets-trashed', 'tombstones-written', 'filesystem-staged', 'db-committed'].includes(String(candidate.phase))
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      return value as unknown as ManagedFolderTrashOperationManifest;
    }
    if (value.version === 8) {
      const candidate = value as Record<string, unknown>;
      const validId = (entry: unknown): entry is string => typeof entry === 'string' && UUID.test(entry);
      const validRelativePath = (entry: unknown): entry is string =>
        typeof entry === 'string'
        && entry.length > 0
        && !entry.includes('\\')
        && !path.posix.isAbsolute(entry)
        && path.posix.normalize(entry) === entry
        && !entry.split('/').some((segment) => segment === '.' || segment === '..');
      const folder = typeof candidate.folder === 'object' && candidate.folder !== null
        ? candidate.folder as Record<string, unknown>
        : null;
      const treeEntries = Array.isArray(candidate.treeEntries)
        ? candidate.treeEntries as Array<Record<string, unknown>>
        : null;
      if (
        candidate.kind !== 'managed-folder-to-linked'
        || !Array.isArray(candidate.assetIds)
        || !candidate.assetIds.every(validId)
        || new Set(candidate.assetIds).size !== candidate.assetIds.length
        || !validId(candidate.linkedFolderId)
        || folder === null
        || !validId(folder.folderId)
        || typeof folder.name !== 'string'
        || (folder.parentFolderId !== null && !validId(folder.parentFolderId))
        || !validRelativePath(folder.relativePath)
        || !validRelativePath(candidate.targetRelativePath)
        || treeEntries === null
        || !treeEntries.every((entry) =>
          validRelativePath(entry.relativePath)
          && (entry.kind === 'directory' || entry.kind === 'file')
          && (entry.kind === 'directory'
            ? entry.size === null
            : typeof entry.size === 'string' && /^\d+$/u.test(entry.size)))
        || new Set(treeEntries.map((entry) => entry.relativePath)).size !== treeEntries.length
        || candidate.sourceStagingPath !== 'source-tree'
        || typeof candidate.markerName !== 'string'
        || candidate.markerName.length === 0
        || path.posix.basename(candidate.markerName) !== candidate.markerName
        || path.win32.basename(candidate.markerName) !== candidate.markerName
        || !candidate.markerName.startsWith('.serpent-operation-')
        || !['prepared', 'copying', 'copied', 'source-staged', 'db-committed'].includes(String(candidate.phase))
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      return value as unknown as ManagedFolderToLinkedOperationManifest;
    }
    if (value.version === 4) {
      const candidate = value as Record<string, unknown>;
      if (
        (candidate.kind !== 'managed-move' && candidate.kind !== 'managed-move-undo') ||
        !Array.isArray(candidate.files) ||
        (candidate.originalOperationId !== null &&
          (typeof candidate.originalOperationId !== 'string' || !UUID.test(candidate.originalOperationId))) ||
        (candidate.kind === 'managed-move' && candidate.originalOperationId !== null) ||
        (candidate.kind === 'managed-move-undo' && candidate.originalOperationId === null)
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const assetIds = new Set<string>();
      const destinationIdentities = new Set<string>();
      const validRelativePath = (relativePath: unknown): relativePath is string =>
        typeof relativePath === 'string' && relativePath.length > 0 &&
        !relativePath.includes('\\') && !path.posix.isAbsolute(relativePath) &&
        path.posix.normalize(relativePath) === relativePath &&
        !relativePath.split('/').some((segment) => segment === '.' || segment === '..');
      const validConflict = (conflict: unknown): boolean => {
        if (conflict === null) return true;
        if (typeof conflict !== 'object') return false;
        const entry = conflict as Record<string, unknown>;
        return (entry.kind === 'managed' || entry.kind === 'untracked') &&
          validRelativePath(entry.relativePath) &&
          typeof entry.backupName === 'string' && entry.backupName.length > 0 &&
          path.posix.basename(entry.backupName) === entry.backupName &&
          path.win32.basename(entry.backupName) === entry.backupName &&
          (entry.assetId === null || (typeof entry.assetId === 'string' && UUID.test(entry.assetId))) &&
          (entry.managedFolderId === null || (typeof entry.managedFolderId === 'string' && UUID.test(entry.managedFolderId))) &&
          typeof entry.operationId === 'string' && UUID.test(entry.operationId) &&
          (entry.trashFilename === null || (
            typeof entry.trashFilename === 'string' && entry.trashFilename.length > 0 &&
            path.posix.basename(entry.trashFilename) === entry.trashFilename &&
            path.win32.basename(entry.trashFilename) === entry.trashFilename
          )) &&
          (entry.sourceExists === undefined || typeof entry.sourceExists === 'boolean') &&
          (entry.kind !== 'managed' || (entry.assetId !== null && entry.trashFilename !== null));
      };
      for (const file of candidate.files) {
        if (typeof file !== 'object' || file === null) throw new LibraryServiceError('LIBRARY_CORRUPT');
        const entry = file as Record<string, unknown>;
        if (
          typeof entry.assetId !== 'string' || !UUID.test(entry.assetId) || assetIds.has(entry.assetId) ||
          !validRelativePath(entry.sourceRelativePath) || !validRelativePath(entry.destinationRelativePath) ||
          (entry.sourceFolderId !== null && (typeof entry.sourceFolderId !== 'string' || !UUID.test(entry.sourceFolderId))) ||
          (entry.destinationFolderId !== null && (typeof entry.destinationFolderId !== 'string' || !UUID.test(entry.destinationFolderId))) ||
          !validConflict(entry.destinationConflict) || !validConflict(entry.restoreConflict)
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const destinationIdentity = portablePathIdentity(entry.destinationRelativePath);
        if (destinationIdentities.has(destinationIdentity)) throw new LibraryServiceError('LIBRARY_CORRUPT');
        assetIds.add(entry.assetId);
        destinationIdentities.add(destinationIdentity);
      }
      return value as unknown as ManagedMoveOperationManifest;
    }
    if (
      value.version !== 1 ||
      !('files' in value) ||
      !Array.isArray(value.files) ||
      !('directories' in value) ||
      !Array.isArray(value.directories)
    ) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    for (const file of value.files) {
      if (
        typeof file !== 'object' ||
        file === null ||
        !('destinationRelativePath' in file) ||
        typeof file.destinationRelativePath !== 'string' ||
        !('stageName' in file) ||
        typeof file.stageName !== 'string' ||
        path.basename(file.stageName) !== file.stageName ||
        !('backupName' in file) ||
        typeof file.backupName !== 'string' ||
        path.basename(file.backupName) !== file.backupName ||
        !('hadDestination' in file) ||
        typeof file.hadDestination !== 'boolean'
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
    }
    for (const directory of value.directories) {
      if (
        typeof directory !== 'object' ||
        directory === null ||
        !('relativePath' in directory) ||
        typeof directory.relativePath !== 'string' ||
        !('existed' in directory) ||
        typeof directory.existed !== 'boolean'
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
    }
    return value as unknown as OperationManifest;
  },

  recoverLinkedTrashOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: LinkedTrashOperationManifest,
  ): void {
    const assetIdsToDelete: string[] = [];
    let recoveryPending = false;
    const explicitlyTrashed = new Set(manifest.trashedAssetIds);
    for (const assetId of manifest.assetIds) {
      const asset = openLibrary.connection
        .prepare(
          `SELECT asset_id, linked_folder_id, relative_file_path
             FROM assets
            WHERE asset_id = ? AND location_kind = 'linked'`,
        )
        .get(assetId) as {
          asset_id: string;
          linked_folder_id: string;
          relative_file_path: string;
        } | undefined;
      if (!asset) continue;
      if (explicitlyTrashed.has(assetId)) {
        assetIdsToDelete.push(assetId);
        continue;
      }
      if (manifest.inFlightAssetId === assetId) {
        const linkedFolder = openLibrary.connection
          .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
          .get(asset.linked_folder_id) as {
            absolute_root_path: string;
            status: 'available' | 'offline';
          } | undefined;
        const linkedRootOnline = linkedFolder?.status === 'available' &&
          !this.linkedRootIsGone(linkedFolder.absolute_root_path);
        if (linkedRootOnline) {
          try {
            const sourcePath = this.linkedAssetPath(
              openLibrary,
              asset.linked_folder_id,
              asset.relative_file_path,
            );
            if (!existsSync(sourcePath)) assetIdsToDelete.push(assetId);
          } catch (error) {
            recoveryPending = true;
            this.diagnose('asset.delete-linked.recovery-inspect-source', error, {
              operationId: row.operation_id,
              libraryId: openLibrary.summary.libraryId,
              assetId,
            });
          }
        } else {
          recoveryPending = true;
        }
      }
    }

    openLibrary.connection.transaction(() => {
      for (const assetId of assetIdsToDelete) {
        openLibrary.connection.prepare('DELETE FROM assets WHERE asset_id = ?').run(assetId);
      }
      openLibrary.connection
        .prepare(
          `UPDATE file_operations
              SET status = ?, error_code = ?, updated_at = ?
            WHERE operation_id = ?`,
        )
        .run(
          recoveryPending ? 'applying' : 'committed',
          recoveryPending ? 'SOURCE_TRASH_RECONCILIATION_REQUIRED' : 'PROCESS_INTERRUPTED_RECOVERED',
          new Date().toISOString(),
          row.operation_id,
        );
    })();

    if (recoveryPending) {
      this.diagnose(
        'asset.delete-linked.recovery-pending',
        new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
          reason: 'SOURCE_TRASH_RECONCILIATION_REQUIRED',
        }),
        {
          operationId: row.operation_id,
          libraryId: openLibrary.summary.libraryId,
          inFlightAssetId: manifest.inFlightAssetId,
        },
      );
    } else if (manifest.assetIds.length > assetIdsToDelete.length) {
      openLibrary.connection
        .prepare('UPDATE file_operations SET error_code = ? WHERE operation_id = ?')
        .run('PROCESS_INTERRUPTED_PARTIAL', row.operation_id);
    }
  },

  recoverRestoreOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: RestoreOperationManifest,
    operationPath: string,
  ): void {
    if (row.status === 'preparing') {
      this.removeOperation(operationPath);
      openLibrary.connection
        .prepare(
          "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
        )
        .run(new Date().toISOString(), row.operation_id);
      return;
    }

    const regularFileExists = (filePath: string): boolean => {
      try {
        const entry = lstatSync(filePath);
        if (!entry.isFile() || entry.isSymbolicLink()) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        return true;
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (isMissingPathError(error)) return false;
        throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
      }
    };

    for (const file of [...manifest.files].reverse()) {
      const sourcePath = this.trashPath(openLibrary, file.assetId, file.trashFilename);
      const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
      const backupPath = path.join(operationPath, 'backup', file.backupName);
      const backupDestinationPath = file.backupDestinationRelativePath === null
        ? null
        : this.folderPath(openLibrary, file.backupDestinationRelativePath);
      const sourceExists = regularFileExists(sourcePath);
      const destinationExists = regularFileExists(destinationPath);
      const backupExists = regularFileExists(backupPath);

      if (!sourceExists) {
        if (!destinationExists) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        mkdirSync(path.dirname(sourcePath), { recursive: true });
        renameSync(destinationPath, sourcePath);
      }

      if (backupExists) {
        if (backupDestinationPath === null || regularFileExists(backupDestinationPath)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        mkdirSync(path.dirname(backupDestinationPath), { recursive: true });
        renameSync(backupPath, backupDestinationPath);
      } else if (file.hadDestination && (!sourceExists || !destinationExists)) {
        // The destination was moved out of the way but its durable backup has
        // disappeared. Do not claim recovery or discard the restored source.
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
    }

    this.removeOperation(operationPath);
    openLibrary.connection
      .prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      )
      .run(new Date().toISOString(), row.operation_id);
  },

  moveConflictHoldingPath(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    conflict: ManagedMoveConflict,
  ): string {
    if (conflict.kind === 'managed') {
      if (!conflict.assetId || !conflict.trashFilename) throw new LibraryServiceError('LIBRARY_CORRUPT');
      return this.trashPath(openLibrary, conflict.assetId, conflict.trashFilename);
    }
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    const operationPath = path.join(operationsRoot, conflict.operationId);
    this.assertSafeOperationPath(operationPath);
    return path.join(operationPath, 'backup', conflict.backupName);
  },

  recoverManagedMoveOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: ManagedMoveOperationManifest,
    operationPath: string,
  ): void {
    if (row.status === 'preparing') {
      this.removeOperation(operationPath);
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), row.operation_id);
      return;
    }

    for (const file of [...manifest.files].reverse()) {
      const sourcePath = this.folderPath(openLibrary, file.sourceRelativePath);
      const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
      const sourceExists = realFileExists(sourcePath);
      const destinationExists = realFileExists(destinationPath);
      const restoreHoldingPath = file.restoreConflict
        ? this.moveConflictHoldingPath(openLibrary, file.restoreConflict)
        : null;
      const restoreHoldingExists = restoreHoldingPath ? realFileExists(restoreHoldingPath) : false;
      const assetWasMoved = destinationExists && (
        !sourceExists || (file.restoreConflict !== null && !restoreHoldingExists)
      );

      // A reverse/undo operation may have restored the asset that the original
      // replace displaced. Put it back in its durable holding location before
      // returning the moved asset to its source.
      if (assetWasMoved && file.restoreConflict) {
        const holdingPath = restoreHoldingPath!;
        if (realFileExists(sourcePath)) {
          if (realFileExists(holdingPath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
          mkdirSync(path.dirname(holdingPath), { recursive: true });
          renameSync(sourcePath, holdingPath);
        }
      }

      if (assetWasMoved) {
        if (realFileExists(sourcePath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
        mkdirSync(path.dirname(sourcePath), { recursive: true });
        renameSync(destinationPath, sourcePath);
      }

      if (file.destinationConflict && file.destinationConflict.sourceExists !== false) {
        const holdingPath = this.moveConflictHoldingPath(openLibrary, file.destinationConflict);
        if (realFileExists(holdingPath)) {
          if (realFileExists(destinationPath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
          mkdirSync(path.dirname(destinationPath), { recursive: true });
          renameSync(holdingPath, destinationPath);
        }
      }
    }

    this.removeOperation(operationPath);
    openLibrary.connection.prepare(
      "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
    ).run(new Date().toISOString(), row.operation_id);
  },

  recoverManagedCopyOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: ManagedCopyOperationManifest,
    operationPath: string,
  ): void {
    if (row.status === 'preparing') {
      this.removeOperation(operationPath);
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), row.operation_id);
      return;
    }

    // Incomplete copy: drop any destination files that were written before the
    // DB commit, then restore any replace-held conflict targets.
    for (const file of [...manifest.files].reverse()) {
      const newAsset = openLibrary.connection.prepare(
        'SELECT asset_id FROM assets WHERE asset_id = ?',
      ).get(file.newAssetId) as { asset_id: string } | undefined;
      if (newAsset) {
        openLibrary.connection.prepare('DELETE FROM assets WHERE asset_id = ?').run(file.newAssetId);
      }
      const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
      if (realFileExists(destinationPath)) {
        rmSync(destinationPath, { force: true });
      }
      if (file.destinationConflict && file.destinationConflict.sourceExists !== false) {
        const holdingPath = this.moveConflictHoldingPath(openLibrary, file.destinationConflict);
        if (realFileExists(holdingPath) && !realFileExists(destinationPath)) {
          mkdirSync(path.dirname(destinationPath), { recursive: true });
          renameSync(holdingPath, destinationPath);
        }
      }
    }

    this.removeOperation(operationPath);
    openLibrary.connection.prepare(
      "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
    ).run(new Date().toISOString(), row.operation_id);
  },

  recoverContentReplaceBatchOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: ContentReplaceBatchOperationManifest,
    operationPath: string,
  ): void {
    if (row.status === 'preparing') {
      this.removeOperation(operationPath);
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), row.operation_id);
      return;
    }

    let recoveryPending = false;
    const restoreOriginalModifiedAt = (destinationPath: string, modifiedAt: string): void => {
      const timestamp = Date.parse(modifiedAt);
      if (!Number.isFinite(timestamp)) {
        recoveryPending = true;
        return;
      }
      try {
        const date = new Date(timestamp);
        utimesSync(destinationPath, date, date);
      } catch {
        recoveryPending = true;
      }
    };
    for (const file of [...manifest.files].reverse()) {
      let destinationPath: string;
      try {
        destinationPath = this.resolveAssetPath(openLibrary.summary.libraryId, file.assetId);
      } catch {
        destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
      }
      const temporaryPath = path.join(path.dirname(destinationPath),
        `.serpent-content-replace-batch-${row.operation_id}-${file.assetId}.tmp`);
      if (realFileExists(temporaryPath)) unlinkSync(temporaryPath);
      const backupPath = path.join(operationPath, 'backup', file.backupName);
      if (!realFileExists(backupPath)) continue;
      if (!realFileExists(destinationPath)) {
        if (file.renamedFileName) {
          const renamedPath = path.join(path.dirname(destinationPath), file.renamedFileName);
          if (realFileExists(renamedPath)) {
            if (sha256FileAtPath(renamedPath) !== file.sha256) {
              recoveryPending = true;
              continue;
            }
            unlinkSync(renamedPath);
          }
        }
        mkdirSync(path.dirname(destinationPath), { recursive: true });
        renameSync(backupPath, destinationPath);
        restoreOriginalModifiedAt(destinationPath, file.originalModifiedAt);
        continue;
      }
      let destinationHash: string;
      try {
        destinationHash = sha256FileAtPath(destinationPath);
      } catch {
        recoveryPending = true;
        continue;
      }
      if (destinationHash !== file.sha256) {
        if (destinationHash === file.originalSha256) {
          rmSync(backupPath, { force: true });
          restoreOriginalModifiedAt(destinationPath, file.originalModifiedAt);
          continue;
        }
        // An external writer changed the destination after the interrupted
        // replace. Do not overwrite it during recovery; retain the journal so
        // the conflict is explainable and can be handled explicitly.
        recoveryPending = true;
        continue;
      }
      rmSync(destinationPath, { force: true });
      mkdirSync(path.dirname(destinationPath), { recursive: true });
      renameSync(backupPath, destinationPath);
      restoreOriginalModifiedAt(destinationPath, file.originalModifiedAt);
    }
    if (recoveryPending) {
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'failed', error_code = 'CONTENT_REPLACE_RECOVERY_CONFLICT', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), row.operation_id);
      this.diagnose('asset.content-replace-batch.recovery-pending', new Error(
        'An interrupted batch encountered an external destination change.',
      ), {
        operationId: row.operation_id,
        libraryId: openLibrary.summary.libraryId,
      });
      return;
    }
    this.removeOperation(operationPath);
    openLibrary.connection.prepare(
      "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
    ).run(new Date().toISOString(), row.operation_id);
  },

  retryPendingLinkedCopies(this: LibraryServiceHost, libraryId: string) {
    const library = this.requireOpenLibrary(libraryId);
    const rows = library.connection.prepare(
      "SELECT operation_id, kind, status, manifest_json, error_code FROM file_operations WHERE kind = 'linked-copy'",
    ).all() as OperationRow[];
    if (library.linkedCopyRetry) clearTimeout(library.linkedCopyRetry);
    delete library.linkedCopyRetry;
    delete library.summary.linkedTransferWarning;
    for (const row of rows) recoverLinkedCopy(this, library, row);
  },

  recoverFileOperations(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const rows = openLibrary.connection
      .prepare(
        `SELECT operation_id, kind, status, manifest_json, error_code
           FROM file_operations
          ORDER BY created_at`,
      )
      .all() as OperationRow[];
    const operationsPath = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);

    const retainedOperationIds = new Set<string>();
    for (const row of rows) {
      if (!UUID.test(row.operation_id) || path.basename(row.operation_id) !== row.operation_id) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const operationPath = path.resolve(operationsPath, row.operation_id);
      const operationRelation = path.relative(operationsPath, operationPath);
      if (
        operationRelation === '' ||
        operationRelation.startsWith(`..${path.sep}`) ||
        path.isAbsolute(operationRelation)
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      if (row.kind === 'linked-copy') {
        if (recoverLinkedCopy(this, openLibrary, row)) retainedOperationIds.add(row.operation_id);
        continue;
      }
      if (row.status === 'committed') {
        const manifest = this.parseOperationManifest(row.manifest_json);
        if (manifest.version === 8) {
          if (this.recoverManagedFolderToLinkedOperation(openLibrary, row, manifest, operationPath)) {
            retainedOperationIds.add(row.operation_id);
          }
          continue;
        }
        if (
          ((manifest.version === 4 && manifest.kind === 'managed-move') ||
            (manifest.version === 5 && manifest.kind === 'managed-copy')) &&
          row.error_code !== 'UNDONE'
        ) {
          // The committed move/copy journal backs one-shot undo. Keep it until
          // an undo consumes it.
          retainedOperationIds.add(row.operation_id);
          continue;
        }
        this.removeOperation(operationPath);
        continue;
      }
      if (row.status === 'rolled_back') {
        this.removeOperation(operationPath);
        continue;
      }
      if (
        row.status === 'failed' &&
        row.error_code !== 'IMPORT_APPLY_FAILED' &&
        row.error_code !== 'RESTORE_APPLY_FAILED' &&
        row.error_code !== 'MOVE_APPLY_FAILED' &&
        row.error_code !== 'COPY_APPLY_FAILED' &&
        row.error_code !== 'CONTENT_REPLACE_APPLY_FAILED' &&
        row.error_code !== 'CONTENT_REPLACE_RECOVERY_CONFLICT' &&
        row.error_code !== 'FOLDER_TRASH_RECOVERY_REQUIRED'
      ) {
        this.removeOperation(operationPath);
        continue;
      }
      // Another Serpent process is still applying under a live Job lease.
      // Do not roll back its filesystem or clear the operation directory.
      const JOB_LEASE_APPLYING_KINDS = new Set([
        'import',
        'managed-move',
        'managed-move-undo',
        'managed-copy',
        'restore',
        'content-replace-batch',
      ]);
      if (
        row.status === 'applying'
        && row.kind !== undefined
        && JOB_LEASE_APPLYING_KINDS.has(row.kind)
        && new LibraryWriteCoordinator(openLibrary.writeConnection, openLibrary.summary.libraryId)
          .hasLiveJobLease(row.operation_id)
      ) {
        retainedOperationIds.add(row.operation_id);
        continue;
      }
      this.assertSafeOperationPath(operationPath);
      const manifest = this.parseOperationManifest(row.manifest_json);
      if (manifest.version === 8) {
        if (this.recoverManagedFolderToLinkedOperation(openLibrary, row, manifest, operationPath)) {
          retainedOperationIds.add(row.operation_id);
        }
        continue;
      }
      if (manifest.version === 7) {
        this.recoverManagedFolderTrashOperation(openLibrary, row, manifest, operationPath);
        continue;
      }
      if (manifest.version === 2) {
        this.recoverLinkedTrashOperation(openLibrary, row, manifest);
        continue;
      }
      if (manifest.version === 3) {
        this.recoverRestoreOperation(openLibrary, row, manifest, operationPath);
        continue;
      }
      if (manifest.version === 4) {
        this.recoverManagedMoveOperation(openLibrary, row, manifest, operationPath);
        continue;
      }
      if (manifest.version === 5) {
        this.recoverManagedCopyOperation(openLibrary, row, manifest, operationPath);
        continue;
      }
      if (manifest.version === 6) {
        // A recovery conflict is intentionally retained across reopen. The
        // recovery helper may leave the operation directory in place so an
        // operator can resolve the external destination change explicitly;
        // do not let the generic orphan sweep erase that evidence later in
        // this same pass.
        if (row.status === 'failed' && row.error_code === 'CONTENT_REPLACE_RECOVERY_CONFLICT') {
          retainedOperationIds.add(row.operation_id);
        }
        this.recoverContentReplaceBatchOperation(openLibrary, row, manifest, operationPath);
        continue;
      }
      if (
        row.status === 'preparing' &&
        (manifest.phase === 'staging' || manifest.phase === 'prepared')
      ) {
        // Preparing never owns a destination: only staged copies are safe to remove.
        // A destination may have been created by another process after planning.
        this.removeOperation(operationPath);
        openLibrary.connection
          .prepare(
            "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
          )
          .run(new Date().toISOString(), row.operation_id);
        continue;
      }
      const findAppliedImportAsset =
        row.kind === 'import' && row.status === 'applying' && manifest.version === 1
          ? openLibrary.connection.prepare(
              `SELECT asset_id
                 FROM assets
                WHERE location_kind = 'managed'
                  AND path_identity = ?
                  AND deleted_at IS NULL
                LIMIT 1`,
            )
          : undefined;
      let recoveredAppliedImportAsset = false;
      for (const file of [...manifest.files].reverse()) {
        const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
        const backupPath = path.join(operationPath, 'backup', file.backupName);
        const stagedPath = path.join(operationPath, 'stage', file.stageName);
        let backupExists = false;
        try {
          const backup = lstatSync(backupPath);
          if (!backup.isFile() || backup.isSymbolicLink()) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          backupExists = true;
        } catch (error) {
          if (error instanceof LibraryServiceError) throw error;
          if (!isMissingPathError(error)) {
            throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
          }
        }
        if (backupExists) {
          this.failAt('recovery-restore');
          rmSync(destinationPath, { force: true, recursive: true });
          mkdirSync(path.dirname(destinationPath), { recursive: true });
          renameSync(backupPath, destinationPath);
        } else if (
          findAppliedImportAsset?.get(portablePathIdentity(file.destinationRelativePath))
        ) {
          // The file was already registered before the process stopped. It is
          // durable application state, not an orphan left between rename and
          // INSERT; preserve it and let normal reconciliation repair a source
          // that is still missing on disk.
          recoveredAppliedImportAsset = true;
        } else if (!file.hadDestination && !existsSync(stagedPath) && existsSync(destinationPath)) {
          rmSync(destinationPath, { force: true, recursive: true });
        }
      }
      for (const directory of [...manifest.directories].reverse()) {
        if (directory.existed) continue;
        try {
          rmdirSync(this.folderPath(openLibrary, directory.relativePath));
        } catch {
          // A restored file or an external writer may still use the directory.
        }
      }
      this.removeOperation(operationPath);
      openLibrary.connection
        .prepare(
          `UPDATE file_operations
              SET status = ?, error_code = ?, updated_at = ?
            WHERE operation_id = ?`,
        )
        .run(
          recoveredAppliedImportAsset ? 'committed' : 'rolled_back',
          recoveredAppliedImportAsset
            ? 'PROCESS_INTERRUPTED_RECOVERED'
            : 'PROCESS_INTERRUPTED',
          new Date().toISOString(),
          row.operation_id,
        );
    }

    if (directoryExists(operationsPath)) {
      for (const child of readdirSync(operationsPath)) {
        if (retainedOperationIds.has(child)) continue;
        const orphanPath = path.join(operationsPath, child);
        if (child.startsWith('relink-')) {
          // Validate relink orphan paths separately — they use a relink-<uuid>
          // naming convention and carry a manifest.json, not stage/backup dirs.
          if (!UUID.test(child.slice('relink-'.length))) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          // Re-validate that the directory is a real directory (not a symlink)
          // directly under operations/ — same safety check as assertSafeOperationPath.
          try {
            const entry = lstatSync(orphanPath);
            if (!entry.isDirectory() || entry.isSymbolicLink()) {
              throw new LibraryServiceError('LIBRARY_CORRUPT');
            }
          } catch (error) {
            if (isMissingPathError(error)) continue;
            throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
          }
          const realRelation = path.relative(
            realpathSync(operationsPath),
            realpathSync(orphanPath),
          );
          if (realRelation !== path.basename(orphanPath)) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          if (this.recoverOrphanRelinkPlacement(openLibrary, orphanPath)) {
            continue;
          }
          rmSync(orphanPath, { force: true, recursive: true });
          continue;
        }
        try {
          const orphanEntry = lstatSync(orphanPath);
          const lowerChild = child.toLowerCase();
          if (
            orphanEntry.isFile() &&
            !orphanEntry.isSymbolicLink() &&
            (lowerChild === '.ds_store' ||
              lowerChild === 'thumbs.db' ||
              lowerChild === 'desktop.ini' ||
              child.startsWith('._') ||
              lowerChild.endsWith('.tmp'))
          ) {
            rmSync(orphanPath, { force: true });
            continue;
          }
        } catch (error) {
          if (isMissingPathError(error)) continue;
        }
        this.assertSafeOperationPath(orphanPath);
        rmSync(orphanPath, { force: true, recursive: true });
      }
      try {
        rmdirSync(operationsPath);
      } catch {
        // A concurrent prepare may have created a new operation after the scan.
      }
    }
  },

  recoverManagedFolderTrashOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: ManagedFolderTrashOperationManifest,
    operationPath: string,
  ): void {
    const now = new Date().toISOString();
    const folderRows = [manifest.folder, ...manifest.descendants];
    const folderIds = folderRows.map((folder) => folder.folderId);

    if (row.status === 'preparing' && manifest.phase === 'prepared') {
      this.removeOperation(operationPath);
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      ).run(now, row.operation_id);
      return;
    }

    if (manifest.assetIds.length > 0 && manifest.assetOperationId) {
      const active = sqliteAllInChunks<string, { asset_id: string }>({
        connection: openLibrary.connection,
        values: manifest.assetIds,
        buildSql: (placeholders) =>
          `SELECT asset_id FROM assets WHERE asset_id IN (${placeholders})
            AND deleted_at IS NULL`,
      });
      if (active.length > 0) {
        this.trashAssets({
          libraryId: openLibrary.summary.libraryId,
          assetIds: active.map((asset) => asset.asset_id),
          allowExplicitlyIgnored: true,
          operationId: manifest.assetOperationId,
        });
      }
    }

    if (manifest.phase === 'prepared') {
      manifest.phase = 'assets-trashed';
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', manifest_json = ?, updated_at = ? WHERE operation_id = ?",
      ).run(JSON.stringify(manifest), now, row.operation_id);
    }

    openLibrary.connection.transaction(() => {
      const insert = openLibrary.connection.prepare(
        `INSERT OR IGNORE INTO trashed_managed_folders
           (tombstone_id, folder_id, relative_path, name, parent_relative_path,
            trashed_at, trashed_asset_count)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const tombstone of manifest.tombstones) {
        insert.run(
          tombstone.tombstoneId,
          tombstone.folderId,
          tombstone.relativePath,
          tombstone.name,
          tombstone.parentRelativePath,
          manifest.trashedAt,
          tombstone.trashedAssetCount,
        );
        openLibrary.connection.prepare(
          `UPDATE assets SET trashed_from_tombstone_id = ?
            WHERE deleted_at IS NOT NULL AND trashed_from_folder_id = ?`,
        ).run(tombstone.tombstoneId, tombstone.folderId);
      }
    })();
    manifest.phase = 'tombstones-written';
    openLibrary.connection.prepare(
      'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
    ).run(JSON.stringify(manifest), new Date().toISOString(), row.operation_id);

    const originalPath = this.folderPath(openLibrary, manifest.folder.relativePath);
    const stagedPath = path.join(operationPath, 'folder-tree');
    if (existsSync(originalPath) && existsSync(stagedPath)) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    if (!existsSync(stagedPath) && existsSync(originalPath)) {
      mkdirSync(path.dirname(stagedPath), { recursive: true });
      renameSync(originalPath, stagedPath);
    }
    manifest.phase = 'filesystem-staged';
    openLibrary.connection.prepare(
      'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
    ).run(JSON.stringify(manifest), new Date().toISOString(), row.operation_id);

    openLibrary.connection.transaction(() => {
      const remove = openLibrary.connection.prepare('DELETE FROM managed_folders WHERE folder_id = ?');
      for (const folderId of [...folderIds].reverse()) remove.run(folderId);
    })();
    manifest.phase = 'db-committed';
    openLibrary.connection.prepare(
      "UPDATE file_operations SET status = 'committed', manifest_json = ?, updated_at = ? WHERE operation_id = ?",
    ).run(JSON.stringify(manifest), new Date().toISOString(), row.operation_id);
    this.removeOperation(operationPath);
  },

  /**
   * Recover the irreversible managed → linked folder move. Before the DB
   * commit, restore the managed source and remove only a marker-owned target
   * whose full tree still matches the recorded copy. After commit, preserve
   * the linked copy and finish deleting the staged source and journal.
   */
    recoverManagedFolderToLinkedOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: OperationRow,
    manifest: ManagedFolderToLinkedOperationManifest,
    operationPath: string,
  ): boolean {
    const now = new Date().toISOString();
    const retain = (error: unknown): true => {
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'failed', error_code = 'FOLDER_TRASH_RECOVERY_REQUIRED', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), row.operation_id);
      this.diagnose('folder.move-to-linked.recovery-required', error, {
        libraryId: openLibrary.summary.libraryId,
        folderId: manifest.folder.folderId,
        operationId: row.operation_id,
      });
      return true;
    };

    try {
      this.assertSafeOperationPath(operationPath);
      const linked = openLibrary.connection.prepare(
        `SELECT absolute_root_path, status FROM linked_folders
          WHERE library_id = ? AND folder_id = ?`,
      ).get(openLibrary.summary.libraryId, manifest.linkedFolderId) as
        | { absolute_root_path: string; status: string }
        | undefined;
      if (!linked || linked.status !== 'available' || !realDirectoryExists(linked.absolute_root_path)) {
        throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED', {
          reason: 'LINKED_FOLDER_NOT_FOUND',
        });
      }
      const canonicalRoot = realpathSync(linked.absolute_root_path);
      const targetPath = path.join(canonicalRoot, ...manifest.targetRelativePath.split('/'));
      const targetParentRelative = path.posix.dirname(manifest.targetRelativePath);
      const targetParentPath = targetParentRelative === '.'
        ? canonicalRoot
        : path.join(canonicalRoot, ...targetParentRelative.split('/'));
      const stagePath = path.join(
        targetParentPath,
        `.serpent-stage-${row.operation_id}`,
      );
      const sourcePath = this.folderPath(openLibrary, manifest.folder.relativePath);
      const sourceStagingPath = path.join(operationPath, manifest.sourceStagingPath);
      const markerContent = `serpent-managed-folder-to-linked:${row.operation_id}`;

      const assertContained = (candidate: string): void => {
        const canonical = realpathSync(candidate);
        if (!pathIsWithin(canonicalRoot, canonical)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
      };
      assertContained(targetParentPath);

      const hasValidMarker = (directoryPath: string): boolean => {
        const markerPath = path.join(directoryPath, manifest.markerName);
        try {
          const marker = lstatSync(markerPath);
          return marker.isFile()
            && !marker.isSymbolicLink()
            && readFileSync(markerPath, 'utf8') === markerContent;
        } catch (error) {
          if (isMissingPathError(error)) return false;
          throw error;
        }
      };

      const targetMatchesJournal = (directoryPath: string): boolean => {
        const rootStat = lstatSync(directoryPath);
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !hasValidMarker(directoryPath)) {
          return false;
        }
        const expected = new Map(manifest.treeEntries.map((entry) => [entry.relativePath, entry]));
        const seen = new Set<string>();
        const visit = (parentPath: string, relativeParent: string): boolean => {
          for (const child of readdirSync(parentPath, { withFileTypes: true })) {
            if (relativeParent === '' && child.name === manifest.markerName) continue;
            const relativePath = relativeParent
              ? path.posix.join(relativeParent, child.name)
              : child.name;
            const record = expected.get(relativePath);
            if (!record) return false;
            const childPath = path.join(parentPath, child.name);
            const childStat = lstatSync(childPath, { bigint: true });
            if (childStat.isSymbolicLink()) return false;
            if (record.kind === 'directory') {
              if (!childStat.isDirectory() || !visit(childPath, relativePath)) return false;
            } else if (!childStat.isFile() || childStat.size.toString() !== record.size) {
              return false;
            }
            seen.add(relativePath);
          }
          return true;
        };
        return visit(directoryPath, '') && seen.size === expected.size;
      };

      const sourceStaged = existsSync(sourceStagingPath);
      const sourceExists = existsSync(sourcePath);
      if (row.status === 'committed' || manifest.phase === 'db-committed') {
        if (row.status !== 'committed' || manifest.phase !== 'db-committed' || !existsSync(targetPath)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        assertContained(targetPath);
        const targetStat = lstatSync(targetPath);
        if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        if (existsSync(path.join(targetPath, manifest.markerName))) {
          if (!hasValidMarker(targetPath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
          unlinkSync(path.join(targetPath, manifest.markerName));
        }
        if (sourceStaged) {
          const stagedStat = lstatSync(sourceStagingPath);
          if (!stagedStat.isDirectory() || stagedStat.isSymbolicLink()) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          rmSync(sourceStagingPath, {
            recursive: true,
            force: false,
            maxRetries: 5,
            retryDelay: 100,
          });
        }
        this.removeOperation(operationPath);
        openLibrary.connection.prepare(
          'UPDATE file_operations SET error_code = NULL, updated_at = ? WHERE operation_id = ?',
        ).run(now, row.operation_id);
        return false;
      }

      if (sourceStaged) {
        if (sourceExists) throw new LibraryServiceError('LIBRARY_CORRUPT');
        const stagedStat = lstatSync(sourceStagingPath);
        if (!stagedStat.isDirectory() || stagedStat.isSymbolicLink()) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        mkdirSync(path.dirname(sourcePath), { recursive: true });
        this.renamePathWithWindowsRetry(sourceStagingPath, sourcePath);
      } else if (!sourceExists) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }

      if (existsSync(targetPath)) {
        assertContained(targetPath);
        if (!targetMatchesJournal(targetPath)) {
          throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED', {
            reason: 'SOURCE_CHANGED',
          });
        }
        rmSync(targetPath, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
      }

      if (existsSync(stagePath)) {
        const stageStat = lstatSync(stagePath);
        if (!stageStat.isDirectory() || stageStat.isSymbolicLink()) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        const markerPath = path.join(stagePath, manifest.markerName);
        if (existsSync(markerPath)) {
          if (!hasValidMarker(stagePath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
          rmSync(stagePath, { recursive: true, force: false, maxRetries: 5, retryDelay: 100 });
        } else if (readdirSync(stagePath).length === 0) {
          rmdirSync(stagePath);
        } else {
          throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED', {
            reason: 'SOURCE_CHANGED',
          });
        }
      }

      this.removeOperation(operationPath);
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', error_code = 'PROCESS_INTERRUPTED', updated_at = ? WHERE operation_id = ?",
      ).run(now, row.operation_id);
      return false;
    } catch (error) {
      return retain(error);
    }
  },

  /**
   * True when materializing .serpentignore would delete or insert a row.
   * Reads only: a no-op write transaction drops the network metadata snapshot
   * and advances browse_change_sequence.
   */
    gitignoreMaterializationHasWork(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    rules: ReturnType<typeof parseGitignore>,
    rawRuleText?: string,
  ): boolean {
    const hasActivePattern = rawRuleText === undefined
      ? true
      : rawRuleText
          .split(/\r?\n/u)
          .some((line) => {
            const trimmed = line.trim();
            return trimmed.length > 0 && !trimmed.startsWith('#');
          });
    const managedExplicitCount = Number((openLibrary.connection.prepare(
      "SELECT COUNT(*) AS count FROM explicit_ignored_paths WHERE location_kind = 'managed'",
    ).get() as { count: number } | undefined)?.count ?? 0);
    const gitignoreCount = Number((openLibrary.connection.prepare(
      'SELECT COUNT(*) AS count FROM gitignore_ignored_paths',
    ).get() as { count: number } | undefined)?.count ?? 0);
    if (managedExplicitCount > 0 || gitignoreCount > 0) return true;
    if (!hasActivePattern) {
      return false;
    }
    const linkedFolderCount = hasTable(openLibrary.connection, 'linked_folders')
      ? Number((openLibrary.connection.prepare(
          'SELECT COUNT(*) AS count FROM linked_folders WHERE library_id = ?',
        ).get(openLibrary.summary.libraryId) as { count: number } | undefined)?.count ?? 0)
      : 0;
    if (linkedFolderCount > 0) return true;
    const folders = openLibrary.connection.prepare(
      'SELECT relative_path FROM managed_folders',
    ).all() as Array<{ relative_path: string }>;
    if (folders.some((folder) => gitignoreMatchesPath(rules, folder.relative_path, 'folder'))) {
      return true;
    }
    const assets = openLibrary.connection.prepare(
      "SELECT relative_file_path FROM assets WHERE location_kind = 'managed' AND deleted_at IS NULL",
    ).all() as Array<{ relative_file_path: string }>;
    return assets.some((asset) => gitignoreMatchesPath(rules, asset.relative_file_path, 'asset'));
  },

  syncGitignore(this: LibraryServiceHost, openLibrary: OpenLibrary, text = readGitignoreText(openLibrary.summary.libraryPath)): void {
    if (openLibrary.readOnly || (text === openLibrary.gitignoreText && openLibrary.gitignoreMaterialized)) return;
    // Libraries created before ignore actions became file-backed may still
    // have managed rows in explicit_ignored_paths.  Convert those rows before
    // clearing the legacy mirror so opening an old library never silently
    // reveals assets the user had hidden.
    const migratedText = !openLibrary.gitignoreMaterialized
      ? this.migrateLegacyManagedIgnoreRules(openLibrary, text)
      : text;
    if (migratedText !== text) {
      try {
        writeFileSync(gitignorePath(openLibrary.summary.libraryPath), migratedText, 'utf8');
      } catch (error) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      }
      this.noteClientFilesystemMutation();
    }
    const rules = parseGitignore(migratedText);
    // Keep discovery and the materialized table on the same rule snapshot.
    // Discovery can see a file before it has a database row, so it must not
    // rely on gitignore_ignored_paths alone.
    openLibrary.gitignoreMatcher = rules;
    // Serpent-verg review fix: libraries predating the ignore-rule tables
    // have no gitignore state to sync.
    if (
      !hasTable(openLibrary.connection, 'explicit_ignored_paths') ||
      !hasTable(openLibrary.connection, 'gitignore_ignored_paths')
    ) {
      return;
    }
    // An empty materialization still opens a write transaction. That
    // invalidates a network metadata snapshot and bumps browse_change_sequence
    // even when no ignore row changes, so skip it when there is nothing to write.
    if (!this.gitignoreMaterializationHasWork(openLibrary, rules, migratedText)) {
      openLibrary.gitignoreText = migratedText;
      openLibrary.gitignoreMaterialized = true;
      return;
    }
    const transaction = openLibrary.connection.transaction(() => {
      // Managed ignore state is file-backed. Older versions also mirrored
      // managed rules into explicit_ignored_paths; clear those stale rows
      // before materializing the current .serpentignore contents so removing
      // a rule immediately restores the affected assets.
      openLibrary.connection
        .prepare("DELETE FROM explicit_ignored_paths WHERE location_kind = 'managed'")
        .run();
      openLibrary.connection.prepare('DELETE FROM gitignore_ignored_paths').run();
      const insert = openLibrary.connection.prepare(
        'INSERT OR IGNORE INTO gitignore_ignored_paths(relative_path, path_kind) VALUES (?, ?)',
      );
      const folders = openLibrary.connection
        .prepare('SELECT relative_path FROM managed_folders')
        .all() as Array<{ relative_path: string }>;
      const assets = openLibrary.connection
        .prepare("SELECT relative_file_path FROM assets WHERE location_kind = 'managed' AND deleted_at IS NULL")
        .all() as Array<{ relative_file_path: string }>;
      for (const folder of folders) {
        if (gitignoreMatchesPath(rules, folder.relative_path, 'folder')) {
          insert.run(folder.relative_path, 'folder');
        }
      }
      for (const asset of assets) {
        if (gitignoreMatchesPath(rules, asset.relative_file_path, 'asset')) {
          insert.run(asset.relative_file_path, 'asset');
        }
      }
      this.syncLinkedGitignoreHiddenAssets(openLibrary);
    });
    transaction();
    openLibrary.gitignoreText = migratedText;
    openLibrary.gitignoreMaterialized = true;
    // Empty linked directories (for example `1Test/.111`) have no managed_folders
    // row and no asset to write into linked_ignored_assets. Without this, the
    // navigation summary cache keeps showing those folders after `.*/` or a
    // right-click ignore (Serpent-c6d907).
    this.invalidateNavigationSummary(openLibrary);
    this.rebindCurrentNetworkMetadataCache(openLibrary);
  },

  invalidateNavigationSummary(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    openLibrary.navigationSummaryCache = undefined;
    openLibrary.folderCoverIndexCache = undefined;
    if (!hasTable(openLibrary.connection, 'browse_change_sequence')) return;
    openLibrary.connection.prepare(
      'UPDATE browse_change_sequence SET sequence = sequence + 1 WHERE library_id = ?',
    ).run(openLibrary.summary.libraryId);
  },

  /**
   * Serpent-c6d907: `.serpentignore` is the single ignore file. Linked assets
   * that match it are folded into `linked_ignored_assets` so browse/search SQL
   * hides them the same way linked-folder default rules already do. Default
   * `.git` / `node_modules` rules stay in `linked_folder_rules` and still win
   * here; removing a gitignore rule must not un-hide those.
   */
    syncLinkedGitignoreHiddenAssets(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    if (
      !hasTable(openLibrary.connection, 'linked_ignored_assets') ||
      !hasTable(openLibrary.connection, 'linked_folders')
    ) {
      return;
    }
    const now = new Date().toISOString();
    const hide = openLibrary.connection.prepare(
      'INSERT OR REPLACE INTO linked_ignored_assets(asset_id, ignored_at) VALUES (?, ?)',
    );
    const reveal = openLibrary.connection.prepare(
      'DELETE FROM linked_ignored_assets WHERE asset_id = ?',
    );
    const folders = openLibrary.connection
      .prepare('SELECT folder_id FROM linked_folders WHERE library_id = ?')
      .all(openLibrary.summary.libraryId) as Array<{ folder_id: string }>;
    const hasLinkedRules = hasTable(openLibrary.connection, 'linked_folder_rules');
    const loadRules = hasLinkedRules
      ? openLibrary.connection.prepare(
        `SELECT rule_id, action, target, pattern, enabled
           FROM linked_folder_rules WHERE folder_id = ? ORDER BY position`,
      )
      : null;
    for (const folder of folders) {
      const rules = loadRules
        ? (loadRules.all(folder.folder_id) as Array<{
          rule_id: string;
          action: 'include' | 'exclude';
          target: LinkedFolderRule['target'];
          pattern: string;
          enabled: number;
        }>).map((row) => ({
          ruleId: row.rule_id,
          action: row.action,
          target: row.target,
          pattern: row.pattern,
          enabled: row.enabled === 1,
        }))
        : [];
      const assets = openLibrary.connection.prepare(
        `SELECT a.asset_id, a.relative_file_path,
                EXISTS(SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id) AS ignored
           FROM assets a
          WHERE a.linked_folder_id = ? AND a.location_kind = 'linked' AND a.deleted_at IS NULL`,
      ).all(folder.folder_id) as Array<{
        asset_id: string;
        relative_file_path: string;
        ignored: number;
      }>;
      for (const asset of assets) {
        const ignored = this.linkedPathIsIgnored(asset.relative_file_path, rules)
          || this.isExplicitlyIgnored(
            openLibrary,
            'linked',
            folder.folder_id,
            asset.relative_file_path,
            'asset',
          );
        if (ignored && asset.ignored === 0) hide.run(asset.asset_id, now);
        else if (!ignored && asset.ignored === 1) reveal.run(asset.asset_id);
      }
    }
  },

  migrateLegacyManagedIgnoreRules(this: LibraryServiceHost, openLibrary: OpenLibrary, text: string): string {
    if (!hasTable(openLibrary.connection, 'explicit_ignored_paths')) return text;
    const legacyRows = openLibrary.connection
      .prepare(
        `SELECT relative_path, path_kind
           FROM explicit_ignored_paths
          WHERE location_kind = 'managed' AND linked_folder_id = ''
            AND path_kind IN ('asset', 'folder', 'extension')
          ORDER BY ignored_at, relative_path, path_kind`,
      )
      .all() as Array<{
        relative_path: string;
        path_kind: 'asset' | 'folder' | 'extension';
      }>;
    if (legacyRows.length === 0) return text;

    const lines = text.split(/\r?\n/u);
    const existing = new Set(lines.map((line) => line.trimEnd()));
    let changed = false;
    for (const row of legacyRows) {
      let rule: string | undefined;
      try {
        rule = this.managedGitignoreRule(row.relative_path, row.path_kind);
      } catch {
        // A malformed legacy row must not prevent the rest of the library
        // from opening; valid rows are still promoted to the config file.
        continue;
      }
      if (rule === undefined || existing.has(rule)) continue;
      while (lines.at(-1) === '') lines.pop();
      lines.push(rule);
      existing.add(rule);
      changed = true;
    }
    return changed ? `${lines.join('\n')}\n` : text;
  },

  /** Cheap liveness check for callers that must not open or mutate state. */
    isLibraryOpen(this: LibraryServiceHost, libraryId: string): boolean {
    try {
      this.requireOpenLibrary(libraryId);
      return true;
    } catch {
      return false;
    }
  },

  /** Serpent-2cc492: open-state probe for the worker-runtime startup gate. */
    hasOpenLibrary(this: LibraryServiceHost, libraryId: string): boolean {
    return this.openById.has(libraryId);
  },

  reconcileLinkedWatchersForLibrary(this: LibraryServiceHost, libraryId: string): void {
    this.reconcileLinkedWatchers(this.requireOpenLibrary(libraryId));
  },

  requireOpenLibrary(this: LibraryServiceHost, libraryId: string): OpenLibrary {
    const openLibrary = this.openById.get(libraryId);
    if (!openLibrary) throw new LibraryServiceError('LIBRARY_NOT_OPEN');
    if (!this.sqlitePrimaryIsOpen(openLibrary)) {
      this.evictDeadOpenLibrary(libraryId, openLibrary);
      throw new LibraryServiceError('LIBRARY_NOT_OPEN');
    }
    this.syncGitignore(openLibrary);
    return openLibrary;
  },

  /**
   * `openById` membership must mean the better-sqlite3 primary is still open.
   * Network libraries wrap that primary in two adapters; checking the wrapper
   * object's own `open` flag is not enough because the wrapper does not
   * forward it.
   */
    sqlitePrimaryIsOpen(this: LibraryServiceHost, openLibrary: OpenLibrary): boolean {
    const primary = openLibrary.networkMetadataCache?.readThrough.primaryConnection
      ?? openLibrary.connection;
    return (primary as { open?: boolean }).open !== false;
  },

  sqliteConnectionIsRegisteredPrimary(this: LibraryServiceHost, connection: DatabaseConnection | undefined): boolean {
    if (!connection) return false;
    for (const openLibrary of this.openById.values()) {
      if (openLibrary.connection === connection || openLibrary.writeConnection === connection) {
        return true;
      }
      const primary = openLibrary.networkMetadataCache?.readThrough.primaryConnection;
      if (primary === connection) return true;
    }
    return false;
  },

  findLibraryIdOwningSqliteConnection(this: LibraryServiceHost, 
    connection: DatabaseConnection | undefined,
  ): string | undefined {
    if (!connection) return undefined;
    for (const [libraryId, openLibrary] of this.openById) {
      if (openLibrary.connection === connection || openLibrary.writeConnection === connection) {
        return libraryId;
      }
      if (openLibrary.networkMetadataCache?.readThrough.primaryConnection === connection) {
        return libraryId;
      }
    }
    return undefined;
  },

  /**
   * Drop a handle whose SQLite primary is already closed. Do not run cancelJobs
   * or checkpoint — those need a live connection and would throw TypeError.
   */
    evictDeadOpenLibrary(this: LibraryServiceHost, libraryId: string, openLibrary: OpenLibrary): void {
    this.cancelDeferredOpenMaintenance(libraryId);
    this.cancelOpenBackgroundReconciliation(libraryId);
    const backupTimer = this.databaseBackupTimers.get(libraryId);
    if (backupTimer) {
      clearTimeout(backupTimer);
      this.databaseBackupTimers.delete(libraryId);
    }
    try { this.stopAssetWatcher(libraryId); } catch { /* handle is already unusable */ }
    try { this.stopLinkedWatchers(libraryId); } catch { /* handle is already unusable */ }
    try { openLibrary.changeSubscription.stop(); } catch { /* handle is already unusable */ }
    this.activeSyncSessions.delete(libraryId);
    this.openById.delete(libraryId);
    this.openIdByPath.delete(openLibrary.summary.libraryPath);
    this.invalidateArtifactPathCache(libraryId);
    this.artifactDescriptorCache.invalidateLibrary(libraryId);
    this.browseSessionStore.invalidateLibrary(libraryId);
    this.dropPreparedStatementCache(libraryId);
    // Closing can fail while recovering a damaged catalog. Eviction must
    // release both handles before the repair ladder tries to replace it.
    closeIgnoringFailure(openLibrary.connection);
    if (openLibrary.writeConnection !== openLibrary.connection) {
      closeIgnoringFailure(openLibrary.writeConnection);
    }
    this.clearTextAssetPreviewCache(libraryId);
    this.autoRepairAttemptedByLibrary.delete(libraryId);
    this.autoRepairProbeFailedAtByLibrary.delete(libraryId);
    this.autoAnalysisSuppressedAssetIds.delete(libraryId);
    this.interactiveIdleUntilByLibrary.delete(libraryId);
    this.diagnose(
      'library.handle.evicted-closed-primary',
      new LibraryServiceError('LIBRARY_NOT_OPEN'),
      { libraryId },
    );
  },

  probeCatalogIdentity(this: LibraryServiceHost, canonicalPath: string): string | undefined {
    let probe: DatabaseConnection | undefined;
    try {
      probe = openConfiguredDatabase(
        databasePath(canonicalPath),
        this.options.sqliteBusyTimeoutMsForTests,
        { readonly: true },
      );
      return readLibraryIdentity(probe, { skipQuickCheck: true }).library_id;
    } catch {
      return undefined;
    } finally {
      closeIgnoringFailure(probe);
    }
  },

  /**
   * Serpent-4bdd26: prepared statement memoized per (library, SQL text).
   * Statements live as long as the connection; the cache entry is dropped
   * when the library closes. Use only for hot per-row queries — one-off
   * DDL/DML stays on plain `.prepare()`.
   */
    prepareCached<T>(this: LibraryServiceHost, openLibrary: OpenLibrary, sql: string): T {
    const key = `${openLibrary.summary.libraryId}\u0000${sql}`;
    let statement = this.preparedStatementCache.get(key);
    if (statement === undefined) {
      statement = openLibrary.connection.prepare(sql);
      this.preparedStatementCache.set(key, statement);
    }
    return statement as T;
  },

  dropPreparedStatementCache(this: LibraryServiceHost, libraryId: string): void {
    const prefix = `${libraryId}\u0000`;
    for (const key of this.preparedStatementCache.keys()) {
      if (key.startsWith(prefix)) this.preparedStatementCache.delete(key);
    }
  },

  /**
   * Reject mutations before they can touch the filesystem. Inspection-only
   * handles (openLibraryReadOnly) still set readOnly; Desktop open paths
   * never do. File operations happen before their metadata transaction, so
   * relying on SQLite to reject the later write could leave disk and DB
   * inconsistent.
   */
    assertLibraryWritable(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    if (openLibrary.readOnly) throw new LibraryServiceError('LIBRARY_READ_ONLY');
  },

  /**
   * Acquire the durable, per-library writer lease used by Desktop, scripts and
   * MCP. Callers must release the returned handle in a `finally` block.
   * Read-only operations intentionally do not take this lease.
   */
    acquireWriteLease(this: LibraryServiceHost, 
    libraryId: string,
    options?: AcquireLibraryWriteLeaseOptions,
  ): Promise<LibraryWriteLease> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return new LibraryWriteCoordinator(openLibrary.writeConnection, libraryId).acquire(options);
  },

  /** True while the writer lease is taken, so `acquireWriteLease` would wait. */
    hasLiveWriteLease(this: LibraryServiceHost, libraryId: string): boolean {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return new LibraryWriteCoordinator(openLibrary.writeConnection, libraryId).hasLiveWriteLease();
  },

  /**
   * Claim a long-running Job with a durable owner/fencing token. The caller
   * must heartbeat while external work is in progress and assert ownership
   * before every persisted state transition.
   */
    acquireJobLease(this: LibraryServiceHost, 
    libraryId: string,
    jobId: string,
    options?: AcquireLibraryWriteLeaseOptions,
  ): Promise<LibraryJobLease> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return new LibraryWriteCoordinator(openLibrary.writeConnection, libraryId).claimJob(jobId, options);
  },

  /**
   * Execute a synchronous, metadata-only command inside a real SQLite
   * `BEGIN IMMEDIATE` transaction and an observable per-library lease.
   *
   * The transaction is the fencing boundary: while it is open no second
   * database connection can replace the lease and then interleave a write if
   * this operation outlives its nominal lease duration. File/network/media
   * work must never use this helper; those paths need their own recoverable
   * job phases.
   */
    async runBoundedWrite<T>(this: LibraryServiceHost, 
    libraryId: string,
    operation: () => T,
    options?: AcquireLibraryWriteLeaseOptions,
  ): Promise<T> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const coordinator = new LibraryWriteCoordinator(openLibrary.writeConnection, libraryId);
    const lease = await coordinator.acquire(options);
    try {
      this.options.beforeBoundedWriteTransaction?.(libraryId);
      const transaction = openLibrary.connection.transaction(() => {
        // Acquisition happens before BEGIN IMMEDIATE so the caller can wait
        // until its configurable timeout for a live owner to finish. Renew
        // again inside SQLite's writer mutex to prove this owner is still
        // current and to keep the lease alive for the fenced mutation.
        lease.renew();
        return operation();
      });
      return transaction.immediate();
    } catch (error) {
      if (isSQLiteWriteContention(error)) {
        throw new LibraryWriteCoordinatorError(
          'Another Serpent session is updating this library.',
          'timed-out',
        );
      }
      throw error;
    } finally {
      // Release after COMMIT/ROLLBACK. Releasing inside the transaction would
      // make the persisted lease invisible before the database write lock is
      // released, reopening a small cross-process race at the boundary.
      try {
        lease.release();
      } catch (error) {
        // Never let best-effort cleanup replace the operation's public
        // outcome. If a non-cooperating legacy writer grabbed SQLite between
        // COMMIT/ROLLBACK and this DELETE, the persisted expiry remains the
        // crash-recovery fallback; record the precise cause for diagnostics.
        this.diagnose('write-lease.release', error, { libraryId });
      }
    }
  },

  /** Return the durable mutation sequence for cross-process refresh cursors. */
    getChangeSequence(this: LibraryServiceHost, libraryId: string): number {
    const openLibrary = this.requireOpenLibrary(libraryId);
    try {
      return new LibraryWriteCoordinator(openLibrary.writeConnection, libraryId).currentChangeSequence();
    } catch (error) {
      throw serviceError(error, 'LIBRARY_CORRUPT');
    }
  },

  /**
   * Browse-only invalidation fence. Job progress and artifact commits use the
   * broad library sequence, but they must not make an active BrowseSession
   * stale while the user is scrolling through the same ordered scope.
   */
    getBrowseChangeSequence(this: LibraryServiceHost, libraryId: string): number {
    const openLibrary = this.requireOpenLibrary(libraryId);
    try {
      const row = openLibrary.connection
        .prepare(
          'SELECT sequence FROM browse_change_sequence WHERE library_id = ?',
        )
        .get(libraryId) as { sequence: number } | undefined;
      if (!row || !Number.isSafeInteger(row.sequence) || row.sequence < 0) {
        throw new Error('The browse change sequence is missing or invalid.');
      }
      return row.sequence;
    } catch (error) {
      throw serviceError(error, 'LIBRARY_CORRUPT');
    }
  },

  /**
   * Return the durable RAW metadata admission cursor for Worker restart
   * recovery.  Older/leniently opened libraries simply have no state row and
   * fall back to the bounded probe path.
   */
    getRawMetadataBackfillAdmissionState(this: LibraryServiceHost, 
    libraryId: string,
  ): RawMetadataBackfillAdmissionState | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (!hasRawMetadataBackfillStateSchema(openLibrary.connection)) {
      return null;
    }
    const row = openLibrary.connection
      .prepare(
        `SELECT token, cursor_asset_id, exhausted, updated_at
           FROM raw_metadata_backfill_state
          WHERE library_id = ?`,
      )
      .get(libraryId) as {
        token: string;
        cursor_asset_id: string | null;
        exhausted: number;
        updated_at: string;
      } | undefined;
    if (!row || row.token.length === 0) return null;
    return {
      token: row.token,
      cursorAssetId: row.cursor_asset_id,
      exhausted: row.exhausted === 1,
      updatedAt: row.updated_at,
    };
  },

  rawMetadataBackfillToken(this: LibraryServiceHost, openLibrary: OpenLibrary): string | null {
    try {
      const browse = openLibrary.connection
        .prepare('SELECT sequence FROM browse_change_sequence WHERE library_id = ?')
        .get(openLibrary.summary.libraryId) as { sequence: number } | undefined;
      if (
        !browse
        || !Number.isSafeInteger(browse.sequence)
        || browse.sequence < 0
      ) return null;
      return String(browse.sequence);
    } catch {
      return null;
    }
  },

  rawMetadataBackfillPostTokenMatchesOwnWrites(this: LibraryServiceHost, 
    beforeToken: string | null,
    afterToken: string,
  ): boolean {
    // Job status/insert writes do not advance browse_change_sequence. An exact
    // equality check therefore accepts our own queue writes while rejecting a
    // concurrent catalog or ignore-rule mutation.
    return beforeToken !== null && beforeToken === afterToken;
  },

  persistRawMetadataBackfillAdmissionState(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    state: RawMetadataBackfillAdmissionState,
  ): void {
    if (!hasRawMetadataBackfillStateSchema(openLibrary.connection)) return;
    openLibrary.connection
      .prepare(
        `INSERT INTO raw_metadata_backfill_state
           (library_id, token, cursor_asset_id, exhausted, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET
           token = excluded.token,
           cursor_asset_id = excluded.cursor_asset_id,
           exhausted = excluded.exhausted,
           updated_at = excluded.updated_at`,
      )
      .run(
        openLibrary.summary.libraryId,
        state.token,
        state.cursorAssetId,
        state.exhausted ? 1 : 0,
        new Date().toISOString(),
      );
  },
};
