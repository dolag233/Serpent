import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { settingsEditorGroup } from '../shared/plugin-ui-descriptor';

import {
  type PluginCommunityCatalogSnapshot,
  type PluginCommunityPluginSummary,
  type PluginManagerPackageSummary,
  type PluginManagerPluginSettingSection,
  type PluginManagerResolutionCandidate,
  type PluginManagerResolutionSummary,
  type PluginManagerResponse,
  type PluginManagerSourceSummary,
  type PluginManagerRequest,
  type PluginLocalInstallSourceKind,
  pluginManagerRequestSchema,
} from '../shared/plugin-manager-api';
import {
  createGitHubPluginClient,
  type InstalledPluginPackage,
  type PluginInstalledPackageStatus,
  PluginPackageManagerError,
} from './plugin-package-manager';
import type { PluginPackageManager } from './plugin-package-manager';
import type { PluginActivationCoordinator } from './plugin-activation-coordinator';
import {
  compareSemver,
  parseSemver,
  getPluginSettingDefault,
  isValidSemverRange,
  pluginManifestSchema,
  satisfiesSemverRange,
  type PluginManifest,
  type PluginSettingValue,
} from '../plugins/plugin-manifest';
import { diffPluginPermissions } from '../plugins/plugin-permission-catalog';
import { calculatePluginDataFootprint, cleanupPluginData } from './plugin-data-cleanup';
import type { PluginCrashAttributionStore } from './plugin-crash-attribution-store';
import {
  currentPluginPlatformToken,
  selectPluginReleaseAsset,
} from '../plugins/plugin-release-asset';
import {
  buildPluginCommunityMediaUrl,
  communityPluginAuthor,
  pluginCommunityRawAssetUrl,
} from '../plugins/plugin-community-readme';
import type { PluginCommunityCatalogStore } from './plugin-community-catalog-store';
import { selectCommunityRelease, type PluginCommunityEntry } from '../plugins/plugin-community-catalog';
import {
  PluginSettingsStoreError,
} from './plugin-settings-store';
import type { PluginSettingsSnapshot, PluginSettingsStore } from './plugin-settings-store';
import { type PluginStorageStore, PluginStorageStoreError } from './plugin-storage-store';
import type { PluginMcpExposureStore } from './plugin-mcp-exposure-store';
import { createPluginUiUrl } from './plugin-ui-assets';
import { PluginInstallCancelledError, PluginInstallOperation } from './plugin-install-operation';
import type { PluginInstallProgress } from '../shared/plugin-install-progress';
import type {
  PluginMediaProviderInput,
  PluginMediaProviderResult,
  PluginMetadataProviderInput,
  PluginMetadataProviderResult,
  PluginImportProviderInput,
  PluginImportProviderResult,
  PluginExportProviderInput,
  PluginExportProviderResult,
  PluginAiProviderInput,
  PluginAiProviderResult,
  PluginSearchSchedulerInput,
  PluginSearchSchedulerResult,
} from './plugin-provider-scheduler';

function pluginFailureResponse(error: unknown): Extract<PluginManagerResponse, { ok: false }> {
  if (error instanceof PluginPackageManagerError) {
    return {
      ok: false,
      code: 'operation-failed',
      failureCode: error.code,
      message: error.message,
    };
  }
  if (error instanceof PluginSettingsStoreError) {
    return {
      ok: false,
      code: 'operation-failed',
      failureCode: error.code,
      message: error.message,
    };
  }
  if (error instanceof PluginStorageStoreError) {
    return {
      ok: false,
      code: 'operation-failed',
      failureCode: error.code,
      message: error.message,
    };
  }
  return { ok: false, code: 'operation-failed' };
}

function pluginCommandFailureMessage(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const redacted = value.trim()
    .replace(/(?:\/private)?\/(?:Users|var|tmp|home|Volumes)\/\S+/gu, '[PATH_REDACTED]')
    .replace(/[A-Za-z]:\\\S+/gu, '[PATH_REDACTED]');
  return redacted.length === 0 ? undefined : redacted.slice(0, 2_000);
}

export interface PluginPackageIpcOptions {
  manager: PluginPackageManager;
  communityCatalog?: PluginCommunityCatalogStore;
  activationCoordinator?: PluginActivationCoordinator;
  settingsStore?: PluginSettingsStore;
  storageStore?: PluginStorageStore;
  mcpExposureStore?: PluginMcpExposureStore;
  crashAttributionStore?: PluginCrashAttributionStore;
  currentSessionId?: string;
  resolveLibraryDirectory(libraryId: string): Promise<string | undefined>;
  /** Main-owned native picker. It must never return a value to Renderer. */
  chooseLocalPackage(sourceKind: PluginLocalInstallSourceKind): Promise<string | undefined>;
  /** Main-only event sink; payloads are already Renderer-safe and path-free. */
  notifyInstallProgress?(event: PluginInstallProgress): void;
  /** Reveal an installed package directory in the OS file manager. Path stays in Main. */
  revealPackageDirectory?(absoluteDirectory: string): void;
  /**
   * Called after a successful mutation that can change which packages should
   * be active. Main uses this to refresh the Standard Plugin Host without
   * requiring a full library reopen.
   */
  afterMutation?: (context: {
    requestType: PluginManagerRequest['type'];
    libraryId?: string;
    libraryDirectory?: string;
  }) => Promise<void>;
  searchProviders?: (input: PluginSearchSchedulerInput) => Promise<PluginSearchSchedulerResult>;
  mediaProvider?: (input: PluginMediaProviderInput) => Promise<PluginMediaProviderResult>;
  metadataProvider?: (input: PluginMetadataProviderInput) => Promise<PluginMetadataProviderResult>;
  importProvider?: (input: PluginImportProviderInput) => Promise<PluginImportProviderResult>;
  exportProvider?: (input: PluginExportProviderInput) => Promise<PluginExportProviderResult>;
  aiProvider?: (input: PluginAiProviderInput) => Promise<PluginAiProviderResult>;
  pluginAssetData?: (input: {
    operation: 'get' | 'set' | 'delete' | 'list';
    libraryId: string;
    assetId: string;
    pluginId: string;
    key?: string;
    value?: unknown;
  }) => Promise<
    | { ok: true; value?: unknown | null; deleted?: boolean; keys?: string[] }
    | { ok: false; failureCode?: string; message?: string }
  >;
  fetchImpl?: typeof fetch;
  logger?: { error(scope: string, error: unknown, context?: Record<string, unknown>): void };
}

function sourceSummary(source: InstalledPluginPackage['lock']['source']): PluginManagerSourceSummary {
  if (source.kind === 'github') {
    return {
      kind: source.kind,
      repository: source.repository,
      ref: source.ref,
      commitSha: source.commitSha,
      ...(source.channel === undefined ? {} : { channel: source.channel }),
    };
  }
  return { kind: source.kind };
}

function packageTrust(entry: PluginInstalledPackageStatus): 'trusted' | 'denied' | 'untrusted' {
  if (entry.status === 'invalid') return 'untrusted';
  // User-scope code is installed by the local user and does not undergo the
  // cross-device library trust gate. Library packages still require a device
  // decision before resolution can activate them.
  if (entry.package.scope === 'user') return 'trusted';
  return entry.trust?.decision ?? 'untrusted';
}

