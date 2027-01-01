import type { MediaPlaybackMode } from './media-playback-mode';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from "react";

import type {
  AssetSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SpriteSheetMetadata,
} from "../shared/asset-types";
import { isMarkdownTextName } from "../shared/text-media";
import {
  isSupportedOnlineVideoExtension,
  isSupportedOnlineWebpageExtension,
} from "../shared/media-formats";
import { OnlineVideoViewerSurface } from "./OnlineVideoViewerSurface";
import { WebpageViewerSurface } from "./WebpageViewerSurface";
import { thumbnailEventConcernsAsset } from "./thumbnail-completion-projection";
import type {
  PreviewResolution,
  SerpentLibraryApi,
} from "../shared/library-api";
import type { SerpentPluginManagerApi } from "../shared/plugin-manager-api";
import { createPluginMenuContributionContext } from "./plugin-contribution-context";
import { buildPluginViewerState } from "./plugin-context-state";
import { toMessage } from "./error-utils";
import { useLocale, useT, type TranslateFn } from "./i18n";
import { ViewerLoadingStatus } from "./viewer-loading-status";
import { ViewerFailureDetails } from "./ViewerFailureDetails";
import {
  createViewerFullscreenStageController,
  type ViewerFullscreenStageController,
} from "./viewer-fullscreen-stage";
import {
  nextDirectApprovedState,
  samePreviewPlayback,
  shouldContinuePreviewPolling,
} from "./preview-poll";
import { waitForMediaArtifactRetry } from "./media-retry";
import { Icon } from "./Icons";
import { Select } from "./ui/primitives";
import type { ViewerChromeActivitySource } from "./viewer-chrome-idle";
import {
  INITIAL_VIEWER_DRAWER_STATE,
  pointerEventIsUserMove,
  pointerInVideoTransportZone,
  pointerInViewerTopZone,
  reduceViewerDrawer,
  shouldIgnoreViewerPointerMove,
  type PointerSample,
  type ViewerDrawerEvent,
} from "./video-transport-visibility";
import { resolveViewerPrimarySurface } from "./viewer-preview-policy";
import {
  resolveViewerPlaceholderUrl,
} from "./viewer-mip-upgrade";
import {
  isRetryableSourceMediaPlaybackError,
  isTransientMediaPlaybackError,
} from "./media-seek-session";
import { VideoPlayerControls } from "./VideoPlayerControls";
import { AudioPlayerControls } from "./AudioPlayerControls";
import { TextViewerControls, type TextViewerControlsHandle } from "./TextViewerControls";
import { PdfViewerSurface } from "./PdfViewerSurface";
import { ZipArchiveViewer } from "./ZipArchiveViewer";
import { HtmlViewerSurface } from "./HtmlViewerSurface";
import { FontViewerSurface } from "./FontViewerSurface";
import { useViewerVolume } from "./use-viewer-volume";
import { ZoomableImage } from "./zoomable-preview-image";
import { useViewerChromeContrast } from "./use-viewer-chrome-contrast";
import { VIEWER_CHROME_TAB_INDEX } from "./viewer-focus-policy";
import { viewerNavigationSide } from "./viewer-navigation-hit-zone";
import { ImageSequencePlayer } from "./ImageSequencePlayer";
import { GifViewerPlayer } from "./GifViewerPlayer";
import { SpriteViewerPlayer } from "./SpriteViewerPlayer";
import {
  DEFAULT_SPRITE_SHEET,
  detectSpriteSheetFromImageUrl,
  isSpriteEligibleAsset,
} from "./sprite-sheet-playback";
import { isGifDisplayName } from "./gif-player-controls";
import {
  ViewerContextMenu,
  type ViewerContextMenuPosition,
} from "./ViewerContextMenu";
import { viewerShowsPlaybackMenu } from "./viewer-quick-settings-menu";
import type { ViewerPlaybackHandle } from "./video-player-controls";
import {
  loadVideoSeekJumpPreferences,
  saveVideoSeekJumpPreferences,
} from "./video-seek-jump-preferences";
import {
  applyViewerDisplayTransformAction,
  IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  type ViewerDisplayTransform,
} from "./viewer-display-transform";
import { PluginViewerActionButtons } from "./plugin-viewer-actions";
import { PluginViewerOverlays } from "./plugin-viewer-overlays";
import {
  findFormatViewerForAsset,
  PluginFormatViewer,
  usePluginFormatViewersState,
} from "./plugin-format-viewers";
import {
  ProxyPlaybackNotice,
  shouldShowProxyPlaybackNotice,
} from "./ProxyPlaybackNotice";
import { shouldCopyAssetOnShortcut } from "./viewer-copy-shortcut";
import { matchAssetActionKeyboardCommand } from "./asset-action-keyboard";
import { formatRuntimeShortcut } from "./shortcut-runtime";
import {
  ViewerSessionController,
  type ViewerSessionIdentity,
} from "./viewer/viewer-session-controller";
import { ShellSurface, ViewerSurface } from "./ui/surfaces";
import { ModelViewerSurface } from "./3d-viewer/viewer-surface";
import { isMacPlatform } from "./commands/command-types";
import { isBakeableStillImageFile } from "../shared/bakeable-still-image";
import {
  classifyViewerOpenFailure,
  viewerOpenFailureMessageKey,
} from "./viewer-open-failure";
import { parseFrameRateFps } from "./video-metadata-format";
import type { ViewerPositionMode } from "./viewer-position-readout";
import type { ViewerTabImages } from "./viewer-tab-images";
import type { ZoomableImageHandle } from "./zoomable-preview-image";
import type { SerpentShellApi } from "../shared/external-url";
import type { TransferredViewerSnapshot } from "../shared/multi-window";

interface AssetPreviewModalProps {
  tabImages?: ViewerTabImages;
  mediaPlaybackMode?: MediaPlaybackMode;
  onMediaPlaybackModeChange?: (mode: MediaPlaybackMode) => void;
  onMediaEnded?: (assetId: string) => void;
  api: SerpentLibraryApi;
  asset: AssetSummary;
  /** When on, quarter-turns of bakeable stills are written into the file. */
  bakeImageRotation?: boolean;
  /** Owned by a parent that survives per-asset remounts (Serpent-ayf). */
  chromeIdle: boolean;
  libraryId: string;
  onChromeActivity: (source: ViewerChromeActivitySource) => void;
  onSetColorSpace?: (assetId: string, colorSpace: string | null) => void;
  onClose(): void;
  onNext?: () => void;
  onPrevious?: () => void;
  /** Shell Info stack for 3D non-blocking notices (MODEL-004). */
  onInfoNotice?: (message: string) => void;
  pluginApi?: SerpentPluginManagerApi;
  pluginContributionRefreshKey?: string | null;
  /** Keep this viewer mounted off-screen while the next asset becomes ready. */
  preloadOnly?: boolean;
  /** Called once when the current asset has a presentable surface. */
  onPresentationReady?: () => void;
  /** Readout mode carried across assets for one viewer session. */
  positionMode?: ViewerPositionMode;
  onPositionModeChange?: (mode: ViewerPositionMode) => void;
  /** Stable element that stays fullscreen while the asset surface remounts. */
  fullscreenRootRef?: RefObject<HTMLDivElement | null>;
  /** Shared stage controller owned by the transition host across asset swaps. */
  fullscreenStage?: ViewerFullscreenStageController;
  /** Side arrows appear only when the pointer is near them. Default on. */
  navArrowsOnApproach?: boolean;
  /**
   * Which edge the pointer is in. Owned by the transition host so an asset
   * swap does not hide the arrow under a stationary pointer.
   */
  navNear?: "prev" | "next" | null;
  /** Video transport appears only when the pointer is near the bottom. Default off. */
  videoTransportOnApproach?: boolean;
  onToggleNavArrowsOnApproach?: () => void;
  onToggleVideoTransportOnApproach?: () => void;
  canTrashAsset?: boolean;
  canDiskDeleteAsset?: boolean;
  canRemoveFromCollection?: boolean;
  canPermanentDelete?: boolean;
  onTrashAsset?: () => void;
  onDiskDeleteAsset?: () => void;
  onRemoveFromCollection?: () => void;
  onPermanentDelete?: () => void;
  onOpenNetworkSettings?: () => void;
  onOnlineAssetConverted?: (asset: AssetSummary) => void;
  onOnlineFrameSaved?: (asset: AssetSummary) => void;
  onUpdateSpriteSheet?: (
    assetId: string,
    spriteSheet: SpriteSheetMetadata | null,
  ) => void;
  folders?: readonly ManagedFolderSummary[];
  linkedFolders?: readonly LinkedFolderSummary[];
  externalStatusBanner?: ViewerExternalStatusBanner | null;
  initialViewerSnapshot?: TransferredViewerSnapshot | null;
  onInitialViewerSnapshotConsumed?: (assetId: string) => void;
  onTextDirtyChange?: (dirty: boolean) => void;
}

export type ViewerExternalStatusBanner =
  | {
      readonly kind: "trashed";
      readonly onRestore: () => void;
      readonly onSwitchNext?: () => void;
    }
  | {
      readonly kind: "moved";
      readonly targetFolderName?: string | null;
      readonly onSwitchNext?: () => void;
    };

export type AssetPreviewModalHandle = {
  /** Flush text edits (and create a revision if the session changed) then close. */
  requestClose: () => Promise<void>;
  /** Snapshot live video playback time/paused state & display transform for tab transfer. */
  captureViewerSnapshot?: () => TransferredViewerSnapshot | null;
};

const PREVIEW_ERROR_KEYS: Record<string, string> = {
  FFMPEG_REQUIRED: "preview.ffmpegRequired",
  OIIO_REQUIRED: "preview.oiioRequired",
  SHARP_UNAVAILABLE: "preview.sharpUnavailable",
  MEDIA_PROCESSING_FAILED: "preview.mediaProcessingFailed",
  WEBM_PROXY_GENERATION_FAILED: "preview.mediaProcessingFailed",
  AUDIO_PROXY_GENERATION_FAILED: "preview.mediaProcessingFailed",
  UNSUPPORTED_FORMAT: "preview.unsupportedFormat",
};
function previewErrorDetail(
  errorCode: string | undefined,
  t: TranslateFn,
): string | undefined {
  if (!errorCode) return undefined;
  const key = PREVIEW_ERROR_KEYS[errorCode];
  return key ? t(key) : undefined;
}

function previewFailureMessage(
  resolution: PreviewResolution,
  t: TranslateFn,
): string {
  if (resolution.status === "pending") return t("preview.pending");
  return t(
    viewerOpenFailureMessageKey(
      classifyViewerOpenFailure({
        errorCode: resolution.errorCode,
        status: resolution.status,
      }),
    ),
  );
}

function requestFailureMessage(
  prefix: string,
  error: { message: string; reason?: string },
  t: TranslateFn,
): string {
  const actionableReason = previewErrorDetail(error.reason, t);
  if (actionableReason) {
    return t("preview.requestFailed", { prefix, detail: actionableReason });
  }
  if (error.reason) {
    return t("preview.requestFailedWithReason", {
      prefix,
      detail: error.message,
      reason: error.reason,
    });
  }
  return t("preview.requestFailed", { prefix, detail: error.message });
}

function safeRendererDiagnostic(value: string): string {
  const redacted = value.replace(
    /file:\/\/\S+|[A-Za-z]:\\\S+|\/(?:Users|home|Volumes|private|tmp)\/\S+/gu,
    "[redacted-path]",
  );
  return Array.from(redacted, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127 ? " " : character;
  })
    .join("")
    .trim()
    .slice(0, 500);
}

