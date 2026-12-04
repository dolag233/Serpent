import { describe, expect, it, vi } from "vitest";

import {
  clampScrubTime,
  formatVideoClockTime,
  isEditableKeyboardTarget,
  isTypingKeyboardTarget,
  isVideoPlaybackRateMenuTarget,
  matchVideoPlaybackSeekKey,
  matchVideoPlaybackRateKey,
  nextFrameSeekTime,
  nextKeyboardSeekBase,
  nextPlaybackIntent,
  parsePlaybackRate,
  resolveFrameStepSeconds,
  scrubRatioFromClientX,
  scrubRatioFromTime,
  scrubTimeFromRatio,
  shouldHandleVideoSpaceKey,
  stepVideoPlaybackRate,
  VIDEO_FRAME_STEP_SECONDS,
  VIDEO_PLAYBACK_RATES,
  VIDEO_SKIP_SECONDS,
  videoSeekDeltaSeconds,
  videoWheelSeekTime,
  playbackRateAfterWheelSteps,
  applyMediaAutoplayIntent,
  shouldAutoStartMediaPlayback,
} from "../../src/renderer/video-player-controls";

describe("VIDEO_PLAYBACK_RATES", () => {
  it("lists 0.25x through 4x as selectable steps", () => {
    expect(VIDEO_PLAYBACK_RATES).toEqual([0.25, 0.5, 1, 1.5, 2, 4]);
  });
});

describe("nextPlaybackIntent", () => {
  it("plays when paused and pauses when playing", () => {
    expect(nextPlaybackIntent(true)).toBe("play");
    expect(nextPlaybackIntent(false)).toBe("pause");
  });
});

describe("parsePlaybackRate", () => {
  it("accepts known rates and falls back to 1", () => {
    expect(parsePlaybackRate("1.5")).toBe(1.5);
    expect(parsePlaybackRate("0.25")).toBe(0.25);
    expect(parsePlaybackRate("4")).toBe(4);
    expect(parsePlaybackRate("0.5")).toBe(0.5);
    expect(parsePlaybackRate("9")).toBe(1);
    expect(parsePlaybackRate("0.75")).toBe(1);
    expect(parsePlaybackRate("nope")).toBe(1);
  });
});

describe("isTypingKeyboardTarget", () => {
  it("blocks text inputs and textareas but not viewer chrome select", () => {
    expect(isTypingKeyboardTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingKeyboardTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingKeyboardTarget({ tagName: "SELECT" })).toBe(false);
    expect(isTypingKeyboardTarget({ tagName: "DIV" })).toBe(false);
  });
});

describe("isEditableKeyboardTarget", () => {
  it("detects input, textarea, select, and contenteditable", () => {
    expect(isEditableKeyboardTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableKeyboardTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableKeyboardTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableKeyboardTarget({ tagName: "DIV", isContentEditable: true })).toBe(
      true,
    );
    expect(isEditableKeyboardTarget({ tagName: "DIV" })).toBe(false);
    expect(isEditableKeyboardTarget(null)).toBe(false);
  });

  it("treats targets inside a dialog as editable", () => {
    expect(
      isEditableKeyboardTarget({
        tagName: "DIV",
        closest: (selector) =>
          selector === '[role="dialog"]' ? {} : null,
      }),
    ).toBe(true);
  });
});

describe("shouldHandleVideoSpaceKey", () => {
  it("handles Space when not typing and not repeating", () => {
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        code: "Space",
        repeat: false,
        target: { tagName: "DIV" },
      }),
    ).toBe(true);
  });

  it("ignores repeats, non-space keys, and editable targets", () => {
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        repeat: true,
        target: { tagName: "DIV" },
      }),
    ).toBe(false);
    expect(
      shouldHandleVideoSpaceKey({
        key: "Enter",
        repeat: false,
        target: { tagName: "DIV" },
      }),
    ).toBe(false);
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        repeat: false,
        target: { tagName: "INPUT" },
      }),
    ).toBe(false);
  });

  it("owns Space from focused viewer controls", () => {
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        repeat: false,
        target: { tagName: "BUTTON" },
      }),
    ).toBe(true);
  });

  it("leaves Space to the rate listbox so options can be chosen", () => {
    expect(
      isVideoPlaybackRateMenuTarget({ tagName: "BUTTON", role: "option" }),
    ).toBe(true);
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        repeat: false,
        target: {
          tagName: "BUTTON",
          closest: (selector: string) =>
            selector === '[role="listbox"]' ? {} : null,
        },
      }),
    ).toBe(false);
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        repeat: false,
        target: {
          tagName: "BUTTON",
          closest: (selector: string) =>
            selector === '[aria-haspopup="listbox"]' ? {} : null,
        },
      }),
    ).toBe(false);
  });

  it("owns Space after the video scrubber receives focus", () => {
    expect(
      shouldHandleVideoSpaceKey({
        key: " ",
        code: "Space",
        repeat: false,
        target: { tagName: "DIV", role: "slider" },
      }),
    ).toBe(true);
  });
});

