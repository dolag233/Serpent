import { describe, expect, it } from "vitest";

import { classifyViewerOpenFailure } from "../../src/renderer/viewer-open-failure";

describe("viewer open failure classification", () => {
  it("distinguishes damaged, decode, unsupported, missing, and memory failures", () => {
    expect(classifyViewerOpenFailure({ errorCode: "IMAGE_CORRUPT" })).toBe("damaged");
    expect(classifyViewerOpenFailure({ errorCode: "MEDIA_PROCESSING_FAILED" })).toBe("damaged");
    expect(classifyViewerOpenFailure({ errorCode: "SHARP_UNAVAILABLE" })).toBe("decode");
    expect(classifyViewerOpenFailure({ errorCode: "UNSUPPORTED_FORMAT" })).toBe("unsupported");
    expect(classifyViewerOpenFailure({ status: "missing" })).toBe("missing");
    expect(classifyViewerOpenFailure({ reason: "SOURCE_NOT_FOUND" })).toBe("missing");
    expect(classifyViewerOpenFailure({ errorCode: "ENOMEM" })).toBe("memory");
  });

  it("does not infer a detailed cause from an unknown code", () => {
    expect(classifyViewerOpenFailure({ errorCode: "SOME_NEW_FAILURE" })).toBe("generic");
    expect(classifyViewerOpenFailure({ unsupported: true })).toBe("unsupported");
  });
});
