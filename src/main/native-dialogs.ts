/**
 * Main-process native open/save dialog helpers (Serpent-bwb).
 *
 * Resolves localized title/buttonLabel from the shared catalog and keeps E2E
 * path injection keyed by dialog id (not English title strings).
 */

import { statSync } from "node:fs";
import path from "node:path";

import {
  dialog,
  type BrowserWindow,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from "electron";

import {
  rememberDialogSelection,
  resolveDialogDefaultPath,
} from "./dialog-directory-memory";

import {
  pluginLocalInstallDialogSpec,
  resolveNativeDialogCopy,
  type AppLocale,
  type NativeDialogId,
  type PluginLocalInstallSourceKind,
} from "../shared/native-dialog-i18n";
import { ensureRendererKeyboardFocus } from "./renderer-keyboard-focus";

export type NativeDialogHost = {
  readonly getLocale: () => AppLocale;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly isE2e: () => boolean;
};

function openOptionsFor(
  locale: AppLocale,
  id: NativeDialogId,
  properties: OpenDialogOptions["properties"],
  extras?: Pick<OpenDialogOptions, "filters">,
): OpenDialogOptions {
  const copy = resolveNativeDialogCopy(locale, id);
  return {
    title: copy.title,
    buttonLabel: copy.buttonLabel,
    properties,
    ...(extras?.filters
      ? {
          filters: extras.filters.map((filter) => ({
            ...filter,
            name: copy.filterName ?? filter.name,
          })),
        }
      : {}),
  };
}

function saveOptionsFor(
  locale: AppLocale,
  id: NativeDialogId,
  extras: Pick<SaveDialogOptions, "defaultPath" | "filters">,
): SaveDialogOptions {
  const copy = resolveNativeDialogCopy(locale, id);
  return {
    title: copy.title,
    buttonLabel: copy.buttonLabel,
    defaultPath: resolveDialogDefaultPath(extras.defaultPath),
    ...(extras.filters
      ? {
          filters: extras.filters.map((filter) => ({
            ...filter,
            name: copy.filterName ?? filter.name,
          })),
        }
      : {}),
  };
}

function selectionKind(
  selectedPath: string,
  properties: OpenDialogOptions["properties"],
): "directory" | "file" {
  const flags = properties ?? [];
  const opensDirectory = flags.includes("openDirectory");
  const opensFile = flags.includes("openFile");
  if (opensDirectory && !opensFile) return "directory";
  if (opensFile && !opensDirectory) return "file";
  try {
    return statSync(selectedPath).isDirectory() ? "directory" : "file";
  } catch {
    return "file";
  }
}

async function showOpen(
  host: NativeDialogHost,
  options: OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> {
  const mainWindow = host.getMainWindow();
  const dialogOptions: OpenDialogOptions = {
    ...options,
    defaultPath: resolveDialogDefaultPath(options.defaultPath),
  };
  try {
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    const selected = result.filePaths[0];
    if (!result.canceled && selected) {
      rememberDialogSelection(selected, selectionKind(selected, options.properties));
    }
    return result;
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "native-dialog.open",
    });
  }
}

async function showSave(
  host: NativeDialogHost,
  options: SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  const mainWindow = host.getMainWindow();
  try {
    return mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
  } finally {
    ensureRendererKeyboardFocus(mainWindow, {
      reattachHwnd: true,
      reason: "native-dialog.save",
    });
  }
}

export async function selectImportSources(
  host: NativeDialogHost,
  sourceKind: "files" | "folder",
  e2eEnv: NodeJS.ProcessEnv = process.env,
): Promise<string[] | undefined> {
  if (host.isE2e()) {
    const value =
      sourceKind === "files"
        ? e2eEnv.SERPENT_E2E_IMPORT_FILES
        : e2eEnv.SERPENT_E2E_IMPORT_FOLDER;
    return value ? value.split(path.delimiter).filter(Boolean) : undefined;
  }

  const id: NativeDialogId =
    sourceKind === "files" ? "importFiles" : "importFolder";
  const options = openOptionsFor(
    host.getLocale(),
    id,
    sourceKind === "files"
      ? ["openFile", "multiSelections"]
      : ["openDirectory"],
  );
  const result = await showOpen(host, options);
  return result.canceled || result.filePaths.length === 0
    ? undefined
    : result.filePaths;
}

export async function selectLibraryDirectory(
  host: NativeDialogHost,
  dialogId: "createLibrary" | "openLibrary",
  e2eEnv: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  if (host.isE2e()) {
    return dialogId === "createLibrary"
      ? e2eEnv.SERPENT_E2E_CREATE_PARENT_PATH
      : e2eEnv.SERPENT_E2E_OPEN_LIBRARY_PATH;
  }

  const options = openOptionsFor(host.getLocale(), dialogId, [
    "openDirectory",
    "createDirectory",
  ]);
  const result = await showOpen(host, options);
  return result.canceled ? undefined : result.filePaths[0];
}

