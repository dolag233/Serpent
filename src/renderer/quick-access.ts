import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";

const target = z.object({
  kind: z.enum(["folder", "collection", "smart"]),
  id: z.string().min(1),
});
export type QuickTarget = z.infer<typeof target>;
export const quickKey = (item: QuickTarget) => item.kind + ":" + item.id;
const stateSchema = z.object({
  pins: z.array(target),
  visits: z.array(z.object({ id: z.string(), count: z.number().int().positive(), last: z.number() })),
  hidden: z.array(z.string()),
});
type State = z.infer<typeof stateSchema>;
const optionsSchema = z.object({ enabled: z.boolean(), frequent: z.boolean() });
const optionsKey = "serpent.quick-access.v1";
const libraryKey = (id: string) => optionsKey + ":" + id;
const changed = "serpent:quick-access";
function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function parse<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  try {
    return raw ? schema.parse(JSON.parse(raw)) : fallback;
  } catch {
    return fallback;
  }
}
const options = (raw: string | null) => parse(raw, optionsSchema, { enabled: true, frequent: true });
const state = (raw: string | null) =>
  parse<State>(raw, stateSchema, { pins: [], visits: [], hidden: [] });
function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changed, notify);
  };
}
function useStored<T>(key: string, decode: (raw: string | null) => T) {
  const raw = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  return useMemo(() => decode(raw), [raw, decode]);
}
const sidebarKey = "serpent.sidebar-sections.v1";
const sidebarSchema = z.object({ tags: z.boolean(), smart: z.boolean() });
const sidebar = (raw: string | null) => parse(raw, sidebarSchema, { tags: true, smart: false });
export const useSidebarSections = () => useStored(sidebarKey, sidebar);
export function toggleSidebarSection(key: "tags" | "smart") {
  const current = sidebar(read(sidebarKey));
  save(sidebarKey, { ...current, [key]: !current[key] });
}

export const useQuickOptions = () => useStored(optionsKey, options);
export const useQuickState = (id: string) => useStored(libraryKey(id), state);
export const quickSaveFailed = "serpent:quick-access-save-failed";
function save(key: string, value: unknown, automatic = false) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A failed usage statistic must never interrupt folder navigation.
    if (!automatic) window.dispatchEvent(new Event(quickSaveFailed));
    return false;
  }
  window.dispatchEvent(new Event(changed));
  return true;
}
export function toggleQuickOption(key: "enabled" | "frequent") {
  const current = options(read(optionsKey));
  save(optionsKey, { ...current, [key]: !current[key] });
}

export function recordFolderVisit(library: string, id: string) {
  const prefs = options(read(optionsKey));
  if (!prefs.enabled || !prefs.frequent) return;
  const key = libraryKey(library);
  const current = state(read(key));
  if (current.hidden.includes(id)) return;
  const count = (current.visits.find((v) => v.id === id)?.count ?? 0) + 1;
  const visits = [{ id, count, last: Date.now() }, ...current.visits.filter((v) => v.id !== id)];
  save(key, { ...current, visits: visits.slice(0, 100) }, true);
}

export function frequentFolders(current: State, available: (id: string) => boolean) {
  const skip = new Set([
    ...current.hidden,
    ...current.pins.filter((p) => p.kind === "folder").map((p) => p.id),
  ]);
  return current.visits
    .filter((v) => v.count >= 3 && !skip.has(v.id) && available(v.id))
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .slice(0, 5)
    .map((v) => ({ kind: "folder" as const, id: v.id }));
}

export function changePins(library: string, items: QuickTarget[], remove = false, before?: string) {
  const key = libraryKey(library);
  const current = state(read(key));
  const unique = new Map(items.map((item) => [quickKey(item), item]));
  if (before && unique.has(before)) return;
  const pins = current.pins.filter((item) => !unique.has(quickKey(item)));
  const hidden = new Set(current.hidden);
  for (const item of items) {
    if (item.kind !== "folder") continue;
    if (remove) hidden.add(item.id);
    else hidden.delete(item.id);
  }
  const index = pins.findIndex((item) => quickKey(item) === before);
  if (!remove) pins.splice(index < 0 ? pins.length : index, 0, ...unique.values());
  return save(key, { ...current, pins, hidden: [...hidden] });
}

export const quickDragType = "application/x-serpent-quick-access";
export function startQuickDrag(
  transfer: DataTransfer,
  library: string | undefined,
  items: QuickTarget[],
) {
  if (!library) return;
  transfer.setData(quickDragType, JSON.stringify({ library, items }));
}
export function readQuickDrag(transfer: DataTransfer, library: string) {
  const data = parse(
    transfer.getData(quickDragType),
    z.object({ library: z.string(), items: z.array(target) }),
    { library: "", items: [] },
  );
  return data.library === library ? data.items : [];
}
