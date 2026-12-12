import { useEffect, useRef } from 'react';

import type {
  AssetSummary,
  FilterClause,
  SearchScope,
  SortDefinition,
} from '../shared/asset-types';
import {
  desktopWorkspaceControlPayloadSchema,
  type DesktopWorkspaceControlPayload,
  type PluginOpenViewLocation,
} from '../shared/desktop-user-state';
import type { SerpentShellApi } from '../shared/external-url';
import { isLibraryRootFolderId } from '../shared/library-root-folder';
import type { WorkspaceNavLocation } from './workspace-nav-history';

export const SERPENT_OPEN_PLUGIN_VIEW_DOM_EVENT = 'serpent:open-plugin-view' as const;

export interface OpenPluginViewDomEventDetail {
  contributionId: string;
  target?: string;
  location?: PluginOpenViewLocation;
}

export interface DesktopWorkspaceShellBridge {
  onOpenPluginView: SerpentShellApi['onOpenPluginView'];
  onWorkspaceControl?: (
    listener: (payload: DesktopWorkspaceControlPayload) => void,
  ) => () => void;
}

export interface DesktopWorkspaceControlHandlers {
  libraryId: string | null;
  openPluginSidebarView(contributionId: string): void | Promise<void>;
  setLeftSidebarOpen(open: boolean): void;
  setRightInspectorOpen(open: boolean): void;
  openAppSettings?(): void;
  selectTab(tabId: string): void | Promise<void>;
  addTab(initialLocation?: WorkspaceNavLocation): void | Promise<void>;
  navigateToScope(scope: SearchScope | null): void | Promise<void>;
  applySearchText(searchText: string): void;
  applyFilters(filters: readonly FilterClause[] | null): void;
  applySort(sort: SortDefinition | null): void;
  setSelection(input: {
    assetIds: readonly string[];
    folderIds?: readonly string[];
    scrollIntoView: boolean;
  }): void;
}

function navLocationForScope(scope: SearchScope | null | undefined): WorkspaceNavLocation {
  if (!scope) return { kind: 'all' };
  switch (scope.kind) {
    case 'folder':
      if (scope.folderId === null) return { kind: 'all' };
      if (scope.folderId === 'root' || isLibraryRootFolderId(scope.folderId)) {
        return { kind: 'root' };
      }
      return { kind: 'folder', folderId: scope.folderId };
    case 'collection':
      return {
        kind: 'collection',
        collectionId: scope.collectionId,
        recursive: scope.recursive,
      };
    case 'smart_collection':
      return {
        kind: 'smart-collection',
        collectionId: scope.collectionId,
      };
    case 'trash':
      return { kind: 'trash', tombstoneId: null };
  }
}

export function dispatchOpenPluginViewDomEvent(detail: OpenPluginViewDomEventDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent<OpenPluginViewDomEventDetail>(SERPENT_OPEN_PLUGIN_VIEW_DOM_EVENT, {
      detail,
    }),
  );
}

/**
 * Bridges Main -> Renderer workspace control IPC (`ui.open-view` across all 4+
 * plugin view locations, `desktop.navigate`, and `desktop.selection.set`).
 */
