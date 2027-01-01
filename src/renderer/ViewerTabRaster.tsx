import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import type { ViewerGpuImageStageController } from "./viewer-gpu-image-stage";
import type { TabImage, ViewerTabImages } from "./viewer-tab-images";

export interface ImageTabTarget {
  cache: ViewerTabImages;
  assetId: string;
  revisionId: string;
}

/** React owns the host. Only the two media nodes move between hosts, so an
 * inactive tab has no viewer effects, event handlers, or accessible controls. */
export function ViewerTabRaster({
  target: { cache, assetId, revisionId }, src, crossOrigin, alt, style,
  upgraded, decoded, gpuActive, useGpu, onLoad, onError,
  rasterRef, imageRef, fullImageRef, gpuCanvasRef, gpuControllerRef,
}: {
  target: ImageTabTarget;
  src: string;
  crossOrigin?: string;
  alt: string;
  style?: CSSProperties;
  upgraded: boolean;
  decoded: boolean;
  gpuActive: boolean;
  useGpu: boolean;
  onLoad: (image: HTMLImageElement, source: string) => void;
  onError: () => void;
  rasterRef: RefObject<TabImage | null>;
  imageRef: RefObject<HTMLImageElement | null>;
  fullImageRef: RefObject<HTMLImageElement | null>;
  gpuCanvasRef: RefObject<HTMLCanvasElement | null>;
  gpuControllerRef: RefObject<ViewerGpuImageStageController | null>;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const handlers = useRef({ onLoad, onError });
  useLayoutEffect(() => { handlers.current = { onLoad, onError }; }, [onLoad, onError]);

  useLayoutEffect(() => {
    const node = host.current!;
    const item: TabImage = cache.take(assetId, revisionId, src) ?? {
      assetId, revisionId, source: src, decoded: false,
      image: document.createElement("img"), canvas: null, gpu: null,
    };
    rasterRef.current = item;
    const image = item.image;
    fullImageRef.current = image;
    node.append(image);
    if (!item.decoded) {
      image.draggable = false;
      image.decoding = "async";
      if (crossOrigin) image.crossOrigin = crossOrigin;
      image.onload = () => handlers.current.onLoad(image, src);
      image.onerror = () => handlers.current.onError();
      image.src = src;
    }
    return () => {
      image.onload = image.onerror = null;
      image.remove();
      item.canvas?.remove();
      if (imageRef.current === image) imageRef.current = null;
      if (fullImageRef.current === image) fullImageRef.current = null;
      if (gpuCanvasRef.current === item.canvas) gpuCanvasRef.current = null;
      if (gpuControllerRef.current === item.gpu) gpuControllerRef.current = null;
      rasterRef.current = null;
      cache.park(item);
    };
  }, [assetId, cache, crossOrigin, rasterRef, fullImageRef, gpuCanvasRef, gpuControllerRef, imageRef, revisionId, src]);

  useLayoutEffect(() => {
    const item = rasterRef.current!;
    const image = item.image;
    const hidden = upgraded && !decoded;
    if (!hidden) imageRef.current = image;
    image.className = "preview-image" +
      (upgraded ? " preview-image-full" + (hidden ? " is-hidden" : " is-visible") : "") +
      (gpuActive ? " is-gpu-backed" : "");
    image.alt = hidden ? "" : alt;
    if (hidden) image.setAttribute("aria-hidden", "true");
    else image.removeAttribute("aria-hidden");
    // Apply exactly the same fit/pan style as the transient media layers.
    const length = (value: CSSProperties["width"]) => typeof value === "number" ? `${value}px` : value ?? "";
    image.style.width = length(style?.width);
    image.style.height = length(style?.height);
    image.style.maxWidth = length(style?.maxWidth);
    image.style.maxHeight = length(style?.maxHeight);
    image.style.objectFit = style?.objectFit ?? "";
    image.style.transform = style?.transform ?? "";
    image.style.transformOrigin = String(style?.transformOrigin ?? "");
    if (useGpu) {
      const canvas = item.canvas ??= document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.className = "preview-image-gpu-stage" + (gpuActive ? " is-active" : "");
      if (canvas.parentNode !== host.current) host.current!.append(canvas);
      gpuCanvasRef.current = canvas;
    }
  });

  return <span style={{ display: "contents" }} ref={host} />;
}
