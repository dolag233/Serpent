# Media Format Support Guide

This guide is for developers working on Serpent itself. Adding an extension to one list only makes one entry point recognize it; a format is supported only after import, thumbnails, the viewer, filters, and related protocols are checked.

Since 0.4.3, Serpent routes `.heic` and `.heif` stills through FFmpeg for thumbnails and viewer images. Test both decoded outputs. Reading dimensions alone does not verify HEVC decoding.

## 1. Start with the shared registry

Inspect and update `src/shared/media-formats.ts`, and `src/shared/audio-media.ts` when applicable:

- Add images to the appropriate `IMAGE_EXTENSIONS` decoder set. Do not route RAW through an ordinary image decoder by accident.
- Add video, model, and document formats to their corresponding registries.
- Treat alias extensions for the same bitstream as one format. JFIF is a JPEG bitstream, so `.jfif` uses `image/jpeg`; it is not a new image codec.
- Extension matching must be case-insensitive, and registry helpers should accept both filenames and extension strings.

After changing the registry, do not create a second hard-coded extension list in the UI or Worker.

## 2. Check every consumer

Use `rg` to search for the old extensions, MIME strings, `endsWith`, `includes`, and format dispatch points. Check each applicable path:

| Path | Main locations | What to verify |
| --- | --- | --- |
| Import recognition | `src/worker/library-service.ts`, import strategies | Discovery, indexing, rescans, deletion, and clear handling of corrupt/unsupported files |
| Format filters | `src/renderer/format-filter-presets.ts` | Generated from the shared registry; add a regression test |
| Thumbnails | Worker thumbnail/media decoders | Decoder, bounds, animation/multi-frame, and corrupt-file behavior |
| Viewer | `src/shared/preview-policy.ts`, viewer components | Source passthrough vs. full-resolution derived image; never present a thumbnail as the original |
| MIME/protocol | `src/main/index.ts`, preload, shared protocol | Correct MIME for artifacts, remote assets, and plugin context with runtime validation |
| Sequences/color | sequence and image color-space modules | Only formats with the relevant capability enter these paths |
| External ecosystems | Eagle/Billfish, plugins, remote import | Candidate extensions, URL MIME, and saved preview behavior agree |

Chromium native rendering is an optimization, not sufficient proof of product support. Formats Chromium cannot render should use bounded thumbnails and a separate full-resolution decoder path.

## 3. Implementation order

1. Decide whether the addition is a codec, container, or alias extension; record MIME, decoder, and fallback semantics.
2. Update the shared registry and its pure-function tests.
3. Correct import, Worker decoding, preview policy, filters, main-process protocol, and plugin/remote entry points one by one.
4. For animation, multi-frame, RAW, HDR, or 3D, define viewer semantics first: playback, first frame, frame controls, color space, missing materials, and so on.
5. Update this developer documentation and the human acceptance checklist. “The backend library can theoretically read it” is not evidence of support.

`.blend` is not in the product format table: there is no reliable public mesh parser for Blender 3–4.x, and Serpent does not bundle Blender. Files can still be imported and show as an unknown type. Export glTF or FBX from Blender when a 3D preview is needed. FBX / OBJ / glTF / GLB / STL still use the WebGL viewer.

### RAW thumbnails, viewer images, and tone

- Thumbnails first try a bounded embedded JPEG, falling back to OIIO / LibRaw when it cannot be read. This fast path is not a full-size RAW decode and does not cover every RAW container.
- `viewer_image` performs a separate full-resolution decode. RAW now produces quality-95 JPEG (`image/jpeg`) instead of PNG, without changing the RAW source. Consumers must honor the artifact MIME and file type rather than assuming `viewer_image` means `image/png`.
- RAW keeps the decoder's default sRGB display path rather than applying the OCIO display transform used for other professional images. ARW viewer images use PPG demosaicing with automatic brightness disabled; a readable embedded camera JPEG guides a shared tone curve. Other RAW formats do not use this ARW tone matching.
- Viewer-image caches update by generator version. Tests must check actual decoding, full-resolution dimensions, MIME, and file headers. A displayed thumbnail does not prove the RAW viewer image has finished, and ARW timing or tone results must not be generalized to all RAW formats.

### Model transparency and display settings

Both the model viewer and offscreen card previews must retain texture alpha rather than baking transparent regions onto a dark background. Base-color alpha handling after FBX conversion lives in `src/renderer/3d-viewer/base-color-alpha.ts` and needs checking alongside the other material display modes. **Double-sided** applies to material, flat, and wireframe modes. Double-sided and statistics-panel choices live in viewer preferences and do not alter the source model.

## 4. Test matrix

Prepare fixtures in temporary directories; never commit personal absolute paths or real user data. Cover:

- valid content, upper/mixed-case extensions, non-ASCII paths, and long filenames;
- corrupt/truncated files and extension/content mismatches;
- format-specific capabilities such as transparency, animation, multiple frames, RAW, or HDR when applicable;
- decoded thumbnails and viewer originals; images must satisfy `complete && naturalWidth > 0`, and videos must expose metadata and non-zero dimensions;
- search and format filters, rescan, delete/restore, remote import, and plugin entry points when applicable;
- packaged apps on macOS and Windows; missing platform evidence must be recorded as “not verified”.