describe("matchVideoPlaybackSeekKey / videoSeekDeltaSeconds (Serpent-sk1)", () => {
  const base = {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: "DIV" } as const,
  };

  it("maps D/F to previous/next frame (Serpent-soii)", () => {
    expect(matchVideoPlaybackSeekKey({ ...base, key: "d" })).toEqual({
      kind: "frame",
      direction: -1,
    });
    expect(
      matchVideoPlaybackSeekKey({ ...base, key: "F" }),
    ).toEqual({
      kind: "frame",
      direction: 1,
    });
    expect(
      videoSeekDeltaSeconds({ kind: "frame", direction: -1 }),
    ).toBeCloseTo(-VIDEO_FRAME_STEP_SECONDS);
    expect(
      videoSeekDeltaSeconds({ kind: "frame", direction: 1 }),
    ).toBeCloseTo(VIDEO_FRAME_STEP_SECONDS);
  });

  it("continues stepping frames and seeking when frame or Ctrl+Arrow keys are held", () => {
    expect(matchVideoPlaybackSeekKey({ ...base, key: "d", repeat: true })).toEqual({
      kind: "frame",
      direction: -1,
    });
    expect(matchVideoPlaybackSeekKey({ ...base, key: "f", repeat: true })).toEqual({
      kind: "frame",
      direction: 1,
    });
    expect(matchVideoPlaybackSeekKey({
      ...base,
      key: "ArrowLeft",
      ctrlKey: true,
      repeat: true,
    })).toEqual({ kind: "skip", direction: -1 });
    expect(matchVideoPlaybackSeekKey({
      ...base,
      key: "ArrowRight",
      ctrlKey: true,
      repeat: true,
    })).toEqual({ kind: "skip", direction: 1 });
  });

  it("continues a held Ctrl+Arrow from the last commanded time", () => {
    expect(nextKeyboardSeekBase(1, { time: 5, at: 1000 }, 1300)).toBe(5);
    expect(nextKeyboardSeekBase(1, { time: 5, at: 1000 }, 2300)).toBe(1);
    expect(nextKeyboardSeekBase(1, null, 1300)).toBe(1);
  });

  it("matches D/F by physical code even when IME sets key to Process", () => {
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "Process",
        code: "KeyD",
      }),
    ).toEqual({ kind: "frame", direction: -1 });
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "Process",
        code: "KeyF",
      }),
    ).toEqual({ kind: "frame", direction: 1 });
  });

  it("still matches D/F when focus is on a viewer rate select", () => {
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "d",
        target: { tagName: "SELECT" },
      }),
    ).toEqual({ kind: "frame", direction: -1 });
  });

  it("maps Ctrl+Arrow to ±2s skips and ignores Cmd+Arrow", () => {
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "ArrowRight",
        ctrlKey: true,
      }),
    ).toEqual({ kind: "skip", direction: 1 });
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "ArrowLeft",
        ctrlKey: true,
      }),
    ).toEqual({ kind: "skip", direction: -1 });
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "ArrowRight",
        metaKey: true,
      }),
    ).toBeNull();
    expect(videoSeekDeltaSeconds({ kind: "skip", direction: 1 })).toBe(
      VIDEO_SKIP_SECONDS,
    );
    expect(videoSeekDeltaSeconds({ kind: "skip", direction: -1 })).toBe(
      -VIDEO_SKIP_SECONDS,
    );
  });

  it("ignores D/F while typing and ignores plain arrows", () => {
    expect(
      matchVideoPlaybackSeekKey({
        ...base,
        key: "d",
        target: { tagName: "INPUT" },
      }),
    ).toBeNull();
    expect(
      matchVideoPlaybackSeekKey({ ...base, key: "ArrowLeft" }),
    ).toBeNull();
  });

  it("clamps a stepped seek into [0, duration]", () => {
    const delta = videoSeekDeltaSeconds({ kind: "skip", direction: -1 });
    expect(clampScrubTime(0.5 + delta, 10)).toBe(0);
    expect(clampScrubTime(9 + VIDEO_SKIP_SECONDS, 10)).toBe(10);
  });
});

