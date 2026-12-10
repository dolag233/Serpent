import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  extractGlbMetadataFromBuffer,
  extractGltfJsonMetadata,
  extractObjMetadata,
  extractStlMetadataFromBuffer,
  modelMetadataToExtractedFields,
  readModelFileMetadata,
} from "../../src/worker/model-file-metadata";
import { buildModelInspectorRows } from "../../src/renderer/model-inspector-rows";
import { extractedVideoMetadataSchema } from "../../src/shared/asset-types";

function makeGlbBuffer(jsonObj: unknown): Buffer {
  const jsonText = JSON.stringify(jsonObj);
  const rawJson = Buffer.from(jsonText, "utf-8");
  const padLen = (4 - (rawJson.byteLength % 4)) % 4;
  const paddedJson = Buffer.concat([rawJson, Buffer.alloc(padLen, 0x20)]);
  const totalLength = 12 + 8 + paddedJson.byteLength;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version 2
  header.writeUInt32LE(totalLength, 8);
  header.writeUInt32LE(paddedJson.byteLength, 12);
  header.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  return Buffer.concat([header, paddedJson]);
}

describe("model-file-metadata", () => {
  it("extracts triangles, vertices, materials, and textures from GLB and glTF JSON", () => {
    const gltfDoc = {
      asset: { version: "2.0" },
      accessors: [
        { count: 24, type: "VEC3" }, // POSITION
        { count: 36, type: "SCALAR" }, // INDICES (12 triangles)
        { count: 6, type: "VEC3" }, // non-indexed triangle strip (4 triangles)
      ],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 }, indices: 1, mode: 4 },
            { attributes: { POSITION: 2 }, mode: 5 },
          ],
        },
      ],
      materials: [{ name: "Metal" }, { name: "Glass" }],
      textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
    };

    const fromJson = extractGltfJsonMetadata(JSON.stringify(gltfDoc));
    expect(fromJson).toEqual({
      triangles: 16,
      vertices: 30,
      materials: 2,
      textures: 3,
    });

    const fromGlb = extractGlbMetadataFromBuffer(makeGlbBuffer(gltfDoc));
    expect(fromGlb).toEqual(fromJson);
  });

  it("extracts binary and ASCII STL triangles and vertices", () => {
    const triCount = 42;
    const binaryStl = Buffer.alloc(84 + triCount * 50);
    binaryStl.writeUInt32LE(triCount, 80);
    expect(extractStlMetadataFromBuffer(binaryStl)).toEqual({
      triangles: 42,
      vertices: 126,
    });

    const asciiStl = Buffer.from(
      [
        "solid cube",
        "  facet normal 0 0 1",
        "    outer loop",
        "      vertex 0 0 0",
        "      vertex 1 0 0",
        "      vertex 1 1 0",
        "    endloop",
        "  endfacet",
        "  facet normal 0 0 1",
        "    outer loop",
        "      vertex 0 0 0",
        "      vertex 1 1 0",
        "      vertex 0 1 0",
        "    endloop",
        "  endfacet",
        "endsolid cube",
      ].join("\n"),
      "utf-8",
    );
    expect(extractStlMetadataFromBuffer(asciiStl)).toEqual({
      triangles: 2,
      vertices: 6,
    });
  });

  it("extracts OBJ vertices, fan-triangulated faces, materials, and companion MTL textures", () => {
    const obj = [
      "mtllib prop.mtl",
      "v 0 0 0",
      "v 1 0 0",
      "v 1 1 0",
      "v 0 1 0",
      "usemtl Body",
      "f 1 2 3 4", // quad -> 2 triangles
      "usemtl Trim",
      "f 1 2 3", // tri -> 1 triangle
    ].join("\n");
    const mtl = [
      "newmtl Body",
      "map_Kd albedo.png",
      "map_Bump -bm 1.0 normal.png",
      "newmtl Trim",
      "map_Kd albedo.png", // duplicate texture should count once
      "map_Ks rough.png",
    ].join("\n");

    const parsed = extractObjMetadata(obj, {
      readCompanionMtl: (name) => (name === "prop.mtl" ? mtl : null),
    });
    expect(parsed).toEqual({
      triangles: 3,
      vertices: 4,
      materials: 2,
      textures: 3,
    });
  });

  it("formats available 3D metadata rows and omits missing fields", () => {
    const parsed = extractedVideoMetadataSchema.parse(
      modelMetadataToExtractedFields({
        triangles: 12480,
        vertices: 6420,
        materials: 3,
      }),
    );
    const rows = buildModelInspectorRows(parsed, {
      formatNumber: (v) => v.toLocaleString("en-US"),
    });
    expect(rows).toEqual([
      { key: "triangles", labelKey: "inspector.modelTriangles", value: "12,480" },
      { key: "vertices", labelKey: "inspector.modelVertices", value: "6,420" },
      { key: "materials", labelKey: "inspector.modelMaterials", value: "3" },
    ]);
  });

  it("rejects malformed GLB files claiming oversized chunkLength and unsafe glTF counts", () => {
    const dir = mkdtempSync(join(tmpdir(), "serpent-model-sec-"));
    try {
      // 20-byte GLB header claiming 32 MiB JSON chunk
      const badGlb = Buffer.alloc(20);
      badGlb.writeUInt32LE(0x46546c67, 0);
      badGlb.writeUInt32LE(2, 4);
      badGlb.writeUInt32LE(20, 8);
      badGlb.writeUInt32LE(32 * 1024 * 1024, 12);
      badGlb.writeUInt32LE(0x4e4f534a, 16);
      const glbPath = join(dir, "bad.glb");
      writeFileSync(glbPath, badGlb);
      expect(readModelFileMetadata(glbPath)).toBeNull();
      expect(extractGlbMetadataFromBuffer(badGlb)).toBeNull();

      // Non-safe integer accessor count in glTF JSON
      const unsafeGltf = JSON.stringify({
        accessors: [{ count: 1e30 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      });
      expect(extractGltfJsonMetadata(unsafeGltf)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("blocks OBJ companion MTL path traversal outside the model directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "serpent-obj-sec-"));
    try {
      const subDir = join(dir, "models");
      writeFileSync(join(dir, "secret.mtl"), "newmtl Secret\nmap_Kd secret.png\n");
      mkdirSync(subDir);
      const objPath = join(subDir, "mesh.obj");
      writeFileSync(objPath, "mtllib ../secret.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n");
      const meta = readModelFileMetadata(objPath);
      expect(meta).toEqual({
        triangles: 1,
        vertices: 3,
        materials: 0,
        textures: 0,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
