import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
} from "../../src/shared/window-edge-resize";

const mainIndexSource = readFileSync(
  resolve(__dirname, "../../src/main/index.ts"),
  "utf8",
);
const appSource = readFileSync(
  resolve(__dirname, "../../src/renderer/App.tsx"),
  "utf8",
);
const stylesCss = readFileSync(
  resolve(__dirname, "../../src/renderer/styles.css"),
  "utf8",
);

describe("issue #102 compact window minimum size & sidebar edge guards", () => {
  it("keeps main window minimum size compact for floating reference windows", () => {
    expect(MAIN_WINDOW_MIN_WIDTH).toBe(380);
    expect(MAIN_WINDOW_MIN_HEIGHT).toBe(280);
    expect(mainIndexSource).toContain("minWidth: MAIN_WINDOW_MIN_WIDTH");
    expect(mainIndexSource).toContain("minHeight: MAIN_WINDOW_MIN_HEIGHT");
  });

  it("removes collapsed outer-edge sidebar drag handles so window-edge resizes cannot expand sidebars", () => {
    expect(appSource).not.toContain("panel-resizer-edge");
    expect(appSource).not.toContain("beginPanelEdgeRestore");
    expect(stylesCss).not.toContain(".panel-resizer-edge");
  });

  it("allows .app-shell to shrink smoothly below 760px and hides panel resizers in narrow overlay mode", () => {
    expect(stylesCss).not.toMatch(/\.app-shell\s*\{[^}]*min-width:\s*(?:760|560)px/s);
    expect(stylesCss).not.toContain("minmax(420px, 1fr)");
    // Explicit grid-column ensures .workspace stays in the 1fr track when sidebars switch to position: fixed at <= 800px.
    expect(stylesCss).toMatch(/\.workspace\s*\{[^}]*grid-column:\s*2;\s*grid-row:\s*2;/s);
    const narrowBlockMatch = stylesCss.match(
      /@media\s*\(max-width:\s*800px\)\s*\{[\s\S]*?\.app-shell\.left-collapsed\.right-collapsed[\s\S]*?grid-template-columns:\s*0\s+minmax\(0,\s*1fr\)\s+0;[\s\S]*?\.panel-resizer\s*\{\s*display:\s*none;/,
    );
    expect(narrowBlockMatch).not.toBeNull();
  });
});
