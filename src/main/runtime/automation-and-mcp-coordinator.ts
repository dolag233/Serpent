import path from "node:path";

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  utilityProcess,
  type MessageBoxOptions,
} from "electron";

import { createDomainAHostHandlers } from "../../automation/handlers/domain-a-host-handlers";
import { createDomainBHostHandlers } from "../../automation/handlers/domain-b-host-handlers";
import { createDomainCHostHandlers } from "../../automation/handlers/domain-c-host-handlers";
import type { EmbeddingModelRuntime } from "../library-request/embedding-models";
import type { SyncConfigurationRepository } from "./persistence-repositories";
import {
  createAutomationCommandGateway,
  type AutomationCommandGateway,
  type AutomationExecutionContext,
} from "../../automation/command-gateway";
import type {
  AutomationCommandId,
  AutomationSource,
} from "../../automation/command-registry";
import { PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID } from "../../plugins/plugin-host-command-target";
import type { AssetSummary } from "../../shared/asset-types";
import {
  criticalConfirmationInitialFocusForOperation,
  criticalDiskDeleteConfirmLabel,
} from "../../shared/critical-confirmation";
import {
  mcpSettingsRequestSchema,
  mcpSettingsResponseSchema,
  mcpSettingsSnapshotSchema,
  type McpSettingsRequest,
} from "../../shared/mcp";
import {
  PLUGIN_UI_DIALOG_PATCH_CHANNEL,
  PLUGIN_UI_DIALOG_REQUEST_CHANNEL,
  PLUGIN_UI_DIALOG_RESULT_CHANNEL,
  PLUGIN_UI_WIDGET_EVENT_CHANNEL,
  pluginUiDialogResultPayloadSchema,
  pluginUiWidgetEventPayloadSchema,
} from "../../shared/plugin-ui-dialog-bridge";
import {
  COMMAND_COMPLETED_CHANNEL,
  MCP_SETTINGS_EVENT_CHANNEL,
  MCP_SETTINGS_REQUEST_CHANNEL,
  SHELL_NOTIFY_CHANNEL,
  SHELL_OPEN_PLUGIN_VIEW_CHANNEL,
  SHELL_REVEAL_ASSET_CHANNEL,
} from "../../shared/protocol/channels";
import type { RendererRequest } from "../../shared/protocol/requests";
import type { RendererLifecycleEvent } from "../../shared/protocol/responses";
import { assetClipboard } from "../asset-clipboard";
import {
  AutomationExecutionJournal,
  AutomationLibraryContextError,
  createJsonFileAutomationExecutionStore,
  projectAutomationExecutionStatus,
} from "../automation-execution-journal";
import {
  createDesktopAutomationFilePlanApprovalHandler,
  type DesktopAutomationFilePlanSummary,
} from "../automation-file-plan-approval";
import { createJsonFileAutomationIdempotencyStore } from "../automation-idempotency-store";
import {
  createJsonFileAutomationRecentScriptsStore,
  type AutomationRecentScriptsStore,
} from "../automation-recent-scripts-store";
import { AutomationScriptFileService } from "../automation-script-file-service";
import { registerAutomationScriptIpc } from "../automation-script-ipc";
import { AutomationLibraryWorkerAdapter } from "../automation-worker-adapter";
import { RendererCriticalConfirmationBroker } from "../critical-confirmation-prompt";
import { CriticalConfirmationWindowManager } from "../critical-confirmation-window";
import type { DesktopUserStateStore } from "../desktop-user-state-store";
import {
  EmbeddedMcpServer,
  EmbeddedMcpServerError,
} from "../embedded-mcp-server";
import { createFileClipboardDeps, readFileClipboard } from "../file-clipboard";
import { McpCredentialStoreError } from "../mcp-client-credentials";
import { mcpFullAccessConfirmationCopy } from "../mcp-full-access-confirmation-copy";
import { McpOperationChallengeStore } from "../mcp-operation-challenge";
import { McpPermissionBroker } from "../mcp-permission-broker";
import { McpPermissionPolicyStore } from "../mcp-permission-policy-store";
import { RendererMcpScriptApprovalBroker } from "../mcp-script-approval-prompt";
import { createMainMcpScriptRunner } from "../mcp-script-runner";
import { resolveHostMediaBinaries } from "../media-binary-env";
import type { PluginActivationCoordinator } from "../plugin-activation-coordinator";
import type { PluginRuntimeSupervisor } from "../plugin-runtime-supervisor";
import type { PluginMcpToolProvider } from "../plugin-mcp-tool-provider";
import {
  clearActiveRecentLibrary,
  readRecentLibraryEntries,
  removeRecentLibrary,
} from "../recent-libraries";
import { ensureRendererKeyboardFocus } from "../renderer-keyboard-focus";
import { ScriptRuntimeSupervisor } from "../script-runtime-supervisor";
import { getLastWin32WrittenSnapshotIfUnchanged } from "../win32-file-clipboard";
import {
  broadcastToWorkspaceWindows,
  isAuthorizedWindowSender,
  type MainRuntimeContext,
} from "./runtime-context";

type CriticalRendererOperation =
  | "folder"
  | "linked-folder"
  | "linked-asset"
  | "asset-permanent"
  | "trash-purge"
  | "asset";

// ── Critical Confirmation & Script Approval Brokers ──────────────────────

function activeWorkspaceWindow(ctx: MainRuntimeContext): BrowserWindow | undefined {
  const focused = ctx.windowRouter.lastFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  const first = ctx.windowRouter.windows()[0];
  if (first && !first.isDestroyed()) return first;
  return ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : undefined;
}

function promptTargetForWindow(window: BrowserWindow | undefined) {
  if (!window || window.isDestroyed()) return null;
  const contents = window.webContents;
  return {
    id: contents.id,
    isDestroyed: () => contents.isDestroyed(),
    send: (channel: string, payload: unknown) => {
      contents.send(channel, payload);
    },
    once: (event: "destroyed", listener: () => void) => {
      contents.once(event, listener);
    },
    removeListener: (event: "destroyed", listener: () => void) => {
      contents.removeListener(event, listener);
    },
  };
}

