import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { app, dialog, safeStorage } from "electron";

import {
  DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
} from "../../shared/ai-analysis-image";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  type AiAnalysisSettings,
} from "../../shared/ai-analysis-settings";
import {
  DEFAULT_AI_ANALYSIS_CONCURRENCY,
} from "../../shared/ai-concurrency";
import {
  DEFAULT_AI_API_FORMAT,
  DEFAULT_AI_MODELS,
  type AiApiFormat,
} from "../../shared/ai-endpoints";
import {
  DEFAULT_LIBRARY_AI_SETTINGS,
  normalizeLibraryAiSettings,
  type LibraryAiModelConfig,
  type LibraryAiRulesConfig,
  type LibraryAiSettings,
} from "../../shared/ai-library-settings";
import {
  DEFAULT_AI_RELIABILITY_SETTINGS,
  type AiReliabilitySettings,
} from "../../shared/ai-reliability";
import { resolveEffectiveEmbeddingSelection } from "../../shared/embedding/library-binding";
import { resolveNativeDialogCopy } from "../../shared/native-dialog-i18n";
import type {
  ShortcutBindingsSetResult,
  ShortcutFileExportResult,
  ShortcutFileImportResult,
} from "../../shared/shortcut-api";
import {
  parseShortcutBindings,
  parseShortcutChord,
  shortcutPlatformFromProcess,
  withPlatformBindings,
  type ShortcutOverride,
} from "../../shared/shortcut-bindings";
import { findShortcutAction } from "../../shared/shortcut-catalog";
import {
  findAllShortcutConflicts,
  validateShortcutBindings,
  validateShortcutChord,
} from "../../shared/shortcut-resolution";
import type {
  StartupPreferences,
  StartupPreferencesSnapshot,
} from "../../shared/startup-preferences";
import {
  normalizeAiAnalysisPreferences,
  type AiAnalysisPreferences,
} from "../ai-analysis-preferences";
import { resolveEffectiveAiConfigForLibrary } from "../ai-library-resolution";
import { runAiProfileMigrationStartup } from "../ai-profile-legacy-config";
import {
  activateAiProfile,
  AiProfileStorageError,
  AiProfileValidationError,
  createAiProfileId,
  deleteAiProfile,
  emptyAiProfileCatalog,
  isAiProfileId,
  legacyAiConnectionProfile,
  migrateAiProfileStorage,
  parseAiProfileCatalog,
  resolveAiCredential,
  saveAiConnectionProfile as saveAiProfileInCatalog,
  summarizeAiProfiles,
  type AiConnectionProfileDraft,
  type AiProfileCatalog,
} from "../ai-profile-store";
import {
  commitAiProfileTransaction as commitAiProfileTransactionToJournal,
  recoverAiProfileTransaction as recoverAiProfileTransactionFromJournal,
  type AiProfileCredentialMutation,
  type AiProfileTransactionIo,
} from "../ai-profile-transaction";
import { readAtomicJsonFile, writeAtomicJsonFile } from "../atomic-json-file";
import { EmbeddingHttpIndex } from "../embedding-http-index";
import {
  inspectManagedEmbeddingInstall,
  resolveInstalledEmbeddingLayout,
} from "../embedding-install";
import {
  parseEmbeddingBindings,
  type EmbeddingLibraryBinding,
} from "../embedding-library-binding";
import {
  parseEmbeddingModelCatalog,
  type EmbeddingModelCatalog,
} from "../embedding-model-catalog";
import {
  parseEmbeddingServiceCatalog,
  type EmbeddingServiceCatalog,
} from "../embedding-service-registry";
import { EmbeddingTestIndex } from "../embedding-test-index";
import {
  materializeExternalLibrarySource,
  sweepOrphanExternalLibraryStaging,
  type MaterializedExternalLibrarySource,
} from "../external-library-archive";
import {
  readExternalLibraryStagingRoots,
  writeExternalLibraryStagingRoots,
} from "../external-library-staging-store";
import type {
  SyncBindingRecord,
  SyncServerRecord,
} from "../library-request/sync";
import { resolveHostMediaBinaries } from "../media-binary-env";
import {
  readPendingCleanupAsidePaths,
  writePendingCleanupAsidePaths,
} from "../pending-cleanup-store";
import {
  readActiveLibraryPath,
  readRecentLibraryEntries,
  rememberRecentLibrary,
} from "../recent-libraries";
import { ensureRendererKeyboardFocus } from "../renderer-keyboard-focus";
import {
  readShortcutBindings,
  shortcutBindingsFilePath,
  writeShortcutBindings,
} from "../shortcut-bindings-store";
import {
  applyStartupLoginItem,
  readStartupPreferences,
  startupPreferencesFilePath,
  startupPreferencesSnapshot as createStartupPreferencesSnapshot,
  writeStartupPreferences,
} from "../startup-preferences-store";
import {
  quarantineUnreadableUserFile,
  readUserJsonFile,
} from "../unreadable-user-file";
import type { MainRuntimeContext } from "./runtime-context";

// ── AI Configuration & Credential Repository ─────────────────────────────

export interface AiConfig {
  apiFormat: AiApiFormat;
  model: string;
  /** Empty = official default for the selected API format. */
  baseUrl: string;
  descriptionEnabled: boolean;
  tagEnabled: boolean;
  ratingEnabled: boolean;
  analysisSettings: AiAnalysisSettings;
  concurrencyLimit: number;
  /** Longest edge for images uploaded to analysis (default 2048 / 2K). */
  maxAnalysisImageEdgePx: number;
  reliabilitySettings: AiReliabilitySettings;
  languages: Array<"zh-CN" | "en" | "ja" | "ko">;
  autoAnalyzeEnabled: boolean;
  disclaimerAccepted: boolean;
}

type LegacyAiConfig = Partial<AiConfig> & {
  provider?: string;
  language?: string;
  apiFormat?: string;
  languages?: unknown;
};

