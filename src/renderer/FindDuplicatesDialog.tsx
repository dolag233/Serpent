import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { resolveAssetThumbnailUrl } from "../shared/asset-preview";
import type {
  DuplicateAssetGroup,
  DuplicateAssetItem,
  FolderDuplicatesResult,
  SerpentLibraryApi,
} from "../shared/library-api";
import { messageForPublicError, toMessage } from "./error-utils";
import { formatBytes } from "./format-file-meta";
import { useLocale, useT } from "./i18n";
import { iconActionAttrs } from "./icon-action-attrs";
import { Icon } from "./Icons";
import { DialogShell } from "./ui/patterns";
import { Button, Select, type SelectOption } from "./ui/primitives";

export type DuplicateKeepStrategy =
  | "keep-newest"
  | "keep-oldest"
  | "keep-important";

export interface FindDuplicatesDialogProps {
  open: boolean;
  libraryId: string | null;
  targetFolderId: string | null;
  targetFolderName: string;
  showIgnored?: boolean;
  api:
    | Pick<
        SerpentLibraryApi,
        "findFolderDuplicates" | "trashAssets" | "deleteLinkedAssets"
      >
    | undefined;
  onClose: () => void;
  onCleaned?: (count: number) => Promise<void> | void;
}

function compareStringsAsc(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareTimestampsDesc(left: string, right: string): number {
  const diff = parseTimestamp(right) - parseTimestamp(left);
  if (diff !== 0) return diff;
  return compareStringsAsc(right, left);
}

function compareTimestampsAsc(left: string, right: string): number {
  const diff = parseTimestamp(left) - parseTimestamp(right);
  if (diff !== 0) return diff;
  return compareStringsAsc(left, right);
}

export function sortDuplicateItems(
  items: readonly DuplicateAssetItem[],
  strategy: DuplicateKeepStrategy,
): DuplicateAssetItem[] {
  return [...items].sort((left, right) => {
    if (strategy === "keep-important") {
      const favoriteDiff = Number(right.favorite) - Number(left.favorite);
      if (favoriteDiff !== 0) return favoriteDiff;

      const ratingDiff = right.rating - left.rating;
      if (ratingDiff !== 0) return ratingDiff;

      const tagDiff = right.tagCount - left.tagCount;
      if (tagDiff !== 0) return tagDiff;

      return (
        compareTimestampsDesc(left.createdAt, right.createdAt) ||
        compareTimestampsDesc(left.modifiedAt, right.modifiedAt) ||
        compareStringsAsc(left.relativePath, right.relativePath) ||
        compareStringsAsc(left.assetId, right.assetId)
      );
    }

    if (strategy === "keep-oldest") {
      return (
        compareTimestampsAsc(left.createdAt, right.createdAt) ||
        compareTimestampsAsc(left.modifiedAt, right.modifiedAt) ||
        compareStringsAsc(left.relativePath, right.relativePath) ||
        compareStringsAsc(left.assetId, right.assetId)
      );
    }

    return (
      compareTimestampsDesc(left.createdAt, right.createdAt) ||
      compareTimestampsDesc(left.modifiedAt, right.modifiedAt) ||
      compareStringsAsc(left.relativePath, right.relativePath) ||
      compareStringsAsc(left.assetId, right.assetId)
    );
  });
}

function formatCreatedDate(createdAt: string): string {
  const parsed = new Date(createdAt);
  return Number.isNaN(parsed.valueOf()) ? createdAt : parsed.toLocaleDateString();
}

/**
 * Same two routes the browse grid uses: a generated thumbnail when there is
 * one, otherwise the original file for small images that never get a
 * thumbnail. `null` means "show the file icon".
 */
export function duplicateItemPreviewUrl(
  libraryId: string | null,
  item: Pick<
    DuplicateAssetItem,
    "assetId" | "thumbnailArtifactId" | "previewKind" | "previewRevisionId"
  >,
  broken: boolean,
): string | null {
  if (broken) return null;
  return resolveAssetThumbnailUrl(libraryId, item);
}

function GroupTriStateCheckbox({
  checked,
  indeterminate,
  disabled,
  ariaLabel,
  onToggle,
}: {
  checked: boolean;
  indeterminate: boolean;
  disabled: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      aria-label={ariaLabel}
      checked={checked}
      className="find-duplicates-checkbox find-duplicates-group-checkbox"
      disabled={disabled}
      onChange={onToggle}
      ref={inputRef}
      type="checkbox"
    />
  );
}

/** Modal dialog for scanning and cleaning exact-content duplicate assets within a folder scope. */
export function FindDuplicatesDialog(props: FindDuplicatesDialogProps) {
  if (!props.open) return null;

  const scopeKey = `${props.libraryId ?? ""}:${props.targetFolderId ?? ""}:${props.showIgnored ? "1" : "0"}:${props.api ? "1" : "0"}`;
  return <FindDuplicatesDialogContent key={scopeKey} {...props} />;
}

function FindDuplicatesDialogContent({
  libraryId,
  targetFolderId,
  targetFolderName,
  showIgnored,
  api,
  onClose,
  onCleaned,
}: FindDuplicatesDialogProps) {
  const t = useT();
  const { locale } = useLocale();
  const [scanning, setScanning] = useState(Boolean(libraryId && api));
  const [cleaning, setCleaning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<FolderDuplicatesResult | null>(null);
  const [globalStrategy, setGlobalStrategy] =
    useState<DuplicateKeepStrategy>("keep-newest");
  const [groupStrategies, setGroupStrategies] = useState<
    Record<string, DuplicateKeepStrategy>
  >({});
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set());

  const scanGenerationRef = useRef(0);
  const apiRef = useRef(api);
  const localeRef = useRef(locale);
  const tRef = useRef(t);

  useEffect(() => {
    apiRef.current = api;
    localeRef.current = locale;
    tRef.current = t;
  });

  const strategyOptions = useMemo<readonly SelectOption[]>(
    () => [
      {
        value: "keep-newest",
        label: t("dialog.findDuplicates.strategyKeepNewest"),
      },
      {
        value: "keep-oldest",
        label: t("dialog.findDuplicates.strategyKeepOldest"),
      },
      {
        value: "keep-important",
        label: t("dialog.findDuplicates.strategyKeepImportant"),
      },
    ],
    [t],
  );

  const executeScan = useCallback(
    async (preservedError: string | null = null) => {
      const currentApi = apiRef.current;
      if (!libraryId || !currentApi) return;

      const scanId = ++scanGenerationRef.current;
      try {
        const response = await currentApi.findFolderDuplicates({
          libraryId,
          folderId: targetFolderId,
          showIgnored,
        });
        if (scanGenerationRef.current !== scanId) return;

        if (!response.ok) {
          setResult(null);
          setSelectedIds(new Set());
          setErrorMessage(
            messageForPublicError(response.error, localeRef.current),
          );
          return;
        }

        setResult(response.value);
        setSelectedIds(new Set());
        setErrorMessage(preservedError);
      } catch (error) {
        if (scanGenerationRef.current !== scanId) return;
        setResult(null);
        setSelectedIds(new Set());
        setErrorMessage(
          toMessage(
            error,
            tRef.current("error.code.INTERNAL_ERROR"),
            localeRef.current,
          ),
        );
      } finally {
        if (scanGenerationRef.current === scanId) {
          setScanning(false);
        }
      }
    },
    [libraryId, targetFolderId, showIgnored],
  );

  const runScanFromAction = useCallback(
    async (preservedError: string | null = null) => {
      if (!libraryId || !apiRef.current) return;
      setScanning(true);
      setErrorMessage(preservedError);
      setBrokenThumbs(new Set());
      await executeScan(preservedError);
    },
    [executeScan, libraryId],
  );

  useEffect(() => {
    if (!libraryId || !apiRef.current) return;
    void executeScan();
    return () => {
      scanGenerationRef.current += 1;
    };
  }, [executeScan, libraryId]);

  const orderedGroups = useMemo(() => {
    if (!result) return [];
    return result.groups.map((group) => {
      const strategy = groupStrategies[group.groupId] ?? globalStrategy;
      return {
        group,
        strategy,
        items: sortDuplicateItems(group.items, strategy),
      };
    });
  }, [globalStrategy, groupStrategies, result]);

  const hasGroupWithAllSelected = useMemo(() => {
    if (orderedGroups.length === 0) return false;
    return orderedGroups.some(({ items }) =>
      items.every((item) => selectedIds.has(item.assetId)),
    );
  }, [orderedGroups, selectedIds]);

  const toggleItem = (assetId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(assetId)) {
        next.delete(assetId);
      } else {
        next.add(assetId);
      }
      return next;
    });
  };

  const toggleGroupAll = (items: readonly DuplicateAssetItem[]) => {
    const allSelected = items.every((item) => selectedIds.has(item.assetId));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (allSelected) {
          next.delete(item.assetId);
        } else {
          next.add(item.assetId);
        }
      }
      return next;
    });
  };

  const applyStrategyToGroup = (
    group: DuplicateAssetGroup,
    strategy: DuplicateKeepStrategy,
  ) => {
    setGroupStrategies((prev) => ({
      ...prev,
      [group.groupId]: strategy,
    }));
    const sorted = sortDuplicateItems(group.items, strategy);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      sorted.forEach((item, index) => {
        if (index === 0) {
          next.delete(item.assetId);
        } else {
          next.add(item.assetId);
        }
      });
      return next;
    });
  };

  const handleGlobalStrategyChange = (strategy: DuplicateKeepStrategy) => {
    setGlobalStrategy(strategy);
    setGroupStrategies({});
    if (!result) return;
    const next = new Set<string>();
    for (const group of result.groups) {
      const sorted = sortDuplicateItems(group.items, strategy);
      for (let index = 1; index < sorted.length; index += 1) {
        const item = sorted[index];
        if (item) next.add(item.assetId);
      }
    }
    setSelectedIds(next);
  };

  const selectAllExtras = () => {
    if (orderedGroups.length === 0) return;
    const next = new Set<string>();
    for (const { items } of orderedGroups) {
      for (let index = 1; index < items.length; index += 1) {
        const item = items[index];
        if (item) next.add(item.assetId);
      }
    }
    setSelectedIds(next);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleCleanSelected = async () => {
    const currentApi = apiRef.current;
    if (!result || !libraryId || !currentApi || cleaning || scanning) return;
    if (selectedIds.size === 0) return;

    const managedAssetIds: string[] = [];
    const linkedAssetIds: string[] = [];
    const seen = new Set<string>();

    for (const group of result.groups) {
      for (const item of group.items) {
        if (!selectedIds.has(item.assetId) || seen.has(item.assetId)) continue;
        seen.add(item.assetId);
        if (item.locationKind === "linked") {
          linkedAssetIds.push(item.assetId);
        } else {
          managedAssetIds.push(item.assetId);
        }
      }
    }

    if (managedAssetIds.length === 0 && linkedAssetIds.length === 0) return;

    setCleaning(true);
    setErrorMessage(null);

    let totalCleaned = 0;
    let firstError: string | null = null;

    try {
      if (managedAssetIds.length > 0) {
        try {
          const trashRes = await currentApi.trashAssets({
            libraryId,
            assetIds: managedAssetIds,
          });
          if (!trashRes.ok) {
            firstError = messageForPublicError(trashRes.error, locale);
          } else {
            totalCleaned += trashRes.value.trashedCount;
          }
        } catch (error) {
          firstError = toMessage(
            error,
            t("error.code.INTERNAL_ERROR"),
            locale,
          );
        }
      }

      if (linkedAssetIds.length > 0) {
        try {
          const linkedRes = await currentApi.deleteLinkedAssets({
            libraryId,
            assetIds: linkedAssetIds,
            deleteSourceFile: true,
          });
          if (!linkedRes.ok) {
            firstError ??= messageForPublicError(linkedRes.error, locale);
          } else {
            totalCleaned += linkedRes.value.deletedCount;
            if (linkedRes.value.failedCount > 0) {
              const failureReason = linkedRes.value.failures[0]?.reason;
              firstError ??= messageForPublicError(
                {
                  code: "INTERNAL_ERROR",
                  ...(failureReason ? { reason: failureReason } : {}),
                  message: t("error.code.INTERNAL_ERROR"),
                },
                locale,
              );
            }
          }
        } catch (error) {
          firstError ??= toMessage(
            error,
            t("error.code.INTERNAL_ERROR"),
            locale,
          );
        }
      }

      if (totalCleaned > 0) {
        await onCleaned?.(totalCleaned);
        setSelectedIds(new Set());
        await runScanFromAction(firstError);
      } else if (firstError) {
        setErrorMessage(firstError);
      }
    } finally {
      setCleaning(false);
    }
  };

  const hasGroups = orderedGroups.length > 0;
  const isEmpty = Boolean(
    !scanning && result && (result.totalGroups === 0 || result.groups.length === 0),
  );

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog find-duplicates-dialog"
        contentClassName="find-duplicates-content"
        description={t("dialog.findDuplicates.scopePrefix", {
          name: targetFolderName,
        })}
        dialogId="find-duplicates-dialog"
        footer={
          <div className="dialog-actions find-duplicates-footer-actions">
            <Button
              disabled={cleaning}
              onClick={onClose}
              variant="secondary"
            >
              {t("common.close")}
            </Button>
            {hasGroups ? (
              <Button
                className="find-duplicates-clean-btn"
                disabled={cleaning || scanning || selectedIds.size === 0}
                iconName="trash"
                onClick={() => void handleCleanSelected()}
                variant="danger"
              >
                {cleaning
                  ? t("dialog.findDuplicates.cleaning")
                  : t("dialog.findDuplicates.cleanSelected", {
                      count: selectedIds.size,
                    })}
              </Button>
            ) : null}
          </div>
        }
        headerActions={
          <button
            className="dialog-close"
            disabled={cleaning}
            onClick={onClose}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={cleaning ? undefined : onClose}
        title={t("dialog.findDuplicates.title")}
      >
        {errorMessage ? (
          <div className="inline-error find-duplicates-error" role="alert">
            <Icon name="warning" size={16} />
            <div>
              <p>{errorMessage}</p>
              {!scanning && !cleaning ? (
                <button
                  onClick={() => void runScanFromAction()}
                  type="button"
                >
                  {t("common.retry")}
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {scanning ? (
          <div className="find-duplicates-scanning" role="status">
            <Icon name="loader" size={16} />
            <span>{t("dialog.findDuplicates.scanning")}</span>
          </div>
        ) : isEmpty && !errorMessage ? (
          <div className="find-duplicates-empty">
            <Icon name="check" size={20} />
            <strong>{t("dialog.findDuplicates.emptyTitle")}</strong>
            <p>{t("dialog.findDuplicates.emptyBody")}</p>
          </div>
        ) : hasGroups && result ? (
          <>
            <div className="find-duplicates-toolbar">
              <p className="find-duplicates-summary">
                {t("dialog.findDuplicates.summary", {
                  groups: result.totalGroups,
                  count: result.totalDuplicates,
                  size: formatBytes(result.reclaimableBytes),
                })}
              </p>
              <div className="find-duplicates-bulk-actions">
                <Select
                  appearance="inline"
                  aria-label={t("dialog.findDuplicates.strategyLabel")}
                  className="find-duplicates-strategy-trigger"
                  disabled={cleaning}
                  layer="modal"
                  menuClassName="find-duplicates-strategy-menu"
                  onValueChange={(value) =>
                    handleGlobalStrategyChange(value as DuplicateKeepStrategy)
                  }
                  options={strategyOptions}
                  value={globalStrategy}
                  wrapperClassName="find-duplicates-strategy-select find-duplicates-global-strategy-select"
                />
                <Button
                  className="find-duplicates-toolbar-btn"
                  disabled={cleaning}
                  onClick={selectAllExtras}
                  size="sm"
                  variant="secondary"
                >
                  {t("dialog.findDuplicates.selectAllExtras")}
                </Button>
                <Button
                  className="find-duplicates-toolbar-btn"
                  disabled={cleaning || selectedIds.size === 0}
                  onClick={clearSelection}
                  size="sm"
                  variant="secondary"
                >
                  {t("dialog.findDuplicates.clearSelection")}
                </Button>
                <Button
                  className="find-duplicates-toolbar-btn"
                  disabled={cleaning}
                  icon={<Icon name="refresh" size={13} />}
                  onClick={() => void runScanFromAction()}
                  size="sm"
                  variant="secondary"
                >
                  {t("dialog.findDuplicates.rescan")}
                </Button>
              </div>
            </div>

            {result.truncated ? (
              <p className="find-duplicates-truncated">
                {t("dialog.findDuplicates.truncatedNote", {
                  shown: result.groups.length,
                  total: result.totalGroups,
                })}
              </p>
            ) : null}

            {hasGroupWithAllSelected ? (
              <div
                className="inline-warning find-duplicates-warning"
                role="status"
              >
                <Icon name="warning" size={16} />
                <p>{t("dialog.findDuplicates.allCopiesSelectedWarning")}</p>
              </div>
            ) : null}

            <div className="find-duplicates-groups">
              {orderedGroups.map(({ group, strategy, items }) => {
                const selectedInGroup = items.filter((item) =>
                  selectedIds.has(item.assetId),
                ).length;
                const allInGroupSelected =
                  items.length > 0 && selectedInGroup === items.length;
                const partialInGroupSelected =
                  selectedInGroup > 0 && !allInGroupSelected;

                return (
                  <section
                    className="find-duplicates-group"
                    key={group.groupId}
                  >
                    <header className="find-duplicates-group-header">
                      <label className="find-duplicates-group-select-all">
                        <GroupTriStateCheckbox
                          ariaLabel={t("dialog.findDuplicates.groupSelectAllAria")}
                          checked={allInGroupSelected}
                          disabled={cleaning}
                          indeterminate={partialInGroupSelected}
                          onToggle={() => toggleGroupAll(items)}
                        />
                        <span className="find-duplicates-group-title">
                          {t("dialog.findDuplicates.groupHeader", {
                            count: items.length,
                            size: formatBytes(group.byteSize),
                          })}
                        </span>
                      </label>
                      <Select
                        appearance="inline"
                        aria-label={t("dialog.findDuplicates.strategyLabel")}
                        className="find-duplicates-strategy-trigger"
                        disabled={cleaning}
                        layer="modal"
                        menuClassName="find-duplicates-strategy-menu"
                        onValueChange={(value) =>
                          applyStrategyToGroup(
                            group,
                            value as DuplicateKeepStrategy,
                          )
                        }
                        options={strategyOptions}
                        value={strategy}
                        wrapperClassName="find-duplicates-strategy-select find-duplicates-group-strategy-select"
                      />
                    </header>
                    <div className="find-duplicates-items">
                      {items.map((item, index) => {
                        const checked = selectedIds.has(item.assetId);
                        const isKeepCandidate = index === 0;
                        const thumbUrl = duplicateItemPreviewUrl(
                          libraryId,
                          item,
                          brokenThumbs.has(item.assetId),
                        );
                        const createdLabel = formatCreatedDate(item.createdAt);
                        const locationLabel =
                          item.locationKind === "linked"
                            ? t("dialog.findDuplicates.locationLinked")
                            : t("dialog.findDuplicates.locationManaged");

                        return (
                          <label
                            className={`find-duplicates-item${checked ? " is-selected" : ""}`}
                            key={item.assetId}
                          >
                            <input
                              checked={checked}
                              className="find-duplicates-checkbox find-duplicates-item-checkbox"
                              disabled={cleaning}
                              onChange={() => toggleItem(item.assetId)}
                              type="checkbox"
                            />
                            <span className="find-duplicates-thumb">
                              {thumbUrl ? (
                                <img
                                  alt=""
                                  className="find-duplicates-thumb-img"
                                  onError={() => {
                                    setBrokenThumbs((prev) => {
                                      if (prev.has(item.assetId)) return prev;
                                      const next = new Set(prev);
                                      next.add(item.assetId);
                                      return next;
                                    });
                                  }}
                                  src={thumbUrl}
                                />
                              ) : (
                                <Icon name="file" size={16} />
                              )}
                            </span>
                            <span className="find-duplicates-item-main">
                              <span className="find-duplicates-item-top">
                                <span className="find-duplicates-item-name">
                                  {item.displayName}
                                </span>
                                <span className="find-duplicates-item-badges">
                                  {isKeepCandidate ? (
                                    <span className="find-duplicates-pill is-keep">
                                      {t("dialog.findDuplicates.keepHint")}
                                    </span>
                                  ) : null}
                                  <span
                                    className={`find-duplicates-pill is-location-${item.locationKind}`}
                                  >
                                    {locationLabel}
                                  </span>
                                </span>
                              </span>
                              <span className="find-duplicates-item-meta">
                                <span className="find-duplicates-item-path">
                                  {item.relativePath}
                                </span>
                                <span className="find-duplicates-item-stats">
                                  <span
                                    aria-label={
                                      item.favorite
                                        ? t("dialog.findDuplicates.metaFavorite")
                                        : t("dialog.findDuplicates.metaNotFavorite")
                                    }
                                    className={`find-duplicates-stat is-favorite${item.favorite ? " is-active" : ""}`}
                                    data-hover-tip={
                                      item.favorite
                                        ? t("dialog.findDuplicates.metaFavorite")
                                        : t("dialog.findDuplicates.metaNotFavorite")
                                    }
                                  >
                                    <Icon name="heart" size={12} />
                                  </span>
                                  <span
                                    aria-label={t("dialog.findDuplicates.metaRating", {
                                      rating: item.rating,
                                    })}
                                    className={`find-duplicates-stat is-rating${item.rating > 0 ? " is-active" : ""}`}
                                    data-hover-tip={t("dialog.findDuplicates.metaRating", {
                                      rating: item.rating,
                                    })}
                                  >
                                    <Icon name="star" size={12} />
                                    <span>{item.rating}</span>
                                  </span>
                                  <span
                                    aria-label={t("dialog.findDuplicates.metaTags", {
                                      count: item.tagCount,
                                    })}
                                    className={`find-duplicates-stat is-tags${item.tagCount > 0 ? " is-active" : ""}`}
                                    data-hover-tip={t("dialog.findDuplicates.metaTags", {
                                      count: item.tagCount,
                                    })}
                                  >
                                    <Icon name="tag" size={12} />
                                    <span>{item.tagCount}</span>
                                  </span>
                                  <span className="find-duplicates-item-date">
                                    {createdLabel}
                                  </span>
                                </span>
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>

            <p className="field-help find-duplicates-cleanup-hint">
              {t("dialog.findDuplicates.cleanupHint")}
            </p>
          </>
        ) : null}
      </DialogShell>
    </div>
  );
}
