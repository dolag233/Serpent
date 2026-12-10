/**
 * Lightweight on-demand 3D model metadata reader for the Inspector.
 *
 * Reads triangles, vertices, materials, and textures directly from supported
 * 3D files (`.glb`, `.gltf`, `.stl`, `.obj` + companion `.mtl`) without
 * loading WebGL or blocking the renderer. Unknown fields stay undefined and
 * are omitted by the Inspector rather than invented.
 */

import { existsSync, fstatSync, openSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';

export interface ModelFileMetadata {
  readonly triangles?: number;
  readonly vertices?: number;
  readonly materials?: number;
  readonly textures?: number;
}

const MAX_TEXT_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_GLB_JSON_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_OBJ_MTL_FILES = 16;
const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION_2 = 2;
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"

interface GltfAccessor {
  count?: unknown;
}

interface GltfPrimitive {
  indices?: unknown;
  mode?: unknown;
  attributes?: Record<string, unknown>;
}

interface GltfMesh {
  primitives?: unknown;
}

interface GltfDocument {
  accessors?: unknown;
  meshes?: unknown;
  materials?: unknown;
  textures?: unknown;
  images?: unknown;
}

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const floored = Math.floor(value);
  return Number.isSafeInteger(floored) ? floored : null;
}

function trianglesFromModeAndCount(mode: number, count: number): number {
  // glTF primitive modes: 4 = TRIANGLES (default), 5 = TRIANGLE_STRIP, 6 = TRIANGLE_FAN.
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5 || mode === 6) return Math.max(0, count - 2);
  return 0;
}

