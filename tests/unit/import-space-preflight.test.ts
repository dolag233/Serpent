import { describe, expect, it } from "vitest";

import { preflightImportSpace } from "../../src/shared/import-space-preflight";

describe("preflightImportSpace", () => {
  it("allows the import when the selected files fit", () => {
    expect(preflightImportSpace([{ byteSize: 3 }, { byteSize: 5 }], 8)).toEqual({
      kind: "fits",
      requiredBytes: 8,
      availableBytes: 8,
    });
  });

  it("offers only the largest fitting prefix when space is short", () => {
    expect(
      preflightImportSpace(
        [{ byteSize: 3 }, { byteSize: 5 }, { byteSize: 2 }],
        7,
      ),
    ).toEqual({
      kind: "insufficient",
      requiredBytes: 10,
      availableBytes: 7,
      importFirstCount: 1,
    });
  });

  it("returns zero when the first file alone exceeds available space", () => {
    expect(preflightImportSpace([{ byteSize: 8 }, { byteSize: 1 }], 7)).toEqual({
      kind: "insufficient",
      requiredBytes: 9,
      availableBytes: 7,
      importFirstCount: 0,
    });
  });

  it("rejects values that cannot be measured reliably", () => {
    expect(() => preflightImportSpace([{ byteSize: -1 }], 1)).toThrow(RangeError);
    expect(() => preflightImportSpace([{ byteSize: 1 }], Number.POSITIVE_INFINITY)).toThrow(
      RangeError,
    );
    expect(() =>
      preflightImportSpace([{ byteSize: Number.MAX_SAFE_INTEGER }, { byteSize: 1 }], 1),
    ).toThrow(RangeError);
  });
});