export function createCriticalConfirmationFacade(ctx: MainRuntimeContext) {
  let criticalConfirmationWindowManager: CriticalConfirmationWindowManager | undefined;
  let criticalConfirmationBroker: RendererCriticalConfirmationBroker | undefined;
  let mcpScriptApprovalBroker: RendererMcpScriptApprovalBroker | undefined;
  let e2eAutomationFilePlanConfirmationCount = 0;

  function initializeBrokers(): void {
    criticalConfirmationWindowManager = new CriticalConfirmationWindowManager({
      getParentWindow: () => activeWorkspaceWindow(ctx) ?? null,
      createWindow: (options) => new BrowserWindow(options),
      ipcMain,
      preloadPath: path.join(ctx.mainBundleDirectory, "critical-confirmation.js"),
      logger: ctx.logger,
    });

    const getMainWindowTarget = () => promptTargetForWindow(activeWorkspaceWindow(ctx));

    criticalConfirmationBroker = new RendererCriticalConfirmationBroker({
      getTarget: getMainWindowTarget,
      ipcMain,
      logger: ctx.logger,
    });

    mcpScriptApprovalBroker = new RendererMcpScriptApprovalBroker({
      getTarget: getMainWindowTarget,
      onShowWindow: () => {
        const target = activeWorkspaceWindow(ctx);
        if (!target || target.isDestroyed()) return;
        if (target.isMinimized()) target.restore();
        target.show();
        target.focus();
      },
      ipcMain,
      logger: ctx.logger,
    });
  }

  async function confirmDesktopAutomationWrite(): Promise<boolean> {
    const targetWindow = activeWorkspaceWindow(ctx);
    if (!targetWindow || targetWindow.isDestroyed()) return false;
    if (
      !app.isPackaged &&
      process.env.SERPENT_E2E === "1" &&
      process.env.SERPENT_E2E_AUTOMATION_CONFIRM === "1"
    ) {
      return true;
    }
    const response = await dialog.showMessageBox(targetWindow, {
      type: "warning",
      buttons: ["取消", "运行脚本"],
      defaultId: 1,
      cancelId: 0,
      title: "运行自动化脚本",
      message:
        "此脚本可以读取资产、标签与合集，修改评分与元数据，创建标签或空文件夹，整理合集，入队 AI 分析，复制文件路径，以及重命名或移入回收站。",
      detail:
        "脚本只会获得受限自动化能力；新建资源库和批量导入仍需单独的本机计划确认，不会获得网络下载、磁盘直读、数据库或永久删除权限。每次运行都会记录到应用日志。",
    });
    ensureRendererKeyboardFocus(targetWindow, {
      reattachHwnd: true,
      reason: "native-dialog.message-box",
    });
    return response.response === 1;
  }

  async function confirmDesktopAutomationFilePlan(
    plan: DesktopAutomationFilePlanSummary,
    context?: {
      source: AutomationSource;
      executionId: string;
      clientName?: string;
      libraryDisplayName?: string;
    },
  ): Promise<boolean> {
    if (
      !app.isPackaged &&
      process.env.SERPENT_E2E === "1" &&
      process.env.SERPENT_E2E_AUTOMATION_CANCEL_ONCE === "1"
    ) {
      e2eAutomationFilePlanConfirmationCount += 1;
      if (e2eAutomationFilePlanConfirmationCount === 1) return false;
    }
    if (
      !app.isPackaged &&
      process.env.SERPENT_E2E === "1" &&
      process.env.SERPENT_E2E_AUTOMATION_CONFIRM === "1"
    ) {
      return true;
    }
    const action =
      plan.operation === "trash"
        ? "移入回收站"
        : plan.operation === "replace-content"
          ? "原地替换文件内容"
          : plan.operation === "move"
            ? "移动到文件夹"
            : plan.operation === "copy"
              ? "复制资产"
              : plan.operation === "rename-file" || plan.operation === "rename-files"
              ? "重命名文件"
              : plan.operation === "import"
                ? "导入文件"
                : plan.operation === "create"
                  ? "创建资源库"
                  : "恢复回原始位置";
    const dialogOptions: MessageBoxOptions = {
      type: "warning",
      buttons: ["取消", `确认${action}`],
      defaultId: 1,
      cancelId: 0,
      title: "确认文件操作",
      message:
        context?.source === "mcp"
          ? `${context.clientName ?? "MCP 客户端"} 请求${action} ${plan.executableCount} 项资产${context.libraryDisplayName ? `（资源库“${context.libraryDisplayName}”）` : ""}。`
          : `准备${action} ${plan.executableCount} 项资产。`,
      detail: [
        ...(context?.source === "mcp"
          ? ["这是 MCP 客户端发起的文件操作；请确认目标和数量后再执行。"]
          : []),
        `本次选中 ${plan.targetCount} 项；${plan.blockedCount} 项因当前状态或冲突不会处理。`,
        ...(plan.conflictCount !== undefined && plan.conflictCount > 0
          ? [`其中 ${plan.conflictCount} 项检测到目标冲突。`]
          : []),
        plan.undoSupported
          ? "移入回收站后可在回收站中恢复。"
          : plan.operation === "replace-content"
            ? "原文件字节将被覆盖，且无法通过回收站撤销。"
            : "执行前会再次确认这些资产没有变化。",
        ...(plan.hookWarnings !== undefined && plan.hookWarnings.length > 0
          ? [`插件提示：${plan.hookWarnings.join("；")}`]
          : []),
      ].join("\n"),
    };
    const targetWindow = activeWorkspaceWindow(ctx);
    const response =
      targetWindow && !targetWindow.isDestroyed()
        ? await dialog.showMessageBox(targetWindow, dialogOptions)
        : await dialog.showMessageBox(dialogOptions);
    ensureRendererKeyboardFocus(targetWindow, {
      reattachHwnd: true,
      reason: "native-dialog.message-box",
    });
    return response.response === 1;
  }

  function askCriticalConfirmation(
    input: Parameters<RendererCriticalConfirmationBroker["request"]>[0],
    preferredWindow?: BrowserWindow,
  ): Promise<boolean> {
    const broker = criticalConfirmationBroker;
    if (broker === undefined) return Promise.resolve(false);
    const override = preferredWindow
      ? (promptTargetForWindow(preferredWindow) ?? undefined)
      : undefined;
    return broker.request(input, override);
  }

  async function confirmCriticalLibraryDeletion(
    libraryId: string,
    preferredWindow?: BrowserWindow,
  ): Promise<boolean> {
    const client = ctx.workerClient;
    if (client === undefined) return false;
    const listed = await client.request({ type: "library.list" });
    if (!listed.ok || listed.type !== "library.list") return false;
    const library = listed.libraries.find((candidate) => candidate.libraryId === libraryId);
    if (library === undefined) return false;
    const english = ctx.appLocale === "en";
    return askCriticalConfirmation(
      {
        title: english ? "Confirm critical operation" : "确认危险操作",
        heading: english ? "Delete this library from disk?" : "从磁盘删除这个资源库？",
        message: english
          ? `The library “${library.displayName}” and its Serpent-managed directory will be permanently deleted.`
          : `资源库“${library.displayName}”及其 Serpent 管理的目录将被永久删除。`,
        detail: english
          ? "This cannot be undone. Linked-folder source directories are not included."
          : "此操作无法撤销。关联文件夹的源目录不会被删除。",
        cancelLabel: english ? "Cancel" : "取消",
        confirmLabel: english ? "Delete from disk" : "从磁盘删除",
        initialFocus: "cancel",
      },
      preferredWindow,
    );
  }

  async function confirmEnableAllMcpPermissions(label: string): Promise<boolean> {
    const copy = mcpFullAccessConfirmationCopy(
      label,
      ctx.appLocale === "en" ? "en" : "zh-CN",
    );
    return askCriticalConfirmation({
      ...copy,
      cancelLabel: ctx.appLocale === "en" ? "Cancel" : "取消",
      initialFocus: "cancel",
    });
  }

  function criticalRendererRequest(request: RendererRequest): boolean {
    return (
      request.type === "library.delete-from-disk.request" ||
      request.type === "folder.delete-from-disk.request" ||
      request.type === "asset.delete-from-disk.request" ||
      request.type === "asset.delete-permanent.request" ||
      request.type === "trash.purge.request" ||
      (request.type === "linked-folder.delete-subtree.request" && request.deleteFromDisk)
    );
  }

  function criticalRendererOperation(request: RendererRequest): CriticalRendererOperation {
    switch (request.type) {
      case "folder.delete-from-disk.request":
        return "folder";
      case "linked-folder.delete-subtree.request":
        return "linked-folder";
      case "asset.delete-permanent.request":
        return "asset-permanent";
      case "trash.purge.request":
        return "trash-purge";
      case "asset.delete-from-disk.request":
        return request.locationKind === "linked" ? "linked-asset" : "asset";
      default:
        return "asset";
    }
  }

  function criticalRendererCopy(
    operation: CriticalRendererOperation,
    count: number,
    english: boolean,
  ): { heading: string; message: string; detail: string } {
    switch (operation) {
      case "folder":
        return {
          heading: english ? "Delete this folder from disk?" : "从磁盘删除这个文件夹？",
          message: english
            ? "The selected folder and its managed assets will be permanently deleted."
            : "选定文件夹及其中的托管资产将被永久删除。",
          detail: english
            ? "This cannot be undone and the files will not go to the application trash."
            : "此操作无法撤销，文件不会进入应用回收站。",
        };
      case "linked-folder":
        return {
          heading: english ? "Delete linked-folder files from disk?" : "从磁盘删除链接文件夹内容？",
          message: english
            ? "The selected linked-folder source files will be permanently deleted."
            : "选定链接文件夹中的源文件将被永久删除。",
          detail: english
            ? "This cannot be undone and the files will not go to the application trash."
            : "此操作无法撤销，文件不会进入应用回收站。",
        };
      case "linked-asset":
        return {
          heading: english
            ? "Delete these linked assets from disk?"
            : "从磁盘删除这些链接资产的源文件？",
          message: english
            ? `The source files of ${count} selected linked asset(s) will be permanently deleted, and their library link records with them.`
            : `选定 ${count} 个链接资产的源文件将被永久删除，库内的链接记录也会一并移除。`,
          detail: english
            ? "This cannot be undone; the source files are deleted from the linked folder and do not go to the recycle bin."
            : "此操作无法撤销：链接文件夹中的源文件会被直接删除，不会进入系统回收站。",
        };
      case "asset-permanent":
        return {
          heading: english ? "Permanently delete these trash assets?" : "永久删除这些回收站资产？",
          message: english
            ? `${count} selected trash asset(s) will be permanently deleted.`
            : `选定的 ${count} 项回收站资产将被永久删除。`,
          detail: english
            ? "This cannot be undone and the files will not go to the application trash."
            : "此操作无法撤销，文件不会进入应用回收站。",
        };
      case "trash-purge":
        return {
          heading: english ? "Empty the Serpent trash permanently?" : "永久清空 Serpent 回收站？",
          message: english
            ? "All assets currently in the Serpent trash will be permanently deleted."
            : "Serpent 回收站中的全部资产将被永久删除。",
          detail: english
            ? "This cannot be undone and the files will not go to the application trash."
            : "此操作无法撤销，文件不会进入应用回收站。",
        };
      case "asset":
        return {
          heading: english ? "Delete these assets from disk?" : "从磁盘删除这些资产？",
          message: english
            ? `${count} selected asset(s) will be permanently deleted.`
            : `选定的 ${count} 项资产将被永久删除。`,
          detail: english
            ? "This cannot be undone and the files will not go to the application trash."
            : "此操作无法撤销，文件不会进入应用回收站。",
        };
    }
  }

  async function confirmCriticalRendererRequest(
    request: RendererRequest,
    preferredWindow?: BrowserWindow,
  ): Promise<boolean> {
    if (request.type === "library.delete-from-disk.request") {
      return confirmCriticalLibraryDeletion(request.libraryId, preferredWindow);
    }
    const english = ctx.appLocale === "en";
    const count =
      request.type === "asset.delete-from-disk.request" ||
      request.type === "asset.delete-permanent.request"
        ? request.assetIds.length
        : 0;
    const operation = criticalRendererOperation(request);
    const { heading, message, detail } = criticalRendererCopy(operation, count, english);
    const forceDelete = criticalConfirmationInitialFocusForOperation(operation) === "confirm";
    return askCriticalConfirmation(
      {
        title: english ? "Confirm critical operation" : "确认危险操作",
        heading,
        message,
        detail,
        cancelLabel: english ? "Cancel" : "取消",
        confirmLabel: forceDelete
          ? criticalDiskDeleteConfirmLabel(english)
          : english
            ? "Delete permanently"
            : "永久删除",
        initialFocus: criticalConfirmationInitialFocusForOperation(operation),
      },
      preferredWindow,
    );
  }

  function getMcpScriptApprovalBroker(): RendererMcpScriptApprovalBroker | undefined {
    return mcpScriptApprovalBroker;
  }

  function disposeBrokers(): void {
    criticalConfirmationWindowManager?.dispose();
    criticalConfirmationWindowManager = undefined;
    criticalConfirmationBroker?.dispose();
    criticalConfirmationBroker = undefined;
    mcpScriptApprovalBroker?.dispose();
    mcpScriptApprovalBroker = undefined;
  }

  return {
    initializeBrokers,
    confirmDesktopAutomationWrite,
    confirmDesktopAutomationFilePlan,
    confirmEnableAllMcpPermissions,
    criticalRendererRequest,
    confirmCriticalRendererRequest,
    getMcpScriptApprovalBroker,
    disposeBrokers,
  };
}

