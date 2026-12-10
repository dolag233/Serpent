import { describe, expect, it } from "vitest";

import { freezeSelectedAssets } from "../../src/renderer/freeze-selected-assets";

const row = (assetId: string, rating: number) => ({ assetId, rating });

describe("freeze selected canvas assets (U-13)", () => {
  it("keeps selected cards visible in their old positions while using fresh rows", () => {
    const result = freezeSelectedAssets({
      previous: [row("a", 5), row("b", 4), row("c", 3)],
      latest: [row("b", 2), row("c", 3), row("a", 5)],
      selectedAssetIds: ["b"],
    });
    expect(result).toEqual([row("c", 3), row("b", 2), row("a", 5)]);
  });

  it("leaves the new query order untouched when nothing is selected", () => {
    expect(freezeSelectedAssets({
      previous: [row("a", 1)],
      latest: [row("b", 3), row("a", 1)],
      selectedAssetIds: [],
    })).toEqual([row("b", 3), row("a", 1)]);
  });
});