const DEFAULT_AI_CONFIG: AiConfig = {
  apiFormat: DEFAULT_AI_API_FORMAT,
  model: DEFAULT_AI_MODELS[DEFAULT_AI_API_FORMAT],
  baseUrl: "",
  descriptionEnabled: true,
  tagEnabled: true,
  ratingEnabled: true,
  analysisSettings: { ...DEFAULT_AI_ANALYSIS_SETTINGS },
  concurrencyLimit: DEFAULT_AI_ANALYSIS_CONCURRENCY,
  maxAnalysisImageEdgePx: DEFAULT_AI_ANALYSIS_IMAGE_EDGE_PX,
  reliabilitySettings: { ...DEFAULT_AI_RELIABILITY_SETTINGS },
  languages: ["zh-CN", "en"],
  autoAnalyzeEnabled: false,
  disclaimerAccepted: false,
};

export function createAiConfigurationRepository(ctx: MainRuntimeContext) {
  const libraryAiSettingsCache = new Map<string, LibraryAiSettings>();

  const aiConfigPath = (): string => path.join(app.getPath("userData"), "ai-config.json");
  const aiProfilesPath = (): string => path.join(app.getPath("userData"), "ai-profiles.json");
  const aiAnalysisSettingsPath = (): string =>
    path.join(app.getPath("userData"), "ai-analysis-settings.json");
  const aiProfileMigrationPath = (): string =>
    path.join(app.getPath("userData"), "ai-profile-migration.json");
  const aiProfileTransactionPath = (): string =>
    path.join(app.getPath("userData"), "ai-profile-transaction.json");
  const aiKeyPath = (): string => path.join(app.getPath("userData"), "ai-key.enc");
  const aiProfileKeyPath = (id: string): string =>
    path.join(app.getPath("userData"), "ai-profile-keys", `${id}.bin`);

  function normalizeLegacyAiAnalysisPreferences(
    parsed: LegacyAiConfig | null,
  ): AiAnalysisPreferences {
    return normalizeAiAnalysisPreferences(parsed);
  }

  function deleteAiProfileCredential(profileId: string): void {
    rmSync(aiProfileKeyPath(profileId), { force: true });
  }

  function aiProfileTransactionIo(): AiProfileTransactionIo {
    return {
      readJournal: () => readAtomicJsonFile(aiProfileTransactionPath()) ?? null,
      writeJournal: (contents) => writeAtomicJsonFile(aiProfileTransactionPath(), contents),
      writeCredential: (profileId, encryptedCredentialBase64) => {
        const filename = aiProfileKeyPath(profileId);
        mkdirSync(path.dirname(filename), { recursive: true });
        writeFileSync(filename, Buffer.from(encryptedCredentialBase64, "base64"), {
          mode: 0o600,
          flush: true,
        });
      },
      deleteCredential: (profileId) => deleteAiProfileCredential(profileId),
      writeCatalog: (catalog) => {
        writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
      },
      deleteJournal: () => rmSync(aiProfileTransactionPath(), { force: true }),
    };
  }

  function recoverAiProfileTransactionIfPresent(): void {
    recoverAiProfileTransactionFromJournal(aiProfileTransactionIo());
  }

  function readAiProfileCatalog(required = false): AiProfileCatalog {
    recoverAiProfileTransactionIfPresent();
    const raw = readAtomicJsonFile(aiProfilesPath());
    if (raw === undefined) {
      if (required) throw new Error("AI profile catalog is missing after migration.");
      return emptyAiProfileCatalog();
    }
    return parseAiProfileCatalog(JSON.parse(raw) as unknown);
  }

  function commitAiProfileCatalogTransaction(
    profileId: string,
    catalog: AiProfileCatalog,
    credential: AiProfileCredentialMutation,
  ): void {
    commitAiProfileTransactionToJournal(
      {
        version: 1,
        profileId,
        credential,
        catalog,
      },
      aiProfileTransactionIo(),
    );
  }

  function readAiAnalysisPreferences(): AiAnalysisPreferences {
    const raw = readAtomicJsonFile(aiAnalysisSettingsPath());
    if (raw === undefined) return normalizeLegacyAiAnalysisPreferences(null);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("AI analysis preferences have an invalid structure.");
    }
    return normalizeAiAnalysisPreferences(parsed);
  }

  function hasAiProfileCredential(profileId: string): boolean {
    return existsSync(aiProfileKeyPath(profileId));
  }

  function readAiProfileCredential(profileId: string): string {
    try {
      return safeStorage.decryptString(readFileSync(aiProfileKeyPath(profileId)));
    } catch {
      throw new Error("AI API key not configured or could not be decrypted.");
    }
  }

  function writeAiProfileCredential(profileId: string, apiKey: string): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Secure credential storage is unavailable.");
    }
    const filename = aiProfileKeyPath(profileId);
    mkdirSync(path.dirname(filename), { recursive: true });
    writeFileSync(filename, safeStorage.encryptString(apiKey), { mode: 0o600, flush: true });
  }

  function cleanupOrphanAiProfileCredentials(catalog: AiProfileCatalog): void {
    const directory = path.join(app.getPath("userData"), "ai-profile-keys");
    if (!existsSync(directory)) return;

    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      ctx.logger?.error("ai.profile-keys.orphan-cleanup", error);
      return;
    }

    const knownProfileIds = new Set(catalog.profiles.map((profile) => profile.id));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
      const profileId = entry.name.slice(0, -".bin".length);
      if (!isAiProfileId(profileId) || knownProfileIds.has(profileId)) continue;
      try {
        rmSync(path.join(directory, entry.name), { force: true });
      } catch (error) {
        ctx.logger?.error("ai.profile-keys.orphan-cleanup", error);
      }
    }
  }

  function cleanupLegacyAiConfig(): void {
    try {
      rmSync(aiConfigPath(), { force: true });
      rmSync(aiKeyPath(), { force: true });
    } catch (error) {
      ctx.logger?.error("ai.profile-migration.cleanup", error);
    }
  }

  function ensureAiProfileMigration(): void {
    recoverAiProfileTransactionIfPresent();
    const markerPath = aiProfileMigrationPath();
    const markerContents = readAtomicJsonFile(markerPath);
    let markerVersion: number | null = null;
    if (markerContents !== undefined) {
      const marker: unknown = JSON.parse(markerContents);
      if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
        throw new Error("AI profile migration marker has an invalid structure.");
      }
      const version = (marker as { version?: unknown }).version;
      if (version !== 1) {
        throw new Error("AI profile migration marker has an unsupported version.");
      }
      markerVersion = version;
    }

    runAiProfileMigrationStartup<LegacyAiConfig, void>({
      markerVersion,
      readLegacyConfig: () => readFileSync(aiConfigPath()),
      recoverCompletedMigration: () => {
        const catalog = readAiProfileCatalog(true);
        cleanupOrphanAiProfileCredentials(catalog);
        cleanupLegacyAiConfig();
      },
      migrate: (legacy) => {
        const legacyKeyExists = existsSync(aiKeyPath());
        migrateAiProfileStorage({
          markerExists: () => false,
          readCatalog: () => (existsSync(aiProfilesPath()) ? readAiProfileCatalog() : null),
          cleanupOrphanCredentials: cleanupOrphanAiProfileCredentials,
          readPreferences: () => {
            if (!existsSync(aiAnalysisSettingsPath())) return null;
            return JSON.parse(readFileSync(aiAnalysisSettingsPath(), "utf-8")) as unknown;
          },
          legacyProfile:
            legacy !== null || legacyKeyExists
              ? legacyAiConnectionProfile({
                  apiFormat: legacy?.apiFormat,
                  provider: legacy?.provider,
                  model: legacy?.model,
                  baseUrl: legacy?.baseUrl,
                })
              : null,
          readLegacyCredential: () =>
            legacyKeyExists ? safeStorage.decryptString(readFileSync(aiKeyPath())) : null,
          writeCredential: writeAiProfileCredential,
          verifyCredential: (profileId) => {
            readAiProfileCredential(profileId);
          },
          defaultPreferences: normalizeLegacyAiAnalysisPreferences(null),
          normalizeLegacyPreferences: () =>
            legacy ? normalizeLegacyAiAnalysisPreferences(legacy) : null,
          writeCatalog: (catalog) => {
            writeAtomicJsonFile(aiProfilesPath(), JSON.stringify(catalog, null, 2));
          },
          writePreferences: (preferences) => {
            writeAtomicJsonFile(
              aiAnalysisSettingsPath(),
              JSON.stringify(preferences, null, 2),
            );
          },
          writeMarker: () => {
            writeAtomicJsonFile(markerPath, JSON.stringify({ version: 1 }, null, 2));
          },
          cleanupLegacy: cleanupLegacyAiConfig,
        });
      },
    });
  }

  function loadAiConfig(): AiConfig & {
    hasKey: boolean;
    activeProfileId: string | null;
    profiles: ReturnType<typeof summarizeAiProfiles>;
  } {
    try {
      ensureAiProfileMigration();
      const catalog = readAiProfileCatalog();
      const profile = catalog.profiles.find((item) => item.id === catalog.activeProfileId);
      const preferences = readAiAnalysisPreferences();
      return {
        ...(profile ?? {
          apiFormat: DEFAULT_AI_CONFIG.apiFormat,
          model: DEFAULT_AI_CONFIG.model,
          baseUrl: DEFAULT_AI_CONFIG.baseUrl,
        }),
        ...preferences,
        activeProfileId: profile?.id ?? null,
        profiles: summarizeAiProfiles(catalog, hasAiProfileCredential),
        hasKey: profile ? hasAiProfileCredential(profile.id) : false,
      };
    } catch (error) {
      if (error instanceof AiProfileStorageError) throw error;
      throw new AiProfileStorageError(error);
    }
  }

  function saveAiConfig(config: AiConfig): void {
    ensureAiProfileMigration();
    const preferences: AiAnalysisPreferences = {
      descriptionEnabled: config.descriptionEnabled,
      tagEnabled: config.tagEnabled,
      ratingEnabled: config.ratingEnabled,
      analysisSettings: config.analysisSettings,
      concurrencyLimit: config.concurrencyLimit,
      maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
      reliabilitySettings: config.reliabilitySettings,
      languages: config.languages,
      autoAnalyzeEnabled: config.autoAnalyzeEnabled,
      disclaimerAccepted: config.disclaimerAccepted,
    };
    writeAtomicJsonFile(aiAnalysisSettingsPath(), JSON.stringify(preferences, null, 2));
  }

  function saveAiConnectionProfile(
    draft: AiConnectionProfileDraft & { apiKey?: string; clearCredential?: boolean },
  ): string {
    ensureAiProfileMigration();
    const catalog = readAiProfileCatalog();
    const profileId = draft.id ?? createAiProfileId();
    const next = saveAiProfileInCatalog(catalog, { ...draft, id: profileId });
    const key = draft.apiKey?.trim();
    let credential: AiProfileCredentialMutation = { kind: "preserve" };
    if (key) {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error("Secure credential storage is unavailable.");
      }
      credential = {
        kind: "write",
        encryptedCredentialBase64: safeStorage.encryptString(key).toString("base64"),
      };
    } else if (draft.clearCredential) {
      credential = { kind: "delete" };
    }
    commitAiProfileCatalogTransaction(profileId, next, credential);
    return profileId;
  }

  function activateAiConnectionProfile(profileId: string): void {
    ensureAiProfileMigration();
    if (!hasAiProfileCredential(profileId)) {
      throw new AiProfileValidationError("AI profile has no saved credential.");
    }
    readAiProfileCredential(profileId);
    const next = activateAiProfile(readAiProfileCatalog(), profileId);
    commitAiProfileCatalogTransaction(profileId, next, { kind: "preserve" });
  }

  function deleteAiConnectionProfile(profileId: string): void {
    ensureAiProfileMigration();
    const catalog = readAiProfileCatalog();
    const next = deleteAiProfile(catalog, profileId);
    commitAiProfileCatalogTransaction(profileId, next, { kind: "delete" });
  }

  function hasCompletedAiProfileMigration(): boolean {
    try {
      const marker = JSON.parse(readFileSync(aiProfileMigrationPath(), "utf-8")) as {
        version?: unknown;
      };
      return marker.version === 1;
    } catch {
      return false;
    }
  }

  function getDecryptedApiKey(): string {
    const activeProfileId = loadAiConfig().activeProfileId;
    return resolveAiCredential(
      activeProfileId,
      hasCompletedAiProfileMigration(),
      readAiProfileCredential,
      () => {
        try {
          return safeStorage.decryptString(readFileSync(aiKeyPath()));
        } catch {
          throw new Error("AI API key not configured.");
        }
      },
    );
  }

  function getDecryptedProfileApiKey(profileId: string): string {
    try {
      if (!readAiProfileCatalog().profiles.some((profile) => profile.id === profileId)) {
        throw new Error("AI profile does not exist.");
      }
      return readAiProfileCredential(profileId);
    } catch (error) {
      if (error instanceof AiProfileStorageError) throw error;
      throw new AiProfileStorageError(error);
    }
  }

  async function refreshLibraryAiSettingsCache(libraryId: string): Promise<LibraryAiSettings> {
    if (!ctx.workerClient?.available) {
      return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
    }
    const result = await ctx.workerClient.request({
      type: "ai.library-settings.get",
      libraryId,
    });
    if (result.ok && result.type === "ai.library-settings.got") {
      const normalized = normalizeLibraryAiSettings(result.settings);
      libraryAiSettingsCache.set(libraryId, normalized);
      return normalized;
    }
    return libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
  }

  async function getCachedOrLoadLibraryAiSettings(libraryId: string): Promise<LibraryAiSettings> {
    const cached = libraryAiSettingsCache.get(libraryId);
    if (cached) return cached;
    return refreshLibraryAiSettingsCache(libraryId);
  }

  async function resolveLibraryAiConfig(libraryId: string) {
    const globalConfig = loadAiConfig();
    const librarySettings = await getCachedOrLoadLibraryAiSettings(libraryId);
    return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
  }

  async function saveLibraryAiSettings(input: {
    libraryId: string;
    modelConfig: LibraryAiModelConfig | null;
    rulesConfig: LibraryAiRulesConfig | null;
  }): Promise<LibraryAiSettings> {
    if (!ctx.workerClient) throw new Error("Library Worker is unavailable.");
    const result = await ctx.workerClient.request({
      type: "ai.library-settings.set",
      libraryId: input.libraryId,
      modelConfig: input.modelConfig,
      rulesConfig: input.rulesConfig,
    });
    if (!result.ok || result.type !== "ai.library-settings.saved") {
      throw new Error("Failed to persist library AI settings.");
    }
    const normalized = normalizeLibraryAiSettings(result.settings);
    libraryAiSettingsCache.set(input.libraryId, normalized);
    return normalized;
  }

  function loadAiConfigForLibrarySync(libraryId: string) {
    const globalConfig = loadAiConfig();
    const librarySettings =
      libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
    return resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings).effective;
  }

  function getDecryptedApiKeyForLibrarySync(libraryId: string): string {
    const globalConfig = loadAiConfig();
    const librarySettings =
      libraryAiSettingsCache.get(libraryId) ?? { ...DEFAULT_LIBRARY_AI_SETTINGS };
    const resolved = resolveEffectiveAiConfigForLibrary(globalConfig, libraryId, librarySettings);
    if (resolved.bindingStatus === "missing_profile") {
      throw new Error("Bound AI profile is missing on this device.");
    }
    if (resolved.resolvedProfileId) {
      return getDecryptedProfileApiKey(resolved.resolvedProfileId);
    }
    return getDecryptedApiKey();
  }

  function clearLibraryCache(libraryId: string): void {
    libraryAiSettingsCache.delete(libraryId);
  }

  return {
    loadAiConfig,
    saveAiConfig,
    saveAiConnectionProfile,
    activateAiConnectionProfile,
    deleteAiConnectionProfile,
    hasCompletedAiProfileMigration,
    getDecryptedApiKey,
    getDecryptedProfileApiKey,
    refreshLibraryAiSettingsCache,
    resolveLibraryAiConfig,
    saveLibraryAiSettings,
    loadAiConfigForLibrarySync,
    getDecryptedApiKeyForLibrarySync,
    clearLibraryCache,
  };
}