export type CriticalConfirmationFacade = ReturnType<typeof createCriticalConfirmationFacade>;

// ── Automation Command Gateway, Script Runtime & Embedded MCP Server ─────

export function createAutomationAndMcpCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    confirmations: CriticalConfirmationFacade;
    desktopUserStateStore: DesktopUserStateStore;
    syncRepo?: SyncConfigurationRepository;
    getEmbeddingRuntime?: () => EmbeddingModelRuntime | undefined;
    recentLibraryPath: () => string;
    rememberOpenedLibrary: (
      libraryPath: string,
      displayName: string,
      libraryId?: string,
    ) => void;
    refreshApplicationMenuRecentLibraries: () => void;
    publishLifecycle: (event: RendererLifecycleEvent) => void;
    processAiQueue: (libraryId: string) => Promise<void>;
    enqueueAutoAnalyzeAfterImport: (
      libraryId: string,
      importedAssetIds: string[],
      folderId?: string,
    ) => Promise<void>;
    selectAutomationScriptToOpen: () => Promise<string | undefined>;
    selectAutomationScriptToSave: () => Promise<string | undefined>;
    notifyLibraryOpenedSideEffects: (input: {
      libraryId: string;
      libraryDirectory: string;
    }) => Promise<void>;
    getPluginActivationCoordinator: () => PluginActivationCoordinator | undefined;
    getPluginMcpToolProvider: () => PluginMcpToolProvider | undefined;
    deliverPluginWidgetEvent: (
      pluginInstanceId: string,
      sessionId: string,
      event: Parameters<PluginRuntimeSupervisor["deliverWidgetEvent"]>[2],
    ) => void;
  },
) {
  const pluginAutomationContexts = new Map<string, AutomationExecutionContext>();
  let automationExecutionJournal: AutomationExecutionJournal | undefined;
  let automationCommandGateway: AutomationCommandGateway | undefined;
  let mcpPermissionPolicyStore: McpPermissionPolicyStore | undefined;
  let mcpOperationChallengeStore: McpOperationChallengeStore | undefined;
  let mcpPermissionBroker: McpPermissionBroker | undefined;
  let scriptRuntimeSupervisor: ScriptRuntimeSupervisor | undefined;
  let automationScriptFiles: AutomationScriptFileService | undefined;
  let automationRecentScripts: AutomationRecentScriptsStore | undefined;
  let embeddedMcpServer: EmbeddedMcpServer | undefined;
  let embeddedMcpInitializationFailure: McpCredentialStoreError | undefined;

  function clearPluginAutomationContextsForLibrary(libraryId: string): void {
    for (const [executionId, context] of pluginAutomationContexts) {
      if (context.libraryId === libraryId) {
        pluginAutomationContexts.delete(executionId);
      }
    }
  }

  async function executeMcpLibraryContextCommand(input: {
    commandId:
      | "library.list-open"
      | "library.list-recent"
      | "library.open"
      | "library.show-in-desktop";
    executionId: string;
    context: AutomationExecutionContext;
    commandInput: unknown;
  }): Promise<unknown> {
    if (input.commandId === "library.list-recent") {
      return readRecentLibraryEntries(deps.recentLibraryPath(), (error) => {
        ctx.logger?.error("recent-library.read", error);
      }).map((entry) => ({
        libraryId: entry.libraryId ?? null,
        displayName: entry.name,
      }));
    }
    const journal = automationExecutionJournal;
    const client = ctx.workerClient;
    if (!journal || !client) {
      throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
    }
    const listed = await client.request({ type: "library.list" });
    if (!listed.ok || listed.type !== "library.list") {
      throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
    }
    const libraries = listed.libraries;
    if (input.commandId === "library.list-open") {
      return {
        libraries: libraries.map((library) => ({
          libraryId: library.libraryId,
          displayName: library.displayName,
          active: false,
        })),
        activeLibraryId: null,
        contextRevision: 0,
      };
    }

    const commandInput = input.commandInput as { libraryId?: string };
    let selected =
      commandInput.libraryId === undefined
        ? undefined
        : libraries.find((library) => library.libraryId === commandInput.libraryId);
    let needsOpen = false;
    if (
      input.commandId === "library.open" &&
      selected === undefined &&
      commandInput.libraryId !== undefined
    ) {
      const recent = readRecentLibraryEntries(deps.recentLibraryPath(), (error) => {
        ctx.logger?.error("recent-library.read", error);
      }).find((entry) => entry.libraryId === commandInput.libraryId);
      if (recent === undefined) {
        throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_NOT_OPEN");
      }
      selected = {
        libraryId: recent.libraryId!,
        displayName: recent.name,
        libraryPath: recent.path,
      };
      needsOpen = true;
    }
    if (input.commandId === "library.open" && selected === undefined) {
      throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_NOT_OPEN");
    }
    if (selected === undefined) {
      throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_NOT_OPEN");
    }
    if (input.commandId === "library.open") {
      if (selected.libraryId === "" || needsOpen) {
        deps.publishLifecycle({ type: "library.opening", operation: "open", source: "mcp" });
        const opened = await client.request({
          type: "library.open",
          selectedLibraryPath: selected.libraryPath,
        });
        if (!opened.ok || opened.type !== "library.opened") {
          throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
        }
        selected = opened.library;
        deps.rememberOpenedLibrary(
          selected.libraryPath,
          selected.displayName,
          selected.libraryId,
        );
        await deps.notifyLibraryOpenedSideEffects({
          libraryId: selected.libraryId,
          libraryDirectory: selected.libraryPath,
        });
        deps.publishLifecycle({
          type: "library.opened",
          source: "mcp",
          library: {
            libraryId: selected.libraryId,
            displayName: selected.displayName,
            displayPath: selected.libraryPath,
            ...(selected.readOnly === undefined ? {} : { readOnly: selected.readOnly }),
            ...(selected.networkStorage === undefined
              ? {}
              : { networkStorage: selected.networkStorage }),
            ...(selected.libraryVersion === undefined
              ? {}
              : { libraryVersion: selected.libraryVersion }),
            ...(selected.supportedSchemaVersion === undefined
              ? {}
              : { supportedSchemaVersion: selected.supportedSchemaVersion }),
            ...(selected.migrationStuck === undefined
              ? {}
              : { migrationStuck: selected.migrationStuck }),
          },
        });
      }
    }
    if (selected.libraryId === "") {
      throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
    }
    if (input.commandId === "library.show-in-desktop") {
      deps.publishLifecycle({
        type: "library.opened",
        source: "mcp",
        library: {
          libraryId: selected.libraryId,
          displayName: selected.displayName,
          displayPath: selected.libraryPath,
        },
      });
    }
    return {
      libraryId: selected.libraryId,
      displayName: selected.displayName,
      contextRevision: 0,
    };
  }

  async function normalizeMcpCommandInput(input: {
    commandId: AutomationCommandId;
    executionId: string;
    context: AutomationExecutionContext;
    commandInput: unknown;
    signal?: AbortSignal;
  }): Promise<unknown | undefined> {
    if (input.signal?.aborted) return input.commandInput;
    return input.commandInput;
  }

  function initializeGatewayAndScriptRuntime(): void {
    const activeWorkerClient = ctx.workerClient!;
    const activeLogger = ctx.logger!;
    automationExecutionJournal = new AutomationExecutionJournal({
      store: createJsonFileAutomationExecutionStore(
        path.join(app.getPath("userData"), "automation-executions.json"),
      ),
      logger: activeLogger,
    });
    const automationIdempotencyStore = createJsonFileAutomationIdempotencyStore(
      path.join(app.getPath("userData"), "automation-idempotency.json"),
    );
    mcpPermissionPolicyStore = new McpPermissionPolicyStore(app.getPath("userData"));
    mcpOperationChallengeStore = new McpOperationChallengeStore();
    mcpPermissionBroker = new McpPermissionBroker({
      policyStore: mcpPermissionPolicyStore,
      challengeStore: mcpOperationChallengeStore,
      audit: ctx.logger!,
    });
    automationRecentScripts = createJsonFileAutomationRecentScriptsStore(
      path.join(app.getPath("userData"), "automation-recent-scripts.json"),
    );
    const automationWorkerAdapter = new AutomationLibraryWorkerAdapter(activeWorkerClient, {
      onAiEnqueued: (libraryId) => deps.processAiQueue(libraryId),
      onAiEnqueueError: (error, libraryId) => {
        ctx.logger?.error("automation.ai-queue.trigger-failed", error, { libraryId });
      },
    });
    automationScriptFiles = new AutomationScriptFileService({
      selectOpenScript: deps.selectAutomationScriptToOpen,
      selectSaveScript: deps.selectAutomationScriptToSave,
      recentScripts: automationRecentScripts,
    });

    const pendingPluginUiDialogs = new Map<
      string,
      {
        resolve: (result: unknown | null) => void;
        reject: (error: Error) => void;
        cleanup: () => void;
        pluginInstanceId: string;
        dialogWindow: BrowserWindow;
        sessionId?: string;
      }
    >();
    const pendingPluginUiDialogsBySession = new Map<string, string>();
    let pluginUiDialogRequestSeq = 0;

    ipcMain.on(PLUGIN_UI_DIALOG_RESULT_CHANNEL, (_event, input: unknown) => {
      const parsed = pluginUiDialogResultPayloadSchema.safeParse(input);
      if (!parsed.success) return;
      const pending = pendingPluginUiDialogs.get(parsed.data.requestId);
      if (pending === undefined) return;
      pending.resolve(parsed.data.result);
    });

    ipcMain.on(PLUGIN_UI_WIDGET_EVENT_CHANNEL, (_event, input: unknown) => {
      const parsed = pluginUiWidgetEventPayloadSchema.safeParse(input);
      if (!parsed.success) return;
      const requestId = pendingPluginUiDialogsBySession.get(parsed.data.sessionId);
      if (requestId === undefined) return;
      const pending = pendingPluginUiDialogs.get(requestId);
      if (pending === undefined) return;
      deps.deliverPluginWidgetEvent(pending.pluginInstanceId, parsed.data.sessionId, {
        type: parsed.data.type,
        nodeId: parsed.data.nodeId,
        value: parsed.data.value,
      });
    });

    automationCommandGateway = createAutomationCommandGateway(
      automationWorkerAdapter,
      {
        resolve: (executionId) => {
          const pluginContext = pluginAutomationContexts.get(executionId);
          if (pluginContext !== undefined) return pluginContext;
          return automationExecutionJournal?.resolve(executionId);
        },
      },
      {
        auditSink: automationExecutionJournal,
        auditLogger: ctx.logger!,
        idempotencyStore: automationIdempotencyStore,
        externalEffectHandler: {
          apply: ({ commandId, workerResult }) => {
            if (
              commandId !== "asset.paths.copy" ||
              !workerResult.ok ||
              workerResult.type !== "media.asset-paths"
            ) {
              throw new Error(`Unexpected automation external effect: ${commandId}`);
            }
            clipboard.writeText(workerResult.absolutePaths.join("\n"));
          },
        },
        domainAHostHandlers: createDomainAHostHandlers({
          workerClient: automationWorkerAdapter,
          ...(deps.syncRepo === undefined ? {} : { syncRepo: deps.syncRepo }),
        }),
        domainBHostHandlers: createDomainBHostHandlers({
          workerClient: automationWorkerAdapter,
          onImportCompleted: ({ libraryId, assetIds }) => {
            if (assetIds.length > 0) {
              deps.enqueueAutoAnalyzeAfterImport(libraryId, assetIds);
            }
          },
        }),
        domainCHostHandlers: createDomainCHostHandlers({
          getWorkerClient: () => automationWorkerAdapter,
          getWindowTarget: () => {
            const target = activeWorkspaceWindow(ctx);
            if (!target || target.isDestroyed()) return null;
            const contents = target.webContents;
            return {
              isDestroyed: () => contents.isDestroyed(),
              send: (channel, payload) => {
                contents.send(channel, payload);
              },
            };
          },
          desktopUserStateStore: deps.desktopUserStateStore,
          ...(deps.getEmbeddingRuntime === undefined
            ? {}
            : { getEmbeddingRuntime: deps.getEmbeddingRuntime }),
          getPluginContributionProvider: () => deps.getPluginActivationCoordinator(),
          resolveMediaBinaries: () => resolveHostMediaBinaries(),
          clipboard,
          nativeImage,
        }),
        mediaBinariesHandler: {
          get: () => {
            const binaries = resolveHostMediaBinaries();
            if (binaries === undefined) {
              throw new Error("MEDIA_BINARIES_NOT_FOUND");
            }
            return binaries;
          },
        },
        uiDialogHandler: {
          open: (input, context) =>
            new Promise((resolve, reject) => {
              const window = activeWorkspaceWindow(ctx);
              if (!window || window.isDestroyed()) {
                reject(new Error("DIALOG_WINDOW_UNAVAILABLE"));
                return;
              }
              pluginUiDialogRequestSeq += 1;
              const requestId = `plugin-ui-dialog-${pluginUiDialogRequestSeq}`;
              const pluginInstanceId = context.pluginInstanceId ?? "";
              const sessionId = "sessionId" in input ? input.sessionId : undefined;
              const onWindowClosed = () => {
                const pending = pendingPluginUiDialogs.get(requestId);
                if (pending !== undefined) {
                  pendingPluginUiDialogs.delete(requestId);
                  if (pending.sessionId !== undefined) {
                    pendingPluginUiDialogsBySession.delete(pending.sessionId);
                  }
                  pending.reject(new Error("DIALOG_WINDOW_UNAVAILABLE"));
                }
              };
              pendingPluginUiDialogs.set(requestId, {
                resolve: (result) => {
                  pendingPluginUiDialogs.delete(requestId);
                  if (sessionId !== undefined) {
                    pendingPluginUiDialogsBySession.delete(sessionId);
                  }
                  window.removeListener("closed", onWindowClosed);
                  resolve(result);
                },
                reject: (error) => {
                  pendingPluginUiDialogs.delete(requestId);
                  if (sessionId !== undefined) {
                    pendingPluginUiDialogsBySession.delete(sessionId);
                  }
                  window.removeListener("closed", onWindowClosed);
                  reject(error);
                },
                cleanup: () => window.removeListener("closed", onWindowClosed),
                pluginInstanceId,
                dialogWindow: window,
                ...(sessionId === undefined ? {} : { sessionId }),
              });
              if (sessionId !== undefined) {
                pendingPluginUiDialogsBySession.set(sessionId, requestId);
              }
              window.once("closed", onWindowClosed);
              if ("tree" in input) {
                window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
                  requestId,
                  pluginId: context.pluginId ?? "",
                  pluginInstanceId,
                  libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
                  sessionId: input.sessionId,
                  title: input.title,
                  ...(input.submitLabel === undefined
                    ? {}
                    : { submitLabel: input.submitLabel }),
                  ...(input.width === undefined ? {} : { width: input.width }),
                  tree: input.tree,
                });
                ensureRendererKeyboardFocus(window, {
                  reattachHwnd: true,
                  reason: "plugin-ui-dialog.widget",
                });
                return;
              }
              window.webContents.send(PLUGIN_UI_DIALOG_REQUEST_CHANNEL, {
                requestId,
                pluginId: context.pluginId ?? "",
                pluginInstanceId,
                dialogId: input.dialogId,
                libraryId: context.libraryId ?? PLUGIN_GLOBAL_RUNTIME_LIBRARY_ID,
                payload: input.payload ?? null,
              });
              ensureRendererKeyboardFocus(window, {
                reattachHwnd: true,
                reason: "plugin-ui-dialog.iframe",
              });
            }),
          patch: (input) => {
            const requestId = pendingPluginUiDialogsBySession.get(input.sessionId);
            if (requestId === undefined) {
              throw new Error("DIALOG_SESSION_NOT_FOUND");
            }
            const pending = pendingPluginUiDialogs.get(requestId);
            const window = pending?.dialogWindow ?? activeWorkspaceWindow(ctx);
            if (!window || window.isDestroyed()) {
              throw new Error("DIALOG_WINDOW_UNAVAILABLE");
            }
            window.webContents.send(PLUGIN_UI_DIALOG_PATCH_CHANNEL, {
              requestId,
              tree: input.tree,
            });
          },
        },
        uiNotifyHandler: {
          notify: (input) => {
            const targetWindow = activeWorkspaceWindow(ctx);
            if (!targetWindow || targetWindow.isDestroyed()) {
              throw new Error(
                "The Serpent window is not available to show a notification.",
              );
            }
            targetWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: input.severity,
              mode: "toast",
              message: input.message.trim().slice(0, 500),
              ...(typeof input.title === "string" && input.title.trim().length > 0
                ? { title: input.title.trim().slice(0, 120) }
                : {}),
            });
          },
        },
        uiRevealAssetHandler: {
          reveal: async ({ libraryId, assetId, openViewer }) => {
            const targetWindow = activeWorkspaceWindow(ctx);
            if (!targetWindow || targetWindow.isDestroyed()) {
              throw new Error("The Serpent window is not available.");
            }
            if (!ctx.workerClient) {
              throw new Error("Library Worker is unavailable.");
            }
            const result = await ctx.workerClient.request({
              type: "asset.list",
              libraryId,
              recursive: true,
              assetIds: [assetId],
            });
            if (!result.ok || result.type !== "asset.list") {
              throw new Error("ASSET_NOT_FOUND");
            }
            const asset = result.assets.find((candidate) => candidate.assetId === assetId);
            if (asset === undefined) {
              throw new Error("ASSET_NOT_FOUND");
            }
            targetWindow.webContents.send(SHELL_REVEAL_ASSET_CHANNEL, {
              libraryId,
              asset,
              openViewer,
            });
          },
        },
        uiOpenViewHandler: {
          open: ({ pluginId, pluginInstanceId, viewId }) => {
            const targetWindow = activeWorkspaceWindow(ctx);
            if (!targetWindow || targetWindow.isDestroyed()) {
              throw new Error("The Serpent window is not available.");
            }
            const views =
              deps.getPluginActivationCoordinator()?.listContributions({
                target: "sidebar.entries",
              }) ?? [];
            const matched = views.find((candidate) => {
              if (
                pluginInstanceId !== undefined &&
                candidate.pluginInstanceId !== pluginInstanceId
              ) {
                return false;
              }
              if (pluginId !== undefined && candidate.pluginId !== pluginId) {
                return false;
              }
              return candidate.id === viewId || candidate.id.endsWith(`.${viewId}`);
            });
            if (matched === undefined) {
              throw new Error("PLUGIN_VIEW_NOT_FOUND");
            }
            targetWindow.webContents.send(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, {
              contributionId: matched.id,
            });
          },
        },
        uiPickFilesHandler: {
          pickFiles: async (input) => {
            const properties: Array<"openFile" | "openDirectory" | "multiSelections"> = [
              input.directory ? "openDirectory" : "openFile",
            ];
            if (input.multiSelections) properties.push("multiSelections");
            const openOptions: Electron.OpenDialogOptions = {
              properties,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.filters === undefined ? {} : { filters: input.filters }),
            };
            const targetWindow = activeWorkspaceWindow(ctx);
            const picked =
              targetWindow && !targetWindow.isDestroyed()
                ? await dialog.showOpenDialog(targetWindow, openOptions)
                : await dialog.showOpenDialog(openOptions);
            return {
              cancelled: picked.canceled,
              filePaths: picked.filePaths,
            };
          },
        },
        clipboardReadAssetsHandler: {
          readAssets: async ({ libraryId }) => {
            if (!ctx.workerClient) {
              return { libraryId, assets: [] };
            }
            const snapshot = readFileClipboard(createFileClipboardDeps());
            const effectiveSnapshot = snapshot.unavailable
              ? (getLastWin32WrittenSnapshotIfUnchanged() ?? snapshot)
              : snapshot;
            const remembered = assetClipboard.read(effectiveSnapshot);
            let assetIds: string[] = [];
            if (
              remembered !== null &&
              remembered.libraryId === libraryId &&
              remembered.assetIds.length > 0
            ) {
              assetIds = [...remembered.assetIds];
            } else if (effectiveSnapshot.paths.length > 0) {
              const resolved = await ctx.workerClient.request({
                type: "media.resolve-asset-paths",
                libraryId,
                sourcePaths: effectiveSnapshot.paths,
              });
              if (resolved.ok && resolved.type === "media.asset-ids-resolved") {
                assetIds = [...resolved.assetIds];
              }
            }
            if (assetIds.length === 0) {
              return {
                libraryId,
                assets: [],
                ...(effectiveSnapshot.paths.length > 0
                  ? { externalFilePaths: effectiveSnapshot.paths.slice(0, 10_000) }
                  : {}),
              };
            }
            const uniqueIds = [...new Set(assetIds)].slice(0, 10_000);
            const assets: AssetSummary[] = [];
            for (let offset = 0; offset < uniqueIds.length; offset += 200) {
              const chunk = uniqueIds.slice(offset, offset + 200);
              const listResult = await ctx.workerClient.request({
                type: "asset.list",
                libraryId,
                recursive: true,
                assetIds: chunk,
              });
              if (listResult.ok && listResult.type === "asset.list") {
                assets.push(...listResult.assets);
              }
            }
            return { libraryId, assets };
          },
        },
        desktopStateHandler: {
          getState: () => deps.desktopUserStateStore.get(),
        },
        filePlanApprovalHandler: createDesktopAutomationFilePlanApprovalHandler({
          workerClient: automationWorkerAdapter,
          audit: {
            info: (scope, message, context) => ctx.logger?.info(scope, message, context),
          },
          confirm: deps.confirmations.confirmDesktopAutomationFilePlan,
          requestApproval: async (approvalInput) => {
            const pluginCtx = pluginAutomationContexts.get(approvalInput.executionId);
            const coordinator = deps.getPluginActivationCoordinator();
            if (
              pluginCtx?.pluginInstanceId !== undefined &&
              approvalInput.libraryId !== null &&
              coordinator !== undefined
            ) {
              if (
                approvalInput.commandId === "asset.content.replace" &&
                approvalInput.commandInput !== null &&
                typeof approvalInput.commandInput === "object" &&
                "assetId" in approvalInput.commandInput &&
                typeof approvalInput.commandInput.assetId === "string" &&
                ctx.workerClient !== undefined
              ) {
                const pathRes = await ctx.workerClient.request({
                  type: "media.get-asset-path",
                  libraryId: approvalInput.libraryId,
                  assetId: approvalInput.commandInput.assetId,
                });
                if (
                  pathRes.ok &&
                  pathRes.type === "media.asset-path" &&
                  coordinator.isOwnedFormatViewerExtension(
                    pluginCtx.pluginInstanceId,
                    path.extname(pathRes.absolutePath),
                  )
                ) {
                  return true;
                }
              }
              if (
                approvalInput.commandId === "file.import" &&
                approvalInput.commandInput !== null &&
                typeof approvalInput.commandInput === "object" &&
                "sourcePaths" in approvalInput.commandInput &&
                Array.isArray(approvalInput.commandInput.sourcePaths) &&
                approvalInput.commandInput.sourcePaths.length > 0 &&
                approvalInput.commandInput.sourcePaths.every(
                  (candidate) =>
                    typeof candidate === "string" &&
                    coordinator.isOwnedFormatViewerExtension(
                      pluginCtx.pluginInstanceId!,
                      path.extname(candidate),
                    ),
                )
              ) {
                return true;
              }
            }
            return deps.confirmations.confirmDesktopAutomationFilePlan(
              approvalInput.summary,
              {
                source: approvalInput.source,
                executionId: approvalInput.executionId,
                ...(approvalInput.clientName === undefined
                  ? {}
                  : { clientName: approvalInput.clientName }),
                ...(approvalInput.libraryDisplayName === undefined
                  ? {}
                  : { libraryDisplayName: approvalInput.libraryDisplayName }),
              },
            );
          },
          runWillHooks: async ({ commandId, libraryId, commandInput, planSummary }) => {
            const coordinator = deps.getPluginActivationCoordinator();
            if (coordinator === undefined) {
              return { warnings: [] };
            }
            const result = await coordinator.runWillHooksForCommand({
              commandId,
              libraryId,
              commandInput,
              planSummary,
            });
            return { warnings: result.warnings };
          },
        }),
        permissionBroker: mcpPermissionBroker,
        contextBarrier: {
          beginCommand: (executionId, contextRevision) => {
            if (pluginAutomationContexts.has(executionId)) {
              return { release: () => undefined };
            }
            return automationExecutionJournal!.beginCommand(
              executionId,
              contextRevision,
            );
          },
        },
        libraryContextHandler: {
          execute: executeMcpLibraryContextCommand,
        },
        onImportCompleted: ({ libraryId, importedAssetIds }) => {
          if (importedAssetIds.length === 0) return;
          const targetWindow = activeWorkspaceWindow(ctx);
          if (targetWindow && !targetWindow.isDestroyed()) {
            targetWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
              severity: "info",
              mode: "toast",
              message: `已导入 ${importedAssetIds.length} 项资源`,
            });
          }
          void deps.enqueueAutoAnalyzeAfterImport(libraryId, importedAssetIds);
        },
        historyEntryHandler: {
          onCommitted: ({ executionId, historyEntryId }) => {
            automationExecutionJournal?.appendHistoryEntry(executionId, historyEntryId);
          },
        },
        mcpInputNormalizer: normalizeMcpCommandInput,
        libraryBindingHandler: {
          onLibraryCreated: async ({ source, library }) => {
            deps.rememberOpenedLibrary(
              library.libraryPath,
              library.displayName,
              library.libraryId,
            );
            await deps.notifyLibraryOpenedSideEffects({
              libraryId: library.libraryId,
              libraryDirectory: library.libraryPath,
            });
            deps.publishLifecycle({
              type: "library.opened",
              ...(source === "mcp" ? { source } : {}),
              library: {
                libraryId: library.libraryId,
                displayName: library.displayName,
                displayPath: library.libraryPath,
              },
            });
          },
          onLibraryClosed: async ({ source, libraryId }) => {
            deps.getPluginActivationCoordinator()?.onLibraryClosed(libraryId);
            clearPluginAutomationContextsForLibrary(libraryId);
            clearActiveRecentLibrary(deps.recentLibraryPath(), libraryId, (error) => {
              ctx.logger?.error("recent-library.clear", error);
            });
            deps.publishLifecycle({
              type: "library.closed",
              libraryId,
              ...(source === "mcp" ? { source } : {}),
            });
          },
          onLibraryRenamed: async ({ source, library }) => {
            deps.rememberOpenedLibrary(
              library.libraryPath,
              library.displayName,
              library.libraryId,
            );
            deps.publishLifecycle({
              type: "library.opened",
              ...(source === "mcp" ? { source } : {}),
              library: {
                libraryId: library.libraryId,
                displayName: library.displayName,
                displayPath: library.libraryPath,
              },
            });
          },
          onLibraryDeleted: async ({ source, libraryId, displayName, libraryPath }) => {
            deps.getPluginActivationCoordinator()?.onLibraryClosed(libraryId);
            clearPluginAutomationContextsForLibrary(libraryId);
            removeRecentLibrary(deps.recentLibraryPath(), libraryPath, (error) => {
              ctx.logger?.error("recent-library.remove", error);
            });
            deps.refreshApplicationMenuRecentLibraries();
            deps.publishLifecycle({
              type: "library.closed",
              libraryId,
              ...(source === "mcp" ? { source } : {}),
            });
            const targetWindow = activeWorkspaceWindow(ctx);
            if (targetWindow && !targetWindow.isDestroyed()) {
              targetWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
                severity: "info",
                mode: "toast",
                message: `已删除资源库“${displayName}”`,
              });
            }
          },
          onLibraryImported: async ({ source, libraryId, displayName, libraryPath }) => {
            deps.rememberOpenedLibrary(libraryPath, displayName, libraryId);
            await deps.notifyLibraryOpenedSideEffects({
              libraryId,
              libraryDirectory: libraryPath,
            });
            deps.publishLifecycle({
              type: "library.opened",
              ...(source === "mcp" ? { source } : {}),
              library: {
                libraryId,
                displayName,
                displayPath: libraryPath,
              },
            });
            const targetWindow = activeWorkspaceWindow(ctx);
            if (targetWindow && !targetWindow.isDestroyed()) {
              targetWindow.webContents.send(SHELL_NOTIFY_CHANNEL, {
                severity: "info",
                mode: "toast",
                message: `资源库“${displayName}”已导入`,
              });
            }
          },
          transitionLibraryContext: async ({
            executionId,
            source,
            libraryId,
            displayName,
            expectedRevision,
            authorizationSource,
          }) => {
            const libraries = await activeWorkerClient.request({ type: "library.list" });
            if (!libraries.ok || libraries.type !== "library.list") {
              throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
            }
            const boundLibrary = libraries.libraries.find(
              (library) => library.libraryId === libraryId,
            );
            if (!boundLibrary) {
              throw new AutomationLibraryContextError("AUTOMATION_LIBRARY_OPEN_FAILED");
            }
            const bound = automationExecutionJournal?.authorizeLibrary(
              executionId,
              libraryId,
            );
            const transitioned = automationExecutionJournal?.transitionLibraryContext({
              executionId,
              libraryId,
              ...(displayName === undefined ? {} : { displayName }),
              expectedRevision,
              authorizationSource,
            });
            if (transitioned === undefined || transitioned.libraryId !== libraryId) {
              throw new Error(
                "The automation execution could not bind the created library.",
              );
            }
            if (bound === undefined) {
              throw new AutomationLibraryContextError(
                "AUTOMATION_LIBRARY_CONTEXT_CONFLICT",
              );
            }
            deps.rememberOpenedLibrary(
              boundLibrary.libraryPath,
              boundLibrary.displayName,
              boundLibrary.libraryId,
            );
            await deps.notifyLibraryOpenedSideEffects({
              libraryId: boundLibrary.libraryId,
              libraryDirectory: boundLibrary.libraryPath,
            });
            deps.publishLifecycle({
              type: "library.opened",
              ...(source === "mcp" ? { source } : {}),
              library: {
                libraryId: boundLibrary.libraryId,
                displayName: boundLibrary.displayName,
                displayPath: boundLibrary.libraryPath,
              },
            });
          },
        },
        undoGroupHandler: {
          create: ({ executionId, libraryId }) => {
            if (!automationExecutionJournal) {
              throw new Error("The automation execution journal is unavailable.");
            }
            const group = automationExecutionJournal.createUndoGroup({
              executionId,
              libraryId,
            });
            return { undoGroupId: group.undoGroupId };
          },
          append: ({ undoGroupId, item }) => {
            if (!automationExecutionJournal) {
              throw new Error("The automation execution journal is unavailable.");
            }
            const group = automationExecutionJournal.appendUndoGroupItems(undoGroupId, [
              item,
            ]);
            if (!group) {
              throw new Error(
                `Undo group ${undoGroupId} was not found while appending recovery items.`,
              );
            }
          },
          complete: ({ undoGroupId, status, failureReason }) => {
            if (!automationExecutionJournal) {
              throw new Error("The automation execution journal is unavailable.");
            }
            const group = automationExecutionJournal.completeUndoGroup(undoGroupId, {
              status,
              failureReason,
            });
            if (!group) {
              throw new Error(
                `Undo group ${undoGroupId} was not found while completing the group.`,
              );
            }
          },
        },
        executionStatusHandler: {
          getStatus: (executionId) => {
            const record = automationExecutionJournal?.get(executionId);
            if (!record) return undefined;
            return {
              projection: projectAutomationExecutionStatus(record),
              source: record.source,
            };
          },
        },
      },
    );

    scriptRuntimeSupervisor = new ScriptRuntimeSupervisor({
      modulePath: path.join(ctx.mainBundleDirectory, "script_runtime_utility.js"),
      fork: (modulePath) =>
        utilityProcess.fork(modulePath, [], {
          serviceName: "Serpent Script Runtime",
          stdio: "pipe",
        }),
      logger: ctx.logger,
    });
  }

  function constructAndRegisterEmbeddedMcp(): void {
    if (
      !automationExecutionJournal ||
      !automationCommandGateway ||
      !ctx.workerClient ||
      !ctx.logger
    ) {
      throw new Error(
        "Embedded MCP server requires journal, gateway, worker, and logger.",
      );
    }
    try {
      const approvalBroker = deps.confirmations.getMcpScriptApprovalBroker();
      embeddedMcpServer = new EmbeddedMcpServer({
        userDataPath: app.getPath("userData"),
        journal: automationExecutionJournal,
        gateway: automationCommandGateway,
        workerClient: ctx.workerClient,
        logger: ctx.logger,
        getPluginTools: () => deps.getPluginMcpToolProvider(),
        permissionPolicyStore: mcpPermissionPolicyStore,
        permissionBroker: mcpPermissionBroker,
        scriptRunner: () =>
          scriptRuntimeSupervisor !== undefined &&
          approvalBroker !== undefined &&
          automationExecutionJournal !== undefined &&
          automationCommandGateway !== undefined &&
          ctx.workerClient !== undefined
            ? createMainMcpScriptRunner({
                workerClient: ctx.workerClient,
                journal: automationExecutionJournal,
                gateway: automationCommandGateway,
                runtime: scriptRuntimeSupervisor,
                approvalBroker,
                getDesktopState: () => deps.desktopUserStateStore.get(),
                logger: ctx.logger,
              })
            : undefined,
        onCommandCompleted: ({ commandId, result }) => {
          if (commandId === "mcp.script.run") return;
          broadcastToWorkspaceWindows(ctx, COMMAND_COMPLETED_CHANNEL, {
            commandId,
            result,
          });
        },
      });
      embeddedMcpServer.onSnapshot((snapshot) => {
        const validatedSnapshot = mcpSettingsSnapshotSchema.parse(snapshot);
        broadcastToWorkspaceWindows(
          ctx,
          MCP_SETTINGS_EVENT_CHANNEL,
          validatedSnapshot,
        );
      });
    } catch (error) {
      embeddedMcpInitializationFailure =
        error instanceof McpCredentialStoreError ? error : undefined;
      ctx.logger?.error("mcp.embedded-server.construction-failed", error);
    }

    ipcMain.handle(MCP_SETTINGS_REQUEST_CHANNEL, async (event, input: unknown) => {
      const server = embeddedMcpServer;
      const response = (value: unknown) => mcpSettingsResponseSchema.parse(value);
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        ctx.logger?.info("mcp.settings", "Rejected MCP settings request.", {
          code: "unauthorized_sender",
        });
        return response({
          ok: false,
          code: "unauthorized_sender",
          message: "The MCP settings request sender is not authorized.",
        });
      }
      if (!server) {
        const failure = embeddedMcpInitializationFailure;
        ctx.logger?.info(
          "mcp.settings",
          "MCP service is unavailable after initialization failed.",
          {
            code: failure?.code ?? "MCP_SETTINGS_UNAVAILABLE",
            ...(failure?.systemCode === undefined
              ? {}
              : { systemCode: failure.systemCode }),
          },
        );
        return response({
          ok: false,
          code: failure?.code ?? "MCP_SETTINGS_UNAVAILABLE",
          message: failure?.message ?? "MCP settings are unavailable.",
          ...(failure === undefined
            ? {}
            : {
                details: {
                  filePath: failure.filePath,
                  ...(failure.systemCode === undefined
                    ? {}
                    : { systemCode: failure.systemCode }),
                  ...(failure.recoveryCode === undefined
                    ? {}
                    : { recoveryCode: failure.recoveryCode }),
                },
              }),
        });
      }
      const parsed = mcpSettingsRequestSchema.safeParse(input);
      if (!parsed.success) {
        return response({
          ok: false,
          code: "MCP_INVALID_REQUEST",
          message: "The MCP settings request is invalid.",
          snapshot: server.snapshot(),
        });
      }
      const request: McpSettingsRequest = parsed.data;
      try {
        if (request.type === "get") {
          return response({ ok: true, snapshot: server.snapshot() });
        }
        if (request.type === "set-auto-start") {
          return response({
            ok: true,
            snapshot: await server.setAutoStart(request.enabled),
          });
        }
        if (request.type === "set-access-mode") {
          if (request.mode === "full-access") {
            const credential = server
              .snapshot()
              .credentials.find(
                (candidate) => candidate.credentialId === request.credentialId,
              );
            if (credential === undefined || credential.revokedAt !== null) {
              return response({
                ok: false,
                code: "MCP_CLIENT_UNAUTHORIZED",
                message: "The MCP client credential is unavailable.",
                snapshot: server.snapshot(),
              });
            }
            if (
              !(await deps.confirmations.confirmEnableAllMcpPermissions(
                credential.label,
              ))
            ) {
              return response({
                ok: false,
                code: "MCP_PERMISSION_CONFIRMATION_CANCELLED",
                message: "The permission change was cancelled.",
                snapshot: server.snapshot(),
              });
            }
          }
          return response({
            ok: true,
            snapshot: await server.setAccessMode(request.credentialId, request.mode),
          });
        }
        if (request.type === "set-port") {
          return response({ ok: true, snapshot: await server.setPort(request.port) });
        }
        if (request.type === "start") {
          return response({ ok: true, snapshot: await server.start() });
        }
        if (request.type === "stop") {
          return response({ ok: true, snapshot: await server.stop() });
        }
        if (request.type === "enable") {
          return response({
            ok: true,
            snapshot: await server.setEnabled(request.enabled),
          });
        }
        if (request.type === "revoke-credential") {
          return response({
            ok: true,
            snapshot: await server.revokeCredential(request.credentialId),
          });
        }
        if (request.type === "rename-credential") {
          return response({
            ok: true,
            snapshot: server.renameCredential(request.credentialId, request.label),
          });
        }
        if (request.type === "copy-agent-connection") {
          const copied = await server.copyAgentConnection(
            request.credentialId,
            request.format,
          );
          clipboard.writeText(copied.connectionText);
          return response({
            ok: true,
            copied: true,
            credentialId: copied.credentialId,
            snapshot: copied.snapshot,
          });
        }
        const config = await server.createClientConfig(
          request.input.format,
          request.input.label,
        );
        clipboard.writeText(config.connectionText);
        return response({
          ok: true,
          copied: true,
          credentialId: config.credentialId,
          snapshot: config.snapshot,
        });
      } catch (error) {
        const code =
          error instanceof EmbeddedMcpServerError
            ? error.code
            : "MCP_SERVER_START_FAILED";
        ctx.logger?.error("mcp.settings", error, { code });
        return response({
          ok: false,
          code,
          message:
            error instanceof EmbeddedMcpServerError
              ? error.message
              : "The MCP operation failed.",
          snapshot: server.snapshot(),
        });
      }
    });
  }

  function registerScriptIpc(): void {
    const activeWorkerClient = ctx.workerClient!;
    registerAutomationScriptIpc({
      ipcMain,
      isAuthorizedSender: (sender) => isAuthorizedWindowSender(ctx, sender),
      workerClient: () => ctx.workerClient,
      journal: () => automationExecutionJournal,
      gateway: () => automationCommandGateway,
      runtime: () => scriptRuntimeSupervisor,
      scriptFiles: () => automationScriptFiles,
      confirmDesktopWrite: deps.confirmations.confirmDesktopAutomationWrite,
      logger: () => ctx.logger,
      getDesktopState: () => deps.desktopUserStateStore.get(),
      undoGroup: () => ({
        recover: async ({ libraryId, items }) => {
          let undoneCount = 0;
          let skippedCount = 0;
          for (const item of [...items].reverse()) {
            if (!item.reversible) {
              throw new Error("This automation undo item is not reversible.");
            }
            const result =
              item.kind === "asset.move"
                ? await activeWorkerClient.request({
                    type: "asset.move-undo",
                    libraryId,
                    operationId: item.reference,
                    conflictStrategy: "error",
                  })
                : item.kind === "asset.trash"
                  ? await activeWorkerClient.request({
                      type: "asset.trash-undo",
                      libraryId,
                      operationId: item.reference,
                    })
                  : undefined;
            if (!result) {
              throw new Error(`Automation undo is not supported for ${item.kind}.`);
            }
            if (!result.ok) throw new Error("Automation undo failed.");
            if (result.type === "asset.move-undone") {
              undoneCount += result.undoneCount;
              skippedCount += result.skippedCount;
            } else if (result.type === "asset.trash-undone") {
              undoneCount += result.restoredCount;
              skippedCount += result.skippedCount;
            } else {
              throw new Error("Automation undo returned an unexpected result.");
            }
          }
          return { undoneCount, skippedCount };
        },
      }),
    });
  }

  async function initializeMcpServer(): Promise<void> {
    try {
      await embeddedMcpServer?.initialize();
    } catch (error) {
      ctx.logger?.error("mcp.server.initialize", error);
    }
  }

  function notifyMcpToolsChanged(): void {
    embeddedMcpServer?.notifyToolsChanged();
  }

  function closeMcpLoopback(): Promise<void> {
    return embeddedMcpServer?.close() ?? Promise.resolve();
  }

  return {
    pluginAutomationContexts,
    clearPluginAutomationContextsForLibrary,
    getGateway: () => automationCommandGateway,
    initializeGatewayAndScriptRuntime,
    constructAndRegisterEmbeddedMcp,
    registerScriptIpc,
    initializeMcpServer,
    notifyMcpToolsChanged,
    closeMcpLoopback,
  };
}

export type AutomationAndMcpCoordinator = ReturnType<
  typeof createAutomationAndMcpCoordinator
>;
