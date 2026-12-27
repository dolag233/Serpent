import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ImageSequenceSummary, SpriteSheetMetadata } from "../shared/asset-types";
import type { PreviewResolution } from "../shared/library-api";
import {
  resolveLivePreviewMedia,
  resolveLiveVideoMuted,
  shouldPlayLiveAudio,
  shouldPlayLiveGif,
} from "./asset-card-hover-preview";
import {
  isSourceDirectGifCover,
  useStaticGifCoverUrl,
} from "./gif-static-frame-cache";
import { Icon } from "./Icons";
import { SequenceFrameCanvas } from "./SequenceFrameCanvas";
import { SpritePreviewCanvas } from "./SpritePreviewCanvas";
import { resolveSequenceFrameUrl } from "./sequence-frame-preview";
import { useCardHoverScrub } from "./use-card-hover-scrub";

interface AssetCardMediaProps {
  alt: string;
  /** Static thumbnail; shown whenever live preview is inactive or not ready. */
  coverUrl: string | null;
  /**
   * Virtual browse windows render only the current viewport and its small
   * overscan band. Those cards can ask Chromium to start decoding immediately
   * without recreating the old eager-load storm from the full-page layout.
   */
  loadImmediately?: boolean;
  /**
   * Virtual windows keep a large scroll-continuity runway mounted. Do not put
   * a media URL on those off-screen cards: Chromium's native lazy threshold is
   * large enough to start source-direct requests several screens early.
   */
  deferUntilVisible?: boolean;
  isActive: boolean;
  /**
   * Whether this card is under the pointer. Sound-bearing live previews
   * (audio play, video sound) only run on hover — primary selection keeps
   * the silent video preview and never plays audio (Serpent hover 音频工单).
   */
  hovering?: boolean;
  preview: PreviewResolution | null;
  libraryId?: string;
  sequence?: ImageSequenceSummary | null;
  spriteSheet?: SpriteSheetMetadata | null;
  spriteSourceUrl?: string | null;
  /** Serpent-2ajm: generation failed — show the cracked-file icon fallback. */
  failed?: boolean;
  /** Audio assets play in-place on hover (Serpent hover 音频工单). */
  hoverAudioPlay?: boolean;
  /** Video hover preview plays sound (defaults to muted). */
  hoverVideoSound?: boolean;
  /** Auto-play GIFs in the browse grid (on by default; hover still plays when off). */
  gifAutoPlay?: boolean;
  /** Linear gain 0..1, carried over from the viewer volume preference. */
  mediaVolume?: number;
  /** Muted flag carried over from the viewer volume preference. */
  mediaMuted?: boolean;
  /** Optional plugin-provided custom hover preview iframe mounted while hovered. */
  pluginHoverNode?: ReactNode;
  /**
   * Live video failed to play in-place (Serpent-c8a1a3). The card calls this
   * so the hover controller can request a WebM proxy fallback; the failed
   * source stays mounted with its poster until the next hover resolves.
   */
  onLiveVideoError?: () => void;
}

/**
 * Grid card media: static cover by default; GIF/video/audio play in-place when
 * active. Image sequences paint decoded thumbnails to a canvas so changing
 * frames never exposes an image loading gap.
 */