export type AiConfigurationRepository = ReturnType<typeof createAiConfigurationRepository>;

// ── Sync Server & Binding Repository ─────────────────────────────────────

export function createSyncConfigurationRepository() {
  let cachedSyncDeviceId: string | undefined;

  const syncServersPath = (): string => path.join(app.getPath("userData"), "sync-servers.json");
  const syncBindingsPath = (): string => path.join(app.getPath("userData"), "sync-bindings.json");

  function readSyncServers(): SyncServerRecord[] {
    const result = readUserJsonFile(syncServersPath());
    if (result.status === "ok") {
      if (Array.isArray(result.value)) return result.value as SyncServerRecord[];
      quarantineUnreadableUserFile(syncServersPath());
    }
    return [];
  }

  function writeSyncServers(servers: SyncServerRecord[]): void {
    writeAtomicJsonFile(syncServersPath(), JSON.stringify(servers, null, 2));
  }

  function readSyncBindings(): Record<string, SyncBindingRecord> {
    const result = readUserJsonFile(syncBindingsPath());
    if (result.status === "ok") {
      const value = result.value;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return value as Record<string, SyncBindingRecord>;
      }
      quarantineUnreadableUserFile(syncBindingsPath());
    }
    return {};
  }

  function writeSyncBindings(bindings: Record<string, SyncBindingRecord>): void {
    writeAtomicJsonFile(syncBindingsPath(), JSON.stringify(bindings, null, 2));
  }

  function resolveSyncServerCredentials(serverId: string): {
    baseUrl: string;
    username?: string;
    password?: string;
    allowInsecureTls: boolean;
  } | null {
    const server = readSyncServers().find((entry) => entry.id === serverId);
    if (!server) return null;
    let password: string | undefined;
    if (server.passwordEncrypted) {
      try {
        password = safeStorage.decryptString(Buffer.from(server.passwordEncrypted, "base64"));
      } catch {
        password = undefined;
      }
    }
    return {
      baseUrl: server.baseUrl,
      username: server.username,
      password,
      allowInsecureTls: server.allowInsecureTls,
    };
  }

  function syncDeviceId(): string {
    if (cachedSyncDeviceId) return cachedSyncDeviceId;
    const file = path.join(app.getPath("userData"), "sync-device.json");
    try {
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as { deviceId?: string };
      if (typeof parsed.deviceId === "string" && parsed.deviceId.length > 0) {
        cachedSyncDeviceId = parsed.deviceId;
        return parsed.deviceId;
      }
    } catch {
      // First launch.
    }
    const deviceId = randomUUID();
    try {
      writeFileSync(file, JSON.stringify({ deviceId }), "utf-8");
    } catch {
      // Fall back to in-memory stable ID for this session.
    }
    cachedSyncDeviceId = deviceId;
    return deviceId;
  }

  return {
    readSyncServers,
    writeSyncServers,
    readSyncBindings,
    writeSyncBindings,
    resolveSyncServerCredentials,
    syncDeviceId,
  };
}

