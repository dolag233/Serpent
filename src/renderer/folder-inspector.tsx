import { useEffect, useState } from "react";

import type { EntityAppearance } from "../shared/entity-appearance";
import type { FolderBrowseEntry } from "../shared/asset-types";
import type { SerpentLibraryApi } from "../shared/library-api";
import { coverSrc } from "./asset-card-hover-preview";
import { AppearanceGlyph } from "./AppearanceGlyph";
import { folderAutomaticCoverSrc, folderCoverImageSrc } from "./folder-cover";
import { splitFilenameForDisplay } from "./filename-display";
import { formatBytes } from "./format-file-meta";
import { Icon } from "./Icons";
import { useT } from "./i18n";

export interface FolderInspectorRef {
  locationKind: "managed" | "linked";
  folderId: string;
}

/** `/根目录/xxx/xxx`. An empty relative path is the library root itself. */
export function folderInspectorPathLabel(
  entries: readonly Pick<FolderBrowseEntry, "relativePath">[],
  rootLabel: string,
): string | null {
  const paths = [...new Set(entries.map((entry) => normalizeFolderRelativePath(entry.relativePath)))];
  if (paths.length !== 1) return null;
  const segments = paths[0]!.split("/").filter((segment) => segment.length > 0);
  return `/${[rootLabel, ...segments].join("/")}`;
}

function normalizeFolderRelativePath(relativePath: string): string {
  return relativePath.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
}

/** Resolves folder type across selected entries: managed, linked, mixed, or null. */
export function folderInspectorTypeKind(
  entries: readonly Pick<FolderBrowseEntry, "locationKind">[],
): "managed" | "linked" | "mixed" | null {
  if (entries.length === 0) return null;
  const kinds = new Set(entries.map((entry) => entry.locationKind));
  if (kinds.size === 1) {
    return kinds.has("linked") ? "linked" : "managed";
  }
  return "mixed";
}

export function useFolderInspector(input: {
  api: SerpentLibraryApi | null | undefined;
  libraryId: string | null;
  enabled: boolean;
  cardEntries: readonly FolderBrowseEntry[];
  currentRef: FolderInspectorRef | null;
  refreshKey?: string | number | null;
}): {
  entries: FolderBrowseEntry[];
  byteSize: number | null;
} | null {
  const { api, libraryId, enabled, cardEntries, currentRef, refreshKey = "" } = input;
  const cardKey = cardEntries.map((entry) => entry.folderId).join("\n");
  const currentKey = currentRef ? `${currentRef.locationKind}:${currentRef.folderId}` : "";
  const queryKey = enabled && api && libraryId
    ? `${libraryId}:${cardKey}:${currentKey}:${refreshKey ?? ""}`
    : "";
  const [loadedEntry, setLoadedEntry] = useState<FolderBrowseEntry | null>(null);
  const [byteSize, setByteSize] = useState<number | null>(null);
  const [queryKeySeen, setQueryKeySeen] = useState(queryKey);
  if (queryKeySeen !== queryKey) {
    setQueryKeySeen(queryKey);
    setLoadedEntry(null);
    setByteSize(null);
  }

  useEffect(() => {
    if (!enabled || !api || !libraryId) return;
    let cancelled = false;
    const refs: FolderInspectorRef[] = cardEntries.length > 0
      ? cardEntries.map((entry) => ({
        locationKind: entry.locationKind,
        folderId: entry.folderId,
      }))
      : currentRef
        ? [currentRef]
        : [];
    if (refs.length === 0) return;
    if (cardEntries.length === 0 && currentRef) {
      void api.listFolderEntriesByRefs({ libraryId, refs: [currentRef] }).then((result) => {
        if (cancelled || !result.ok) return;
        setLoadedEntry(result.value[0] ?? null);
      });
    }
    void api.folderIndexedByteSizes({ libraryId, refs }).then((result) => {
      if (cancelled || !result.ok) return;
      const total = result.value.reduce((sum, row) => sum + row.byteSize, 0);
      setByteSize(total);
    });
    return () => {
      cancelled = true;
    };
  }, [api, libraryId, enabled, cardKey, currentKey, refreshKey, cardEntries, currentRef]);

  if (!enabled) return null;
  const entries = cardEntries.length > 0
    ? [...cardEntries]
    : loadedEntry
      ? [loadedEntry]
      : [];
  if (entries.length === 0) return null;
  return { entries, byteSize };
}

