import { describe, expect, it } from "vitest";

import {
  advanceCanvasTypeaheadInput,
  EMPTY_CANVAS_TYPEAHEAD,
  reduceCanvasTypeaheadKey,
  type CanvasTypeaheadChoice,
} from "../../src/renderer/canvas-prefix-typeahead";

const choices: CanvasTypeaheadChoice[] = [
  { assetId: "one", displayName: "chr_character_a.png" },
  { assetId: "two", displayName: "chr_character_b.png" },
  { assetId: "three", displayName: "env_tree.png" },
];

describe("canvas filename-prefix typeahead (U-11)", () => {
  it("matches incrementally without changing the ordered choice list", () => {
    const c = reduceCanvasTypeaheadKey(EMPTY_CANVAS_TYPEAHEAD, "c", choices, 100);
    const h = reduceCanvasTypeaheadKey(c.state, "h", choices, 200);
    const r = reduceCanvasTypeaheadKey(h.state, "r", choices, 300);
    expect(r.state).toMatchObject({ prefix: "chr", matchIndex: 0, matchCount: 2, matchedAssetId: "one" });
    expect(choices.map((choice) => choice.assetId)).toEqual(["one", "two", "three"]);
  });

  it("cycles repeated final-key presses through matching cards", () => {
    const first = reduceCanvasTypeaheadKey({ ...EMPTY_CANVAS_TYPEAHEAD, prefix: "chr", lastKey: "r", lastKeyAt: 300, matchIndex: 0 }, "r", choices, 400);
    expect(first.state).toMatchObject({ prefix: "chr", matchIndex: 1, matchedAssetId: "two" });
    const second = reduceCanvasTypeaheadKey(first.state, "r", choices, 500);
    expect(second.state).toMatchObject({ prefix: "chr", matchIndex: 0, matchedAssetId: "one" });
  });

  it("starts a fresh prefix after the buffer timeout and Escape clears it", () => {
    const expired = reduceCanvasTypeaheadKey(
      { ...EMPTY_CANVAS_TYPEAHEAD, prefix: "chr", lastKey: "r", lastKeyAt: 100 },
      "e",
      choices,
      1_101,
    );
    expect(expired.state.prefix).toBe("e");
    const cleared = reduceCanvasTypeaheadKey(expired.state, "Escape", choices, 1_200);
    expect(cleared).toEqual({ handled: true, state: EMPTY_CANVAS_TYPEAHEAD });
  });

  it("allows a space character in the prefix and ignores non-character keys", () => {
    expect(reduceCanvasTypeaheadKey(EMPTY_CANVAS_TYPEAHEAD, " ", choices, 1).handled).toBe(true);
    expect(reduceCanvasTypeaheadKey(EMPTY_CANVAS_TYPEAHEAD, "ArrowDown", choices, 1).handled).toBe(false);
  });

  it("retains a global cycle index while full-scope matches are loading", () => {
    const first = advanceCanvasTypeaheadInput(EMPTY_CANVAS_TYPEAHEAD, "c", 100);
    const resolved = { ...first.state, matchCount: 3, matchedAssetId: "one" };
    const cycled = advanceCanvasTypeaheadInput(resolved, "c", 200);
    expect(cycled.state).toMatchObject({ prefix: "c", matchIndex: 1, matchCount: 3 });
  });
});