const VIEWER_DOUBLE_CLICK_FULLSCREEN_STAGE_SELECTOR =
  ".preview-image-viewport, .preview-video-viewport, .preview-sequence-play-stage";

const VIEWER_DOUBLE_CLICK_FULLSCREEN_EXCLUDED_SELECTOR = [
  "button",
  "input",
  "select",
  "textarea",
  "a",
  "[role='button']",
  "[role='slider']",
  "[role='menu']",
  "[role='menuitem']",
  ".preview-nav",
  ".preview-zoom-controls",
  ".preview-video-controls",
  ".sprite-viewer-controls",
  ".preview-sequence-controls",
  ".preview-chrome-fade",
  "[data-preview-notice]",
  ".preview-exr-plane-selector",
  ".preview-playback-error",
  ".preview-proxy-notice",
  ".preview-state",
  ".preview-image-error",
  ".plugin-format-viewer-panel",
].join(", ");

/**
 * Only double-clicking a media viewing stage (image, GIF, sequence, or video)
 * toggles fullscreen; interactive controls, 3D orbit reset, and text/document
 * selections keep their existing double-click semantics.
 */
export function shouldToggleViewerFullscreenOnDoubleClick(
  target: EventTarget | null,
  options: { preloadOnly: boolean },
): boolean {
  if (options.preloadOnly) return false;
  if (!(target instanceof Element)) return false;
  if (!target.closest(VIEWER_DOUBLE_CLICK_FULLSCREEN_STAGE_SELECTOR)) {
    return false;
  }
  return !target.closest(VIEWER_DOUBLE_CLICK_FULLSCREEN_EXCLUDED_SELECTOR);
}

const AssetPreviewModalContent = forwardRef<
  AssetPreviewModalHandle,
  AssetPreviewModalProps
