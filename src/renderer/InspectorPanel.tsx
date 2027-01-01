import { useTagTree } from "./tag-tree";
import {
  useState,
  useMemo,
  useRef,
  useEffect,
  useLayoutEffect,
} from "react";

import type { EntityAppearance } from "../shared/entity-appearance";
import type { FolderBrowseEntry } from "../shared/asset-types";
import { FolderInspectorBody } from "./folder-inspector";
import { Icon } from "./Icons";
import { RatingStars } from "./RatingStars";
import { ContextMenuProvider } from "./context-menu";
import { useInspectorTagEdit } from "./use-inspector-tag-edit";
import { copyTagNames, readTagNames, useInspectorTagClipboard } from "./use-inspector-tag-clipboard";
import { useTagMarquee } from "./use-tag-marquee";
import { isToggleSelectionModifier, resolveSelectionPlatform } from "./selection-modifiers";
import { InspectorTagChip } from "./InspectorTagChip";
import { InspectorTagGrid } from "./InspectorTagGrid";
import { useInspectorTagShortcuts } from "./inspector-tag-shortcuts";
import { InspectorCardFeelMotion } from "./inspector-card-feel-motion";
import { useInspectorCardFeel } from "./InspectorCardFeelProvider";
import { IconActionButton } from "./icon-action-button";
import { iconActionAttrs } from "./icon-action-attrs";
import { formatDuration } from "./App";
import { resolveInspectorPreviewSrc } from "./inspector-preview";
import { resolveAutoGrowHeight } from "./inspector-description-autogrow";
import {
  fitInspectorStackFrame,
  isEditableScalar,
  pickInspectorStackAssets,
  type InspectorMultiEditModel,
} from "./inspector-multi-edit";
import { toOpenableExternalUrl } from "../shared/external-url";
import { shouldShowAutoPaletteSection } from "../shared/palette-visibility";
import { isImeKeyboardEvent, shouldHoldDismissForIme } from "./ime-safe-dismiss";
import { TextAssetPreviewTile } from "./TextAssetPreviewTile";
import {
  buildTagSuggestions,
  namesFromTagInput,
  peelTagInput,
  moveTagSuggestionIndex,
  type TagSuggestion,
} from "./tag-suggestions";
import { useLocale } from "./i18n";
import { Switch } from "./ui/primitives/Switch";
import {
  DEFAULT_SPRITE_SHEET,
  detectSpriteSheetFromImageUrl,
} from "./sprite-sheet-playback";

import type { AssetSummary, AssetMetadataResult, ExtractedVideoMetadata, SpriteSheetMetadata, TagSummary } from "../shared/asset-types";
import { assetSourcePreviewUrl } from "../shared/asset-preview";
import {
  isEmbeddedImageMetadataExtension,
  mediaTypeHasPixelResolution,
} from "../shared/media-formats";
import type { PreviewResolution, SerpentLibraryApi } from "../shared/library-api";
import type { SerpentPluginManagerApi } from "../shared/plugin-manager-api";
import type { PluginContributionContext } from "../plugins/plugin-context";
import type {
  RendererLibrarySummary,
} from "../shared/protocol/responses";
import {
  buildEmbeddedMetadataRows,
  formatAudioTechnicalLine,
  formatVideoTechnicalLine,
  type EmbeddedMetadataField,
} from "./video-metadata-format";
import { buildFontInspectorRows } from "./font-inspector-rows";
import { buildModelInspectorRows } from "./model-inspector-rows";
import { isGifDisplayName } from "./gif-player-controls";
import {
  isSourceDirectGifCover,
  useStaticGifCoverUrl,
} from "./gif-static-frame-cache";
import {
  isCardHoverPreviewable,
  resolveLivePreviewMedia,
} from "./asset-card-hover-preview";
import { useAssetCardHoverPreview } from "./use-asset-card-hover-preview";
import { buildInspectorSummaryMetadata } from "./inspector-progressive-summary";
import { PluginInspectorSections } from "./plugin-inspector-sections";
import { PluginInspectorViews } from "./plugin-inspector-views";
import { createPluginMenuContributionContext } from "./plugin-contribution-context";
import { splitFilenameForDisplay } from "./filename-display";
import { SequenceFrameCanvas } from "./SequenceFrameCanvas";
import { advanceImageSequenceFrame } from "./image-sequence-playback";
import { sequencePreviewIntervalMs } from "./image-sequence-preview";
import { inspectorHeroPreviewKind } from "./inspector-hero-preview";
import { PaneSurface } from "./ui/surfaces";
import { isCorruptAsset } from "./availability-affordance";
import { SpritePreviewCanvas } from "./SpritePreviewCanvas";
import {
  isSpriteEligibleAsset,
  normalizeSpriteSheetInput,
  SPRITE_SHEET_LIMITS,
} from "./sprite-sheet-playback";
import {
  buildRawImageMetadataRows,
  type RawMetadataField,
} from "./raw-image-metadata-format";

// --- Local utility helpers (extracted from App.tsx) ---

function initials(value: string) {
  return value.trim().slice(0, 2).toUpperCase() || "SP";
}

