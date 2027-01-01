// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { IDENTITY_VIEWER_DISPLAY_TRANSFORM } from "../../src/renderer/viewer-display-transform";
import { ViewerGpuImageStageController } from "../../src/renderer/viewer-gpu-image-stage";
import { type TabImage, ViewerTabImages } from "../../src/renderer/viewer-tab-images";

function decoded(assetId: string, size = 32): TabImage {
  const image = document.createElement("img");
  const source = `serpent://source/${assetId}`;
  image.setAttribute("src", source);
  Object.defineProperties(image, {
    complete: { value: true }, naturalWidth: { value: size }, naturalHeight: { value: size },
  });
  return { assetId, revisionId: "r1", source, image, decoded: true, canvas: null, gpu: null };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("viewer tab lifetime", () => {
  it("discards delayed cleanup after a tab navigates elsewhere or its library closes", () => {
    const cache = new ViewerTabImages("library");
    const original = decoded("original");
    cache.retainOnly(new Set(["original"]), "original");
    cache.retainOnly(new Set(["next"]), "next");
    cache.park(original);
    expect(original.image.hasAttribute("src")).toBe(false);
    const next = decoded("next");
    cache.retainOnly(new Set());
    cache.park(next);
    expect(next.image.hasAttribute("src")).toBe(false);
  });

  it("enforces the entry and byte limits on every park, protecting the incoming tab", () => {
    const cache = new ViewerTabImages("library", 2, 32 * 32 * 4 * 2);
    const open = new Set(["first", "second", "third", "huge", "latest"]);
    cache.retainOnly(open);
    const first = decoded("first");
    const second = decoded("second");
    const third = decoded("third");
    cache.park(first);
    cache.park(second);
    cache.park(third);
    expect(first.image.hasAttribute("src")).toBe(false);
    cache.retainOnly(open, "second");
    const huge = decoded("huge", 1024);
    cache.park(huge);
    expect(third.image.hasAttribute("src")).toBe(false);
    expect(cache.take("second", "r1", second.source)).toBe(second);
    expect(huge.image.hasAttribute("src")).toBe(true);
    cache.park(decoded("latest"));
    expect(huge.image.hasAttribute("src")).toBe(false);
  });

  it("reuses an in-flight upload on return and releases each unfinished texture on eviction", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const createTexture = vi.fn(() => ({}));
    const deleteTexture = vi.fn();
    const gl = {
      isContextLost: () => false, createTexture, deleteTexture, getExtension: () => null,
      clearColor: vi.fn(), clear: vi.fn(), activeTexture: vi.fn(), bindTexture: vi.fn(),
      pixelStorei: vi.fn(), texParameteri: vi.fn(), texImage2D: vi.fn(), generateMipmap: vi.fn(),
    };
    const canvas = document.createElement("canvas");
    const onActiveChange = vi.fn();
    const gpu = new ViewerGpuImageStageController(canvas, { onActiveChange });
    // Start with an initialized context so the probe only simulates tile uploads.
    Object.assign(gpu, { gl, scratchCanvas: {
      getContext: () => ({ clearRect: vi.fn(), drawImage: vi.fn() }),
    } });
    const item = { ...decoded("large", 9000), canvas, gpu };
    const transform = {
      viewportWidth: 800, viewportHeight: 600, scale: 1, panX: 0, panY: 0,
      displayTransform: IDENTITY_VIEWER_DISPLAY_TRANSFORM,
    };
    const cache = new ViewerTabImages("library");
    cache.retainOnly(new Set(["large"]));
    gpu.uploadImage(item.image, item.source, transform);
    frames[0]!(0);
    expect(createTexture).toHaveBeenCalledTimes(2);
    cache.park(item);
    expect(cache.take("large", "r1", item.source)).toBe(item);
    gpu.setCallbacks({ onActiveChange });
    gpu.uploadImage(item.image, item.source, transform);
    expect(cancel).not.toHaveBeenCalled();
    frames[1]!(1);
    expect(createTexture).toHaveBeenCalledTimes(4);
    cache.park(item);
    cache.retainOnly(new Set());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(deleteTexture.mock.calls.map(([texture]) => texture))
      .toEqual(createTexture.mock.results.map(result => result.value));
    frames[2]!(2);
    expect(deleteTexture).toHaveBeenCalledTimes(4);
    expect(createTexture).toHaveBeenCalledTimes(4);
  });
});
