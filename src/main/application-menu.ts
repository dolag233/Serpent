import { BrowserWindow, Menu, app } from "electron";

import {
  buildApplicationMenuTemplate,
  type ApplicationMenuItemTemplate,
  type ApplicationMenuPlatform,
} from "../shared/application-menu";
import type { ShortcutBindings } from "../shared/shortcut-bindings";
import {
  APPLICATION_MENU_COMMAND_CHANNEL,
  INVERT_SELECTION_CHANNEL,
  COPY_SELECTION_CHANNEL,
} from "../shared/protocol/channels";
import { shouldHideApplicationMenuBar } from "../shared/window-controls";
import { installWindowsHiddenAcceleratorMenu } from "./viewer-video-shortcut-menu";
import { lookupMessage } from "../renderer/i18n/types";
import { zhCN } from "../renderer/i18n/catalogs/zh-CN";
import { en } from "../renderer/i18n/catalogs/en";

/**
 * Serpent-q0b1: the template carries i18n catalog keys; the effective app
 * locale resolves them here (English fallback, then the raw key) — the menu
 * text lives in the same catalogs as the renderer UI, never inline ternaries.
 */
function resolveLabelKey(
  labelKey: string | undefined,
  locale: "zh-CN" | "en" | undefined,
): string | undefined {
  if (labelKey === undefined) return undefined;
  const primary = locale === "zh-CN" ? zhCN : en;
  const resolved = lookupMessage(primary, labelKey) ?? lookupMessage(en, labelKey);
  return resolved ?? labelKey;
}

/**
 * Serpent-q0b1: the renderer drives item enabled-state (e.g. business undo is
 * only enabled while an undoable operation exists). Menu items are addressed
 * by their command id, set at install time in enrichMenuTemplate.
 */
export function setApplicationMenuCommandEnabled(
  command: string,
  enabled: boolean,
): void {
  const menu = Menu.getApplicationMenu();
  const item = menu?.getMenuItemById(command);
  if (item) item.enabled = enabled;
}

/** Keep native macOS menu labels in step with the renderer's history summary. */
export function setApplicationMenuCommandLabel(
  command: string,
  label: string,
): void {
  const menu = Menu.getApplicationMenu();
  const item = menu?.getMenuItemById(command);
  if (item) item.label = label;
}

/** Remembered across menu rebuilds (locale changes reconstruct the template). */
let showMissingLinkedMenuChecked = true;
let alwaysOnTopMenuChecked = false;
let onNewWindowFallbackHandler: (() => void) | undefined;

export function setApplicationMenuNewWindowFallback(
  handler: (() => void) | undefined,
): void {
  onNewWindowFallbackHandler = handler;
}

export function setApplicationMenuCommandChecked(
  command: string,
  checked: boolean,
): void {
  if (command === "library.show-missing-linked") {
    showMissingLinkedMenuChecked = checked;
  } else if (command === "window.toggle-always-on-top") {
    alwaysOnTopMenuChecked = checked;
  }
  const menu = Menu.getApplicationMenu();
  const item = menu?.getMenuItemById(command);
  if (item) item.checked = checked;
}

/**
 * Every template item with a `command` is wired here: the focused window's
 * renderer receives the command over APPLICATION_MENU_COMMAND_CHANNEL and
 * runs the SAME canonical action the Windows in-app MainMenu button uses
 * (Serpent-q0b1). Commands with an explicit native accelerator retain it;
 * all commands are routed to the same renderer action.
 */
