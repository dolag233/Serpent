import { z } from "zod";

// ---------------------------------------------------------------------------
// Nav tree collapse preferences (CU-D2 / Serpent-5n5)
// ---------------------------------------------------------------------------

export type SidebarSectionKey = "quick-access" | "folders" | "collections" | "smart-collections" | "tags";

const sidebarSectionKeySchema = z.enum([
  "folders",
  "collections",
  "smart-collections",
  "quick-access",
  "tags",
]);

export interface NavTreePreferences {
  readonly version: 1;
  /** Folder ids whose children are hidden. Empty = fully expanded (legacy). */
  readonly collapsedFolderIds: readonly string[];
  /**
   * Collection ids whose child collections are hidden (Serpent-c42eb1).
   * Optional so v1 data written before collections could collapse loads fine.
   */
  readonly collapsedCollectionIds?: readonly string[];
  /**
   * Per-library collapsed sidebar section headers (folders / collections /
   * smart-collections). Keyed by libraryId or library path.
   */
  readonly collapsedSectionsByLibrary?: Readonly<
    Record<string, readonly SidebarSectionKey[]>
  >;
}

export interface NavTreePreferencesStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const navTreePreferencesSchema = z.object({
  version: z.literal(1),
  collapsedFolderIds: z.array(z.string().min(1)).max(2000),
  collapsedCollectionIds: z.array(z.string().min(1)).max(2000).optional(),
  collapsedSectionsByLibrary: z
    .record(z.string().min(1), z.array(sidebarSectionKeySchema).max(10))
    .optional(),
});

export const NAV_TREE_PREF_KEY = "serpent.nav-tree-prefs.v1";

export const DEFAULT_NAV_TREE_PREFERENCES: NavTreePreferences = {
  version: 1,
  collapsedFolderIds: [],
  collapsedCollectionIds: [],
  collapsedSectionsByLibrary: {},
};

function resolveStorage(
  storage?: NavTreePreferencesStorage,
): NavTreePreferencesStorage {
  if (storage) return storage;
  const ls = (globalThis as { localStorage?: NavTreePreferencesStorage })
    .localStorage;
  if (!ls) {
    throw new Error(
      "NavTreePreferences: no storage provided and globalThis.localStorage is not available.",
    );
  }
  return ls;
}

export function loadNavTreePreferences(
  storage?: NavTreePreferencesStorage,
): NavTreePreferences {
  try {
    const raw = resolveStorage(storage).getItem(NAV_TREE_PREF_KEY);
    if (!raw) return DEFAULT_NAV_TREE_PREFERENCES;
    const parsed = navTreePreferencesSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return DEFAULT_NAV_TREE_PREFERENCES;
    return parsed.data;
  } catch {
    return DEFAULT_NAV_TREE_PREFERENCES;
  }
}

export function saveNavTreePreferences(
  prefs: NavTreePreferences,
  storage?: NavTreePreferencesStorage,
): void {
  const parsed = navTreePreferencesSchema.parse(prefs);
  resolveStorage(storage).setItem(NAV_TREE_PREF_KEY, JSON.stringify(parsed));
}

export function withCollapsedFolderIds(
  prefs: NavTreePreferences,
  collapsedFolderIds: readonly string[],
): NavTreePreferences {
  return { ...prefs, collapsedFolderIds: [...collapsedFolderIds] };
}

export function withCollapsedCollectionIds(
  prefs: NavTreePreferences,
  collapsedCollectionIds: readonly string[],
): NavTreePreferences {
  return { ...prefs, collapsedCollectionIds: [...collapsedCollectionIds] };
}

export function getCollapsedSectionsForLibrary(
  prefs: NavTreePreferences,
  libraryKey: string | null | undefined,
): ReadonlySet<SidebarSectionKey> {
  if (!libraryKey) return new Set();
  return new Set(prefs.collapsedSectionsByLibrary?.[libraryKey] ?? []);
}

export function withSectionCollapsedForLibrary(
  prefs: NavTreePreferences,
  libraryKey: string,
  section: SidebarSectionKey,
  collapsed: boolean,
): NavTreePreferences {
  const existing = new Set(prefs.collapsedSectionsByLibrary?.[libraryKey] ?? []);
  if (collapsed) existing.add(section);
  else existing.delete(section);
  const nextByLibrary: Record<string, readonly SidebarSectionKey[]> = {
    ...(prefs.collapsedSectionsByLibrary ?? {}),
  };
  if (existing.size === 0) {
    delete nextByLibrary[libraryKey];
  } else {
    nextByLibrary[libraryKey] = [...existing];
  }
  return {
    ...prefs,
    collapsedSectionsByLibrary: nextByLibrary,
  };
}