describe("matchVideoPlaybackRateKey / stepVideoPlaybackRate (Serpent-soii)", () => {
  const base = {
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: { tagName: "DIV" } as const,
  };

  it("maps X slower and C faster within discrete rates", () => {
    expect(matchVideoPlaybackRateKey({ ...base, key: "x" })).toBe("slower");
    expect(matchVideoPlaybackRateKey({ ...base, key: "C" })).toBe("faster");
    expect(stepVideoPlaybackRate(1, "faster")).toBe(1.5);
    expect(stepVideoPlaybackRate(1, "slower")).toBe(0.5);
    expect(stepVideoPlaybackRate(0.25, "slower")).toBe(0.25);
    expect(stepVideoPlaybackRate(4, "faster")).toBe(4);
  });

  it("ignores auto-repeat for playback-rate actions", () => {
    expect(matchVideoPlaybackRateKey({ ...base, key: "c", repeat: true })).toBeNull();
  });

  it("matches X/C by physical code under IME Process keys", () => {
    expect(
      matchVideoPlaybackRateKey({ ...base, key: "Process", code: "KeyX" }),
    ).toBe("slower");
    expect(
      matchVideoPlaybackRateKey({ ...base, key: "Process", code: "KeyC" }),
    ).toBe("faster");
  });

  it("ignores X/C while typing", () => {
    expect(
      matchVideoPlaybackRateKey({
        ...base,
        key: "c",
        target: { tagName: "TEXTAREA" },
      }),
    ).toBeNull();
  });
});

describe("resolveFrameStepSeconds / nextFrameSeekTime", () => {
  it("uses probe fps when available", () => {
    expect(resolveFrameStepSeconds(24)).toBeCloseTo(1 / 24);
    expect(resolveFrameStepSeconds(null)).toBe(VIDEO_FRAME_STEP_SECONDS);
  });

  it("steps one frame and clamps", () => {
    expect(nextFrameSeekTime(1, 10, 1, 1 / 30)).toBeCloseTo(1 + 1 / 30);
    expect(nextFrameSeekTime(0.01, 10, -1, 1 / 30)).toBe(0);
  });
});

describe("scrubRatioFromClientX", () => {
  it("maps a pointer position to a 0..1 ratio along the track", () => {
    expect(
      scrubRatioFromClientX(50, { left: 0, width: 200 }),
    ).toBeCloseTo(0.25);
    expect(
      scrubRatioFromClientX(200, { left: 100, width: 200 }),
    ).toBeCloseTo(0.5);
  });

  it("clamps to the track bounds before and after the ends", () => {
    expect(scrubRatioFromClientX(-50, { left: 0, width: 200 })).toBe(0);
    expect(scrubRatioFromClientX(9999, { left: 0, width: 200 })).toBe(1);
  });

  it("returns 0 for a zero-width or invalid track", () => {
    expect(scrubRatioFromClientX(50, { left: 0, width: 0 })).toBe(0);
    expect(scrubRatioFromClientX(50, { left: 0, width: Number.NaN })).toBe(0);
  });
});

describe("scrubTimeFromRatio", () => {
  it("scales a 0..1 ratio by duration", () => {
    expect(scrubTimeFromRatio(0.5, 100)).toBe(50);
    expect(scrubTimeFromRatio(0, 100)).toBe(0);
    expect(scrubTimeFromRatio(1, 100)).toBe(100);
  });

  it("clamps out-of-range ratios and non-finite durations", () => {
    expect(scrubTimeFromRatio(-1, 100)).toBe(0);
    expect(scrubTimeFromRatio(2, 100)).toBe(100);
    expect(scrubTimeFromRatio(0.5, 0)).toBe(0);
    expect(scrubTimeFromRatio(0.5, Number.NaN)).toBe(0);
  });
});

