import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(
  resolve(__dirname, "../../src/renderer/workspace-tabs.css"),
  "utf8",
);
const shellCss = readFileSync(
  resolve(__dirname, "../../src/renderer/styles.css"),
  "utf8",
);

describe("workspace tab chrome", () => {
  it("uses a single SVG path for active-tab fill (no CSS scoop feet)", () => {
    expect(css).toContain(".workspace-tab-outline-path");
    expect(css).toContain("fill: var(--island-tab-fill, var(--canvas))");
    expect(css).toContain(".workspace-tab.is-active::before");
    expect(css).toContain("content: none");
    // No radial scoop fills competing with the SVG silhouette.
    expect(css).not.toMatch(
      /\.workspace-tab\.is-active::before\s*\{[^}]*radial-gradient/s,
    );
  });

  it("does not paint a hairline between adjacent tabs", () => {
    expect(css).not.toContain(".workspace-tab:not(.is-active)::after");
  });

  it("keeps the add button outside the scrolling viewport", () => {
    expect(css).toContain(
      "margin-inline-start: var(--ui-space-1)",
    );
    expect(css).not.toContain("margin-inline-start: calc(-1 * var(--workspace-tab-scoop)");
  });

  it("measures the tab width budget in the tab's own font size", () => {
    expect(css).toContain("--workspace-tab-chrome: 82px");
    // Shortest a tab may read: a two-character title plus the chrome.
    expect(css).toContain(
      "--workspace-tab-min-width: calc(2em + var(--workspace-tab-chrome))",
    );
    // Longest a tab may read: an eight-character title plus the chrome.
    expect(css).toContain(
      "--workspace-tab-width-budget: calc(8em + var(--workspace-tab-chrome))",
    );
    expect(css).toContain("--workspace-tab-font-size: calc(12.5px * var(--ui-font-scale))");
    expect(css).toContain("min-width: var(--workspace-tab-min-width)");
    expect(css).toContain("font-size: var(--workspace-tab-font-size)");
  });

  it("hides the toolbar search box instead of workspace tabs in compact windows", () => {
    expect(shellCss).toMatch(
      /@media \(max-width: 680px\)\s*\{[^}]*\.toolbar-workspace-search[^}]*display:\s*none;/s,
    );
    expect(shellCss).not.toMatch(
      /\.workspace-tabs\s*\{\s*display:\s*none;/s,
    );
  });

  it("hides the search box when the workspace cluster itself is too narrow", () => {
    // The cluster width, not the viewport, decides: both side panes can eat
    // the same room at the same window width.
    expect(shellCss).toMatch(
      /\.toolbar-workspace-cluster\s*\{\s*container-type:\s*inline-size;/s,
    );
    expect(shellCss).toMatch(
      /@container \(max-width: 430px\)\s*\{[^}]*\.toolbar-workspace-search[^}]*display:\s*none;/s,
    );
  });

  it("lets the search box shrink before the tab strip does", () => {
    expect(css).toMatch(
      /\.toolbar-workspace-cluster:has\(\.workspace-tabs\) \.toolbar-workspace-search\s*\{[^}]*flex:\s*0 100 216px;/s,
    );
  });

  it("keeps the toolbar on the shell columns above the compact breakpoint", () => {
    // The legacy fixed columns (190px / 1fr / minmax(230px, 0.8fr)) put the
    // workspace cluster over the sidebar column and reserved an Inspector
    // column even when the right pane was collapsed, so history, tabs and the
    // search box overlapped at 801-1020px.
    expect(shellCss).not.toMatch(
      /grid-template-columns:\s*190px 1fr minmax\(230px, 0\.8fr\)/,
    );
    expect(shellCss).toMatch(/\.app-toolbar\s*\{[^}]*grid-template-columns:\s*subgrid;/s);
  });
});