export function AssetCardMedia({
  alt,
  coverUrl,
  loadImmediately = false,
  deferUntilVisible = false,
  isActive,
  hovering = false,
  libraryId,
  preview,
  sequence,
  spriteSheet = null,
  spriteSourceUrl = null,
  failed = false,
  hoverAudioPlay = true,
  hoverVideoSound = false,
  gifAutoPlay = true,
  mediaVolume = 1,
  mediaMuted = false,
  pluginHoverNode,
  onLiveVideoError,
}: AssetCardMediaProps) {
  const isSequence =
    Boolean(sequence) && (sequence?.frameCount ?? 0) >= 3 && Boolean(libraryId);
  const shouldLoadCover =
    !deferUntilVisible || loadImmediately || isActive || hovering;
  const shouldFreezeGifCover =
    !gifAutoPlay && !hovering && isSourceDirectGifCover(coverUrl, alt);
  const resolvedCoverUrl = useStaticGifCoverUrl(
    shouldLoadCover ? coverUrl : null,
    shouldFreezeGifCover,
  );
  const live = pluginHoverNode
    ? { url: undefined, kind: null }
    : resolveLivePreviewMedia(isActive && !isSequence, preview);
  const mediaHostRef = useRef<HTMLDivElement>(null);
  const liveMediaRef = useRef<HTMLMediaElement | null>(null);
  const hoverScrubEnabled =
    hovering && (live.kind === "video" || live.kind === "audio");
  const hoverScrub = useCardHoverScrub({
    enabled: hoverScrubEnabled,
    hostRef: mediaHostRef,
    mediaRef: liveMediaRef,
  });
  const bindLiveMedia = (element: HTMLMediaElement | null) => {
    liveMediaRef.current = element;
    if (element) element.volume = mediaVolume;
  };
  const hoverPlayhead =
    hoverScrub.showPlayhead ? (
      <div aria-hidden="true" className="asset-card-hover-progress">
        <div
          className="asset-card-hover-progress-fill"
          style={{ width: `${hoverScrub.playheadPercent}%` }}
        />
      </div>
    ) : null;
  const [sequenceFrame, setSequenceFrame] = useState(0);
  // Serpent-2ajm: a failed image load must never paint the browser's broken
  // image glyph — fall back to the themed file/cracked icon instead.
  const [errored, setErrored] = useState(false);
  const [coverAttempt, setCoverAttempt] = useState(0);
  const [coverUrlSeen, setCoverUrlSeen] = useState(coverUrl);
  if (coverUrlSeen !== coverUrl) {
    setCoverUrlSeen(coverUrl);
    setErrored(false);
    setCoverAttempt(0);
  }
  const retryCover = () => {
    if (coverAttempt < 2) {
      setCoverAttempt((current) => current + 1);
      return;
    }
    setErrored(true);
  };
  const withCoverAttempt = (url: string | null): string | null => {
    if (!url || coverAttempt === 0) return url;
    const join = url.includes("?") ? "&" : "?";
    return `${url}${join}retry=${coverAttempt}`;
  };
  // A card without a cover yet (still decoding, deferred off-screen, or waiting
  // for its first page) stays blank rather than showing a file glyph: the empty
  // frame already reads as "not there yet", and the glyph made a momentarily
  // empty card look like a broken one. A genuine generation/decode failure keeps
  // the cracked-file icon — that is an error, not a placeholder.
  const fallbackIcon = failed ? (
    <Icon name="broken-file" size={28} />
  ) : null;

  useEffect(() => {
    if (!isActive || !isSequence || !sequence) return;
    const timer = window.setInterval(
      () =>
        setSequenceFrame((current) => (current + 1) % sequence.frames.length),
      1000 / Math.max(1, sequence.fps),
    );
    return () => window.clearInterval(timer);
  }, [isActive, isSequence, sequence]);

  if (isSequence && sequence && libraryId) {
    const sequenceUrl = sequence.frames[0]
      ? (resolveSequenceFrameUrl(libraryId, sequence.frames[0]) ?? coverUrl)
      : coverUrl;
    const visibleSequenceUrl = withCoverAttempt(shouldLoadCover ? sequenceUrl : null);
    if (!isActive) {
      return (
        <div className="asset-card-media" ref={mediaHostRef}>
          {visibleSequenceUrl && !errored ? (
            <img
              alt={alt}
              className="asset-thumbnail"
              decoding="async"
              fetchPriority={loadImmediately ? "high" : "auto"}
              loading={loadImmediately ? "eager" : "lazy"}
              onError={retryCover}
              src={visibleSequenceUrl}
            />
          ) : (
            fallbackIcon
          )}
        </div>
      );
    }
    return (
      <div className="asset-card-media" ref={mediaHostRef}>
        {visibleSequenceUrl && !errored ? (
          <img
            alt={alt}
            className="asset-thumbnail sequence-card-cover-hidden"
            onError={retryCover}
            src={visibleSequenceUrl}
          />
        ) : (
          fallbackIcon
        )}
        <SequenceFrameCanvas
          alt={alt}
          fallbackUrl={visibleSequenceUrl}
          frameIndex={sequenceFrame % sequence.frames.length}
          frames={sequence.frames}
          libraryId={libraryId}
        />
      </div>
    );
  }

  if (spriteSheet && !pluginHoverNode) {
    const idleSpriteUrl = withCoverAttempt(shouldLoadCover ? coverUrl : null);
    const activeSpriteUrl = isActive ? (spriteSourceUrl ?? idleSpriteUrl) : idleSpriteUrl;
    return (
      <div className="asset-card-media" ref={mediaHostRef}>
        {idleSpriteUrl && !errored ? (
          <img
            alt={alt}
            className="asset-thumbnail sequence-card-cover-hidden"
            decoding="async"
            fetchPriority={loadImmediately ? "high" : "auto"}
            loading={loadImmediately ? "eager" : "lazy"}
            onError={retryCover}
            src={idleSpriteUrl}
          />
        ) : (
          fallbackIcon
        )}
        {activeSpriteUrl && (
          <SpritePreviewCanvas
            alt={alt}
            playing={isActive}
            sprite={spriteSheet}
            src={activeSpriteUrl}
          />
        )}
      </div>
    );
  }

  const visibleCoverUrl = withCoverAttempt(resolvedCoverUrl);
  return (
    <div className="asset-card-media" ref={mediaHostRef}>
      {visibleCoverUrl && !errored ? (
        <img
          alt={alt}
          className="asset-thumbnail"
          decoding="async"
          fetchPriority={loadImmediately ? "high" : "auto"}
          loading={loadImmediately ? "eager" : "lazy"}
          onError={retryCover}
          src={visibleCoverUrl}
        />
      ) : (
        fallbackIcon
      )}
      {live.kind === "gif" && live.url && shouldPlayLiveGif({ hovering, gifAutoPlay }) ? (
        <img
          alt=""
          className="asset-card-media-live"
          decoding="async"
          src={live.url}
        />
      ) : null}
      {live.kind === "video" && live.url ? (
        <video
          autoPlay={!hovering}
          className="asset-card-media-live"
          loop
          muted={resolveLiveVideoMuted({
            hovering,
            hoverVideoSound,
            mediaMuted,
          })}
          onError={() => onLiveVideoError?.()}
          playsInline
          poster={preview?.posterUrl}
          preload="metadata"
          ref={bindLiveMedia}
          src={live.url}
        />
      ) : null}
      {live.kind === "audio" && live.url && shouldPlayLiveAudio({ hovering, hoverAudioPlay }) ? (
        <audio
          autoPlay={false}
          className="asset-card-media-live"
          loop
          muted={mediaMuted}
          preload="metadata"
          ref={bindLiveMedia}
          src={live.url}
        />
      ) : null}
      {pluginHoverNode ?? null}
      {hoverPlayhead}
    </div>
  );
}
