import { describe, expect, it } from "vitest";

import {
  findMotionPhotoTrailer,
} from "../../src/shared/live-photo";
import {
  FORMAT_LIVE_PHOTO_TOKEN,
  expandFormatFilterTokens,
  formatFilterHasLivePhotoToken,
} from "../../src/shared/text-media";
import { buildCatalogFilterWhere } from "../../src/worker/catalog-read";
import {
  livePhotoOnHoldElapsed,
  livePhotoOnRelease,
  resolveLivePhotoControlPosition,
} from "../../src/renderer/live-photo-overlay";

function box(type: string, payload: Buffer): Buffer {
  const output = Buffer.alloc(8 + payload.length);
  output.writeUInt32BE(output.length, 0);
  output.write(type, 4, "ascii");
  payload.copy(output, 8);
  return output;
}

function minimalFtyp(): Buffer {
  // Self-consistent ISO-BMFF header: 4+4+4+16+4 = 36 bytes.
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x24]),
    Buffer.from("ftypisom", "ascii"),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from("isomiso2avc1mp41", "ascii"),
    Buffer.alloc(4),
  ]);
}

/** Two-box chain for the padded layout (ftyp + free at a consistent offset). */
function mp4Chain(): Buffer {
  return Buffer.concat([minimalFtyp(), box("free", Buffer.alloc(0))]);
}

/** SOI + APP0 + fake scan data (FF00-stuffed) + EOI [+ trailer]. */
function jpegThen(trailer: Buffer | null): Buffer {
  const head = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.alloc(14),
    Buffer.from([0x30, 0xff, 0x00, 0x40, 0x50, 0xff, 0x00]),
    Buffer.from([0xff, 0xd9]),
  ]);
  return Buffer.concat([head, trailer ?? Buffer.alloc(0)]);
}

describe("findMotionPhotoTrailer — flush layout (Honor 1.jpg)", () => {
  it("detects a bare ftyp trailer after the EOI", () => {
    const buffer = jpegThen(mp4Chain());
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.brand).toBe("isom");
    expect(trailer!.paddingBytes).toBe(0);
    expect(buffer[trailer!.eoiOffset]).toBe(0xff);
    expect(buffer[trailer!.eoiOffset + 1]).toBe(0xd9);
    expect(trailer!.videoStart).toBe(trailer!.eoiOffset + 2);
    expect(trailer!.videoSize).toBe(mp4Chain().length);
  });

  it("accepts a metadata (uuid) box before the ftyp within 64 KiB", () => {
    const buffer = jpegThen(Buffer.concat([
      box("uuid", Buffer.concat([Buffer.alloc(16), Buffer.from("serpent-test", "ascii")])),
      mp4Chain(),
    ]));
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.brand).toBe("isom");
  });

  it("returns null for an ordinary JPEG with no trailer", () => {
    expect(findMotionPhotoTrailer(jpegThen(null))).toBeNull();
  });

  it("returns null for trailing garbage bytes", () => {
    const buffer = jpegThen(Buffer.from("not a container at all!!", "ascii"));
    expect(findMotionPhotoTrailer(buffer)).toBeNull();
  });

  it("returns null when the declared first box overruns the buffer", () => {
    const fake = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x10, 0x00]), // claims 4 KiB
      Buffer.from("ftypisom", "ascii"),
      Buffer.alloc(16),
    ]);
    expect(findMotionPhotoTrailer(jpegThen(fake.subarray(0, 20)))).toBeNull();
  });

  it("skips an embedded thumbnail EOI whose trailer is not a box", () => {
    // Two FFD9 candidates: the first is followed by a fake header declaring a
    // box far larger than the remaining bytes (rejected by the size check),
    // the second by the real MP4. The scan must land on the second.
    const buffer = Buffer.concat([
      jpegThen(null).subarray(0, 20),
      Buffer.from([0xff, 0xd9]),
      Buffer.from([0x00, 0x00, 0x10, 0x00]), // claims 4 KiB — overruns what follows
      Buffer.from("ftypisom", "ascii"),
      Buffer.alloc(8),
      Buffer.from([0xff, 0xd9]),
      mp4Chain(),
    ]);
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.brand).toBe("isom");
  });

  it("rejects a non-ISO-BMFF trailing type (PNG opener)", () => {
    const buffer = jpegThen(Buffer.from([
      0x00, 0x00, 0x00, 0x0d,
      ...Buffer.from("IHDR", "ascii"),
      ...Buffer.alloc(16),
    ]));
    expect(findMotionPhotoTrailer(buffer)).toBeNull();
  });
});