export function extractGltfJsonMetadata(rawJson: string): ModelFileMetadata | null {
  let doc: GltfDocument;
  try {
    doc = JSON.parse(rawJson) as GltfDocument;
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object') return null;

  const accessors = Array.isArray(doc.accessors) ? (doc.accessors as GltfAccessor[]) : [];
  const meshes = Array.isArray(doc.meshes) ? (doc.meshes as GltfMesh[]) : [];

  let triangles = 0;
  let vertices = 0;
  let hasMeshStats = false;

  for (const mesh of meshes) {
    if (!mesh || !Array.isArray(mesh.primitives)) continue;
    for (const primitive of mesh.primitives as GltfPrimitive[]) {
      if (!primitive || typeof primitive !== 'object') continue;
      const mode = typeof primitive.mode === 'number' ? primitive.mode : 4;
      const positionIndex = asNonNegativeInt(primitive.attributes?.POSITION);
      const positionCount =
        positionIndex !== null ? asNonNegativeInt(accessors[positionIndex]?.count) : null;
      if (positionCount !== null) {
        vertices += positionCount;
        hasMeshStats = true;
      }

      const indicesIndex = asNonNegativeInt(primitive.indices);
      const indexCount =
        indicesIndex !== null ? asNonNegativeInt(accessors[indicesIndex]?.count) : null;
      if (indexCount !== null) {
        triangles += trianglesFromModeAndCount(mode, indexCount);
        hasMeshStats = true;
      } else if (positionCount !== null) {
        triangles += trianglesFromModeAndCount(mode, positionCount);
      }
    }
  }

  const materials = Array.isArray(doc.materials) ? doc.materials.length : 0;
  const textures = Array.isArray(doc.textures)
    ? doc.textures.length
    : Array.isArray(doc.images)
      ? doc.images.length
      : 0;

  const validMeshStats =
    hasMeshStats && Number.isSafeInteger(triangles) && Number.isSafeInteger(vertices);
  if (!validMeshStats && materials === 0 && textures === 0) {
    return null;
  }

  return {
    ...(validMeshStats ? { triangles, vertices } : {}),
    materials,
    textures,
  };
}

export function extractGlbMetadataFromBuffer(buffer: Buffer): ModelFileMetadata | null {
  if (buffer.byteLength < 20) return null;
  if (buffer.readUInt32LE(0) !== GLB_MAGIC || buffer.readUInt32LE(4) !== GLB_VERSION_2) {
    return null;
  }
  const chunkLength = buffer.readUInt32LE(12);
  const chunkType = buffer.readUInt32LE(16);
  if (chunkType !== GLB_CHUNK_JSON || chunkLength === 0 || chunkLength > MAX_GLB_JSON_CHUNK_BYTES) {
    return null;
  }
  if (20 + chunkLength > buffer.byteLength) return null;
  const jsonText = buffer.subarray(20, 20 + chunkLength).toString('utf-8');
  return extractGltfJsonMetadata(jsonText);
}

function readGlbFileMetadata(filePath: string): ModelFileMetadata | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const fileSize = fstatSync(fd).size;
    if (fileSize < 20) return null;
    const header = Buffer.alloc(20);
    const headerRead = readSync(fd, header, 0, 20, 0);
    if (headerRead < 20) return null;
    if (header.readUInt32LE(0) !== GLB_MAGIC || header.readUInt32LE(4) !== GLB_VERSION_2) {
      return null;
    }
    const chunkLength = header.readUInt32LE(12);
    const chunkType = header.readUInt32LE(16);
    if (
      chunkType !== GLB_CHUNK_JSON ||
      chunkLength === 0 ||
      chunkLength > MAX_GLB_JSON_CHUNK_BYTES ||
      20 + chunkLength > fileSize
    ) {
      return null;
    }
    const jsonBuf = Buffer.alloc(chunkLength);
    let offset = 0;
    while (offset < chunkLength) {
      const bytesRead = readSync(fd, jsonBuf, offset, chunkLength - offset, 20 + offset);
      if (bytesRead <= 0) return null;
      offset += bytesRead;
    }
    return extractGltfJsonMetadata(jsonBuf.toString('utf-8'));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

export function extractStlMetadataFromBuffer(buffer: Buffer): ModelFileMetadata | null {
  if (buffer.byteLength < 84) {
    const text = buffer.toString('utf-8');
    return extractAsciiStlMetadata(text);
  }
  const binaryTriCount = buffer.readUInt32LE(80);
  if (84 + binaryTriCount * 50 === buffer.byteLength) {
    return {
      triangles: binaryTriCount,
      vertices: binaryTriCount * 3,
    };
  }
  if (buffer.byteLength > MAX_TEXT_MODEL_BYTES) return null;
  return extractAsciiStlMetadata(buffer.toString('utf-8'));
}

function extractAsciiStlMetadata(text: string): ModelFileMetadata | null {
  const trimmedStart = text.trimStart();
  if (!trimmedStart.toLowerCase().startsWith('solid')) return null;
  const matches = text.match(/^\s*facet\s+normal\b/gim);
  if (!matches) return null;
  const triangles = matches.length;
  return {
    triangles,
    vertices: triangles * 3,
  };
}

function readStlFileMetadata(filePath: string): ModelFileMetadata | null {
  let fd: number | null = null;
  try {
    const fileSize = statSync(filePath).size;
    if (fileSize >= 84) {
      fd = openSync(filePath, 'r');
      const header = Buffer.alloc(84);
      const bytesRead = readSync(fd, header, 0, 84, 0);
      closeSync(fd);
      fd = null;
      if (bytesRead === 84) {
        const triCount = header.readUInt32LE(80);
        if (84 + triCount * 50 === fileSize) {
          return {
            triangles: triCount,
            vertices: triCount * 3,
          };
        }
      }
    }
    if (fileSize > MAX_TEXT_MODEL_BYTES) return null;
    return extractAsciiStlMetadata(readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

const MTL_TEXTURE_DIRECTIVES = new Set([
  'map_ka',
  'map_kd',
  'map_ks',
  'map_ns',
  'map_d',
  'map_bump',
  'bump',
  'disp',
  'decal',
  'refl',
  'norm',
  'map_pr',
  'map_pm',
  'map_ps',
  'map_ke',
]);

function countMtlMaterialsAndTextures(
  mtlContent: string,
  materials: Set<string>,
  textures: Set<string>,
): void {
  const lines = mtlContent.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const spaceIdx = line.search(/\s/);
    if (spaceIdx <= 0) continue;
    const keyword = line.slice(0, spaceIdx).toLowerCase();
    const rest = line.slice(spaceIdx + 1).trim();
    if (!rest) continue;
    if (keyword === 'newmtl') {
      materials.add(rest);
    } else if (MTL_TEXTURE_DIRECTIVES.has(keyword)) {
      // Texture path is the final token (after any optional -bm/-s/-o flags).
      const tokens = rest.split(/\s+/);
      const texToken = tokens[tokens.length - 1];
      if (texToken) textures.add(texToken);
    }
  }
}

export function extractObjMetadata(
  objContent: string,
  options?: { readonly readCompanionMtl?: (mtlName: string) => string | null },
): ModelFileMetadata | null {
  let vertices = 0;
  let triangles = 0;
  const usedMaterials = new Set<string>();
  const mtlFiles = new Set<string>();

  const lines = objContent.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ') || line.startsWith('v\t')) {
      vertices += 1;
    } else if (line.startsWith('f ') || line.startsWith('f\t')) {
      const tokens = line.slice(2).trim().split(/\s+/).filter(Boolean);
      if (tokens.length >= 3) {
        triangles += tokens.length - 2;
      }
    } else if (line.startsWith('usemtl ') || line.startsWith('usemtl\t')) {
      const name = line.slice(7).trim();
      if (name) usedMaterials.add(name);
    } else if (line.startsWith('mtllib ') || line.startsWith('mtllib\t')) {
      const mtlName = line.slice(7).trim();
      if (mtlName) mtlFiles.add(mtlName);
    }
  }

  const mtlMaterials = new Set<string>();
  const textures = new Set<string>();
  if (mtlFiles.size > 0 && options?.readCompanionMtl) {
    let readCount = 0;
    for (const mtlName of mtlFiles) {
      if (readCount >= MAX_OBJ_MTL_FILES) break;
      readCount += 1;
      const mtlContent = options.readCompanionMtl(mtlName);
      if (mtlContent) {
        countMtlMaterialsAndTextures(mtlContent, mtlMaterials, textures);
      }
    }
  }

  const materialCount = usedMaterials.size > 0 ? usedMaterials.size : mtlMaterials.size;
  if (vertices === 0 && triangles === 0 && materialCount === 0 && textures.size === 0) {
    return null;
  }

  return {
    triangles,
    vertices,
    ...(materialCount > 0 || mtlFiles.size > 0 ? { materials: materialCount } : {}),
    ...(textures.size > 0 || mtlFiles.size > 0 ? { textures: textures.size } : {}),
  };
}

function readObjFileMetadata(filePath: string): ModelFileMetadata | null {
  try {
    const size = statSync(filePath).size;
    if (size > MAX_TEXT_MODEL_BYTES) return null;
    const content = readFileSync(filePath, 'utf-8');
    const baseDir = dirname(filePath);
    return extractObjMetadata(content, {
      readCompanionMtl: (mtlName) => {
        const candidate = resolve(baseDir, mtlName);
        const rel = relative(baseDir, candidate);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
        if (!existsSync(candidate)) return null;
        try {
          if (statSync(candidate).size > 8 * 1024 * 1024) return null;
          return readFileSync(candidate, 'utf-8');
        } catch {
          return null;
        }
      },
    });
  } catch {
    return null;
  }
}

/**
 * Read 3D model technical metadata from disk. For `.fbx`, pass the cached
 * converted `model_glb` artifact path when available so stats match the
 * converted scene without invoking a full FBX conversion on Inspector click.
 */
export function readModelFileMetadata(
  assetPath: string,
  options?: { readonly convertedGlbPath?: string | null },
): ModelFileMetadata | null {
  const ext = extname(assetPath).toLowerCase();
  if (ext === '.glb') {
    return readGlbFileMetadata(assetPath);
  }
  if (ext === '.gltf') {
    try {
      if (statSync(assetPath).size > MAX_TEXT_MODEL_BYTES) return null;
      return extractGltfJsonMetadata(readFileSync(assetPath, 'utf-8'));
    } catch {
      return null;
    }
  }
  if (ext === '.stl') {
    return readStlFileMetadata(assetPath);
  }
  if (ext === '.obj') {
    return readObjFileMetadata(assetPath);
  }
  if (ext === '.fbx' && options?.convertedGlbPath) {
    return readGlbFileMetadata(options.convertedGlbPath);
  }
  return null;
}

export function modelMetadataToExtractedFields(metadata: ModelFileMetadata): {
  modelTriangles?: number;
  modelVertices?: number;
  modelMaterials?: number;
  modelTextures?: number;
} {
  return {
    ...(metadata.triangles !== undefined ? { modelTriangles: metadata.triangles } : {}),
    ...(metadata.vertices !== undefined ? { modelVertices: metadata.vertices } : {}),
    ...(metadata.materials !== undefined ? { modelMaterials: metadata.materials } : {}),
    ...(metadata.textures !== undefined ? { modelTextures: metadata.textures } : {}),
  };
}
