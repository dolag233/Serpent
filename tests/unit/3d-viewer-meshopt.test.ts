import { Mesh } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadModelScene } from '../../src/renderer/3d-viewer/loader-registry';

// Three XYZ positions [(0,0,0), (1,0,0), (0,1,0)] encoded with
// MeshoptEncoder.encodeGltfBuffer(bytes, 3, 12, 'ATTRIBUTES'). No raw fallback.
const encoded = 'oAAAATwAAAD//wE8AAAAfn0AAAEMAAAA/wEMAAAAfgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
const document = {
  asset: { version: '2.0' },
  extensionsUsed: ['EXT_meshopt_compression'],
  extensionsRequired: ['EXT_meshopt_compression'],
  buffers: [{ byteLength: 67 }, { byteLength: 36 }],
  bufferViews: [{
    buffer: 1, byteLength: 36, byteStride: 12,
    extensions: {
      EXT_meshopt_compression: {
        buffer: 0, byteLength: 67, byteStride: 12, count: 3, mode: 'ATTRIBUTES',
      },
    },
  }],
  accessors: [{
    bufferView: 0, componentType: 5126, count: 3, type: 'VEC3',
    min: [0, 0, 0], max: [1, 1, 0],
  }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  nodes: [{ mesh: 0 }],
  scenes: [{ nodes: [0] }],
};

function binaryModel(): string {
  const json = JSON.stringify(document);
  const jsonSize = Math.ceil(json.length / 4) * 4;
  const glb = Buffer.alloc(28 + jsonSize + 68);
  glb.write('glTF');
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonSize, 12);
  glb.write('JSON', 16);
  glb.write(json.padEnd(jsonSize), 20);
  glb.writeUInt32LE(68, 20 + jsonSize);
  glb.write('BIN', 24 + jsonSize);
  Buffer.from(encoded, 'base64').copy(glb, 28 + jsonSize);
  return 'data:model/gltf-binary;base64,' + glb.toString('base64');
}

describe('required Meshopt compression', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['glb', 'gltf'] as const)('decodes a %s triangle with the production loader', async (format) => {
    if (typeof ProgressEvent === 'undefined') vi.stubGlobal('ProgressEvent', class {});
    const model = await loadModelScene({
      format, libraryId: 'library', companionMap: new Map(),
      sourceUrl: format === 'glb' ? binaryModel() : 'serpent://source/library/asset',
      deps: {
        fetchText: async () => JSON.stringify({
          ...document,
          buffers: [{ byteLength: 67, uri: 'data:application/octet-stream;base64,' + encoded }, { byteLength: 36 }],
        }),
      },
    });
    const mesh = model.scene.children[0];
    expect(mesh).toBeInstanceOf(Mesh);
    expect(Array.from((mesh as Mesh).geometry.getAttribute('position').array))
      .toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });
});
