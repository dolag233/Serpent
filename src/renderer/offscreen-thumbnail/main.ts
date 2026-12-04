/**
 * Offscreen thumbnail page entry (slice E, Serpent-hnmg).
 *
 * This page is loaded ONLY inside the hidden offscreen BrowserWindow owned by
 * Main (`src/main/offscreen-thumbnail-renderer.ts`). It receives one render
 * job at a time over the dedicated preload bridge, renders a single frame via
 * the shared 3d-viewer core, and posts the PNG back. It never mounts the main
 * React app, never opens windows, and exposes no path/SQL capability.
 *
 * Renderer lifecycle: ONE WebGLRenderer (created with preserveDrawingBuffer so
 * the frame survives for readback/toDataURL) is reused across jobs; scene,
 * camera and environment are created and disposed per job by
 * `renderModelThumbnailFrame`. A GPU context loss tears the renderer down and
 * reports MODEL_CONTEXT_LOST — the next job recreates it.
 */

import { PMREMGenerator, WebGLRenderer } from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

import type { ModelThumbnailRenderRequest } from '../../shared/model-thumbnail-protocol';
import { buildEnvironment, type EnvironmentHandle } from '../3d-viewer/environment';
import { renderModelThumbnailFrame } from './page-renderer';

/** Bridge exposed by `src/preload/offscreen.ts`. */
interface OffscreenThumbnailBridge {
  onRender(listener: (job: ModelThumbnailRenderRequest) => void): () => void;
  sendFrame(payload: unknown): void;
}

declare global {
  interface Window {
    offscreenThumbnail?: OffscreenThumbnailBridge;
    __serpentOffscreenThumbnailDebug?: {
      requestId: string | null;
      stage: string;
    };
  }
}

let renderer: WebGLRenderer | null = null;
let cachedPmrem: PMREMGenerator | null = null;
const cachedEnvironments = new Map<string, EnvironmentHandle>();
const pendingEnvironments = new Map<string, Promise<EnvironmentHandle>>();
let activeJobId: string | null = null;
window.__serpentOffscreenThumbnailDebug = { requestId: null, stage: 'booting' };

function clearEnvironmentCache(): void {
  for (const handle of cachedEnvironments.values()) {
    handle.dispose();
  }
  cachedEnvironments.clear();
  pendingEnvironments.clear();
  cachedPmrem?.dispose();
  cachedPmrem = null;
}

function resolveCachedEnvironment(
  pageRenderer: WebGLRenderer,
  presetId: string,
  url: string,
): Promise<{ handle: EnvironmentHandle; owned: boolean }> {
  const existing = cachedEnvironments.get(presetId);
  if (existing) {
    return Promise.resolve({ handle: existing, owned: false });
  }
  let inflight = pendingEnvironments.get(presetId);
  if (!inflight) {
    inflight = new HDRLoader()
      .loadAsync(url)
      .then((hdrTexture) => {
        if (renderer !== pageRenderer) {
          hdrTexture.dispose();
          throw new Error('Offscreen WebGL renderer reset during HDRI load.');
        }
        const pmrem = cachedPmrem ?? (cachedPmrem = new PMREMGenerator(pageRenderer));
        const handle = buildEnvironment({ hdrTexture, pmrem, renderer: pageRenderer });
        cachedEnvironments.set(presetId, handle);
        return handle;
      })
      .finally(() => {
        if (pendingEnvironments.get(presetId) === inflight) {
          pendingEnvironments.delete(presetId);
        }
      });
    pendingEnvironments.set(presetId, inflight);
  }
  return inflight.then((handle) => ({ handle, owned: false }));
}

