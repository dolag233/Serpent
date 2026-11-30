export type OnlineLinkPasteBehavior = "ask" | "auto" | "webpage" | "video";

export interface OnlineLinkPreferences {
  version: 1;
  pasteBehavior: OnlineLinkPasteBehavior;
}

export interface OnlineLinkPreferencesStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const ONLINE_LINK_PREFS_KEY = "serpent.online-link-prefs.v1";

export const DEFAULT_ONLINE_LINK_PREFERENCES: OnlineLinkPreferences = {
  version: 1,
  pasteBehavior: "ask",
};

export const ONLINE_LINK_PASTE_BEHAVIOR_OPTIONS: ReadonlyArray<{
  value: OnlineLinkPasteBehavior;
  labelKey: string;
}> = [
  { value: "ask", labelKey: "settings.onlineAssets.pasteBehaviorAsk" },
  { value: "auto", labelKey: "settings.onlineAssets.pasteBehaviorAuto" },
  { value: "webpage", labelKey: "settings.onlineAssets.pasteBehaviorWebpage" },
  { value: "video", labelKey: "settings.onlineAssets.pasteBehaviorVideo" },
];

function resolveStorage(
  storage?: OnlineLinkPreferencesStorage | null,
): OnlineLinkPreferencesStorage | null {
  if (storage !== undefined) return storage;
  try {
    return (globalThis as { localStorage?: OnlineLinkPreferencesStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function normalizeOnlineLinkPasteBehavior(value: unknown): OnlineLinkPasteBehavior {
  if (value === "auto" || value === "webpage" || value === "video") {
    return value;
  }
  return "ask";
}

export function loadOnlineLinkPreferences(
  storage?: OnlineLinkPreferencesStorage | null,
): OnlineLinkPreferences {
  const resolved = resolveStorage(storage);
  if (!resolved) return { ...DEFAULT_ONLINE_LINK_PREFERENCES };
  try {
    const raw = resolved.getItem(ONLINE_LINK_PREFS_KEY);
    if (!raw) return { ...DEFAULT_ONLINE_LINK_PREFERENCES };
    const parsed = JSON.parse(raw) as { pasteBehavior?: unknown } | null;
    return {
      version: 1,
      pasteBehavior: normalizeOnlineLinkPasteBehavior(parsed?.pasteBehavior),
    };
  } catch {
    return { ...DEFAULT_ONLINE_LINK_PREFERENCES };
  }
}

export function saveOnlineLinkPreferences(
  preferences: OnlineLinkPreferences,
  storage?: OnlineLinkPreferencesStorage | null,
): OnlineLinkPreferences {
  const normalized: OnlineLinkPreferences = {
    version: 1,
    pasteBehavior: normalizeOnlineLinkPasteBehavior(preferences.pasteBehavior),
  };
  const resolved = resolveStorage(storage);
  if (resolved) {
    try {
      resolved.setItem(ONLINE_LINK_PREFS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota / read-only storage failures cleanly.
    }
  }
  return normalized;
}