function isCssColor(value: string) {
  return /^#[0-9a-f]{3,8}$/i.test(value) || /^(rgb|hsl)a?\(/i.test(value);
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

// Serpent-4bdd26 收编：Inspector 每次渲染格式化多个日期，缓存 formatter。
const inspectorDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function formatDateFull(value: string, unknownLabel: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? unknownLabel
    : inspectorDateFormatter.format(date);
}

const RAW_METADATA_LABEL_KEYS: Record<RawMetadataField, string> = {
  type: "inspector.rawType",
  size: "inspector.rawSize",
  location: "inspector.rawLocation",
  modifiedAt: "inspector.rawModifiedAt",
  captureDate: "inspector.rawCaptureDate",
  resolution: "inspector.rawResolution",
  author: "inspector.rawAuthor",
  cameraMake: "inspector.rawCameraMake",
  cameraModel: "inspector.rawCameraModel",
  lensModel: "inspector.rawLensModel",
  iso: "inspector.rawIso",
  fNumber: "inspector.rawFNumber",
  exposureTime: "inspector.rawExposureTime",
  exposureCompensation: "inspector.rawExposureCompensation",
  exposureProgram: "inspector.rawExposureProgram",
  meteringMode: "inspector.rawMeteringMode",
  flash: "inspector.rawFlash",
  focalLength: "inspector.rawFocalLength",
  title: "inspector.rawTitle",
  description: "inspector.rawDescription",
  gpsLatitude: "inspector.rawGpsLatitude",
  gpsLongitude: "inspector.rawGpsLongitude",
  orientation: "inspector.rawOrientation",
};

const EMBEDDED_METADATA_LABEL_KEYS: Record<Exclude<EmbeddedMetadataField, "custom">, string> = {
  title: "inspector.embeddedTitle",
  artist: "inspector.embeddedArtist",
  album: "inspector.embeddedAlbum",
  albumArtist: "inspector.embeddedAlbumArtist",
  trackNumber: "inspector.embeddedTrack",
  discNumber: "inspector.embeddedDisc",
  genre: "inspector.embeddedGenre",
  composer: "inspector.embeddedComposer",
  date: "inspector.embeddedDate",
  comment: "inspector.embeddedComment",
  copyright: "inspector.embeddedCopyright",
};

// --- Types ---

export interface AiContent {
  assetId: string;
  description?: string;
  tags?: string[];
  rating?: number;
  modelVersion?: string;
}

export interface InspectorPanelProps {
  selectedAsset: AssetSummary | undefined;
  selectedAssetIds?: readonly string[];
  /** Full multi-selection in canvas order; primary is still `selectedAsset`. */
  selectedAssets?: AssetSummary[];
  library: RendererLibrarySummary | null;
  api?: SerpentLibraryApi | null;
  allAssetCount: number;
  folderCount: number;
  loadMetadata: () => void;
  // Metadata editor state
  assetMetadata: AssetMetadataResult | null;
  versionConflict: boolean;
  editDescription: string;
  editRating: number;
  editFavorite: boolean;
  editSourceUrl: string;
  editAuthor: string;
  displayedPalette: string[];
  automaticPaletteRatios: Map<string, number>;
  aiContent: AiContent | null;
  /** True while an AI analyze request is in flight for the library. */
  aiAnalyzing?: boolean;
  /** Description field currently shows AI-layer text (human layer empty). */
  descriptionIsAi?: boolean;
  /** Serpent-t8sw: when false, hide AI corner badges (data retained). */
  showAiBadges?: boolean;
  // Metadata editor handlers
  handleMetadataDescriptionSave: () => void;
  handleMetadataDescriptionInput: (
    e: React.ChangeEvent<HTMLTextAreaElement>,
  ) => void;
  handleRatingClick: (star: number) => void;
  handleFavoriteToggle: () => void;
  handleSourceUrlSave: () => void;
  handleSourceUrlInput: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleAuthorSave: () => void;
  handleAuthorInput: (e: React.ChangeEvent<HTMLInputElement>) => void;
  // Tag chip props (REQ-TAG-003)
  allTags: TagSummary[];
  onAssignTagToAsset?: (tagId: string) => void;
  onRemoveTagFromAsset?: (tagId: string) => void | Promise<void | boolean>;
  onFilterTag?: (tagId: string) => void;
  onRenameTag?: (tagId: string, name: string) => Promise<boolean>;
  onCreateAndAssignTag?: (tagName: string) => void;
  onApplyTagNames?: (tagNames: string[]) => void | Promise<boolean>;
  // REQ-MENU-007 / REQ-SELECT-004: multi-select UE edit model (null = single-asset path).
  multiEdit?: InspectorMultiEditModel | null;
  /** 点击色卡分段复制颜色后的反馈（toast 由 App 统一发）。copied=false 表示剪贴板写入失败。 */
  onPaletteColorCopy?: (color: string, copied: boolean) => void;
  /** 在系统浏览器中打开当前源链接（URL 有效性由主进程二次校验）。 */
  onOpenSourceUrl?: () => void;
  pluginApi?: SerpentPluginManagerApi;
  libraryId?: string;
  pluginContributionRefreshKey?: string | null;
  /** Re-read progressive extracted metadata after a secondary job commits. */
  extractedMetadataRefreshKey?: number;
  /** Auto-play GIFs in the inspector hero preview (default true). */
  gifAutoPlay?: boolean;
  onSaveSpriteSheet?: (spriteSheet: SpriteSheetMetadata | null) => void;
  /** Canvas folder selection, or the folder currently open when nothing is selected. */
  folderInspector?: {
    entries: FolderBrowseEntry[];
    appearance?: EntityAppearance | null;
    byteSize: number | null;
    onRelinkFolder?: (folderId: string) => void;
  } | null;
}

function InspectorHeroSinglePreview({
  asset,
  library,
  livePreview,
  api,
  cardFeelEnabled = false,
  gifAutoPlay = true,
}: {
  asset: AssetSummary;
  library: RendererLibrarySummary | null;
  /** Ready GIF/video resolution to loop-play (Serpent-a9n); null = static only. */
  livePreview?: PreviewResolution | null;
  api?: SerpentLibraryApi | null;
  cardFeelEnabled?: boolean;
  gifAutoPlay?: boolean;
}) {
  const rawPreviewSrc = resolveInspectorPreviewSrc(asset, library);
  const shouldFreezeGif =
    !gifAutoPlay && isSourceDirectGifCover(rawPreviewSrc, asset.displayName);
  const previewSrc = useStaticGifCoverUrl(rawPreviewSrc ?? null, shouldFreezeGif);
  const [decoded, setDecoded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const live = resolveLivePreviewMedia(Boolean(livePreview), livePreview);
  const resolvedImageSrc =
    live.kind === "gif" && live.url && gifAutoPlay
      ? live.url
      : (previewSrc ?? undefined);

  useLayoutEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setDecoded(true);
    }
  }, [resolvedImageSrc]);
  const cardFeelTiltProps = cardFeelEnabled
    ? ({ "data-card-feel-tilt": "" } as const)
    : {};

  if (asset.mediaType === "text") {
    if (!api || !library) {
      return (
        <div
          className="inspector-hero-preview inspector-hero-preview-fallback"
          {...cardFeelTiltProps}
        >
          <Icon name="file" size={20} />
        </div>
      );
    }
    return (
      <TextAssetPreviewTile
        api={api}
        assetId={asset.assetId}
        cardFeelTilt={cardFeelEnabled}
        className="inspector-hero-preview inspector-hero-text-preview text-asset-preview"
        fileName={asset.relativeFilePath || asset.displayName}
        libraryId={library.libraryId}
        revisionId={asset.currentRevisionId}
        snippetClassName="inspector-hero-text-snippet text-asset-preview-snippet"
      />
    );
  }

  if (!previewSrc && !live.url) {
    return (
      <div
        className="inspector-hero-preview inspector-hero-preview-fallback"
        {...cardFeelTiltProps}
      >
        <Icon name="file" size={20} />
      </div>
    );
  }

  if (asset.spriteSheet && library) {
    const spriteUrl =
      assetSourcePreviewUrl(library.libraryId, asset.assetId, asset.currentRevisionId)
      || previewSrc
      || "";
    if (spriteUrl) {
      return (
        <div className="inspector-hero-preview inspector-hero-sequence-preview">
          <div className="inspector-hero-face" {...cardFeelTiltProps}>
            <SpritePreviewCanvas
              alt={asset.displayName}
              className="sprite-preview-canvas"
              playing={!asset.deletedAt && asset.availability !== "missing"}
              sprite={asset.spriteSheet}
              src={spriteUrl}
            />
          </div>
        </div>
      );
    }
  }

  if (live.kind === "video" && live.url) {
    return (
      <div className="inspector-hero-preview">
        <div className="inspector-hero-face" {...cardFeelTiltProps}>
          <video
            autoPlay
            className="inspector-hero-image"
            loop
            muted
            playsInline
            poster={previewSrc ?? undefined}
            preload="metadata"
            src={live.url}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="inspector-hero-preview">
      {!decoded && <Icon name="file" size={20} />}
      <div className="inspector-hero-face" {...cardFeelTiltProps}>
        <img
          alt={asset.displayName}
          className={
            decoded ? "inspector-hero-image" : "inspector-hero-image is-loading"
          }
          onLoad={(event) => {
            const image = event.currentTarget;
            if (image.complete && image.naturalWidth > 0) setDecoded(true);
          }}
          ref={imgRef}
          src={resolvedImageSrc}
        />
      </div>
    </div>
  );
}

function InspectorHeroSequencePreview({
  asset,
  library,
  cardFeelEnabled = false,
}: {
  asset: AssetSummary;
  library: RendererLibrarySummary | null;
  cardFeelEnabled?: boolean;
}) {
  const sequence = asset.sequence;
  const [frameIndex, setFrameIndex] = useState(0);
  const cardFeelTiltProps = cardFeelEnabled
    ? ({ "data-card-feel-tilt": "" } as const)
    : {};

  useEffect(() => {
    if (!sequence || sequence.frames.length < 2) return undefined;
    const timer = window.setInterval(
      () =>
        setFrameIndex((current) =>
          advanceImageSequenceFrame(current, sequence.frames.length, true),
        ),
      sequencePreviewIntervalMs(sequence.fps),
    );
    return () => window.clearInterval(timer);
  }, [sequence]);

  if (!sequence || sequence.frames.length < 2 || !library) {
    return (
      <InspectorHeroSinglePreview
        asset={asset}
        cardFeelEnabled={cardFeelEnabled}
        library={library}
      />
    );
  }

  return (
    <div className="inspector-hero-preview inspector-hero-sequence-preview">
      <div className="inspector-hero-face" {...cardFeelTiltProps}>
        <SequenceFrameCanvas
          alt={asset.displayName}
          fallbackUrl={resolveInspectorPreviewSrc(asset, library)}
          frameIndex={frameIndex % sequence.frames.length}
          frames={sequence.frames}
          libraryId={library.libraryId}
        />
      </div>
    </div>
  );
}

function InspectorHeroStackLayer({
  asset,
  library,
  depthFromFront,
  zIndex,
  onPrimaryDecoded,
}: {
  asset: AssetSummary;
  library: RendererLibrarySummary | null;
  depthFromFront: number;
  zIndex: number;
  onPrimaryDecoded?: (size: { width: number; height: number }) => void;
}) {
  const previewSrc = resolveInspectorPreviewSrc(asset, library);
  const [decoded, setDecoded] = useState(false);

  return (
    <div
      aria-hidden={depthFromFront > 0 || undefined}
      className="inspector-hero-stack-layer"
      data-depth={depthFromFront}
      style={{ zIndex }}
    >
      {previewSrc ? (
        <img
          alt=""
          className={
            decoded
              ? "inspector-hero-stack-image"
              : "inspector-hero-stack-image is-loading"
          }
          onLoad={(event) => {
            const image = event.currentTarget;
            if (!(image.complete && image.naturalWidth > 0)) return;
            setDecoded(true);
            onPrimaryDecoded?.({
              width: image.naturalWidth,
              height: image.naturalHeight,
            });
          }}
          src={previewSrc}
        />
      ) : (
        <div className="inspector-hero-stack-fallback">
          <Icon name="file" size={20} />
        </div>
      )}
    </div>
  );
}

function InspectorHeroMultiStack({
  primary,
  stackAssets,
  library,
  title,
}: {
  primary: AssetSummary;
  stackAssets: readonly AssetSummary[];
  library: RendererLibrarySummary | null;
  title: string;
}) {
  const stackRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(
    null,
  );
  // Back → front so the primary (first in stackAssets) paints on top.
  const layers = useMemo(() => [...stackAssets].reverse(), [stackAssets]);

  const handlePrimaryDecoded = (natural: {
    width: number;
    height: number;
  }) => {
    const host = stackRef.current;
    if (!host) return;
    const styles = getComputedStyle(host);
    const padX =
      (Number.parseFloat(styles.paddingLeft) || 0) +
      (Number.parseFloat(styles.paddingRight) || 0);
    const maxWidth = Math.max(48, host.clientWidth - padX);
    // Tall enough to read portrait thumbs; still below single-select hero
    // (min(360px, 45vh)) so the filename under multi-select stays visible.
    const maxHeight = Math.min(280, Math.round(window.innerHeight * 0.36));
    setFrame(
      fitInspectorStackFrame(
        natural.width,
        natural.height,
        maxWidth,
        maxHeight,
      ),
    );
  };

  return (
    <div
      aria-label={title}
      className="inspector-hero-stack"
      data-layer-count={layers.length}
      ref={stackRef}
    >
      <div
        className="inspector-hero-stack-stage"
        style={
          frame ? { width: frame.width, height: frame.height } : undefined
        }
      >
        {layers.map((layerAsset, index) => {
          const depthFromFront = layers.length - 1 - index;
          const isPrimaryLayer = layerAsset.assetId === primary.assetId;
          return (
            <InspectorHeroStackLayer
              asset={layerAsset}
              depthFromFront={depthFromFront}
              key={layerAsset.assetId}
              library={library}
              onPrimaryDecoded={
                isPrimaryLayer ? handlePrimaryDecoded : undefined
              }
              zIndex={index + 1}
            />
          );
        })}
      </div>
    </div>
  );
}

