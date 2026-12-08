import { useEffect, useRef, useState } from "react";

import type { SpriteSheetMetadata } from "../shared/asset-types";
import {
  computeSpriteFrameRect,
  spriteFrameIndexAtTime,
} from "./sprite-sheet-playback";

export interface SpritePreviewCanvasProps {
  alt: string;
  className?: string;
  src: string | null;
  sprite: SpriteSheetMetadata;
  /** When false, holds statically on frame 0 without scheduling animation ticks. */
  playing?: boolean;
}

/**
 * Renders an animated Sprite Sheet flipbook frame onto an HTML `<canvas>` using
 * requestAnimationFrame, sizing cleanly to the container and DPR.
 */
export function SpritePreviewCanvas({
  alt,
  className,
  src,
  sprite,
  playing = true,
}: SpritePreviewCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [trackedSrc, setTrackedSrc] = useState(src);

  if (trackedSrc !== src) {
    setTrackedSrc(src);
    setLoadedImage(null);
  }

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (!cancelled) setLoadedImage(img);
    };
    img.onerror = () => {
      if (!cancelled) setLoadedImage(null);
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loadedImage) return;
    const imgW = loadedImage.naturalWidth || loadedImage.width;
    const imgH = loadedImage.naturalHeight || loadedImage.height;
    if (imgW <= 0 || imgH <= 0) return;

    const paintFrame = (frameIndex: number) => {
      const rect = computeSpriteFrameRect(imgW, imgH, sprite, frameIndex);
      const clientW = canvas.clientWidth || rect.sw;
      const clientH = canvas.clientHeight || rect.sh;
      const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
      const targetW = Math.max(1, Math.round(clientW * dpr));
      const targetH = Math.max(1, Math.round(clientH * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, targetW, targetH);
      const scale = Math.min(targetW / rect.sw, targetH / rect.sh);
      const drawW = rect.sw * scale;
      const drawH = rect.sh * scale;
      const dx = (targetW - drawW) / 2;
      const dy = (targetH - drawH) / 2;
      ctx.drawImage(
        loadedImage,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        dx,
        dy,
        drawW,
        drawH,
      );
    };

    if (!playing || sprite.frameCount <= 1) {
      paintFrame(0);
      return;
    }

    let rafId = 0;
    let startMs = performance.now();
    let lastFrame = -1;
    const tick = (now: number) => {
      const idx = spriteFrameIndexAtTime(sprite, now - startMs);
      if (idx !== lastFrame) {
        lastFrame = idx;
        paintFrame(idx);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    paintFrame(0);
    lastFrame = 0;
    startMs = performance.now();
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [loadedImage, playing, sprite]);

  return (
    <canvas
      aria-label={alt}
      className={className ? `sprite-preview-canvas ${className}` : "sprite-preview-canvas"}
      ref={canvasRef}
    />
  );
}
