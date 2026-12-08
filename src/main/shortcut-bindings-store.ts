import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_SHORTCUT_BINDINGS,
  parseShortcutBindings,
  type ShortcutBindings,
} from "../shared/shortcut-bindings";
import { writeAtomicJsonFile } from "./atomic-json-file";
import { quarantineUnreadableUserFile } from "./unreadable-user-file";

export const SHORTCUT_BINDINGS_FILE_NAME = "shortcut-bindings.json";

export function shortcutBindingsFilePath(userDataPath: string): string {
  return path.join(userDataPath, SHORTCUT_BINDINGS_FILE_NAME);
}

export function readShortcutBindings(filePath: string): ShortcutBindings {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    // Missing file: nothing to keep. Unreadable file: keep a copy before the
    // defaults can replace it on the next save.
    quarantineUnreadableUserFile(filePath);
    return DEFAULT_SHORTCUT_BINDINGS;
  }
  const bindings = parseShortcutBindings(raw);
  // `parseShortcutBindings` hands back the shared default object only when it
  // rejected the whole document (wrong shape or an unknown schema version).
  if (bindings === DEFAULT_SHORTCUT_BINDINGS) quarantineUnreadableUserFile(filePath);
  return bindings;
}

export function writeShortcutBindings(
  filePath: string,
  bindings: ShortcutBindings,
): void {
  const parsed = parseShortcutBindings(bindings);
  // Atomic: Windows installers close a running Serpent without ceremony, and a
  // half-written file would otherwise read back as "unreadable".
  writeAtomicJsonFile(filePath, `${JSON.stringify(parsed, null, 2)}\n`);
}