export function useDesktopWorkspaceControl(
  shellApi: SerpentShellApi | undefined,
  handlers: DesktopWorkspaceControlHandlers,
): void {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!shellApi) return;
    return shellApi.onOpenPluginView((rawPayload) => {
      const payload = rawPayload as {
        contributionId: string;
        target?: string;
        location?: PluginOpenViewLocation;
      };
      const location = payload.location;
      const target = payload.target;
      const current = handlersRef.current;

      if (
        location === 'inspector' ||
        target === 'inspector.views' ||
        target === 'inspector.sections'
      ) {
        current.setRightInspectorOpen(true);
        dispatchOpenPluginViewDomEvent({
          contributionId: payload.contributionId,
          ...(target === undefined ? {} : { target }),
          location: 'inspector',
        });
        return;
      }

      if (
        location === 'bottom-panel' ||
        location === 'workspace' ||
        target === 'workspace.views'
      ) {
        dispatchOpenPluginViewDomEvent({
          contributionId: payload.contributionId,
          ...(target === undefined ? {} : { target }),
          location: location ?? 'bottom-panel',
        });
        return;
      }

      if (
        location === 'modal' ||
        location === 'viewer' ||
        target === 'viewer.overlays' ||
        target === 'dialogs'
      ) {
        dispatchOpenPluginViewDomEvent({
          contributionId: payload.contributionId,
          ...(target === undefined ? {} : { target }),
          location: location ?? 'modal',
        });
        return;
      }

      if (
        location === 'settings' ||
        target === 'settings.pages' ||
        target === 'settings.sections'
      ) {
        current.openAppSettings?.();
        dispatchOpenPluginViewDomEvent({
          contributionId: payload.contributionId,
          ...(target === undefined ? {} : { target }),
          location: 'settings',
        });
        return;
      }

      current.setLeftSidebarOpen(true);
      void current.openPluginSidebarView(payload.contributionId);
    });
  }, [shellApi]);

  useEffect(() => {
    const bridge = shellApi as (SerpentShellApi & DesktopWorkspaceShellBridge) | undefined;
    if (!bridge?.onWorkspaceControl) return;
    return bridge.onWorkspaceControl((rawPayload) => {
      const parsed = desktopWorkspaceControlPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const payload = parsed.data;
      const current = handlersRef.current;
      if (!current.libraryId || current.libraryId !== payload.libraryId) return;

      if (payload.kind === 'selection.set') {
        current.setSelection({
          assetIds: payload.assetIds,
          ...(payload.folderIds === undefined ? {} : { folderIds: payload.folderIds }),
          scrollIntoView: payload.scrollIntoView,
        });
        return;
      }

      void (async () => {
        if (payload.openInNewTab) {
          await current.addTab(navLocationForScope(payload.scope));
        } else if (payload.tabId !== undefined) {
          await current.selectTab(payload.tabId);
        }
        if (!payload.openInNewTab && payload.scope !== undefined) {
          await current.navigateToScope(payload.scope);
        }
        if (payload.searchText !== undefined) {
          current.applySearchText(payload.searchText);
        }
        if (payload.filters !== undefined) {
          current.applyFilters(payload.filters);
        }
        if (payload.sort !== undefined) {
          current.applySort(payload.sort);
        }
      })();
    });
  }, [shellApi]);
}

export function applyFilterClausesToCallbacks(
  filters: readonly FilterClause[] | null,
  callbacks: {
    clearAllFilters(): void;
    setFormatFilter(val: string, exclude: boolean): void;
    setColorFilter(val: string, exclude: boolean, similarity?: number): void;
    setTagFilter(val: string, exclude: boolean, includeAi?: boolean): void;
    setTagExpression(exprSource: string, includeAi?: boolean): void;
    setRatingFilter(val: string, exclude: boolean, includeAi?: boolean): void;
    setFavoriteFilter(val: 'any' | 'yes' | 'no'): void;
    setSourceUrlFilter(val: 'any' | 'yes' | 'no'): void;
    setAvailabilityFilter(val: 'any' | 'available' | 'missing', exclude: boolean): void;
  },
): void {
  callbacks.clearAllFilters();
  if (!filters || filters.length === 0) return;

  for (const clause of filters) {
    switch (clause.field) {
      case 'format':
        callbacks.setFormatFilter(clause.values.join(','), clause.exclude);
        break;
      case 'color':
        callbacks.setColorFilter(clause.values.join(','), clause.exclude, clause.similarity);
        break;
      case 'tag':
        callbacks.setTagFilter(clause.values.join(','), clause.exclude, clause.includeAi);
        break;
      case 'tag_expression':
        if (clause.expressionSource) {
          callbacks.setTagExpression(clause.expressionSource, clause.includeAi);
        }
        break;
      case 'rating':
        callbacks.setRatingFilter(clause.values.join(','), clause.exclude, clause.includeAi);
        break;
      case 'favorite':
        callbacks.setFavoriteFilter(clause.exclude ? 'no' : 'yes');
        break;
      case 'source_url':
        callbacks.setSourceUrlFilter(clause.exclude ? 'no' : 'yes');
        break;
      case 'availability': {
        const first = clause.values[0];
        if (first === 'available' || first === 'missing') {
          callbacks.setAvailabilityFilter(first, clause.exclude);
        }
        break;
      }
      default:
        break;
    }
  }
}

export function findFirstVisibleAssetForScroll(
  assetIds: readonly string[],
  visibleAssets: readonly AssetSummary[],
): AssetSummary | undefined {
  if (assetIds.length === 0) return undefined;
  const targetIdSet = new Set(assetIds);
  return visibleAssets.find((asset) => targetIdSet.has(asset.assetId));
}