function summary(entry: PluginInstalledPackageStatus): PluginManagerPackageSummary {
  if (entry.status === 'invalid') {
    return {
      pluginId: entry.package.pluginId,
      version: entry.package.version,
      name: entry.package.pluginId,
      description: 'Package verification failed.',
      packageHash: entry.package.packageHash,
      runtimeMode: 'restricted',
      permissions: [],
      source: sourceSummary(entry.package.source),
      sourceFingerprint: entry.package.sourceFingerprint,
      scope: entry.scope,
      status: 'invalid',
      trust: 'untrusted',
      hasSettingsUi: false,
      errorCode: entry.errorCode,
    };
  }
  const settingsCount = entry.package.manifest.contributes.settings.length
    + entry.package.manifest.contributes.views.filter((view) => view.location === 'settings').length;
  return {
    pluginId: entry.package.lock.pluginId,
    version: entry.package.lock.version,
    name: entry.package.manifest.name,
    description: entry.package.manifest.description,
    ...(entry.package.manifest.locales === undefined ? {} : { locales: entry.package.manifest.locales }),
    packageHash: entry.package.lock.packageHash,
    runtimeMode: entry.package.manifest.runtime.mode,
    permissions: [...entry.package.manifest.permissions],
    source: sourceSummary(entry.package.lock.source),
    sourceFingerprint: entry.package.lock.sourceFingerprint,
    scope: entry.package.scope,
    status: 'valid',
    trust: packageTrust(entry),
    hasSettingsUi: settingsCount > 0,
  };
}

function candidateSummary(
  pluginPackage: InstalledPluginPackage,
  trust: 'trusted' | 'denied' | 'untrusted',
): PluginManagerResolutionCandidate {
  return {
    scope: pluginPackage.scope,
    version: pluginPackage.lock.version,
    packageHash: pluginPackage.lock.packageHash,
    runtimeMode: pluginPackage.manifest.runtime.mode,
    permissions: [...pluginPackage.manifest.permissions],
    source: sourceSummary(pluginPackage.lock.source),
    trust,
  };
}

function trustForPackage(
  pluginPackage: InstalledPluginPackage,
  packageSummaries: readonly PluginManagerPackageSummary[],
): 'trusted' | 'denied' | 'untrusted' {
  return packageSummaries.find((entry) => entry.packageHash === pluginPackage.lock.packageHash
    && entry.scope === pluginPackage.scope)?.trust
    ?? (pluginPackage.scope === 'user' ? 'trusted' : 'untrusted');
}

function resolutionSummary(
  result: Awaited<ReturnType<PluginPackageManager['resolve']>>,
  packageSummaries: readonly PluginManagerPackageSummary[],
  requestedPluginId: string,
): PluginManagerResolutionSummary {
  if (result.status === 'not-installed') return { status: 'not-installed', pluginId: requestedPluginId };
  if (result.status === 'disabled') {
    return result.reason === 'quarantined'
      ? {
        status: 'disabled',
        pluginId: requestedPluginId,
        reason: result.reason,
        version: result.package.lock.version,
        packageHash: result.package.lock.packageHash,
      }
      : { status: 'disabled', pluginId: requestedPluginId, reason: result.reason };
  }
  if (result.status === 'conflict') {
    return {
      status: 'conflict',
      pluginId: requestedPluginId,
      candidates: [
        candidateSummary(result.global, trustForPackage(result.global, packageSummaries)),
        candidateSummary(result.library, trustForPackage(result.library, packageSummaries)),
      ],
    };
  }
  if (result.status === 'resolved') {
    return {
      status: 'resolved',
      pluginId: result.package.lock.pluginId,
      version: result.package.lock.version,
      packageHash: result.package.lock.packageHash,
      selection: result.selection,
    };
  }
  if (result.status === 'awaiting-trust') {
    return {
      status: 'awaiting-trust',
      pluginId: result.package.lock.pluginId,
      version: result.package.lock.version,
      packageHash: result.package.lock.packageHash,
      selection: result.selection,
      reason: result.reason,
    };
  }
  return {
    status: 'requires-confirmation',
    pluginId: result.current.lock.pluginId,
    reason: result.reason,
    current: candidateSummary(result.current, trustForPackage(result.current, packageSummaries)),
    ...(result.candidate === undefined ? {} : {
      candidate: candidateSummary(result.candidate, trustForPackage(result.candidate, packageSummaries)),
    }),
  };
}

