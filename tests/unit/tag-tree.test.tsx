import { tagReparentMoves, planTagBranches } from "../../src/shared/tag-branches";
import { describe, expect, it } from "vitest";
import { tagRows } from "../../src/renderer/tag-tree";

describe("tag paths", () => {
  const tags = ["城市/上海", "城市", "旅行/上海", "风景", "旧//名"].map(name => ({ name }));
  it("groups full names without creating selectable ancestors or merging identical leaves", () => {
    const { rows, values } = tagRows(tags, new Set(), true);
    expect(rows?.map(row => row.path)).toEqual(["城市", "城市/上海", "旅行", "旅行/上海", "风景", "旧//名"]);
    expect(values).toEqual([tags[1], tags[0], ...tags.slice(2)]);
  });
  it("keeps folded descendants out of keyboard navigation but searchable", () => {
    const folded = new Set(["城市", "旅行"]);
    expect(tagRows(tags, folded, true).values).toEqual([tags[1], ...tags.slice(3)]);
    expect(tagRows(tags, folded, false).values).toEqual(tags);
  });
});

it("orders sibling branches by their own totals, independent of the first matching leaf", () => {
  const tags = ["B/1", "A/1", "A/2", "A"].map(name => ({ name }));
  const totals = new Map([["A", 5], ["B", 3], ["A/1", 1], ["A/2", 4]]);
  const { rows } = tagRows(tags, new Set(), true, (a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  expect(rows?.map(row => row.path)).toEqual(["A", "A/2", "A/1", "B", "B/1"]);
});

describe("moving tag branches", () => {
  it("moves selected roots once and preserves unrelated names and IDs", () => {
    const moves = tagReparentMoves(["City", "City/Day", "Nature"], "Reference");
    const tags = ["City/Day", "City/Day/Fog", "Cityscape", "Nature"].map(name => ({ name, tagId: name }));
    expect(planTagBranches(tags, moves)).toEqual([
      { tagId: "City/Day", name: "Reference/City/Day" },
      { tagId: "City/Day/Fog", name: "Reference/City/Day/Fog" },
      { tagId: "Nature", name: "Reference/Nature" },
    ]);
    expect(tagReparentMoves(["Reference/City"], "")).toEqual([{ from: "Reference/City", to: "City" }]);
  });
  it("rejects cycles, no-ops, overlong descendants and virtual parent collisions", () => {
    expect(tagReparentMoves(["A"], "A/B")).toEqual([]);
    expect(tagReparentMoves(["A/B"], "A")).toEqual([]);
    const tags = ["A/B", "C/b/D", "B"].map(name => ({ name, tagId: name }));
    expect(planTagBranches(tags, tagReparentMoves(["A/B"], "C"))).toBeNull();
    expect(planTagBranches(tags, tagReparentMoves(["A/B", "B"], "D"))).toBeNull();
    expect(planTagBranches(tags, tagReparentMoves(["A"], "X".repeat(253)))).toBeNull();
  });
});
