// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, useT } from "../../src/renderer/i18n";
import {
  ViewerPositionReadout,
  frameNumberAtTime,
  useViewerPositionMode,
  viewerPositionLabel,
} from "../../src/renderer/viewer-position-readout";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

function TestReadout({ timeLabel = "0:03" }: { timeLabel?: string }) {
  const [mode, toggle] = useViewerPositionMode("time");
  return (
    <ViewerPositionReadout
      frameLabel="Frame 72"
      mode={mode}
      onToggle={toggle}
      timeLabel={timeLabel}
    />
  );
}

function LocalizedFrameReadout() {
  const t = useT();
  return (
    <ViewerPositionReadout
      frameLabel={t("preview.positionFrame", { frame: "358" })}
      mode="frame"
      onToggle={() => {}}
      timeLabel="0:03"
    />
  );
}

describe("ViewerPositionReadout", () => {
  it("switches the displayed value and keeps the choice during the viewer session", async () => {
    await act(() => {
      root.render(
        <LocaleProvider initialPreference="en">
          <TestReadout />
        </LocaleProvider>,
      );
    });

    const readout = host.querySelector<HTMLButtonElement>(".preview-position-readout")!;
    expect(readout.textContent).toBe("0:03");
    expect(readout.getAttribute("data-hover-tip")).toBe("Switch time format");
    await act(() => readout.click());
    expect(readout.textContent).toBe("Frame 72");

    await act(() => {
      root.render(
        <LocaleProvider initialPreference="en">
          <TestReadout timeLabel="0:04" />
        </LocaleProvider>,
      );
    });
    expect(readout.textContent).toBe("Frame 72");
  });

  it("shows the frame number without an ordinal prefix and tips the format switch", async () => {
    await act(() => {
      root.render(
        <LocaleProvider initialPreference="zh-CN">
          <LocalizedFrameReadout />
        </LocaleProvider>,
      );
    });

    const readout = host.querySelector<HTMLButtonElement>(".preview-position-readout")!;
    expect(readout.textContent).toBe("358 帧");
    expect(readout.getAttribute("data-hover-tip")).toBe("切换时间格式");
  });

  it("follows the selected mode for the position and the total label alike", () => {
    expect(viewerPositionLabel("time", "0:12", "288 frames")).toBe("0:12");
    expect(viewerPositionLabel("frame", "0:12", "288 frames")).toBe("288 frames");
  });

  it("calculates the zero-based video frame from time and the probed frame rate", () => {
    expect(frameNumberAtTime(3, 24)).toBe(72);
    expect(frameNumberAtTime(3, null)).toBe(90);
    expect(frameNumberAtTime(-1, 24)).toBe(0);
    expect(frameNumberAtTime(Number.NaN, 24)).toBe(0);
  });
});
