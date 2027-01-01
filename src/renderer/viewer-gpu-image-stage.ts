import {
  normalizeQuarterTurns,
  type ViewerDisplayTransform,
} from "./viewer-display-transform";

/**
 * Minimum pixel count (8 MP, ~4K UHD 3840×2160 and above, including 10000×8000+)
 * at which `ZoomableImage` promotes the decoded image into a persistent WebGL2
 * mipmapped GPU texture stage.
 *
 * Why 8 MP+:
 * A 10000×8000 RGBA8 bitmap occupies ~320 MB, exceeding Chromium's
 * `cc::GpuImageDecodeCache` working-set budget (~128–256 MB). Leaving it on an
 * `<img>` PictureLayer forces Chromium into at-raster re-decoding of the source
 * PNG/JPEG on every zoom scale step and every pan tile miss. Uploading once into
 * WebGL2 mipmapped texture tile(s) keeps the pixels resident in VRAM so every
 * zoom/pan frame renders as a single viewport-sized quad draw (< 0.1 ms, zero
 * CPU re-decode, zero DOM layout, zero PictureLayer tile allocation).
 */
export const LARGE_IMAGE_GPU_STAGE_MIN_PIXELS = 8_000_000;

/**
 * Upper pixel ceiling (~128 MP = 512 MiB base RGBA8 + ~170 MiB mipmaps) for GPU
 * texture allocation. Images up to ~13000×10000 (including 10000×8000 = 80 MP)
 * upload at full 1:1 lossless resolution; ultra-gigapixel images (> 128 MP)
 * smoothly downscale into this VRAM budget rather than risking GPU OOM.
 */
export const MAX_GPU_STAGE_PYRAMID_PIXELS = 134_217_728;

/**
 * Pixel skirt around interior tile edges so trilinear mipmap filtering across
 * tile seams samples true neighboring pixels down to `VIEWER_MIN_SCALE = 0.05`
 * (mip level 4 = 16× downsample) with zero visible seams.
 */
export const GPU_TILE_OVERLAP_PX = 16;

const DEFAULT_MAX_TILE_EDGE = 4096;

export interface GpuImageTileDescriptor {
  /** Logical quad bounds relative to unrotated image center `(-nw/2..nw/2, -nh/2..nh/2)`. */
  readonly lx0: number;
  readonly ly0: number;
  readonly lx1: number;
  readonly ly1: number;
  /** Core UV bounds inside the padded tile texture `[0..1]`. */
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** Source rectangle in `HTMLImageElement` natural pixel coordinates. */
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  /** Target texture dimensions in pixels. */
  readonly texWidth: number;
  readonly texHeight: number;
  /** True when the entire `HTMLImageElement` can be uploaded directly without a tile sub-rect copy. */
  readonly directImageUpload: boolean;
}

export interface GpuImageTilePlan {
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly uploadWidth: number;
  readonly uploadHeight: number;
  readonly downsample: number;
  readonly tiles: readonly GpuImageTileDescriptor[];
}

