import { randomUUID } from "node:crypto";
import path from "node:path";

import { app, ipcMain, shell, utilityProcess } from "electron";

import type {
  AutomationCommandGateway,
  AutomationExecutionContext,
} from "../../automation/command-gateway";
import { AUTOMATION_API_VERSION } from "../../automation/command-registry";
import { pluginTargetLibraryIdSchema } from "../../plugins/plugin-commands";
import { createContributionRegistry } from "../../plugins/plugin-contributions";
import { validatePluginCauseChain } from "../../plugins/plugin-domain-events";
import {
  pluginHostCommandRequiresBoundLibrary,
  resolvePluginHostCommandLibraryId,
} from "../../plugins/plugin-host-command-target";
import {
  pluginJobOwnerCanRetry,
  pluginJobOwnerMatches,
} from "../../plugins/plugin-jobs";
import { PLUGIN_API_VERSION } from "../../plugins/plugin-manifest";
import { automationCapabilitiesFromPluginPermissions } from "../../plugins/plugin-permission-capabilities";
import { createPluginProviderRegistry } from "../../plugins/plugin-providers";
import { PluginHostCommandError } from "../../shared/plugin-host-command-error";
import { PluginInputCaptureBroker } from "../../shared/plugin-input-capture";
import type { PluginInputCaptureSessionsPayload } from "../../shared/plugin-input-capture-renderer";
import {
  PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL,
  PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
  PLUGIN_INSTALL_PROGRESS_CHANNEL,
  PLUGIN_MANAGER_CHANNEL,
} from "../../shared/protocol/channels";
import {
  resolveBundledPluginsDirectory,
  seedBundledPlugins,
} from "../bundled-plugins";
import type { NetworkService } from "../network-service";
import { normalizeAutomationAssetSearchInput } from "../normalize-automation-asset-search-input";
import { PluginActivationCoordinator } from "../plugin-activation-coordinator";
import { PluginCommunityCatalogStore } from "../plugin-community-catalog-store";
import { PluginCrashAttributionStore } from "../plugin-crash-attribution-store";
import { loadOrCreatePluginDeviceId } from "../plugin-device-identity";
import { PluginJobScheduler } from "../plugin-job-scheduler";
import { PluginMcpExposureStore } from "../plugin-mcp-exposure-store";
import { PluginMcpToolProvider } from "../plugin-mcp-tool-provider";
import { createPluginPackageRequestHandler } from "../plugin-package-ipc";
import { PluginPackageManager } from "../plugin-package-manager";
import { PluginProviderScheduler } from "../plugin-provider-scheduler";
import {
  PluginRuntimeSupervisor,
  type PluginRuntimeHostCommandHandler,
  type PluginRuntimeInputCaptureStartHandler,
  type PluginRuntimeJobControlHandler,
  type PluginRuntimeJobEnqueueHandler,
  type PluginRuntimeJobProgressHandler,
  type PluginRuntimeStorageHandler,
} from "../plugin-runtime-supervisor";
import { PluginSettingsStore } from "../plugin-settings-store";
import {
  PluginStorageStore,
  PluginStorageStoreError,
} from "../plugin-storage-store";
import { PluginTrustedRuntimeSupervisor } from "../plugin-trusted-runtime-supervisor";
import type { AiConfigurationRepository } from "./persistence-repositories";
import {
  broadcastToWorkspaceWindows,
  isAuthorizedWindowSender,
  type MainRuntimeContext,
} from "./runtime-context";

function currentPluginCompatibilityPlatform():
  | { platform: "darwin" | "win32" | "linux"; arch: "arm64" | "x64" | "ia32" }
  | undefined {
  const platform = process.platform;
  const arch = process.arch;
  if (
    (platform !== "darwin" && platform !== "win32" && platform !== "linux") ||
    (arch !== "arm64" && arch !== "x64" && arch !== "ia32")
  ) {
    return undefined;
  }
  return { platform, arch };
}