export async function selectOpenDirectory(
  host: NativeDialogHost,
  dialogId: NativeDialogId,
  e2ePath: string | undefined,
  options?: { readonly createDirectory?: boolean },
): Promise<string | undefined> {
  if (host.isE2e()) return e2ePath;
  const properties: OpenDialogOptions["properties"] = options?.createDirectory
    ? ["openDirectory", "createDirectory"]
    : ["openDirectory"];
  const result = await showOpen(
    host,
    openOptionsFor(host.getLocale(), dialogId, properties),
  );
  return result.canceled ? undefined : result.filePaths[0];
}

/**
 * Select either a directory or an archive file. Electron's native open panel
 * supports both choices in one panel; the filter only affects file entries,
 * while directories remain selectable on every desktop platform.
 */
export async function selectOpenLibrarySource(
  host: NativeDialogHost,
  dialogId: NativeDialogId,
  e2ePath: string | undefined,
  archiveExtensions: readonly string[],
): Promise<string | undefined> {
  if (host.isE2e()) return e2ePath;
  const result = await showOpen(
    host,
    openOptionsFor(host.getLocale(), dialogId, ["openFile", "openDirectory"], {
      filters: [
        {
          name: "Library archives",
          extensions: archiveExtensions.map((extension) => extension.replace(/^\./u, "")),
        },
      ],
    }),
  );
  return result.canceled ? undefined : result.filePaths[0];
}

export async function selectOpenFile(
  host: NativeDialogHost,
  dialogId: NativeDialogId,
  e2ePath: string | undefined,
  filters?: OpenDialogOptions["filters"],
): Promise<string | undefined> {
  if (host.isE2e()) return e2ePath;
  const result = await showOpen(
    host,
    openOptionsFor(host.getLocale(), dialogId, ["openFile"], { filters }),
  );
  return result.canceled ? undefined : result.filePaths[0];
}

/**
 * Local plugin install picker. ZIP and folder are separate dialogs because
 * Windows cannot combine `openFile` and `openDirectory` (GitHub #19).
 */
export async function selectPluginPackage(
  host: NativeDialogHost,
  sourceKind: PluginLocalInstallSourceKind,
  e2ePath: string | undefined,
): Promise<string | undefined> {
  if (host.isE2e()) {
    return e2ePath && path.isAbsolute(e2ePath) ? e2ePath : undefined;
  }
  const spec = pluginLocalInstallDialogSpec(sourceKind);
  if (spec.zipFilter) {
    return selectOpenFile(host, spec.dialogId, undefined, [
      { name: "ZIP files", extensions: ["zip"] },
    ]);
  }
  return selectOpenDirectory(host, spec.dialogId, undefined);
}

export async function selectSavePath(
  host: NativeDialogHost,
  dialogId: NativeDialogId,
  e2ePath: string | undefined,
  extras: Pick<SaveDialogOptions, "defaultPath" | "filters">,
): Promise<string | undefined> {
  if (host.isE2e()) return e2ePath;
  const result = await showSave(
    host,
    saveOptionsFor(host.getLocale(), dialogId, extras),
  );
  if (!result.canceled && result.filePath) {
    rememberDialogSelection(result.filePath, "file");
  }
  return result.canceled ? undefined : result.filePath;
}

export async function selectModelTextureFile(
  host: NativeDialogHost,
  extensions: readonly string[],
  e2eEnv: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  return selectLocalizedImageFile(host, extensions, {
    e2eEnv,
    e2eVarName: "SERPENT_E2E_MODEL_TEXTURE_FILE",
    zhTitle: "选择贴图文件",
    enTitle: "Select Texture File",
    zhFilterName: "贴图文件",
    enFilterName: "Texture Files",
  });
}

export async function selectCustomCoverImageFile(
  host: NativeDialogHost,
  extensions: readonly string[],
  e2eEnv: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  return selectLocalizedImageFile(host, extensions, {
    e2eEnv,
    e2eVarName: "SERPENT_E2E_CUSTOM_COVER_FILE",
    zhTitle: "选择自定义封面图片",
    enTitle: "Select Custom Cover Image",
    zhFilterName: "图片文件",
    enFilterName: "Image Files",
  });
}

async function selectLocalizedImageFile(
  host: NativeDialogHost,
  extensions: readonly string[],
  options: {
    e2eEnv: NodeJS.ProcessEnv;
    e2eVarName: string;
    zhTitle: string;
    enTitle: string;
    zhFilterName: string;
    enFilterName: string;
  },
): Promise<string | undefined> {
  if (host.isE2e()) {
    const injected = options.e2eEnv[options.e2eVarName];
    return injected && path.isAbsolute(injected) ? injected : undefined;
  }
  const locale = host.getLocale();
  const normalizedExtensions = extensions
    .map((ext) => ext.replace(/^\./, "").toLowerCase())
    .filter(Boolean);
  const result = await showOpen(host, {
    title: locale === "zh-CN" ? options.zhTitle : options.enTitle,
    buttonLabel: locale === "zh-CN" ? "选择" : "Select",
    properties: ["openFile"],
    filters: [
      {
        name: locale === "zh-CN" ? options.zhFilterName : options.enFilterName,
        extensions: normalizedExtensions,
      },
    ],
  });
  return result.canceled ? undefined : result.filePaths[0];
}
