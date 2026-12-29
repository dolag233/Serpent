import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearStaticGifFrameCacheForTests,
  isSourceDirectGifCover,
  requestStaticGifFrame,
} from "../../src/renderer/gif-static-frame-cache";

describe("gif-static-frame-cache", () => {
  afterEach(() => {
    clearStaticGifFrameCacheForTests();
  });

  it("identifies only source-direct GIF cover URLs", () => {
    expect(
      isSourceDirectGifCover("serpent://source/lib-1/asset-1?revision=rev-1", "anim.gif"),
    ).toBe(true);
    expect(
      isSourceDirectGifCover("serpent://source/lib-1/asset-1?revision=rev-1", "ANIM.GIF"),
    ).toBe(true);
    expect(
      isSourceDirectGifCover("serpent://preview/lib-1/thumb-1", "anim.gif"),
    ).toBe(false);
    expect(
      isSourceDirectGifCover("serpent://source/lib-1/asset-1?revision=rev-1", "photo.png"),
    ).toBe(false);
    expect(isSourceDirectGifCover(null, "anim.gif")).toBe(false);
  });

  it("deduplicates concurrent decodes and caches resolved static frame URLs", async () => {
    const decoder = vi.fn(async (url: string) => `blob:static/${encodeURIComponent(url)}`);
    const src = "serpent://source/lib-1/gif-1?revision=r1";

    const [first, second] = await Promise.all([
      requestStaticGifFrame(src, decoder),
      requestStaticGifFrame(src, decoder),
    ]);
    expect(first).toBe(`blob:static/${encodeURIComponent(src)}`);
    expect(second).toBe(first);
    expect(decoder).toHaveBeenCalledTimes(1);

    const third = await requestStaticGifFrame(src, decoder);
    expect(third).toBe(first);
    expect(decoder).toHaveBeenCalledTimes(1);
  });

  it("does not cache null fallback results so later retries can succeed", async () => {
    const decoder = vi
      .fn<(url: string) => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("blob:static/recovered");
    const src = "serpent://source/lib-1/gif-2?revision=r1";

    expect(await requestStaticGifFrame(src, decoder)).toBeNull();
    expect(await requestStaticGifFrame(src, decoder)).toBe("blob:static/recovered");
    expect(decoder).toHaveBeenCalledTimes(2);
  });
});
