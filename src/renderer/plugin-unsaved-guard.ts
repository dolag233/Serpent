import { useSyncExternalStore } from 'react';

import type { PluginUiViewType } from '../shared/plugin-ui-protocol';

export interface DirtyPluginViewEntry {
  readonly key: string;
  readonly contributionId: string;
  readonly pluginInstanceId: string;
  readonly viewType: PluginUiViewType;
  readonly assetId?: string;
  readonly label: string;
  readonly requestSave: () => Promise<boolean>;
}

const dirtyViews = new Map<string, DirtyPluginViewEntry>();
const listeners = new Set<() => void>();
let snapshot: readonly DirtyPluginViewEntry[] = [];

function emit(): void {
  snapshot = [...dirtyViews.values()];
  for (const listener of listeners) {
    listener();
  }
}

export function setDirtyPluginView(entry: DirtyPluginViewEntry): void {
  dirtyViews.set(entry.key, entry);
  emit();
}

export function clearDirtyPluginView(key: string): void {
  if (!dirtyViews.has(key)) return;
  dirtyViews.delete(key);
  emit();
}

export function getDirtyPluginViews(): readonly DirtyPluginViewEntry[] {
  return snapshot;
}

export function subscribeDirtyPluginViews(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDirtyPluginViews(): readonly DirtyPluginViewEntry[] {
  return useSyncExternalStore(subscribeDirtyPluginViews, getDirtyPluginViews, getDirtyPluginViews);
}

export function findDirtyPluginView(filter?: {
  readonly contributionId?: string;
  readonly assetId?: string;
  readonly viewType?: PluginUiViewType;
}): DirtyPluginViewEntry | null {
  for (const entry of dirtyViews.values()) {
    if (filter?.contributionId !== undefined && entry.contributionId !== filter.contributionId) {
      continue;
    }
    if (filter?.assetId !== undefined && entry.assetId !== filter.assetId) {
      continue;
    }
    if (filter?.viewType !== undefined && entry.viewType !== filter.viewType) {
      continue;
    }
    return entry;
  }
  return null;
}