export type SyncConfigurationRepository = ReturnType<typeof createSyncConfigurationRepository>;

// ── Embedding Configuration & Index Facade Repository ────────────────────

export function createEmbeddingConfigurationRepository(ctx: MainRuntimeContext) {
  let embeddingTestIndex: EmbeddingTestIndex | undefined;
  let embeddingHttpIndex: EmbeddingHttpIndex | undefined;

  const embeddingModelsPath = (): string =>
    path.join(app.getPath("userData"), "embedding-models.json");
  const embeddingServicesPath = (): string =>
    path.join(app.getPath("userData"), "embedding-services.json");
  const embeddingBindingsPath = (): string =>
    path.join(app.getPath("userData"), "embedding-library-bindings.json");
  const embeddingServiceKeyPath = (id: string): string =>
    path.join(app.getPath("userData"), "embedding-service-keys", `${id}.bin`);

  function readEmbeddingModels(): unknown {
    const result = readUserJsonFile(embeddingModelsPath());
    return result.status === "ok" ? result.value : null;
  }

  function writeEmbeddingModels(catalog: EmbeddingModelCatalog): void {
    writeAtomicJsonFile(embeddingModelsPath(), JSON.stringify(catalog, null, 2));
  }

  function readEmbeddingServices(): unknown {
    const result = readUserJsonFile(embeddingServicesPath());
    return result.status === "ok" ? result.value : null;
  }

  function writeEmbeddingServices(catalog: EmbeddingServiceCatalog): void {
    writeAtomicJsonFile(embeddingServicesPath(), JSON.stringify(catalog, null, 2));
  }

  function readEmbeddingBindings(): Record<string, EmbeddingLibraryBinding> {
    const result = readUserJsonFile(embeddingBindingsPath());
    if (result.status !== "ok") return {};
    try {
      return parseEmbeddingBindings(result.value);
    } catch {
      quarantineUnreadableUserFile(embeddingBindingsPath());
      return {};
    }
  }

  function writeEmbeddingBindings(bindings: Record<string, EmbeddingLibraryBinding>): void {
    writeAtomicJsonFile(embeddingBindingsPath(), JSON.stringify(bindings, null, 2));
  }

  function hasEmbeddingServiceKey(id: string): boolean {
    return existsSync(embeddingServiceKeyPath(id));
  }

  function readEmbeddingServiceKey(id: string): string | null {
    try {
      return safeStorage.decryptString(readFileSync(embeddingServiceKeyPath(id)));
    } catch {
      return null;
    }
  }

  function writeEmbeddingServiceKey(id: string, apiKey: string): void {
    const filePath = embeddingServiceKeyPath(id);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, safeStorage.encryptString(apiKey));
  }

  function deleteEmbeddingServiceKey(id: string): void {
    rmSync(embeddingServiceKeyPath(id), { force: true });
  }

  function embeddingIndex(): EmbeddingTestIndex {
    embeddingTestIndex ??= new EmbeddingTestIndex({
      configDirectories: [process.cwd(), app.getAppPath()],
      ...(process.platform === "win32"
        ? { koffiPath: createRequire(path.join(app.getAppPath(), "package.json")).resolve("koffi") }
        : {}),
      requestWorker: (command) => {
        if (!ctx.workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
        return ctx.workerClient.request(command);
      },
      installedLayout: (modelId) =>
        resolveInstalledEmbeddingLayout(
          inspectManagedEmbeddingInstall(app.getPath("userData")),
          modelId,
        ),
      resolveMediaBinaries: resolveHostMediaBinaries,
    });
    return embeddingTestIndex;
  }

  function embeddingHttp(): EmbeddingHttpIndex {
    embeddingHttpIndex ??= new EmbeddingHttpIndex({
      requestWorker: (command) => {
        if (!ctx.workerClient) return Promise.reject(new Error("Library Worker is unavailable."));
        return ctx.workerClient.request(command);
      },
      loadService: (id) =>
        parseEmbeddingServiceCatalog(readEmbeddingServices()).services.find(
          (service) => service.id === id,
        ) ?? null,
      readKey: readEmbeddingServiceKey,
      isLibraryEnabled: (libraryId, serviceId) => {
        const binding = readEmbeddingBindings()[libraryId];
        if (!binding) return true;
        const defaultModelId =
          parseEmbeddingModelCatalog(readEmbeddingModels()).defaultModelId ?? "";
        return (
          resolveEffectiveEmbeddingSelection({
            globalEnabled: true,
            defaultModelId,
            libraryBinding: binding,
          }) === serviceId
        );
      },
    });
    return embeddingHttpIndex;
  }

  function catchUpLocal(libraryId: string): void {
    embeddingTestIndex?.catchUp(libraryId);
  }

  function catchUpAll(libraryId: string): void {
    embeddingTestIndex?.catchUp(libraryId);
    embeddingHttpIndex?.catchUp(libraryId);
  }

  function hasInstantiatedIndexes(): boolean {
    return Boolean(embeddingTestIndex || embeddingHttpIndex);
  }

  function closeLocalIndex(): Promise<void> | undefined {
    return embeddingTestIndex?.close();
  }

  function closeHttpIndex(): Promise<void> | undefined {
    return embeddingHttpIndex?.close();
  }

  return {
    readEmbeddingModels,
    writeEmbeddingModels,
    readEmbeddingServices,
    writeEmbeddingServices,
    readEmbeddingBindings,
    writeEmbeddingBindings,
    hasEmbeddingServiceKey,
    readEmbeddingServiceKey,
    writeEmbeddingServiceKey,
    deleteEmbeddingServiceKey,
    embeddingIndex,
    embeddingHttp,
    catchUpLocal,
    catchUpAll,
    hasInstantiatedIndexes,
    closeLocalIndex,
    closeHttpIndex,
  };
}