function enrichMenuTemplate(
  items: readonly ApplicationMenuItemTemplate[],
  locale: "zh-CN" | "en" | undefined,
): Electron.MenuItemConstructorOptions[] {
  return items.map((item) => {
    const resolvedLabel = resolveLabelKey(item.labelKey, locale);
    if (item.command === "invert-selection" || item.command === "copy-selection") {
      // Serpent-166q/te8p: invert/copy keep their dedicated channels and
      // renderer handlers (asset file copy must not be stolen by role:copy).
      const channel =
        item.command === "invert-selection"
          ? INVERT_SELECTION_CHANNEL
          : COPY_SELECTION_CHANNEL;
      return {
        id: item.command,
        label: resolvedLabel,
        ...(item.accelerator ? { accelerator: item.accelerator } : {}),
        click: (_menuItem, window) => {
          const target =
            (window as BrowserWindow | undefined) ??
            BrowserWindow.getFocusedWindow() ??
            undefined;
          if (!target || target.isDestroyed()) return;
          target.webContents.send(channel);
        },
      };
    }
    if (item.command !== undefined) {
      const command = item.command;
      const checkbox = item.type === "checkbox";
      const checked =
        command === "library.show-missing-linked"
          ? showMissingLinkedMenuChecked
          : command === "window.toggle-always-on-top"
            ? alwaysOnTopMenuChecked
            : item.checked === true;
      return {
        id: item.payload ? `${command}:${item.payload}` : command,
        label: resolvedLabel ?? item.labelValue,
        ...(checkbox ? { type: "checkbox" as const, checked } : {}),
        ...(item.accelerator ? { accelerator: item.accelerator } : {}),
        ...(item.enabled === undefined ? {} : { enabled: item.enabled }),
        click: (_menuItem, window) => {
          const target =
            (window as BrowserWindow | undefined) ??
            BrowserWindow.getFocusedWindow() ??
            undefined;
          if (!target || target.isDestroyed()) {
            if (command === "window.new-window") {
              onNewWindowFallbackHandler?.();
            }
            return;
          }
          target.webContents.send(APPLICATION_MENU_COMMAND_CHANNEL, {
            command,
            ...(item.payload ? { payload: item.payload } : {}),
          });
        },
      };
    }
    if (item.closesWindow === true) {
      return {
        label: resolvedLabel ?? item.labelValue ?? item.label,
        click: (_menuItem, browserWindow) => {
          const target =
            (browserWindow as BrowserWindow | undefined) ??
            BrowserWindow.getFocusedWindow();
          if (!target || target.isDestroyed()) return;
          target.close();
        },
      };
    }
    if (item.submenu) {
      return {
        ...item,
        // Serpent review: keep hardcoded brand labels ("Serpent" app menu)
        // when the item carries no labelKey.
        label: resolvedLabel ?? item.labelValue ?? item.label,
        submenu: enrichMenuTemplate(item.submenu, locale),
      } as Electron.MenuItemConstructorOptions;
    }
    return {
      ...item,
      label: resolvedLabel ?? item.labelValue ?? item.label,
      // Explicit enabled state survives for submenu leaves without a command.
      ...(item.enabled === undefined ? {} : { enabled: item.enabled }),
    } as Electron.MenuItemConstructorOptions;
  });
}

/**
 * Install Serpent's application menu (no page-zoom accelerator roles).
 * Call once during app ready so macOS defaults cannot steal
 * Cmd/Ctrl+=,-,0 from renderer zoom shortcuts (Serpent-46i9).
 *
 * Windows (Serpent-znex / Serpent-r7gu): hide the menu bar for frameless
 * shell unity, but keep a hidden accelerator menu for F2/Delete (Serpent-g8u9)
 * so Chromium still has a local shortcut path. Do not use a bare `null` menu:
 * that also drops those accelerators and can reintroduce View zoom roles.
 */
export function installApplicationMenu(options?: {
  showDevTools?: boolean;
  locale?: "zh-CN" | "en";
  /** Known libraries, most recently opened first, for the native library menu. */
  recentLibraries?: readonly { path: string; name: string }[];
  shortcutBindings?: ShortcutBindings;
  onNewWindowFallback?: () => void;
}): void {
  if (options?.onNewWindowFallback !== undefined) {
    onNewWindowFallbackHandler = options.onNewWindowFallback;
  }
  const platform = process.platform as ApplicationMenuPlatform;
  if (shouldHideApplicationMenuBar(platform)) {
    installWindowsHiddenAcceleratorMenu(options?.shortcutBindings);
    return;
  }
  const showDevTools =
    options?.showDevTools ?? (!app.isPackaged || process.env.SERPENT_E2E === "1");
  const template = buildApplicationMenuTemplate({
    platform,
    showDevTools,
    locale: options?.locale,
    version: app.getVersion(),
    recentLibraries: options?.recentLibraries,
    shortcutBindings: options?.shortcutBindings,
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(enrichMenuTemplate(template, options?.locale)),
  );
}
