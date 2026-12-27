import { useEffect, useState } from "react";

import { isGifDisplayName } from "./gif-player-controls";

const MAX_STATIC_GIF_CACHE_ENTRIES = 200;
const MAX_STATIC_GIF_LONG_EDGE_PX = 640;

const staticFrameCache = new Map<string, string>();
const inFlightFrames = new Map<string, Promise<string | null>>();

/**
 * Small GIFs (<= 2 MB, <= 2048 px) use the source-direct route (`serpent://source/...`)
 * rather than a static thumbnail artifact, so Chromium animates every visible card
 * simultaneously unless we extract a static first frame when `gifAutoPlay` is off.
 */
export function isSourceDirectGifCover(
  coverUrl: string | null | undefined,
  displayName: string,
): boolean {
  return Boolean(
    coverUrl &&
      coverUrl.startsWith("serpent://source/") &&
      isGifDisplayName(displayName),
  );
}

function getCachedStaticFrame(src: string): string | null {
  const existing = staticFrameCache.get(src);
  if (existing === undefined) return null;
  // Promote to most-recently-used.
  staticFrameCache.delete(src);
  staticFrameCache.set(src, existing);
  return existing;
}

function putCachedStaticFrame(src: string, blobUrl: string): void {
  const existing = staticFrameCache.get(src);
  if (existing !== undefined) {
    if (existing !== blobUrl) {
      URL.revokeObjectURL(existing);
    }
    staticFrameCache.delete(src);
  }
  staticFrameCache.set(src, blobUrl);
  while (staticFrameCache.size > MAX_STATIC_GIF_CACHE_ENTRIES) {
    const oldestKey = staticFrameCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = staticFrameCache.get(oldestKey);
    staticFrameCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

function encodeCanvasBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== "function") {
      resolve(null);
      return;
    }
    canvas.toBlob(
      (webpBlob) => {
        if (webpBlob) {
          resolve(webpBlob);
          return;
        }
        canvas.toBlob((pngBlob) => resolve(pngBlob), "image/png");
      },
      "image/webp",
      0.88,
    );
  });
}

function decodeGifFirstFrame(src: string): Promise<string | null> {
  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      img.src = "";
    };
    img.onload = () => {
      const naturalW = img.naturalWidth;
      const naturalH = img.naturalHeight;
      if (naturalW <= 0 || naturalH <= 0) {
        cleanup();
        resolve(null);
        return;
      }
      const scale = Math.min(
        1,
        MAX_STATIC_GIF_LONG_EDGE_PX / Math.max(naturalW, naturalH),
      );
      const width = Math.max(1, Math.round(naturalW * scale));
      const height = Math.max(1, Math.round(naturalH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        cleanup();
        canvas.width = 0;
        canvas.height = 0;
        resolve(null);
        return;
      }
      try {
        ctx.drawImage(img, 0, 0, width, height);
      } catch {
        cleanup();
        canvas.width = 0;
        canvas.height = 0;
        resolve(null);
        return;
      }
      cleanup();
      void encodeCanvasBlob(canvas).then((blob) => {
        canvas.width = 0;
        canvas.height = 0;
        if (!blob) {
          resolve(null);
          return;
        }
        resolve(URL.createObjectURL(blob));
      });
    };
    img.onerror = () => {
      cleanup();
      resolve(null);
    };
    img.src = src;
  });
}

export function requestStaticGifFrame(
  src: string,
  decoder: (url: string) => Promise<string | null> = decodeGifFirstFrame,
): Promise<string | null> {
  const cached = getCachedStaticFrame(src);
  if (cached) return Promise.resolve(cached);

  const pending = inFlightFrames.get(src);
  if (pending) return pending;

  const task = decoder(src)
    .then((blobUrl) => {
      inFlightFrames.delete(src);
      if (blobUrl) {
        putCachedStaticFrame(src, blobUrl);
      }
      return blobUrl;
    })
    .catch(() => {
      inFlightFrames.delete(src);
      return null;
    });
  inFlightFrames.set(src, task);
  return task;
}

/**
 * Returns a static first-frame URL when `freeze` is true for a source-direct GIF;
 * otherwise returns `coverUrl` untouched.
 */
export function useStaticGifCoverUrl(
  coverUrl: string | null,
  freeze: boolean,
): string | null {
  const cached = freeze && coverUrl ? getCachedStaticFrame(coverUrl) : null;
  const [resolved, setResolved] = useState<{
    src: string;
    url: string | null;
  } | null>(null);

  useEffect(() => {
    if (!freeze || !coverUrl) return;
    if (getCachedStaticFrame(coverUrl)) return;
    let cancelled = false;
    void requestStaticGifFrame(coverUrl).then((blobUrl) => {
      if (!cancelled) {
        setResolved({ src: coverUrl, url: blobUrl ?? coverUrl });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [coverUrl, freeze]);

  if (!freeze || !coverUrl) return coverUrl;
  if (cached) return cached;
  if (resolved && resolved.src === coverUrl) return resolved.url;
  return null;
}

export function clearStaticGifFrameCacheForTests(): void {
  for (const url of staticFrameCache.values()) {
    if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  }
  staticFrameCache.clear();
  inFlightFrames.clear();
}
