// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { parseBatchTagNames } from "../../src/renderer/batch-tag-input";
import { ContextMenuProvider } from "../../src/renderer/context-menu";
import { LocaleProvider } from "../../src/renderer/i18n";
import { TagPickerMenu } from "../../src/renderer/TagPickerMenu";

const tags = [
  { tagId: "warm", name: "Warm", assetCount: 10 },
  { tagId: "wood", name: "Wood", assetCount: 8 },
];

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("batch tag input", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("trims names, ignores empty entries, and deduplicates without changing order", () => {
    expect(parseBatchTagNames(" Warm, , wood, warm, WOOD,Scene "))
      .toEqual(["Warm", "wood", "Scene"]);
  });

  it("applies comma-separated names on Enter while preserving single-tag selection", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const assignedNames: string[][] = [];
    const pickedTagIds: string[] = [];

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(
            ContextMenuProvider,
            null,
            createElement(TagPickerMenu, {
              mode: "assign",
              onPick: (tagId: string) => pickedTagIds.push(tagId),
              onPickNames: (names: string[]) => assignedNames.push(names),
              tags,
            }),
          ),
        ),
      );
    });

    const input = container.querySelector<HTMLInputElement>("input")!;
    expect(input.placeholder).toBe("Search or enter tags separated by commas…");
    await act(async () => {
      setInputValue(input, "Warm, New, warm, Scene");
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }));
    });

    expect(assignedNames).toEqual([["Warm", "New", "Scene"]]);
    expect(pickedTagIds).toEqual([]);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(
            ContextMenuProvider,
            null,
            createElement(TagPickerMenu, {
              mode: "assign",
              onPick: (tagId: string) => pickedTagIds.push(tagId),
              onPickNames: (names: string[]) => assignedNames.push(names),
              tags,
            }),
          ),
        ),
      );
    });
    const singleTagInput = container.querySelector<HTMLInputElement>("input")!;
    await act(async () => {
      setInputValue(singleTagInput, "Warm");
    });
    await act(async () => {
      singleTagInput.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(pickedTagIds).toEqual(["warm"]);
    expect(assignedNames).toEqual([["Warm", "New", "Scene"]]);
  });
});
