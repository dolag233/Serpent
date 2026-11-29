import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from "../../src/shared/ai-analysis-settings";
import {
  DEFAULT_LIBRARY_AI_SETTINGS,
  type LibraryAiSettings,
} from "../../src/shared/ai-library-settings";
import { SYNC_LIBRARY_AI_SETTINGS_FILE } from "../../src/shared/sync-paths";
import type {
  DriverCapabilities,
  RemoteEntry,
  RemoteReadResult,
  RemoteStorageDriver,
  RemoteWriteOptions,
  RemoteWriteResult,
} from "../../src/worker/sync/remote-storage";
import {
  SyncEngine,
  type SyncLibraryPort,
  type SyncRootConfig,
} from "../../src/worker/sync/sync-engine";

class MemoryDriver implements RemoteStorageDriver {
  readonly files = new Map<string, Buffer>();
  private readonly etags = new Map<string, string>();
  private sequence = 0;

  async list(path: string): Promise<RemoteEntry[]> {
    const prefix = path.endsWith("/") ? path : `${path}/`;
    return [...this.files.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({
        path: key,
        isDirectory: false,
        size: this.files.get(key)!.length,
        etag: this.etags.get(key),
      }));
  }

  async read(path: string): Promise<RemoteReadResult> {
    const body = this.files.get(path);
    if (!body) throw new Error(`missing ${path}`);
    return { body, etag: this.etags.get(path) };
  }

  async write(
    path: string,
    body: Buffer,
    options: RemoteWriteOptions = {},
  ): Promise<RemoteWriteResult> {
    if (
      options.ifMatch &&
      this.etags.get(path) &&
      options.ifMatch !== this.etags.get(path)
    ) {
      throw new Error("precondition");
    }
    this.files.set(path, body);
    this.sequence += 1;
    const etag = `"etag-${this.sequence}"`;
    this.etags.set(path, etag);
    return { etag, status: 201 };
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
    this.etags.delete(path);
  }

  async mkdir(): Promise<void> {}

  async move(from: string, to: string): Promise<void> {
    if (from === to) return;
    const body = this.files.get(from);
    if (!body) throw new Error(`missing ${from}`);
    this.files.set(to, body);
    this.files.delete(from);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async probe(): Promise<DriverCapabilities> {
    return {
      auth: "none",
      supportsContentTransfer: true,
      supportsDepthInfinity: true,
      supportsEtagIfMatch: true,
      supportsMove: true,
      supportsLock: false,
    };
  }
}

class SyncAiLibraryStub implements SyncLibraryPort {
  private cache = new Map<string, string>();
  aiSettings: LibraryAiSettings = { ...DEFAULT_LIBRARY_AI_SETTINGS };

  async syncSnapshot(libraryId: string) {
    return {
      library: { libraryId, displayName: "SyncLib" },
      assets: [],
      missingAssets: [],
    };
  }

  async applySyncContentUpdate() {
    return { assetId: "unused", created: false };
  }

  async applySyncRelocate() {}
  async applySyncRecycle() {}

  async applySyncConflictCopy() {
    return { syncId: "unused", contentHash: "0", size: 0 };
  }

  async readSyncManifestCache(libraryId: string) {
    return this.cache.get(libraryId) ?? null;
  }

  async writeSyncManifestCache(libraryId: string, manifestJson: string) {
    this.cache.set(libraryId, manifestJson);
  }

  async readLocalAssetContent() {
    return Buffer.alloc(0);
  }

  async readLibraryAiSettings() {
    return this.aiSettings;
  }