function ensureRenderer(): WebGLRenderer {
  if (renderer && !renderer.domElement.isConnected) {
    clearEnvironmentCache();
    renderer.dispose();
    renderer = null;
  }
  if (!renderer) {
    renderer = new WebGLRenderer({
      antialias: true,
      // The frame must survive past the render call for toDataURL readback;
      // this is a per-job single frame, so the memory cost is bounded.
      preserveDrawingBuffer: true,
      alpha: false,
    });
    renderer.setPixelRatio(1);
    const canvas = renderer.domElement;
    canvas.style.position = 'fixed';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    document.body.appendChild(canvas);
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      clearEnvironmentCache();
      renderer?.dispose();
      renderer = null;
      const jobId = activeJobId;
      activeJobId = null;
      if (jobId) {
        window.offscreenThumbnail?.sendFrame({
          requestId: jobId,
          status: 'failed',
          errorCode: 'MODEL_CONTEXT_LOST',
        });
      }
    });
  }
  return renderer;
}

const bridge = window.offscreenThumbnail;
window.__serpentOffscreenThumbnailDebug.stage = 'bridge-ready';
console.log('offscreen-thumbnail.page-start', { hasBridge: Boolean(bridge) });
if (!bridge) {
  // Loaded outside the offscreen host (e.g. someone opens the page in a
  // regular browser tab) — fail loudly instead of pretending to render.
  throw new Error('Offscreen thumbnail page requires the offscreenThumbnail preload bridge.');
}

bridge.onRender((job) => {
  window.__serpentOffscreenThumbnailDebug = {
    requestId: job.requestId,
    stage: 'render-received',
  };
  console.log('offscreen-thumbnail.render-received', { requestId: job.requestId });
  activeJobId = job.requestId;
  let pageRenderer: WebGLRenderer;
  try {
    pageRenderer = ensureRenderer();
  } catch (error) {
    // WebGL creation happens before the frame pipeline can return a typed
    // result. Report it explicitly so the card shows the actual rendering
    // capability failure instead of a generic model failure.
    window.__serpentOffscreenThumbnailDebug = {
      requestId: job.requestId,
      stage: 'outcome:webgl-unavailable',
    };
    if (activeJobId === job.requestId) activeJobId = null;
    console.error('offscreen-thumbnail.webgl-unavailable', error);
    bridge.sendFrame({
      requestId: job.requestId,
      status: 'failed',
      errorCode: 'MODEL_WEBGL_UNAVAILABLE',
      reason: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  void renderModelThumbnailFrame(job, {
    renderer: pageRenderer,
    resolveEnvironment: ({ presetId, url }) =>
      resolveCachedEnvironment(pageRenderer, presetId, url),
    // Keep thumbnail lighting aligned with the interactive viewer's default
    // bundled environment. The frame pipeline still falls back to its key
    // light if the environment asset cannot be loaded.
    log: (message, context) => {
      window.__serpentOffscreenThumbnailDebug = {
        requestId: job.requestId,
        stage: message,
      };
      console.log(message, context ?? {});
    },
  })
    .then((outcome) => {
      window.__serpentOffscreenThumbnailDebug = {
        requestId: job.requestId,
        stage: `outcome:${outcome.status}`,
      };
      if (activeJobId === job.requestId) activeJobId = null;
      bridge.sendFrame({ requestId: job.requestId, ...outcome });
    })
    .catch((error: unknown) => {
      window.__serpentOffscreenThumbnailDebug = {
        requestId: job.requestId,
        stage: 'outcome:throw',
      };
      if (activeJobId === job.requestId) activeJobId = null;
      console.error('offscreen-thumbnail.render-error', error);
      bridge.sendFrame({
        requestId: job.requestId,
        status: 'failed',
        errorCode: 'MODEL_LOAD_FAILED',
        reason: error instanceof Error ? error.message : String(error),
      });
    });
});

// Keep the page DOM minimal and dark so the composited paint (Main's
// fallback capture) matches the rendered frame.
document.documentElement.style.backgroundColor = '#1a1c1f';
document.body.style.backgroundColor = '#1a1c1f';
document.body.style.margin = '0';
document.body.style.padding = '0';
document.body.style.overflow = 'hidden';
