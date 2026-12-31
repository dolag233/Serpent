import { useEffect, useLayoutEffect, useMemo } from "react";
import type { WorkspaceTabsState } from "./workspace-tabs";
import type { ViewerGpuImageStageController } from "./viewer-gpu-image-stage";
import { isDecodedImage } from "./viewer-mip-upgrade";

export interface TabImage {
  assetId: string;
  revisionId: string;
  source: string;
  image: HTMLImageElement;
  decoded: boolean;
  canvas: HTMLCanvasElement | null;
  gpu: ViewerGpuImageStageController | null;
}

function release(entry: TabImage) {
  entry.gpu?.destroy();
  entry.image.removeAttribute("src");
}

/** Only inactive, still-open image tabs own entries. A live viewer takes
 * exclusive ownership of its DOM bitmap and WebGL context until it leaves. */
export class ViewerTabImages {
  private readonly parked = new Map<string, TabImage>();
  private openIds: ReadonlySet<string> = new Set();
  private activatingId?: string;

  constructor(
    readonly libraryKey: string,
    private readonly maxEntries = 3,
    private readonly byteBudget = 1024 ** 3,
  ) {}

  take(assetId: string, revisionId: string, source: string): TabImage | undefined {
    const entry = this.parked.get(assetId);
    if (!entry) return;
    this.parked.delete(assetId);
    if (entry.revisionId === revisionId && entry.source === source &&
        entry.image.getAttribute("src") === source && isDecodedImage(entry.image)) {
      return entry;
    }
    release(entry);
  }

  park(entry: TabImage) {
    entry.gpu?.setCallbacks(null);
    // Promotion of the next preloaded image can unmount the old one well
    // after the tabs have changed. Never resurrect a closed view here.
    if (!this.openIds.has(entry.assetId) || !entry.decoded || !isDecodedImage(entry.image)) {
      release(entry);
      return;
    }
    this.remove(entry.assetId);
    this.parked.set(entry.assetId, entry);
    this.trim();
  }

  retainOnly(openIds: ReadonlySet<string>, activatingId?: string) {
    this.openIds = openIds;
    this.activatingId = activatingId;
    for (const id of this.parked.keys()) if (!openIds.has(id)) this.remove(id);
    this.trim();
  }

  private trim() {
    // The departing view parks during layout cleanup. Do not evict the
    // incoming view while requestPreview is still validating its URL.
    // Charge RGBA plus mipmapped textures. A single oversized original can
    // still survive a trip to the browser tab, but evicts all other images.
    let bytes = 0;
    let count = 0;
    for (const item of [...this.parked.values()].reverse()) {
      if (item.assetId === this.activatingId) continue;
      const pixels = item.image.naturalWidth * item.image.naturalHeight;
      bytes += pixels * (item.gpu ? 4 + 4 * 4 / 3 : 4);
      count++;
      if (count > this.maxEntries || (count > 1 && bytes > this.byteBudget)) this.remove(item.assetId);
    }
  }

  private remove(id: string) {
    const entry = this.parked.get(id);
    if (!entry) return;
    this.parked.delete(id);
    release(entry);
  }
}

export function useViewerTabImages(
  libraryKey: string, { tabs, activeTabId }: WorkspaceTabsState, previewId?: string,
) {
  const cache = useMemo(() => new ViewerTabImages(libraryKey), [libraryKey]);
  useLayoutEffect(() => {
    const openIds = new Set<string>();
    if (previewId) openIds.add(previewId);
    let activatingId = previewId;
    for (const tab of tabs) {
      if (tab.location.kind !== "preview") continue;
      openIds.add(tab.location.assetId);
      if (tab.id === activeTabId) activatingId = tab.location.assetId;
    }
    cache.retainOnly(openIds, activatingId);
  }, [activeTabId, cache, previewId, tabs]);
  useEffect(() => () => cache.retainOnly(new Set()), [cache]);
  return cache;
}
