import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  changePins, frequentFolders, quickSaveFailed, recordFolderVisit, toggleQuickOption, toggleSidebarSection,
} from "../../src/renderer/quick-access";

const data = new Map<string, string>();
const folder = { kind: "folder", id: "alpha" } as const;
const collection = { kind: "collection", id: "alpha" } as const;
const smart = { kind: "smart", id: "beta" } as const;
const read = (id: string) => JSON.parse(data.get("serpent.quick-access.v1:" + id)!);

beforeEach(() => {
  data.clear();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

test("pins are scoped by library and kind, deduplicated and reorderable", () => {
  changePins("A", [folder, collection, folder, smart]);
  changePins("B", [folder]);
  changePins("A", [smart], false, "folder:alpha");
  expect(read("A").pins).toEqual([smart, folder, collection]);
  changePins("A", [folder], true);
  expect(read("A").pins).toEqual([smart, collection]);
  expect(read("B").pins).toEqual([folder]);
});

test("frequent folders exclude unavailable, pinned and dismissed items and stop tracking when disabled", () => {
  for (let i = 0; i < 10; i++) {
    for (let visit = 0; visit < i; visit++) recordFolderVisit("A", String(i));
  }
  const ranked = () => frequentFolders(read("A"), id => id !== "9").map(item => item.id);
  expect(ranked()).toEqual(["8", "7", "6", "5", "4"]);
  const item = { ...folder, id: "8" };
  changePins("A", [item]);
  expect(ranked()).toEqual(["7", "6", "5", "4", "3"]);
  changePins("A", [item], true);
  recordFolderVisit("A", "8");
  expect(ranked()).not.toContain("8");
  const before = read("A");
  toggleQuickOption("frequent");
  recordFolderVisit("A", "5");
  toggleQuickOption("frequent");
  toggleQuickOption("enabled");
  recordFolderVisit("A", "7");
  expect(read("A")).toEqual(before);
});

test("storage failure never interrupts navigation and surfaces manual save failures", () => {
  const warn = vi.fn();
  window.addEventListener(quickSaveFailed, warn);
  localStorage.setItem = () => { throw new Error("quota"); };
  expect(() => recordFolderVisit("A", "alpha")).not.toThrow();
  expect(warn).not.toHaveBeenCalled();
  expect(changePins("A", [folder])).toBe(false);
  expect(warn).toHaveBeenCalledOnce();
});

test("sidebar shows tags by default and retains explicit choices independently", () => {
  const sections = () => JSON.parse(data.get("serpent.sidebar-sections.v1")!);
  toggleSidebarSection("smart");
  expect(sections()).toEqual({ tags: true, smart: true });
  toggleSidebarSection("tags");
  expect(sections()).toEqual({ tags: false, smart: true });
  toggleSidebarSection("smart");
  expect(sections()).toEqual({ tags: false, smart: false });
});
