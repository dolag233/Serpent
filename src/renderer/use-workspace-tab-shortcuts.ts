/**
 * Workspace tab chords:
 * - New / close tab: ⌘T / Ctrl+T, ⌘W / Ctrl+W
 * - Reopen closed tab: ⌘⇧T / Ctrl+Shift+T
 * - Focus-independent tab switching: Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+1~9 (and ⌘1~9 on macOS)
 *   Works regardless of which pane/control has focus (except during IME composition
 *   or when a modal dialog is open).
 *
 * NOTE: Middle-click tab close is intentionally NOT implemented per user decision.
 */

import { useEffect, useRef } from "react";

import type { ShortcutPlatform } from "../shared/shortcut-catalog";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import { isEditableAssetActionKeyboardTarget } from "./asset-action-keyboard";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import { listenForShortcutInputs, matchesRuntimeShortcut } from "./shortcut-runtime";
import { hasActiveModalDialog } from "./use-dialog-focus-trap";

export type WorkspaceTabShortcutCommand =
  | "new"
  | "close"
  | "reopen"
  | "next"
  | "prev"
  | { readonly kind: "index"; readonly index: number };

export type WorkspaceTabShortcutEffect =
  | "new-tab"
  | "close-tab"
  | "reopen-tab"
  | "next-tab"
  | "prev-tab"
  | { readonly kind: "select-index"; readonly index: number }
  | "swallow"
  | "ignore";

function matchDirectTabNavigationShortcut(
  event: KeyboardEvent,
  platform: ShortcutPlatform,
): WorkspaceTabShortcutCommand | null {
  const key = event.key;
  const lower = key.toLowerCase();
  const primary = platform === "mac" ? event.metaKey : event.ctrlKey;
  const secondary = platform === "mac" ? event.ctrlKey : event.metaKey;

  // Ctrl+Shift+T / Cmd+Shift+T -> reopen closed tab
  if (primary && !secondary && !event.altKey && event.shiftKey && lower === "t") {
    return "reopen";
  }

  // Ctrl+Tab / Ctrl+Shift+Tab (works on both macOS and Windows/Linux)
  if (event.ctrlKey && !event.metaKey && !event.altKey && key === "Tab") {
    return event.shiftKey ? "prev" : "next";
  }

  // Ctrl+1..9 (or Cmd+1..9 on macOS)
  const digitModifierMatch =
    platform === "mac"
      ? event.metaKey !== event.ctrlKey
      : event.ctrlKey && !event.metaKey;
  if (
    digitModifierMatch &&
    !event.altKey &&
    !event.shiftKey &&
    /^[1-9]$/.test(key)
  ) {
    return { kind: "index", index: Number(key) - 1 };
  }

  return null;
}

export function matchWorkspaceTabShortcut(
  input: ShortcutEventLike,
  platform: ShortcutPlatform,
): WorkspaceTabShortcutCommand | null {
  if (matchesRuntimeShortcut("workspace.new-tab", input, platform) === true) return "new";
  if (matchesRuntimeShortcut("workspace.close-tab", input, platform) === true) return "close";
  return null;
}

export function isFocusIndependentTabCommand(
  command: WorkspaceTabShortcutCommand | null,
): boolean {
  if (command === null) return false;
  return (
    command === "next" ||
    command === "prev" ||
    command === "reopen" ||
    typeof command === "object"
  );
}

export function workspaceTabShortcutEffect(input: {
  readonly command: WorkspaceTabShortcutCommand | null;
  readonly libraryOpen: boolean;
  readonly busy: boolean;
  readonly tabCount: number;
  /** Modal dialog is open (always blocks tab shortcuts). */
  readonly modalOpen?: boolean;
  /** Text field or modal owns the key (blocks new/close, NOT focus-independent switch). */
  readonly surfaceBlocked: boolean;
  /** Viewer is open: close-tab must not remove the tab underneath it. */
  readonly previewOpen: boolean;
  /** Whether there is at least one closed tab to reopen. */
  readonly canReopenClosedTab?: boolean;
}): WorkspaceTabShortcutEffect {
  if (!input.libraryOpen || input.command === null) return "ignore";
  if (input.modalOpen || input.busy) return "swallow";

  if (isFocusIndependentTabCommand(input.command)) {
    if (input.command === "reopen") {
      if (input.surfaceBlocked) return "swallow";
      return input.canReopenClosedTab ? "reopen-tab" : "swallow";
    }
    if (input.tabCount <= 1) return "swallow";
    if (input.command === "next") return "next-tab";
    if (input.command === "prev") return "prev-tab";
    if (typeof input.command === "object") {
      return { kind: "select-index", index: input.command.index };
    }
  }

  if (input.surfaceBlocked) return "swallow";
  if (input.command === "new") return "new-tab";
  if (input.previewOpen || input.tabCount <= 1) return "swallow";
  return "close-tab";
}