describe("findMotionPhotoTrailer — padded layout (Honor 32.jpg)", () => {
  const vendorRegion = Buffer.concat([
    // JSON edit manifest + the `HiHonor_OfflineData` magic at its tail,
    // mirroring the real export's region between EOI and the MP4.
    Buffer.from('{"MotionPhoto":{"count":1}}', "ascii"),
    Buffer.alloc(4096, 0x20),
    Buffer.from("HiHonor_OfflineData", "ascii"),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);

  it("detects an ftyp preceded by a vendor offline-data region", () => {
    const buffer = jpegThen(Buffer.concat([vendorRegion, mp4Chain()]));
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.brand).toBe("isom");
    expect(trailer!.paddingBytes).toBe(vendorRegion.length);
    expect(trailer!.videoSize).toBe(mp4Chain().length);
  });

  it("rejects padding that exceeds the window", () => {
    const huge = Buffer.concat([
      Buffer.alloc(5 * 1024 * 1024),
      mp4Chain(),
    ]);
    expect(findMotionPhotoTrailer(jpegThen(huge))).toBeNull();
  });

  it("rejects a stray ftyp in padding without a valid box chain", () => {
    // `ftyp` appears with a plausible own header, but the next box declares
    // a size far past the remaining bytes: the two-box chain fails.
    const ftypBox = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from("ftypmp42", "ascii"),
      Buffer.from([0x00, 0x00, 0x02, 0x00]),
      Buffer.from("mp42isom", "ascii"),
      Buffer.alloc(4),
    ]); // 24 bytes, self-consistent
    const brokenNext = Buffer.concat([
      Buffer.from([0x7f, 0xff, 0xff, 0xff]), // declares ~2 GiB
      Buffer.from("moovxx", "ascii").subarray(0, 4),
      Buffer.alloc(8),
    ]);
    const fake = Buffer.concat([
      Buffer.alloc(64),
      ftypBox,
      brokenNext,
    ]);
    expect(findMotionPhotoTrailer(jpegThen(fake))).toBeNull();
  });

  it("accepts vendor padding before a self-consistent ftyp chain", () => {
    // Vendor JSON-manifest style padding: printable but not a box header.
    const padding = Buffer.from('{"MotionPhoto":{"count":1}}          ', "ascii");
    const buffer = jpegThen(Buffer.concat([padding, mp4Chain()]));
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.paddingBytes).toBe(padding.length);
    expect(trailer!.brand).toBe("isom");
  });

  it("trusts XMP MicroVideo v1 (GCamera:MicroVideoOffset from EOF)", () => {
    const video = mp4Chain();
    // Pixel-style: XMP APP declares MicroVideoOffset = video byte count.
    const xmp = Buffer.from(
      `<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ` +
      `xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description ` +
      `xmlns:GCamera="http://ns.google.com/photos/1.0/camera/" ` +
      `GCamera:MicroVideo="1" GCamera:MicroVideoVersion="1" ` +
      `GCamera:MicroVideoOffset="${video.length}" GCamera:MicroVideoPresentationTimestampUs="0"/>` +
      `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`, "utf-8",
    );
    const app1 = Buffer.concat([
      Buffer.from([0xff, 0xe1]),
      (() => { const l = Buffer.alloc(2); l.writeUInt16BE(xmp.length + 2, 0); return l; })(),
      xmp,
    ]);
    const buffer = Buffer.concat([
      Buffer.from([0xff, 0xd8]), app1, Buffer.alloc(32),
      Buffer.from([0xff, 0xd9]), video,
    ]);
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.source).toBe("xmp-microvideo");
    expect(trailer!.videoSize).toBe(video.length);
  });

  it("trusts Motion Photo v2 Container Directory (Item:Length of the video item)", () => {
    const video = mp4Chain();
    const xmp = Buffer.from(
      `<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF ` +
      `xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description ` +
      `xmlns:Container="http://ns.google.com/photos/1.0/container/" ` +
      `xmlns:Item="http://ns.google.com/photos/1.0/container/item/">` +
      `<Container:Directory><rdf:Seq>` +
      `<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li>` +
      `<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="MotionPhoto" Item:Mime="video/mp4" Item:Length="${video.length}"/></rdf:li>` +
      `</rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`, "utf-8",
    );
    const app1 = Buffer.concat([
      Buffer.from([0xff, 0xe1]),
      (() => { const l = Buffer.alloc(2); l.writeUInt16BE(xmp.length + 2, 0); return l; })(),
      xmp,
    ]);
    const buffer = Buffer.concat([
      Buffer.from([0xff, 0xd8]), app1, Buffer.alloc(32),
      Buffer.from([0xff, 0xd9]), video,
    ]);
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    expect(trailer!.source).toBe("xmp-container");
    expect(trailer!.videoSize).toBe(video.length);
  });

  it("trims a short vendor trailer after the last MP4 box (Samsung CE1a1 style)", () => {
    const video = mp4Chain();
    const samsungTrailer = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x20]),
      Buffer.from("SEC", "ascii"), Buffer.from([0x00, 0x00]),
      Buffer.alloc(34, 0x20),
      Buffer.from("CE1a1", "ascii"),
    ]);
    expect(samsungTrailer.length).toBe(48);
    const buffer = jpegThen(Buffer.concat([video, samsungTrailer]));
    const trailer = findMotionPhotoTrailer(buffer);
    expect(trailer).not.toBeNull();
    // Video length stops at the last valid box, not at EOF.
    expect(trailer!.videoSize).toBe(video.length);
  });

  it("rejects a plain HEIC primary with no appended video", () => {
    // ftyp(heic) + a meta box + mdat running to EOF (size==0 form).
    const heic = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from("ftypheic", "ascii"),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from("mif1heic", "ascii"),
      Buffer.alloc(4),
      (() => {
        const meta = Buffer.alloc(8);
        meta.writeUInt32BE(8, 0);
        meta.write("meta", 4, "ascii");
        return meta;
      })(),
      (() => {
        const mdat = Buffer.alloc(8);
        mdat.writeUInt32BE(0, 0); // 0 => box runs to EOF
        mdat.write("mdat", 4, "ascii");
        return Buffer.concat([mdat, Buffer.alloc(64)]);
      })(),
    ]);
    expect(findMotionPhotoTrailer(heic)).toBeNull();
  });

  it("rejects a bare MP4 video (not a motion photo)", () => {
    const mp4 = Buffer.concat([mp4Chain(), Buffer.alloc(512)]);
    expect(findMotionPhotoTrailer(mp4)).toBeNull();
  });

  it("rejects an MP4-like opener preceded by unprintable padding without ftyp", () => {
    // Padding whose first bytes form an unprintable box type: the chain from
    // that start fails, and there is no ftyp the padded path could target.
    const buffer = jpegThen(Buffer.concat([
      Buffer.from([0xff, 0xfe, 0x00, 0x10, 0x00, 0x20]),
      Buffer.alloc(200),
    ]));
    expect(findMotionPhotoTrailer(buffer)).toBeNull();
  });
});