export type EmbeddingConfigurationRepository = ReturnType<
  typeof createEmbeddingConfigurationRepository
>;

// ── Recent Libraries, Deferred Cleanups & External Staging Repository ───

const PENDING_CLEANUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export function createLibraryPersistenceRepository(
  ctx: MainRuntimeContext,
  options: {
    onRecentLibrariesMutated: () => void;
  },
) {
  let pendingCleanupRetry = 0;
  let pendingCleanupRetryTimer: NodeJS.Timeout | undefined;
  const externalSourceCleanups = new Map<string, () => Promise<void>>();
  const liveExternalLibraryStagingRoots = new Set<string>();

  const recentLibraryPath = (): string =>
    path.join(app.getPath("userData"), "recent-library.json");
  const pendingLibraryCleanupPath = (): string =>
    path.join(app.getPath("userData"), "pending-library-cleanup.json");
  const externalLibraryStagingStorePath = (): string =>
    path.join(app.getPath("userData"), "external-library-staging.json");

  function nativeMenuRecentLibraries(): { path: string; name: string }[] {
    return readRecentLibraryEntries(recentLibraryPath(), (error) => {
      ctx.logger?.error("recent-library.read", error);
    }).map((entry) => ({ path: entry.path, name: entry.name }));
  }

  function rememberOpenedLibrary(
    libraryPath: string,
    displayName: string,
    libraryId?: string,
  ): void {
    rememberRecentLibrary(
      recentLibraryPath(),
      { path: libraryPath, name: displayName, ...(libraryId === undefined ? {} : { libraryId }) },
      {
        onError: (error) => {
          ctx.logger?.error("recent-library.write", error);
        },
      },
    );
    options.onRecentLibrariesMutated();
  }

  async function runPendingLibraryCleanups(round: number): Promise<void> {
    const pendingPath = pendingLibraryCleanupPath();
    const asidePaths = readPendingCleanupAsidePaths(pendingPath, (error) => {
      ctx.logger?.error("pending-library-cleanup.read", error);
    });
    if (asidePaths.length === 0) return;
    if (!ctx.workerClient) return;
    let cleanedPaths: string[];
    let remainingPaths: string[];
    try {
      const outcome = await ctx.workerClient.request({
        type: "system.cleanup-pending-deletions",
        asidePaths,
      });
      if (outcome.ok && outcome.type === "system.cleanup-pending-deletions") {
        cleanedPaths = outcome.cleanedPaths;
        remainingPaths = outcome.remainingPaths;
      } else {
        cleanedPaths = [];
        remainingPaths = asidePaths;
      }
    } catch (error) {
      cleanedPaths = [];
      remainingPaths = asidePaths;
      ctx.logger?.error(
        "pending-library-cleanup.run",
        error instanceof Error ? error : new Error(String(error)),
      );
    }
    const stillPersisted = readPendingCleanupAsidePaths(pendingPath, (error) => {
      ctx.logger?.error("pending-library-cleanup.read", error);
    });
    const remainingSet = new Set(remainingPaths);
    const next = stillPersisted.filter((sidePath) => remainingSet.has(sidePath));
    if (next.length === 0) {
      writePendingCleanupAsidePaths(pendingPath, [], (error) => {
        ctx.logger?.error("pending-library-cleanup.write", error);
      });
      return;
    }
    writePendingCleanupAsidePaths(pendingPath, next, (error) => {
      ctx.logger?.error("pending-library-cleanup.write", error);
    });
    if (cleanedPaths.length > 0) {
      ctx.logger?.info("pending-library-cleanup.deferred", "Removed leftover library roots.", {
        cleanedCount: cleanedPaths.length,
      });
    }
    const delay = PENDING_CLEANUP_RETRY_DELAYS_MS[round];
    if (delay === undefined) {
      ctx.logger?.info(
        "pending-library-cleanup.still-pending",
        "Pending cleanup will retry on next launch.",
        { remaining: next.length },
      );
      return;
    }
    pendingCleanupRetry = round + 1;
    pendingCleanupRetryTimer = setTimeout(() => {
      pendingCleanupRetryTimer = undefined;
      void runPendingLibraryCleanups(pendingCleanupRetry);
    }, delay);
  }

  function retryPendingLibraryCleanups(): void {
    if (pendingCleanupRetryTimer) return;
    void runPendingLibraryCleanups(0);
  }

  function persistExternalLibraryStagingRoot(root: string): void {
    const storePath = externalLibraryStagingStorePath();
    const current = readExternalLibraryStagingRoots(storePath, (error) => {
      ctx.logger?.error("external-library.staging-store.read", error);
    });
    writeExternalLibraryStagingRoots(storePath, [...current, root], (error) => {
      ctx.logger?.error("external-library.staging-store.write", error);
    });
  }

  function forgetExternalLibraryStagingRoot(root: string): void {
    const storePath = externalLibraryStagingStorePath();
    const current = readExternalLibraryStagingRoots(storePath, (error) => {
      ctx.logger?.error("external-library.staging-store.read", error);
    });
    writeExternalLibraryStagingRoots(
      storePath,
      current.filter((value) => value !== root),
      (error) => {
        ctx.logger?.error("external-library.staging-store.write", error);
      },
    );
  }

  function rememberExternalSource(materialized: MaterializedExternalLibrarySource): string {
    externalSourceCleanups.set(materialized.sourceRootPath, materialized.cleanup);
    return materialized.sourceRootPath;
  }

  async function cleanupExternalSource(sourceRootPath: string | undefined): Promise<void> {
    if (!sourceRootPath) return;
    const cleanup = externalSourceCleanups.get(sourceRootPath);
    if (!cleanup) return;
    try {
      await cleanup();
      externalSourceCleanups.delete(sourceRootPath);
    } catch (error) {
      ctx.logger?.error("external-library.archive-cleanup", error);
    }
  }

  async function cleanupAllExternalSources(): Promise<void> {
    const sourceRoots = [...externalSourceCleanups.keys()];
    await Promise.all(sourceRoots.map((sourceRootPath) => cleanupExternalSource(sourceRootPath)));
  }

  async function materializeSelectedExternalLibrary(input: {
    readonly sourcePath: string;
    readonly kind: "eagle" | "billfish";
    readonly fallbackDirectory?: string;
  }): Promise<MaterializedExternalLibrarySource> {
    return materializeExternalLibrarySource({
      sourcePath: input.sourcePath,
      kind: input.kind,
      preferredTempDirectory: tmpdir(),
      fallbackTempDirectory: input.fallbackDirectory,
      registerStagingRoot: (root) => {
        liveExternalLibraryStagingRoots.add(root);
        persistExternalLibraryStagingRoot(root);
      },
      unregisterStagingRoot: (root) => {
        liveExternalLibraryStagingRoots.delete(root);
        forgetExternalLibraryStagingRoot(root);
      },
    });
  }

  function fallbackDirectoryForLibraryId(libraryId: string): string | undefined {
    const entries = readRecentLibraryEntries(recentLibraryPath(), (error) => {
      ctx.logger?.error("recent-library.read", error);
    });
    const match = entries.find((entry) => entry.libraryId === libraryId);
    if (match?.path) return path.dirname(path.resolve(match.path));
    const active = readActiveLibraryPath(recentLibraryPath(), (error) => {
      ctx.logger?.error("recent-library.read", error);
    });
    return active ? path.dirname(path.resolve(active)) : undefined;
  }

  async function sweepOrphanExternalLibraryStagingOnStartup(): Promise<void> {
    const storePath = externalLibraryStagingStorePath();
    const registered = readExternalLibraryStagingRoots(storePath, (error) => {
      ctx.logger?.error("external-library.staging-store.read", error);
    });
    try {
      const result = await sweepOrphanExternalLibraryStaging({
        registeredRoots: registered,
        searchParents: [tmpdir()],
        liveRoots: liveExternalLibraryStagingRoots,
      });
      writeExternalLibraryStagingRoots(storePath, result.remaining, (error) => {
        ctx.logger?.error("external-library.staging-store.write", error);
      });
      if (result.removed.length > 0) {
        ctx.logger?.info("external-library.staging-sweep", "Removed leftover extract directories.", {
          removedCount: result.removed.length,
        });
      }
      if (result.failed.length > 0) {
        ctx.logger?.error(
          "external-library.staging-sweep",
          new Error("Could not remove leftover extract directories."),
          { failedCount: result.failed.length },
        );
      }
    } catch (error) {
      ctx.logger?.error("external-library.staging-sweep", error);
    }
  }

  return {
    recentLibraryPath,
    pendingLibraryCleanupPath,
    nativeMenuRecentLibraries,
    rememberOpenedLibrary,
    retryPendingLibraryCleanups,
    rememberExternalSource,
    cleanupExternalSource,
    cleanupAllExternalSources,
    materializeSelectedExternalLibrary,
    fallbackDirectoryForLibraryId,
    sweepOrphanExternalLibraryStagingOnStartup,
  };
}