export function resolveTabIndexForShortcut(
  requestedIndex: number,
  tabCount: number,
): number {
  if (tabCount <= 0) return -1;
  // Standard browser convention: Ctrl+9 jumps to the last tab.
  if (requestedIndex >= 8) return tabCount - 1;
  return Math.min(Math.max(0, requestedIndex), tabCount - 1);
}

export function useWorkspaceTabShortcuts(args: {
  readonly enabled: boolean;
  readonly platform: ShortcutPlatform;
  readonly busy: boolean;
  readonly tabCount: number;
  readonly previewOpen: boolean;
  readonly canReopenClosedTab?: boolean;
  readonly onNewTab: () => void;
  readonly onCloseTab: () => void;
  readonly onReopenClosedTab?: () => void;
  readonly onNextTab?: () => void;
  readonly onPrevTab?: () => void;
  readonly onSelectTabIndex?: (index: number) => void;
}): void {
  const handlersRef = useRef({
    onNewTab: args.onNewTab,
    onCloseTab: args.onCloseTab,
    onReopenClosedTab: args.onReopenClosedTab,
    onNextTab: args.onNextTab,
    onPrevTab: args.onPrevTab,
    onSelectTabIndex: args.onSelectTabIndex,
  });
  useEffect(() => {
    handlersRef.current = {
      onNewTab: args.onNewTab,
      onCloseTab: args.onCloseTab,
      onReopenClosedTab: args.onReopenClosedTab,
      onNextTab: args.onNextTab,
      onPrevTab: args.onPrevTab,
      onSelectTabIndex: args.onSelectTabIndex,
    };
  }, [
    args.onCloseTab,
    args.onNewTab,
    args.onNextTab,
    args.onPrevTab,
    args.onReopenClosedTab,
    args.onSelectTabIndex,
  ]);

  useEffect(() => {
    if (!args.enabled) return;
    const onShortcut = (input: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (isImeKeyboardEvent(event)) return;
      const modalOpen = hasActiveModalDialog();
      const command =
        matchDirectTabNavigationShortcut(event, args.platform) ??
        matchWorkspaceTabShortcut(input, args.platform);
      const effect = workspaceTabShortcutEffect({
        command,
        libraryOpen: true,
        busy: args.busy,
        tabCount: args.tabCount,
        modalOpen,
        surfaceBlocked: modalOpen || isEditableAssetActionKeyboardTarget(event.target),
        previewOpen: args.previewOpen,
        canReopenClosedTab: args.canReopenClosedTab,
      });
      if (effect === "ignore") return;
      event.preventDefault();
      event.stopPropagation();
      if (effect === "new-tab") handlersRef.current.onNewTab();
      else if (effect === "close-tab") handlersRef.current.onCloseTab();
      else if (effect === "reopen-tab") handlersRef.current.onReopenClosedTab?.();
      else if (effect === "next-tab") handlersRef.current.onNextTab?.();
      else if (effect === "prev-tab") handlersRef.current.onPrevTab?.();
      else if (typeof effect === "object" && effect.kind === "select-index") {
        const resolved = resolveTabIndexForShortcut(effect.index, args.tabCount);
        if (resolved >= 0) handlersRef.current.onSelectTabIndex?.(resolved);
      }
    };
    return listenForShortcutInputs(document, onShortcut, true);
  }, [
    args.busy,
    args.canReopenClosedTab,
    args.enabled,
    args.platform,
    args.previewOpen,
    args.tabCount,
  ]);
}
