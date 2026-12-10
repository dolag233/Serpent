// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../src/renderer/i18n";
import {
  ViewerPositionReadout,
  frameNumberAtTime,
  useViewerPositionMode,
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

  it("calculates the zero-based video frame from time and the probed frame rate", () => {
    expect(frameNumberAtTime(3, 24)).toBe(72);
    expect(frameNumberAtTime(3, null)).toBe(90);
    expect(frameNumberAtTime(-1, 24)).toBe(0);
    expect(frameNumberAtTime(Number.NaN, 24)).toBe(0);
  });
});
