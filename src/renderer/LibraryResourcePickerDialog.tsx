import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AssetSummary,
  FilterClause,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SearchQuery,
} from '../shared/asset-types';
import type { SerpentLibraryApi } from '../shared/library-api';
import { assetSourcePreviewUrl, resolveAssetThumbnailUrl } from '../shared/asset-preview';
import { useEscapeLayer } from './escape-layer-stack';
import { loadFolderCustomOrder } from './folder-custom-order';
import { loadFolderSortPreferences } from './folder-sort-preferences';
import { useLocale } from './i18n';
import { Icon } from './Icons';
import { isImeKeyboardEvent } from './ime-safe-dismiss';
import { DialogShell } from './ui/patterns';
import { Button, Select } from './ui/primitives';
import { createShellPortal } from './ui/ShellStyleScope';
import {
  buildUnifiedDirectoryNavEntries,
  filterCollapsedDirectoryEntries,
  filterDirectoryEntriesByName,
  managedFolderIdsWithChildren,
  sortManagedTreeEntries,
  type FolderTreeSortMode,
  type FolderTreeSortOrder,
  type UnifiedDirectoryNavEntry,
} from './unified-directory-nav';

export type LibraryResourcePickerSelectionFolder = {
  readonly id: string;
  readonly kind: 'managed' | 'linked';
  readonly name: string;
};

export interface LibraryResourcePickerDialogProps {
  readonly open: boolean;
  readonly libraryId: string;
  readonly api: SerpentLibraryApi;
  readonly mode: 'asset' | 'folder';
  readonly title: string;
  readonly allowedExtensions?: readonly string[];
  readonly folders?: readonly ManagedFolderSummary[];
  readonly linkedFolders?: readonly LinkedFolderSummary[];
  readonly onSelectAsset?: (asset: AssetSummary) => void;
  readonly onSelectFolder?: (folder: LibraryResourcePickerSelectionFolder) => void;
  readonly onClose: () => void;
}

type AssetSortField = 'name' | 'modified_at' | 'created_at' | 'byte_size';

function normalizeAllowedExtensions(allowedExtensions?: readonly string[]): string[] {
  if (!allowedExtensions || allowedExtensions.length === 0) return [];
  return [...new Set(allowedExtensions.map((ext) => ext.replace(/^\./, '').toLowerCase()).filter(Boolean))];
}

function selectionFromNavEntry(
  entry: UnifiedDirectoryNavEntry,
): LibraryResourcePickerSelectionFolder {
  return {
    id: entry.folderId,
    kind: entry.kind,
    name: entry.name,
  };
}