describe("scrubRatioFromTime", () => {
  it("inverts scrubTimeFromRatio for rendering fill/thumb position", () => {
    expect(scrubRatioFromTime(50, 100)).toBeCloseTo(0.5);
    expect(scrubRatioFromTime(0, 100)).toBe(0);
    expect(scrubRatioFromTime(100, 100)).toBe(1);
  });

  it("is 0 for a zero/invalid duration or non-finite current time", () => {
    expect(scrubRatioFromTime(50, 0)).toBe(0);
    expect(scrubRatioFromTime(Number.NaN, 100)).toBe(0);
  });

  it("clamps past the end of the track (e.g. rounding at the last frame)", () => {
    expect(scrubRatioFromTime(150, 100)).toBe(1);
  });
});

describe("clampScrubTime", () => {
  it("clamps a seek target to [0, duration]", () => {
    expect(clampScrubTime(-5, 100)).toBe(0);
    expect(clampScrubTime(150, 100)).toBe(100);
    expect(clampScrubTime(40, 100)).toBe(40);
  });

  it("returns 0 for a zero/invalid duration or non-finite time", () => {
    expect(clampScrubTime(40, 0)).toBe(0);
    expect(clampScrubTime(Number.NaN, 100)).toBe(0);
  });
});

describe("formatVideoClockTime", () => {
  it("formats seconds as mm:ss", () => {
    expect(formatVideoClockTime(0)).toBe("0:00");
    expect(formatVideoClockTime(5)).toBe("0:05");
    expect(formatVideoClockTime(65)).toBe("1:05");
    expect(formatVideoClockTime(599)).toBe("9:59");
  });

  it("grows to h:mm:ss past one hour", () => {
    expect(formatVideoClockTime(3661)).toBe("1:01:01");
  });

  it("falls back to 0:00 for negative or non-finite input", () => {
    expect(formatVideoClockTime(-1)).toBe("0:00");
    expect(formatVideoClockTime(Number.NaN)).toBe("0:00");
    expect(formatVideoClockTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

describe("shouldAutoStartMediaPlayback", () => {
  it("starts after a preload surface is promoted, not while hidden or after a user pause", () => {
    expect(
      shouldAutoStartMediaPlayback({ autoPlay: false, userPaused: false }),
    ).toBe(false);
    expect(
      shouldAutoStartMediaPlayback({ autoPlay: true, userPaused: false }),
    ).toBe(true);
    expect(
      shouldAutoStartMediaPlayback({ autoPlay: true, userPaused: true }),
    ).toBe(false);
  });
});

describe("applyMediaAutoplayIntent", () => {
  it("calls play when promoting a paused element, and pause when hiding it", () => {
    const play = vi.fn(() => Promise.resolve());
    const pause = vi.fn();
    const media = { paused: true, play, pause };
    applyMediaAutoplayIntent(media, true);
    expect(play).toHaveBeenCalledOnce();
    expect(pause).not.toHaveBeenCalled();

    media.paused = false;
    play.mockClear();
    applyMediaAutoplayIntent(media, false);
    expect(pause).toHaveBeenCalledOnce();
    expect(play).not.toHaveBeenCalled();
  });

  it("does not call play again when the element is already playing", () => {
    const play = vi.fn(() => Promise.resolve());
    const media = { paused: false, play, pause: vi.fn() };
    applyMediaAutoplayIntent(media, true);
    expect(play).not.toHaveBeenCalled();
  });
});

describe("video seek jump and wheel steps", () => {
  const percent = { mode: "percent" as const, seconds: 2, percent: 10 };

  it("jumps by a share of the duration in percent mode", () => {
    expect(videoSeekDeltaSeconds(
      { kind: "skip", direction: 1 },
      undefined,
      percent,
      80,
    )).toBe(8);
    expect(videoSeekDeltaSeconds(
      { kind: "skip", direction: -1 },
      undefined,
      percent,
      80,
    )).toBe(-8);
  });

  it("moves one configured jump per wheel notch", () => {
    expect(videoWheelSeekTime(10, 80, -1, percent)).toBe(18);
    expect(videoWheelSeekTime(10, 80, 1, percent)).toBe(2);
    expect(videoWheelSeekTime(0, 80, 1, percent)).toBe(0);
  });

  it("steps playback rate one notch at a time and stops at the ends", () => {
    expect(playbackRateAfterWheelSteps(1, -1)).toBe(1.5);
    expect(playbackRateAfterWheelSteps(1, 1)).toBe(0.5);
    expect(playbackRateAfterWheelSteps(4, -2)).toBe(4);
    expect(playbackRateAfterWheelSteps(0.25, 3)).toBe(0.25);
  });
});