>(function AssetPreviewModal(
  {
    api,
    tabImages,
    mediaPlaybackMode = 'repeat-one',
    onMediaPlaybackModeChange,
    onMediaEnded,
    asset,
    bakeImageRotation = false,
    chromeIdle,
    libraryId,
    onChromeActivity,
    onSetColorSpace,
    onClose,
    onNext,
    onPrevious,
    onInfoNotice,
    pluginApi,
    pluginContributionRefreshKey = null,
    preloadOnly = false,
    onPresentationReady,
    positionMode,
    onPositionModeChange,
    fullscreenRootRef,
    fullscreenStage,
    navArrowsOnApproach = true,
    navNear = null,
    videoTransportOnApproach = false,
    onToggleNavArrowsOnApproach,
    onToggleVideoTransportOnApproach,
    canTrashAsset = false,
    canDiskDeleteAsset = false,
    canRemoveFromCollection = false,
    canPermanentDelete = false,
    onTrashAsset,
    onDiskDeleteAsset,
    onRemoveFromCollection,
    onPermanentDelete,
    onOpenNetworkSettings,
    onOnlineAssetConverted,
    onOnlineFrameSaved,
    onUpdateSpriteSheet,
    folders,
    linkedFolders,
    externalStatusBanner = null,
    initialViewerSnapshot = null,
    onInitialViewerSnapshotConsumed,
    onTextDirtyChange,
  },
  ref,
) {
  const t = useT();
  const { locale } = useLocale();
  const modalRef = useRef<HTMLElement>(null);
  const fullscreenElement = useCallback(
    (): HTMLElement | null => fullscreenRootRef?.current ?? modalRef.current,
    [fullscreenRootRef],
  );
  const localFullscreenStageRef = useRef<ViewerFullscreenStageController | null>(null);
  if (!fullscreenStage && !localFullscreenStageRef.current) {
    localFullscreenStageRef.current = createViewerFullscreenStageController();
  }
  const activeFullscreenStage =
    fullscreenStage ?? localFullscreenStageRef.current;
  const viewerSessionControllerRef = useRef<ViewerSessionController | null>(null);
  if (viewerSessionControllerRef.current === null) {
    viewerSessionControllerRef.current = new ViewerSessionController();
  }
  const viewerSessionController = viewerSessionControllerRef.current;
  const presentationReadyRef = useRef(false);
  const presentationCallbackRef = useRef(onPresentationReady);
  presentationCallbackRef.current = onPresentationReady;
  const notifyPresentationReady = useCallback(() => {
    if (presentationReadyRef.current) return;
    presentationReadyRef.current = true;
    presentationCallbackRef.current?.();
  }, []);
  useEffect(() => {
    // The old surface can finish loading while another target preloads.
    // Report its existing readiness if navigation returns to it.
    if (presentationReadyRef.current) onPresentationReady?.();
  }, [onPresentationReady]);
  const viewerIdentity = useMemo<ViewerSessionIdentity>(() => ({
    libraryId,
    assetId: asset.assetId,
    revisionId: asset.currentRevisionId,
  }), [asset.assetId, asset.currentRevisionId, libraryId]);
  const viewerSessionSignal =
    viewerSessionController.current(viewerIdentity)?.signal ?? null;

  // The controller is the lifetime owner for every async viewer producer.
  // Keeping session creation ahead of the request effects also makes the
  // zero-delay initial resolve safe under React StrictMode.
  useEffect(() => {
    viewerSessionController.start(viewerIdentity);
    return () => viewerSessionController.invalidate();
  }, [viewerIdentity, viewerSessionController]);

  const [resolution, setResolution] = useState<PreviewResolution | null>(null);
  const chromeContrast = useViewerChromeContrast(
    modalRef,
    `${asset.assetId}:${resolution?.url ?? ""}:${resolution?.posterUrl ?? ""}`,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const pluginContributionContext = useMemo(() => createPluginMenuContributionContext({
    descriptor: {
      type: "asset",
      assetId: asset.assetId,
      displayName: asset.displayName,
      locationKind: asset.locationKind,
      isAvailable: asset.availability === "available",
      isDeleted: asset.deletedAt !== null,
    },
    assets: [asset],
    libraryId,
    viewer: buildPluginViewerState(asset, isFullscreen),
  }), [asset, isFullscreen, libraryId]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewerFailureCode, setViewerFailureCode] = useState<string | null>(null);
  const [viewerFailureReason, setViewerFailureReason] = useState<string | null>(null);
  const [viewerFrameRateFps, setViewerFrameRateFps] = useState<number | null>(null);
  const [fullImageReady, setFullImageReady] = useState(false);
  const [manualRetryError, setManualRetryError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Recreate the HTMLMediaElement after a manual retry. Clearing the playback
  // error alone leaves the failed source mounted, so Chromium may not emit a
  // second error event and the viewer loses its actionable retry surface.
  const [playbackRetryGeneration, setPlaybackRetryGeneration] = useState(0);
  const [selectedExrPlane, setSelectedExrPlane] = useState(0);
  const [selectedColorSpace, setSelectedColorSpace] = useState<string | undefined>();
  const [directApproved, setDirectApproved] = useState(false);
  const [proxyNoticeVisible, setProxyNoticeVisible] = useState(false);
  const proxyNoticeDismissedRef = useRef(false);
  // Serpent-e56a1f: 代理回退的可见状态。生成中/加载中显示普通状态提示
  // （非警告），只有生成失败才显示警告。
  const [proxyFallbackState, setProxyFallbackState] = useState<
    "idle" | "generating" | "loading" | "failed"
  >("idle");
  const [displayTransform, setDisplayTransform] =
    useState<ViewerDisplayTransform>(IDENTITY_VIEWER_DISPLAY_TRANSFORM);
  const [viewerContextMenu, setViewerContextMenu] =
    useState<ViewerContextMenuPosition | null>(null);
  const [fitRequestToken, setFitRequestToken] = useState(0);
  const resolutionRef = useRef<PreviewResolution | null>(null);
  const playbackErrorRef = useRef<string | null>(null);
  const requestedProxyFallbackRef = useRef<string | null>(null);
  const sourcePlaybackRetryAttemptRef = useRef(0);
  const sourcePlaybackRetryTimerRef = useRef<number | null>(null);
  const directApprovedRef = useRef(false);
  const directGateIdentityRef = useRef<string | null>(null);
  const textViewerRef = useRef<TextViewerControlsHandle>(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  const playbackHandleRef = useRef<ViewerPlaybackHandle | null>(null);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
  const appliedSnapshotAssetRef = useRef<string | null>(null);
  const {
    volume: viewerVolume,
    muted: viewerMuted,
    setVolume: setViewerVolume,
    setMuted: setViewerMuted,
  } = useViewerVolume(
    !preloadOnly &&
      (resolution?.mediaType === "video" || resolution?.mediaType === "audio"),
  );

  useEffect(() => {
    if (preloadOnly || asset.mediaType !== "video") {
      setViewerFrameRateFps(null);
      return;
    }
    let cancelled = false;
    void api.getExtractedMetadata({ libraryId, assetId: asset.assetId })
      .then((result) => {
        if (cancelled || !result.ok) return;
        const metadata = result.value.metadata;
        setViewerFrameRateFps(
          metadata
            ? parseFrameRateFps(metadata.framerate, metadata.frameRateFps ?? null)
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setViewerFrameRateFps(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, asset.assetId, asset.mediaType, libraryId, preloadOnly]);

  const resolvePreview = useCallback(
    async (
      quiet = false,
      mode: "client" | "fullscreen" = "client",
      exrPlane = selectedExrPlane,
      colorSpace = selectedColorSpace,
      preserveError = false,
      isCurrentRun?: () => boolean,
    ) => {
      if (isCurrentRun && !isCurrentRun()) return undefined;
      const session = viewerSessionController.current(viewerIdentity);
      if (!session) return undefined;
      const request = viewerSessionController.beginRequest(session);
      if (!request) return undefined;
      if (!quiet) setLoading(true);
      try {
        const result = await api.requestPreview({
          libraryId,
          assetId: asset.assetId,
          mode,
          // Start with the original source. Once the media element reports a
          // real decode failure, switch this same viewer request to the
          // explicit proxy-fallback intent so a ready derivative can replace
          // the failed source without any eager encoding.
          intent: requestedProxyFallbackRef.current
            ? "proxy-fallback"
            : "viewer",
          ...(asset.mediaType === "image" ? { exrPlane } : {}),
          ...(colorSpace ? { colorSpace } : {}),
        });
        if (!request.isCurrent()) return result;
        if (isCurrentRun && !isCurrentRun()) return result;
        if (!result.ok) {
          setViewerFailureCode(result.error.code);
          setViewerFailureReason(
            safeRendererDiagnostic(
              [result.error.message, result.error.reason]
                .filter((part): part is string => Boolean(part))
                .join(" · "),
            ),
          );
          setError(
            requestFailureMessage(t("preview.cannotOpen"), result.error, t),
          );
        } else {
          if (result.value.status === "failed" || result.value.status === "missing") {
            setViewerFailureCode(
              result.value.errorCode ??
                (result.value.status === "missing" ? "SOURCE_NOT_FOUND" : null),
            );
            setViewerFailureReason(null);
          } else if (result.value.status === "ready") {
            setViewerFailureCode(null);
            setViewerFailureReason(null);
          }
          setResolution((previous) => {
            // A derivative refresh may temporarily return pending without a
            // URL. Keep the currently decoded media mounted until the
            // replacement is ready; otherwise the viewer flashes its
            // missing/unavailable state for the duration of the request.
            if (
              previous?.url &&
              !result.value.url &&
              result.value.status === "pending"
            ) {
              return {
                ...previous,
                ...(result.value.colorSpace
                  ? { colorSpace: result.value.colorSpace }
                  : {}),
              };
            }
            if (previous && samePreviewPlayback(previous, result.value)) {
              return {
                ...previous,
                ...(result.value.colorSpace
                  ? { colorSpace: result.value.colorSpace }
                  : {}),
                ...(result.value.colorSpacePending === undefined
                  ? {}
                  : { colorSpacePending: result.value.colorSpacePending }),
              };
            }
            return result.value;
          });
          const gated = nextDirectApprovedState({
            resolution: result.value,
            previousIdentity: directGateIdentityRef.current,
            previousApproved: directApprovedRef.current,
          });
          directGateIdentityRef.current = gated.identity;
          setDirectApproved(gated.approved);
          const resolutionError = result.value.errorCode
            ? previewErrorDetail(result.value.errorCode, t) ??
              t("preview.failedWithCode", { code: result.value.errorCode })
            : undefined;
          // Quiet polls must not clear a source-playback error while proxy is
          // still generating; clear once we upgrade to a ready proxy URL.
          if (
            resolutionError &&
            !gated.approved &&
            playbackErrorRef.current === null
          ) {
            setError(resolutionError);
          } else if (
            !preserveError &&
            (!quiet ||
              (result.value.status === "ready" &&
                result.value.playbackMode === "proxy" &&
                result.value.url))
          ) {
            setError(null);
          }
        }
        return result;
      } catch {
        if (
          request.isCurrent() &&
          (!isCurrentRun || isCurrentRun())
        ) {
          setViewerFailureCode(null);
          setViewerFailureReason(null);
          setError(t("preview.cannotOpenNoResponse"));
        }
        return undefined;
      } finally {
        if (
          !quiet &&
          request.isCurrent() &&
          (!isCurrentRun || isCurrentRun())
        ) {
          setLoading(false);
        }
      }
    },
    [
      api,
      asset.assetId,
      asset.mediaType,
      libraryId,
      selectedColorSpace,
      selectedExrPlane,
      t,
      viewerIdentity,
      viewerSessionController,
    ],
  );

  const initialViewerSnapshotRef = useRef(initialViewerSnapshot);
  initialViewerSnapshotRef.current = initialViewerSnapshot;

  useEffect(() => {
    viewerSessionController.cancelTask("proxy-fallback");
    setResolution(null);
    setLoading(true);
    setViewerFailureCode(null);
    setViewerFailureReason(null);
    setSelectedExrPlane(0);
    setSelectedColorSpace(undefined);
    setDisplayTransform(IDENTITY_VIEWER_DISPLAY_TRANSFORM);
    playbackErrorRef.current = null;
    resolutionRef.current = null;
    requestedProxyFallbackRef.current = null;
    sourcePlaybackRetryAttemptRef.current = 0;
    if (sourcePlaybackRetryTimerRef.current !== null) {
      window.clearTimeout(sourcePlaybackRetryTimerRef.current);
      sourcePlaybackRetryTimerRef.current = null;
    }
    directApprovedRef.current = false;
    directGateIdentityRef.current = null;
    setDirectApproved(false);
    proxyNoticeDismissedRef.current = false;
    setProxyNoticeVisible(false);
    setProxyFallbackState("idle");
    setManualRetryError(null);
    return () => {
      viewerSessionController.cancelTask("proxy-fallback");
      if (sourcePlaybackRetryTimerRef.current !== null) {
        window.clearTimeout(sourcePlaybackRetryTimerRef.current);
        sourcePlaybackRetryTimerRef.current = null;
      }
    };
  }, [asset.assetId, asset.currentRevisionId, viewerSessionController]);

  useEffect(() => {
    const snapshot = initialViewerSnapshotRef.current;
    if (
      !preloadOnly &&
      snapshot?.assetId === asset.assetId &&
      snapshot.displayTransform
    ) {
      setDisplayTransform({
        quarterTurns: snapshot.displayTransform.quarterTurns,
        flipHorizontal: snapshot.displayTransform.flipX,
        flipVertical: snapshot.displayTransform.flipY,
      });
    }
  }, [asset.assetId, preloadOnly]);

  const scheduleSourcePlaybackRetry = useCallback(() => {
    if (sourcePlaybackRetryTimerRef.current !== null) return;
    const attempt = sourcePlaybackRetryAttemptRef.current;
    if (attempt >= 3) return;
    sourcePlaybackRetryAttemptRef.current = attempt + 1;
    sourcePlaybackRetryTimerRef.current = window.setTimeout(() => {
      sourcePlaybackRetryTimerRef.current = null;
      setError(null);
      setManualRetryError(null);
      setPlaybackRetryGeneration((generation) => generation + 1);
    }, 250 * 2 ** attempt);
  }, []);

  const resetSourcePlaybackRetry = useCallback(() => {
    sourcePlaybackRetryAttemptRef.current = 0;
    if (sourcePlaybackRetryTimerRef.current !== null) {
      window.clearTimeout(sourcePlaybackRetryTimerRef.current);
      sourcePlaybackRetryTimerRef.current = null;
    }
  }, []);

  const ensureProxyFallback = useCallback(
    async (errorCode: string) => {
      const playbackToken = resolution?.playbackToken;
      if (!playbackToken || requestedProxyFallbackRef.current === playbackToken) return;
      requestedProxyFallbackRef.current = playbackToken;
      const session = viewerSessionController.current(viewerIdentity);
      const task = session
        ? viewerSessionController.beginTask(session, "proxy-fallback")
        : null;
      if (!task) return;
      const isCurrentRun = task.isCurrent;
      const proxyKind = asset.mediaType === "audio" ? "audio_proxy" : "webm_proxy";
      // REQ-VIEW-002: keep the current source/URL mounted. Proxy generation is a
      // quiet background upgrade — do not wipe into a blocking "generating" gate.
      const detail = `Direct playback unavailable: ${errorCode}`;
      void api
        .reportPreviewError({
          libraryId,
          assetId: asset.assetId,
          errorCode,
          detail,
        })
        .catch(() => undefined);
      // Serpent-e56a1f: 生成中显示状态提示（非警告），失败才警告。
      setProxyFallbackState("generating");
      const result = await api.retryArtifact({
        libraryId,
        assetId: asset.assetId,
        kind: proxyKind,
      });
      if (!isCurrentRun()) return;
      if (!result.ok) {
        setProxyFallbackState("failed");
        setViewerFailureCode(result.error.code);
        setViewerFailureReason(
          safeRendererDiagnostic(
            [result.error.message, result.error.reason]
              .filter((part): part is string => Boolean(part))
              .join(" · "),
          ),
        );
        setError(
          requestFailureMessage(t("preview.proxyFailed"), result.error, t),
        );
      } else {
        // The pending response intentionally keeps the failed source mounted
        // so the viewer does not flash a blocking generation surface. That
        // also means the normal "direct playback is approved" polling gate
        // may stop before the proxy-ready event arrives. An explicit fallback
        // owns its refresh loop until the ready proxy is observable.
        while (isCurrentRun()) {
          if (!isCurrentRun()) return;
          const preview = await resolvePreview(
            true,
            "client",
            selectedExrPlane,
            selectedColorSpace,
            false,
            isCurrentRun,
          );
          if (!isCurrentRun()) return;
          if (
            preview?.ok &&
            preview.value.status === "ready" &&
            preview.value.playbackMode === "proxy" &&
            preview.value.url
          ) {
            // Proxy 已就绪，video 即将重新挂载加载——进入「加载中」状态，
            // onReady 时清除（Serpent-e56a1f）。
            setProxyFallbackState("loading");
            return;
          }
          if (preview?.ok && preview.value.status === "failed") {
            setProxyFallbackState("failed");
            setError(previewFailureMessage(preview.value, t));
            return;
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
        }
      }
    },
    [
      api,
      asset.assetId,
      asset.mediaType,
      libraryId,
      resolution?.playbackToken,
      resolvePreview,
      selectedColorSpace,
      selectedExrPlane,
      t,
      viewerIdentity,
      viewerSessionController,
    ],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      // React StrictMode mounts effects twice in development. The first
      // effect may be cleaned up before its zero-delay timer runs; guard in
      // the timer (rather than the effect body) so exactly one real request
      // survives that remount while asset navigation still gets a new one.
      const session = viewerSessionController.current({
        libraryId,
        assetId: asset.assetId,
        revisionId: asset.currentRevisionId,
      });
      if (!session || !viewerSessionController.claimInitialRequest(session)) return;
      const fullscreen = document.fullscreenElement === fullscreenElement();
      void resolvePreview(false, fullscreen ? "fullscreen" : "client");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    asset.assetId,
    asset.currentRevisionId,
    fullscreenElement,
    libraryId,
    resolvePreview,
    viewerSessionController,
  ]);

  useEffect(
    () =>
      api.onThumbnailEvent((event) => {
        if (
          event.libraryId === libraryId
          && thumbnailEventConcernsAsset(event, asset.assetId)
        ) {
          void resolvePreview(true);
        }
      }),
    [api, asset.assetId, libraryId, resolvePreview],
  );

  useEffect(() => {
    resolutionRef.current = resolution;
  }, [resolution]);

  useEffect(() => {
    directApprovedRef.current = directApproved;
  }, [directApproved]);

  useEffect(() => {
    const session = viewerSessionController.current(viewerIdentity);
    if (!session) return;
    const poll = async () => {
      if (!viewerSessionController.isCurrent(session)) return;
      if (
        !shouldContinuePreviewPolling(
          resolutionRef.current,
          directApprovedRef.current,
        )
      ) {
        return;
      }
      await resolvePreview(true);
      if (
        viewerSessionController.isCurrent(session) &&
        shouldContinuePreviewPolling(
          resolutionRef.current,
          directApprovedRef.current,
        )
      ) {
        viewerSessionController.schedule(session, () => void poll(), 1_500);
      }
    };
    const timer = viewerSessionController.schedule(session, () => void poll(), 1_500);
    return () => viewerSessionController.cancelScheduled(timer);
  }, [resolvePreview, viewerIdentity, viewerSessionController]);

  useEffect(() => {
    if (preloadOnly) return;
    modalRef.current?.focus({ preventScroll: true });
  }, [preloadOnly]);

  async function retry() {
    viewerSessionController.cancelTask("proxy-fallback");
    requestedProxyFallbackRef.current = null;
    setRetrying(true);
    // Serpent-e56a1f: 手动重试同样进入生成中状态，失败前不显示警告。
    setProxyFallbackState("generating");
    setPlaybackRetryGeneration((generation) => generation + 1);
    // For a source-backed video, keep the existing playback error until
    // `loadedmetadata` gives proof that the recreated media element can play.
    // Clearing it immediately can leave an unplayable source mounted with no
    // second error event on Chromium's custom `serpent://` scheme.
    const retainedPlaybackError =
      playbackErrorRef.current ??
      error ??
      (asset.mediaType === "video"
        ? t("preview.videoFailed", { code: "VIDEO_MEDIA_ERR_4" })
        : null);
    const retainPlaybackError =
      asset.mediaType === "video" && Boolean(resolution?.url);
    if (retainPlaybackError && retainedPlaybackError !== null) {
      setManualRetryError(retainedPlaybackError);
      setError(retainedPlaybackError);
    } else {
      setManualRetryError(null);
      setError(null);
    }
    try {
      const result = await api.retryArtifact({
        libraryId,
        assetId: asset.assetId,
        kind:
          resolution?.kind ??
          (asset.mediaType === "video"
            ? "webm_proxy"
            : asset.mediaType === "audio"
              ? "audio_proxy"
              : "thumbnail"),
      });
      if (!result.ok) {
        setViewerFailureCode(result.error.code);
        setViewerFailureReason(
          safeRendererDiagnostic(
            [result.error.message, result.error.reason]
              .filter((part): part is string => Boolean(part))
              .join(" · "),
          ),
        );
        setError(
          requestFailureMessage(t("preview.retryFailed"), result.error, t),
        );
      } else {
        await waitForMediaArtifactRetry({
          api,
          libraryId,
          assetId: asset.assetId,
          artifactKind:
            resolution?.kind ??
            (asset.mediaType === "video"
              ? "webm_proxy"
              : asset.mediaType === "audio"
              ? "audio_proxy"
              : "thumbnail"),
          signal: viewerSessionController.current(viewerIdentity)?.signal,
        });
        await resolvePreview(
          false,
          "client",
          selectedExrPlane,
          selectedColorSpace,
          retainPlaybackError,
        );
        if (retainPlaybackError && retainedPlaybackError !== null) {
          setError(retainedPlaybackError);
        }
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setError(t("preview.retryFailedNoResponse"));
    } finally {
      setRetrying(false);
    }
  }

  function selectExrPlane(value: string) {
    const plane = Number(value);
    if (!Number.isSafeInteger(plane) || plane < 0) return;
    setSelectedExrPlane(plane);
    void resolvePreview(false, "client", plane);
  }

  function selectColorSpace(value: string) {
    const colorSpace = value.trim();
    if (!colorSpace) return;
    setSelectedColorSpace(colorSpace);
    onSetColorSpace?.(asset.assetId, colorSpace);
    void resolvePreview(false, "client", selectedExrPlane, colorSpace);
  }

  async function toggleFullscreen() {
    const root = fullscreenElement();
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        setError(t("preview.fullscreenFailed"));
      }
      return;
    }
    if (!root) return;
    const hadResolution = Boolean(resolutionRef.current);
    if (!hadResolution) {
      const refreshed = await resolvePreview(true, "fullscreen");
      if (!refreshed?.ok) return;
    }
    activeFullscreenStage?.enter(root);
    if (hadResolution) {
      void resolvePreview(true, "fullscreen");
    }
    try {
      await root.requestFullscreen();
    } catch (caught) {
      activeFullscreenStage?.clear(root);
      const errorCode =
        caught instanceof Error && caught.name
          ? `FULLSCREEN_${caught.name}`
          : "FULLSCREEN_FAILED";
      setError(t("preview.fullscreenFailed"));
      const detail = safeRendererDiagnostic(
        caught instanceof Error ? caught.message : String(caught),
      );
      await api
        .reportPreviewError({
          libraryId,
          assetId: asset.assetId,
          errorCode,
          detail,
        })
        .catch(() => undefined);
    }
  }

  useEffect(() => {
    const onFullscreenChange = () => {
      const root = fullscreenRootRef?.current ?? modalRef.current;
      const active = activeFullscreenStage
        ? activeFullscreenStage.syncFullscreenChange(
            root,
            document.fullscreenElement,
          )
        : document.fullscreenElement === root;
      setIsFullscreen(active);
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    onFullscreenChange();
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [activeFullscreenStage, fullscreenRootRef]);

  function handlePlaybackError(event: SyntheticEvent<HTMLMediaElement>) {
    const mediaError = event.currentTarget.error;
    // Serpent-68d5fd: 视频播放失败的诊断——记录 resolution 快照与媒体错误，
    // 用于定位间歇性「预览不可用」（已适配 mp4 偶发，需日志证据）。
    try {
      console.error(
        "viewer.playback-error",
        JSON.stringify({
          assetId: asset.assetId,
          mediaType: asset.mediaType,
          mediaErrorCode: mediaError?.code ?? null,
          mediaErrorMessage: mediaError?.message ?? null,
          resolutionStatus: resolution?.status ?? null,
          resolutionHasUrl: resolution?.url != null,
          resolutionPlaybackMode: resolution?.playbackMode ?? null,
          resolutionToken: resolution?.playbackToken ?? null,
          resolutionErrorCode: resolution?.errorCode ?? null,
          resolutionCodecs: resolution?.sourceCodecs ?? null,
          proxyFallbackState,
        }),
      );
    } catch {
      // Diagnostics must never break playback error handling.
    }
    // Seek/scrub cancels in-flight Range fetches; Chromium reports ABORTED.
    // Do not paint a fatal overlay or kick proxy generation for that race.
    if (isTransientMediaPlaybackError(mediaError)) {
      return;
    }
    const isAudio = resolution?.mediaType === "audio";
    const errorCode = mediaError
      ? `${isAudio ? "AUDIO" : "VIDEO"}_MEDIA_ERR_${mediaError.code}`
      : isAudio
        ? "AUDIO_PLAYBACK_FAILED"
        : "VIDEO_PLAYBACK_FAILED";
    const detail = safeRendererDiagnostic(
      mediaError?.message ??
        "HTMLMediaElement emitted an error without MediaError details.",
    );
    setViewerFailureCode(errorCode);
    setViewerFailureReason(detail);
    // A transient source network error gets a bounded remount retry. This is
    // common when a slow/network-backed library reconnects a Range request and
    // should not immediately become a scary playback failure.
    if (
      resolution?.playbackMode === "source" &&
      isRetryableSourceMediaPlaybackError(mediaError) &&
      sourcePlaybackRetryAttemptRef.current < 3
    ) {
      playbackErrorRef.current = null;
      setError(null);
      setManualRetryError(null);
      scheduleSourcePlaybackRetry();
      return;
    }
    // Proxy fallback is reserved for codec/container failures. Network errors
    // are retried above and only become a normal error after retries exhaust.
    const shouldProxyFallback =
      resolution?.playbackMode === "source" &&
      mediaError != null &&
      (mediaError.code === 3 || mediaError.code === 4);
    if (shouldProxyFallback) {
      const message =
        previewErrorDetail(resolution.errorCode, t) ??
        (isAudio
          ? t("preview.audioFailed", { code: errorCode })
          : t("preview.videoFailed", { code: errorCode }));
      playbackErrorRef.current = message;
      // Serpent-e56a1f: 进入代理生成流程后不再显示「视频无法播放」警告——
      // 由「代理生成中」状态提示替代；无 playbackToken（无法生成代理）时
      // 保留原始错误供用户看到。
      if (resolution?.playbackToken) {
        setError(null);
      } else {
        setError(message);
      }
      void ensureProxyFallback(errorCode);
      return;
    }
    if (isAudio) {
      setError(
        previewErrorDetail(resolution?.errorCode, t) ??
          t("preview.audioFailed", { code: errorCode }),
      );
      void api
        .reportPreviewError({
          libraryId,
          assetId: asset.assetId,
          errorCode,
          detail,
        })
        .catch(() => undefined);
      return;
    }
    const message = t("preview.videoFailed", { code: errorCode });
    playbackErrorRef.current = message;
    setError(message);
    // 代理本身也播放失败：从「加载中」转入失败态，状态条不再显示
    // （Serpent-e56a1f）。
    setProxyFallbackState("failed");
    void api
      .reportPreviewError({
        libraryId,
        assetId: asset.assetId,
        errorCode,
        detail,
      })
      .catch(() => undefined);
  }

  const placeholderUrl = resolveViewerPlaceholderUrl(asset, libraryId);
  const primarySurface = resolveViewerPrimarySurface({
    loading,
    resolution,
    directApproved,
    // Optimistic: source URL presents without waiting on the capability gate.
    requireDirectApproval: false,
    hasPlaceholder: Boolean(placeholderUrl),
  });
  const viewerError = error ?? manualRetryError;
  const ready = primarySurface === "media";
  const unsupported = primarySurface === "unsupported";
  const imageSrc = resolution?.url ?? placeholderUrl;
  const pluginProvidedImage = ready
    && resolution?.mediaType === "image"
    && Boolean(resolution.url)
    && asset.mediaType !== "image";
  const showImage =
    Boolean(imageSrc) &&
    (
      asset.mediaType === "image"
      || pluginProvidedImage
      || (asset.mediaType === "other" && Boolean(placeholderUrl))
    ) &&
    (ready || Boolean(placeholderUrl));
  const isZipArchive = asset.relativeFilePath.toLowerCase().endsWith(".zip")
    || asset.displayName.toLowerCase().endsWith(".zip");
  const {
    viewers: pluginFormatViewers,
    loaded: pluginFormatViewersLoaded,
  } = usePluginFormatViewersState(
    pluginApi,
    libraryId,
    true,
    pluginContributionRefreshKey,
  );
  const awaitingFormatViewers = pluginApi !== undefined && !pluginFormatViewersLoaded;
  const matchedFormatViewer = useMemo(
    () => findFormatViewerForAsset(pluginFormatViewers, asset.relativeFilePath || asset.displayName),
    [asset.displayName, asset.relativeFilePath, pluginFormatViewers],
  );
  const isIllustratorFile = asset.relativeFilePath.toLowerCase().endsWith(".ai");
  const illustratorPdfPreview = isIllustratorFile && (
    (ready && resolution?.sourceMimeType === "application/pdf")
    || Boolean(placeholderUrl)
  );
  const assetPathName = asset.relativeFilePath ?? asset.displayName;
  const isOnlineWebpage = isSupportedOnlineWebpageExtension(assetPathName);
  const isOnlineVideo = isSupportedOnlineVideoExtension(assetPathName);
  const isTextViewer = ready && resolution?.mediaType === "text";
  const isDocumentViewer =
    (ready && resolution?.mediaType === "document" && !isIllustratorFile)
    || isOnlineWebpage;
  const viewerContextMenuAvailable = ready && !isTextViewer && !isOnlineWebpage;
  const viewerTransformable =
    Boolean(asset.sequence) ||
    asset.mediaType === "image" ||
    asset.mediaType === "video" ||
    illustratorPdfPreview;
  const oneToOneZoomAvailable =
    ready &&
    showImage &&
    asset.mediaType === "image" &&
    !asset.sequence &&
    !asset.spriteSheet &&
    !isGifDisplayName(asset.displayName) &&
    !isIllustratorFile &&
    !preloadOnly;
  const fitShortcut = viewerTransformable ? "Numpad ." : undefined;
  const spriteEligible =
    showImage &&
    Boolean(imageSrc) &&
    isSpriteEligibleAsset(asset) &&
    !isGifDisplayName(asset.displayName) &&
    !asset.sequence &&
    !asset.deletedAt &&
    !preloadOnly &&
    Boolean(onUpdateSpriteSheet);
  const toggleSpriteFromViewer = () => {
    if (!onUpdateSpriteSheet || !imageSrc) return;
    if (asset.spriteSheet) {
      onUpdateSpriteSheet(asset.assetId, null);
      return;
    }
    void detectSpriteSheetFromImageUrl(imageSrc, asset.displayName)
      .then((detected) => onUpdateSpriteSheet(asset.assetId, detected))
      .catch(() => onUpdateSpriteSheet(asset.assetId, DEFAULT_SPRITE_SHEET));
  };
  const playbackMenu = viewerShowsPlaybackMenu({
    mediaType: ready ? resolution?.mediaType : null,
    gif:
      showImage &&
      (isGifDisplayName(asset.displayName) || Boolean(asset.spriteSheet)) &&
      !preloadOnly,
    sequence: Boolean(asset.sequence) && !preloadOnly,
  });
  const shortcutPlatform = isMacPlatform(navigator.userAgent) ? "mac" : "windows";
  const copyShortcut = shortcutPlatform === "mac" ? "⌘C" : "Ctrl+C";
  const copyPathShortcut = formatRuntimeShortcut("asset.copy-file-path", shortcutPlatform);

  // A terminal error or unsupported format is also a presentable result.
  // ZIP has its own viewer and reports readiness independently.
  useEffect(() => {
    if (viewerError || (!isZipArchive && (unsupported || primarySurface === "unavailable"))) {
      notifyPresentationReady();
    }
  }, [
    isZipArchive,
    notifyPresentationReady,
    primarySurface,
    unsupported,
    viewerError,
  ]);

  useEffect(() => {
    if (illustratorPdfPreview) notifyPresentationReady();
  }, [illustratorPdfPreview, notifyPresentationReady]);

  const bakingRotationRef = useRef(false);
  const rotateViewerBy = useCallback((
    direction: "clockwise" | "counter-clockwise",
  ) => {
    const canBake = bakeImageRotation
      && !asset.sequence
      && asset.mediaType === "image"
      && isBakeableStillImageFile(asset.relativeFilePath);
    if (!canBake) {
      setDisplayTransform((current) =>
        applyViewerDisplayTransformAction(
          current,
          direction === "clockwise" ? "rotate-clockwise" : "rotate-counter-clockwise",
        ),
      );
      return;
    }
    if (bakingRotationRef.current) return;
    bakingRotationRef.current = true;
    void api.rotateImageContent({
      libraryId,
      assetId: asset.assetId,
      direction,
    }).then(async (result) => {
      if (!result.ok) {
        setError(requestFailureMessage(t("preview.cannotOpen"), result.error, t));
        return;
      }
      if (!result.value.baked) {
        setDisplayTransform((current) =>
          applyViewerDisplayTransformAction(
            current,
            direction === "clockwise" ? "rotate-clockwise" : "rotate-counter-clockwise",
          ),
        );
        return;
      }
      setDisplayTransform(IDENTITY_VIEWER_DISPLAY_TRANSFORM);
      await resolvePreview(true);
    }).finally(() => {
      bakingRotationRef.current = false;
    });
  }, [
    api,
    asset.assetId,
    asset.mediaType,
    asset.relativeFilePath,
    asset.sequence,
    bakeImageRotation,
    libraryId,
    resolvePreview,
    t,
  ]);
  const rotateViewerClockwise = useCallback(() => {
    rotateViewerBy("clockwise");
  }, [rotateViewerBy]);
  const rotateViewerCounterClockwise = useCallback(() => {
    rotateViewerBy("counter-clockwise");
  }, [rotateViewerBy]);
  const flipViewerHorizontal = useCallback(() => {
    setDisplayTransform((current) =>
      applyViewerDisplayTransformAction(current, "flip-horizontal"),
    );
  }, []);
  const flipViewerVertical = useCallback(() => {
    setDisplayTransform((current) =>
      applyViewerDisplayTransformAction(current, "flip-vertical"),
    );
  }, []);
  const fitViewer = useCallback(() => {
    setFitRequestToken((current) => current + 1);
  }, []);
  const toggleOneToOneZoom = useCallback(() => {
    const image = zoomableImageRef.current;
    if (!image) return;
    if (image.isOneToOne()) image.fitToWindow();
    else image.zoomToOneToOne();
  }, []);
  const closeViewerContextMenu = useCallback(() => {
    setViewerContextMenu(null);
  }, []);

  const handleTextSave = useCallback(async () => {
    await textViewerRef.current?.save();
  }, []);

  const requestClose = useCallback(async () => {
    if (textViewerRef.current) {
      const ok = await textViewerRef.current.flushBeforeClose();
      if (!ok) return;
    }
    viewerSessionController.invalidate();
    onClose();
  }, [onClose, viewerSessionController]);

  const captureViewerSnapshot = useCallback((): TransferredViewerSnapshot | null => {
    const video = videoElementRef.current;
    const quarterTurns = (((displayTransform.quarterTurns % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    const hasTransform =
      quarterTurns !== 0 ||
      displayTransform.flipHorizontal ||
      displayTransform.flipVertical;
    return {
      assetId: asset.assetId,
      ...(video && Number.isFinite(video.currentTime)
        ? {
            videoCurrentTime: video.currentTime,
            videoPaused: video.paused,
          }
        : {}),
      ...(hasTransform
        ? {
            displayTransform: {
              quarterTurns,
              flipX: displayTransform.flipHorizontal,
              flipY: displayTransform.flipVertical,
            },
          }
        : {}),
    };
  }, [asset.assetId, displayTransform]);

  useImperativeHandle(
    ref,
    () => ({
      requestClose,
      captureViewerSnapshot,
    }),
    [captureViewerSnapshot, requestClose],
  );

  useEffect(() => {
    if (preloadOnly || !ready) return;
    if (initialViewerSnapshot?.assetId !== asset.assetId) return;
    if (resolution?.mediaType === "video") return;
    if (appliedSnapshotAssetRef.current === asset.assetId) return;
    appliedSnapshotAssetRef.current = asset.assetId;
    onInitialViewerSnapshotConsumed?.(asset.assetId);
  }, [
    asset.assetId,
    initialViewerSnapshot?.assetId,
    onInitialViewerSnapshotConsumed,
    preloadOnly,
    ready,
    resolution?.mediaType,
  ]);

  useEffect(() => {
    if (preloadOnly || isTextViewer) return;
    onTextDirtyChange?.(false);
  }, [isTextViewer, onTextDirtyChange, preloadOnly]);

  useEffect(() => {
    if (preloadOnly || !isTextViewer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleTextSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTextSave, isTextViewer, preloadOnly]);

  const copyViewerFilePath = useCallback(async () => {
    if (asset.deletedAt || asset.availability !== "available") return;
    const result = await api.copyFilePath({
      libraryId,
      assetId: asset.assetId,
    });
    if (!result.ok) {
      setError(toMessage(result.error, t("toast.copyPathFailed"), locale));
      return;
    }
    onInfoNotice?.(t("toast.copyPathDone"));
  }, [api, asset.assetId, asset.availability, asset.deletedAt, libraryId, locale, onInfoNotice, setError, t]);

  const copyViewerAsset = useCallback(async () => {
    // Serpent-f8e175: 与右键「复制」一致，把当前资产源文件复制到剪贴板。
    const result = await api.copyAssetFiles({
      libraryId,
      assetIds: [asset.assetId],
    });
    if (!result.ok) {
      setError(toMessage(result.error, t("preview.copyFailed"), locale));
    }
    // 成功静默：不打断查看器浏览（复制动作本身即反馈）。
  }, [api, libraryId, asset.assetId, locale, setError, t]);

  useEffect(() => {
    if (preloadOnly) return;
    // Serpent-f8e175: 图片/视频/PDF/音频等非文本查看器聚焦时 Ctrl/Cmd+C
    // 复制当前资产；文本查看器让渡给原生（复制选中文本），输入框/可编辑
    // 元素聚焦时不抢键（判定见 shouldCopyAssetOnShortcut）。
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        matchAssetActionKeyboardCommand(
          "asset.copy-file-path",
          event,
          shortcutPlatform,
        )
      ) {
        return;
      }
      if (
        !shouldCopyAssetOnShortcut({
          isTextViewer,
          metaOrCtrl: event.metaKey || event.ctrlKey,
          key: event.key,
          targetTag: target?.tagName ?? null,
          contentEditable: Boolean(target?.isContentEditable),
        })
      ) {
        return;
      }
      event.preventDefault();
      void copyViewerAsset();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [copyViewerAsset, isTextViewer, preloadOnly, shortcutPlatform]);

  useEffect(() => {
    setViewerContextMenu(null);
  }, [asset.assetId]);

  async function openExternal() {
    const result = await api.openExternal({
      libraryId,
      assetId: asset.assetId,
    });
    if (!result.ok)
      setError(
        requestFailureMessage(
          t("preview.cannotOpenExternal"),
          result.error,
          t,
        ),
      );
  }

  return (
    <ViewerSurface
      aria-label={t("preview.viewPage", { name: asset.displayName })}
      aria-hidden={preloadOnly || undefined}
      inert={preloadOnly || undefined}
      className={`workspace-viewer${chromeIdle ? " is-chrome-idle" : ""}${isTextViewer ? " is-text-viewer" : ""}${isDocumentViewer ? " is-document-viewer" : ""}${preloadOnly ? " is-preview-preloading" : ""}${navArrowsOnApproach ? " is-nav-proximity" : ""}${navNear === "prev" ? " is-nav-near-prev" : ""}${navNear === "next" ? " is-nav-near-next" : ""}`}
      onContextMenu={(event) => {
        if (preloadOnly || !viewerContextMenuAvailable) return;
        event.preventDefault();
        event.stopPropagation();
        onChromeActivity("pointerdownOrClick");
        setViewerContextMenu({ x: event.clientX, y: event.clientY });
      }}
      onPointerDown={() => {
        if (preloadOnly) return;
        onChromeActivity("pointerdownOrClick");
      }}
      ref={modalRef}
      role="region"
      tabIndex={-1}
    >
      <ShellSurface className="preview-modal">
        {/* REQ-VIEW-006: no top filename/toolbar bar; nav sits on the edges. */}
        <div
          className={`preview-content${isTextViewer ? " is-text-mode" : ""}${isDocumentViewer ? " is-document-mode" : ""}${isZipArchive ? " is-archive-mode" : ""}${matchedFormatViewer ? " is-format-viewer-mode" : ""}`}
          onDoubleClick={(event) => {
            if (
              !shouldToggleViewerFullscreenOnDoubleClick(event.target, {
                preloadOnly,
              })
            ) {
              return;
            }
            onChromeActivity("pointerdownOrClick");
            void toggleFullscreen();
          }}
        >
          {!preloadOnly && externalStatusBanner ? (
            <div
              className={`preview-external-status-banner is-${externalStatusBanner.kind}`}
              data-testid="preview-external-status-banner"
              role="status"
            >
              <Icon
                name={externalStatusBanner.kind === "trashed" ? "trash" : "folder"}
                size={14}
              />
              <span className="preview-external-status-banner-text">
                {externalStatusBanner.kind === "trashed"
                  ? t("multiWindow.viewerExternalTrashed")
                  : externalStatusBanner.targetFolderName
                    ? t("multiWindow.viewerExternalMoved", {
                        name: externalStatusBanner.targetFolderName,
                      })
                    : t("multiWindow.viewerExternalMovedGeneric")}
              </span>
              <div className="preview-external-status-banner-actions">
                {externalStatusBanner.kind === "trashed" ? (
                  <button
                    className="preview-external-status-btn is-primary"
                    onClick={externalStatusBanner.onRestore}
                    tabIndex={VIEWER_CHROME_TAB_INDEX}
                    type="button"
                  >
                    {t("multiWindow.viewerRestoreNow")}
                  </button>
                ) : null}
                {externalStatusBanner.onSwitchNext ? (
                  <button
                    className="preview-external-status-btn"
                    onClick={externalStatusBanner.onSwitchNext}
                    tabIndex={VIEWER_CHROME_TAB_INDEX}
                    type="button"
                  >
                    {t("multiWindow.viewerSwitchNext")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {matchedFormatViewer ? (
            <PluginFormatViewer
              asset={asset}
              key={`${libraryId}:${asset.assetId}:${matchedFormatViewer.id}`}
              libraryId={libraryId}
              locale={locale}
              onReady={notifyPresentationReady}
              pluginApi={pluginApi}
              view={matchedFormatViewer}
            />
          ) : awaitingFormatViewers || (primarySurface === "loading" && !placeholderUrl && !isZipArchive) ? null : isZipArchive ? (
            <ZipArchiveViewer
              api={api}
              assetId={asset.assetId}
              fallbackSrc={showImage ? imageSrc : null}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              onPresentationReady={notifyPresentationReady}
            />
          ) : asset.sequence ? (
            <ImageSequencePlayer
              api={api}
              displayTransform={displayTransform}
              fitRequestToken={fitRequestToken}
              isFullscreen={isFullscreen}
              keyboardShortcutsDisabled={preloadOnly}
              libraryId={libraryId}
              onFullscreen={() => void toggleFullscreen()}
              onPresentationReady={notifyPresentationReady}
              onRotate={rotateViewerClockwise}
              onRotateCounterClockwise={rotateViewerCounterClockwise}
              onSwipeNext={onNext}
              onSwipePrevious={onPrevious}
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              playbackHandleRef={playbackHandleRef}
              positionMode={positionMode}
              onPositionModeChange={onPositionModeChange}
              preloadOnly={preloadOnly}
              sequence={asset.sequence}
            />
          ) : isOnlineWebpage ? (
            <WebpageViewerSurface
              api={api}
              assetId={asset.assetId}
              isFullscreen={isFullscreen}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              onCoverUpdated={onOnlineAssetConverted}
              onFullscreen={() => void toggleFullscreen()}
              onInfoNotice={onInfoNotice}
              onOpenNetworkSettings={onOpenNetworkSettings}
              onPresentationReady={notifyPresentationReady}
              placeholderUrl={placeholderUrl}
              preloadOnly={preloadOnly}
            />
          ) : isOnlineVideo ? (
            <OnlineVideoViewerSurface
              api={api}
              assetId={asset.assetId}
              displayTransform={displayTransform}
              fitRequestToken={fitRequestToken}
              isFullscreen={isFullscreen}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              muted={viewerMuted}
              onAssetConverted={onOnlineAssetConverted}
              onEnded={() => { if (!preloadOnly) onMediaEnded?.(asset.assetId); }}
              onFrameSaved={onOnlineFrameSaved}
              onFullscreen={() => void toggleFullscreen()}
              onInfoNotice={onInfoNotice}
              onMutedChange={setViewerMuted}
              onPlaybackModeChange={onMediaPlaybackModeChange}
              onPresentationReady={notifyPresentationReady}
              onRotate={rotateViewerClockwise}
              onRotateCounterClockwise={rotateViewerCounterClockwise}
              onSwipeNext={onNext}
              onSwipePrevious={onPrevious}
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              onVolumeChange={setViewerVolume}
              placeholderUrl={placeholderUrl}
              playbackHandleRef={playbackHandleRef}
              playbackMode={mediaPlaybackMode}
              preloadOnly={preloadOnly}
              volume={viewerVolume}
            />
          ) : ready && resolution?.mediaType === "video" && resolution.url ? (
            <VideoPlayerControls
              playbackMode={mediaPlaybackMode}
              onPlaybackModeChange={onMediaPlaybackModeChange}
              onEnded={() => { if (!preloadOnly) onMediaEnded?.(asset.assetId); }}
              autoPlay={!preloadOnly}
              playbackHandleRef={playbackHandleRef}
              frameRateFps={viewerFrameRateFps}
              positionMode={positionMode}
              onPositionModeChange={onPositionModeChange}
              key={`${asset.assetId}:${resolution.url}:${playbackRetryGeneration}`}
              displayTransform={displayTransform}
              fitRequestToken={fitRequestToken}
              isFullscreen={isFullscreen}
              keyboardShortcutsDisabled={preloadOnly}
              muted={viewerMuted}
              onError={handlePlaybackError}
              onFullscreen={() => void toggleFullscreen()}
              onMutedChange={setViewerMuted}
              onPresentationReady={notifyPresentationReady}
              onVideoElement={(el) => {
                videoElementRef.current = el;
              }}
              onReady={() => {
                resetSourcePlaybackRetry();
                setDirectApproved(true);
                setProxyFallbackState("idle");
                if (
                  !preloadOnly &&
                  initialViewerSnapshot?.assetId === asset.assetId &&
                  appliedSnapshotAssetRef.current !== asset.assetId &&
                  videoElementRef.current
                ) {
                  appliedSnapshotAssetRef.current = asset.assetId;
                  const video = videoElementRef.current;
                  if (
                    typeof initialViewerSnapshot.videoCurrentTime === "number" &&
                    Number.isFinite(initialViewerSnapshot.videoCurrentTime) &&
                    initialViewerSnapshot.videoCurrentTime >= 0
                  ) {
                    try {
                      video.currentTime = initialViewerSnapshot.videoCurrentTime;
                    } catch {
                      // Ignore seek race if duration is 0
                    }
                  }
                  if (initialViewerSnapshot.videoPaused === true) {
                    video.pause();
                  } else if (initialViewerSnapshot.videoPaused === false) {
                    void video.play().catch(() => undefined);
                  }
                  onInitialViewerSnapshotConsumed?.(asset.assetId);
                }
                if (playbackErrorRef.current === null) {
                  setError(null);
                }
                if (
                  resolution?.mediaType === "video" &&
                  shouldShowProxyPlaybackNotice({
                    playbackMode: resolution.playbackMode,
                    dismissed: proxyNoticeDismissedRef.current,
                  })
                ) {
                  setProxyNoticeVisible(true);
                }
              }}
              onPlaying={(video) => {
                // `playing` is the media element's own readiness signal. Do
                // not add a wall-clock confirmation window here: a slow local
                // file or a large proxy is valid for as long as the element
                // needs to decode it. If the source later emits a real error,
                // handlePlaybackError restores the retry surface.
                if (
                  video.error ||
                  !video.isConnected ||
                  video.readyState < HTMLMediaElement.HAVE_METADATA ||
                  video.videoWidth <= 0 ||
                  video.videoHeight <= 0
                ) return;
                playbackErrorRef.current = null;
                resetSourcePlaybackRetry();
                setManualRetryError(null);
                setError(null);
              }}
              onRotate={rotateViewerClockwise}
              onRotateCounterClockwise={rotateViewerCounterClockwise}
              onSwipeNext={onNext}
              onSwipePrevious={onPrevious}
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              onVolumeChange={setViewerVolume}
              posterUrl={resolution.posterUrl}
              src={resolution.url}
              volume={viewerVolume}
            />
          ) : ready && resolution?.mediaType === "audio" && resolution.url ? (
            <AudioPlayerControls
              playbackMode={mediaPlaybackMode}
              onPlaybackModeChange={onMediaPlaybackModeChange}
              onEnded={() => { if (!preloadOnly) onMediaEnded?.(asset.assetId); }}
              key={resolution.url}
              autoPlay={!preloadOnly}
              keyboardShortcutsDisabled={preloadOnly}
              muted={viewerMuted}
              onError={handlePlaybackError}
              onMutedChange={setViewerMuted}
              onPresentationReady={notifyPresentationReady}
              onReady={() => setDirectApproved(true)}
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              onVolumeChange={setViewerVolume}
              playbackHandleRef={playbackHandleRef}
              src={resolution.url}
              volume={viewerVolume}
              waveformUrl={resolution.posterUrl}
            />
          ) : ready && resolution?.mediaType === "model" && resolution.url ? (
            // Slice C (Serpent-qvc6): the 3D viewport surface. Keyed so a
            // navigation to another asset remounts the WebGL session cleanly
            // (the modal itself is already keyed by assetId in App.tsx).
            <ModelViewerSurface
              api={api}
              asset={asset}
              folders={folders}
              isFullscreen={isFullscreen}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              linkedFolders={linkedFolders}
              onFullscreen={() => void toggleFullscreen()}
              onInfoNotice={onInfoNotice}
              onPresentationReady={notifyPresentationReady}
              preloadOnly={preloadOnly}
              sourceUrl={resolution.url}
            />
          ) : ready && resolution?.mediaType === "font" && resolution.url ? (
            // Serpent-485aeb: glyphs render in the Renderer with a FontFace;
            // preview text/size are view-only and never written back.
            <FontViewerSurface
              api={api}
              assetId={asset.assetId}
              isFullscreen={isFullscreen}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              onPresentationReady={notifyPresentationReady}
              sourceUrl={resolution.url}
            />
          ) : illustratorPdfPreview ? (
            <>
              {placeholderUrl ? (
                <ZoomableImage
                  alt={asset.displayName}
                  displayTransform={displayTransform}
                  fitRequestToken={fitRequestToken}
                  isFullscreen={isFullscreen}
                  keyboardShortcutsDisabled={preloadOnly}
                  key={asset.assetId}
                  onFullscreen={() => void toggleFullscreen()}
                  onPresentationReady={notifyPresentationReady}
                  onRotate={rotateViewerClockwise}
                  onRotateCounterClockwise={rotateViewerCounterClockwise}
                  onSwipeNext={onNext}
                  onSwipePrevious={onPrevious}
                  preloadOnly={preloadOnly}
                  src={placeholderUrl}
                />
              ) : null}
              <button
                aria-label={`${t("preview.illustratorPdfTitle")} ${t("preview.illustratorPdfBody")} ${t("preview.openWithSystem")}`}
                className="preview-info-badge preview-chrome-fade"
                data-hover-tip={`${t("preview.illustratorPdfTitle")} — ${t("preview.illustratorPdfBody")} ${t("preview.openWithSystem")}`}
                data-preview-notice="illustrator-pdf"
                onClick={() => void openExternal()}
                tabIndex={VIEWER_CHROME_TAB_INDEX}
                type="button"
              >
                <Icon name="info" size={14} />
              </button>
            </>
          ) : ready && resolution?.mediaType === "document" && resolution.url ? (
            resolution.sourceMimeType === "application/pdf" ? (
              <PdfViewerSurface
                api={api}
                assetId={asset.assetId}
                isFullscreen={isFullscreen}
                key={`${libraryId}:${asset.assetId}`}
                libraryId={libraryId}
                keyboardShortcutsDisabled={preloadOnly}
                onPresentationReady={notifyPresentationReady}
                placeholderUrl={placeholderUrl}
                sessionSignal={viewerSessionSignal}
                sourceUrl={resolution.url}
              />
            ) : (
              <HtmlViewerSurface
                isFullscreen={isFullscreen}
                key={`${libraryId}:${asset.assetId}`}
                onPresentationReady={notifyPresentationReady}
                sourceUrl={resolution.url}
              />
            )
          ) : asset.mediaType === "document" && placeholderUrl && !isIllustratorFile ? (
            <PdfViewerSurface
              api={api}
              assetId={asset.assetId}
              isFullscreen={isFullscreen}
              key={`${libraryId}:${asset.assetId}`}
              libraryId={libraryId}
              keyboardShortcutsDisabled={preloadOnly}
              onPresentationReady={notifyPresentationReady}
              placeholderUrl={placeholderUrl}
              sessionSignal={viewerSessionSignal}
              sourceUrl={null}
            />
          ) : ready && resolution?.mediaType === "text" ? (
            <TextViewerControls
              key={`${libraryId}:${asset.assetId}`}
              ref={textViewerRef}
              api={api}
              assetId={asset.assetId}
              libraryId={libraryId}
              markdown={isMarkdownTextName(asset.relativeFilePath ?? asset.displayName)}
              onClose={onClose}
              onDirtyChange={preloadOnly ? undefined : onTextDirtyChange}
              onPresentationReady={notifyPresentationReady}
              onSaved={() => setDirectApproved(true)}
            />
          ) : showImage && imageSrc && asset.spriteSheet && !preloadOnly ? (
            <SpriteViewerPlayer
              alt={asset.displayName}
              assetId={asset.assetId}
              autoPlay
              displayTransform={displayTransform}
              fitRequestToken={fitRequestToken}
              isFullscreen={isFullscreen}
              key={asset.assetId}
              keyboardShortcutsDisabled={preloadOnly}
              onFullscreen={() => void toggleFullscreen()}
              onPresentationReady={notifyPresentationReady}
              onRotate={rotateViewerClockwise}
              onRotateCounterClockwise={rotateViewerCounterClockwise}
              onSwipeNext={onNext}
              onSwipePrevious={onPrevious}
              onUpdateSpriteSheet={
                onUpdateSpriteSheet
                  ? (nextSprite) => onUpdateSpriteSheet(asset.assetId, nextSprite)
                  : undefined
              }
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              playbackHandleRef={playbackHandleRef}
              positionMode={positionMode}
              onPositionModeChange={onPositionModeChange}
              sprite={asset.spriteSheet}
              src={imageSrc}
            />
          ) : showImage && imageSrc && isGifDisplayName(asset.displayName) && !preloadOnly ? (
            <GifViewerPlayer
              alt={asset.displayName}
              autoPlay
              playbackHandleRef={playbackHandleRef}
              colorSpaceOptions={resolution?.colorSpace?.options}
              colorSpaceValue={
                selectedColorSpace ?? resolution?.colorSpace?.id
              }
              displayTransform={displayTransform}
              fitRequestToken={fitRequestToken}
              isFullscreen={isFullscreen}
              key={asset.assetId}
              keyboardShortcutsDisabled={preloadOnly}
              onColorSpaceChange={selectColorSpace}
              onFullscreen={() => void toggleFullscreen()}
              onPresentationReady={notifyPresentationReady}
              onRotate={rotateViewerClockwise}
              onRotateCounterClockwise={rotateViewerCounterClockwise}
              onSwipeNext={onNext}
              onSwipePrevious={onPrevious}
              onUserActivity={() => onChromeActivity("pointerdownOrClick")}
              positionMode={positionMode}
              onPositionModeChange={onPositionModeChange}
              placeholderSrc={placeholderUrl ?? undefined}
              src={imageSrc}
            />
          ) : showImage && imageSrc ? (
            <ZoomableImage
              alt={asset.displayName}
              tabImage={tabImages && asset.mediaType === "image" && resolution?.status === "ready" && resolution.url && !resolution.liveUrl
                ? { cache: tabImages, assetId: asset.assetId, revisionId: asset.currentRevisionId }
                : undefined}
              liveUrl={resolution?.liveUrl && !preloadOnly ? resolution.liveUrl : undefined}
                displayTransform={displayTransform}
                fitRequestToken={fitRequestToken}
                colorSpaceOptions={resolution?.colorSpace?.options}
                colorSpaceValue={
                  selectedColorSpace ?? resolution?.colorSpace?.id
                }
                isFullscreen={isFullscreen}
                isResolvingOriginal={Boolean(
                  placeholderUrl && !resolution?.url && !viewerError,
                )}
                keyboardShortcutsDisabled={preloadOnly}
                key={asset.assetId}
                onColorSpaceChange={selectColorSpace}
                onEnableSpriteSheet={
                  spriteEligible && !asset.spriteSheet ? toggleSpriteFromViewer : undefined
                }
                onFullscreen={() => void toggleFullscreen()}
                onRotate={rotateViewerClockwise}
                onRotateCounterClockwise={rotateViewerCounterClockwise}
                onSwipeNext={onNext}
                onSwipePrevious={onPrevious}
                placeholderSrc={placeholderUrl ?? undefined}
                isAnimated={isGifDisplayName(asset.displayName)}
                onPresentationReady={notifyPresentationReady}
                ref={zoomableImageRef}
                onFullImageReadyChange={setFullImageReady}
              preloadOnly={preloadOnly}
              src={imageSrc}
            />
          ) : unsupported ? (
            <div className="preview-state" role="status">
              <strong>{t("preview.unsupportedTitle")}</strong>
              <p>
                {t("preview.unsupportedFormat")} {t("preview.openWithSystem")}
              </p>
              <ViewerFailureDetails
                errorCode={viewerFailureCode ?? resolution?.errorCode ?? "UNSUPPORTED_FORMAT"}
                reason={viewerFailureReason}
              />
              <button
                onClick={() => void openExternal()}
                tabIndex={VIEWER_CHROME_TAB_INDEX}
                type="button"
              >
                {t("preview.openExternal")}
              </button>
            </div>
          ) : (
            <div
              className={`preview-state${primarySurface === "unavailable" || viewerError ? " is-error" : ""}`}
              role={viewerError ? "alert" : "status"}
            >
              <strong>
                {primarySurface === "waiting"
                  ? t("preview.generating")
                  : t(
                      viewerOpenFailureMessageKey(
                        classifyViewerOpenFailure({
                          errorCode: viewerFailureCode ?? resolution?.errorCode,
                          reason: viewerFailureReason,
                          status: resolution?.status,
                        }),
                      ),
                    )}
              </strong>
              {primarySurface === "waiting" && resolution ? (
                <p>{previewFailureMessage(resolution, t)}</p>
              ) : null}
              <ViewerFailureDetails
                errorCode={viewerFailureCode ?? resolution?.errorCode}
                reason={viewerFailureReason}
              />
              {primarySurface !== "waiting" && (
                <button
                  disabled={retrying}
                  onClick={() => void retry()}
                  tabIndex={VIEWER_CHROME_TAB_INDEX}
                  type="button"
                >
                  {retrying
                    ? t("preview.retrying")
                    : t("preview.retryGenerate")}
                </button>
              )}
            </div>
          )}
          {proxyFallbackState === "generating" ||
          proxyFallbackState === "loading" ? (
            <div className="preview-proxy-status" role="status">
              <span className="activity-pulse" aria-hidden />
              <span>
                {proxyFallbackState === "generating"
                  ? t("preview.proxyGenerating")
                  : t("preview.proxyLoading")}
              </span>
            </div>
          ) : null}
          {proxyNoticeVisible ? (
            <ProxyPlaybackNotice
              onHide={() => {
                proxyNoticeDismissedRef.current = true;
                setProxyNoticeVisible(false);
              }}
            />
          ) : null}
          {viewerError && ready && (
            <div className="preview-playback-error" role="alert">
              <div className="preview-playback-error-copy">
                <span>
                  {viewerFailureCode || resolution?.errorCode
                    ? t(
                        viewerOpenFailureMessageKey(
                          classifyViewerOpenFailure({
                            errorCode: viewerFailureCode ?? resolution?.errorCode,
                            reason: viewerFailureReason,
                            status: resolution?.status,
                          }),
                        ),
                      )
                    : viewerError}
                </span>
                <ViewerFailureDetails
                  errorCode={viewerFailureCode ?? resolution?.errorCode}
                  reason={viewerFailureReason}
                />
              </div>
              {!unsupported && (
                <button
                  disabled={retrying}
                  onClick={() => void retry()}
                  tabIndex={VIEWER_CHROME_TAB_INDEX}
                  type="button"
                >
                  {t("preview.retryGenerate")}
                </button>
              )}
            </div>
          )}
          {resolution?.exrPlanes && resolution.exrPlanes.length > 1 ? (
            <label className="preview-exr-plane-selector">
              <span>{t("preview.exrPlane")}</span>
              <Select
                appearance="inline"
                aria-label={t("preview.exrPlane")}
                onValueChange={selectExrPlane}
                options={resolution.exrPlanes.map((plane) => ({
                  value: String(plane.index),
                  label: plane.label,
                }))}
                value={String(resolution.selectedExrPlane ?? selectedExrPlane)}
              />
            </label>
          ) : null}
          <PluginViewerActionButtons
            assetId={asset.assetId}
            asset={asset}
            context={pluginContributionContext}
            libraryId={libraryId}
            pluginApi={pluginApi}
            refreshKey={pluginContributionRefreshKey}
          />
          <PluginViewerOverlays
            disabled={preloadOnly || matchedFormatViewer !== undefined}
            libraryId={libraryId}
            pluginApi={pluginApi}
            refreshKey={pluginContributionRefreshKey}
          />
          {!preloadOnly && matchedFormatViewer === undefined ? (
            <>
              <button
                aria-label={t("preview.previous")}
                className={`preview-nav is-prev preview-chrome-fade is-${chromeContrast.prev}`}
                disabled={!onPrevious}
                onClick={onPrevious}
                tabIndex={VIEWER_CHROME_TAB_INDEX}
                type="button"
              >
                <span className="preview-nav-glyph">
                  <Icon name="chevron-left" size={37} />
                  <Icon name="chevron-left" size={37} />
                </span>
              </button>
              <button
                aria-label={t("preview.next")}
                className={`preview-nav is-next preview-chrome-fade is-${chromeContrast.next}`}
                disabled={!onNext}
                onClick={onNext}
                tabIndex={VIEWER_CHROME_TAB_INDEX}
                type="button"
              >
                <span className="preview-nav-glyph">
                  <Icon name="chevron-right" size={37} />
                  <Icon name="chevron-right" size={37} />
                </span>
              </button>
            </>
          ) : null}
        </div>
        {viewerContextMenu && viewerContextMenuAvailable ? (
          <ViewerContextMenu
            chromeSettings={
              onToggleNavArrowsOnApproach && onToggleVideoTransportOnApproach
                ? {
                    arrowsOnApproach: navArrowsOnApproach,
                    onToggleArrows: onToggleNavArrowsOnApproach,
                    onToggleToolbar: onToggleVideoTransportOnApproach,
                    toolbarOnApproach: videoTransportOnApproach,
                  }
                : null
            }
            copyShortcut={copyShortcut}
            trashShortcut={formatRuntimeShortcut("asset.move-to-trash", shortcutPlatform)}
            oneToOneZoom={oneToOneZoomAvailable ? {
              originalReady: fullImageReady,
              active: zoomableImageRef.current?.isOneToOne() ?? false,
              onToggle: toggleOneToOneZoom,
            } : null}
            playback={
              playbackMenu
                ? {
                    ...(playbackMenu.frame
                      ? {
                          frameNextShortcut: formatRuntimeShortcut("viewer.video.frame-next", shortcutPlatform),
                          framePrevShortcut: formatRuntimeShortcut("viewer.video.frame-prev", shortcutPlatform),
                          onFrameNext: () => playbackHandleRef.current?.stepFrame?.(1),
                          onFramePrev: () => playbackHandleRef.current?.stepFrame?.(-1),
                        }
                      : {}),
                    ...(playbackMenu.rate
                      ? {
                          fasterShortcut: formatRuntimeShortcut("viewer.video.rate-faster", shortcutPlatform),
                          onFaster: () => playbackHandleRef.current?.stepRate("faster"),
                          onSlower: () => playbackHandleRef.current?.stepRate("slower"),
                          slowerShortcut: formatRuntimeShortcut("viewer.video.rate-slower", shortcutPlatform),
                        }
                      : {}),
                    mode: loadVideoSeekJumpPreferences().mode,
                    onSeek: (direction, unit) => playbackHandleRef.current?.seekBy(direction, unit),
                    onToggleMode: () => {
                      const current = loadVideoSeekJumpPreferences();
                      saveVideoSeekJumpPreferences({
                        ...current,
                        mode: current.mode === "time" ? "percent" : "time",
                      });
                    },
                    percent: loadVideoSeekJumpPreferences().percent,
                    seconds: loadVideoSeekJumpPreferences().seconds,
                    seekBackShortcut: formatRuntimeShortcut("viewer.video.seek-back", shortcutPlatform),
                    seekForwardShortcut: formatRuntimeShortcut("viewer.video.seek-forward", shortcutPlatform),
                  }
                : null
            }
            copyPathShortcut={copyPathShortcut}
            onCopyFilePath={
              asset.deletedAt || asset.availability !== "available"
                ? undefined
                : () => void copyViewerFilePath()
            }
            flipHorizontal={displayTransform.flipHorizontal}
            flipVertical={displayTransform.flipVertical}
            fitShortcut={fitShortcut}
            isFullscreen={isFullscreen}
            onCopy={() => void copyViewerAsset()}
            onClose={closeViewerContextMenu}
            onFit={fitViewer}
            onFlipHorizontal={flipViewerHorizontal}
            onFlipVertical={flipViewerVertical}
            onFullscreen={() => void toggleFullscreen()}
            onRotate={rotateViewerClockwise}
            onRotateCounterClockwise={rotateViewerCounterClockwise}
            position={viewerContextMenu}
            transformable={viewerTransformable}
            canTrash={canTrashAsset}
            canDiskDelete={canDiskDeleteAsset}
            canPermanentDelete={canPermanentDelete}
            canRemoveFromCollection={canRemoveFromCollection}
            diskDeleteLinked={asset.locationKind === "linked"}
            onTrash={() => onTrashAsset?.()}
            onDiskDelete={() => onDiskDeleteAsset?.()}
            onPermanentDelete={() => onPermanentDelete?.()}
            onRemoveFromCollection={() => onRemoveFromCollection?.()}
            spriteSheetActive={Boolean(asset.spriteSheet)}
            onToggleSpriteSheet={spriteEligible ? toggleSpriteFromViewer : undefined}
          />
        ) : null}
      </ShellSurface>
    </ViewerSurface>
  );
});

/**
 * Keep the current surface visible while the next asset resolves and decodes.
 * App-level asset navigation used to key the whole modal, so React removed
 * the decoded thumbnail before the replacement could paint. The transition
 * host keeps both keyed surfaces alive and only promotes the target after it
 * has a presentable frame (or an actionable error surface).
 */
export const AssetPreviewModal = forwardRef<
  AssetPreviewModalHandle,
  AssetPreviewModalProps
>(function AssetPreviewModal(props, ref) {
  const { asset, ...contentProps } = props;
  const t = useT();
  const videoTransportOnApproach = props.videoTransportOnApproach ?? false;
  const chromeIdle = props.chromeIdle;
  const navArrowsOnApproach = props.navArrowsOnApproach ?? true;
  const [navNear, setNavNear] = useState<"prev" | "next" | null>(null);
  const fullscreenRootRef = useRef<HTMLDivElement>(null);
  const fullscreenStageRef = useRef<ViewerFullscreenStageController | null>(null);
  if (!fullscreenStageRef.current) {
    fullscreenStageRef.current = createViewerFullscreenStageController();
  }
  useEffect(() => {
    const stage = fullscreenStageRef.current;
    const root = fullscreenRootRef.current;
    return () => {
      stage?.clear(root);
    };
  }, []);
  useEffect(() => {
    const shell = (window as Window & { serpent?: { shell?: SerpentShellApi } })
      .serpent?.shell;
    shell?.setViewerEscapeHandlingActive(true);
    return () => shell?.setViewerEscapeHandlingActive(false);
  }, []);
  const [activeAsset, setActiveAsset] = useState(asset);
  const [promotedTargetId, setPromotedTargetId] = useState<string | null>(null);
  const [localPositionMode, setLocalPositionMode] =
    useState<ViewerPositionMode | undefined>(props.positionMode);
  const positionMode = props.positionMode ?? localPositionMode;
  const onPositionModeChange = props.onPositionModeChange;
  const rememberPositionMode = useCallback((mode: ViewerPositionMode) => {
    setLocalPositionMode(mode);
    onPositionModeChange?.(mode);
  }, [onPositionModeChange]);
  // The first opened asset shows its bar, then idle slides it away. Switching
  // assets must start hidden: the navigation key wakes chrome, and a playing
  // video can emit a stationary pointermove that would otherwise pin the bar.
  const [drawer, setDrawer] = useState(INITIAL_VIEWER_DRAWER_STATE);
  const dispatchDrawer = useCallback((event: ViewerDrawerEvent) => {
    setDrawer((current) => reduceViewerDrawer(current, event));
  }, []);
  const lastPointerRef = useRef<PointerSample | null>(null);
  const seenAssetIdRef = useRef(asset.assetId);
  const latestAssetIdRef = useRef(asset.assetId);
  latestAssetIdRef.current = asset.assetId;

  const readNavNear = useCallback(
    (clientX: number, clientY: number, boundsOverride?: DOMRect) => {
      if (!navArrowsOnApproach) return null;
      const host = fullscreenRootRef.current;
      if (!host) return null;
      const bounds = boundsOverride ?? host.getBoundingClientRect();
      return viewerNavigationSide(bounds, clientX, clientY);
    },
    [navArrowsOnApproach],
  );

  const readPointerBands = useCallback(
    (
      clientX: number,
      clientY: number,
      target?: EventTarget | null,
      boundsOverride?: DOMRect,
    ) => {
      const host = fullscreenRootRef.current;
      if (!host) return { bottom: false, top: false };
      const bounds = boundsOverride ?? host.getBoundingClientRect();
      const interactiveBottomSelector =
        ".preview-video-controls, .preview-zoom-controls, .preview-video-rate-menu, .sprite-viewer-settings-popover, [role='listbox']";
      const openBottomPopupSelector =
        ".preview-video-controls [aria-expanded='true'], .preview-zoom-controls [aria-expanded='true'], .preview-video-rate-menu, .sprite-viewer-settings-popover";
      const targetEl =
        target instanceof Element
          ? target
          : typeof document !== "undefined"
            ? document.elementFromPoint(clientX, clientY)
            : null;
      const inInteractiveBottom =
        Boolean(targetEl?.closest(interactiveBottomSelector)) ||
        Boolean(host.querySelector(openBottomPopupSelector));
      return {
        bottom:
          inInteractiveBottom ||
          pointerInVideoTransportZone(bounds, clientX, clientY),
        top: pointerInViewerTopZone(bounds, clientX, clientY),
      };
    },
    [],
  );

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      // During active drag-to-pan (mouse button pressed), skip forced layout
      // bounds reads, DOM selector probes, and nav/drawer React state updates.
      if (event.buttons !== 0) {
        lastPointerRef.current = { x: event.clientX, y: event.clientY };
        return;
      }
      const userMove = pointerEventIsUserMove(event);
      const ignored = shouldIgnoreViewerPointerMove(
        event,
        lastPointerRef.current,
      );
      if (!userMove || ignored) {
        dispatchDrawer({
          type: "pointer-move",
          approach: videoTransportOnApproach,
          userMove,
          ignored,
          bands: { bottom: false, top: false },
        });
        return;
      }
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      const bounds = fullscreenRootRef.current?.getBoundingClientRect();
      const nextNavNear = readNavNear(event.clientX, event.clientY, bounds);
      setNavNear((prev) => (prev === nextNavNear ? prev : nextNavNear));
      dispatchDrawer({
        type: "pointer-move",
        approach: videoTransportOnApproach,
        userMove: true,
        ignored: false,
        bands: readPointerBands(
          event.clientX,
          event.clientY,
          event.target,
          bounds,
        ),
      });
    };
    const onLeaveWindow = (event: PointerEvent) => {
      if (event.relatedTarget !== null) return;
      lastPointerRef.current = null;
      setNavNear(null);
      dispatchDrawer({
        type: "pointer-left-window",
        approach: videoTransportOnApproach,
      });
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerout", onLeaveWindow, true);
    return () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerout", onLeaveWindow, true);
    };
  }, [dispatchDrawer, readNavNear, readPointerBands, videoTransportOnApproach]);

  useEffect(() => {
    if (seenAssetIdRef.current === asset.assetId) return;
    seenAssetIdRef.current = asset.assetId;
    const last = lastPointerRef.current;
    setNavNear(last ? readNavNear(last.x, last.y) : null);
    dispatchDrawer({
      type: "asset-changed",
      approach: videoTransportOnApproach,
      hasPointer: last !== null,
      bands: last ? readPointerBands(last.x, last.y) : { bottom: false, top: false },
    });
  }, [asset.assetId, dispatchDrawer, readNavNear, readPointerBands, videoTransportOnApproach]);

  useEffect(() => {
    if (!chromeIdle) return;
    dispatchDrawer({ type: "chrome-idle", approach: videoTransportOnApproach });
  }, [chromeIdle, dispatchDrawer, videoTransportOnApproach]);

  // Metadata/revision updates for the currently displayed asset should not
  // wait for a navigation transition. A different asset still preloads.
  useEffect(() => {
    if (activeAsset.assetId !== asset.assetId) return;
    setActiveAsset(asset);
  }, [activeAsset.assetId, asset]);

  const targetIsCurrent = activeAsset.assetId === asset.assetId;
  const targetWasPromoted =
    !targetIsCurrent && promotedTargetId === asset.assetId;
  const promoteTarget = useCallback(() => {
    if (latestAssetIdRef.current !== asset.assetId) return;
    setActiveAsset(asset);
    setPromotedTargetId(asset.assetId);
  }, [asset]);

  return (
    <div
      className={`workspace-viewer-transition${drawer.open ? " is-drawer-open" : ""}${videoTransportOnApproach ? " is-toolbar-proximity" : ""}${drawer.toolbarNear ? " is-toolbar-near" : ""}${drawer.toolbarNearTop ? " is-toolbar-near-top" : ""}`}
      ref={fullscreenRootRef}
    >
      {!targetIsCurrent && !targetWasPromoted ? (
        <AssetPreviewModalContent
          {...contentProps}
          asset={activeAsset}
          positionMode={positionMode}
          onPositionModeChange={rememberPositionMode}
          fullscreenRootRef={fullscreenRootRef}
          fullscreenStage={fullscreenStageRef.current}
          key={activeAsset.assetId}
          navNear={navNear}
          onPresentationReady={undefined}
          preloadOnly={false}
          ref={ref}
        />
      ) : null}
      {
        <AssetPreviewModalContent
          {...contentProps}
          asset={asset}
          positionMode={positionMode}
          onPositionModeChange={rememberPositionMode}
          fullscreenRootRef={fullscreenRootRef}
          fullscreenStage={fullscreenStageRef.current}
          key={asset.assetId}
          navNear={navNear}
          onPresentationReady={promoteTarget}
          preloadOnly={!targetIsCurrent && !targetWasPromoted}
          ref={targetIsCurrent || targetWasPromoted ? ref : undefined}
        />
      }
      {promotedTargetId !== asset.assetId && (
        <ViewerLoadingStatus key={`loading:${asset.assetId}`} label={t("preview.resolving")} />
      )}
    </div>
  );
});