export function LibraryResourcePickerDialog({
  open,
  libraryId,
  api,
  mode,
  title,
  allowedExtensions,
  folders = [],
  linkedFolders = [],
  onSelectAsset,
  onSelectFolder,
  onClose,
}: LibraryResourcePickerDialogProps) {
  const { t } = useLocale();
  const initialFolderPrefs = useMemo(() => loadFolderSortPreferences(), []);
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>('all');
  const [folderSearch, setFolderSearch] = useState('');
  const [folderSortMode, setFolderSortMode] = useState<FolderTreeSortMode>(initialFolderPrefs.mode);
  const [folderSortOrder, setFolderSortOrder] = useState<FolderTreeSortOrder>(initialFolderPrefs.order);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(() => new Set());

  const [searchText, setSearchText] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [assetSortField, setAssetSortField] = useState<AssetSortField>('modified_at');
  const [assetSortOrder, setAssetSortOrder] = useState<'asc' | 'desc'>('desc');
  const [assets, setAssets] = useState<AssetSummary[]>([]);
  const [settledRequestKey, setSettledRequestKey] = useState<string>('');
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEscapeLayer(open, 'nested-dialog', onClose);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchText.trim());
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, searchText]);

  const normalizedExts = useMemo(
    () => normalizeAllowedExtensions(allowedExtensions),
    [allowedExtensions],
  );

  const customOrder = useMemo(
    () => (open ? loadFolderCustomOrder(libraryId) : new Map<string, number>()),
    [libraryId, open],
  );

  const sortedNavEntries = useMemo(() => {
    const unified = buildUnifiedDirectoryNavEntries([...folders], [...linkedFolders]);
    return sortManagedTreeEntries(unified, folderSortMode, folderSortOrder, customOrder);
  }, [customOrder, folderSortMode, folderSortOrder, folders, linkedFolders]);

  const parentIdsWithChildren = useMemo(
    () => managedFolderIdsWithChildren(sortedNavEntries),
    [sortedNavEntries],
  );

  const visibleNavEntries = useMemo(() => {
    const trimmed = folderSearch.trim();
    if (trimmed) {
      return filterDirectoryEntriesByName(sortedNavEntries, trimmed);
    }
    return filterCollapsedDirectoryEntries(sortedNavEntries, collapsedFolderIds);
  }, [collapsedFolderIds, folderSearch, sortedNavEntries]);

  const selectedFolder = useMemo<LibraryResourcePickerSelectionFolder | null>(() => {
    if (selectedFolderKey === 'all') return null;
    const found = sortedNavEntries.find((entry) => entry.folderId === selectedFolderKey);
    return found ? selectionFromNavEntry(found) : null;
  }, [selectedFolderKey, sortedNavEntries]);

  const activeRequestKey = useMemo(
    () =>
      `${libraryId}|${selectedFolder?.id ?? 'all'}|${debouncedQuery}|${assetSortField}:${assetSortOrder}|${normalizedExts.join(',')}`,
    [assetSortField, assetSortOrder, debouncedQuery, libraryId, normalizedExts, selectedFolder],
  );
  const loading = open && mode === 'asset' && settledRequestKey !== activeRequestKey;

  useEffect(() => {
    if (!open || mode !== 'asset') return;
    const reqId = ++requestSeqRef.current;

    const query: SearchQuery | null = debouncedQuery
      ? {
          clauses: [
            {
              field: 'filename',
              values: [debouncedQuery],
              exclude: false,
            },
          ],
        }
      : null;

    const filters: FilterClause[] | undefined =
      normalizedExts.length > 0
        ? [{ field: 'format', values: normalizedExts, exclude: false }]
        : undefined;

    void api
      .searchAssets({
        libraryId,
        query,
        filters,
        ...(selectedFolder
          ? {
              scope: {
                kind: 'folder' as const,
                folderId: selectedFolder.id,
                recursive: true,
              },
            }
          : {}),
        sort: { field: assetSortField, order: assetSortOrder },
        limit: 200,
        offset: 0,
      })
      .then((result) => {
        if (reqId !== requestSeqRef.current) return;
        if (!result.ok) {
          setAssets([]);
          return;
        }
        const filtered = result.value.items.filter((asset) => {
          if (asset.deletedAt) return false;
          if (normalizedExts.length === 0) return true;
          const dotIdx = asset.displayName.lastIndexOf('.');
          const ext = dotIdx >= 0 ? asset.displayName.slice(dotIdx + 1).toLowerCase() : '';
          return normalizedExts.includes(ext);
        });
        setAssets(filtered);
      })
      .finally(() => {
        if (reqId === requestSeqRef.current) {
          setSettledRequestKey(activeRequestKey);
        }
      });
  }, [
    activeRequestKey,
    api,
    assetSortField,
    assetSortOrder,
    debouncedQuery,
    libraryId,
    mode,
    normalizedExts,
    open,
    selectedFolder,
  ]);

  if (!open) return null;

  const selectedAsset =
    mode === 'asset' ? assets.find((item) => item.assetId === selectedAssetId) ?? null : null;

  const canConfirm = mode === 'asset' ? selectedAsset !== null : selectedFolder !== null;

  const handleConfirm = () => {
    if (mode === 'asset' && selectedAsset) {
      onSelectAsset?.(selectedAsset);
      onClose();
    } else if (mode === 'folder' && selectedFolder) {
      onSelectFolder?.(selectedFolder);
      onClose();
    }
  };

  const toggleFolderCollapsed = (folderId: string) => {
    setCollapsedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  return createShellPortal(
    <div
      className="dialog-backdrop"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && canConfirm && !isImeKeyboardEvent(event.nativeEvent)) {
          const tag = (event.target as HTMLElement | null)?.tagName;
          if (tag !== 'INPUT') {
            event.preventDefault();
            handleConfirm();
          }
        }
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <DialogShell
        className="library-resource-picker-dialog"
        dialogId="library-resource-picker-dialog"
        footer={(
          <div className="library-resource-picker-footer">
            <div className="library-resource-picker-selection-readout">
              {mode === 'asset'
                ? (selectedAsset ? `${t('resourcePicker.selectedPrefix')} ${selectedAsset.displayName}` : t('resourcePicker.nothingSelected'))
                : (selectedFolder ? `${t('resourcePicker.selectedPrefix')} ${selectedFolder.name}` : t('resourcePicker.emptyFolderMode'))}
            </div>
            <div className="library-resource-picker-footer-actions">
              <Button onClick={onClose} size="sm">
                {t('resourcePicker.cancel')}
              </Button>
              <Button
                data-dialog-default-action="true"
                disabled={!canConfirm}
                onClick={handleConfirm}
                size="sm"
                variant="primary"
              >
                {t('resourcePicker.confirm')}
              </Button>
            </div>
          </div>
        )}
        onRequestClose={onClose}
        title={title}
      >
        <div className="library-resource-picker-body">
          <aside className="library-resource-picker-sidebar">
            <div className="library-resource-picker-sidebar-controls">
              <div className="app-settings-search-wrap library-resource-picker-folder-search">
                <span aria-hidden="true" className="app-settings-search-icon">
                  <Icon name="search" size={13} />
                </span>
                <input
                  aria-label={t('resourcePicker.folderSearchPlaceholder')}
                  className="app-settings-search-input"
                  onChange={(event) => setFolderSearch(event.target.value)}
                  placeholder={t('resourcePicker.folderSearchPlaceholder')}
                  type="search"
                  value={folderSearch}
                />
                {folderSearch && (
                  <button
                    aria-label={t('viewer3d.materialPanel.clearTexture')}
                    className="app-settings-search-clear"
                    onClick={() => setFolderSearch('')}
                    type="button"
                  >
                    <Icon name="close" size={11} />
                  </button>
                )}
              </div>
              <div className="library-resource-picker-sort-row">
                <Select
                  appearance="inline"
                  aria-label={t('resourcePicker.sortName')}
                  onValueChange={(value) => setFolderSortMode(value as FolderTreeSortMode)}
                  options={[
                    { value: 'name', label: t('resourcePicker.sortName') },
                    { value: 'created', label: t('resourcePicker.sortCreated') },
                    { value: 'count', label: t('resourcePicker.sortCount') },
                    { value: 'custom', label: t('resourcePicker.sortCustom') },
                  ]}
                  value={folderSortMode}
                />
                <button
                  aria-label={t('resourcePicker.sortOrderToggle')}
                  className="library-resource-picker-sort-dir"
                  disabled={folderSortMode === 'custom'}
                  onClick={() =>
                    setFolderSortOrder((current) => (current === 'asc' ? 'desc' : 'asc'))
                  }
                  title={t('resourcePicker.sortOrderToggle')}
                  type="button"
                >
                  <Icon
                    name={folderSortOrder === 'asc' ? 'sort-asc' : 'sort-desc'}
                    size={13}
                  />
                </button>
              </div>
            </div>

            <div className="library-resource-picker-folder-list">
              {mode === 'asset' && (
                <button
                  className={`library-resource-picker-folder-item${selectedFolderKey === 'all' ? ' is-selected' : ''}`}
                  onClick={() => {
                    setSelectedFolderKey('all');
                    setSelectedAssetId(null);
                  }}
                  type="button"
                >
                  <span className="library-resource-picker-chevron-spacer" />
                  <Icon name="folders" size={14} />
                  <span className="library-resource-picker-folder-name">
                    {t('resourcePicker.allAssets')}
                  </span>
                </button>
              )}

              {visibleNavEntries.length === 0 ? (
                <div className="library-resource-picker-folder-empty">
                  {t('resourcePicker.emptyFolders')}
                </div>
              ) : (
                visibleNavEntries.map((entry) => {
                  const hasChildren =
                    !folderSearch.trim() && parentIdsWithChildren.has(entry.folderId);
                  const isCollapsed = collapsedFolderIds.has(entry.folderId);
                  const count =
                    entry.kind === 'managed' ? entry.directAssetCount : entry.assetCount;
                  return (
                    <div
                      className={`library-resource-picker-folder-item${selectedFolderKey === entry.folderId ? ' is-selected' : ''}`}
                      key={entry.folderId}
                      onClick={() => {
                        setSelectedFolderKey(entry.folderId);
                        setSelectedAssetId(null);
                      }}
                      onDoubleClick={() => {
                        if (mode === 'folder') {
                          onSelectFolder?.(selectionFromNavEntry(entry));
                          onClose();
                        }
                      }}
                      role="button"
                      style={{ paddingLeft: `${8 + entry.depth * 14}px` }}
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          setSelectedFolderKey(entry.folderId);
                          setSelectedAssetId(null);
                        }
                      }}
                    >
                      {hasChildren ? (
                        <button
                          aria-label={entry.name}
                          className={`library-resource-picker-chevron${isCollapsed ? '' : ' is-expanded'}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleFolderCollapsed(entry.folderId);
                          }}
                          type="button"
                        >
                          <Icon name="chevron-right" size={12} />
                        </button>
                      ) : (
                        <span className="library-resource-picker-chevron-spacer" />
                      )}
                      <Icon
                        name={entry.kind === 'linked' ? 'link' : 'folder'}
                        size={14}
                      />
                      <span className="library-resource-picker-folder-name" title={entry.name}>
                        {entry.name}
                      </span>
                      <span className="library-resource-picker-folder-count">{count}</span>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          <section className="library-resource-picker-main">
            {mode === 'asset' ? (
              <>
                <div className="library-resource-picker-toolbar">
                  <div className="app-settings-search-wrap library-resource-picker-search">
                    <span aria-hidden="true" className="app-settings-search-icon">
                      <Icon name="search" size={14} />
                    </span>
                    <input
                      aria-label={t('resourcePicker.searchPlaceholder')}
                      className="app-settings-search-input"
                      onChange={(event) => setSearchText(event.target.value)}
                      placeholder={t('resourcePicker.searchPlaceholder')}
                      type="search"
                      value={searchText}
                    />
                    {searchText && (
                      <button
                        aria-label={t('viewer3d.materialPanel.clearTexture')}
                        className="app-settings-search-clear"
                        onClick={() => setSearchText('')}
                        type="button"
                      >
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </div>
                  <div className="library-resource-picker-sort-row">
                    <Select
                      appearance="inline"
                      aria-label={t('resourcePicker.sortModified')}
                      onValueChange={(value) => setAssetSortField(value as AssetSortField)}
                      options={[
                        { value: 'modified_at', label: t('resourcePicker.sortModified') },
                        { value: 'created_at', label: t('resourcePicker.sortCreated') },
                        { value: 'name', label: t('resourcePicker.sortName') },
                        { value: 'byte_size', label: t('resourcePicker.sortSize') },
                      ]}
                      value={assetSortField}
                    />
                    <button
                      aria-label={t('resourcePicker.sortOrderToggle')}
                      className="library-resource-picker-sort-dir"
                      onClick={() =>
                        setAssetSortOrder((current) => (current === 'asc' ? 'desc' : 'asc'))
                      }
                      title={t('resourcePicker.sortOrderToggle')}
                      type="button"
                    >
                      <Icon
                        name={assetSortOrder === 'asc' ? 'sort-asc' : 'sort-desc'}
                        size={14}
                      />
                    </button>
                  </div>
                  {normalizedExts.length > 0 && (
                    <span className="library-resource-picker-ext-pill">
                      {t('resourcePicker.filterLabel')}{normalizedExts.join(', ')}
                    </span>
                  )}
                </div>
                <div className="library-resource-picker-grid-wrap">
                  {loading ? (
                    <div className="library-resource-picker-empty">{t('resourcePicker.loading')}</div>
                  ) : assets.length === 0 ? (
                    <div className="library-resource-picker-empty">{t('resourcePicker.empty')}</div>
                  ) : (
                    <div className="library-resource-picker-grid" role="listbox">
                      {assets.map((asset) => {
                        const isSelected = asset.assetId === selectedAssetId;
                        const thumbUrl =
                          resolveAssetThumbnailUrl(libraryId, asset) ??
                          (asset.mediaType === 'image' &&
                          asset.availability === 'available' &&
                          asset.currentRevisionId
                            ? assetSourcePreviewUrl(libraryId, asset.assetId, asset.currentRevisionId)
                            : null);
                        return (
                          <button
                            aria-selected={isSelected}
                            className={`library-resource-picker-card${isSelected ? ' is-selected' : ''}`}
                            key={asset.assetId}
                            onClick={() => setSelectedAssetId(asset.assetId)}
                            onDoubleClick={() => {
                              onSelectAsset?.(asset);
                              onClose();
                            }}
                            role="option"
                            title={asset.displayName}
                            type="button"
                          >
                            <div className="library-resource-picker-thumb">
                              {thumbUrl ? (
                                <img alt={asset.displayName} loading="lazy" src={thumbUrl} />
                              ) : (
                                <Icon name="file" size={24} />
                              )}
                            </div>
                            <span className="library-resource-picker-card-label">
                              {asset.displayName}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="library-resource-picker-empty">
                {selectedFolder ? `${t('resourcePicker.selectedPrefix')} ${selectedFolder.name}` : t('resourcePicker.emptyFolderMode')}
              </div>
            )}
          </section>
        </div>
      </DialogShell>
    </div>,
    document.body,
  );
}
