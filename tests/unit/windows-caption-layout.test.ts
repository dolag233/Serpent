import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const STYLES_PATH = path.resolve(process.cwd(), "src/renderer/styles.css");

function extractBalancedBlock(source: string, headerIndex: number): string {
  const openIndex = source.indexOf("{", headerIndex);
  if (openIndex < 0) return "";
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(headerIndex, index + 1);
      }
    }
  }
  return "";
}

function findMediaBlocks(source: string, query: string): string[] {
  const blocks: string[] = [];
  let cursor = 0;
  while (true) {
    const matchIndex = source.indexOf(query, cursor);
    if (matchIndex < 0) break;
    const block = extractBalancedBlock(source, matchIndex);
    if (block) blocks.push(block);
    cursor = matchIndex + query.length;
  }
  return blocks;
}

describe("Windows window-caption and pin button layout (issue #111)", () => {
  const css = readFileSync(STYLES_PATH, "utf8");

  it("declares --windows-caption-width at :root so portaled controls and toolbar stay in sync", () => {
    const rootWinIdx = css.indexOf(':root[data-platform="windows"]');
    expect(rootWinIdx).toBeGreaterThan(-1);
    const rootWinBlock = extractBalancedBlock(css, rootWinIdx);
    expect(rootWinBlock).toMatch(/--windows-caption-width:\s*46px\s*;/);

    const max520Blocks = findMediaBlocks(css, "@media (max-width: 520px)");
    expect(max520Blocks.length).toBeGreaterThan(0);
    const captionBlock = max520Blocks.find((b) => b.includes("--windows-caption-width"));
    expect(captionBlock).toBeDefined();
    // Portaled .windows-window-controls lives directly under document.body,
    // outside .app-shell, so the 34px breakpoint override must target :root.
    expect(captionBlock).toMatch(/:root\s*\{[^}]*--windows-caption-width:\s*34px\s*;/s);
    expect(captionBlock).not.toMatch(/\.app-shell\s*\{[^}]*--windows-caption-width:/s);
  });

  it("preserves Windows caption clearance in both 520px and 460px breakpoints across islands and collapsed states", () => {
    const requiredSelectors = [
      ':root[data-platform="windows"] .toolbar-inspector-cluster',
      ':root[data-platform="windows"] .app-shell[data-shell-layout="islands"] .toolbar-inspector-cluster',
      ':root[data-platform="windows"] .app-shell.right-collapsed .toolbar-inspector-cluster',
      ':root[data-platform="windows"] .app-shell[data-shell-layout="islands"].right-collapsed .toolbar-inspector-cluster',
    ];

    for (const query of ["@media (max-width: 520px)", "@media (max-width: 460px)"]) {
      const blocks = findMediaBlocks(css, query);
      const lastRelevantBlock = blocks.find((b) => b.includes("toolbar-inspector-cluster"));
      expect(lastRelevantBlock, `${query} missing inspector cluster rules`).toBeDefined();
      for (const selector of requiredSelectors) {
        expect(lastRelevantBlock, `${query} missing ${selector}`).toContain(selector);
      }
      // Must reserve 3 captions + >3px (separator) on narrow Windows viewports (+ 8px = 110px > 105px).
      expect(lastRelevantBlock).toMatch(
        /padding-right:\s*calc\(3\s*\*\s*var\(--windows-caption-width,\s*34px\)\s*\+\s*8px\)/,
      );
      const genericPadIdx = lastRelevantBlock!.indexOf("padding-right: 4px");
      const windowsPadIdx = lastRelevantBlock!.indexOf("padding-right: calc(3 * var(--windows-caption-width");
      expect(windowsPadIdx).toBeGreaterThan(genericPadIdx);
    }
  });

  it("guards islands right-collapsed padding-left and desktop Windows column-3 min width", () => {
    expect(css).toMatch(
      /\.app-shell\[data-shell-layout="islands"\]\.right-collapsed\s+\.toolbar-inspector-cluster\s*\{[^}]*padding-left:\s*0;[^}]*width:\s*auto;/s,
    );

    const min801Blocks = findMediaBlocks(css, "@media (min-width: 801px)");
    const desktopWinGuard = min801Blocks.find((b) => b.includes(':root[data-platform="windows"]'));
    expect(desktopWinGuard).toBeDefined();
    expect(desktopWinGuard).toContain('not(.right-collapsed)');
    expect(desktopWinGuard).toContain('var(--windows-caption-width, 46px)');
  });
});