async function fetchRemotePluginManifest(
  repository: string,
  ref: string,
  fetchImpl: typeof fetch | undefined,
): Promise<PluginManifest | undefined> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== 'function') return undefined;
  try {
    const url = pluginCommunityRawAssetUrl(repository, ref, 'serpent-plugin.json');
    if (url === undefined) return undefined;
    const response = await fetcher(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) return undefined;
    const raw = await response.json();
    const parsed = pluginManifestSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function libraryDirectoryFor(
  request: { type?: string; scope?: unknown; libraryId?: string },
  options: PluginPackageIpcOptions,
): Promise<string | undefined> {
  if (request.libraryId === undefined) return undefined;
  if (
    request.scope === 'user'
    && request.type !== 'plugin-manager.uninstall-footprint'
    && request.type !== 'plugin-manager.uninstall'
    && request.type !== 'plugin-manager.install-community'
    && request.type !== 'plugin-manager.disable-crashed-plugin'
  ) {
    return undefined;
  }
  return options.resolveLibraryDirectory(request.libraryId);
}

async function packageForTrust(
  pluginId: string,
  packageHash: string,
  scope: 'user' | 'library',
  libraryDirectory: string | undefined,
  options: PluginPackageIpcOptions,
): Promise<InstalledPluginPackage | undefined> {
  const packages = await options.manager.listInstalled({ scope, libraryDirectory });
  const match = packages.find((entry) => entry.status === 'valid'
    && entry.package.lock.pluginId === pluginId
    && entry.package.lock.packageHash === packageHash);
  return match?.status === 'valid' ? match.package : undefined;
}

async function resolvedManifestForSettings(
  request: {
    pluginId: string;
    scope: 'user' | 'library';
    libraryId?: string;
  },
  libraryDirectory: string | undefined,
  options: PluginPackageIpcOptions,
): Promise<{ manifest: PluginManifest; libraryId: string; libraryDirectory: string } | undefined> {
  if (request.scope === 'library') {
    if (request.libraryId === undefined || libraryDirectory === undefined) return undefined;
    const resolution = await options.manager.resolve({
      libraryId: request.libraryId,
      libraryDirectory,
      pluginId: request.pluginId,
    });
    if (resolution.status === 'resolved' || resolution.status === 'awaiting-trust') {
      return {
        manifest: resolution.package.manifest,
        libraryId: request.libraryId,
        libraryDirectory,
      };
    }
    const installed = await options.manager.listInstalled({ scope: 'library', libraryDirectory });
    const valid = installed
      .filter((entry): entry is PluginInstalledPackageStatus & { status: 'valid' } => entry.status === 'valid')
      .filter((entry) => entry.package.lock.pluginId === request.pluginId)
      .sort((left, right) => right.package.lock.version.localeCompare(left.package.lock.version));
    const newest = valid[0]?.package;
    if (newest === undefined) return undefined;
    return {
      manifest: newest.manifest,
      libraryId: request.libraryId,
      libraryDirectory,
    };
  }
  const installed = await options.manager.listInstalled({ scope: 'user' });
  const valid = installed
    .filter((entry): entry is PluginInstalledPackageStatus & { status: 'valid' } => entry.status === 'valid')
    .filter((entry) => entry.package.lock.pluginId === request.pluginId)
    .sort((left, right) => right.package.lock.version.localeCompare(left.package.lock.version));
  const newest = valid[0]?.package;
  if (newest === undefined) return undefined;
  return {
    manifest: newest.manifest,
    libraryId: 'user-default',
    libraryDirectory: '',
  };
}

function settingsLayerForScope(scope: 'user' | 'library'): 'user-default' | 'library' {
  return scope === 'user' ? 'user-default' : 'library';
}

async function mirrorSettingToPluginStorage(input: {
  options: PluginPackageIpcOptions;
  scope: 'user' | 'library';
  pluginId: string;
  libraryId: string;
  libraryDirectory: string;
  settingId: string;
  value: PluginSettingValue;
}): Promise<void> {
  const storage = input.options.storageStore;
  if (storage === undefined) return;
  const storageScope = input.scope === 'user' ? 'user' as const : 'library' as const;
  if (storageScope === 'library' && input.libraryDirectory === '') return;
  await storage.set({
    scope: storageScope,
    pluginId: input.pluginId,
    libraryId: input.libraryId,
    libraryDirectory: input.libraryDirectory,
    key: `settings.${input.settingId}`,
    value: input.value,
  });
}

async function getPluginSettingsSections(
  request: Extract<PluginManagerRequest, { type: 'plugin-manager.get-plugin-settings' }>,
  libraryDirectory: string | undefined,
  options: PluginPackageIpcOptions,
): Promise<{ sections: PluginManagerPluginSettingSection[]; diagnostics: PluginSettingsSnapshot['diagnostics'] } | undefined> {
  const resolved = await resolvedManifestForSettings(request, libraryDirectory, options);
  const store = options.settingsStore;
  if (resolved === undefined || store === undefined) return undefined;
  const snapshot = await store.getEffective({
    libraryId: resolved.libraryId,
    libraryDirectory: resolved.libraryDirectory,
    manifest: resolved.manifest,
  });
  const editor = settingsEditorGroup(resolved.manifest.contributes.ui);
  const editorOnly = new Set(editor?.items.map(item => item.settingId));
  return {
    sections: resolved.manifest.contributes.settings.map((setting) => ({
      id: setting.id,
      ...(editorOnly.has(setting.id) ? { editorOnly: true as const } : {}),
      title: setting.title,
      ...(setting.titleLocales === undefined ? {} : { titleLocales: setting.titleLocales }),
      type: setting.type,
      ...(setting.description === undefined ? {} : { description: setting.description }),
      ...(setting.descriptionLocales === undefined
        ? {}
        : { descriptionLocales: setting.descriptionLocales }),
      ...(setting.type === 'select' ? { options: setting.options } : {}),
      default: getPluginSettingDefault(setting),
      ...((setting.type === 'number' || setting.type === 'slider') && setting.minimum !== undefined
        ? { minimum: setting.minimum }
        : {}),
      ...((setting.type === 'number' || setting.type === 'slider') && setting.maximum !== undefined
        ? { maximum: setting.maximum }
        : {}),
      ...((setting.type === 'number' || setting.type === 'slider') && setting.step !== undefined
        ? { step: setting.step }
        : {}),
      value: snapshot.values[setting.id] ?? getPluginSettingDefault(setting),
    })),
    diagnostics: snapshot.diagnostics,
  };
}

async function setPluginSettingValue(
  request: Extract<PluginManagerRequest, { type: 'plugin-manager.set-plugin-setting' }>,
  libraryDirectory: string | undefined,
  options: PluginPackageIpcOptions,
): Promise<boolean> {
  const resolved = await resolvedManifestForSettings(request, libraryDirectory, options);
  const store = options.settingsStore;
  if (resolved === undefined || store === undefined) return false;
  const layer = settingsLayerForScope(request.scope);
  await store.set({
    layer,
    libraryId: resolved.libraryId,
    libraryDirectory: resolved.libraryDirectory,
    manifest: resolved.manifest,
    settingId: request.settingId,
    value: request.value,
  });
  try {
    await mirrorSettingToPluginStorage({
      options,
      scope: request.scope,
      pluginId: request.pluginId,
      libraryId: resolved.libraryId,
      libraryDirectory: resolved.libraryDirectory,
      settingId: request.settingId,
      value: request.value,
    });
  } catch (error) {
    if (error instanceof PluginSettingsStoreError) throw error;
    options.logger?.error('plugin.settings.storage-mirror', error, {
      pluginId: request.pluginId,
      settingId: request.settingId,
    });
  }
  return true;
}

/** Returns false for a deliberately cancelled native picker. */
async function installLocal(
  request: Extract<PluginManagerRequest, { type: 'plugin-manager.install-local' }>,
  libraryDirectory: string | undefined,
  options: PluginPackageIpcOptions,
): Promise<boolean> {
  const selected = await options.chooseLocalPackage(request.sourceKind);
  if (selected === undefined) return false;
  const source = {
    kind: 'local-directory' as const,
    // A lock never records the local path. The hash keeps ordinary updates
    // source-stable without disclosing it through a Renderer-facing response.
    fingerprint: `local:${createHash('sha256').update(selected).digest('hex')}`,
  };
  const selectedStats = await stat(selected);
  if (selectedStats.isDirectory()) {
    await options.manager.installFromDirectory({
      directory: selected,
      scope: request.scope,
      libraryDirectory,
      source,
    });
    return true;
  }
  if (path.extname(selected).toLowerCase() !== '.zip') {
    throw new PluginPackageManagerError('PLUGIN_ARCHIVE_INVALID', 'Select a plugin directory or ZIP package.');
  }
  await options.manager.installFromArchive({
    archive: await readFile(selected),
    scope: request.scope,
    libraryDirectory,
    source: { kind: 'local-package', fingerprint: source.fingerprint },
  });
  return true;
}

function isCommunityEntrySerpentVersionCompatible(
  minSerpent: string | undefined,
  serpentVersion: string,
): boolean {
  if (minSerpent === undefined) return true;
  if (!isValidSemverRange(minSerpent)) return false;
  return satisfiesSemverRange(serpentVersion, minSerpent);
}

function communityPluginSummary(
  source: PluginCommunityEntry,
  serpentVersion: string,
): PluginCommunityPluginSummary {
  const platformToken = currentPluginPlatformToken();
  const entry = selectCommunityRelease(source, serpentVersion, platformToken);
  const compatibility = [source, ...(source.releases ?? [])]
    .sort((a, b) => compareSemver(parseSemver(b.version)!, parseSemver(a.version)!))
    .map(pin => ({
      version: pin.version,
      range: pin.minSerpent ?? '*',
      platforms: pin.assets.map(asset => asset.platform),
    }));
  const selected = selectPluginReleaseAsset(
    entry.assets.map((asset) => ({ name: asset.fileName })),
    platformToken,
    { pluginId: entry.id, version: entry.version },
  );
  const selectedAsset = selected === undefined
    ? undefined
    : entry.assets.find((item) => item.fileName === selected.name);
  const hasPlatformAsset = selectedAsset !== undefined;
  const versionCompatible = isCommunityEntrySerpentVersionCompatible(entry.minSerpent, serpentVersion);
  const compatible = hasPlatformAsset && versionCompatible;
  const incompatibilityReason: PluginCommunityPluginSummary['incompatibilityReason'] = compatible
    ? undefined
    : !hasPlatformAsset
      ? 'platform'
      : 'serpent-version';
  const repository = `https://github.com/${entry.repo}`;
  const rawIconUrl = entry.icon === undefined
    ? undefined
    : entry.icon.startsWith('https://')
      ? entry.icon
      : pluginCommunityRawAssetUrl(repository, entry.releaseTag, entry.icon);
  const iconUrl = rawIconUrl === undefined ? undefined : buildPluginCommunityMediaUrl(rawIconUrl);
  return {
    pluginId: entry.id,
    tier: entry.tier,
    repository,
    releaseTag: entry.releaseTag,
    version: entry.version,
    runtimeMode: entry.runtimeMode,
    ...(entry.minSerpent === undefined ? {} : { minSerpent: entry.minSerpent }),
    author: communityPluginAuthor(entry),
    ...(iconUrl === undefined ? {} : { iconUrl }),
    name: entry.name,
    description: entry.description,
    platforms: entry.assets.map((asset) => asset.platform),
    compatible,
    ...(compatibility.length > 1 ? { compatibility } : {}),
    ...(incompatibilityReason === undefined ? {} : { incompatibilityReason }),
    ...(selectedAsset?.sizeBytes === undefined ? {} : { downloadSizeBytes: selectedAsset.sizeBytes }),
  };
}

function toCommunityCatalogSnapshot(
  snapshot: Awaited<ReturnType<PluginCommunityCatalogStore['load']>>,
  serpentVersion: string,
): PluginCommunityCatalogSnapshot {
  return {
    stale: snapshot.stale,
    ...(snapshot.fetchedAt === undefined ? {} : { fetchedAt: snapshot.fetchedAt }),
    plugins: snapshot.catalog.plugins.map((entry) => communityPluginSummary(entry, serpentVersion)),
    removed: snapshot.catalog.removed.map((entry) => ({
      pluginId: entry.id,
      reason: entry.reason,
    })),
    ...(snapshot.errorCode === undefined ? {} : { errorCode: snapshot.errorCode }),
  };
}

function libraryIdFor(request: PluginManagerRequest): string | undefined {
  return request.type === 'plugin-manager.resolve'
    || request.type === 'plugin-manager.reload'
    ? ('libraryId' in request ? request.libraryId : undefined)
    : 'libraryId' in request ? request.libraryId : undefined;
}

export function createPluginPackageRequestHandler(options: PluginPackageIpcOptions) {
  const installOperations = new Map<string, PluginInstallOperation>();
  return async (input: unknown): Promise<PluginManagerResponse> => {
    const parsed = pluginManagerRequestSchema.safeParse(input);
    if (!parsed.success) return { ok: false, code: 'invalid-request' };
    const request = parsed.data;
    try {
      if (request.type === 'plugin-manager.install-control') {
        const operation = installOperations.get(request.operationId);
        if (operation === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_INSTALL_NOT_FOUND',
            message: 'The plugin installation is no longer running.',
          };
        }
        operation.control(request.action);
        return { ok: true, control: 'accepted' };
      }
      if (request.type === 'plugin-manager.list-crash-attributions') {
        const records = options.crashAttributionStore === undefined
          ? []
          : await options.crashAttributionStore.listPending(
            options.currentSessionId === undefined
              ? undefined
              : { excludeSessionId: options.currentSessionId },
          );
        return {
          ok: true,
          crashAttributions: records.map((record) => ({
            pluginId: record.pluginId,
            pluginName: record.pluginName,
            libraryId: record.libraryId,
            packageHash: record.packageHash,
            reason: record.reason,
            failureCode: record.failureCode,
            occurredAt: record.occurredAt,
          })),
        };
      }
      if (request.type === 'plugin-manager.dismiss-crash-attribution') {
        await options.crashAttributionStore?.dismiss(request.pluginId);
        return { ok: true, dismissed: true };
      }
      if (request.type === 'plugin-manager.disable-crashed-plugin') {
        const targetLibraryDir = request.libraryId === undefined
          ? undefined
          : await options.resolveLibraryDirectory(request.libraryId);
        await options.activationCoordinator?.teardownPlugin({
          pluginId: request.pluginId,
          reason: 'resolution-changed',
        });
        await options.manager.disablePlugin({
          pluginId: request.pluginId,
          ...(request.libraryId === undefined ? {} : { libraryId: request.libraryId }),
        });
        await options.crashAttributionStore?.dismiss(request.pluginId);
        if (options.afterMutation !== undefined) {
          await options.afterMutation({
            requestType: request.type,
            ...(request.libraryId === undefined ? {} : { libraryId: request.libraryId }),
            ...(targetLibraryDir === undefined ? {} : { libraryDirectory: targetLibraryDir }),
          });
        }
        return { ok: true, disabled: true };
      }
      const libraryId = libraryIdFor(request);
      const requiresLibrary = (request.type === 'plugin-manager.resolve'
        || request.type === 'plugin-manager.rollback'
        || request.type === 'plugin-manager.clear-quarantine'
        || request.type === 'plugin-manager.change-scope')
        || ('scope' in request && request.scope === 'library')
        || (request.type === 'plugin-manager.list' && libraryId !== undefined)
        || (request.type === 'plugin-manager.reload' && libraryId !== undefined)
        || request.type === 'plugin-manager.run-command'
        || request.type === 'plugin-manager.search-providers'
        || request.type === 'plugin-manager.preview-provider'
        || request.type === 'plugin-manager.thumbnail-provider'
        || request.type === 'plugin-manager.metadata-provider'
        || request.type === 'plugin-manager.import-provider'
        || request.type === 'plugin-manager.export-provider'
        || request.type === 'plugin-manager.ai-provider'
        || (request.type === 'plugin-manager.get-plugin-settings' && request.scope === 'library')
        || (request.type === 'plugin-manager.set-plugin-setting' && request.scope === 'library')
        || request.type === 'plugin-manager.ui-storage-get'
        || request.type === 'plugin-manager.ui-storage-set'
        || request.type === 'plugin-manager.ui-document-read'
        || request.type === 'plugin-manager.ui-document-write'
        || request.type === 'plugin-manager.ui-document-delete'
        || request.type === 'plugin-manager.ui-document-list'
        || request.type === 'plugin-manager.ui-asset-data-get'
        || request.type === 'plugin-manager.ui-asset-data-set'
        || request.type === 'plugin-manager.ui-asset-data-delete'
        || request.type === 'plugin-manager.ui-asset-data-list'
        || request.type === 'plugin-manager.list-preview-providers';
      const optionalLibraryDir = !requiresLibrary && libraryId !== undefined && (
        request.type === 'plugin-manager.uninstall-footprint'
        || request.type === 'plugin-manager.uninstall'
        || (request.type === 'plugin-manager.install-community' && request.enableAfterInstall === true)
      );
      const libraryDirectory = requiresLibrary || optionalLibraryDir
        ? await libraryDirectoryFor(request, options)
        : undefined;
      if (requiresLibrary && libraryDirectory === undefined) return { ok: false, code: 'library-not-open' };

      if (request.type === 'plugin-manager.uninstall-footprint') {
        const footprint = await calculatePluginDataFootprint({
          userDataDirectory: options.manager.userDataDirectory,
          pluginId: request.pluginId,
          scope: request.scope,
          ...(libraryDirectory === undefined ? {} : { libraryDirectory }),
          ...(libraryId === undefined ? {} : { libraryId }),
        });
        return { ok: true, footprint };
      }

      if (request.type === 'plugin-manager.preview-update') {
        const installedList = await options.manager.listInstalled({
          scope: request.scope,
          libraryDirectory: request.scope === 'library' ? libraryDirectory : undefined,
          integrity: 'metadata',
        });
        const currentEntry = installedList.find((entry) => entry.status === 'valid'
          && entry.package.lock.pluginId === request.pluginId
          && (request.packageHash === undefined || entry.package.lock.packageHash === request.packageHash));
        if (currentEntry === undefined || currentEntry.status !== 'valid') {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_RESOLUTION_INVALID',
            message: 'The installed plugin package could not be found.',
          };
        }
        const currentPkg = currentEntry.package;
        const currentPermissions = [...currentPkg.manifest.permissions];
        const currentRuntimeMode = currentPkg.manifest.runtime.mode;
        let nextVersion = currentPkg.lock.version;
        let nextRuntimeMode = currentRuntimeMode;
        let nextPermissions = currentPermissions;
        let permissionsVerified = false;
        let changelog: string | undefined;

        if (request.source === 'community') {
          if (options.communityCatalog === undefined) {
            return {
              ok: false,
              code: 'operation-failed',
              failureCode: 'PLUGIN_CATALOG_UNAVAILABLE',
              message: 'The plugin directory is unavailable.',
            };
          }
          const snapshot = await options.communityCatalog.load({ serpentVersion: options.manager.serpentVersion, refresh: false });
          const entry = snapshot.catalog.plugins.find((item) => item.id === request.pluginId);
          if (entry === undefined) {
            return {
              ok: false,
              code: 'operation-failed',
              failureCode: 'PLUGIN_COMMUNITY_ENTRY_INVALID',
              message: 'This plugin is not listed in the official directory.',
            };
          }
          nextVersion = entry.version;
          nextRuntimeMode = entry.runtimeMode;
          const repository = `https://github.com/${entry.repo}`;
          const [remoteManifest, releases] = await Promise.all([
            fetchRemotePluginManifest(repository, entry.releaseTag, options.fetchImpl),
            createGitHubPluginClient(options.fetchImpl).listReleases(repository).catch(() => []),
          ]);
          const matchedRelease = releases.find((rel) => rel.tagName === entry.releaseTag);
          if (matchedRelease?.body !== undefined) {
            changelog = matchedRelease.body;
          }
          if (remoteManifest !== undefined) {
            nextPermissions = [...remoteManifest.permissions];
            nextRuntimeMode = remoteManifest.runtime.mode;
            permissionsVerified = true;
          }
        } else {
          const client = createGitHubPluginClient(options.fetchImpl);
          const available = await options.manager.findGitHubAvailableUpdate({
            package: currentPkg,
            client,
          });
          if (available === undefined) {
            return {
              ok: false,
              code: 'operation-failed',
              failureCode: 'PLUGIN_ARCHIVE_INVALID',
              message: 'No newer compatible GitHub Release asset is available.',
            };
          }
          nextVersion = available.version;
          changelog = available.changelog;
          if (currentPkg.lock.source.kind === 'github') {
            const remoteManifest = await fetchRemotePluginManifest(
              currentPkg.lock.source.repository,
              available.tag,
              options.fetchImpl,
            );
            if (remoteManifest !== undefined) {
              nextPermissions = [...remoteManifest.permissions];
              nextRuntimeMode = remoteManifest.runtime.mode;
              permissionsVerified = true;
            }
          }
        }

        const diff = diffPluginPermissions({
          currentPermissions,
          nextPermissions,
          currentRuntimeMode,
          nextRuntimeMode,
        });
        return {
          ok: true,
          updatePreview: {
            pluginId: currentPkg.lock.pluginId,
            pluginName: currentPkg.manifest.name,
            currentVersion: currentPkg.lock.version,
            nextVersion,
            currentRuntimeMode,
            nextRuntimeMode,
            runtimeModeEscalated: diff.runtimeModeEscalated,
            currentPermissions,
            nextPermissions,
            addedPermissions: [...diff.added],
            removedPermissions: [...diff.removed],
            permissionsVerified,
            ...(changelog === undefined ? {} : { changelog }),
          },
        };
      }

      if (request.type === 'plugin-manager.ui-storage-get'
        || request.type === 'plugin-manager.ui-storage-set') {
        const storage = options.storageStore;
        const permissions = options.activationCoordinator?.pluginUiStoragePermissions({
          libraryId: request.libraryId,
          pluginId: request.pluginId,
          pluginInstanceId: request.pluginInstanceId,
        });
        if (storage === undefined || permissions === undefined || libraryDirectory === undefined) {
          return { ok: false, code: 'operation-failed' };
        }
        const result = await storage.execute({
          operation: request.type === 'plugin-manager.ui-storage-get' ? 'get' : 'set',
          scope: 'library',
          pluginId: request.pluginId,
          libraryId: request.libraryId,
          libraryDirectory,
          key: request.key,
          ...(request.type === 'plugin-manager.ui-storage-set' ? { value: request.value } : {}),
          permissions,
        });
        if (request.type === 'plugin-manager.ui-storage-get') {
          return { ok: true, value: (result as { value?: unknown }).value ?? null };
        }
        return { ok: true, saved: true };
      }

      if (request.type === 'plugin-manager.ui-document-read'
        || request.type === 'plugin-manager.ui-document-write'
        || request.type === 'plugin-manager.ui-document-delete'
        || request.type === 'plugin-manager.ui-document-list') {
        const storage = options.storageStore;
        const permissions = options.activationCoordinator?.pluginUiStoragePermissions({
          libraryId: request.libraryId,
          pluginId: request.pluginId,
          pluginInstanceId: request.pluginInstanceId,
        });
        if (storage === undefined || permissions === undefined || libraryDirectory === undefined) {
          return { ok: false, code: 'operation-failed' };
        }
        const operation = request.type === 'plugin-manager.ui-document-read'
          ? 'read-document'
          : request.type === 'plugin-manager.ui-document-write'
            ? 'write-document'
            : request.type === 'plugin-manager.ui-document-delete'
              ? 'delete-document'
              : 'list-documents';
        const result = await storage.execute({
          operation,
          scope: request.scope ?? 'library',
          pluginId: request.pluginId,
          libraryId: request.libraryId,
          libraryDirectory,
          ...('documentId' in request ? { documentId: request.documentId } : {}),
          ...(request.type === 'plugin-manager.ui-document-write' ? { value: request.value } : {}),
          permissions,
        });
        if (request.type === 'plugin-manager.ui-document-read') {
          return { ok: true, value: (result as { value?: unknown }).value ?? null };
        }
        if (request.type === 'plugin-manager.ui-document-delete') {
          return { ok: true, deleted: (result as { deleted?: boolean }).deleted === true };
        }
        if (request.type === 'plugin-manager.ui-document-list') {
          return { ok: true, documents: (result as { documents?: string[] }).documents ?? [] };
        }
        return { ok: true, saved: true };
      }

      if (request.type === 'plugin-manager.ui-asset-data-get'
        || request.type === 'plugin-manager.ui-asset-data-set'
        || request.type === 'plugin-manager.ui-asset-data-delete'
        || request.type === 'plugin-manager.ui-asset-data-list') {
        const permissions = options.activationCoordinator?.pluginUiStoragePermissions({
          libraryId: request.libraryId,
          pluginId: request.pluginId,
          pluginInstanceId: request.pluginInstanceId,
        });
        if (permissions === undefined || options.pluginAssetData === undefined) {
          return { ok: false, code: 'operation-failed' };
        }
        const needsWrite = request.type === 'plugin-manager.ui-asset-data-set'
          || request.type === 'plugin-manager.ui-asset-data-delete';
        const requiredPermission = needsWrite ? 'storage.write' : 'storage.read';
        if (!permissions.includes(requiredPermission)) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_STORAGE_PERMISSION',
            message: `This plugin did not declare the ${requiredPermission} permission.`,
          };
        }
        const operation = request.type === 'plugin-manager.ui-asset-data-get'
          ? 'get'
          : request.type === 'plugin-manager.ui-asset-data-set'
            ? 'set'
            : request.type === 'plugin-manager.ui-asset-data-delete'
              ? 'delete'
              : 'list';
        const outcome = await options.pluginAssetData({
          operation,
          libraryId: request.libraryId,
          assetId: request.assetId,
          pluginId: request.pluginId,
          ...('key' in request ? { key: request.key } : {}),
          ...(request.type === 'plugin-manager.ui-asset-data-set' ? { value: request.value } : {}),
        });
        if (!outcome.ok) {
          return {
            ok: false,
            code: 'operation-failed',
            ...(outcome.failureCode === undefined ? {} : { failureCode: outcome.failureCode }),
            ...(outcome.message === undefined ? {} : { message: outcome.message }),
          };
        }
        if (operation === 'get') return { ok: true, value: outcome.value ?? null };
        if (operation === 'delete') return { ok: true, deleted: outcome.deleted === true };
        if (operation === 'list') return { ok: true, keys: outcome.keys ?? [] };
        return { ok: true, saved: true };
      }

      if (request.type === 'plugin-manager.list-preview-providers') {
        const providers = (options.activationCoordinator?.listActiveProviders(request.libraryId) ?? [])
          .filter((provider) => provider.kind === 'preview')
          .map((provider) => ({
            id: provider.providerId,
            pluginId: provider.pluginId,
            ...(provider.extensions === undefined ? {} : { extensions: [...provider.extensions] }),
            ...(provider.mimeTypes === undefined ? {} : { mimeTypes: [...provider.mimeTypes] }),
          }));
        return { ok: true, previewProviders: providers };
      }

      if (request.type === 'plugin-manager.list-contributions') {
        const contributions = options.activationCoordinator?.listContributions({
          ...(request.libraryId === undefined ? {} : { libraryId: request.libraryId }),
          ...(request.target === undefined ? {} : { target: request.target }),
        }) ?? [];
        return {
          ok: true,
          contributions: contributions.map((contribution) => {
            if (
              (contribution.kind !== 'view' && contribution.kind !== 'dialog')
              || contribution.entryPath === undefined
              || request.libraryId === undefined
            ) {
              return contribution;
            }
            return {
              ...contribution,
              url: createPluginUiUrl({
                pluginId: contribution.pluginId,
                instanceId: contribution.pluginInstanceId,
                contributionId: contribution.id,
                libraryId: request.libraryId,
                entryPath: contribution.entryPath,
              }),
            };
          }),
        };
      }
      if (request.type === 'plugin-manager.list-mcp-exposure') {
        return {
          ok: true,
          mcpExposure: options.mcpExposureStore?.listEnabled() ?? [],
        };
      }
      if (request.type === 'plugin-manager.set-mcp-exposure') {
        const declared = options.activationCoordinator?.listMcpCommandContributions()
          .some((command) => command.pluginId === request.pluginId && command.commandId === request.commandId);
        if (!declared || options.mcpExposureStore === undefined) {
          return { ok: false, code: 'operation-failed' };
        }
        await options.mcpExposureStore.setEnabled({
          pluginId: request.pluginId,
          commandId: request.commandId,
          enabled: request.enabled,
        });
        return { ok: true, saved: true };
      }
      if (request.type === 'plugin-manager.get-plugin-settings') {
        const sections = await getPluginSettingsSections(request, libraryDirectory, options);
        if (sections === undefined) return { ok: false, code: 'operation-failed' };
        return { ok: true, ...sections };
      }
      if (request.type === 'plugin-manager.set-plugin-setting') {
        const saved = await setPluginSettingValue(request, libraryDirectory, options);
        if (!saved) return { ok: false, code: 'operation-failed' };
        return { ok: true, saved: true };
      }
      if (request.type === 'plugin-manager.run-command') {
        if (options.activationCoordinator === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.activationCoordinator.runCommand({
          libraryId: request.libraryId,
          ...(request.contributionId === undefined ? {} : { contributionId: request.contributionId }),
          ...(request.pluginId === undefined ? {} : { pluginId: request.pluginId }),
          ...(request.commandId === undefined ? {} : { commandId: request.commandId }),
          ...(request.assetIds === undefined ? {} : { assetIds: request.assetIds }),
          ...(request.folderIds === undefined ? {} : { folderIds: request.folderIds }),
          ...(request.collectionIds === undefined ? {} : { collectionIds: request.collectionIds }),
          ...(request.invocation === undefined ? {} : { invocation: request.invocation }),
          ...(request.input === undefined ? {} : { input: request.input, timeoutMs: 30_000 }),
        });
        if (result.complete.status !== 'succeeded') {
          const message = pluginCommandFailureMessage(result.complete.errorDetail);
          return {
            ok: false,
            code: 'operation-failed',
            ...(result.complete.errorCode === undefined ? {} : { failureCode: result.complete.errorCode }),
            ...(message === undefined ? {} : { message }),
          };
        }
        return {
          ok: true,
          executed: true,
          ...(result.complete.data === undefined ? {} : { data: result.complete.data }),
        };
      }
      if (request.type === 'plugin-manager.search-providers') {
        if (options.searchProviders === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.searchProviders({
          libraryId: request.libraryId,
          query: request.query,
          ...(request.filters === undefined ? {} : { filters: request.filters }),
          ...(request.scope === undefined ? {} : { scope: request.scope }),
          ...(request.sort === undefined ? {} : { sort: request.sort }),
          ...(request.scopeMode === undefined ? {} : { scopeMode: request.scopeMode }),
          ...(request.limit === undefined ? {} : { limit: request.limit }),
          ...(request.offset === undefined ? {} : { offset: request.offset }),
          ...(request.deadlineMs === undefined
            ? {}
            : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, search: result };
      }
      if (request.type === 'plugin-manager.preview-provider'
        || request.type === 'plugin-manager.thumbnail-provider') {
        if (options.mediaProvider === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.mediaProvider({
          libraryId: request.libraryId,
          assetId: request.assetId,
          kind: request.type === 'plugin-manager.preview-provider' ? 'preview' : 'thumbnail',
          ...(request.deadlineMs === undefined ? {} : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, media: result };
      }
      if (request.type === 'plugin-manager.metadata-provider') {
        if (options.metadataProvider === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.metadataProvider({
          libraryId: request.libraryId,
          assetId: request.assetId,
          ...(request.deadlineMs === undefined ? {} : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, metadata: result };
      }
      if (request.type === 'plugin-manager.import-provider') {
        if (options.importProvider === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.importProvider({
          libraryId: request.libraryId,
          fileName: request.fileName,
          ...(request.extension === undefined ? {} : { extension: request.extension }),
          ...(request.mimeType === undefined ? {} : { mimeType: request.mimeType }),
          ...(request.sizeBytes === undefined ? {} : { sizeBytes: request.sizeBytes }),
          ...(request.deadlineMs === undefined ? {} : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, import: result };
      }
      if (request.type === 'plugin-manager.export-provider') {
        if (options.exportProvider === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.exportProvider({
          libraryId: request.libraryId,
          assetId: request.assetId,
          ...(request.deadlineMs === undefined ? {} : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, export: result };
      }
      if (request.type === 'plugin-manager.ai-provider') {
        if (options.aiProvider === undefined) return { ok: false, code: 'operation-failed' };
        const result = await options.aiProvider({
          libraryId: request.libraryId,
          assetId: request.assetId,
          ...(request.deadlineMs === undefined ? {} : { deadlineAt: Date.now() + request.deadlineMs }),
        });
        return { ok: true, ai: result };
      }

      if (request.type === 'plugin-manager.community-catalog') {
        if (options.communityCatalog === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_CATALOG_UNAVAILABLE',
            message: 'The plugin directory is unavailable.',
          };
        }
        const snapshot = await options.communityCatalog.load({ refresh: request.refresh !== false });
        return { ok: true, catalog: toCommunityCatalogSnapshot(snapshot, options.manager.serpentVersion) };
      }

      if (request.type === 'plugin-manager.community-readme') {
        if (options.communityCatalog === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_CATALOG_UNAVAILABLE',
            message: 'The plugin directory is unavailable.',
          };
        }
        const readme = await options.communityCatalog.loadReadme({
          serpentVersion: options.manager.serpentVersion,
          pluginId: request.pluginId,
          locale: request.locale,
        });
        return { ok: true, readme: readme ?? null };
      }

      if (request.type === 'plugin-manager.install-local') {
        if (!await installLocal(request, libraryDirectory, options)) {
          return { ok: false, code: 'selection-cancelled' };
        }
      } else if (request.type === 'plugin-manager.install-github') {
        const operationId = request.operationId ?? randomUUID();
        const operation = new PluginInstallOperation(
          operationId,
          (event) => options.notifyInstallProgress?.(event),
        );
        installOperations.set(operationId, operation);
        try {
          await options.manager.installFromGitHub({
            repository: request.repository,
            scope: request.scope,
            libraryDirectory,
            client: createGitHubPluginClient(options.fetchImpl),
            signal: operation.signal,
            downloadOptions: operation.downloadOptions(),
          });
          operation.setCompleted();
        } catch (error) {
          if (operation.stopped || error instanceof PluginInstallCancelledError) {
            return { ok: false, code: 'selection-cancelled' };
          }
          const message = pluginCommandFailureMessage(error instanceof Error ? error.message : undefined);
          operation.setFailed(message ?? 'GitHub plugin installation failed.');
          if (error instanceof PluginPackageManagerError) return pluginFailureResponse(error);
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_INSTALL_FAILED',
            message: message ?? 'GitHub plugin installation failed.',
          };
        } finally {
          installOperations.delete(operationId);
        }
      } else if (request.type === 'plugin-manager.install-community') {
        if (options.communityCatalog === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_CATALOG_UNAVAILABLE',
            message: 'The plugin directory is unavailable.',
          };
        }
        const snapshot = await options.communityCatalog.load({ serpentVersion: options.manager.serpentVersion, refresh: true });
        const entry = snapshot.catalog.plugins.find((item) => item.id === request.pluginId);
        if (entry === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_COMMUNITY_ENTRY_INVALID',
            message: snapshot.catalog.removed.some((item) => item.id === request.pluginId)
              ? 'This plugin was removed from the official directory.'
              : 'This plugin is not listed in the official directory.',
          };
        }
        if (!isCommunityEntrySerpentVersionCompatible(entry.minSerpent, options.manager.serpentVersion)) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_PACKAGE_INCOMPATIBLE',
            message: `This plugin requires Serpent ${entry.minSerpent}, while the current version is ${options.manager.serpentVersion}.`,
          };
        }
        const platformToken = currentPluginPlatformToken();
        const selected = selectPluginReleaseAsset(
          entry.assets.map((asset) => ({ name: asset.fileName })),
          platformToken,
          { pluginId: entry.id, version: entry.version },
        );
        const asset = selected === undefined
          ? undefined
          : entry.assets.find((item) => item.fileName === selected.name);
        if (asset === undefined) {
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_PLATFORM_ASSET_MISSING',
            message: `No plugin Release ZIP matches this platform (${platformToken}).`,
          };
        }
        const operationId = request.operationId ?? randomUUID();
        const operation = new PluginInstallOperation(
          operationId,
          (event) => options.notifyInstallProgress?.(event),
        );
        installOperations.set(operationId, operation);
        try {
          const installResult = await options.manager.installFromCommunity({
            pluginId: entry.id,
            repository: `https://github.com/${entry.repo}`,
            releaseTag: entry.releaseTag,
            version: entry.version,
            assetFileName: asset.fileName,
            sha256: asset.sha256,
            scope: request.scope,
            libraryDirectory: request.scope === 'library' ? libraryDirectory : undefined,
            client: createGitHubPluginClient(options.fetchImpl),
            signal: operation.signal,
            downloadOptions: operation.downloadOptions(),
          });
          if (request.enableAfterInstall === true && libraryId !== undefined) {
            if (request.scope === 'library') {
              await options.manager.recordTrust({
                package: installResult.package,
                decision: 'trusted',
              });
            }
            await options.manager.chooseResolution({
              libraryId,
              pluginId: installResult.package.lock.pluginId,
              selection: request.scope === 'user' ? 'use-global' : 'use-library',
              packageHash: installResult.package.lock.packageHash,
            });
          }
          operation.setCompleted();
        } catch (error) {
          if (operation.stopped || error instanceof PluginInstallCancelledError) {
            return { ok: false, code: 'selection-cancelled' };
          }
          const message = pluginCommandFailureMessage(error instanceof Error ? error.message : undefined);
          operation.setFailed(message ?? 'Community plugin installation failed.');
          if (error instanceof PluginPackageManagerError) return pluginFailureResponse(error);
          return {
            ok: false,
            code: 'operation-failed',
            failureCode: 'PLUGIN_INSTALL_FAILED',
            message: message ?? 'Community plugin installation failed.',
          };
        } finally {
          installOperations.delete(operationId);
        }
      } else if (request.type === 'plugin-manager.update-github') {
        await options.manager.applyGitHubUpdateForLock({
          scope: request.scope,
          libraryDirectory,
          pluginId: request.pluginId,
          packageHash: request.packageHash,
          client: createGitHubPluginClient(options.fetchImpl),
        });
      } else if (request.type === 'plugin-manager.set-auto-update') {
        await options.manager.setAutoUpdatePreference({
          pluginId: request.pluginId,
          sourceFingerprint: request.sourceFingerprint,
          autoUpdate: request.enabled,
        });
      } else if (request.type === 'plugin-manager.set-global-auto-update') {
        await options.manager.setGlobalAutoUpdatePreference(request.enabled);
      } else if (request.type === 'plugin-manager.reveal-package') {
        const installed = await options.manager.listInstalled({
          scope: request.scope,
          libraryDirectory,
        });
        const match = installed.find((entry) => entry.status === 'valid'
          && entry.package.lock.pluginId === request.pluginId
          && entry.package.lock.version === request.version);
        if (match === undefined || match.status !== 'valid' || options.revealPackageDirectory === undefined) {
          return { ok: false, code: 'operation-failed' };
        }
        options.revealPackageDirectory(match.package.packageDirectory);
      } else if (request.type === 'plugin-manager.reload') {
        if (options.afterMutation !== undefined) {
          await options.afterMutation({
            requestType: request.type,
            ...(libraryId === undefined ? {} : { libraryId }),
            ...(libraryDirectory === undefined ? {} : { libraryDirectory }),
          });
        }
      } else if (request.type === 'plugin-manager.trust') {
        const pluginPackage = await packageForTrust(
          request.pluginId,
          request.packageHash,
          request.scope,
          libraryDirectory,
          options,
        );
        if (pluginPackage === undefined) return { ok: false, code: 'operation-failed' };
        await options.manager.recordTrust({ package: pluginPackage, decision: request.decision });
      } else if (request.type === 'plugin-manager.resolve') {
        if (request.selection === 'disabled') {
          await options.activationCoordinator?.teardownPlugin({
            pluginId: request.pluginId,
            ...(request.propagateUserScoped === true ? {} : { libraryId: request.libraryId }),
            reason: 'resolution-changed',
          });
        }
        await options.manager.chooseResolution({
          libraryId: request.libraryId,
          pluginId: request.pluginId,
          selection: request.selection,
          ...(request.packageHash === undefined ? {} : { packageHash: request.packageHash }),
          ...(request.propagateUserScoped === true ? { propagateUserScoped: true } : {}),
        });
      } else if (request.type === 'plugin-manager.safe-mode') {
        await options.manager.setSafeMode(request.enabled);
      } else if (request.type === 'plugin-manager.clear-quarantine') {
        await options.manager.clearRuntimeQuarantine({
          libraryId: request.libraryId,
          pluginId: request.pluginId,
          ...(request.packageHash === undefined ? {} : { packageHash: request.packageHash }),
        });
      } else if (request.type === 'plugin-manager.rollback') {
        await options.manager.rollback({
          libraryId: request.libraryId,
          libraryDirectory: libraryDirectory!,
          pluginId: request.pluginId,
        });
      } else if (request.type === 'plugin-manager.uninstall') {
        await options.activationCoordinator?.teardownPlugin({
          pluginId: request.pluginId,
          ...(request.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
          reason: 'resolution-changed',
        });
        await options.manager.uninstall({
          scope: request.scope,
          libraryDirectory: request.scope === 'library' ? libraryDirectory : undefined,
          libraryId,
          pluginId: request.pluginId,
          version: request.version,
        });
        if (request.purgeData === true) {
          await cleanupPluginData({
            userDataDirectory: options.manager.userDataDirectory,
            pluginId: request.pluginId,
            scope: request.scope,
            ...(libraryDirectory === undefined ? {} : { libraryDirectory }),
            ...(libraryId === undefined ? {} : { libraryId }),
          });
        }
      } else if (request.type === 'plugin-manager.change-scope') {
        await options.manager.changeScope({
          pluginId: request.pluginId,
          version: request.version,
          fromScope: request.fromScope,
          toScope: request.toScope,
          libraryId: request.libraryId,
          libraryDirectory: libraryDirectory!,
        });
      }

      if (options.afterMutation !== undefined
        && request.type !== 'plugin-manager.list'
        && request.type !== 'plugin-manager.reload'
        && request.type !== 'plugin-manager.reveal-package') {
        await options.afterMutation({
          requestType: request.type,
          ...(libraryId === undefined ? {} : { libraryId }),
          ...(libraryDirectory === undefined ? {} : { libraryDirectory }),
        });
      }

      // GitHub auto-update apply + remote update discovery are intentionally not
      // on the hot settings-list path (large packages + network). Run them on
      // reload / explicit update actions / enabling the global policy instead.
      // A newly installed package is already the requested version, so
      // installing it must not immediately start a second, untracked request.
      const shouldCheckGitHubUpdates = request.type === 'plugin-manager.reload'
        || request.type === 'plugin-manager.update-github'
        || request.type === 'plugin-manager.set-auto-update'
        || (request.type === 'plugin-manager.set-global-auto-update' && request.enabled);
      if (shouldCheckGitHubUpdates) {
        const githubClient = createGitHubPluginClient(options.fetchImpl);
        try {
          const appliedUser = await options.manager.applyEligibleGitHubAutoUpdates({
            scope: 'user',
            client: githubClient,
            ...(libraryId === undefined ? {} : { libraryId }),
          });
          const appliedLibrary = libraryDirectory === undefined
            ? []
            : await options.manager.applyEligibleGitHubAutoUpdates({
              scope: 'library',
              libraryDirectory,
              ...(libraryId === undefined ? {} : { libraryId }),
              client: githubClient,
            });
          if (options.afterMutation !== undefined
            && (appliedUser.length > 0 || appliedLibrary.length > 0)) {
            await options.afterMutation({
              requestType: 'plugin-manager.update-github',
              ...(libraryId === undefined ? {} : { libraryId }),
              ...(libraryDirectory === undefined ? {} : { libraryDirectory }),
            });
          }
        } catch (error) {
          options.logger?.error('plugin.auto-update', error, { requestType: request.type });
        }
      }

      const listIntegrity = request.type === 'plugin-manager.reload' ? 'verify' as const : 'metadata' as const;
      const [user, library] = await Promise.all([
        options.manager.listInstalled({ scope: 'user', integrity: listIntegrity }),
        libraryDirectory === undefined
          ? Promise.resolve([])
          : options.manager.listInstalled({
            scope: 'library',
            libraryDirectory,
            integrity: listIntegrity,
          }),
      ]);
      const checkRemoteUpdates = request.type === 'plugin-manager.reload'
        || request.type === 'plugin-manager.install-github'
        || request.type === 'plugin-manager.update-github'
        || request.type === 'plugin-manager.set-auto-update'
        || (request.type === 'plugin-manager.set-global-auto-update' && request.enabled);
      const githubClient = checkRemoteUpdates ? createGitHubPluginClient(options.fetchImpl) : undefined;
      const packages = await Promise.all([...user, ...library].map(async (entry) => {
        const base = summary(entry);
        if (entry.status !== 'valid' || entry.package.lock.source.kind !== 'github') {
          return base;
        }
        const autoUpdate = await options.manager.getAutoUpdatePreference({
          pluginId: entry.package.lock.pluginId,
          sourceFingerprint: entry.package.lock.sourceFingerprint,
        });
        let availableUpdate: PluginManagerPackageSummary['availableUpdate'];
        if (checkRemoteUpdates && githubClient !== undefined) {
          try {
            const found = await options.manager.findGitHubAvailableUpdate({
              package: entry.package,
              client: githubClient,
            });
            if (found !== undefined) {
              availableUpdate = {
                version: found.version,
                tag: found.tag,
                assetName: found.assetName,
                ...(found.changelog === undefined ? {} : { changelog: found.changelog }),
              };
            }
          } catch (error) {
            options.logger?.error('plugin.check-update', error, {
              pluginId: entry.package.lock.pluginId,
            });
          }
        }
        return {
          ...base,
          autoUpdate,
          ...(availableUpdate === undefined ? {} : { availableUpdate }),
        };
      }));
      const pluginIds = [...new Set(packages.map((entry) => entry.pluginId))];
      const resolutions = libraryId === undefined || libraryDirectory === undefined
        ? []
        : await Promise.all(pluginIds.map(async (pluginId) => resolutionSummary(await options.manager.resolve({
          libraryId,
          libraryDirectory,
          pluginId,
        }), packages, pluginId)));
      return {
        ok: true,
        packages,
        resolutions,
        safeMode: await options.manager.getSafeMode(),
        autoUpdateAll: await options.manager.getGlobalAutoUpdatePreference(),
      };
    } catch (error) {
      if (error instanceof PluginSettingsStoreError) {
        options.logger?.error('plugin.settings', error, { requestType: request.type });
      } else {
        options.logger?.error('plugin.ipc', error, { requestType: request.type });
      }
      return pluginFailureResponse(error);
    }
  };
}