export function FolderInspectorBody({
  entries,
  appearance,
  byteSize,
  libraryId,
  onRelinkFolder,
}: {
  entries: readonly FolderBrowseEntry[];
  appearance?: EntityAppearance | null;
  byteSize: number | null;
  libraryId: string;
  onRelinkFolder?: (folderId: string) => void;
}) {
  const t = useT();
  const single = entries.length === 1 ? entries[0] : null;
  const path = folderInspectorPathLabel(entries, t("menu.libraryRoot"));
  const assetCount = entries.reduce((sum, entry) => sum + entry.recursiveAssetCount, 0);
  const childFolderCount = entries.reduce((sum, entry) => sum + entry.childFolderCount, 0);
  const customCover = single?.hasCustomCover ? folderCoverImageSrc(libraryId, single) : null;
  const folderKey = entries.map((entry) => entry.folderId).join("\n");
  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(() => new Set());
  const [failedFor, setFailedFor] = useState(folderKey);
  if (failedFor !== folderKey) {
    setFailedFor(folderKey);
    setFailedSrcs(new Set());
  }
  const markFailed = (src: string) => {
    setFailedSrcs((current) => {
      if (current.has(src)) return current;
      const next = new Set(current);
      next.add(src);
      return next;
    });
  };
  const customSrc = customCover && !failedSrcs.has(customCover) ? customCover : null;
  const covers = customSrc ? [] : entries.flatMap((entry) => entry.coverArtifactIds).slice(0, 4);
  const sequenceCover = covers.length === 0 && single
    ? folderAutomaticCoverSrc(libraryId, single)
    : null;
  const sequenceSrc = sequenceCover && !failedSrcs.has(sequenceCover) ? sequenceCover : null;
  const singleAutoSrc = covers.length === 1 ? coverSrc(libraryId, covers[0]!) : null;
  const visibleAutoSrc = singleAutoSrc && !failedSrcs.has(singleAutoSrc) ? singleAutoSrc : null;
  const title = single
    ? single.name
    : t("inspector.folderSelection", { count: entries.length });
  const filenameParts = single ? splitFilenameForDisplay(single.name) : null;
  const sizeLabel = byteSize === null ? "…" : formatBytes(byteSize);
  const typeKind = folderInspectorTypeKind(entries);
  const typeLabel = typeKind === "managed"
    ? t("inspector.folderTypeRegular")
    : typeKind === "linked"
      ? t("inspector.folderTypeLinked")
      : typeKind === "mixed"
        ? t("inspector.mixedValues")
        : null;
  const isOfflineLinked = Boolean(
    single && single.locationKind === "linked" && single.status === "offline",
  );
  const relinkTargetFolderId = single
    ? (single.linkedFolderId ?? single.folderId)
    : null;
  const detailRows = [
    ...(typeLabel ? [{ label: t("inspector.folderType"), value: typeLabel }] : []),
    ...(path ? [{ label: t("inspector.path"), value: path }] : []),
    { label: t("inspector.assets"), value: String(assetCount) },
    { label: t("inspector.childFolders"), value: String(childFolderCount) },
    { label: t("inspector.size"), value: sizeLabel },
  ];

  return (
    <div className="inspector-content">
      <div className={`inspector-hero-compact${single ? "" : " is-multi"}`}>
        <div className="inspector-hero-preview inspector-folder-hero">
          {customSrc ? (
            <img
              alt=""
              className="inspector-hero-image"
              onError={() => markFailed(customSrc)}
              src={customSrc}
            />
          ) : covers.length === 0 ? (
            sequenceSrc ? (
              <img
                alt=""
                className="inspector-hero-image"
                onError={() => markFailed(sequenceSrc)}
                src={sequenceSrc}
              />
            ) : (
              <div className="inspector-hero-preview-fallback">
                <Icon name="folder" size={28} />
              </div>
            )
          ) : covers.length === 1 && visibleAutoSrc ? (
            <img
              alt=""
              className="inspector-hero-image"
              onError={() => markFailed(visibleAutoSrc)}
              src={visibleAutoSrc}
            />
          ) : covers.length === 1 ? (
            <div className="inspector-hero-preview-fallback">
              <Icon name="folder" size={28} />
            </div>
          ) : (
            <div className="folder-card-collage" aria-hidden="true">
              {Array.from({ length: 4 }).map((_, index) => {
                const artifactId = covers[index];
                return (
                  <div className="folder-card-collage-cell" key={index}>
                    {artifactId ? (
                      <img
                        alt=""
                        className="folder-card-collage-image"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                        }}
                        src={coverSrc(libraryId, artifactId)}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="inspector-folder-heading">
          <AppearanceGlyph appearance={single ? appearance : null} fallback="folder" size={15} />
          <strong className="inspector-hero-title" data-hover-tip={title}>
            {filenameParts ? (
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
        </div>
      </div>
      {isOfflineLinked ? (
        <div className="inspector-status-row" data-tone="missing">
          <span aria-hidden="true" className="inspector-status-dot" />
          <span className="inspector-status-label">
            {t("inspector.linkedFolderOffline")}
          </span>
          {onRelinkFolder && relinkTargetFolderId ? (
            <button
              className="inspector-status-action"
              onClick={() => onRelinkFolder(relinkTargetFolderId)}
              type="button"
            >
              {t("inspector.reconnectFolder")}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="inspector-folder-details">
        {detailRows.map((row) => (
          <div
            className="inspector-tech-part inspector-raw-tech-row"
            data-hover-tip={`${row.label}: ${row.value}`}
            key={row.label}
          >
            <span className="inspector-raw-tech-label">{row.label}</span>
            <span className="inspector-raw-tech-value">{row.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