export function createPluginHostCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    aiRepo: AiConfigurationRepository;
    ensureNetworkService: () => NetworkService;
    processAiQueue: (libraryId: string) => Promise<void>;
    selectPluginPackageForInstall: (
      sourceKind: "zip" | "folder",
    ) => Promise<string | undefined>;
    getAutomationGateway: () => AutomationCommandGateway | undefined;
    getPluginAutomationContexts: () => Map<string, AutomationExecutionContext>;
    notifyMcpToolsChanged: () => void;
  },
) {
  let pluginRuntimeSupervisor: PluginRuntimeSupervisor | undefined;
  let pluginTrustedRuntimeSupervisor: PluginTrustedRuntimeSupervisor | undefined;
  let pluginInputCaptureBroker: PluginInputCaptureBroker | undefined;
  let pluginInputCaptureFlushTimer: NodeJS.Timeout | undefined;
  let pluginActivationCoordinator: PluginActivationCoordinator | undefined;
  let pluginJobScheduler: PluginJobScheduler | undefined;
  let pluginProviderScheduler: PluginProviderScheduler | undefined;
  let pluginPackageManager: PluginPackageManager | undefined;
  let pluginCommunityCatalogStore: PluginCommunityCatalogStore | undefined;
  let pluginMcpToolProvider: PluginMcpToolProvider | undefined;
  let pluginCrashAttributionSessionId = "";
  let pluginCrashAttributionStore: PluginCrashAttributionStore | undefined;
  let pluginStorageStore: PluginStorageStore | undefined;
  let pluginSettingsStore: PluginSettingsStore | undefined;
  let pluginMcpExposureStore: PluginMcpExposureStore | undefined;

  function ensurePluginCommunityCatalogStore(): PluginCommunityCatalogStore {
    pluginCommunityCatalogStore ??= new PluginCommunityCatalogStore({
      userDataDirectory: app.getPath("userData"),
      fetchImpl: deps.ensureNetworkService().fetch,
    });
    return pluginCommunityCatalogStore;
  }

  function buildPluginInputCaptureSessionsPayload(): PluginInputCaptureSessionsPayload {
    const sessions = pluginInputCaptureBroker?.activeSessions() ?? [];
    return {
      sessions: sessions.map((session) => ({
        sessionId: session.sessionId,
        scope: session.scope,
        ...(session.ownerViewId === undefined
          ? {}
          : { ownerViewId: session.ownerViewId }),
        keyboard: session.keyboard,
        pointer: session.pointer,
      })),
    };
  }

  function publishPluginInputCaptureSessionsToRenderer(): void {
    broadcastToWorkspaceWindows(
      ctx,
      PLUGIN_INPUT_CAPTURE_SESSIONS_CHANNEL,
      buildPluginInputCaptureSessionsPayload(),
    );
  }

  function schedulePluginInputCaptureFlush(): void {
    if (pluginInputCaptureFlushTimer !== undefined) return;
    pluginInputCaptureFlushTimer = setTimeout(() => {
      pluginInputCaptureFlushTimer = undefined;
      pluginInputCaptureBroker?.flush();
    }, 0);
  }

  function deliverWidgetEvent(
    pluginInstanceId: string,
    sessionId: string,
    event: Parameters<PluginRuntimeSupervisor["deliverWidgetEvent"]>[2],
  ): void {
    pluginRuntimeSupervisor?.deliverWidgetEvent(pluginInstanceId, sessionId, event);
    pluginTrustedRuntimeSupervisor?.deliverWidgetEvent(
      pluginInstanceId,
      sessionId,
      event,
    );
  }

  function pluginThumbnailExtensionsFor(libraryId: string): string[] {
    const extensions = new Set<string>();
    for (const provider of pluginActivationCoordinator?.listActiveProviders(
      libraryId,
    ) ?? []) {
      if (provider.kind !== "thumbnail") continue;
      for (const raw of provider.extensions ?? []) {
        const extension = raw.replace(/^\./u, "").toLowerCase();
        if (/^[a-z0-9][a-z0-9+_-]*$/u.test(extension)) extensions.add(extension);
      }
    }
    return [...extensions];
  }

  async function syncPluginThumbnailExtensions(): Promise<void> {
    const client = ctx.workerClient;
    if (!client) return;
    const listed = await client.request({ type: "library.list" });
    if (!listed.ok || listed.type !== "library.list") return;
    for (const library of listed.libraries) {
      client.publishPluginThumbnailExtensions(
        library.libraryId,
        pluginThumbnailExtensionsFor(library.libraryId),
      );
    }
  }

  async function notifyLibraryOpenedSideEffects(input: {
    libraryId: string;
    libraryDirectory: string;
  }): Promise<void> {
    await deps.aiRepo.refreshLibraryAiSettingsCache(input.libraryId).catch(() => undefined);
    void deps.processAiQueue(input.libraryId);
    try {
      await pluginActivationCoordinator?.onLibraryOpened({
        libraryId: input.libraryId,
        libraryDirectory: input.libraryDirectory,
      });
    } catch (error) {
      ctx.logger?.error("plugin.activation.library-opened", error, {
        libraryId: input.libraryId,
      });
    }
    pluginJobScheduler?.tick(input.libraryId);
    await syncPluginThumbnailExtensions();
    ctx.workerClient?.publishShowMissingLinkedFiles(ctx.showMissingLinkedFiles);
  }

  async function initializePluginSystem(): Promise<void> {
    const executePluginHostCommand: PluginRuntimeHostCommandHandler = async (
      commandId,
      input,
      context,
    ) => {
      const gateway = deps.getAutomationGateway();
      if (gateway === undefined) throw new Error("Automation Gateway is unavailable.");
      const cause = validatePluginCauseChain(context.causeChain);
      if (!cause.ok) {
        throw new Error(cause.message);
      }
      const resolvedTarget = resolvePluginHostCommandLibraryId({
        commandId,
        libraryId: context.libraryId,
        ...(context.targetLibraryId === undefined
          ? {}
          : { targetLibraryId: context.targetLibraryId }),
      });
      if (!resolvedTarget.ok) {
        throw new Error(resolvedTarget.message);
      }
      const activeInstance = pluginActivationCoordinator?.findActiveInstance(
        context.instanceId,
      );
      if (activeInstance === undefined) {
        throw new Error("The plugin instance is no longer active.");
      }
      let boundLibraryId = resolvedTarget.libraryId;
      if (boundLibraryId !== null) {
        if (
          activeInstance.instanceScope === "library" &&
          activeInstance.activationLibraryId !== boundLibraryId
        ) {
          throw new Error("A library-scoped plugin cannot target another library.");
        }
        const libraries = await ctx.workerClient?.request({ type: "library.list" });
        const libraryIsOpen =
          libraries?.ok === true &&
          libraries.type === "library.list" &&
          libraries.libraries.some((library) => library.libraryId === boundLibraryId);
        if (!libraryIsOpen) {
          if (pluginHostCommandRequiresBoundLibrary(commandId)) {
            throw new Error("The plugin command target library is not open.");
          }
          boundLibraryId = null;
        }
      }
      const executionId =
        context.targetLibraryId === undefined || boundLibraryId === null
          ? context.instanceId
          : `${context.instanceId}:${boundLibraryId}`;
      deps.getPluginAutomationContexts().set(executionId, {
        executionId,
        source: "plugin",
        libraryId: boundLibraryId,
        grantedCapabilities: automationCapabilitiesFromPluginPermissions(
          context.permissions,
        ),
        pluginId: context.pluginId,
        pluginInstanceId: context.instanceId,
      });
      const commandInput =
        commandId === "asset.search"
          ? normalizeAutomationAssetSearchInput(input)
          : input;
      if (commandInput === undefined) {
        throw new Error("Invalid search query.");
      }
      const result = await gateway.execute({
        apiVersion: AUTOMATION_API_VERSION,
        commandId,
        executionId,
        input: commandInput,
      });
      if (!result.ok) {
        const failure =
          "challenge" in result && result.challenge !== undefined
            ? {
                code: "AUTOMATION_CHALLENGE_REQUIRED",
                message: "Dangerous operation requires agent confirmation.",
              }
            : (result as { error: { code: string; message: string } }).error;
        ctx.logger?.error(
          "plugin.host-command.gateway-failed",
          new Error(failure.message ?? failure.code),
          {
            instanceId: context.instanceId,
            pluginId: context.pluginId,
            commandId,
            errorCode: failure.code,
          },
        );
        throw new PluginHostCommandError(
          failure.code,
          failure.message ?? failure.code,
        );
      }
      return result.result;
    };

    pluginCrashAttributionSessionId = randomUUID();
    pluginCrashAttributionStore = new PluginCrashAttributionStore(
      app.getPath("userData"),
    );

    const resolvePluginDisplayNameForCrash = async (crash: {
      pluginId: string;
      packageHash: string;
      libraryDirectory: string;
    }): Promise<string> => {
      if (pluginPackageManager === undefined) return crash.pluginId;
      try {
        const [userPkgs, libPkgs] = await Promise.all([
          pluginPackageManager.listInstalled({ scope: "user", integrity: "metadata" }),
          crash.libraryDirectory &&
          crash.libraryDirectory !== "__serpent_global_runtime__"
            ? pluginPackageManager.listInstalled({
                scope: "library",
                libraryDirectory: crash.libraryDirectory,
                integrity: "metadata",
              })
            : Promise.resolve([]),
        ]);
        const match = [...userPkgs, ...libPkgs].find(
          (entry) =>
            entry.status === "valid" &&
            entry.package.lock.pluginId === crash.pluginId &&
            entry.package.lock.packageHash === crash.packageHash,
        );
        return match?.status === "valid"
          ? match.package.manifest.name
          : crash.pluginId;
      } catch {
        return crash.pluginId;
      }
    };

    const recordPluginRuntimeCrash = (crash: {
      instanceId: string;
      libraryId: string;
      libraryDirectory: string;
      pluginId: string;
      packageHash: string;
      failureCode: string;
    }): void => {
      pluginInputCaptureBroker?.releaseForInstance(
        crash.instanceId,
        "plugin-crashed",
      );
      void resolvePluginDisplayNameForCrash(crash)
        .then((pluginName) =>
          pluginCrashAttributionStore!.record({
            pluginId: crash.pluginId,
            pluginName,
            libraryId: crash.libraryId,
            packageHash: crash.packageHash,
            failureCode: crash.failureCode,
            sessionId: pluginCrashAttributionSessionId,
          }),
        )
        .catch((error) => {
          ctx.logger?.error("plugin.runtime.crash-attribution", error, crash);
        });
      void pluginPackageManager
        ?.recordRuntimeCrash({
          libraryId: crash.libraryId,
          libraryDirectory: crash.libraryDirectory,
          pluginId: crash.pluginId,
          packageHash: crash.packageHash,
          failureCode: crash.failureCode,
        })
        .catch((error) => {
          ctx.logger?.error("plugin.runtime.crash-record", error, crash);
        });
    };

    pluginStorageStore = new PluginStorageStore(app.getPath("userData"));
    pluginSettingsStore = new PluginSettingsStore(app.getPath("userData"));
    pluginMcpExposureStore = new PluginMcpExposureStore(app.getPath("userData"));
    await pluginMcpExposureStore.load();

    const executePluginStorage: PluginRuntimeStorageHandler = async (input) => {
      if (input.operation === "setting-get") {
        const { instanceId, libraryId, libraryDirectory, permissions } = input.context;
        const record = pluginActivationCoordinator?.findActiveInstance(instanceId);
        const key = input.key;
        if (!record || record.instanceScope !== "library" || !permissions.includes("ui.settings")
          || !key || !record.manifest.contributes.settings.some(setting => setting.id === key)) {
          throw new PluginStorageStoreError("PLUGIN_STORAGE_PERMISSION", "Setting is unavailable.");
        }
        const snapshot = await pluginSettingsStore!.getEffective({ libraryId, libraryDirectory, manifest: record.manifest });
        return snapshot.values[key];
      }
      if (
        input.operation === "asset-data-get" ||
        input.operation === "asset-data-set" ||
        input.operation === "asset-data-delete" ||
        input.operation === "asset-data-list"
      ) {
        const needsWrite =
          input.operation === "asset-data-set" ||
          input.operation === "asset-data-delete";
        const requiredPermission = needsWrite ? "storage.write" : "storage.read";
        if (!input.context.permissions.includes(requiredPermission)) {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_PERMISSION",
            `This plugin did not declare the ${requiredPermission} permission.`,
          );
        }
        if (input.context.libraryId === "__serpent_global_runtime__") {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_INVALID",
            "Per-asset plugin data is scoped to a library instance.",
          );
        }
        if (input.assetId === undefined) {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_KEY_INVALID",
            "This asset data operation requires an assetId.",
          );
        }
        const client = ctx.workerClient;
        if (client === undefined) {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_INVALID",
            "Library worker is unavailable.",
          );
        }
        if (input.operation === "asset-data-list") {
          const res = await client.request({
            type: "plugin.asset-data.list",
            libraryId: input.context.libraryId,
            assetId: input.assetId,
            pluginId: input.context.pluginId,
          });
          if (!res.ok || res.type !== "plugin.asset-data.keys") {
            throw new PluginStorageStoreError(
              "PLUGIN_STORAGE_INVALID",
              "Failed to list plugin asset data keys.",
            );
          }
          return { keys: res.keys };
        }
        if (input.key === undefined) {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_KEY_INVALID",
            "This asset data operation requires a key.",
          );
        }
        if (input.operation === "asset-data-get") {
          const res = await client.request({
            type: "plugin.asset-data.get",
            libraryId: input.context.libraryId,
            assetId: input.assetId,
            pluginId: input.context.pluginId,
            key: input.key,
          });
          if (!res.ok || res.type !== "plugin.asset-data.value") {
            throw new PluginStorageStoreError(
              "PLUGIN_STORAGE_INVALID",
              "Failed to read plugin asset data.",
            );
          }
          return { value: res.value };
        }
        if (input.operation === "asset-data-delete") {
          const res = await client.request({
            type: "plugin.asset-data.delete",
            libraryId: input.context.libraryId,
            assetId: input.assetId,
            pluginId: input.context.pluginId,
            key: input.key,
          });
          if (!res.ok || res.type !== "plugin.asset-data.deleted") {
            throw new PluginStorageStoreError(
              "PLUGIN_STORAGE_INVALID",
              "Failed to delete plugin asset data.",
            );
          }
          return { deleted: res.deleted };
        }
        const res = await client.request({
          type: "plugin.asset-data.set",
          libraryId: input.context.libraryId,
          assetId: input.assetId,
          pluginId: input.context.pluginId,
          key: input.key,
          value: input.value,
        });
        if (!res.ok || res.type !== "plugin.asset-data.written") {
          throw new PluginStorageStoreError(
            "PLUGIN_STORAGE_INVALID",
            "Failed to save plugin asset data.",
          );
        }
        return { ok: true };
      }
      try {
        return await pluginStorageStore!.execute({
          operation: input.operation,
          scope: input.scope ?? "library",
          pluginId: input.context.pluginId,
          libraryId: input.context.libraryId,
          libraryDirectory: input.context.libraryDirectory,
          permissions: input.context.permissions,
          ...(input.key === undefined ? {} : { key: input.key }),
          ...(input.documentId === undefined ? {} : { documentId: input.documentId }),
          ...(input.value === undefined ? {} : { value: input.value }),
        });
      } catch (error) {
        if (error instanceof PluginStorageStoreError) throw error;
        throw error;
      }
    };

    const resolvePluginJobTargetLibrary = async (input: {
      instanceId: string;
      requestedTargetLibraryId?: string;
      ambientLibraryId: string;
    }): Promise<{
      record: NonNullable<ReturnType<PluginActivationCoordinator["findActiveInstance"]>>;
      libraryId: string;
    }> => {
      const coordinator = pluginActivationCoordinator;
      const client = ctx.workerClient;
      if (coordinator === undefined || client === undefined) {
        throw Object.assign(
          new Error("Plugin jobs are unavailable in this session."),
          { code: "JOBS_UNAVAILABLE" },
        );
      }
      const record = coordinator.findActiveInstance(input.instanceId);
      if (record === undefined) {
        throw Object.assign(new Error("The plugin instance is no longer active."), {
          code: "INSTANCE_GONE",
        });
      }
      if (
        record.instanceScope === "global" &&
        input.requestedTargetLibraryId === undefined
      ) {
        throw Object.assign(
          new Error("Global plugin jobs require an explicit open target library."),
          { code: "JOB_TARGET_REQUIRED" },
        );
      }
      const candidate = input.requestedTargetLibraryId ?? input.ambientLibraryId;
      const parsedTarget = pluginTargetLibraryIdSchema.safeParse(candidate);
      if (!parsedTarget.success) {
        throw Object.assign(new Error("The plugin job target library is invalid."), {
          code: "JOB_TARGET_INVALID",
        });
      }
      if (
        record.instanceScope === "library" &&
        record.activationLibraryId !== parsedTarget.data
      ) {
        throw Object.assign(
          new Error("A library-scoped plugin cannot target another library."),
          { code: "JOB_TARGET_SCOPE_VIOLATION" },
        );
      }
      const libraries = await client.request({ type: "library.list" });
      if (
        !libraries.ok ||
        libraries.type !== "library.list" ||
        !libraries.libraries.some((library) => library.libraryId === parsedTarget.data)
      ) {
        throw Object.assign(new Error("The plugin job target library is not open."), {
          code: "JOB_TARGET_NOT_OPEN",
        });
      }
      return { record, libraryId: parsedTarget.data };
    };

    const handlePluginJobEnqueue: PluginRuntimeJobEnqueueHandler = async (input) => {
      const client = ctx.workerClient;
      if (client === undefined) {
        throw Object.assign(
          new Error("Plugin jobs are unavailable in this session."),
          { code: "JOBS_UNAVAILABLE" },
        );
      }
      const { record, libraryId } = await resolvePluginJobTargetLibrary({
        instanceId: input.instanceId,
        requestedTargetLibraryId: input.targetLibraryId,
        ambientLibraryId: input.context.libraryId,
      });
      const coordinator = pluginActivationCoordinator;
      if (coordinator === undefined) {
        throw Object.assign(
          new Error("Plugin jobs are unavailable in this session."),
          { code: "JOBS_UNAVAILABLE" },
        );
      }
      const validated = coordinator.validateJobEnqueue({
        instanceId: input.instanceId,
        handlerId: input.handlerId,
        ...(input.recoveryStrategy === undefined
          ? {}
          : { recoveryStrategy: input.recoveryStrategy }),
      });
      if (!validated.ok) {
        throw Object.assign(new Error(validated.message), { code: validated.code });
      }
      const result = await client.request({
        type: "plugin.jobs.enqueue",
        libraryId,
        ownerPluginId: input.context.pluginId,
        ownerPackageHash: input.context.packageHash,
        ownerPluginInstanceId: input.instanceId,
        ownerScope: record.instanceScope,
        ownerLibraryId: libraryId,
        pluginHandlerId: input.handlerId,
        payload: input.payload,
        recoveryStrategy: validated.recoveryStrategy,
      });
      if (!result.ok || result.type !== "plugin.jobs.enqueued") {
        throw Object.assign(
          new Error(
            result.ok
              ? "Plugin job enqueue returned an unexpected result."
              : result.error.reason,
          ),
          { code: result.ok ? "JOB_ENQUEUE_FAILED" : result.error.code },
        );
      }
      pluginJobScheduler?.tick(libraryId);
      return { jobId: result.job.jobId };
    };

    const handlePluginJobProgress: PluginRuntimeJobProgressHandler = async (input) => {
      const client = ctx.workerClient;
      if (client === undefined) {
        throw Object.assign(
          new Error("Plugin jobs are unavailable in this session."),
          { code: "JOBS_UNAVAILABLE" },
        );
      }
      const { record, libraryId: targetLibraryId } =
        await resolvePluginJobTargetLibrary({
          instanceId: input.instanceId,
          requestedTargetLibraryId: input.targetLibraryId,
          ambientLibraryId: input.context.libraryId,
        });
      const result = await client.request({
        type: "plugin.jobs.report-progress",
        libraryId: targetLibraryId,
        jobId: input.jobId,
        ownerPluginId: input.context.pluginId,
        ownerPackageHash: input.context.packageHash,
        ownerPluginInstanceId: input.instanceId,
        ownerScope: record.instanceScope,
        ownerLibraryId: targetLibraryId,
        ...input.progress,
      });
      if (!result.ok || result.type !== "plugin.jobs.completed") {
        throw Object.assign(
          new Error(
            result.ok
              ? "Plugin job progress returned an unexpected result."
              : result.error.reason,
          ),
          { code: result.ok ? "JOB_PROGRESS_FAILED" : result.error.code },
        );
      }
    };

    const handlePluginJobControl: PluginRuntimeJobControlHandler = async (input) => {
      const client = ctx.workerClient;
      const coordinator = pluginActivationCoordinator;
      if (client === undefined || coordinator === undefined) {
        throw Object.assign(
          new Error("Plugin jobs are unavailable in this session."),
          { code: "JOBS_UNAVAILABLE" },
        );
      }
      const { record, libraryId } = await resolvePluginJobTargetLibrary({
        instanceId: input.instanceId,
        requestedTargetLibraryId: input.targetLibraryId,
        ambientLibraryId: input.context.libraryId,
      });
      const listed = await client.request({ type: "plugin.jobs.list", libraryId });
      if (!listed.ok || listed.type !== "plugin.jobs.listed") {
        throw Object.assign(new Error("The plugin job list could not be read."), {
          code: "JOB_LIST_FAILED",
        });
      }
      const job = listed.jobs.find((candidate) => candidate.jobId === input.jobId);
      const owner = {
        pluginId: record.pluginId,
        packageHash: record.packageHash,
        pluginInstanceId: record.instanceId,
        scope: record.instanceScope,
        libraryId,
      } as const;
      const ownsJob =
        job !== undefined &&
        (input.action === "retry"
          ? pluginJobOwnerCanRetry(job, owner)
          : pluginJobOwnerMatches(job, owner));
      if (!ownsJob) {
        throw Object.assign(new Error("The plugin does not own this job."), {
          code: "JOB_OWNERSHIP_MISMATCH",
        });
      }
      const capabilities = {
        handlerId: job.pluginHandlerId,
        resumable: job.recoveryStrategy === "checkpoint",
        ...(job.checkpoint?.version === undefined
          ? { checkpointVersion: "v1" }
          : { checkpointVersion: job.checkpoint.version }),
      } as const;
      const requestOwner = {
        ownerPluginId: record.pluginId,
        ownerPackageHash: record.packageHash,
        ownerPluginInstanceId: record.instanceId,
        ownerScope: record.instanceScope,
        ownerLibraryId: libraryId,
      } as const;
      let result: Awaited<ReturnType<typeof client.request>>;
      switch (input.action) {
        case "cancel":
          result = await client.request({
            type: "plugin.jobs.cancel",
            libraryId,
            jobId: input.jobId,
            ...requestOwner,
            reason: input.reason,
          });
          break;
        case "pause":
          if (input.checkpoint === undefined) {
            throw Object.assign(
              new Error("Pausing a plugin job requires a checkpoint."),
              { code: "CHECKPOINT_REQUIRED" },
            );
          }
          result = await client.request({
            type: "plugin.jobs.pause",
            libraryId,
            jobId: input.jobId,
            ...requestOwner,
            capabilities,
            checkpoint: input.checkpoint,
          });
          break;
        case "resume":
          result = await client.request({
            type: "plugin.jobs.resume",
            libraryId,
            jobId: input.jobId,
            ...requestOwner,
            capabilities,
          });
          break;
        case "retry":
          result = await client.request({
            type: "plugin.jobs.retry",
            libraryId,
            jobId: input.jobId,
            ...requestOwner,
            retryInput: input.retryInput,
          });
          break;
      }
      if (!result.ok || !("job" in result)) {
        throw Object.assign(
          new Error(
            result.ok
              ? "Plugin job control returned an unexpected result."
              : result.error.reason,
          ),
          { code: result.ok ? "JOB_CONTROL_FAILED" : result.error.code },
        );
      }
      if (
        (input.action === "cancel" || input.action === "pause") &&
        result.job !== null
      ) {
        if (record.mode === "restricted") {
          pluginRuntimeSupervisor?.signalJob(
            record.instanceId,
            input.jobId,
            input.action,
            input.reason,
          );
        } else {
          pluginTrustedRuntimeSupervisor?.signalJob(
            record.instanceId,
            input.jobId,
            input.action,
            input.reason,
          );
        }
      }
      if (input.action === "resume" || input.action === "retry") {
        pluginJobScheduler?.tick(libraryId);
      }
      return { job: result.job };
    };

    const onPluginInstanceActivated = (input: { libraryId: string }): void => {
      pluginJobScheduler?.tick(input.libraryId);
    };

    const handlePluginInputCaptureStart: PluginRuntimeInputCaptureStartHandler = (
      input,
    ) => {
      if (pluginInputCaptureBroker === undefined) {
        return {
          ok: false,
          code: "CAPTURE_UNAVAILABLE",
          message: "Input capture is unavailable in this session.",
        };
      }
      return pluginInputCaptureBroker.start({
        ...input.options,
        instanceId: input.instanceId,
        pluginId: input.pluginId,
        libraryId: input.libraryId,
        permissions: input.permissions,
      });
    };

    pluginInputCaptureBroker = new PluginInputCaptureBroker({
      onStart: () => {
        publishPluginInputCaptureSessionsToRenderer();
      },
      onEvent: (session, event) => {
        pluginRuntimeSupervisor?.deliverInputCaptureEvent(
          session.instanceId,
          session.sessionId,
          event,
        );
        pluginTrustedRuntimeSupervisor?.deliverInputCaptureEvent(
          session.instanceId,
          session.sessionId,
          event,
        );
      },
      onEnd: (session, reason) => {
        pluginRuntimeSupervisor?.endInputCapture(
          session.instanceId,
          session.sessionId,
          reason,
        );
        pluginTrustedRuntimeSupervisor?.endInputCapture(
          session.instanceId,
          session.sessionId,
          reason,
        );
        publishPluginInputCaptureSessionsToRenderer();
      },
    });

    pluginRuntimeSupervisor = new PluginRuntimeSupervisor({
      modulePath: path.join(ctx.mainBundleDirectory, "plugin_standard_host.js"),
      fork: (modulePath) =>
        utilityProcess.fork(modulePath, [], {
          serviceName: "Serpent Plugin Standard Host",
          stdio: "pipe",
        }),
      executeHostCommand: executePluginHostCommand,
      executeStorage: executePluginStorage,
      handleJobEnqueue: handlePluginJobEnqueue,
      handleJobProgress: handlePluginJobProgress,
      handleJobControl: handlePluginJobControl,
      handleInputCaptureStart: handlePluginInputCaptureStart,
      handleInputCaptureRelease: (_instanceId, sessionId) => {
        pluginInputCaptureBroker?.release(sessionId);
      },
      onInstanceDeactivated: (instanceId) => {
        pluginInputCaptureBroker?.releaseForInstance(
          instanceId,
          "plugin-deactivated",
        );
      },
      onInstanceCrashed: ({ instanceId, failureCode }) => {
        pluginActivationCoordinator?.onInstanceCrashed({
          instanceId,
          failureCode,
        });
      },
      onCrash: recordPluginRuntimeCrash,
      onInstanceActivated: onPluginInstanceActivated,
      logger: ctx.logger,
    });

    pluginTrustedRuntimeSupervisor = new PluginTrustedRuntimeSupervisor({
      modulePath: path.join(ctx.mainBundleDirectory, "plugin_trusted_host.js"),
      fork: (modulePath) =>
        utilityProcess.fork(modulePath, [], {
          serviceName: "Serpent Plugin Trusted Host",
          stdio: "pipe",
        }),
      executeHostCommand: executePluginHostCommand,
      executeStorage: executePluginStorage,
      handleJobEnqueue: handlePluginJobEnqueue,
      handleJobProgress: handlePluginJobProgress,
      handleJobControl: handlePluginJobControl,
      handleInputCaptureStart: handlePluginInputCaptureStart,
      handleInputCaptureRelease: (_instanceId, sessionId) => {
        pluginInputCaptureBroker?.release(sessionId);
      },
      onInstanceDeactivated: (instanceId) => {
        pluginInputCaptureBroker?.releaseForInstance(
          instanceId,
          "plugin-deactivated",
        );
      },
      onInstanceCrashed: ({ instanceId, failureCode }) => {
        pluginActivationCoordinator?.onInstanceCrashed({
          instanceId,
          failureCode,
        });
      },
      onInstanceActivated: onPluginInstanceActivated,
      onCrash: recordPluginRuntimeCrash,
      logger: ctx.logger,
    });

    const pluginCompatibility = currentPluginCompatibilityPlatform();
    const nodeAbi = Number(process.versions.modules);
    if (
      pluginCompatibility === undefined ||
      !Number.isSafeInteger(nodeAbi) ||
      nodeAbi <= 0
    ) {
      ctx.logger?.error(
        "plugin.platform",
        new Error("This platform cannot run the plugin package manager."),
        {
          platform: process.platform,
          arch: process.arch,
          nodeAbi: process.versions.modules,
        },
      );
      return;
    }

    pluginPackageManager = new PluginPackageManager({
      userDataDirectory: app.getPath("userData"),
      deviceId: await loadOrCreatePluginDeviceId(app.getPath("userData")),
      serpentVersion: app.getVersion(),
      pluginApiVersion: PLUGIN_API_VERSION,
      ...pluginCompatibility,
      nodeAbi,
      logger: ctx.logger,
      onDeviceStateRecovered: () => {
        ctx.pendingPluginDeviceStateRecoveryNotice = true;
      },
    });

    pluginActivationCoordinator = new PluginActivationCoordinator({
      packageManager: pluginPackageManager,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      globalRuntimeContext: {
        libraryId: "__serpent_global_runtime__",
        libraryDirectory: app.getPath("userData"),
      },
      contributions: createContributionRegistry(),
      providers: createPluginProviderRegistry(),
      compatibility: {
        serpentVersion: app.getVersion(),
        pluginApiVersion: PLUGIN_API_VERSION,
        ...pluginCompatibility,
        nodeAbi,
      },
      pausePluginJobs: async ({ libraryId, owners }) => {
        const client = ctx.workerClient;
        if (client === undefined) return;
        const result = await client.request({
          type: "plugin.jobs.pause-owners",
          libraryId,
          owners,
          errorCode: "PLUGIN_INSTANCE_INACTIVE",
          errorDetail: "The plugin instance is no longer active.",
        });
        if (!result.ok) {
          throw new Error(result.error.reason);
        }
      },
      onInstanceActivated: ({ libraryId }) => {
        if (libraryId === "__serpent_global_runtime__") return;
        pluginJobScheduler?.tick(libraryId);
      },
      onContributionsRegistered: ({ libraryId }) => {
        if (libraryId !== "__serpent_global_runtime__") {
          void pluginProviderScheduler
            ?.materializeLibrary(libraryId)
            .catch((error) => {
              ctx.logger?.error("plugin.providers.materialize", error, {
                libraryId,
              });
            });
        }
        deps.notifyMcpToolsChanged();
        void syncPluginThumbnailExtensions().catch((error) => {
          ctx.logger?.error("plugin.thumbnail-extensions", error, { libraryId });
        });
      },
      onProvidersChanged: () => {
        void syncPluginThumbnailExtensions().catch((error) => {
          ctx.logger?.error("plugin.thumbnail-extensions", error);
        });
      },
      onActivationFailed: (failure) => {
        void pluginCrashAttributionStore
          ?.record({
            pluginId: failure.pluginId,
            pluginName: failure.pluginName,
            libraryId: failure.libraryId,
            packageHash: failure.packageHash,
            failureCode: failure.failureCode,
            reason: "startup-failed",
            sessionId: pluginCrashAttributionSessionId,
          })
          .catch((error) => {
            ctx.logger?.error(
              "plugin.activation.crash-attribution",
              error,
              failure,
            );
          });
      },
      logger: ctx.logger,
    });

    pluginMcpToolProvider = new PluginMcpToolProvider({
      activationCoordinator: pluginActivationCoordinator,
      exposureStore: pluginMcpExposureStore,
    });

    pluginJobScheduler = new PluginJobScheduler({
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = ctx.workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === "plugin.jobs.claimed") {
          return { ok: true, type: result.type, job: result.job };
        }
        if (result.type === "plugin.jobs.completed") {
          return { ok: true, type: result.type, job: result.job };
        }
        return { ok: false };
      },
      resolveInstances: (libraryId) => {
        const coordinator = pluginActivationCoordinator;
        if (coordinator === undefined) return [];
        const bindings = coordinator.listActiveInstances(libraryId);
        const standard =
          pluginRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        const trusted =
          pluginTrustedRuntimeSupervisor?.listActiveInstances(libraryId) ?? [];
        return bindings.map((binding) => {
          const source =
            binding.mode === "restricted"
              ? standard.find((item) => item.instanceId === binding.instanceId)
              : trusted.find((item) => item.instanceId === binding.instanceId);
          return {
            ...binding,
            activated: source?.activated ?? false,
          };
        });
      },
      logger: ctx.logger,
    });

    pluginProviderScheduler = new PluginProviderScheduler({
      coordinator: pluginActivationCoordinator,
      supervisor: pluginRuntimeSupervisor,
      trustedSupervisor: pluginTrustedRuntimeSupervisor,
      requestWorker: async (command) => {
        const client = ctx.workerClient;
        if (client === undefined) return { ok: false };
        const result = await client.request(command);
        if (!result.ok) return { ok: false };
        if (result.type === "asset.list") {
          return { ok: true, type: result.type, assets: result.assets };
        }
        if (result.type === "plugin.derived-fields.materialized") {
          return {
            ok: true,
            type: result.type,
            writtenCount: result.writtenCount,
            fieldKey: result.fieldKey,
          };
        }
        if (result.type === "asset.search.result") {
          return {
            ok: true,
            type: result.type,
            items: result.items,
            total: result.total,
            offset: result.offset,
            snippets: result.snippets,
          };
        }
        return { ok: false };
      },
      logger: ctx.logger,
    });

    ctx.workerClient?.onPluginMediaProviderRequest(async (input) => {
      const scheduler = pluginProviderScheduler;
      if (scheduler === undefined) {
        return {
          status: "native-fallback",
          assetId: input.assetId,
          kind: input.kind,
          errorCode: "PLUGIN_PROVIDER_UNAVAILABLE",
        };
      }
      try {
        return await scheduler.resolveMediaProvider(input);
      } catch (error) {
        ctx.logger?.error("plugin.media-provider.request", error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          kind: input.kind,
        });
        return {
          status: "native-fallback",
          assetId: input.assetId,
          kind: input.kind,
          errorCode: "PLUGIN_PROVIDER_FAILED",
        };
      }
    });
  }

  async function seedAndRefreshGlobalPlugins(): Promise<void> {
    if (
      pluginPackageManager !== undefined &&
      (process.env.SERPENT_E2E !== "1" ||
        process.env.SERPENT_E2E_SEED_BUNDLED_PLUGINS === "1")
    ) {
      await seedBundledPlugins({
        bundledDirectory: resolveBundledPluginsDirectory({
          isPackaged: app.isPackaged,
          resourcesPath: process.resourcesPath,
          appPath: app.getAppPath(),
        }),
        stateFilePath: path.join(
          app.getPath("userData"),
          "plugins",
          "bundled-plugins-seeded.json",
        ),
        manager: pluginPackageManager,
        logger: ctx.logger,
      });
    }
    await pluginActivationCoordinator?.refreshGlobal();
  }

  function registerPluginManagerIpc(): void {
    const pluginPackageRequest =
      pluginPackageManager === undefined
        ? undefined
        : createPluginPackageRequestHandler({
            manager: pluginPackageManager,
            communityCatalog: ensurePluginCommunityCatalogStore(),
            fetchImpl: deps.ensureNetworkService().fetch,
            activationCoordinator: pluginActivationCoordinator,
            settingsStore: pluginSettingsStore!,
            storageStore: pluginStorageStore!,
            mcpExposureStore: pluginMcpExposureStore!,
            crashAttributionStore: pluginCrashAttributionStore!,
            currentSessionId: pluginCrashAttributionSessionId,
            searchProviders: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin search providers are unavailable.");
              }
              return pluginProviderScheduler.searchAssets(input);
            },
            mediaProvider: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin media providers are unavailable.");
              }
              return pluginProviderScheduler.resolveMediaProvider(input);
            },
            metadataProvider: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin metadata providers are unavailable.");
              }
              return pluginProviderScheduler.resolveMetadataProvider(input);
            },
            importProvider: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin import providers are unavailable.");
              }
              return pluginProviderScheduler.resolveImportProvider(input);
            },
            exportProvider: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin export providers are unavailable.");
              }
              return pluginProviderScheduler.resolveExportProvider(input);
            },
            aiProvider: async (input) => {
              if (pluginProviderScheduler === undefined) {
                throw new Error("Plugin AI providers are unavailable.");
              }
              return pluginProviderScheduler.resolveAiProvider(input);
            },
            pluginAssetData: async (input) => {
              const client = ctx.workerClient;
              if (client === undefined) {
                return {
                  ok: false,
                  failureCode: "WORKER_UNAVAILABLE",
                  message: "Library worker is unavailable.",
                };
              }
              if (input.operation === "list") {
                const res = await client.request({
                  type: "plugin.asset-data.list",
                  libraryId: input.libraryId,
                  assetId: input.assetId,
                  pluginId: input.pluginId,
                });
                return res.ok && res.type === "plugin.asset-data.keys"
                  ? { ok: true, keys: res.keys }
                  : { ok: false, failureCode: "OPERATION_FAILED" };
              }
              if (input.key === undefined) {
                return { ok: false, failureCode: "KEY_INVALID" };
              }
              if (input.operation === "get") {
                const res = await client.request({
                  type: "plugin.asset-data.get",
                  libraryId: input.libraryId,
                  assetId: input.assetId,
                  pluginId: input.pluginId,
                  key: input.key,
                });
                return res.ok && res.type === "plugin.asset-data.value"
                  ? { ok: true, value: res.value }
                  : { ok: false, failureCode: "OPERATION_FAILED" };
              }
              if (input.operation === "delete") {
                const res = await client.request({
                  type: "plugin.asset-data.delete",
                  libraryId: input.libraryId,
                  assetId: input.assetId,
                  pluginId: input.pluginId,
                  key: input.key,
                });
                return res.ok && res.type === "plugin.asset-data.deleted"
                  ? { ok: true, deleted: res.deleted }
                  : { ok: false, failureCode: "OPERATION_FAILED" };
              }
              const res = await client.request({
                type: "plugin.asset-data.set",
                libraryId: input.libraryId,
                assetId: input.assetId,
                pluginId: input.pluginId,
                key: input.key,
                value: input.value,
              });
              return res.ok && res.type === "plugin.asset-data.written"
                ? { ok: true }
                : { ok: false, failureCode: "OPERATION_FAILED" };
            },
            resolveLibraryDirectory: async (libraryId) => {
              const client = ctx.workerClient;
              if (client === undefined) return undefined;
              const result = await client.request({ type: "library.list" });
              if (!result.ok || result.type !== "library.list") return undefined;
              return result.libraries.find(
                (library) => library.libraryId === libraryId,
              )?.libraryPath;
            },
            chooseLocalPackage: deps.selectPluginPackageForInstall,
            notifyInstallProgress: (event) => {
              broadcastToWorkspaceWindows(
                ctx,
                PLUGIN_INSTALL_PROGRESS_CHANNEL,
                event,
              );
            },
            revealPackageDirectory: (absoluteDirectory) => {
              shell.showItemInFolder(absoluteDirectory);
            },
            afterMutation: async ({ requestType, libraryId, libraryDirectory }) => {
              const coordinator = pluginActivationCoordinator;
              if (coordinator === undefined) return;
              try {
                if (
                  requestType === "plugin-manager.resolve" ||
                  requestType === "plugin-manager.safe-mode" ||
                  requestType === "plugin-manager.install-local" ||
                  requestType === "plugin-manager.install-github" ||
                  requestType === "plugin-manager.install-community" ||
                  requestType === "plugin-manager.uninstall" ||
                  requestType === "plugin-manager.trust" ||
                  requestType === "plugin-manager.reload"
                ) {
                  await coordinator.refreshOpenLibraries();
                } else if (
                  libraryId !== undefined &&
                  libraryDirectory !== undefined
                ) {
                  await coordinator.refreshLibrary({
                    libraryId,
                    libraryDirectory,
                  });
                }
                broadcastToWorkspaceWindows(
                  ctx,
                  PLUGIN_CONTRIBUTIONS_CHANGED_CHANNEL,
                  {
                    libraryId: libraryId ?? null,
                    requestType,
                  },
                );
                deps.notifyMcpToolsChanged();
              } catch (error) {
                ctx.logger?.error("plugin.activation.after-mutation", error, {
                  requestType,
                  libraryId,
                });
              }
            },
            logger: ctx.logger,
          });

    ipcMain.handle(PLUGIN_MANAGER_CHANNEL, (event, input: unknown) => {
      if (
        !isAuthorizedWindowSender(ctx, event.sender) ||
        pluginPackageRequest === undefined
      ) {
        ctx.logger?.info("plugin.ipc", "Rejected plugin manager request.", {
          reason:
            pluginPackageRequest === undefined
              ? "unavailable"
              : "unauthorized-sender",
        });
        return { ok: false, code: "operation-failed" };
      }
      return pluginPackageRequest(input);
    });
  }

  function disposePluginCoordinator(): void {
    pluginActivationCoordinator?.dispose("supervisor-shutdown");
  }

  return {
    getActivationCoordinator: () => pluginActivationCoordinator,
    getMcpToolProvider: () => pluginMcpToolProvider,
    getInputCaptureBroker: () => pluginInputCaptureBroker,
    ensurePluginCommunityCatalogStore,
    publishPluginInputCaptureSessionsToRenderer,
    schedulePluginInputCaptureFlush,
    deliverWidgetEvent,
    pluginThumbnailExtensionsFor,
    syncPluginThumbnailExtensions,
    notifyLibraryOpenedSideEffects,
    initializePluginSystem,
    seedAndRefreshGlobalPlugins,
    registerPluginManagerIpc,
    disposePluginCoordinator,
  };
}

export type PluginHostCoordinator = ReturnType<typeof createPluginHostCoordinator>;