Minimum checks:

```bash
npm run typecheck
npx vitest run --config vitest.config.ts tests/unit/<relevant-test>.test.ts
npm run test:unit
```

Any change to library opening, import, Worker, schema, or media storage paths must also run:

```bash
npm run test:library-availability
```

Changes crossing Renderer/preload/Main/Worker or custom media protocols require the relevant Electron E2E. After every test run, remove only temporary databases, media, screenshots, and exports created by that run and known to be safe to remove.

## 5. Definition of done

Record four columns in the development log and acceptance checklist: requirement, implementation location (`file:line`), automated test (`test:line`), and human/platform evidence. If any column is missing, report “partially complete” or “not verified”.

Related research: [Media format support research](research-media-format-support.md).

## 3D PBR material overrides, Sprite Sheets, and multimodal derivative reads

- **3D geometry metadata and PBR material override pipeline**: `model-file-metadata.ts` extracts triangle, vertex, material, and companion-texture counts on demand, falling back to an unlit magenta shader when textures are missing. Material overrides support both `metallic-roughness` and `specular-glossiness` workflows, library texture asset bindings or cached external texture tokens (`model-material-texture-cache`), and `0..1` scalar factors, triggering offscreen 3D thumbnail regeneration and exposing `asset.model-materials.{get,set,reset}`.
- **Sprite Sheet metadata**: Stored in `asset_metadata.sprite_sheet` as `{ rows, cols, frameCount, fps }` and projected consistently onto viewer state and `AssetSummary.spriteSheet`.
- **Bounded multimodal derivative reads (`asset.derivative.read`)**: Domain C host handlers resize and encode thumbnails, decoded viewer previews (including EXR `exrPlane` and color-space selection), and 3×3 timestamped video/GIF contact sheets (capped at `2048px` max edge and `4 MiB`).

## Motion Photos

Android motion photos (Honor, Xiaomi, Huawei, Samsung, Pixel, and exports from some video platforms) ship as **one file**: a complete JPEG still followed by a complete ISO-BMFF/MP4 video appended after the `FF D9` EOI. `<img>` only decodes the still and ignores the tail, so still thumbnails and viewing already work; Motion Photo support adds detection plus extraction and playback of the embedded clip.

- **Detection (`src/shared/live-photo.ts`, `findMotionPhotoTrailer`, pure byte functions)** layers declarations first (authoritative) and structure second:
  1. **XMP declaration layer**: Google Motion Photo **v1** (`GCamera:MicroVideoOffset`, video bytes counted from EOF) and the **v2 open spec** (`Container:Directory` item with `Item:Semantic="MotionPhoto"`, `Mime="video/mp4"`, `Item:Length` — the shape Samsung / newer Xiaomi / OPPO and cloud-drive "universal" exports use). A declared offset is trusted only when it lands on a valid ISO-BMFF box header, otherwise detection falls back to structure.
  2. **JPEG structure layer**: **flush** (MP4 immediately after EOI) and **padded** (vendor offline-data region between EOI and MP4, e.g. Honor's `HiHonor_OfflineData`; exact `ftyp` start within a 4 MB window plus a two-box chain check).
  3. **BMFF primary layer**: after walking a HEIC/HEIF primary's own box chain, a remaining video-brand `ftyp` chain marks the appended clip.
  Box walking supports 64-bit extended sizes and size=0-to-EOF; the video length is trimmed to the last valid box (dropping short vendor trailers ≤ 1 KiB, e.g. Samsung's 48-byte `CE1a1`). Embedded-thumbnail `FF D9` false positives inside EXIF/XMP are rejected by the box check.
- **Extraction and storage**: the `generateImageThumbnail` success path calls `tryExtractMotionPhotoArtifact` (`src/worker/library-service/domains/image-thumbnail-and-dimension-service.ts`; JPEG-family stills only, whole-file reads capped at 32 MB; failures only diagnose and never affect thumbnail success). The clip is stored as a `video_poster` artifact (`mime=video/mp4`, `generator_version=motion-live@1;brand=…`) — borrowing an existing kind so **no schema migration is needed** — and reuses the `serpent://preview` Range-capable byte stream and the `assertArtifactUsage('preview')` allowlist. The thumbnail row's `generator_version` gets a `;motion=live` marker; when a content replacement regenerates thumbnails, the image branch invalidation set includes `video_poster`.
- **Presentation**: `AssetSummary.isLivePhoto` is derived by the catalog from the thumbnail generator marker (no extra file read) and cards show a `LIVE` chip instead of the plain image chip; `getPreviewArtifact` returns `liveArtifactId` → Main maps `asset.preview.resolved.liveUrl` → the viewer's `LivePhotoOverlay` adds a LIVE control (press-and-hold ≥ 300 ms plays, release stops; a tap toggles persistent play/pause) without blocking zoom/pan/swipe.
- **Out of scope**: pairing iOS Live Photo `.JPG` + `.MOV` sidecars; HEIC-primary motion photos need a separate still-image decode path (this PR triggers extraction for JPEG-family stills only, while the detector already understands the HEIC-primary shape).