export function isSvgImageSource(src: string, alt: string): boolean {
  if (/\.svg$/iu.test(alt.trim())) return true;
  const cleanSrc = src.split(/[?#]/u, 1)[0] ?? "";
  return /\.svg$/iu.test(cleanSrc) || /^data:image\/svg\+xml/iu.test(src);
}

export function shouldUseGpuImageStage(input: {
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly isAnimated: boolean;
  readonly preloadOnly: boolean;
  readonly src: string;
  readonly alt: string;
}): boolean {
  if (input.preloadOnly || input.isAnimated) return false;
  if (input.naturalWidth <= 0 || input.naturalHeight <= 0) return false;
  if (isSvgImageSource(input.src, input.alt)) return false;
  return (
    input.naturalWidth * input.naturalHeight >= LARGE_IMAGE_GPU_STAGE_MIN_PIXELS
  );
}

export function planGpuImageTiles(input: {
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly maxTextureSize: number;
  readonly maxPyramidPixels?: number;
  readonly maxTileEdge?: number;
}): GpuImageTilePlan {
  const { naturalWidth, naturalHeight } = input;
  const maxTextureSize = Math.max(1024, Math.trunc(input.maxTextureSize));
  const maxPyramidPixels = input.maxPyramidPixels ?? MAX_GPU_STAGE_PYRAMID_PIXELS;
  const totalPixels = naturalWidth * naturalHeight;
  const downsample =
    totalPixels > maxPyramidPixels
      ? Math.sqrt(maxPyramidPixels / totalPixels)
      : 1;

  const uploadWidth = Math.max(1, Math.round(naturalWidth * downsample));
  const uploadHeight = Math.max(1, Math.round(naturalHeight * downsample));
  const singleTexLimit = Math.min(16384, maxTextureSize);

  if (
    downsample === 1 &&
    uploadWidth <= singleTexLimit &&
    uploadHeight <= singleTexLimit
  ) {
    const halfW = naturalWidth / 2;
    const halfH = naturalHeight / 2;
    return {
      naturalWidth,
      naturalHeight,
      uploadWidth,
      uploadHeight,
      downsample: 1,
      tiles: [
        {
          lx0: -halfW,
          ly0: -halfH,
          lx1: halfW,
          ly1: halfH,
          u0: 0,
          v0: 0,
          u1: 1,
          v1: 1,
          sx: 0,
          sy: 0,
          sw: naturalWidth,
          sh: naturalHeight,
          texWidth: naturalWidth,
          texHeight: naturalHeight,
          directImageUpload: true,
        },
      ],
    };
  }

  const tileCap = Math.min(
    input.maxTileEdge ?? DEFAULT_MAX_TILE_EDGE,
    maxTextureSize,
  );
  const overlap = Math.min(GPU_TILE_OVERLAP_PX, Math.floor(tileCap / 8));
  const coreStep = Math.max(256, tileCap - overlap * 2);
  const invScaleX = naturalWidth / uploadWidth;
  const invScaleY = naturalHeight / uploadHeight;
  const halfW = naturalWidth / 2;
  const halfH = naturalHeight / 2;

  const tiles: GpuImageTileDescriptor[] = [];
  for (let cy0 = 0; cy0 < uploadHeight; cy0 += coreStep) {
    const cy1 = Math.min(uploadHeight, cy0 + coreStep);
    const py0 = Math.max(0, cy0 - overlap);
    const py1 = Math.min(uploadHeight, cy1 + overlap);
    const texHeight = py1 - py0;

    for (let cx0 = 0; cx0 < uploadWidth; cx0 += coreStep) {
      const cx1 = Math.min(uploadWidth, cx0 + coreStep);
      const px0 = Math.max(0, cx0 - overlap);
      const px1 = Math.min(uploadWidth, cx1 + overlap);
      const texWidth = px1 - px0;

      tiles.push({
        lx0: cx0 * invScaleX - halfW,
        ly0: cy0 * invScaleY - halfH,
        lx1: cx1 * invScaleX - halfW,
        ly1: cy1 * invScaleY - halfH,
        u0: (cx0 - px0) / texWidth,
        v0: (cy0 - py0) / texHeight,
        u1: (cx1 - px0) / texWidth,
        v1: (cy1 - py0) / texHeight,
        sx: px0 * invScaleX,
        sy: py0 * invScaleY,
        sw: texWidth * invScaleX,
        sh: texHeight * invScaleY,
        texWidth,
        texHeight,
        directImageUpload: false,
      });
    }
  }

  return {
    naturalWidth,
    naturalHeight,
    uploadWidth,
    uploadHeight,
    downsample,
    tiles,
  };
}

export interface GpuQuadDrawTransform {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly scale: number;
  readonly panX: number;
  readonly panY: number;
  readonly displayTransform: ViewerDisplayTransform;
}

/**
 * Transform an unrotated image-center-relative point `(lx, ly)` into screen CSS
 * coordinates `(px, py)` matching CSS `left: 50%; top: 50%; translate: -50% -50%`
 * composed with `translate(panX, panY) scale(scale) scale(fx, fy) rotate(turns*90deg)`.
 */
export function projectImagePointToScreen(
  lx: number,
  ly: number,
  transform: GpuQuadDrawTransform,
): { x: number; y: number } {
  const turns = normalizeQuarterTurns(transform.displayTransform.quarterTurns);
  let rx = lx;
  let ry = ly;
  if (turns === 1) {
    rx = -ly;
    ry = lx;
  } else if (turns === 2) {
    rx = -lx;
    ry = -ly;
  } else if (turns === 3) {
    rx = ly;
    ry = -lx;
  }

  const fx = transform.displayTransform.flipHorizontal ? -1 : 1;
  const fy = transform.displayTransform.flipVertical ? -1 : 1;
  const zx = rx * fx * transform.scale;
  const zy = ry * fy * transform.scale;

  return {
    x: transform.viewportWidth / 2 + transform.panX + zx,
    y: transform.viewportHeight / 2 + transform.panY + zy,
  };
}

/**
 * Writes 6 vertices `(ndcX, ndcY, u, v)` (2 triangles, 24 floats) for a tile
 * quad into `out`, returning `false` if the projected quad lies completely
 * outside the viewport frustum.
 */
export function writeTileQuadVertices(
  tile: GpuImageTileDescriptor,
  transform: GpuQuadDrawTransform,
  out: Float32Array,
): boolean {
  const { viewportWidth: vw, viewportHeight: vh } = transform;
  if (vw <= 0 || vh <= 0 || transform.scale <= 0) return false;

  const p00 = projectImagePointToScreen(tile.lx0, tile.ly0, transform);
  const p10 = projectImagePointToScreen(tile.lx1, tile.ly0, transform);
  const p01 = projectImagePointToScreen(tile.lx0, tile.ly1, transform);
  const p11 = projectImagePointToScreen(tile.lx1, tile.ly1, transform);

  const minX = Math.min(p00.x, p10.x, p01.x, p11.x);
  const maxX = Math.max(p00.x, p10.x, p01.x, p11.x);
  const minY = Math.min(p00.y, p10.y, p01.y, p11.y);
  const maxY = Math.max(p00.y, p10.y, p01.y, p11.y);
  if (maxX < 0 || minX > vw || maxY < 0 || minY > vh) {
    return false;
  }

  const toNdcX = (px: number) => (px / vw) * 2 - 1;
  const toNdcY = (py: number) => 1 - (py / vh) * 2;

  const x00 = toNdcX(p00.x);
  const y00 = toNdcY(p00.y);
  const x10 = toNdcX(p10.x);
  const y10 = toNdcY(p10.y);
  const x01 = toNdcX(p01.x);
  const y01 = toNdcY(p01.y);
  const x11 = toNdcX(p11.x);
  const y11 = toNdcY(p11.y);

  // Triangle 1: (0,0) -> (1,0) -> (0,1)
  out[0] = x00;
  out[1] = y00;
  out[2] = tile.u0;
  out[3] = tile.v0;

  out[4] = x10;
  out[5] = y10;
  out[6] = tile.u1;
  out[7] = tile.v0;

  out[8] = x01;
  out[9] = y01;
  out[10] = tile.u0;
  out[11] = tile.v1;

  // Triangle 2: (1,0) -> (1,1) -> (0,1)
  out[12] = x10;
  out[13] = y10;
  out[14] = tile.u1;
  out[15] = tile.v0;

  out[16] = x11;
  out[17] = y11;
  out[18] = tile.u1;
  out[19] = tile.v1;

  out[20] = x01;
  out[21] = y01;
  out[22] = tile.u0;
  out[23] = tile.v1;

  return true;
}

const VERTEX_SHADER_SOURCE = `#version 300 es
layout(location = 0) in vec2 aPosition;
layout(location = 1) in vec2 aTexCoord;
out vec2 vTexCoord;
void main() {
  vTexCoord = aTexCoord;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;
in vec2 vTexCoord;
uniform sampler2D uTexture;
out vec4 outColor;
void main() {
  outColor = texture(uTexture, vTexCoord);
}
`;

interface UploadedGpuTile {
  readonly descriptor: GpuImageTileDescriptor;
  readonly texture: WebGLTexture;
}

interface StageCallbacks {
  readonly onActiveChange: (active: boolean) => void;
  readonly onRestored?: () => void;
}

export class ViewerGpuImageStageController {
  setCallbacks(callbacks: StageCallbacks | null): void {
    this.callbacks = callbacks;
  }

  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private maxTextureSize = 4096;
  private maxRenderbufferSize = 8192;
  private tiles: UploadedGpuTile[] = [];
  private uploadedSourceKey: string | null = null;
  private pendingUpload: { sourceKey: string; tiles: UploadedGpuTile[] } | null = null;
  private uploadRafId: number | null = null;
  private scratchCanvas: HTMLCanvasElement | null = null;
  private readonly quadBuffer = new Float32Array(24);
  private lastTransform: GpuQuadDrawTransform | null = null;
  private destroyed = false;
  private readonly onContextLostHandler: (event: Event) => void;
  private readonly onContextRestoredHandler: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    private callbacks: StageCallbacks | null,
  ) {
    this.canvas = canvas;
    this.onContextLostHandler = (event: Event) => {
      event.preventDefault();
      this.cancelPendingUpload();
      this.tiles = [];
      this.uploadedSourceKey = null;
      this.program = null;
      this.vao = null;
      this.vbo = null;
      this.gl = null;
      this.callbacks?.onActiveChange(false);
    };
    this.onContextRestoredHandler = () => {
      if (this.destroyed) return;
      this.callbacks?.onRestored?.();
    };
    this.canvas.addEventListener("webglcontextlost", this.onContextLostHandler);
    this.canvas.addEventListener(
      "webglcontextrestored",
      this.onContextRestoredHandler,
    );
  }

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.destroyed) return null;
    if (this.gl && !this.gl.isContextLost()) return this.gl;

    let gl: WebGL2RenderingContext | null;
    try {
      gl = this.canvas.getContext("webgl2", {
        alpha: true,
        premultipliedAlpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance",
      });
    } catch {
      return null;
    }
    if (!gl) return null;

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fs = this.compileShader(
      gl,
      gl.FRAGMENT_SHADER,
      FRAGMENT_SHADER_SOURCE,
    );
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      gl.deleteProgram(program);
      return null;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.quadBuffer.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);

    gl.useProgram(program);
    const samplerLoc = gl.getUniformLocation(program, "uTexture");
    if (samplerLoc !== null) {
      gl.uniform1i(samplerLoc, 0);
    }

    this.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
    this.maxRenderbufferSize =
      Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || 8192;
    this.gl = gl;
    this.program = program;
    this.vao = vao;
    this.vbo = vbo;
    return gl;
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private cancelPendingUpload(): void {
    if (this.uploadRafId !== null) {
      window.cancelAnimationFrame(this.uploadRafId);
      this.uploadRafId = null;
    }
    const pending = this.pendingUpload;
    this.pendingUpload = null;
    const gl = this.gl;
    if (pending && gl && !gl.isContextLost()) {
      for (const tile of pending.tiles) gl.deleteTexture(tile.texture);
    }
  }

  clearImage(): void {
    this.cancelPendingUpload();
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      for (const tile of this.tiles) {
        gl.deleteTexture(tile.texture);
      }
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.tiles = [];
    this.uploadedSourceKey = null;
    if (this.scratchCanvas) {
      this.scratchCanvas.width = 1;
      this.scratchCanvas.height = 1;
    }
    this.callbacks?.onActiveChange(false);
  }

  uploadImage(
    image: HTMLImageElement,
    sourceKey: string,
    initialTransform: GpuQuadDrawTransform,
  ): void {
    this.lastTransform = initialTransform;
    // Reattaching a tab during a multi-frame upload should only update its
    // transform and callbacks. The final frame uses both at draw time.
    if (this.pendingUpload?.sourceKey === sourceKey && this.gl && !this.gl.isContextLost()) return;
    if (
      this.uploadedSourceKey === sourceKey &&
      this.tiles.length > 0 &&
      this.gl &&
      !this.gl.isContextLost()
    ) {
      this.render(initialTransform);
      this.callbacks?.onActiveChange(true);
      return;
    }

    this.clearImage();
    const gl = this.ensureContext();
    if (!gl || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      return;
    }

    const plan = planGpuImageTiles({
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      maxTextureSize: this.maxTextureSize,
    });
    const pendingTiles: UploadedGpuTile[] = [];
    const pending = { sourceKey, tiles: pendingTiles };
    this.pendingUpload = pending;

    const uploadOneTile = (descriptor: GpuImageTileDescriptor): boolean => {
      if (this.destroyed || gl.isContextLost()) return false;
      const texture = gl.createTexture();
      if (!texture) return false;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(
        gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
        gl.BROWSER_DEFAULT_WEBGL,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      try {
        if (descriptor.directImageUpload) {
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            image,
          );
        } else {
          if (!this.scratchCanvas) {
            this.scratchCanvas = document.createElement("canvas");
          }
          const scratch = this.scratchCanvas;
          if (
            scratch.width !== descriptor.texWidth ||
            scratch.height !== descriptor.texHeight
          ) {
            scratch.width = descriptor.texWidth;
            scratch.height = descriptor.texHeight;
          }
          const ctx = scratch.getContext("2d");
          if (!ctx) {
            gl.deleteTexture(texture);
            return false;
          }
          ctx.clearRect(0, 0, descriptor.texWidth, descriptor.texHeight);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(
            image,
            descriptor.sx,
            descriptor.sy,
            descriptor.sw,
            descriptor.sh,
            0,
            0,
            descriptor.texWidth,
            descriptor.texHeight,
          );
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            scratch,
          );
        }
        gl.generateMipmap(gl.TEXTURE_2D);
      } catch {
        gl.deleteTexture(texture);
        return false;
      }

      pendingTiles.push({ descriptor, texture });
      return true;
    };

    const cleanupFailed = () => {
      this.cancelPendingUpload();
      if (this.scratchCanvas) {
        this.scratchCanvas.width = 1;
        this.scratchCanvas.height = 1;
      }
      this.callbacks?.onActiveChange(false);
    };

    const finalizeUpload = () => {
      this.pendingUpload = null;
      if (this.scratchCanvas) {
        this.scratchCanvas.width = 1;
        this.scratchCanvas.height = 1;
      }
      this.tiles = pendingTiles;
      this.uploadedSourceKey = sourceKey;
      this.render(this.lastTransform ?? initialTransform);
      gl.flush();
      this.callbacks?.onActiveChange(true);
    };

    if (plan.tiles.length === 1) {
      if (!uploadOneTile(plan.tiles[0]!)) {
        cleanupFailed();
        return;
      }
      finalizeUpload();
      return;
    }

    let nextIndex = 0;
    const TILES_PER_FRAME = 2;
    const step = () => {
      if (this.pendingUpload !== pending) return;
      this.uploadRafId = null;
      const end = Math.min(plan.tiles.length, nextIndex + TILES_PER_FRAME);
      while (nextIndex < end) {
        if (!uploadOneTile(plan.tiles[nextIndex]!)) {
          cleanupFailed();
          return;
        }
        nextIndex += 1;
      }
      if (nextIndex < plan.tiles.length) {
        this.uploadRafId = window.requestAnimationFrame(step);
        return;
      }
      finalizeUpload();
    };
    this.uploadRafId = window.requestAnimationFrame(step);
  }

  render(transform: GpuQuadDrawTransform): void {
    this.lastTransform = transform;
    const gl = this.gl;
    if (
      this.destroyed ||
      !gl ||
      gl.isContextLost() ||
      !this.program ||
      !this.vao ||
      !this.vbo ||
      this.tiles.length === 0
    ) {
      return;
    }

    const { viewportWidth: vw, viewportHeight: vh } = transform;
    if (vw <= 0 || vh <= 0) return;

    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    const targetW = Math.min(
      this.maxRenderbufferSize,
      Math.max(1, Math.round(vw * dpr)),
    );
    const targetH = Math.min(
      this.maxRenderbufferSize,
      Math.max(1, Math.round(vh * dpr)),
    );
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.viewport(0, 0, targetW, targetH);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.activeTexture(gl.TEXTURE0);

    for (const tile of this.tiles) {
      const visible = writeTileQuadVertices(
        tile.descriptor,
        transform,
        this.quadBuffer,
      );
      if (!visible) continue;
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.quadBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.bindVertexArray(null);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearImage();
    this.canvas.removeEventListener(
      "webglcontextlost",
      this.onContextLostHandler,
    );
    this.canvas.removeEventListener(
      "webglcontextrestored",
      this.onContextRestoredHandler,
    );
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (this.vbo) gl.deleteBuffer(this.vbo);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.program) gl.deleteProgram(this.program);
      try {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        // Ignore if loseContext extension is unavailable.
      }
    }
    this.vbo = null;
    this.vao = null;
    this.program = null;
    this.gl = null;
    this.scratchCanvas = null;
  }
}
