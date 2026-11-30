import { describe, expect, it } from "vitest";

import {
  loadOnlineLinkPreferences,
  saveOnlineLinkPreferences,
  type OnlineLinkPreferencesStorage,
} from "../../src/renderer/online-link-preferences";

function createMemoryStorage(): OnlineLinkPreferencesStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("online-link-preferences", () => {
  it("defaults to ask when empty or invalid", () => {
    const storage = createMemoryStorage();
    expect(loadOnlineLinkPreferences(storage)).toEqual({
      version: 1,
      pasteBehavior: "ask",
    });

    storage.setItem("serpent.online-link-prefs.v1", "{bad-json");
    expect(loadOnlineLinkPreferences(storage).pasteBehavior).toBe("ask");

    storage.setItem(
      "serpent.online-link-prefs.v1",
      JSON.stringify({ version: 1, pasteBehavior: "unknown-mode" }),
    );
    expect(loadOnlineLinkPreferences(storage).pasteBehavior).toBe("ask");
  });

  it("saves and restores valid paste behavior modes", () => {
    const storage = createMemoryStorage();
    for (const mode of ["auto", "webpage", "video", "ask"] as const) {
      saveOnlineLinkPreferences({ version: 1, pasteBehavior: mode }, storage);
      expect(loadOnlineLinkPreferences(storage).pasteBehavior).toBe(mode);
    }
  });
});
