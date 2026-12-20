import { useEffect, useState, type RefObject } from "react";

import {
  readMediaImageData,
  resolveViewerChromeContrasts,
  type ViewerChromeContrastMap,
} from "./viewer-chrome-contrast";
import { LARGE_IMAGE_GPU_STAGE_MIN_PIXELS } from "./viewer-gpu-image-stage";

const DEFAULT_CONTRAST: ViewerChromeContrastMap = {
  prev: "on-dark",
  next: "on-dark",
};

function sampleMediaFromRoot(root: HTMLElement | null): {
  readonly imageData: ImageData | null;
  readonly isVideo: boolean;
  readonly stopStaticPolling: boolean;
} {
  if (!root) {
    return { imageData: null, isVideo: false, stopStaticPolling: false };
  }
  const video = root.querySelector("video");
  if (video) {
    const ready = video.readyState >= 2 && video.videoWidth > 0;
    return {
      imageData: ready ? readMediaImageData(video) : null,
      isVideo: true,
      stopStaticPolling: false,
    };
  }

  // Prefer the lightweight ~512px placeholder thumbnail over a 10000×8000+
  // full-resolution <img>: both share identical edge luminance, and sampling
  // the placeholder avoids downsampling an 80+ MP bitmap for a 64px probe.
  const placeholder = root.querySelector<HTMLImageElement>(
    "img.preview-image-placeholder",
  );
  if (placeholder && placeholder.complete && placeholder.naturalWidth > 0) {
    const sampled = readMediaImageData(placeholder);
    if (sampled) {
      return { imageData: sampled, isVideo: false, stopStaticPolling: true };
    }
  }

  let sawDecodedLargeImage = false;
  const images = root.querySelectorAll("img");
  for (const image of images) {
    if (image === placeholder || !image.complete || image.naturalWidth <= 0) {
      continue;
    }
    if (
      image.naturalWidth * image.naturalHeight >=
      LARGE_IMAGE_GPU_STAGE_MIN_PIXELS
    ) {
      // Never pull an 8+ MP / 80+ MP full bitmap onto a 2D readback canvas
      // merely to tint prev/next arrows.
      sawDecodedLargeImage = true;
      continue;
    }
    const sampled = readMediaImageData(image);
    if (sampled) {
      return { imageData: sampled, isVideo: false, stopStaticPolling: true };
    }
  }

  return {
    imageData: null,
    isVideo: false,
    stopStaticPolling: sawDecodedLargeImage,
  };
}

/**
 * Sample the viewer stage media near the <prev/next> affordances and refresh
 * when the asset surface changes (and lightly while video plays).
 */
export function useViewerChromeContrast(
  containerRef: RefObject<HTMLElement | null>,
  refreshKey: string,
): ViewerChromeContrastMap {
  const [contrasts, setContrasts] =
    useState<ViewerChromeContrastMap>(DEFAULT_CONTRAST);

  useEffect(() => {
    let cancelled = false;
    let raf = 0;
    let intervalId = 0;
    let stopSoon = 0;
    let staticImageSampled = false;

    const clearPolling = () => {
      if (intervalId) {
        window.clearInterval(intervalId);
        intervalId = 0;
      }
      if (stopSoon) {
        window.clearTimeout(stopSoon);
        stopSoon = 0;
      }
    };

    const sample = () => {
      if (cancelled) return;
      if (staticImageSampled) {
        clearPolling();
        return;
      }
      const { imageData, isVideo, stopStaticPolling } = sampleMediaFromRoot(
        containerRef.current,
      );
      if (!isVideo && stopStaticPolling) {
        staticImageSampled = true;
        clearPolling();
      }
      const next = resolveViewerChromeContrasts(imageData);
      setContrasts((current) =>
        current.prev === next.prev && current.next === next.next
          ? current
          : next,
      );
    };

    const schedule = () => {
      if (!cancelled) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(sample);
      }
    };

    schedule();
    // Video frames / late image decode: poll briefly until a static image is
    // sampled once or the 4s initial video window finishes.
    intervalId = window.setInterval(schedule, 700);
    stopSoon = window.setTimeout(clearPolling, 4_000);

    const root = containerRef.current;
    const onMediaEvent = () => {
      if (!staticImageSampled) schedule();
    };
    root?.addEventListener("load", onMediaEvent, true);
    root?.addEventListener("loadeddata", schedule, true);
    root?.addEventListener("seeked", schedule, true);

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      clearPolling();
      root?.removeEventListener("load", onMediaEvent, true);
      root?.removeEventListener("loadeddata", schedule, true);
      root?.removeEventListener("seeked", schedule, true);
    };
  }, [containerRef, refreshKey]);

  return contrasts;
}