export type LibraryPersistenceRepository = ReturnType<typeof createLibraryPersistenceRepository>;

// ── Startup Preferences & Shortcut Bindings Repository ──────────────────

export function createPreferencesAndShortcutsRepository(
  ctx: MainRuntimeContext,
  options: {
    onShortcutBindingsChanged: (bindings: ReturnType<typeof readShortcutBindings>) => void;
  },
) {
  const startupPreferencesPath = (): string =>
    startupPreferencesFilePath(app.getPath("userData"));
  const shortcutBindingsPath = (): string =>
    shortcutBindingsFilePath(app.getPath("userData"));

  function readShortcutBindingsSnapshot() {
    return readShortcutBindings(shortcutBindingsPath());
  }

  async function exportShortcutBindingsFile(): Promise<ShortcutFileExportResult> {
    const copy = resolveNativeDialogCopy(ctx.appLocale, "exportShortcuts");
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ??
      (ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : undefined);
    try {
      const e2ePath =
        process.env.SERPENT_E2E === "1"
          ? process.env.SERPENT_E2E_SHORTCUTS_EXPORT_PATH
          : undefined;
      let filePath = e2ePath;
      if (!filePath) {
        const dialogOptions: Electron.SaveDialogOptions = {
          title: copy.title,
          buttonLabel: copy.buttonLabel,
          defaultPath: "serpent-shortcuts.json",
          filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
        };
        const result = activeWindow
          ? await dialog.showSaveDialog(activeWindow, dialogOptions)
          : await dialog.showSaveDialog(dialogOptions);
        if (result.canceled || !result.filePath) {
          return { ok: false, error: "canceled", canceled: true };
        }
        filePath = result.filePath;
      }
      const bindings = readShortcutBindingsSnapshot();
      writeFileSync(filePath, `${JSON.stringify(bindings, null, 2)}\n`, "utf8");
      return { ok: true, path: filePath };
    } catch (error) {
      ctx.logger?.error("shortcuts.export", error);
      return { ok: false, error: "shortcut-export-failed" };
    } finally {
      ensureRendererKeyboardFocus(activeWindow, {
        reattachHwnd: true,
        reason: "shortcuts.export",
      });
    }
  }

  async function importShortcutBindingsFile(): Promise<ShortcutFileImportResult> {
    const copy = resolveNativeDialogCopy(ctx.appLocale, "importShortcuts");
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ??
      (ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : undefined);
    try {
      const e2ePath =
        process.env.SERPENT_E2E === "1"
          ? process.env.SERPENT_E2E_SHORTCUTS_IMPORT_PATH
          : undefined;
      let selected = e2ePath;
      if (!selected) {
        const dialogOptions: Electron.OpenDialogOptions = {
          title: copy.title,
          buttonLabel: copy.buttonLabel,
          properties: ["openFile"],
          filters: [{ name: copy.filterName ?? "JSON", extensions: ["json"] }],
        };
        const result = activeWindow
          ? await dialog.showOpenDialog(activeWindow, dialogOptions)
          : await dialog.showOpenDialog(dialogOptions);
        selected = result.filePaths[0];
        if (result.canceled || !selected) {
          return { ok: false, error: "canceled", canceled: true };
        }
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(selected, "utf8"));
      } catch {
        return { ok: false, error: "invalid-shortcut-file" };
      }
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        (parsed as { version?: unknown }).version !== 1 ||
        !(parsed as { platforms?: unknown }).platforms ||
        typeof (parsed as { platforms?: unknown }).platforms !== "object" ||
        Array.isArray((parsed as { platforms?: unknown }).platforms)
      ) {
        return { ok: false, error: "invalid-shortcut-file" };
      }
      const imported = parseShortcutBindings(parsed);
      const platform = shortcutPlatformFromProcess(process.platform);
      const validation = validateShortcutBindings(imported, platform);
      if (validation !== null) return { ok: false, error: validation };
      const bindings = withPlatformBindings(
        readShortcutBindingsSnapshot(),
        platform,
        imported.platforms[platform],
      );
      writeShortcutBindings(shortcutBindingsPath(), bindings);
      options.onShortcutBindingsChanged(bindings);
      return { ok: true, bindings };
    } catch (error) {
      ctx.logger?.error("shortcuts.import", error);
      return { ok: false, error: "shortcut-import-failed" };
    } finally {
      ensureRendererKeyboardFocus(activeWindow, {
        reattachHwnd: true,
        reason: "shortcuts.import",
      });
    }
  }

  function storeShortcutBindings(input: unknown): ShortcutBindingsSetResult {
    const current = readShortcutBindingsSnapshot();
    const platform = shortcutPlatformFromProcess(process.platform);
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { ok: false, bindings: current, error: "invalid-shortcut-request" };
    }
    const record = input as { platform?: unknown; bindings?: unknown };
    if (record.platform !== platform) {
      return { ok: false, bindings: current, error: "invalid-shortcut-platform" };
    }
    if (
      !record.bindings ||
      typeof record.bindings !== "object" ||
      Array.isArray(record.bindings)
    ) {
      return { ok: false, bindings: current, error: "invalid-shortcut-bindings" };
    }

    const next: Record<string, ShortcutOverride> = {};
    for (const [actionId, value] of Object.entries(
      record.bindings as Record<string, unknown>,
    )) {
      if (value === null) {
        next[actionId] = null;
        continue;
      }
      const chord = parseShortcutChord(value);
      if (!chord) {
        return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
      }
      const action = findShortcutAction(actionId);
      if (action?.customizable === false) {
        return { ok: false, bindings: current, error: "shortcut-fixed" };
      }
      if (action) {
        const reason = validateShortcutChord(chord, platform, action.scopes, actionId);
        if (reason !== null) {
          return { ok: false, bindings: current, error: "invalid-shortcut-chord" };
        }
      } else if (!Object.prototype.hasOwnProperty.call(current.platforms[platform], actionId)) {
        continue;
      }
      next[actionId] = chord;
    }
    for (const [actionId, value] of Object.entries(current.platforms[platform])) {
      if (!(actionId in next) && !findShortcutAction(actionId)) {
        next[actionId] = value;
      }
    }

    const candidate = withPlatformBindings(current, platform, next);
    if (findAllShortcutConflicts(platform, candidate).length > 0) {
      return { ok: false, bindings: current, error: "shortcut-conflict" };
    }
    writeShortcutBindings(shortcutBindingsPath(), candidate);
    options.onShortcutBindingsChanged(candidate);
    return { ok: true, bindings: candidate };
  }

  function getOSLoginItemState(): {
    openAtLogin: boolean;
    executableWillLaunchAtLogin?: boolean;
    status?: string;
  } {
    const state = app.getLoginItemSettings(
      process.platform === "win32" ? { args: [] } : undefined,
    );
    return {
      openAtLogin: state.openAtLogin,
      ...(process.platform === "win32"
        ? { executableWillLaunchAtLogin: state.executableWillLaunchAtLogin }
        : { status: state.status }),
    };
  }

  function readStartupPreferencesSnapshot(): StartupPreferencesSnapshot {
    const preferences = readStartupPreferences(startupPreferencesPath());
    return createStartupPreferencesSnapshot({
      platform: process.platform,
      packaged: app.isPackaged,
      e2e: process.env.SERPENT_E2E === "1",
      preferences,
      getLoginItemState: getOSLoginItemState,
      onReadError: (error) => ctx.logger?.error("startup.login-item", error),
    });
  }

  function storeStartupPreferences(input: unknown): StartupPreferencesSnapshot {
    const current = readStartupPreferences(startupPreferencesPath());
    const record =
      typeof input === "object" && input !== null
        ? (input as { openAtLogin?: unknown })
        : {};
    const preferences: StartupPreferences = {
      version: 1,
      openAtLogin:
        typeof record.openAtLogin === "boolean" ? record.openAtLogin : current.openAtLogin,
    };
    const snapshot = applyStartupLoginItem({
      platform: process.platform,
      packaged: app.isPackaged,
      e2e: process.env.SERPENT_E2E === "1",
      preferences,
      setLoginItemSettings: (settings) => {
        app.setLoginItemSettings({
          openAtLogin: settings.openAtLogin,
          ...(settings.args === undefined ? {} : { args: [...settings.args] }),
          ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
        });
      },
      getLoginItemState: getOSLoginItemState,
    });
    if (!snapshot.registrationFailed) {
      writeStartupPreferences(startupPreferencesPath(), preferences);
    }
    return snapshot;
  }

  function applyStartupPreferencesOnLaunch(): void {
    const startupPreferences = readStartupPreferences(startupPreferencesPath());
    if (!startupPreferences.openAtLogin) return;
    try {
      applyStartupLoginItem({
        platform: process.platform,
        packaged: app.isPackaged,
        e2e: process.env.SERPENT_E2E === "1",
        preferences: startupPreferences,
        setLoginItemSettings: (settings) => {
          app.setLoginItemSettings({
            openAtLogin: settings.openAtLogin,
            ...(settings.args === undefined ? {} : { args: [...settings.args] }),
            ...(settings.enabled === undefined ? {} : { enabled: settings.enabled }),
          });
        },
      });
    } catch (error) {
      ctx.logger?.error("startup.login-item", error);
    }
  }

  return {
    readShortcutBindingsSnapshot,
    exportShortcutBindingsFile,
    importShortcutBindingsFile,
    storeShortcutBindings,
    readStartupPreferencesSnapshot,
    storeStartupPreferences,
    applyStartupPreferencesOnLaunch,
  };
}

export type PreferencesAndShortcutsRepository = ReturnType<
  typeof createPreferencesAndShortcutsRepository
>;
