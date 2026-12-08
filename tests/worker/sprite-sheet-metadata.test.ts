import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { LibraryService } from "../../src/worker/library-service";

const services: LibraryService[] = [];
const temporaryRoots: string[] = [];
const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe("sprite sheet metadata persistence", () => {
  it("persists spriteSheet via setAssetMetadata, exposes it on summaries/metadata/search, and clears cleanly", () => {
    const root = mkdtempSync(path.join(tmpdir(), "serpent-sprite-sheet-test-"));
    temporaryRoots.push(root);
    const sourcePath = path.join(root, "walk_cycle.png");
    writeFileSync(sourcePath, VALID_1X1_PNG);

    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: "Sprite metadata library",
      selectedParentPath: root,
    });
    const imported = service.prepareOrExecuteImport({
      libraryId: library.libraryId,
      sourceKind: "files",
      sourcePaths: [sourcePath],
    });
    if (!("assets" in imported) || imported.assets.length !== 1) {
      throw new Error("Expected one imported asset.");
    }

    const asset = imported.assets[0]!;
    expect(asset.spriteSheet).toBeNull();

    const beforeMeta = service.getAssetMetadata({
      libraryId: library.libraryId,
      assetId: asset.assetId,
    });
    expect(beforeMeta.spriteSheet).toBeNull();

    const spriteConfig = { rows: 6, cols: 4, frameCount: 22, fps: 12 };
    const updated = service.setAssetMetadata({
      libraryId: library.libraryId,
      assetId: asset.assetId,
      expectedVersion: beforeMeta.entityVersion,
      spriteSheet: spriteConfig,
    });
    expect(updated.spriteSheet).toEqual(spriteConfig);

    const fetched = service.getAssetMetadata({
      libraryId: library.libraryId,
      assetId: asset.assetId,
    });
    expect(fetched.spriteSheet).toEqual(spriteConfig);

    const listed = service.listAssets({
      libraryId: library.libraryId,
      recursive: false,
    });
    expect(listed[0]?.spriteSheet).toEqual(spriteConfig);

    const searched = service.searchAssets({
      libraryId: library.libraryId,
      query: {
        clauses: [{ field: null, values: ["walk_cycle"], exclude: false }],
      },
    });
    expect(searched.items[0]?.spriteSheet).toEqual(spriteConfig);

    const cleared = service.setAssetMetadata({
      libraryId: library.libraryId,
      assetId: asset.assetId,
      expectedVersion: updated.entityVersion,
      spriteSheet: null,
    });
    expect(cleared.spriteSheet).toBeNull();
    expect(
      service.listAssets({ libraryId: library.libraryId, recursive: false })[0]?.spriteSheet,
    ).toBeNull();
  });

  it("rejects invalid spriteSheet where frameCount exceeds rows * cols", () => {
    const root = mkdtempSync(path.join(tmpdir(), "serpent-sprite-invalid-test-"));
    temporaryRoots.push(root);
    const sourcePath = path.join(root, "sheet.png");
    writeFileSync(sourcePath, VALID_1X1_PNG);

    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: "Invalid sprite test",
      selectedParentPath: root,
    });
    const imported = service.prepareOrExecuteImport({
      libraryId: library.libraryId,
      sourceKind: "files",
      sourcePaths: [sourcePath],
    });
    if (!("assets" in imported) || imported.assets.length !== 1) {
      throw new Error("Expected one imported asset.");
    }

    const asset = imported.assets[0]!;
    const before = service.getAssetMetadata({
      libraryId: library.libraryId,
      assetId: asset.assetId,
    });
    expect(() =>
      service.setAssetMetadata({
        libraryId: library.libraryId,
        assetId: asset.assetId,
        expectedVersion: before.entityVersion,
        spriteSheet: { rows: 2, cols: 2, frameCount: 5, fps: 12 },
      }),
    ).toThrow();
  });

  it("filters sprite-marked assets via format=sprite token (include and exclude)", () => {
    const root = mkdtempSync(path.join(tmpdir(), "serpent-sprite-filter-test-"));
    temporaryRoots.push(root);
    const spriteSource = path.join(root, "sheet.png");
    const stillSource = path.join(root, "still.png");
    writeFileSync(spriteSource, VALID_1X1_PNG);
    writeFileSync(stillSource, Buffer.concat([VALID_1X1_PNG, Buffer.from([0])]));

    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: "Sprite format filter test",
      selectedParentPath: root,
    });
    const imported = service.prepareOrExecuteImport({
      libraryId: library.libraryId,
      sourceKind: "files",
      sourcePaths: [spriteSource, stillSource],
    });
    if (!("assets" in imported) || imported.assets.length !== 2) {
      throw new Error("Expected two imported assets.");
    }

    const spriteAsset = imported.assets.find((item) =>
      item.relativeFilePath.endsWith("sheet.png"),
    )!;
    const stillAsset = imported.assets.find((item) =>
      item.relativeFilePath.endsWith("still.png"),
    )!;
    const meta = service.getAssetMetadata({
      libraryId: library.libraryId,
      assetId: spriteAsset.assetId,
    });
    service.setAssetMetadata({
      libraryId: library.libraryId,
      assetId: spriteAsset.assetId,
      expectedVersion: meta.entityVersion,
      spriteSheet: { rows: 2, cols: 2, frameCount: 4, fps: 12 },
    });

    const included = service.searchAssets({
      libraryId: library.libraryId,
      filters: [{ field: "format", values: ["sprite"], exclude: false }],
    });
    expect(included.items.map((item) => item.assetId)).toEqual([spriteAsset.assetId]);

    const excluded = service.searchAssets({
      libraryId: library.libraryId,
      filters: [{ field: "format", values: ["sprite"], exclude: true }],
    });
    expect(excluded.items.map((item) => item.assetId)).toEqual([stillAsset.assetId]);
  });
});
