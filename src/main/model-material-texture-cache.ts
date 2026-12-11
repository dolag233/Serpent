import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  MODEL_TEXTURE_SLOTS,
  type ResolvedModelMaterialSlot,
  type ResolvedModelMaterialsConfig,
} from '../shared/model-materials';

const tokenToPath = new Map<string, string>();
const pathToToken = new Map<string, string>();

export function registerModelTexturePath(absolutePath: string): {
  token: string;
  url: string;
  displayName: string;
} {
  const normalized = path.resolve(absolutePath);
  let token = pathToToken.get(normalized);
  if (!token) {
    token = randomUUID();
    pathToToken.set(normalized, token);
    tokenToPath.set(token, normalized);
  }
  return {
    token,
    url: `serpent://model-texture/${encodeURIComponent(token)}`,
    displayName: path.basename(normalized) || normalized,
  };
}

export function resolveModelTexturePath(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  return tokenToPath.get(trimmed) ?? null;
}

/**
 * Replace any internal `externalPath` fields returned by the Worker with
 * opaque `serpent://model-texture/<token>` URLs so neither the interactive
 * Renderer nor the offscreen thumbnail page ever observes host file paths.
 */
export function sanitizeResolvedModelMaterialsForRenderer(
  config: ResolvedModelMaterialsConfig,
): ResolvedModelMaterialsConfig {
  const sanitizedMaterials: Record<string, ResolvedModelMaterialSlot> = {};
  for (const [materialName, slot] of Object.entries(config.materials)) {
    const nextTextures: ResolvedModelMaterialSlot['textures'] = {};
    for (const slotKey of MODEL_TEXTURE_SLOTS) {
      const tex = slot.textures[slotKey];
      if (!tex) continue;
      if (tex.kind === 'external') {
        if (!tex.missing && tex.externalPath) {
          const registered = registerModelTexturePath(tex.externalPath);
          nextTextures[slotKey] = {
            kind: 'external',
            url: registered.url,
            displayName: tex.displayName,
            missing: false,
          };
        } else {
          nextTextures[slotKey] = {
            kind: 'external',
            ...(tex.url ? { url: tex.url } : {}),
            displayName: tex.displayName,
            missing: tex.missing,
          };
        }
      } else {
        nextTextures[slotKey] = { ...tex };
      }
    }
    sanitizedMaterials[materialName] = {
      workflow: slot.workflow,
      textures: nextTextures,
      ...(slot.metalness !== undefined ? { metalness: slot.metalness } : {}),
      ...(slot.roughness !== undefined ? { roughness: slot.roughness } : {}),
      ...(slot.glossiness !== undefined ? { glossiness: slot.glossiness } : {}),
    };
  }
  return {
    version: 1,
    materials: sanitizedMaterials,
  };
}