function InspectorHero({
  asset,
  selectedAssets,
  infoParts,
  library,
  selectionCount,
  livePreview,
  api,
  cardFeelEnabled = false,
  gifAutoPlay = true,
}: {
  asset: AssetSummary;
  selectedAssets: readonly AssetSummary[];
  infoParts: string[];
  library: RendererLibrarySummary | null;
  selectionCount: number;
  /** Serpent-a9n: only ever passed/used for single selection. */
  livePreview?: PreviewResolution | null;
  api?: SerpentLibraryApi | null;
  cardFeelEnabled?: boolean;
  gifAutoPlay?: boolean;
}) {
  const { t } = useLocale();
  const isMulti = selectionCount >= 2;
  const heroKind = inspectorHeroPreviewKind({
    selectionCount,
    sequenceFrameCount: asset.sequence?.frames.length,
  });
  const stackAssets = useMemo(
    () =>
      heroKind === "multi-stack"
        ? pickInspectorStackAssets(asset, selectedAssets, 3)
        : [asset],
    [asset, heroKind, selectedAssets],
  );
  const title = isMulti
    ? t("inspector.multiSelectionTitle", {
        name: asset.displayName,
        count: selectionCount,
      })
    : asset.displayName;
  const filenameParts = !isMulti
    ? splitFilenameForDisplay(asset.displayName)
    : null;

  return (
    <div className={`inspector-hero-compact${isMulti ? " is-multi" : ""}`}>
      {heroKind === "multi-stack" ? (
        <InspectorHeroMultiStack
          key={`${asset.assetId}:${selectionCount}:${stackAssets
            .map((item) => item.assetId)
            .join(",")}`}
          library={library}
          primary={asset}
          stackAssets={stackAssets}
          title={title}
        />
      ) : heroKind === "sequence-playback" ? (
        <InspectorHeroSequencePreview
          key={asset.sequence?.sequenceId ?? asset.assetId}
          asset={asset}
          cardFeelEnabled={cardFeelEnabled}
          library={library}
        />
      ) : (
        <InspectorHeroSinglePreview
          api={api}
          asset={asset}
          cardFeelEnabled={cardFeelEnabled}
          gifAutoPlay={gifAutoPlay}
          library={library}
          livePreview={livePreview}
        />
      )}
      <strong className="inspector-hero-title" data-hover-tip={title}>
        {isMulti ? (
          <>
            {/* Serpent-poly1: name 可缩略、计数后缀不缩略，保证「等 N 个文件」始终可见。 */}
            <span className="inspector-multi-name">{asset.displayName}</span>
            <span className="inspector-multi-count">
              {t("inspector.multiSelectionCount", { count: selectionCount })}
            </span>
          </>
        ) : filenameParts ? (
          <>
            <span className="asset-filename-prefix">{filenameParts.prefix}</span>
            {filenameParts.tail ? (
              <span className="asset-filename-tail">{filenameParts.tail}</span>
            ) : null}
            {filenameParts.extension ? (
              <span className="asset-filename-extension">{filenameParts.extension}</span>
            ) : null}
          </>
        ) : (
          title
        )}
      </strong>
      {!isMulti && (
        <div className="inspector-compact-info">
          <span className="inspector-compact-meta">
            {infoParts.map((part, index) => (
              <span className="inspector-meta-part" key={part}>
                {index > 0 && <span className="inspector-meta-sep">·</span>}
                {part}
              </span>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}

// --- Tag chip colors ---

const TAG_CHIP_COLORS = [
  // a82: clean, clearly-hued palette (no olive/brown/teal-gray that read muddy
  // as light tints).
  "#2f80ed", "#27ae60", "#9b51e0", "#eb5757", "#0ea5e9",
  "#e0569b", "#5b5fe0", "#14b8a6", "#f2994a", "#7c3aed",
];

function tagColor(tagId: string) {
  let hash = 0;
  for (let i = 0; i < tagId.length; i++) {
    hash = tagId.charCodeAt(i) + ((hash << 5) - hash);
  }
  return TAG_CHIP_COLORS[Math.abs(hash) % TAG_CHIP_COLORS.length];
}

/**
 * Inspector section for editing Sprite Sheet grid parameters (`rows`, `cols`,
 * `frameCount`, `fps`) or disabling sprite mode when active.
 */
function InspectorSpriteSheetSection({
  asset,
  disabled,
  libraryId,
  onSave,
}: {
  asset: AssetSummary;
  disabled: boolean;
  libraryId: string | null;
  onSave: (spriteSheet: SpriteSheetMetadata | null) => void;
}) {
  const { t } = useLocale();
  const [detecting, setDetecting] = useState(false);
  const activeAssetIdRef = useRef(asset.assetId);
  useEffect(() => {
    activeAssetIdRef.current = asset.assetId;
  }, [asset.assetId]);

  const sprite = asset.spriteSheet;

  const handleToggle = async (nextChecked: boolean) => {
    if (disabled || detecting) return;
    if (!nextChecked) {
      onSave(null);
      return;
    }
    if (!libraryId) {
      onSave(DEFAULT_SPRITE_SHEET);
      return;
    }
    const targetAssetId = asset.assetId;
    setDetecting(true);
    try {
      const detected = await detectSpriteSheetFromImageUrl(
        assetSourcePreviewUrl(libraryId, targetAssetId, asset.currentRevisionId),
      );
      if (activeAssetIdRef.current !== targetAssetId) return;
      onSave(detected ?? DEFAULT_SPRITE_SHEET);
    } finally {
      if (activeAssetIdRef.current === targetAssetId) {
        setDetecting(false);
      }
    }
  };

  return (
    <div className="editor-field inspector-sprite-section">
      <div className="inspector-sprite-header">
        <span className="micro-label">{t("inspector.spriteSheet")}</span>
        <Switch
          aria-label={t("inspector.spriteSheet")}
          checked={Boolean(sprite)}
          disabled={disabled || detecting}
          onCheckedChange={(checked) => {
            void handleToggle(checked);
          }}
        />
      </div>
      {sprite ? (
        <InspectorSpriteSheetEditor
          assetId={asset.assetId}
          disabled={disabled}
          onSave={onSave}
          sprite={sprite}
        />
      ) : null}
    </div>
  );
}

function InspectorSpriteSheetEditor({
  assetId,
  disabled,
  onSave,
  sprite,
}: {
  assetId: string;
  disabled: boolean;
  onSave: (spriteSheet: SpriteSheetMetadata | null) => void;
  sprite: SpriteSheetMetadata;
}) {
  const { t } = useLocale();
  const spriteSyncKey = `${assetId}:${sprite.rows}:${sprite.cols}:${sprite.frameCount}:${sprite.fps}`;
  const [trackedSyncKey, setTrackedSyncKey] = useState(spriteSyncKey);
  const [draft, setDraft] = useState({
    rows: String(sprite.rows),
    cols: String(sprite.cols),
    frameCount: String(sprite.frameCount),
    fps: String(sprite.fps),
  });

  if (trackedSyncKey !== spriteSyncKey) {
    setTrackedSyncKey(spriteSyncKey);
    setDraft({
      rows: String(sprite.rows),
      cols: String(sprite.cols),
      frameCount: String(sprite.frameCount),
      fps: String(sprite.fps),
    });
  }

  const commitDraft = () => {
    if (disabled) return;
    const rawRows = Number.parseInt(draft.rows, 10);
    const rawCols = Number.parseInt(draft.cols, 10);
    const rawFrames = Number.parseInt(draft.frameCount, 10);
    const rawFps = Number.parseInt(draft.fps, 10);
    const nextRows = Number.isFinite(rawRows) ? rawRows : sprite.rows;
    const nextCols = Number.isFinite(rawCols) ? rawCols : sprite.cols;
    // When the user changes rows or cols without editing frameCount, keep
    // frameCount at full grid capacity if it previously matched full grid capacity.
    const wasFullGrid = sprite.frameCount === sprite.rows * sprite.cols;
    const rowsOrColsChanged = nextRows !== sprite.rows || nextCols !== sprite.cols;
    const nextNormalized = normalizeSpriteSheetInput({
      rows: nextRows,
      cols: nextCols,
      frameCount:
        rowsOrColsChanged && wasFullGrid && rawFrames === sprite.frameCount
          ? nextRows * nextCols
          : Number.isFinite(rawFrames)
            ? rawFrames
            : sprite.frameCount,
      fps: Number.isFinite(rawFps) ? rawFps : sprite.fps,
    });
    setDraft({
      rows: String(nextNormalized.rows),
      cols: String(nextNormalized.cols),
      frameCount: String(nextNormalized.frameCount),
      fps: String(nextNormalized.fps),
    });
    if (
      nextNormalized.rows !== sprite.rows
      || nextNormalized.cols !== sprite.cols
      || nextNormalized.frameCount !== sprite.frameCount
      || nextNormalized.fps !== sprite.fps
    ) {
      onSave(nextNormalized);
    }
  };

  return (
      <div className="inspector-sprite-grid">
        {(
          [
            ["rows", t("inspector.spriteRows"), SPRITE_SHEET_LIMITS.minRows, SPRITE_SHEET_LIMITS.maxRows],
            ["cols", t("inspector.spriteCols"), SPRITE_SHEET_LIMITS.minCols, SPRITE_SHEET_LIMITS.maxCols],
            ["frameCount", t("inspector.spriteFrames"), SPRITE_SHEET_LIMITS.minFrameCount, SPRITE_SHEET_LIMITS.maxFrameCount],
            ["fps", t("inspector.spriteFps"), SPRITE_SHEET_LIMITS.minFps, SPRITE_SHEET_LIMITS.maxFps],
          ] as const
        ).map(([field, label, min, max]) => (
          <label className="inspector-sprite-cell" key={field}>
            <span className="inspector-sprite-cell-label">{label}</span>
            <input
              className="text-field inspector-input inspector-sprite-number"
              disabled={disabled}
              inputMode="numeric"
              max={max}
              min={min}
              onBlur={commitDraft}
              onChange={(event) => {
                const value = event.currentTarget.value;
                setDraft((current) => ({ ...current, [field]: value }));
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commitDraft();
                  event.currentTarget.blur();
                }
              }}
              type="number"
              value={draft[field]}
            />
          </label>
        ))}
      </div>
  );
}

// --- Component ---

export function InspectorPanel(props: InspectorPanelProps) {
  const {
    selectedAsset,
    selectedAssets = [],
    library,
    api = null,
    allAssetCount,
    folderCount,
    loadMetadata,
    assetMetadata: rawAssetMetadata,
    versionConflict,
    editDescription,
    editRating,
    editFavorite,
    editSourceUrl,
    editAuthor,
    displayedPalette,
    automaticPaletteRatios,
    aiContent,
    aiAnalyzing = false,
    descriptionIsAi = false,
    showAiBadges = true,
    handleMetadataDescriptionSave,
    handleMetadataDescriptionInput,
    handleRatingClick,
    handleFavoriteToggle,
    handleSourceUrlSave,
    handleSourceUrlInput,
    handleAuthorSave,
    handleAuthorInput,
    allTags,
    onAssignTagToAsset,
    onRemoveTagFromAsset,
    onFilterTag,
    onRenameTag,
    onCreateAndAssignTag,
    onApplyTagNames,
    multiEdit = null,
    onPaletteColorCopy,
    onOpenSourceUrl,
    pluginApi,
    libraryId,
    pluginContributionRefreshKey = null,
    folderInspector = null,
    extractedMetadataRefreshKey = 0,
    gifAutoPlay = true,
    onSaveSpriteSheet,
  } = props;

  const { locale, t } = useLocale();
  const { enabled: inspectorCardFeelEnabled } = useInspectorCardFeel();
  const isMultiEdit = multiEdit !== null && multiEdit.selectionCount >= 2;
  const selectionCount = Math.max(
    multiEdit?.selectionCount ?? 0,
    selectedAssets.length,
    selectedAsset ? 1 : 0,
  );

  const pluginContributionContext = useMemo<PluginContributionContext>(() => {
    const contextAssets = selectedAssets.length > 0
      ? selectedAssets
      : selectedAsset === undefined ? [] : [selectedAsset];
    return createPluginMenuContributionContext({
      descriptor: { type: "workspace", assetIds: contextAssets.map((asset) => asset.assetId) },
      assets: contextAssets,
      libraryId: libraryId ?? library?.libraryId,
    });
  }, [library?.libraryId, libraryId, selectedAsset, selectedAssets]);

  // Serpent-a9n: single-selection GIF/video loops in the Inspector hero;
  // multi-selection never plays (isPreviewable is gated on selectionCount < 2,
  // independent of the canvas's own hover-preview so hovering an unrelated
  // card elsewhere never interrupts this asset's Inspector preview).
  const isSingleSelection = selectionCount < 2;
  const heroPreviewTargetId =
    isSingleSelection && selectedAsset ? selectedAsset.assetId : undefined;
  const isHeroPreviewable = (assetId: string) =>
    Boolean(
      isSingleSelection &&
        selectedAsset &&
        selectedAsset.assetId === assetId &&
        isCardHoverPreviewable(selectedAsset) &&
        (gifAutoPlay || !isGifDisplayName(selectedAsset.displayName)),
    );
  const { activePreviewAssetId: heroPreviewAssetId, activeResolution: heroPreview } =
    useAssetCardHoverPreview({
      api,
      libraryId: library?.libraryId,
      primarySelectedAssetId: heroPreviewTargetId,
      isPreviewable: isHeroPreviewable,
    });

  // Selection identity and metadata may resolve in separate async turns. Never
  // render the previous asset's fields beside the newly selected asset.
  const assetMetadata =
    rawAssetMetadata?.assetId === selectedAsset?.assetId
      ? rawAssetMetadata
      : null;
  const metadataReady = assetMetadata !== null;
  // AssetSummary already carries the fields users need to orient themselves
  // (name, dimensions, rating and favorite). Keep those visible while the
  // heavier tag/palette/AI metadata request fills in asynchronously.
  const displayMetadata: AssetMetadataResult | null = assetMetadata ??
    (selectedAsset ? buildInspectorSummaryMetadata(selectedAsset) : null);
  const displayDescription = metadataReady ? editDescription : "";
  const displayRatingValue = metadataReady
    ? editRating
    : (selectedAsset?.rating ?? 0);
  const displayFavorite = metadataReady
    ? editFavorite
    : Boolean(selectedAsset?.favorite);
  const displaySourceUrl = metadataReady ? editSourceUrl : "";

  // Tag input state
  const [tagInputValue, setTagInputValue] = useState("");
  const [pendingTagNames, setPendingTagNames] = useState<string[]>([]);
  const [showTagInput, setShowTagInput] = useState(false);
  const tagSelectionKey = selectedAssets.length > 0
    ? selectedAssets.map(asset => asset.assetId).join("\0")
    : selectedAsset?.assetId ?? "";
  const [activeTagSuggestionIndex, setActiveTagSuggestionIndex] = useState(-1);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagInputComposingRef = useRef(false);
  const [videoTechCache, setVideoTechCache] = useState<{
    assetId: string;
    metadata: ExtractedVideoMetadata;
  } | null>(null);

  useEffect(() => {
    if (showTagInput && tagInputRef.current) {
      tagInputRef.current.focus({ preventScroll: true });
    }
  }, [showTagInput]);

  // REQ-VIEW-003 / CU-D8 / Serpent-i07: fetch extracted metadata for video /
  // audio tech lines, GIF frames, and embedded image details. Display is derived
  // from cache identity so selection changes do not sync-setState.
  useEffect(() => {
    const assetId = selectedAsset?.assetId ?? null;
    const libraryId = library?.libraryId ?? null;
    const isVideo = selectedAsset?.mediaType === "video";
    const isAudio = selectedAsset?.mediaType === "audio";
    const isGif =
      selectedAsset != null && isGifDisplayName(selectedAsset.displayName);
    const isEmbeddedImage =
      selectedAsset?.mediaType === "image"
      && isEmbeddedImageMetadataExtension(selectedAsset.relativeFilePath);
    // Serpent-485aeb: font facts are read on demand from the font file itself.
    const isFont = selectedAsset?.mediaType === "font";
    const isModel = selectedAsset?.mediaType === "model";
    const shouldFetch =
      Boolean(
        api &&
          libraryId &&
          assetId &&
          (isVideo || isAudio || isGif || isEmbeddedImage || isFont || isModel) &&
          selectionCount < 2,
      );

    if (!shouldFetch || !api || !libraryId || !assetId) {
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const maxAttempts = 15;

    const load = async () => {
      try {
        const result = await api.getExtractedMetadata({ libraryId, assetId });
        if (cancelled) return;
        if (!result.ok) return;
        if (result.value.status === "ready" && result.value.metadata) {
          setVideoTechCache({
            assetId,
            metadata: result.value.metadata,
          });
        }
        const needsProgressiveMetadata =
          result.value.status === "ready"
          && result.value.metadataCompleteness === "header-only";
        if (
          (result.value.status === "pending"
            || result.value.status === "missing"
            || needsProgressiveMetadata)
          && attempts < maxAttempts
        ) {
          attempts += 1;
          pollTimer = setTimeout(() => {
            void load();
          }, 2000);
        }
      } catch {
        // Best-effort; Inspector stays without the tech line.
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [
    api,
    extractedMetadataRefreshKey,
    library?.libraryId,
    selectedAsset,
    selectionCount,
  ]);

  const videoTechMetadata =
    selectedAsset?.mediaType === "video"
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  const audioTechMetadata =
    selectedAsset?.mediaType === "audio"
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  const gifExtractedMetadata =
    selectedAsset != null
    && isGifDisplayName(selectedAsset.displayName)
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  const rawImageMetadata =
    selectedAsset?.mediaType === "image"
    && isEmbeddedImageMetadataExtension(selectedAsset.relativeFilePath)
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  const fontExtractedMetadata =
    selectedAsset?.mediaType === "font"
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  const modelExtractedMetadata =
    selectedAsset?.mediaType === "model"
    && selectionCount < 2
    && videoTechCache?.assetId === selectedAsset.assetId
      ? videoTechCache.metadata
      : null;

  // Embedded image author metadata is a fallback for the existing author field. Keep it
  // out of the technical strip so the author remains editable in the same
  // place as every other asset.
  const displayAuthor = metadataReady
    ? editAuthor
    : "";

  // Single-asset: that asset's tags. Multi-select: intersection only (REQ-SELECT-004).
  const displayedTags = useMemo(() => {
    if (isMultiEdit && multiEdit) {
      return multiEdit.tags.map((tag) => ({
        id: tag.id,
        name: tag.name,
        source: tag.source,
      }));
    }
    if (!displayMetadata?.tags) return [];
    return displayMetadata.tags.map((tag) => ({
      id: tag.id,
      name: tag.name,
      source: tag.source as "ai" | "user",
    }));
  }, [displayMetadata, isMultiEdit, multiEdit]);
  const tagEditor = useInspectorTagEdit(tagSelectionKey, onRemoveTagFromAsset, onApplyTagNames, displayedTags);
  const editingTags = tagEditor.active;
  const visibleTags = displayedTags.filter(tag => !tagEditor.removed.includes(tag.id));
  const tagClipboard = useInspectorTagClipboard(tagSelectionKey, visibleTags);
  const tagGridRef = useRef<HTMLDivElement>(null);
  const tagMarquee = useTagMarquee(tagGridRef, tagClipboard.selectedIds, tagClipboard.marquee);
  const [tagClipboardStatus, setTagClipboardStatus] = useState<{ key: string; error: string | null }>({ key: tagSelectionKey, error: null });
  if (tagClipboardStatus.key !== tagSelectionKey) {
    setTagClipboardStatus({ key: tagSelectionKey, error: null });
    setShowTagInput(false);
    setPendingTagNames([]);
    setTagInputValue("");
    setActiveTagSuggestionIndex(-1);
  }
  const tagClipboardError = tagClipboardStatus.key === tagSelectionKey ? tagClipboardStatus.error : null;
  const setTagClipboardError = (error: string | null) => setTagClipboardStatus({ key: tagSelectionKey, error });
  const copySelectedTags = async () => {
    if (tagClipboard.selectedNames.length === 0) return;
    try {
      await copyTagNames(tagClipboard.selectedNames, navigator.clipboard);
      setTagClipboardError(null);
    } catch {
      setTagClipboardError(t("inspector.copyTagsFailed"));
    }
  };
  const pasteTags = async () => {
    try {
      const names = await readTagNames(navigator.clipboard);
      if (names.length === 0) return;
      if (editingTags) tagEditor.add(names);
      else void onApplyTagNames?.(names);
      setTagClipboardError(null);
    } catch {
      setTagClipboardError(t("inspector.pasteTagsFailed"));
    }
  };
  const tagSectionRef = useRef<HTMLElement>(null);
  useInspectorTagShortcuts(tagSectionRef, () => { void copySelectedTags(); }, () => { void pasteTags(); });

  const displayedTagIds = useMemo(
    () => new Set(displayedTags.filter(tag => !tagEditor.removed.includes(tag.id)).map(tag => tag.id)),
    [displayedTags, tagEditor.removed],
  );

  const options = useMemo(() => {
    if (!showTagInput) return [];
    const pending = new Set([...pendingTagNames, ...tagEditor.added].map(name => name.toLocaleLowerCase()));
    return buildTagSuggestions(allTags, tagInputValue, displayedTagIds)
      .filter(tag => !pending.has(tag.name.toLocaleLowerCase()));
  }, [showTagInput, allTags, displayedTagIds, pendingTagNames, tagEditor.added, tagInputValue]);
  const tagTree = useTagTree(options, !tagInputValue.trim(), () => setActiveTagSuggestionIndex(-1));
  const tagSuggestions = tagTree.values;
  useEffect(() => {
    if (activeTagSuggestionIndex >= 0) {
      document.getElementById(`tag-suggestion-${activeTagSuggestionIndex}`)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [activeTagSuggestionIndex]);

  const closeTagInput = () => {
    setTagInputValue("");
    setPendingTagNames([]);
    setActiveTagSuggestionIndex(-1);
    setShowTagInput(false);
    tagInputComposingRef.current = false;
  };

  const rememberTagNames = (names: string[]) => {
    if (names.length === 0) return;
    setPendingTagNames((current) => {
      const seen = new Set(current.map((name) => name.toLocaleLowerCase()));
      const next = [...current];
      for (const name of names) {
        const key = name.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(name);
      }
      return next;
    });
  };

  const handleTagInputChange = (value: string) => {
    if (tagInputComposingRef.current) {
      setTagInputValue(value);
      setActiveTagSuggestionIndex(-1);
      return;
    }
    const peeled = peelTagInput(value);
    rememberTagNames(peeled.committed);
    setTagInputValue(peeled.draft);
    setActiveTagSuggestionIndex(-1);
  };

  const applyTagInput = (chosen?: TagSuggestion | null) => {
    const names = namesFromTagInput(
      [...pendingTagNames, tagInputValue].join(","),
      chosen,
    );
    if (names.length === 0) {
      closeTagInput();
      return;
    }
    if (editingTags) {
      tagEditor.add(names);
      closeTagInput();
      return;
    }
    if (names.length === 1 && !chosen) {
      const only = names[0]!;
      const exactTag = allTags.find(
        (tag) => tag.name.toLocaleLowerCase() === only.toLocaleLowerCase(),
      );
      if (exactTag && !displayedTagIds.has(exactTag.tagId)) {
        onAssignTagToAsset?.(exactTag.tagId);
      } else if (!exactTag) {
        onCreateAndAssignTag?.(only);
      }
      closeTagInput();
      return;
    }
    onApplyTagNames?.(names);
    closeTagInput();
  };

  const submitTagSuggestion = (suggestion: TagSuggestion) => {
    applyTagInput(suggestion);
  };

  const copyPaletteColor = (color: string) => {
    void navigator.clipboard.writeText(color).then(
      () => onPaletteColorCopy?.(color, true),
      () => onPaletteColorCopy?.(color, false),
    );
  };

  const canOpenSourceUrl = toOpenableExternalUrl(displaySourceUrl) !== null;

  // 描述输入框高度自动包裹内容（Serpent-qto）：默认单行，受控值变化（输入/
  // 切换资产）后重新量高，超过一行才增高。CSS 侧的 min-height/max-height 是
  // 同一对边界的可视化兜底（resize:none + 超出后内部滚动）；这里的常量与其
  // 保持一致，避免两处漂移。
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const textarea = descriptionRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const minHeight = Number.parseFloat(
      getComputedStyle(textarea).minHeight || "0",
    );
    const maxHeight = Number.parseFloat(
      getComputedStyle(textarea).maxHeight || "0",
    );
    textarea.style.height = `${resolveAutoGrowHeight(
      textarea.scrollHeight,
      minHeight || 0,
      maxHeight || Number.POSITIVE_INFINITY,
    )}px`;
  }, [displayDescription, descriptionIsAi, selectedAsset?.assetId]);

  const handleAddTagKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeKeyboardEvent(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActiveTagSuggestionIndex((current) =>
        moveTagSuggestionIndex(
          current,
          event.key === "ArrowDown" ? 1 : -1,
          tagSuggestions.length,
        ),
      );
      return;
    }

    if (
      event.key === "Backspace"
      && tagInputValue === ""
      && pendingTagNames.length > 0
    ) {
      event.preventDefault();
      const last = pendingTagNames[pendingTagNames.length - 1] ?? "";
      setPendingTagNames((current) => current.slice(0, -1));
      setTagInputValue(last);
      setActiveTagSuggestionIndex(-1);
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const activeSuggestion = tagSuggestions[activeTagSuggestionIndex];
      applyTagInput(activeSuggestion);
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      closeTagInput();
    }
  };

  // Compact info parts — memoized to avoid crash when selectedAsset is undefined.
  // 每个片段独立 nowrap，折行只发生在片段之间，分隔符跟随下一段开头，
  // 不会出现行尾挂一个孤立 "·" 的情况。
  const compactInfoParts = useMemo(() => {
    if (!selectedAsset) return [];
    const unknownTime = t("common.unknownTime");
    const parts: string[] = [];
    parts.push(formatBytes(selectedAsset.byteSize ?? 0));
    if (selectedAsset.sequence) {
      parts.push(t("inspector.sequenceInfo", {
        count: selectedAsset.sequence.frameCount,
        fps: selectedAsset.sequence.fps,
      }));
    }
    if (selectedAsset.spriteSheet) {
      parts.push(t("inspector.spriteInfo", {
        cols: selectedAsset.spriteSheet.cols,
        rows: selectedAsset.spriteSheet.rows,
        count: selectedAsset.spriteSheet.frameCount,
        fps: selectedAsset.spriteSheet.fps,
      }));
    }
    // Only pixel media (image / video / GIF) show a resolution here; a 3D
    // model's bounding box is not one (Serpent-b1b0f2).
    if (
      selectedAsset.width !== null
      && selectedAsset.height !== null
      && mediaTypeHasPixelResolution(selectedAsset.mediaType)
    ) {
      parts.push(`${selectedAsset.width} × ${selectedAsset.height}`);
    }
    const durationMs =
      selectedAsset.durationMs
      ?? (gifExtractedMetadata?.durationMs != null
        && gifExtractedMetadata.durationMs > 0
        ? gifExtractedMetadata.durationMs
        : null);
    if (durationMs !== null) {
      parts.push(formatDuration(durationMs));
    }
    parts.push(formatDateFull(selectedAsset.modifiedAt ?? "", unknownTime));
    return parts;
  }, [selectedAsset, t, gifExtractedMetadata]);

  const technicalInfoParts = useMemo(() => {
    if (!selectedAsset || selectionCount >= 2) return [];
    const parts: string[] = [];
    if (
      gifExtractedMetadata?.frameCount != null
      && gifExtractedMetadata.frameCount > 0
    ) {
      parts.push(
        t("inspector.gifFrameCount", { count: gifExtractedMetadata.frameCount }),
      );
    }
    if (selectedAsset.mediaType === "video" && videoTechMetadata) {
      const techLine = formatVideoTechnicalLine(videoTechMetadata);
      if (techLine) parts.push(techLine);
    }
    if (selectedAsset.mediaType === "audio" && audioTechMetadata) {
      const techLine = formatAudioTechnicalLine(audioTechMetadata);
      if (techLine) parts.push(techLine);
    }
    // Serpent-485aeb：字体只写能从文件本身确定的格式；字重/样式无法可靠读取时
    // 一律省略，不编造（读得到的字段留给后续解析器补）。
    if (selectedAsset.mediaType === "font") {
      const extension = selectedAsset.relativeFilePath.split(".").pop();
      if (extension) {
        parts.push(t("inspector.fontFormat", { format: extension.toUpperCase() }));
      }
    }
    return parts;
  }, [
    selectedAsset,
    selectionCount,
    t,
    videoTechMetadata,
    audioTechMetadata,
    gifExtractedMetadata,
  ]);

  // Serpent-485aeb：字体元信息行（家族/样式/版本/字重/字形数/字符集/厂商）。
  const fontMetadataRows = useMemo(
    () =>
      buildFontInspectorRows(fontExtractedMetadata, {
        scriptLabels: {
          ja: t("inspector.fontScriptJa"),
          "zh-Hans": t("inspector.fontScriptZhHans"),
          "zh-Hant": t("inspector.fontScriptZhHant"),
          ko: t("inspector.fontScriptKo"),
          latin: t("inspector.fontScriptLatin"),
        },
        formatNumber: (value) => value.toLocaleString(locale),
      }),
    [fontExtractedMetadata, locale, t],
  );

  const modelMetadataRows = useMemo(
    () =>
      buildModelInspectorRows(modelExtractedMetadata, {
        formatNumber: (value) => value.toLocaleString(locale),
      }),
    [modelExtractedMetadata, locale],
  );

  const rawMetadataRows = useMemo(() => {
    if (
      !selectedAsset
      || selectionCount >= 2
      || !isEmbeddedImageMetadataExtension(selectedAsset.relativeFilePath)
    ) {
      return [];
    }
    return buildRawImageMetadataRows(
      selectedAsset,
      rawImageMetadata,
      displayMetadata?.author || rawImageMetadata?.author,
      locale,
    );
  }, [
    displayMetadata?.author,
    locale,
    rawImageMetadata,
    selectedAsset,
    selectionCount,
  ]);

  const rawTechnicalMetadataRows = useMemo(
    () => rawMetadataRows.filter((row) =>
      row.field !== "type"
      && row.field !== "size"
      && row.field !== "location"
      && row.field !== "modifiedAt"
      && row.field !== "author",
    ),
    [rawMetadataRows],
  );

  const embeddedMetadataRows = useMemo(() => {
    if (!selectedAsset || selectionCount >= 2) return [];
    const metadata = selectedAsset.mediaType === "audio"
      ? audioTechMetadata
      : selectedAsset.mediaType === "video"
        ? videoTechMetadata
        : null;
    return metadata ? buildEmbeddedMetadataRows(metadata) : [];
  }, [audioTechMetadata, selectedAsset, selectionCount, videoTechMetadata]);

  const inspectorSelectedAssetIds = useMemo(() => {
    if (selectedAssets.length > 0) {
      return selectedAssets.map((asset) => asset.assetId);
    }
    return selectedAsset ? [selectedAsset.assetId] : [];
  }, [selectedAsset, selectedAssets]);

  return (
    <PaneSurface
      className="inspector-pane"
      data-inspector-card-feel={inspectorCardFeelEnabled ? "on" : "off"}
    >
      {inspectorCardFeelEnabled ? <InspectorCardFeelMotion /> : null}
      {selectedAsset ? (
        <div className="inspector-content">
          <InspectorHero
            api={api}
            asset={selectedAsset}
            cardFeelEnabled={inspectorCardFeelEnabled}
            gifAutoPlay={gifAutoPlay}
            infoParts={compactInfoParts}
            key={`${selectedAsset.assetId}:${selectedAsset.thumbnailArtifactId ?? ""}:${selectionCount}`}
            library={library}
            livePreview={
              heroPreviewAssetId === selectedAsset.assetId ? heroPreview : null
            }
            selectedAssets={
              selectedAssets.length > 0 ? selectedAssets : [selectedAsset]
            }
            selectionCount={selectionCount}
          />
          {!isMultiEdit &&
            selectionCount < 2 &&
            (selectedAsset.deletedAt || isCorruptAsset(selectedAsset)) && (
            <div
              className="inspector-status-row"
              data-tone={selectedAsset.deletedAt ? "trash" : "corrupt"}
            >
              <span aria-hidden="true" className="inspector-status-dot" />
              <span className="inspector-status-label">
                {selectedAsset.deletedAt
                  ? t("inspector.trashedAutoClean", {
                      days: selectedAsset.remainingDays ?? "?",
                    })
                  : t("inspector.dataCorrupt")}
              </span>
            </div>
          )}

          {/* Tag chips (REQ-TAG-003) */}
          <section ref={tagSectionRef} tabIndex={-1} className="inspector-section inspector-tags-section">
            <div className="inspector-tags-header">
              <span className="inspector-section-label">{t("inspector.tags")}</span>
              <div className="inspector-tag-actions">
              {editingTags ? <>
                <IconActionButton disabled={tagEditor.saving} icon="check"
                  label={t("inspector.finishEditTags")} onClick={() => {
                    tagClipboard.clear();
                    setTagClipboardError(null);
                    void tagEditor.commit(namesFromTagInput([...pendingTagNames, tagInputValue].join(",")));
                    closeTagInput();
                  }} size={12} />
                <IconActionButton disabled={tagEditor.saving} icon="close"
                  label={t("common.cancel")} onClick={() => { tagClipboard.clear(); setTagClipboardError(null); closeTagInput(); tagEditor.cancel(); }} size={12} />
              </> : <IconActionButton disabled={!metadataReady} icon="edit"
                label={t("inspector.editTags")} onClick={() => {
                  setShowTagInput(false);
                  setPendingTagNames([]);
                  setTagInputValue("");
                  setTagClipboardError(null);
                  tagEditor.begin();
                }} size={12} />}
              <IconActionButton
                disabled={!metadataReady || tagEditor.saving}
                icon="plus"
                label={t("inspector.addTag")}
                onClick={() => {
                  if (showTagInput) { tagInputRef.current?.focus(); return; }
                  setShowTagInput(true);
                  setTagInputValue("");
                  setActiveTagSuggestionIndex(-1);
                }}
                size={12}
              />
              </div>
            </div>
            <ContextMenuProvider key={tagSelectionKey}>
            <InspectorTagGrid className={`tag-chips-container${editingTags ? " is-editing-tags" : ""}`}
              ref={tagGridRef}
              onPaste={() => { void pasteTags(); }}
              onPointerDown={tagMarquee.onPointerDown}
              onClickCapture={tagMarquee.onClickCapture}
              onClick={event => { if (event.target === event.currentTarget) tagClipboard.clear(); }}>
              {showTagInput && (
                <div className="tag-input-wrapper">
                  <div className="tag-input-chip">
                    <Icon name="tag" size={11} />
                    {pendingTagNames.map((name) => (
                      <span className="tag-chip tag-input-pending" key={name}>
                        <span className="tag-chip-name">{name}</span>
                        <button
                          className="tag-chip-remove"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            setPendingTagNames((current) =>
                              current.filter((item) => item !== name),
                            );
                            tagInputRef.current?.focus();
                          }}
                          type="button"
                          {...iconActionAttrs(t("inspector.removeTag"))}
                        >
                          <Icon name="close" size={9} />
                        </button>
                      </span>
                    ))}
                    <input
                      aria-activedescendant={
                        activeTagSuggestionIndex >= 0
                          ? `tag-suggestion-${activeTagSuggestionIndex}`
                          : undefined
                      }
                      aria-autocomplete="list"
                      aria-controls="inspector-tag-suggestions"
                      aria-expanded={options.length > 0}
                      aria-label={t("inspector.addTag")}
                      data-hover-tip={t("inspector.addTag")}
                      autoComplete="off"
                      className="tag-add-input"
                      maxLength={255}
                      onBlur={(event) => {
                        if (editingTags && event.relatedTarget instanceof Element &&
                          event.relatedTarget.closest(".inspector-tag-actions")) return;
                        if (tagInputComposingRef.current) return;
                        if (
                          shouldHoldDismissForIme({
                            focusEvent: event,
                          })
                        ) {
                          return;
                        }
                        if (!event.currentTarget.parentElement?.parentElement?.contains(event.relatedTarget)) {
                          closeTagInput();
                        }
                      }}
                      onCompositionEnd={(event) => {
                        tagInputComposingRef.current = false;
                        handleTagInputChange(event.currentTarget.value);
                      }}
                      onCompositionStart={() => {
                        tagInputComposingRef.current = true;
                      }}
                      onChange={(event) => {
                        handleTagInputChange(event.target.value);
                      }}
                      onKeyDown={handleAddTagKeyDown}
                      placeholder={
                        pendingTagNames.length > 0
                          ? ""
                          : t("inspector.searchOrCreateTag")
                      }
                      ref={tagInputRef}
                      role="combobox"
                      value={tagInputValue}
                    />
                  </div>
                  {options.length > 0 && (
                    <div
                      className="tag-suggestions-dropdown"
                      id="inspector-tag-suggestions"
                      role="listbox"
                    >
                      {tagTree.render((suggestion, index) => (
                        <button
                          data-hover-tip={suggestion.name}
                          aria-selected={index === activeTagSuggestionIndex}
                          className={`tag-suggestion-item${index === activeTagSuggestionIndex ? " is-active" : ""}${suggestion.kind === "create" ? " tag-suggestion-create" : ""}`}
                          id={`tag-suggestion-${index}`}
                          key={suggestion.kind === "assign" ? suggestion.tagId : `create-${suggestion.name}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                          }}
                          onClick={() => submitTagSuggestion(suggestion)}
                          onMouseEnter={() => setActiveTagSuggestionIndex(index)}
                          role="option"
                          tabIndex={-1}
                          type="button"
                        >
                          <span className="tag-suggestion-name">
                            {suggestion.kind === "assign"
                              ? suggestion.name
                              : t("inspector.createTagNamed", {
                                  name: suggestion.name,
                                })}
                          </span>
                          {suggestion.kind === "assign" && (
                            <span className="tag-suggestion-count">
                              {suggestion.assetCount}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {tagEditor.added.map(name => (
                <span className="tag-chip tag-input-pending" key={name}>
                  <span className="tag-chip-name">{name}</span>
                  <button className="tag-chip-remove" type="button" disabled={tagEditor.saving}
                    {...iconActionAttrs(t("inspector.removeTag"))} onClick={() => tagEditor.discard(name)}>
                    <Icon name="close" size={9} />
                  </button>
                </span>
              ))}
              {visibleTags.map((tag) => (
                <InspectorTagChip key={tag.id} id={tag.id} name={tag.name} color={tagColor(tag.id)}
                  source={tag.source} showAiBadge={showAiBadges} editing={editingTags}
                  selected={tagClipboard.selectedIds.includes(tag.id)}
                  onContextSelect={() => {
                    if (!tagClipboard.selectedIds.includes(tag.id)) tagClipboard.select(tag.id, { toggle: false, range: false });
                  }}
                  onCopy={() => { void copySelectedTags(); }}
                  onPaste={() => { void pasteTags(); }}
                  onSelect={event => tagClipboard.select(tag.id, {
                    toggle: isToggleSelectionModifier(event, resolveSelectionPlatform(navigator.userAgent)),
                    range: event.shiftKey,
                  })}
                  onRename={!editingTags && onRenameTag ? name => onRenameTag(tag.id, name) : undefined}
                  onFilter={onFilterTag ? () => onFilterTag(tag.id) : undefined}
                  onRemove={onRemoveTagFromAsset && !tagEditor.saving ? () => tagEditor.remove(tag.id) : undefined} />
              ))}
              {displayedTags.length === 0 && !showTagInput && (
                <span className="tag-chip-placeholder">
                  {isMultiEdit
                    ? t("inspector.noSharedTags")
                    : t("inspector.noTags")}
                </span>
              )}
              <div className="tag-selection-marquee" aria-hidden="true" />
            </InspectorTagGrid>
            {tagClipboardError && <span className="inline-error" role="alert">{tagClipboardError}</span>}
          </ContextMenuProvider>
          </section>

          <PluginInspectorSections
            libraryId={libraryId ?? library?.libraryId}
            pluginApi={pluginApi}
            refreshKey={pluginContributionRefreshKey}
            selectedAssetIds={inspectorSelectedAssetIds}
            selectedAssets={
              selectedAssets.length > 0
                ? selectedAssets
                : selectedAsset === undefined ? [] : [selectedAsset]
            }
            context={pluginContributionContext}
          />

          <PluginInspectorViews
            context={pluginContributionContext}
            libraryId={libraryId ?? library?.libraryId}
            locale={locale}
            pluginApi={pluginApi}
            primaryAsset={selectedAsset}
            primaryAssetId={selectedAsset.assetId}
            refreshKey={pluginContributionRefreshKey}
            selectedAssetIds={props.selectedAssetIds ?? inspectorSelectedAssetIds}
            selectedAssets={
              selectedAssets.length > 0
                ? selectedAssets
                : [selectedAsset]
            }
          />

          {/* --- Asset metadata editor (compact) --- */}
          {displayMetadata || isMultiEdit ? (
            <>
              {versionConflict && (
                <div className="inline-error inspector-version-conflict">
                  <Icon name="warning" size={14} />
                  <div>
                    <strong>{t("inspector.versionConflict")}</strong>
                    <p>{t("inspector.versionConflictBody")}</p>
                    <button
                      onClick={() => void loadMetadata()}
                      type="button"
                    >
                      {t("inspector.refreshMetadata")}
                    </button>
                  </div>
                </div>
              )}

              {/* 高频操作聚拢成一行：评分在左、喜欢在右。多选时不一致字段显示「多个值」并禁用。 */}
              {(() => {
                const ratingEditable =
                  !isMultiEdit || isEditableScalar(multiEdit?.rating);
                const favoriteEditable =
                  !isMultiEdit || isEditableScalar(multiEdit?.favorite);
                const ratingMixed = isMultiEdit && multiEdit?.rating.kind === "mixed";
                const favoriteMixed =
                  isMultiEdit && multiEdit?.favorite.kind === "mixed";
                const aiRating =
                  !isMultiEdit && displayRatingValue === 0
                    ? aiContent?.rating
                    : undefined;
                const displayRating =
                  displayRatingValue > 0 ? displayRatingValue : (aiRating ?? 0);
                return (
              <div className="inspector-quick-row">
                <div
                  aria-label={t("inspector.rating")}
                  className={`inspector-rating${ratingMixed ? " is-mixed" : ""}${aiRating != null ? " is-ai" : ""}`}
                  role="group"
                >
                  {ratingMixed ? (
                    <span className="inspector-mixed-value">{t("inspector.mixedValues")}</span>
                  ) : (
                    <>
                      {aiRating != null && showAiBadges && (
                        <span
                          aria-label={t("inspector.ratingAi")}
                          className="inspector-ai-badge inspector-ai-badge-inline"
                          data-hover-tip={t("inspector.ratingAi")}
                        >
                          AI
                        </span>
                      )}
                      <RatingStars
                        key={inspectorSelectedAssetIds.join(":")}
                        value={displayRating}
                        disabled={!ratingEditable || !metadataReady}
                        onChange={handleRatingClick}
                      />
                      {metadataReady && editRating > 0 && (
                        <button
                          className="rating-clear"
                          disabled={!ratingEditable || !metadataReady}
                          onClick={() => handleRatingClick(0)}
                          type="button"
                          {...iconActionAttrs(t("inspector.clearRating"))}
                        >
                          {t("common.clear")}
                        </button>
                      )}
                    </>
                  )}
                </div>
                {favoriteMixed ? (
                  <span className="inspector-mixed-value" data-hover-tip={t("inspector.favorite")}>
                    {t("inspector.mixedValues")}
                  </span>
                ) : (
                  <button
                    aria-pressed={displayFavorite || undefined}
                    className="favorite-toggle"
                    data-active={displayFavorite || undefined}
                    disabled={!favoriteEditable || !metadataReady}
                    onClick={handleFavoriteToggle}
                    type="button"
                    {...iconActionAttrs(
                      displayFavorite
                        ? t("inspector.unfavorite")
                        : t("inspector.markFavorite"),
                    )}
                  >
                    <Icon name="heart" size={17} />
                  </button>
                )}
              </div>
                );
              })()}

              {(() => {
                // Multi-select hides auto color palette completely so users are
                // not misled by a single-image swatch bar.
                if (isMultiEdit || selectionCount >= 2) {
                  return null;
                }
                // Serpent-uz1: palette chrome is image/video only — never show
                // pending extract UI for audio/text/other (e.g. waveform covers).
                const paletteMediaTypes = (
                  selectedAssets.length > 0
                    ? selectedAssets
                    : selectedAsset
                      ? [selectedAsset]
                      : []
                ).map((asset) => asset.mediaType);
                if (!shouldShowAutoPaletteSection(paletteMediaTypes)) {
                  return null;
                }
                return (
              <div className="editor-field editor-field-palette">
                {/* Serpent-l79c: no「色卡 · 自动」label — swatches alone. */}
                {displayedPalette.length > 0 ? (
                  <div
                    aria-label={t("inspector.palettePreviewAuto")}
                    className="palette-preview"
                    role="group"
                  >
                    {displayedPalette.map((color, index) => {
                      const ratio = automaticPaletteRatios.get(color);
                      return (
                        <span
                          aria-label={t("inspector.copyColor", { color })}
                          key={`${color}-${index}`}
                          onClick={() => copyPaletteColor(color)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              copyPaletteColor(color);
                            }
                          }}
                          role="button"
                          style={{
                            background: isCssColor(color)
                              ? color
                              : "transparent",
                          }}
                          tabIndex={0}
                          data-hover-tip={
                            ratio === undefined
                              ? t("inspector.copyColorTitle", { color })
                              : t("inspector.copyColorTitleRatio", {
                                  color,
                                  ratio: (ratio * 100).toFixed(1),
                                })
                          }
                        />
                      );
                    })}
                  </div>
                ) : (
                  <p className="field-help">{t("inspector.palettePendingHelp")}</p>
                )}
              </div>
                );
              })()}

              {!isMultiEdit &&
              selectedAsset &&
              isSpriteEligibleAsset(selectedAsset) &&
              selectedAsset.spriteSheet &&
              !selectedAsset.sequence &&
              onSaveSpriteSheet ? (
                <InspectorSpriteSheetSection
                  asset={selectedAsset}
                  disabled={!metadataReady}
                  libraryId={library?.libraryId ?? null}
                  onSave={onSaveSpriteSheet}
                />
              ) : null}

              {(() => {
                const descriptionEditable =
                  !isMultiEdit || isEditableScalar(multiEdit?.description);
                const descriptionMixed =
                  isMultiEdit && multiEdit?.description.kind === "mixed";
                return (
              <div className="editor-field">
                <label className="micro-label" htmlFor="meta-desc">
                  {descriptionIsAi && showAiBadges && (
                    <span
                      aria-label={t("inspector.aiBadge")}
                      className="inspector-ai-badge inspector-ai-badge-inline"
                      data-hover-tip={t("inspector.aiBadge")}
                    >
                      AI
                    </span>
                  )}
                  {t("inspector.description")}
                </label>
                {descriptionMixed ? (
                  <div
                    className="text-field inspector-textarea inspector-mixed-field"
                    id="meta-desc"
                  >
                    {t("inspector.mixedValues")}
                  </div>
                ) : (
                <textarea
                  className={`text-field inspector-textarea${descriptionIsAi ? " is-ai-sourced" : ""}`}
                  disabled={!descriptionEditable || !metadataReady}
                  id="meta-desc"
                  maxLength={10000}
                  onBlur={handleMetadataDescriptionSave}
                  onChange={handleMetadataDescriptionInput}
                  placeholder={
                    aiAnalyzing
                      ? t("toast.aiAnalyzeStarted")
                      : t("inspector.descriptionPlaceholder")
                  }
                  ref={descriptionRef}
                  rows={1}
                  value={displayDescription}
                />
                )}
              </div>
                );
              })()}

              {(() => {
                const authorEditable =
                  !isMultiEdit || Boolean(multiEdit);
                const authorMixed =
                  isMultiEdit && multiEdit?.author.kind === "mixed";
                return (
              <div className="editor-field">
                <label className="micro-label" htmlFor="meta-author">
                  {t("inspector.author")}
                </label>
                <input
                  className="text-field inspector-input"
                  disabled={!authorEditable || !metadataReady}
                  id="meta-author"
                  maxLength={255}
                  onBlur={handleAuthorSave}
                  onChange={handleAuthorInput}
                  onKeyDown={(e) => {
                    if (isImeKeyboardEvent(e)) return;
                    if (e.key === "Enter") handleAuthorSave();
                  }}
                  placeholder={t(authorMixed ? "inspector.mixedValues" : "inspector.authorPlaceholder")}
                  value={displayAuthor}
                />
              </div>
                );
              })()}

              {(() => {
                const sourceEditable =
                  !isMultiEdit || isEditableScalar(multiEdit?.sourceUrl);
                const sourceMixed =
                  isMultiEdit && multiEdit?.sourceUrl.kind === "mixed";
                return (
              <div className="editor-field">
                <label className="micro-label" htmlFor="meta-url">
                  {t("inspector.sourceUrl")}
                </label>
                <div className="source-url-field">
                  {sourceMixed ? (
                    <div
                      className="text-field inspector-input inspector-mixed-field"
                      id="meta-url"
                    >
                      {t("inspector.mixedValues")}
                    </div>
                  ) : (
                  <input
                    className="text-field inspector-input"
                    disabled={!sourceEditable || !metadataReady}
                    id="meta-url"
                    maxLength={255}
                    onBlur={handleSourceUrlSave}
                    onChange={handleSourceUrlInput}
                    onKeyDown={(e) => {
                      if (isImeKeyboardEvent(e)) return;
                      if (e.key === "Enter") handleSourceUrlSave();
                    }}
                    placeholder="https://…"
                    value={displaySourceUrl}
                  />
                  )}
                  <button
                    aria-disabled={!canOpenSourceUrl || sourceMixed || undefined}
                    aria-label={
                      canOpenSourceUrl
                        ? t("inspector.openSourceUrl")
                        : t("inspector.sourceUrlInvalidHint")
                    }
                    className="source-url-open"
                    disabled={Boolean(sourceMixed) || !canOpenSourceUrl}
                    onClick={() => {
                      if (canOpenSourceUrl && !sourceMixed) onOpenSourceUrl?.();
                    }}
                    data-hover-tip={
                      canOpenSourceUrl
                        ? t("inspector.openInBrowser")
                        : t("inspector.openInBrowserHint")
                    }
                    type="button"
                  >
                    <Icon name="link" size={13} />
                  </button>
                </div>
              </div>
                );
              })()}

            </>
          ) : (
            <div className="inspector-metadata-placeholder" aria-hidden="true" />
          )}

          {aiAnalyzing && (
            <div className="inspector-ai-analyzing" role="status">
              <span className="activity-pulse" />
              {t("toast.aiAnalyzeStarted")}
            </div>
          )}

          {(technicalInfoParts.length > 0
            || embeddedMetadataRows.length > 0
            || rawTechnicalMetadataRows.length > 0
            || fontMetadataRows.length > 0
            || modelMetadataRows.length > 0) && (
            <div
              aria-label={t("inspector.technicalMetadata")}
              className="inspector-tech-bar"
            >
              {technicalInfoParts.map((part) => (
                <span className="inspector-tech-part" key={part}>
                  {part}
                </span>
              ))}
              {modelMetadataRows.map((row) => (
                <div
                  className="inspector-tech-part inspector-raw-tech-row"
                  data-field={`model-${row.key}`}
                  data-hover-tip={`${t(row.labelKey)}: ${row.value}`}
                  key={`model-${row.key}`}
                >
                  <span className="inspector-raw-tech-label">
                    {t(row.labelKey)}
                  </span>
                  <span className="inspector-raw-tech-value">{row.value}</span>
                </div>
              ))}
              {fontMetadataRows.map((row) => (
                <div
                  className="inspector-tech-part inspector-raw-tech-row"
                  data-field={`font-${row.key}`}
                  data-hover-tip={`${t(row.labelKey)}: ${row.value}`}
                  key={row.key}
                >
                  <span className="inspector-raw-tech-label">
                    {t(row.labelKey)}
                  </span>
                  <span className="inspector-raw-tech-value">{row.value}</span>
                </div>
              ))}
              {embeddedMetadataRows.map((row, index) => {
                const label = row.field === "custom"
                  ? row.key ?? t("inspector.embeddedCustomTag")
                  : t(EMBEDDED_METADATA_LABEL_KEYS[row.field]);
                return (
                  <div
                    className="inspector-tech-part inspector-raw-tech-row"
                    data-field={`embedded-${row.key ?? row.field}`}
                    data-hover-tip={`${label}: ${row.value}`}
                    key={`embedded-${row.key ?? row.field}-${index}`}
                  >
                    <span className="inspector-raw-tech-label">{label}</span>
                    <span className="inspector-raw-tech-value">
                      {row.value}
                    </span>
                  </div>
                );
              })}
              {rawTechnicalMetadataRows.map((row) => (
                <div
                  className="inspector-tech-part inspector-raw-tech-row"
                  data-field={row.field}
                  data-hover-tip={`${t(RAW_METADATA_LABEL_KEYS[row.field])}: ${row.value}`}
                  key={row.field}
                >
                  <span className="inspector-raw-tech-label">
                    {t(RAW_METADATA_LABEL_KEYS[row.field])}
                  </span>
                  <span className="inspector-raw-tech-value">{row.value}</span>
                </div>
              ))}
            </div>
          )}

        </div>
      ) : folderInspector && library && libraryId ? (
        <FolderInspectorBody
          appearance={folderInspector.appearance}
          byteSize={folderInspector.byteSize}
          entries={folderInspector.entries}
          libraryId={libraryId}
          onRelinkFolder={folderInspector.onRelinkFolder}
        />
      ) : library ? (
        <div className="inspector-content">
          <div className="inspector-identity">
            <div aria-hidden="true" className="inspector-badge">
              {initials(library.displayName)}
            </div>
            <div>
              <span className="micro-label">{t("inspector.currentLibrary")}</span>
              <strong>
                <span className="inspector-identity-name">
                  {library.displayName}
                </span>
              </strong>
            </div>
          </div>
          <dl className="metadata-list">
            <div>
              <dt>{t("inspector.status")}</dt>
              <dd>
                <span className="status-dot" data-active="true" />
                {t("inspector.statusOpen")}
              </dd>
            </div>
            <div>
              <dt>{t("inspector.assets")}</dt>
              <dd className="mono">{allAssetCount}</dd>
            </div>
            <div>
              <dt>{t("inspector.folders")}</dt>
              <dd className="mono">{folderCount}</dd>
            </div>
          </dl>
        </div>
      ) : (
        <div className="inspector-empty">
          <Icon name="info" size={18} />
          <strong>{t("inspector.noActiveLibrary")}</strong>
          <p>{t("inspector.openLibraryHint")}</p>
        </div>
      )}
    </PaneSurface>
  );
}