describe("LivePhotoOverlay state & macOS top-left inset positioning", () => {
  it("pins playback on quick tap and stops on held release or second tap", () => {
    expect(livePhotoOnRelease("holdArming")).toBe("playingPinned");
    expect(livePhotoOnHoldElapsed("holdArming")).toBe("playingHeld");
    expect(livePhotoOnRelease("playingHeld")).toBe("idle");
    expect(livePhotoOnRelease("playingPinned")).toBe("idle");
  });

  it("insets the pill inside the visible top-left corner of letterboxed and rotated photos", () => {
    // Portrait 1800x2400 inside 800x600 viewport (fitScale = 0.25 => 450x600, imgLeft = 175, imgTop = 0)
    expect(
      resolveLivePhotoControlPosition({
        viewportWidth: 800,
        viewportHeight: 600,
        naturalWidth: 1800,
        naturalHeight: 2400,
        quarterTurns: 0,
        scale: 0.25,
        fitScale: 0.25,
        panX: 0,
        panY: 0,
      }),
    ).toEqual({ left: 187, top: 12 });

    // Landscape 2400x1800 rotated 90° (quarterTurns = 1 => disp 1800x2400, fitScale = 0.25 => 450x600)
    expect(
      resolveLivePhotoControlPosition({
        viewportWidth: 800,
        viewportHeight: 600,
        naturalWidth: 2400,
        naturalHeight: 1800,
        quarterTurns: 1,
        scale: 0.25,
        fitScale: 0.25,
        panX: 0,
        panY: 0,
      }),
    ).toEqual({ left: 187, top: 12 });

    // Zoomed past viewport bounds => clamps cleanly to (12, 12)
    expect(
      resolveLivePhotoControlPosition({
        viewportWidth: 800,
        viewportHeight: 600,
        naturalWidth: 2400,
        naturalHeight: 1800,
        quarterTurns: 0,
        scale: 1.5,
        fitScale: 0.25,
        panX: 0,
        panY: 0,
      }),
    ).toEqual({ left: 12, top: 12 });
  });
});

describe("Live photo format filter token", () => {
  it("recognizes the live token without expanding it as a literal .live extension", () => {
    expect(FORMAT_LIVE_PHOTO_TOKEN).toBe("live");
    expect(formatFilterHasLivePhotoToken("live")).toBe(true);
    expect(formatFilterHasLivePhotoToken(["png", "LIVE"])).toBe(true);
    expect(formatFilterHasLivePhotoToken("jpg, png")).toBe(false);
    expect(expandFormatFilterTokens(["live", "png"])).toEqual(["png"]);
  });

  it("emits an indexed revision_artifacts EXISTS clause for positive and excluded live filters", () => {
    const positive = buildCatalogFilterWhere([
      { field: "format", values: ["live"], exclude: false },
    ]);
    expect(positive.sql).toContain("EXISTS");
    expect(positive.sql).toContain("motion=live");
    expect(positive.sql).toContain("motion-live@");
    expect(positive.params).toEqual([]);

    const excluded = buildCatalogFilterWhere([
      { field: "format", values: ["live"], exclude: true },
    ]);
    expect(excluded.sql).toMatch(/^NOT \(/);

    const degraded = buildCatalogFilterWhere(
      [{ field: "format", values: ["live"], exclude: false }],
      { hasAiContent: true, hasAiAssetTags: true, hasRevisionArtifacts: false },
    );
    expect(degraded.sql).toBe("((0 = 1))");
  });
});