  async applyRemoteLibraryAiSettings(_libraryId: string, settings: LibraryAiSettings) {
    this.aiSettings = settings;
  }
}

const syncRoot: SyncRootConfig = { id: "root-ai", baseUrl: "https://mock/" };
const PROFILE_WORK_ID = "ai_000000000000000000000001";
const PROFILE_OLD_ID = "ai_000000000000000000000002";
const PROFILE_NEW_ID = "ai_000000000000000000000003";

describe("SyncEngine library AI settings LWW sync", () => {
  it("pushes local non-secret AI settings to WebDAV and pulls them on a second device", async () => {
    const driver = new MemoryDriver();

    const libA = new SyncAiLibraryStub();
    libA.aiSettings = {
      version: 1,
      modelConfig: {
        profileId: PROFILE_WORK_ID,
        profileNameHint: "Work Claude",
        modelOverride: "claude-sonnet-4-5",
        maxAnalysisImageEdgePx: 1024,
      },
      rulesConfig: {
        languages: ["en"],
        enabledFields: { description: true, tags: false, rating: true },
        analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
        autoAnalyzeEnabled: true,
      },
      updatedAt: 1_700_000_000_000,
    };
    const engineA = new SyncEngine(libA, { deviceId: "device-a" });
    engineA.buildDriver = () => driver;
    await engineA.syncOnce("lib-ai", syncRoot);

    const remoteAiBytes = driver.files.get(`SyncLib/${SYNC_LIBRARY_AI_SETTINGS_FILE}`);
    expect(remoteAiBytes).toBeDefined();
    const remoteJson = JSON.parse(remoteAiBytes!.toString("utf-8")) as LibraryAiSettings;
    expect(remoteJson.modelConfig?.profileId).toBe(PROFILE_WORK_ID);
    expect(remoteJson.modelConfig?.profileNameHint).toBe("Work Claude");
    expect(remoteJson.rulesConfig?.languages).toEqual(["en"]);
    // Never includes any credential field.
    expect(JSON.stringify(remoteJson)).not.toContain("apiKey");

    const libB = new SyncAiLibraryStub();
    const engineB = new SyncEngine(libB, { deviceId: "device-b" });
    engineB.buildDriver = () => driver;
    await engineB.syncOnce("lib-ai", syncRoot);

    expect(libB.aiSettings.modelConfig).toMatchObject({
      profileId: PROFILE_WORK_ID,
      profileNameHint: "Work Claude",
      modelOverride: "claude-sonnet-4-5",
      maxAnalysisImageEdgePx: 1024,
    });
    expect(libB.aiSettings.rulesConfig?.enabledFields).toEqual({
      description: true,
      tags: false,
      rating: true,
    });
  });

  it("uses LWW updatedAt to overwrite older local settings when remote is newer", async () => {
    const driver = new MemoryDriver();

    const libA = new SyncAiLibraryStub();
    libA.aiSettings = {
      version: 1,
      modelConfig: {
        profileId: PROFILE_OLD_ID,
        profileNameHint: "Old",
        modelOverride: null,
        maxAnalysisImageEdgePx: null,
      },
      rulesConfig: null,
      updatedAt: 1000,
    };
    const engineA = new SyncEngine(libA, { deviceId: "device-a" });
    engineA.buildDriver = () => driver;
    await engineA.syncOnce("lib-lww", syncRoot);

    const libB = new SyncAiLibraryStub();
    const engineB = new SyncEngine(libB, { deviceId: "device-b" });
    engineB.buildDriver = () => driver;
    await engineB.syncOnce("lib-lww", syncRoot);

    // Device B edits with a newer updatedAt and pushes.
    libB.aiSettings = {
      version: 1,
      modelConfig: {
        profileId: PROFILE_NEW_ID,
        profileNameHint: "New",
        modelOverride: null,
        maxAnalysisImageEdgePx: null,
      },
      rulesConfig: {
        languages: ["ja"],
        enabledFields: { description: true, tags: true, rating: true },
        analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
        autoAnalyzeEnabled: false,
      },
      updatedAt: 5000,
    };
    await engineB.syncOnce("lib-lww", syncRoot);

    // Poll reports remote change on Device A, and sync pulls newer config.
    expect(await engineA.pollRemoteChange("lib-lww", syncRoot)).toBe(true);
    await engineA.syncOnce("lib-lww", syncRoot);
    expect(libA.aiSettings.modelConfig?.profileId).toBe(PROFILE_NEW_ID);
    expect(libA.aiSettings.rulesConfig?.languages).toEqual(["ja"]);
  });
});
