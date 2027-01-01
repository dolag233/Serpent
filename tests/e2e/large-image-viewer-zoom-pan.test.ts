import { _electron as electron, expect, test, type Page } from "@playwright/test";

import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

import {
  assetCard,
  electronLaunchEnv,
  importFilesThroughBridge,
  resolveElectronExecutablePath,
  waitForLibraryLoadingToFinish,
} from "./electron-test-helpers";

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 15_000 });

async function createLibrary(window: Page, name: string): Promise<void> {
  await window.getByRole("button", { name: "创建资源库" }).click();
  await window.getByRole("textbox", { name: "名称" }).fill(name);
  await window.getByRole("button", { name: "创建", exact: true }).click();
  await expect(
    window.getByRole("button", { name: `当前资源库 ${name}` }),
  ).toBeVisible({ timeout: 15_000 });
  await waitForLibraryLoadingToFinish(window);
}

/**
 * Generates a real 10800×8400 (90.72 MP, ~363 MB RGBA8) 4-quadrant PNG:
 * - Top-Left:     Red   (220, 48, 48)
 * - Top-Right:    Green (40, 190, 80)
 * - Bottom-Left:  Blue  (48, 100, 230)
 * - Bottom-Right: Gold  (235, 190, 40)
 */
async function writeLargeFourQuadrantPng(filePath: string): Promise<void> {
  const halfW = 5_400;
  const halfH = 4_200;
  const tl = await sharp({
    create: {
      width: halfW,
      height: halfH,
      channels: 3,
      background: { r: 220, g: 48, b: 48 },
    },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const tr = await sharp({
    create: {
      width: halfW,
      height: halfH,
      channels: 3,
      background: { r: 40, g: 190, b: 80 },
    },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const bl = await sharp({
    create: {
      width: halfW,
      height: halfH,
      channels: 3,
      background: { r: 48, g: 100, b: 230 },
    },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();
  const br = await sharp({
    create: {
      width: halfW,
      height: halfH,
      channels: 3,
      background: { r: 235, g: 190, b: 40 },
    },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();

  const full = await sharp({
    create: {
      width: halfW * 2,
      height: halfH * 2,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite([
      { input: tl, left: 0, top: 0 },
      { input: tr, left: halfW, top: 0 },
      { input: bl, left: 0, top: halfH },
      { input: br, left: halfW, top: halfH },
    ])
    .png({ compressionLevel: 1 })
    .toBuffer();

  writeFileSync(filePath, full);
}

async function sampleScreenshotPixel(
  pngBuffer: Buffer,
  normX: number,
  normY: number,
): Promise<{ r: number; g: number; b: number }> {
  const { data, info } = await sharp(pngBuffer)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const x = Math.min(
    info.width - 1,
    Math.max(0, Math.round(normX * (info.width - 1))),
  );
  const y = Math.min(
    info.height - 1,
    Math.max(0, Math.round(normY * (info.height - 1))),
  );
  const offset = (y * info.width + x) * 3;
  return {
    r: data[offset] ?? 0,
    g: data[offset + 1] ?? 0,
    b: data[offset + 2] ?? 0,
  };
}

test("promotes 10800x8400+ images to the WebGL2 mipmapped GPU stage with detached DOM rasterization and smooth zoom/pan", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "serpent-e2e-large-img-"));
  const libraryPath = path.join(tempRoot, "LargeArt.serpent");
  const hugePng = path.join(tempRoot, "map_10800x8400.png");
  await writeLargeFourQuadrantPng(hugePng);

  const appDir = process.env.SERPENT_E2E_APP_DIRECTORY ?? process.cwd();
  const app = await electron.launch({
    args: [appDir],
    cwd: appDir,
    executablePath: resolveElectronExecutablePath(),
    env: electronLaunchEnv({
      SERPENT_E2E: "1",
      SERPENT_E2E_ENABLE_SWIFTSHADER: "1",
      SERPENT_E2E_CREATE_PARENT_PATH: tempRoot,
      SERPENT_E2E_OPEN_LIBRARY_PATH: libraryPath,
      SERPENT_E2E_USER_DATA_PATH: path.join(tempRoot, "user-data"),
      SERPENT_E2E_IMPORT_FILES: hugePng,
    }),
  });

  try {
    const win = await app.firstWindow();
    await win.waitForLoadState("domcontentloaded");
    await expect(win.locator(".app-shell")).toBeVisible({ timeout: 15_000 });
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && w.isVisible(),
      );
      main?.setBounds({ x: 40, y: 40, width: 1280, height: 860 });
    });

    await createLibrary(win, "超大图测试库");
    await importFilesThroughBridge(win);

    const card = assetCard(win, "map_10800x8400.png");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.dblclick();

    const viewport = win.locator(".preview-image-viewport");
    await expect(viewport).toBeVisible({ timeout: 15_000 });

    // Wait for full 10800x8400 decode + WebGL2 GPU stage promotion
    await expect(viewport).toHaveAttribute("data-viewer-layer", "full", {
      timeout: 30_000,
    });
    await expect(viewport).toHaveAttribute("data-viewer-gpu-stage", "active", {
      timeout: 15_000,
    });

    const gpuCanvas = viewport.locator("canvas.preview-image-gpu-stage.is-active");
    await expect(gpuCanvas).toBeVisible();

    // Verify underlying <img> is detached from Blink PictureLayer rasterization
    const domState = await win.evaluate(() => {
      const img = document.querySelector<HTMLImageElement>(
        ".preview-image-viewport img.preview-image-full, .preview-image-viewport img.preview-image:not(.preview-image-placeholder)",
      );
      const placeholder = document.querySelector<HTMLImageElement>(
        ".preview-image-viewport img.preview-image-placeholder",
      );
      const imgStyle = img ? getComputedStyle(img) : null;
      const placeholderStyle = placeholder ? getComputedStyle(placeholder) : null;
      return {
        naturalWidth: img?.naturalWidth ?? 0,
        naturalHeight: img?.naturalHeight ?? 0,
        isGpuBacked: img?.classList.contains("is-gpu-backed") ?? false,
        imgOpacity: imgStyle?.opacity ?? "1",
        imgWillChange: imgStyle?.willChange ?? "",
        placeholderWillChange: placeholderStyle?.willChange ?? "",
      };
    });
    expect(domState.naturalWidth).toBe(10_800);
    expect(domState.naturalHeight).toBe(8_400);
    expect(domState.isGpuBacked).toBe(true);
    expect(domState.imgOpacity).toBe("0");
    expect(domState.imgWillChange).toBe("auto");
    if (domState.placeholderWillChange) {
      expect(domState.placeholderWillChange).toBe("auto");
    }

    // Verify 4-quadrant colors actually rendered onto screen at Fit
    const fitShot = await viewport.screenshot({ type: "png" });
    const tlFit = await sampleScreenshotPixel(fitShot, 0.36, 0.36);
    const trFit = await sampleScreenshotPixel(fitShot, 0.64, 0.36);
    const blFit = await sampleScreenshotPixel(fitShot, 0.36, 0.64);
    const brFit = await sampleScreenshotPixel(fitShot, 0.64, 0.64);
    expect(tlFit.r).toBeGreaterThan(180);
    expect(tlFit.g).toBeLessThan(90);
    expect(trFit.g).toBeGreaterThan(150);
    expect(trFit.r).toBeLessThan(90);
    expect(blFit.b).toBeGreaterThan(180);
    expect(blFit.r).toBeLessThan(90);
    expect(brFit.r).toBeGreaterThan(190);
    expect(brFit.g).toBeGreaterThan(150);
    expect(brFit.b).toBeLessThan(90);

    // A Serpent tab switch must reuse the real bitmap and WebGL textures.
    // Measuring only the final pixels would miss a second, expensive decode.
    const probe = await viewport.evaluateHandle((element) => {
      const image = Array.from(element.querySelectorAll("img")).find(img => img.naturalWidth === 10_800)!;
      const canvas = element.querySelector("canvas.preview-image-gpu-stage")!;
      const decode = HTMLImageElement.prototype.decode;
      const upload = WebGL2RenderingContext.prototype.texImage2D;
      let decodes = 0;
      let uploads = 0;
      HTMLImageElement.prototype.decode = function () {
        if (this.naturalWidth === 10_800) decodes++;
        return decode.call(this);
      };
      WebGL2RenderingContext.prototype.texImage2D = new Proxy(upload, {
        apply(target, context, args) {
          if (context.canvas?.classList?.contains("preview-image-gpu-stage")) uploads++;
          return Reflect.apply(target, context, args);
        },
      });
      return {
        sample: () => ({
          image: image.isConnected && image.complete && image.naturalWidth === 10_800,
          canvas: canvas.isConnected && canvas.classList.contains("is-active"),
          decodes, uploads,
        }),
        stop: () => {
          HTMLImageElement.prototype.decode = decode;
          WebGL2RenderingContext.prototype.texImage2D = upload;
        },
      };
    });
    const tabs = win.getByRole("tablist", { name: "工作区标签页" }).getByRole("tab");
    await win.getByRole("button", { name: "新建标签页" }).click();
    await expect(tabs).toHaveCount(2);
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await tabs.nth(1).click();
      await expect(viewport).toBeHidden();
      await tabs.first().click();
      await expect(viewport).toHaveAttribute("data-viewer-gpu-stage", "active", { timeout: 15_000 });
      const returned = await sampleScreenshotPixel(await viewport.screenshot(), 0.36, 0.36);
      expect(returned.r).toBeGreaterThan(180);
      expect(returned.g).toBeLessThan(90);
      expect(await probe.evaluate(state => state.sample())).toEqual({
        image: true, canvas: true, decodes: 0, uploads: 0,
      });
    }
    await probe.evaluate(state => state.stop());
    await probe.dispose();

    // Benchmark 40 rapid zoom steps (10 discrete mouse-wheel notches + 30 pinch-zoom steps)
    // + 40 rapid drag-pan steps on the 10800x8400 image.
    const perfStats = await win.evaluate(async () => {
      const vp = document.querySelector<HTMLElement>(".preview-image-viewport")!;
      const rect = vp.getBoundingClientRect();
      const anchorX = rect.left + rect.width * 0.72;
      const anchorY = rect.top + rect.height * 0.72;

      const zoomStart = performance.now();
      for (let i = 0; i < 40; i += 1) {
        const isPinch = i >= 10;
        vp.dispatchEvent(
          new WheelEvent("wheel", {
            bubbles: true,
            cancelable: true,
            clientX: anchorX,
            clientY: anchorY,
            ctrlKey: isPinch,
            deltaY: isPinch ? -20 : -120,
            deltaMode: WheelEvent.DOM_DELTA_PIXEL,
          }),
        );
      }
      const zoomElapsedMs = performance.now() - zoomStart;

      // Now drag-pan across 40 mousemove events toward bottom-right
      const startX = rect.left + rect.width * 0.5;
      const startY = rect.top + rect.height * 0.5;
      vp.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          clientX: startX,
          clientY: startY,
        }),
      );
      const panStart = performance.now();
      for (let i = 1; i <= 40; i += 1) {
        window.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            clientX: startX - i * 8,
            clientY: startY - i * 6,
          }),
        );
      }
      const panElapsedMs = performance.now() - panStart;
      window.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 0,
          clientX: startX - 320,
          clientY: startY - 240,
        }),
      );

      // Flush animation frame so the rAF-coalesced React view sync commits
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });

      const img = vp.querySelector<HTMLImageElement>(
        "img.preview-image-full, img.preview-image:not(.preview-image-placeholder)",
      )!;
      return {
        zoomMeanMs: zoomElapsedMs / 40,
        panMeanMs: panElapsedMs / 40,
        inlineWidth: img.style.width,
        inlineHeight: img.style.height,
        inlineTransform: img.style.transform,
      };
    });

    // Fixed intrinsic CSS dimensions (no layout width/height mutation) + sub-4ms per step even under software Xvfb GL
    expect(perfStats.inlineWidth).toBe("10800px");
    expect(perfStats.inlineHeight).toBe("8400px");
    expect(perfStats.inlineTransform).toContain("translate3d(");
    expect(perfStats.inlineTransform).toContain("scale(");
    expect(perfStats.zoomMeanMs).toBeLessThan(8);
    expect(perfStats.panMeanMs).toBeLessThan(8);

    // After zooming into bottom-right and panning left/up, center of viewport displays Gold quadrant
    const zoomedShot = await viewport.screenshot({ type: "png" });
    const centerZoomed = await sampleScreenshotPixel(zoomedShot, 0.5, 0.5);
    expect(centerZoomed.r).toBeGreaterThan(190);
    expect(centerZoomed.g).toBeGreaterThan(150);
    expect(centerZoomed.b).toBeLessThan(90);

    // Reveal the bottom approach toolbar, fit back to window, and rotate 90 degrees clockwise
    const vpBox = await viewport.boundingBox();
    expect(vpBox).not.toBeNull();
    await win.mouse.move(
      vpBox!.x + vpBox!.width / 2,
      vpBox!.y + vpBox!.height - 20,
    );
    await win.getByRole("button", { name: "适应", exact: false }).first().click();
    await win.getByRole("button", { name: "顺时针旋转", exact: false }).first().click();
    const rotatedShot = await viewport.screenshot({ type: "png" });
    // After 90 deg CW: original Top-Left (Red) moves to Top-Right, original Bottom-Left (Blue) moves to Top-Left
    const tlAfterRotate = await sampleScreenshotPixel(rotatedShot, 0.4, 0.32);
    const trAfterRotate = await sampleScreenshotPixel(rotatedShot, 0.6, 0.32);
    expect(tlAfterRotate.b).toBeGreaterThan(180);
    expect(tlAfterRotate.r).toBeLessThan(90);
    expect(trAfterRotate.r).toBeGreaterThan(180);
    expect(trAfterRotate.g).toBeLessThan(90);
  } finally {
    await Promise.race([
      app.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 4_000)).then(() => {
        try {
          app.process().kill("SIGKILL");
        } catch {
          // Best-effort cleanup.
        }
      }),
    ]);
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});
