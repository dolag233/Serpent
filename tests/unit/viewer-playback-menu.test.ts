import { describe, expect, it } from "vitest";

import { viewerShowsPlaybackMenu } from "../../src/renderer/viewer-quick-settings-menu";

describe("viewerShowsPlaybackMenu", () => {
  it("gives video, GIF/sprite, and sequence seek, speed, and frame-step", () => {
    expect(viewerShowsPlaybackMenu({ mediaType: "video" })).toEqual({
      seek: true,
      rate: true,
      frame: true,
    });
    expect(viewerShowsPlaybackMenu({ mediaType: "image", gif: true })).toEqual({
      seek: true,
      rate: true,
      frame: true,
    });
    expect(viewerShowsPlaybackMenu({ mediaType: "image", sequence: true })).toEqual({
      seek: true,
      rate: true,
      frame: true,
    });
  });

  it("gives audio seek without speed or frame-step", () => {
    expect(viewerShowsPlaybackMenu({ mediaType: "audio" })).toEqual({
      seek: true,
      rate: false,
      frame: false,
    });
  });

  it("hides playback on viewers that do not use the jump setting", () => {
    for (const mediaType of ["image", "model", "font", "document", "text", "other"]) {
      expect(viewerShowsPlaybackMenu({ mediaType })).toBeNull();
    }
    expect(viewerShowsPlaybackMenu({ mediaType: null })).toBeNull();
  });
});
