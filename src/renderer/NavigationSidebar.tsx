import { visibleRange } from "./sidebar-range";
import { SidebarTags } from "./SidebarTags";
import { QuickAccessSection } from "./QuickAccessSection";
import { startQuickDrag, useQuickOptions, useSidebarSections } from "./quick-access";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Icon, type IconName } from "./Icons";
import { NavTreeDisclosure } from "./nav-tree-disclosure";
import { beginInlineRenameTextSelection } from "./inline-rename-text-selection";
import { AppearanceGlyph } from "./AppearanceGlyph";
import type { EntityAppearance } from "../shared/entity-appearance";
import { IconActionButton } from "./icon-action-button";
import {
  linkedFolderHoverDetail,
  linkedFolderNavAffordance,
} from "./availability-affordance";
import { useLocale, useT } from "./i18n";
import { resolvePluginViewTitle, type PluginIframeViewDescriptor } from "./plugin-iframe-view-host";
import { isImeKeyboardEvent, shouldHoldDismissForIme } from "./ime-safe-dismiss";
import type {
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SmartCollectionSummary,
} from "../shared/asset-types";
import {
  ContextMenu,
  ContextMenuBackdrop,
  ContextMenuItem,
  ContextMenuSection,
  type ContextMenuDescriptor,
} from "./context-menu";
import {
  SIDEBAR_AUTO_SCROLL_EDGE_PX,
  SIDEBAR_FOLDER_AUTO_EXPAND_DELAY_MS,
  type ProcessAssetDragBroadcast,
} from "../shared/multi-window";
import type { AssetDropActionBadgeState } from "./CrossWindowAssetDragOverlay";
import {
  resolveCrossWindowAssetDropMode,
  resolveFolderDisplayName,
} from "./cross-window-asset-dnd";
import type { RendererLibrarySummary } from "../shared/protocol/responses";
import {
  parseManagedAssetDrag,
  resolveInternalAssetDropIds,
  resolveManagedDropEffect,
  supportsManagedAssetDrag,
  type DragDropMode,
} from "./asset-drag-drop";
import {
  LINKED_FOLDER_REORDER_DRAG_TYPE,
  MANAGED_FOLDERS_DRAG_TYPE,
  canMoveFoldersToParent,
  parseLinkedFolderReorderDrag,
  parseManagedFolderDrag,
  resolveDraggedFolderIds,
  resolveFolderOntoFolderDrop,
  supportsLinkedFolderReorderDrag,
  supportsManagedFolderDrag,
  type FolderDragFact,
} from "./folder-drag-drop";
import {
  externalImportPayload,
  shouldConsumeManagedAssetDrop,
  supportsExternalImportTransfer,
} from "./external-import-transfer";
import {
  inlineCreateRowIndex,
  inlineFolderEditDepth,
  collapsedFolderIdsForInlineCreate,
  type InlineFolderEditState,
} from "./inline-folder-edit";
import {
  isToggleSelectionModifier,
  resolveSelectionPlatform,
} from "./selection-modifiers";
import type { InlineSmartCollectionEditState } from "./inline-smart-collection-edit";
import { isLibraryRootFolderId } from "../shared/library-root-folder";
import {
  buildUnifiedDirectoryNavEntries,
  hideOfflineLinkedDirectoryEntries,
  filterCollapsedDirectoryEntries,
  filterCollectionTreeByName,
  filterDirectoryEntriesByName,
  folderIdsInSubtree,
  managedFolderIdsWithChildren,
  sortCollectionTree,
  sortManagedTreeEntries,
  withFolderSubtreeCollapsed,
  type FolderTreeSortMode,
  type UnifiedDirectoryNavEntry,
} from "./unified-directory-nav";
import {
  focusFirstRovingItem,
  handleRovingListKeyDown,
  ROVING_OPTION_SELECTOR,
} from "./roving-list-keyboard";
import {
  isAllAssetsNavActive,
  isManagedFolderNavActive,
  isPluginSidebarViewNavActive,
  isRootFolderNavActive,
  isTagManagementNavActive,
  isTrashNavActive,
} from "./browse-nav-active";
import {
  getCollapsedSectionsForLibrary,
  loadNavTreePreferences,
  saveNavTreePreferences,
  withCollapsedFolderIds,
  withCollapsedCollectionIds,
  withSectionCollapsedForLibrary,
  type NavTreePreferences,
  type SidebarSectionKey,
} from "./nav-tree-preferences";
import {
  computeDragAutoScrollDelta,
  computeNavRowIndentPx,
  createSpringLoadedExpandController,
  isNarrowSidebarWidth,
} from "./sidebar-layout-metrics";
import {
  loadFolderSortPreferences,
  loadCollectionSortPreferences,
  saveFolderSortPreferences,
  saveCollectionSortPreferences,
  withFolderSort,
  withCollectionSort,
  type FolderSortOrder,
  type FolderSortPreferences,
  type CollectionSortPreferences,
} from "./folder-sort-preferences";
import { PortaledPopover } from "./PortaledPopover";
import { PaneSurface } from "./ui/surfaces";
import {
  applyFolderSiblingOrder,
  insertBesideSibling,
  loadCollectionCustomOrder,
  loadFolderCustomOrder,
  saveCollectionCustomOrder,
  saveFolderCustomOrder,
  type FolderDropEdge,
} from "./folder-custom-order";

// ---------------------------------------------------------------------------
// NavRow — local presentational row
// ---------------------------------------------------------------------------

export function NavRow({
  icon,
  appearance,
  linkedBadge,
  label,
  count,
  active,
  onClick,
  onAuxClick,
  onContextMenu,
  onDragOver,
  onDrop,
  onDragEnter,
  onDragLeave,
  dropActive,
  depth = 0,
  indentPx,
  disabled,
  draggable,
  onDragStart,
  onKeyDown,
  iconColor,
  customIconUrl,
  title,
  disclosure,
  tagPath,
  navFolderId,
  navFolderKind,
  navCollectionId,
  navSmartCollectionId,
  multiSelected,
  cut,
  insertEdge,
}: {
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
  label: string;
  count?: ReactNode;
  active?: boolean;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onAuxClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onDragOver?: (e: React.DragEvent<HTMLButtonElement>) => void;
  onDrop?: (e: React.DragEvent<HTMLButtonElement>) => void;
  onDragEnter?: (e: React.DragEvent<HTMLButtonElement>) => void;
  onDragLeave?: (e: React.DragEvent<HTMLButtonElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  /** REQ-DND-001/002: asset-drag hover affordance (is-drop-target class). */
  dropActive?: boolean;
  depth?: number;
  /** Anti-crush computed indentation in px (falls back to depth * 14). */
  indentPx?: number;
  disabled?: boolean;
  draggable?: boolean;
  onDragStart?: (event: React.DragEvent<HTMLButtonElement>) => void;
  iconColor?: string;
  /** Optional custom monochrome icon URL/SVG for plugin sidebar views. */
  customIconUrl?: string;
  title?: string;
  /** CU-D2: optional disclosure control rendered beside the row. */
  disclosure?: ReactNode;
  /** Serpent-vf8x: focus target for folder keyboard shortcuts. */
  tagPath?: string;
  navFolderId?: string;
  navFolderKind?: "managed" | "linked";
  /** Serpent-d7acfa: row participates in the sidebar multi-folder selection. */
  multiSelected?: boolean;
  cut?: boolean;
  /** Focus target for collection keyboard shortcuts. */
  navCollectionId?: string;
  /** Focus target for smart collection keyboard shortcuts (F2 rename). */
  navSmartCollectionId?: string;
  /** Custom-order drop insertion edge (Serpent: folder 自定义 sort). */
  insertEdge?: FolderDropEdge | null;
}) {
  // CU-D9: always expose the full label on hover; when a status title is also
  // provided (e.g. offline linked folder), append it after the name.
  const hoverTitle =
    title && title !== label ? `${label} — ${title}` : label;
  const resolvedIndent = indentPx ?? depth * 14;
  return (
    <div
      className="nav-tree-row nav-item-row"
      data-insert-edge={insertEdge ?? undefined}
      style={{ "--nav-depth-indent": `${resolvedIndent}px` } as CSSProperties}
    >
      {insertEdge ? (
        <span
          aria-hidden="true"
          className="nav-folder-insert-line"
        />
      ) : null}
      {disclosure ?? <span className="nav-disclosure-spacer" aria-hidden="true" />}
      <button
        className={`nav-row${cut ? " is-cut" : ""}${active ? " is-active" : ""}${multiSelected ? " is-multi-selected" : ""}${dropActive ? " is-drop-target" : ""}`}
        data-tag-path={tagPath}
        data-nav-folder-id={navFolderId}
        data-nav-folder-kind={navFolderKind}
        data-nav-collection-id={navCollectionId}
        data-nav-smart-collection-id={navSmartCollectionId}
        disabled={disabled}
        draggable={draggable}
        onClick={onClick}
        onAuxClick={onAuxClick}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault();
        }}
        onContextMenu={onContextMenu}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onKeyDown={onKeyDown}
        style={{ paddingLeft: 7 }}
        data-hover-tip={hoverTitle}
        type="button"
      >
        {customIconUrl ? (
          <span
            aria-hidden="true"
            className="nav-plugin-mono-icon"
            style={{
              WebkitMaskImage: `url("${customIconUrl.replace(/["\\]/g, "\\$&")}")`,
              maskImage: `url("${customIconUrl.replace(/["\\]/g, "\\$&")}")`,
            }}
          />
        ) : (
          <AppearanceGlyph
            appearance={appearance}
            color={iconColor}
            fallback={icon}
            linkedBadge={linkedBadge}
            size={15}
          />
        )}
        <span className="nav-row-label">{label}</span>
        {count !== undefined && (
          <span aria-hidden="true" className="nav-count">
            {count}
          </span>
        )}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// InlineFolderEditRow — REQ-FOLDER-007 in-tree name edit row
// ---------------------------------------------------------------------------

/**
 * The single editing surface for 新建子文件夹 / 重命名… / 侧栏「+」: a folder
 * row whose label is an input. Enter commits, Escape cancels, and blur routes
 * through the same commit resolution (valid non-empty names submit, anything
 * else cancels); typed worker failures render inline under the row and keep
 * it open for correction. While the input is focused the global shortcut
 * handlers stay inert because they all bail out on editable targets.
 */
function InlineFolderEditRow({
  depth,
  indentPx,
  state,
  onChange,
  onCommit,
  onCancel,
}: {
  depth: number;
  indentPx?: number;
  state: InlineFolderEditState;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);

  const commitOnce = useCallback(() => {
    if (committingRef.current) return;
    committingRef.current = true;
    onCommit();
    // Keep the guard through the pointerdown → blur sequence. The parent owns
    // the actual async state transition and will unmount this row when done.
    window.setTimeout(() => {
      committingRef.current = false;
    }, 0);
  }, [onCommit]);

  // Both create and rename start replacement-ready, matching native file
  // manager behavior for directory names.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [state.kind]);

  // A blank area is not focusable, so Chromium does not always blur the input
  // when the user clicks there. Commit on the same outside interaction that
  // would normally cause blur, keeping Enter/Escape as the explicit keyboard
  // alternatives.
  useEffect(() => {
    const handleOutsidePointer = (event: PointerEvent) => {
      const input = inputRef.current;
      if (input && !input.contains(event.target as Node | null)) commitOnce();
    };
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    return () =>
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
  }, [commitOnce]);

  return (
    <div
      className="nav-tree-row"
      style={{ "--nav-depth-indent": `${indentPx ?? depth * 14}px` } as CSSProperties}
    >
      <span className="nav-disclosure-spacer" aria-hidden="true" />
      <div className="nav-inline-edit" style={{ paddingLeft: 7 }}>
      <Icon name="folder" size={15} />
      <input
        aria-invalid={state.error ? true : undefined}
        aria-label={
          state.kind === "create"
            ? t("nav.newFolderName")
            : t("nav.folderRename")
        }
        className="text-field"
        maxLength={80}
        onBlur={(event) => {
          if (shouldHoldDismissForIme({ focusEvent: event })) return;
          commitOnce();
        }}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeKeyboardEvent(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commitOnce();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        onMouseDown={beginInlineRenameTextSelection}
        ref={inputRef}
        value={state.value}
      />
      {state.error ? (
        <p className="nav-inline-edit-error" role="alert">
          {state.error}
        </p>
      ) : null}
      </div>
    </div>
  );
}

/** The collection equivalent of the folder in-tree create row. */
function InlineCollectionEditRow({
  depth,
  indentPx,
  value,
  ariaLabel,
  placeholder,
  onChange,
  onCommit,
  onCancel,
}: {
  depth: number;
  indentPx?: number;
  value: string;
  ariaLabel?: string;
  placeholder?: string;
  onChange: (value: string) => void;
  onCommit: () => void | Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);
  const blurCommitTimerRef = useRef<number | null>(null);

  const cancelScheduledBlurCommit = useCallback(() => {
    if (blurCommitTimerRef.current === null) return;
    window.clearTimeout(blurCommitTimerRef.current);
    blurCommitTimerRef.current = null;
  }, []);

  const commitOnce = useCallback(() => {
    cancelScheduledBlurCommit();
    if (committingRef.current) return;
    committingRef.current = true;
    void Promise.resolve(onCommit()).finally(() => {
      committingRef.current = false;
    });
  }, [cancelScheduledBlurCommit, onCommit]);

  // Layout focus handles the initial mount before paint; the frame retry
  // covers a menu teardown that briefly reclaims focus. Both creation and
  // rename are replacement-ready, matching the folder editor.
  useLayoutEffect(() => {
    const focusInput = () => {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      input.select();
    };
    focusInput();
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement !== inputRef.current) focusInput();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    return () => {
      if (blurCommitTimerRef.current !== null) {
        window.clearTimeout(blurCommitTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handleOutsidePointer = (event: PointerEvent) => {
      const input = inputRef.current;
      if (input && !input.contains(event.target as Node | null)) commitOnce();
    };
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    return () =>
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
  }, [commitOnce]);

  return (
    <div
      className="nav-tree-row"
      style={{ "--nav-depth-indent": `${indentPx ?? depth * 14}px` } as CSSProperties}
    >

      <span className="nav-disclosure-spacer" aria-hidden="true" />
      <div className="nav-inline-edit" style={{ paddingLeft: 7 }}>
        <Icon name="collection" size={15} />
        <input
          aria-label={ariaLabel ?? t("nav.newCollection")}
          className="text-field"
          maxLength={255}
          onBlur={(event) => {
            if (shouldHoldDismissForIme({ focusEvent: event })) return;
            cancelScheduledBlurCommit();
            blurCommitTimerRef.current = window.setTimeout(() => {
              blurCommitTimerRef.current = null;
              if (document.activeElement !== inputRef.current) commitOnce();
            }, 0);
          }}
          onChange={(event) => onChange(event.target.value)}
          onFocus={cancelScheduledBlurCommit}
          onKeyDown={(event) => {
            if (isImeKeyboardEvent(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              commitOnce();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onCancel();
            }
          }}
          placeholder={placeholder ?? t("nav.newCollection")}
          ref={inputRef}
          value={value}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// InlineSmartCollectionEditRow — SMART-007 sidebar create row
// ---------------------------------------------------------------------------

/**
 * Name-edit row for the smart-collections section 「+」. Enter commits,
 * Escape cancels, blur routes through the same commit resolution; typed
 * failures (including missing discovery conditions) stay under the row.
 */
function InlineSmartCollectionEditRow({
  state,
  onChange,
  onCommit,
  onCancel,
}: {
  state: InlineSmartCollectionEditState;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);

  const commitOnce = useCallback(() => {
    if (committingRef.current) return;
    committingRef.current = true;
    onCommit();
    window.setTimeout(() => {
      committingRef.current = false;
    }, 0);
  }, [onCommit]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  useEffect(() => {
    const handleOutsidePointer = (event: PointerEvent) => {
      const input = inputRef.current;
      if (input && !input.contains(event.target as Node | null)) commitOnce();
    };
    document.addEventListener("pointerdown", handleOutsidePointer, true);
    return () =>
      document.removeEventListener("pointerdown", handleOutsidePointer, true);
  }, [commitOnce]);

  return (
    <div className="nav-tree-row">
      <span className="nav-disclosure-spacer" aria-hidden="true" />
      <div className="nav-inline-edit" style={{ paddingLeft: 7 }}>
      <Icon name="smart" size={15} />
      <input
        aria-invalid={state.error ? true : undefined}
        aria-label={state.kind === "rename" ? t("nav.renameSmartCollection") : t("nav.newSmartCollectionName")}
        className="text-field"
        maxLength={80}
        onBlur={(event) => {
          if (shouldHoldDismissForIme({ focusEvent: event })) return;
          commitOnce();
        }}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isImeKeyboardEvent(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commitOnce();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        ref={inputRef}
        value={state.value}
      />
      {state.error ? (
        <p className="nav-inline-edit-error" role="alert">
          {state.error}
        </p>
      ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section — local presentational wrapper
// ---------------------------------------------------------------------------

export function Section({
  tagDragHandlers,
  title,
  collapsed = false,
  onToggleCollapse,
  onTitleClick,
  onTitleAuxClick,
  onTitleContextMenu,
  titleActive = false,
  titleDisabled = false,
  action,
  actionLabel,
  toggleAction,
  toggleActive,
  toggleLabel,
  secondaryAction,
  secondaryLabel,
  secondaryActionClassName,
  onSecondaryActionMouseEnter,
  onSecondaryActionMouseLeave,
  extraAction,
  search,
  children,
}: {
  title: string;
  tagDragHandlers?: ReturnType<typeof import("./use-tag-drag").useTagDrag>;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onTitleClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTitleAuxClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTitleContextMenu?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  titleActive?: boolean;
  titleDisabled?: boolean;
  action?: () => void;
  /** Explicit primary tooltip; defaults to nav.addSection. */
  actionLabel?: string;
  toggleAction?: () => void;
  toggleActive?: boolean;
  toggleLabel?: string;
  secondaryAction?: () => void;
  secondaryLabel?: string;
  /** Overrides the secondary action button class (feature hints). */
  secondaryActionClassName?: string;
  onSecondaryActionMouseEnter?: () => void;
  onSecondaryActionMouseLeave?: () => void;
  /** Extra leading action node rendered first in the heading action group. */
  extraAction?: ReactNode;
  /** Search control sitting immediately to the right of the section title. */
  search?: {
    open: boolean;
    query: string;
    label: string;
    placeholder: string;
    onToggle: () => void;
    onQueryChange: (value: string) => void;
    onClose: () => void;
  };
  children: ReactNode;
}) {
  const t = useT();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const primaryLabel = actionLabel ?? t("nav.addSection", { title });
  const linkLabel = secondaryLabel ?? t("nav.secondaryAction", { title });
  useEffect(() => {
    if (!search?.open) return;
    searchInputRef.current?.focus();
  }, [search?.open]);

  return (
    <section {...tagDragHandlers} className={`nav-section${collapsed ? " is-collapsed" : ""}`}>
      <div className="nav-section-heading">
        <span className="nav-section-title-row">
          {onToggleCollapse && onTitleClick ? (
            <>
              <button
                aria-expanded={!collapsed}
                aria-label={title}
                className="nav-section-chevron-btn"
                onClick={onToggleCollapse}
                type="button"
              >
                <span aria-hidden="true" className={`nav-section-chevron${collapsed ? "" : " is-expanded"}`}>
                  <Icon name="chevron-right" size={11} />
                </span>
              </button>
              <button
                aria-current={titleActive ? "page" : undefined}
                className={`nav-section-title-btn${titleActive ? " is-active" : ""}`}
                disabled={titleDisabled}
                onAuxClick={onTitleAuxClick}
                onClick={onTitleClick}
                onContextMenu={onTitleContextMenu}
                type="button"
              >
                {title}
              </button>
            </>
          ) : onToggleCollapse ? (
            <button
              aria-expanded={!collapsed}
              className="nav-section-collapse-btn"
              onClick={onToggleCollapse}
              type="button"
            >
              <span aria-hidden="true" className={`nav-section-chevron${collapsed ? "" : " is-expanded"}`}>
                <Icon name="chevron-right" size={11} />
              </span>
              <span>{title}</span>
            </button>
          ) : (
            <span>{title}</span>
          )}
          {search && !collapsed ? (
            <IconActionButton
              className={search.open ? "tiny-action is-active" : "tiny-action"}
              icon="search"
              label={search.label}
              onClick={search.onToggle}
            />
          ) : null}
        </span>
        {(action || secondaryAction || toggleAction || extraAction) && (
          <span className="nav-section-actions">
            {extraAction}
            {toggleAction && (
              <IconActionButton
                icon={toggleActive ? "eye" : "eye-off"}
                label={toggleLabel ?? t("nav.showIgnored")}
                onClick={toggleAction}
              />
            )}
            {action && (
              <IconActionButton
                icon="plus"
                label={primaryLabel}
                onClick={action}
              />
            )}
            {secondaryAction && (
              <IconActionButton
                icon="link"
                label={linkLabel}
                onClick={secondaryAction}
                className={secondaryActionClassName ?? "tiny-action"}
                onMouseEnter={onSecondaryActionMouseEnter}
                onMouseLeave={onSecondaryActionMouseLeave}
              />
            )}
          </span>
        )}
      </div>
      {search && !collapsed ? (
        <div
          className={`nav-section-search-slot${search.open ? " is-open" : ""}`}
          aria-hidden={search.open ? undefined : true}
        >
          <div className="nav-section-search-clip">
            <input
              aria-label={search.label}
              className="nav-section-search"
              onChange={(event) => search.onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                if (
                  shouldHoldDismissForIme({
                    composing: event.nativeEvent.isComposing,
                    keyEvent: event,
                  })
                ) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                search.onClose();
              }}
              placeholder={search.placeholder}
              ref={searchInputRef}
              tabIndex={search.open ? 0 : -1}
              value={search.query}
            />
          </div>
        </div>
      ) : null}
      {!collapsed ? children : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// SidebarSortTrigger — shared folder/collection tree sort control
// Mirrors the browse sort panel (SortModeControl): a direction radio group
// plus a field list, so adding a new field is one array entry, never an N-way
// option explosion.
// ---------------------------------------------------------------------------

const FOLDER_SORT_ROVING_SELECTOR = `${ROVING_OPTION_SELECTOR}, [role="radio"]`;

const FOLDER_SORT_FIELDS: readonly {
  mode: FolderTreeSortMode;
  labelKey: string;
}[] = [
  { mode: "name", labelKey: "nav.sortByName" },
  { mode: "created", labelKey: "nav.sortByCreated" },
  { mode: "count", labelKey: "nav.sortByCount" },
  { mode: "custom", labelKey: "nav.sortByCustom" },
];
const COLLECTION_SORT_FIELDS = FOLDER_SORT_FIELDS.filter(
  ({ mode }) => mode !== "created",
);

const FOLDER_SORT_ORDERS: readonly FolderSortOrder[] = ["asc", "desc"];

function folderSortOrderLabel(
  order: FolderSortOrder,
  t: ReturnType<typeof useT>,
): string {
  return order === "asc" ? t("nav.sortAsc") : t("nav.sortDesc");
}

export function SidebarSortTrigger({
  mode,
  order,
  labelKey,
  fields = FOLDER_SORT_FIELDS,
  onChange,
}: {
  mode: FolderTreeSortMode;
  order: FolderSortOrder;
  labelKey: string;
  fields?: readonly {
    mode: FolderTreeSortMode;
    labelKey: string;
  }[];
  onChange: (mode: FolderTreeSortMode, order: FolderSortOrder) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [keyboardNav, setKeyboardNav] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const listId = useId();
  // "自定义" is the default order; custom ignores the asc/desc switch.
  const nonDefault = fields.some(field => field.mode === "custom")
    ? mode !== "custom" : mode !== "name" || order !== "asc";

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      // PortaledPopover is not a DOM child of the anchor, so clicks inside
      // the open list must not count as outside. Mirrors SortModeControl.
      if (event.target.closest("[data-dimension-filter-popover]")) return;
      const anchor = anchorRef.current;
      if (!anchor || anchor.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown, true);
    const raf = requestAnimationFrame(() => {
      const list = document.getElementById(listId);
      if (list instanceof HTMLDivElement) {
        focusFirstRovingItem(list, FOLDER_SORT_ROVING_SELECTOR);
      }
    });
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      cancelAnimationFrame(raf);
    };
  }, [listId, open]);

  function onListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (isImeKeyboardEvent(event.nativeEvent)) return;
    const list = event.currentTarget;
    const result = handleRovingListKeyDown({
      key: event.key,
      container: list,
      itemSelector: FOLDER_SORT_ROVING_SELECTOR,
    });
    if (!result.handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (result.action === "escape") {
      setOpen(false);
    } else {
      setKeyboardNav(true);
    }
  }

  function pickField(next: FolderTreeSortMode) {
    onChange(next, order);
    setOpen(false);
  }

  function pickOrder(next: FolderSortOrder) {
    onChange(mode, next);
    setOpen(false);
  }

  return (
    <span className="nav-section-sort" ref={anchorRef}>
      <IconActionButton
        icon={order === "asc" ? "sort-asc" : "sort-desc"}
        label={t(labelKey)}
        onClick={() => setOpen((current) => !current)}
        className={`tiny-action${open || nonDefault ? " is-active" : ""}`}
      />
      {open && (
        <PortaledPopover
          anchorRef={anchorRef}
          className={`dimension-filter-popover sort-mode-popover${keyboardNav ? " is-keyboard-navigation" : ""}`}
          id={listId}
          onKeyDown={onListKeyDown}
          onPointerMove={() => setKeyboardNav(false)}
          role="dialog"
        >
          {mode !== "custom" && (
          <div
            aria-label={t("nav.sortDirection")}
            className="sort-mode-order-group"
            role="radiogroup"
          >
            <div className="sort-mode-section-label">
              {t("nav.sortDirection")}
            </div>
            {FOLDER_SORT_ORDERS.map((nextOrder) => (
              <button
                aria-checked={order === nextOrder}
                className={`sort-mode-option sort-mode-order-option${order === nextOrder ? " is-active" : ""}`}
                key={nextOrder}
                onClick={() => pickOrder(nextOrder)}
                role="radio"
                tabIndex={-1}
                type="button"
              >
                <Icon
                  name={nextOrder === "asc" ? "sort-asc" : "sort-desc"}
                  size={14}
                />
                <span>{folderSortOrderLabel(nextOrder, t)}</span>
              </button>
            ))}
          </div>
          )}
          <div
            aria-label={t("nav.sortBy")}
            className="sort-mode-field-list"
            role="listbox"
          >
            <div className="sort-mode-section-label">{t("nav.sortBy")}</div>
            {fields.map((field) => (
              <button
                aria-selected={mode === field.mode}
                className={`sort-mode-option${mode === field.mode ? " is-active" : ""}`}
                key={field.mode}
                onClick={() => pickField(field.mode)}
                role="option"
                tabIndex={-1}
                type="button"
              >
                {t(field.labelKey)}
              </button>
            ))}
          </div>
        </PortaledPopover>
      )}
    </span>
  );
}

export type FolderTreeExpandActions = {
  collapseSubtree: (folderId: string) => void;
  expandSubtree: (folderId: string) => void;
};

// ---------------------------------------------------------------------------
// NavigationSidebar — props
// ---------------------------------------------------------------------------

export interface NavigationSidebarProps {
  // --- Library connection ---
  library: RendererLibrarySummary | null;

  // --- Navigation state ---
  assetScope: string;
  showTrash: boolean;
  showTagManagement: boolean;
  tags?: readonly import("../shared/asset-types").TagSummary[];
  onTagNewTab?: (id: string) => void;
  onTagNewWindow?: (id: string) => void;
  tagDrag?: import("./use-tag-drag").TagDragActions;
  onRenameSidebarTag?: (id: string, name: string) => Promise<boolean>;
  onDeleteSidebarTag?: (id: string) => Promise<boolean>;
  exactTag?: (id: string) => boolean;
  onBrowseTag?: (id: string) => void;
  onCreateTag?: (name: string) => Promise<boolean>;
  activePluginSidebarViewId?: string | null;
  pluginSidebarViews?: readonly Pick<
    PluginIframeViewDescriptor,
    "id" | "pluginId" | "title" | "titleLocales" | "icon" | "pendingCount"
  >[];
  /** Optional map of pluginId -> active/pending job count for sidebar badges. */
  pluginPendingCounts?: ReadonlyMap<string, number>;
  /** Unified F2 inline rename trigger for smart collections. */
  onRenameSmartCollection?: (collectionId: string, name: string) => void;
  /** Batch delete multi-selected collections from the sidebar. */
  onBatchDeleteCollections?: (collectionIds: string[]) => void;
  activeTagId: string | null;
  activeCollectionId: string | null;
  activeSmartCollectionId: string | null;
  showIgnoredItems: boolean;
  showMissingLinkedFiles?: boolean;
  onToggleShowIgnoredItems: () => void;
  revealTarget?: {
    kind: "folder" | "collection";
    id: string;
    requestId: number;
  } | null;

  // --- Data ---
  cutFolderIds?: ReadonlySet<string>;
  allAssetCount: number;
  /** Assets stored directly under the library root (distinct from all assets). */
  rootAssetCount: number;
  /**
   * Set while a discovery filter is active. Counts render as filtered/total.
   * Missing folder ids count as zero matches.
   */
  filteredFolderCounts?: {
    all: number;
    root: number;
    byFolderId: ReadonlyMap<string, number>;
  } | null;
  trashedAssetCount: number;
  folders: ManagedFolderSummary[];
  collections: CollectionSummary[];
  collectionTree: Map<string | null, CollectionSummary[]>;
  smartCollections: SmartCollectionSummary[];
  linkedFolders: LinkedFolderSummary[];
  // --- Inline input state ---
  showCollectionInput: boolean;
  collectionInputValue: string;
  newCollectionParentId: string | null;
  inlineCollectionRename: {
    collectionId: string;
    value: string;
  } | null;
  // --- Collection drag state ---
  draggedCollectionId: string | null;
  onSetDraggedCollectionId: (id: string | null) => void;

  // --- Navigation callbacks ---
  onChooseAllAssets: () => void;
  onEnterTrash: () => void;
  onTrashContextMenu?: (event: React.MouseEvent) => void;
  onEnterTagManagement: () => void;
  onChoosePluginSidebarView?: (viewId: string) => void;
  onChooseFolder: (folderId: string) => void;
  onOpenFolderInNewTab?: (folderId: string) => void;
  onOpenCollectionInNewTab?: (collectionId: string) => void;
  onOpenSmartCollectionInNewTab?: (collectionId: string) => void;
  onOpenTagManagementInNewTab?: () => void;
  onOpenTagManagementInNewWindow?: () => void;
  onChooseCollection: (collectionId: string, recursive?: boolean) => void;
  onChooseSmartCollection: (collectionId: string) => void;

  // --- External drag/drop ---
  onExternalDragOver: (event: React.DragEvent<HTMLElement>) => void;
  onExternalDrop: (
    event: React.DragEvent<HTMLElement>,
    targetFolderId: string | null | undefined,
    targetCollectionId: string | undefined,
  ) => void;
  /** Renderer-only fallback for a native drag whose custom payload was lost. */
  getManagedAssetDragIds?: () => readonly string[] | null;
  /**
   * Serpent-374266: dragged managed-folder ids from the browse canvas (sidebar
   * rows record their own). Used to decide whether a folder drop target would
   * actually change anything; the HTML5 payload cannot be read during dragover.
   */
  getManagedFolderDragIds?: () => readonly string[] | null;
  /**
   * Serpent-316493 follow-up: right-click on the folder panel's blank area,
   * i.e. on the library root.
   */
  onOpenRootFolderContextMenu?: (position: { x: number; y: number }) => void;
  folderTreeActionsRef?: MutableRefObject<FolderTreeExpandActions | null>;
  /** Resolve an Electron native file drop back to managed asset ids. */
  onResolveManagedAssetDrop?: (files: File[]) => Promise<string[]>;
  /** True only while Serpent is completing a drag it started from an asset card. */
  isInternalAssetDrag?: () => boolean;

  // --- Internal asset drag/drop (REQ-DND-001/002 + Serpent-aa3 copy mode) ---
  onAssetsDroppedOnFolder: (
    folderId: string | null,
    assetIds: string[],
    mode: DragDropMode,
  ) => void;
  onFoldersDroppedOnFolder: (
    targetFolderId: string | null,
    folderIds: string[],
    options?: { blockingUi?: boolean },
  ) => void;
  /** Confirm and move one managed folder subtree into a linked directory. */
  onManagedFolderDroppedOnLinked?: (input: {
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
    targetName: string;
  }) => void;
  /** Canvas/sidebar folder selection for folder drag (Serpent-nno6). */
  selectedFolderIds: readonly string[];
  /**
   * Serpent-d7acfa：Ctrl/⌘+点击侧栏文件夹行时切换它是否加入多选（不导航）。
   */
  onSelectFolderRange?: (ids: string[]) => void;
  onToggleFolderSelection: (folderId: string) => void;
  onAssetsDroppedOnTrash: (assetIds: string[]) => void;
  onFoldersDroppedOnTrash: (folderIds: string[]) => void;
  onAssetsDroppedOnCollection: (
    collectionId: string,
    assetIds: string[],
    mode: DragDropMode,
  ) => void;
  /** Mid-drag Option/Alt flips; used to update the drag-preview "+" badge. */
  onManagedAssetCopyModeChange?: (copyMode: boolean) => void;

  // --- Linked folder actions ---
  onImportFolderAsLinked: () => void;
  /** Serpent-b8a853: pulse the sidebar "导入链接文件夹" entry as a feature hint. */
  linkedFolderHintActive?: boolean;
  onLinkedFolderHintHover?: () => void;
  onLinkedFolderHintHoverEnd?: () => void;
  onRelinkFolder: (folderId: string) => void;
  onConvertLinkedDialog: (dialog: {
    folderId: string;
    name: string;
    targetFolderId: string;
  }) => void;

  // --- Collection input ---
  onAddCollection: (parentId: string | null) => void;
  onSetShowCollectionInput: (show: boolean) => void;
  onSetCollectionInputValue: (value: string) => void;
  onSetNewCollectionParentId: (id: string | null) => void;
  onCollectionInputCommit: () => void | Promise<void>;
  onInlineCollectionRenameChange: (value: string) => void;
  onInlineCollectionRenameCommit: () => void | Promise<void>;
  onInlineCollectionRenameCancel: () => void;
  // --- Folder creation entry (sidebar 「+」; opens the inline edit row) ---
  onAddFolder: () => void;
  /** SMART-007: open sidebar inline smart-collection name row. */
  onAddSmartCollection: () => void;

  // --- Inline folder edit (REQ-FOLDER-007) ---
  inlineFolderEdit: InlineFolderEditState | null;
  onInlineFolderEditChange: (value: string) => void;
  onInlineFolderEditCommit: (
    onCreateSuccess?: (
      folderId: string,
      parentFolderId: string | null,
    ) => void,
  ) => void;
  onInlineFolderEditCancel: () => void;

  // --- Inline smart-collection create (SMART-007) ---
  inlineSmartCollectionEdit: InlineSmartCollectionEditState | null;
  onInlineSmartCollectionEditChange: (value: string) => void;
  onInlineSmartCollectionEditCommit: () => void;
  onInlineSmartCollectionEditCancel: () => void;

  // --- Context menu ---
  onOpenContextMenu: (
    descriptor: ContextMenuDescriptor,
    position: { x: number; y: number },
  ) => void;

  // --- Collection drag/drop ---
  onNestCollection: (
    sourceId: string,
    targetId: string,
    options?: { blockingUi?: boolean },
  ) => void;
  onMoveCollectionToRoot: (
    collectionId: string,
    options?: { blockingUi?: boolean },
  ) => void;
  onImportDroppedFiles: (
    files: File[],
    targetFolderId: string | null | undefined,
    targetCollectionId: string | undefined,
    webPayload?: { html: string; uriList: string },
  ) => void;

  // --- Managed-to-linked copy ---
  onCopyManagedToLinked: (
    folder: LinkedFolderSummary,
    assetIds: string[],
  ) => void;
  // --- Multi-window cross-window asset drag & action badge ---
  processAssetDragState?: ProcessAssetDragBroadcast | null;
  onDropActionBadgeChange?: (badge: AssetDropActionBadgeState | null) => void;
}

// ---------------------------------------------------------------------------
// NavigationSidebar — component
// ---------------------------------------------------------------------------

/** Serpent-d7acfa：侧栏多选与画布选择共用同一套平台修饰键（mac ⌘ / Windows Ctrl）。 */
const SIDEBAR_SELECTION_PLATFORM = resolveSelectionPlatform(
  typeof navigator === "undefined" ? "" : navigator.userAgent,
);

function isFolderMultiSelectClick(event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
}): boolean {
  return isToggleSelectionModifier(event, SIDEBAR_SELECTION_PLATFORM);
}

function isOpenFolderInNewTabClick(event: {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey?: boolean;
}): boolean {
  return (
    (SIDEBAR_SELECTION_PLATFORM === "mac"
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey) &&
    event.shiftKey &&
    !event.altKey
  );
}

export function NavigationSidebar(props: NavigationSidebarProps) {
  const t = useT();
  const { locale } = useLocale();
  const {
    library,
    assetScope,
    showTrash,
    showTagManagement,
    activePluginSidebarViewId = null,
    pluginSidebarViews = [],
    pluginPendingCounts,
    onRenameSmartCollection,
    onBatchDeleteCollections,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
    showIgnoredItems,
    showMissingLinkedFiles = true,
    onToggleShowIgnoredItems,
    revealTarget = null,
    allAssetCount,
    rootAssetCount,
    filteredFolderCounts = null,
    trashedAssetCount,
    folders,
    collections,
    collectionTree,
    smartCollections,
    linkedFolders,
    showCollectionInput,
    collectionInputValue,
    newCollectionParentId,
    inlineCollectionRename,
    draggedCollectionId,
    onSetDraggedCollectionId,
    onChooseAllAssets,
    onEnterTrash,
    onTrashContextMenu,
    onEnterTagManagement,
    onChoosePluginSidebarView,
    onChooseFolder,
    onOpenFolderInNewTab,
    onOpenCollectionInNewTab,
    onOpenSmartCollectionInNewTab,
    onOpenTagManagementInNewTab,
    onOpenTagManagementInNewWindow,
    onChooseCollection,
    onChooseSmartCollection,
    onExternalDragOver,
    onExternalDrop,
    getManagedAssetDragIds,
    getManagedFolderDragIds,
    onOpenRootFolderContextMenu,
    folderTreeActionsRef,
    onResolveManagedAssetDrop,
    isInternalAssetDrag,
    onAssetsDroppedOnFolder,
    onFoldersDroppedOnFolder,
    onManagedFolderDroppedOnLinked,
    selectedFolderIds,
    onToggleFolderSelection,
    onAssetsDroppedOnTrash,
    onFoldersDroppedOnTrash,
    onAssetsDroppedOnCollection,
    onManagedAssetCopyModeChange,
    onImportFolderAsLinked,
    linkedFolderHintActive,
    onLinkedFolderHintHover,
    onLinkedFolderHintHoverEnd,
    onAddCollection,
    onSetShowCollectionInput,
    onSetCollectionInputValue,
    onSetNewCollectionParentId,
    onCollectionInputCommit,
    onInlineCollectionRenameChange,
    onInlineCollectionRenameCommit,
    onInlineCollectionRenameCancel,
    onAddFolder,
    onAddSmartCollection,
    inlineFolderEdit,
    onInlineFolderEditChange,
    onInlineFolderEditCommit,
    onInlineFolderEditCancel,
    inlineSmartCollectionEdit,
    onInlineSmartCollectionEditChange,
    onInlineSmartCollectionEditCommit,
    onInlineSmartCollectionEditCancel,
    onOpenContextMenu,
    onNestCollection,
    onMoveCollectionToRoot,
    onImportDroppedFiles,
    onCopyManagedToLinked,
    processAssetDragState = null,
    onDropActionBadgeChange,
  } = props;

  const browseNavFlags = {
    assetScope,
    showTrash,
    showTagManagement,
    activePluginSidebarViewId,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
  };

  // REQ-DND-001/002: which row is the current asset-drag hover target.
  // Cleared on leave/drop, and defensively on window dragend/drop so a drop
  // outside any row never leaves a stale highlight.
  const [assetDropTarget, setAssetDropTarget] = useState<string | null>(null);
  // Serpent-b29bc4: a managed-folder drag hovering the folder section's blank
  // area (indentation gutter / space below the last row) targets the root.
  const [folderListDropActive, setFolderListDropActive] = useState(false);
  // Collections use the same root-drop interaction as folders.
  const [collectionListDropActive, setCollectionListDropActive] = useState(false);
  // Serpent-374266: ids of the folder drag started from this sidebar. The HTML5
  // payload is unreadable during dragover, so the drop-target validity check
  // needs its own copy (cleared on every dragend/drop).
  const draggedFolderIdsRef = useRef<string[] | null>(null);
  const draggedLinkedReorderRef = useRef<{
    folderIds: string[];
    parentFolderId: string | null;
  } | null>(null);
  const folderDragFacts = useMemo<FolderDragFact[]>(
    () =>
      folders.map((folder) => ({
        folderId: folder.folderId,
        parentFolderId: folder.parentFolderId,
      })),
    [folders],
  );
  const managedFolderIdSet = useMemo(
    () => new Set(folders.map((folder) => folder.folderId)),
    [folders],
  );
  const [navTreePrefs, setNavTreePrefs] = useState<NavTreePreferences>(() =>
    loadNavTreePreferences(),
  );
  const navScrollRef = useRef<HTMLElement>(null);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const isNarrowSidebar = isNarrowSidebarWidth(sidebarWidth);
  const autoScrollDeltaRef = useRef(0);
  const autoScrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    const node = navScrollRef.current;
    if (!node) return;
    const pane = (node.closest(".navigation-pane") as HTMLElement | null) ?? node;
    const update = () => {
      const rectWidth = pane.getBoundingClientRect().width;
      if (rectWidth <= 0) return;
      const cs = window.getComputedStyle(pane);
      const ml = Number.parseFloat(cs.marginLeft) || 0;
      const mr = Number.parseFloat(cs.marginRight) || 0;
      const trackWidth = Math.round(rectWidth + ml + mr);
      setSidebarWidth((prev) => (prev === trackWidth ? prev : trackWidth));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  const stopAutoScroll = useCallback(() => {
    autoScrollDeltaRef.current = 0;
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const updateDragAutoScroll = useCallback((clientY: number) => {
    const scroller = navScrollRef.current;
    if (!scroller) return;
    const rect = scroller.getBoundingClientRect();
    const delta = computeDragAutoScrollDelta(
      clientY,
      rect.top,
      rect.height,
      SIDEBAR_AUTO_SCROLL_EDGE_PX,
    );
    autoScrollDeltaRef.current = delta;
    if (delta === 0) {
      stopAutoScroll();
      return;
    }
    if (autoScrollRafRef.current === null) {
      const tick = () => {
        const el = navScrollRef.current;
        if (!el || autoScrollDeltaRef.current === 0) {
          autoScrollRafRef.current = null;
          return;
        }
        el.scrollTop += autoScrollDeltaRef.current;
        autoScrollRafRef.current = requestAnimationFrame(tick);
      };
      autoScrollRafRef.current = requestAnimationFrame(tick);
    }
  }, [stopAutoScroll]);

  useEffect(() => {
    const onEnd = () => stopAutoScroll();
    window.addEventListener("dragend", onEnd);
    window.addEventListener("drop", onEnd);
    return () => {
      stopAutoScroll();
      window.removeEventListener("dragend", onEnd);
      window.removeEventListener("drop", onEnd);
    };
  }, [stopAutoScroll]);

  // Per-library collapsible section headers
  const quick = useQuickOptions();
  const sidebarSections = useSidebarSections();
  const librarySectionKey = library?.libraryId ?? null;
  const collapsedSections = useMemo(
    () => getCollapsedSectionsForLibrary(navTreePrefs, librarySectionKey),
    [navTreePrefs, librarySectionKey],
  );
  const toggleSectionCollapsed = useCallback(
    (section: SidebarSectionKey) => {
      if (!librarySectionKey) return;
      const currentlyCollapsed = collapsedSections.has(section);
      const next = withSectionCollapsedForLibrary(
        navTreePrefs,
        librarySectionKey,
        section,
        !currentlyCollapsed,
      );
      setNavTreePrefs(next);
      saveNavTreePreferences(next);
    },
    [collapsedSections, librarySectionKey, navTreePrefs],
  );

  // Multi-select state for collections (Ctrl/Cmd+Click, Shift+Click)
  const [selectedCollectionIds, setSelectedCollectionIds] = useState<string[]>([]);
  const folderAnchor = useRef<string | null>(null);
  const collectionAnchorIdRef = useRef<string | null>(null);
  useEffect(() => {
    folderAnchor.current = null;
  }, [library?.libraryId, assetScope]);
  useEffect(() => {
    collectionAnchorIdRef.current = null;
    setSelectedCollectionIds(current => current.length ? [] : current);
  }, [library?.libraryId, activeCollectionId]);
  const draggedCollectionIdsRef = useRef<string[]>([]);
  const validCollectionIds = useMemo(
    () => new Set(collections.map((c) => c.collectionId)),
    [collections],
  );
  const effectiveSelectedCollectionIds = useMemo(
    () => selectedCollectionIds.filter((id) => validCollectionIds.has(id)),
    [selectedCollectionIds, validCollectionIds],
  );
  const selectedFolderIdSet = useMemo(() => new Set(selectedFolderIds), [selectedFolderIds]);
  const selectedCollectionIdSet = useMemo(
    () => new Set(effectiveSelectedCollectionIds),
    [effectiveSelectedCollectionIds],
  );
  const handledRevealRequestRef = useRef<number | null>(null);
  const [folderSortPrefs, setFolderSortPrefs] = useState<FolderSortPreferences>(
    () => loadFolderSortPreferences(),
  );
  const [collectionSortPrefs, setCollectionSortPrefs] =
    useState<CollectionSortPreferences>(() => loadCollectionSortPreferences());
  // Serpent folder custom order: device-local, keyed by library id (the sort
  // mode itself is device-local too).
  const [folderCustomOrder, setFolderCustomOrder] = useState<
    ReadonlyMap<string, number>
  >(() => loadFolderCustomOrder(library?.libraryId));
  const loadedCustomOrderLibraryRef = useRef<string | null>(null);
  useEffect(() => {
    const libraryId = library?.libraryId ?? null;
    if (loadedCustomOrderLibraryRef.current === libraryId) return;
    loadedCustomOrderLibraryRef.current = libraryId;
    setFolderCustomOrder(loadFolderCustomOrder(libraryId));
  }, [library?.libraryId]);
  const [collectionCustomOrder, setCollectionCustomOrder] = useState<
    ReadonlyMap<string, number>
  >(() => loadCollectionCustomOrder(library?.libraryId));
  const loadedCollectionOrderLibraryRef = useRef<string | null>(null);
  useEffect(() => {
    const libraryId = library?.libraryId ?? null;
    if (loadedCollectionOrderLibraryRef.current === libraryId) return;
    loadedCollectionOrderLibraryRef.current = libraryId;
    setCollectionCustomOrder(loadCollectionCustomOrder(libraryId));
  }, [library?.libraryId]);
  const [folderSearchOpen, setFolderSearchOpen] = useState(false);
  const [folderSearchQuery, setFolderSearchQuery] = useState("");
  const [collectionSearchOpen, setCollectionSearchOpen] = useState(false);
  const [collectionSearchQuery, setCollectionSearchQuery] = useState("");
  function changeFolderSort(mode: FolderTreeSortMode, order: FolderSortOrder) {
    const next = withFolderSort(folderSortPrefs, { mode, order });
    setFolderSortPrefs(next);
    saveFolderSortPreferences(next);
  }
  function changeCollectionSort(mode: FolderTreeSortMode, order: FolderSortOrder) {
    if (mode === "created") return;
    const next = withCollectionSort(collectionSortPrefs, { mode, order });
    setCollectionSortPrefs(next);
    saveCollectionSortPreferences(next);
  }
  function toggleFolderSearch() {
    setFolderSearchOpen((open) => {
      if (open) setFolderSearchQuery("");
      return !open;
    });
  }
  function closeFolderSearch() {
    setFolderSearchOpen(false);
    setFolderSearchQuery("");
  }
  function toggleCollectionSearch() {
    setCollectionSearchOpen((open) => {
      if (open) setCollectionSearchQuery("");
      return !open;
    });
  }
  function closeCollectionSearch() {
    setCollectionSearchOpen(false);
    setCollectionSearchQuery("");
  }
  useEffect(() => {
    if (!assetDropTarget && !folderListDropActive && !collectionListDropActive) return;
    const clear = () => {
      setAssetDropTarget(null);
      setFolderListDropActive(false);
      setCollectionListDropActive(false);
    };
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, [assetDropTarget, collectionListDropActive, folderListDropActive]);

  // Serpent-374266: the folder-drag snapshot must not outlive its gesture, even
  // when the drag ends without ever highlighting a target (e.g. dropped back on
  // its own row).
  useEffect(() => {
    const clearDraggedFolders = () => {
      draggedFolderIdsRef.current = null;
      draggedLinkedReorderRef.current = null;
    };
    window.addEventListener("dragend", clearDraggedFolders);
    window.addEventListener("drop", clearDraggedFolders);
    return () => {
      window.removeEventListener("dragend", clearDraggedFolders);
      window.removeEventListener("drop", clearDraggedFolders);
    };
  }, []);

  const persistedCollapsedFolderIds = useMemo(
    () => new Set(navTreePrefs.collapsedFolderIds),
    [navTreePrefs.collapsedFolderIds],
  );
  // Creating under a collapsed parent must reveal the inline create row. Keep
  // this as derived view state: opening or cancelling an editor must not
  // mutate the user's persisted navigation preference.
  const collapsedFolderIds = useMemo(() => collapsedFolderIdsForInlineCreate(
    persistedCollapsedFolderIds,
    inlineFolderEdit,
    [...folderDragFacts, ...linkedFolders],
  ), [persistedCollapsedFolderIds, inlineFolderEdit, folderDragFacts, linkedFolders]);

  const toggleFolderCollapsed = useCallback((folderId: string) => {
    const nextIds = persistedCollapsedFolderIds.has(folderId)
      ? navTreePrefs.collapsedFolderIds.filter((id) => id !== folderId)
      : [...navTreePrefs.collapsedFolderIds, folderId];
    const next = withCollapsedFolderIds(navTreePrefs, nextIds);
    setNavTreePrefs(next);
    saveNavTreePreferences(next);
  }, [persistedCollapsedFolderIds, navTreePrefs]);

  // Spring-loaded expand: auto-expand collapsed folders after ~550ms drag hover,
  // re-collapsing them automatically if drop does not land inside them.
  const [springExpandedFolderIds, setSpringExpandedFolderIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [springExpandPendingFolderId, setSpringExpandPendingFolderId] = useState<string | null>(null);
  const [tagMgmtMenuPos, setTagMgmtMenuPos] = useState<{ x: number; y: number } | null>(null);
  const springExpandRef = useRef<ReturnType<typeof createSpringLoadedExpandController> | null>(null);
  useEffect(() => {
    const controller = createSpringLoadedExpandController({
      delayMs: SIDEBAR_FOLDER_AUTO_EXPAND_DELAY_MS,
      onPendingChange: setSpringExpandPendingFolderId,
      onExpand: (folderId) => {
        setSpringExpandedFolderIds((prev) => {
          const next = new Set(prev);
          next.add(folderId);
          return next;
        });
      },
      onCollapseMany: (folderIds) => {
        setSpringExpandedFolderIds((prev) => {
          const next = new Set(prev);
          for (const id of folderIds) next.delete(id);
          return next;
        });
      },
    });
    springExpandRef.current = controller;
    const onDragEnd = () => controller.onDragCancel();
    window.addEventListener("dragend", onDragEnd);
    window.addEventListener("drop", onDragEnd);
    return () => {
      window.removeEventListener("dragend", onDragEnd);
      window.removeEventListener("drop", onDragEnd);
      springExpandRef.current = null;
      controller.dispose();
    };
  }, []);

  const effectiveCollapsedFolderIds = useMemo(() => {
    if (springExpandedFolderIds.size === 0) return collapsedFolderIds;
    const next = new Set(collapsedFolderIds);
    for (const id of springExpandedFolderIds) next.delete(id);
    return next;
  }, [collapsedFolderIds, springExpandedFolderIds]);

  const unifiedDirectoryEntries = useMemo(() => {
    const entries = buildUnifiedDirectoryNavEntries(folders, linkedFolders);
    return showMissingLinkedFiles
      ? entries
      : hideOfflineLinkedDirectoryEntries(entries);
  }, [folders, linkedFolders, showMissingLinkedFiles]);
  const linkedFoldersById = useMemo(() => {
    const byId = new Map<string, LinkedFolderSummary>();
    for (const folder of linkedFolders) {
      // Array.find returned the first summary when duplicate IDs were present.
      if (!byId.has(folder.folderId)) byId.set(folder.folderId, folder);
    }
    return byId;
  }, [linkedFolders]);
  const sortedDirectoryEntries = useMemo(() => sortManagedTreeEntries(
    unifiedDirectoryEntries,
    folderSortPrefs.mode,
    folderSortPrefs.order,
    folderCustomOrder,
  ), [unifiedDirectoryEntries, folderSortPrefs.mode, folderSortPrefs.order, folderCustomOrder]);
  const directoryEntryById = useMemo(
    () => new Map(sortedDirectoryEntries.map((entry) => [entry.folderId, entry])),
    [sortedDirectoryEntries],
  );
  const foldersWithChildren = useMemo(
    () => managedFolderIdsWithChildren(unifiedDirectoryEntries),
    [unifiedDirectoryEntries],
  );
  const effectiveFolderParentId = useCallback(
    (entry: UnifiedDirectoryNavEntry): string | null =>
      entry.parentFolderId !== null && directoryEntryById.has(entry.parentFolderId)
        ? entry.parentFolderId
        : null,
    [directoryEntryById],
  );
  const sortedCollectionTree = useMemo(() => sortCollectionTree(
    collectionTree,
    collectionSortPrefs.mode,
    collectionSortPrefs.order,
    collectionCustomOrder,
  ), [collectionTree, collectionSortPrefs.mode, collectionSortPrefs.order, collectionCustomOrder]);

  function applyFolderSubtree(folderId: string, collapse: boolean) {
    const rootId = isLibraryRootFolderId(folderId) || folderId === "root"
      ? null
      : folderId;
    const subtree = folderIdsInSubtree(unifiedDirectoryEntries, rootId);
    const nextIds = withFolderSubtreeCollapsed(
      navTreePrefs.collapsedFolderIds,
      subtree.length > 0 || rootId === null ? subtree : [folderId],
      collapse,
    );
    const next = withCollapsedFolderIds(navTreePrefs, nextIds);
    setNavTreePrefs(next);
    saveNavTreePreferences(next);
  }

  useLayoutEffect(() => {
    if (!folderTreeActionsRef) return;
    folderTreeActionsRef.current = {
      collapseSubtree: (folderId) => applyFolderSubtree(folderId, true),
      expandSubtree: (folderId) => applyFolderSubtree(folderId, false),
    };
  });

  // Serpent-c42eb1: collection subtree collapse, mirroring folder collapse.
  const persistedCollapsedCollectionIds = useMemo(
    () => new Set(navTreePrefs.collapsedCollectionIds ?? []),
    [navTreePrefs.collapsedCollectionIds],
  );
  // Creating a sub-collection under a collapsed parent must reveal the inline
  // create row; keep this derived so opening/cancelling an editor never
  // mutates the persisted navigation preference.
  const collapsedCollectionIds = useMemo(() => {
    const next = new Set(persistedCollapsedCollectionIds);
    if (showCollectionInput && newCollectionParentId) {
      next.delete(newCollectionParentId);
    }
    return next;
  }, [persistedCollapsedCollectionIds, showCollectionInput, newCollectionParentId]);

  const toggleCollectionCollapsed = useCallback((collectionId: string) => {
    const current = navTreePrefs.collapsedCollectionIds ?? [];
    const nextIds = persistedCollapsedCollectionIds.has(collectionId)
      ? current.filter((id) => id !== collectionId)
      : [...current, collectionId];
    const next = withCollapsedCollectionIds(navTreePrefs, nextIds);
    setNavTreePrefs(next);
    saveNavTreePreferences(next);
  }, [persistedCollapsedCollectionIds, navTreePrefs]);

  useEffect(() => {
    if (!revealTarget) return;
    if (handledRevealRequestRef.current === revealTarget.requestId) return;
    const collapsed = revealTarget.kind === "folder"
      ? navTreePrefs.collapsedFolderIds
      : (navTreePrefs.collapsedCollectionIds ?? []);
    const ancestors: string[] = [];
    const seen = new Set<string>();
    if (revealTarget.kind === "folder") {
      const byId = new Map<string, { parentId: string | null }>();
      for (const folder of folders) {
        byId.set(folder.folderId, { parentId: folder.parentFolderId });
      }
      for (const folder of linkedFolders) {
        byId.set(folder.folderId, { parentId: folder.parentFolderId ?? null });
      }
      let cursor = byId.get(revealTarget.id);
      while (cursor?.parentId) {
        if (seen.has(cursor.parentId)) break;
        seen.add(cursor.parentId);
        ancestors.push(cursor.parentId);
        cursor = byId.get(cursor.parentId);
      }
    } else {
      const byId = new Map(
        collections.map((collection) => [collection.collectionId, collection]),
      );
      let cursor = byId.get(revealTarget.id);
      while (cursor?.parentId) {
        if (seen.has(cursor.parentId)) break;
        seen.add(cursor.parentId);
        ancestors.push(cursor.parentId);
        cursor = byId.get(cursor.parentId);
      }
    }
    const nextCollapsed = collapsed.filter((id) => !ancestors.includes(id));
    if (nextCollapsed.length !== collapsed.length) {
      const next = revealTarget.kind === "folder"
        ? withCollapsedFolderIds(navTreePrefs, nextCollapsed)
        : withCollapsedCollectionIds(navTreePrefs, nextCollapsed);
      const frame = window.requestAnimationFrame(() => {
        setNavTreePrefs(next);
        saveNavTreePreferences(next);
      });
      return () => window.cancelAnimationFrame(frame);
    }
    const attribute = revealTarget.kind === "folder"
      ? "data-nav-folder-id"
      : "data-nav-collection-id";
    const selector = `[${attribute}="${CSS.escape(revealTarget.id)}"]`;
    const frame = window.requestAnimationFrame(() => {
      const row = document.querySelector<HTMLButtonElement>(selector);
      if (!row) return;
      row.scrollIntoView({ block: "nearest" });
      row.focus({ preventScroll: true });
      handledRevealRequestRef.current = revealTarget.requestId;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [collections, folders, linkedFolders, navTreePrefs, revealTarget]);

  function revealCreatedFolderParent(
    _folderId: string,
    parentId: string | null,
  ) {
    if (!parentId) return;
    setNavTreePrefs((current) => {
      if (!current.collapsedFolderIds.includes(parentId)) return current;
      const next = withCollapsedFolderIds(
        current,
        current.collapsedFolderIds.filter((id) => id !== parentId),
      );
      saveNavTreePreferences(next);
      return next;
    });
  }

  function commitInlineFolderEditWithVisibleParent() {
    onInlineFolderEditCommit(revealCreatedFolderParent);
  }

  /**
   * Row wiring shared by the root row and managed folder rows: internal
   * asset drags resolve here; anything else falls through to the existing
   * external-import handlers unchanged.
   */
  const activeCrossWindowAssetDrag = Boolean(
    library &&
      processAssetDragState?.active &&
      (!processAssetDragState.libraryId ||
        processAssetDragState.libraryId === library.libraryId) &&
      (processAssetDragState.assets?.length ?? 0) > 0,
  );

  function resolveSidebarAssetDropMode(event: {
    readonly altKey: boolean;
    readonly ctrlKey?: boolean;
  }): DragDropMode {
    return resolveCrossWindowAssetDropMode(
      event,
      SIDEBAR_SELECTION_PLATFORM === "mac",
    );
  }

  function resolveCrossWindowDraggedIds(
    transfer?: DataTransfer | null,
  ): string[] | null {
    if (!activeCrossWindowAssetDrag || !processAssetDragState?.assets) {
      return null;
    }
    // Native OS file drops carry `transfer.files`; fall through to
    // `onResolveManagedAssetDrop` so external Finder/Explorer file drops after a
    // cancelled native drag are never confused with stale Serpent asset drags.
    if (
      transfer &&
      transfer.files.length > 0 &&
      !supportsManagedAssetDrag(transfer)
    ) {
      return null;
    }
    const ids = processAssetDragState.assets.map((item) => item.assetId);
    return ids.length > 0 ? ids : null;
  }

  function emitFolderDropBadge(
    event: React.DragEvent<HTMLElement>,
    folderId: string | null,
    mode: DragDropMode,
  ): boolean {
    const info = resolveFolderDisplayName(
      folderId,
      folders,
      linkedFolders,
      t("scope.rootFolder"),
    );
    if (info.offline) {
      onDropActionBadgeChange?.({
        visible: true,
        allowed: false,
        icon: "warning",
        text: t("multiWindow.dropForbiddenNonContainer"),
        clientX: event.clientX,
        clientY: event.clientY,
      });
      return false;
    }
    if (
      mode === "move" &&
      processAssetDragState?.sourceFolderId !== undefined &&
      processAssetDragState.sourceFolderId === folderId
    ) {
      onDropActionBadgeChange?.({
        visible: true,
        allowed: false,
        icon: "warning",
        text: t("multiWindow.dropForbiddenSameFolder"),
        clientX: event.clientX,
        clientY: event.clientY,
      });
      return false;
    }
    onDropActionBadgeChange?.({
      visible: true,
      allowed: true,
      icon: mode === "copy" ? "copy" : "folder",
      text:
        mode === "copy"
          ? t("multiWindow.dropCopyToFolder", { name: info.name })
          : t("multiWindow.dropMoveToFolder", { name: info.name }),
      clientX: event.clientX,
      clientY: event.clientY,
    });
    return true;
  }

  function applyManagedAssetDragOver(
    event: React.DragEvent<HTMLElement>,
  ): DragDropMode | null {
    const mode = resolveSidebarAssetDropMode(event);
    const dropEffect =
      resolveManagedDropEffect(mode, event.dataTransfer.effectAllowed) ??
      (activeCrossWindowAssetDrag ? (mode === "copy" ? "copy" : "move") : null);
    if (!dropEffect) return null;
    event.preventDefault();
    event.dataTransfer.dropEffect = dropEffect;
    onManagedAssetCopyModeChange?.(mode === "copy");
    return mode;
  }

  /**
   * Production Electron drags arrive as native `Files`; the E2E/in-window
   * fallback carries the managed-asset MIME type; cross-window drags also
   * broadcast `processAssetDragState`.
   */
  function supportsAssetDropTransfer(transfer: DataTransfer): boolean {
    return (
      activeCrossWindowAssetDrag ||
      supportsManagedAssetDrag(transfer) ||
      supportsExternalImportTransfer(transfer)
    );
  }

  /**
   * Serpent-374266: a folder drop that would not change the tree is not a
   * target — no highlight, no accept, no drop, no notice. The dragged ids come
   * from this component's own dragstart (browse folder cards report theirs via
   * `getManagedFolderDragIds`). When neither knows, fail open so drag sources
   * the sidebar cannot see keep the existing highlight behaviour.
   *
   * The payload itself cannot be read here: HTML5 puts the drag data store in
   * protected mode during dragenter/dragover, so `getData` returns "".
   */
  const currentDraggedFolderIds = useCallback((): string[] | null => {
    return (
      draggedFolderIdsRef.current ??
      (getManagedFolderDragIds ? [...(getManagedFolderDragIds() ?? [])] : null)
    );
  }, [getManagedFolderDragIds]);

  const acceptsFolderDrop = useCallback(
    (targetFolderId: string | null): boolean => {
      const draggedIds = currentDraggedFolderIds();
      if (!draggedIds || draggedIds.length === 0) return true;
      return (
        resolveFolderOntoFolderDrop({
          targetFolderId,
          draggedFolderIds: draggedIds,
          folders: folderDragFacts,
        }).kind === "move"
      );
    },
    [currentDraggedFolderIds, folderDragFacts],
  );

  /**
   * A custom-order insertion beside a row lands the dragged folders in that
   * row's parent. Validate the destination against the real folder tree so a
   * drop never creates a cycle (folder into itself / into its descendant), and
   * reject virtual linked subdirectories as managed move targets.
   */
  function acceptsFolderInsertBeside(targetFolderId: string): boolean {
    const draggedIds = currentDraggedFolderIds();
    if (!draggedIds || draggedIds.length === 0) return false;
    const target = directoryEntryById.get(targetFolderId);
    if (!target) return false;
    const targetParentId = effectiveFolderParentId(target);
    if (targetParentId !== null && !managedFolderIdSet.has(targetParentId)) {
      return false;
    }
    return canMoveFoldersToParent({
      targetParentFolderId: targetParentId,
      draggedFolderIds: draggedIds,
      folders: folderDragFacts,
    });
  }

  /**
   * Linked folders (linked roots and their virtual subdirectories) reorder
   * purely within their current sibling scope without moving files on disk.
   */
  function acceptsLinkedReorderBeside(
    targetFolderId: string,
    draggedIdsOverride?: readonly string[],
  ): boolean {
    const target = directoryEntryById.get(targetFolderId);
    if (!target) return false;
    const targetParentId = effectiveFolderParentId(target);
    const draggedIds =
      draggedIdsOverride ?? draggedLinkedReorderRef.current?.folderIds;
    if (!draggedIds || draggedIds.length === 0) return false;
    if (draggedIds.includes(targetFolderId)) return false;
    return draggedIds.every((id) => {
      const entry = directoryEntryById.get(id);
      return (
        entry?.kind === "linked" &&
        effectiveFolderParentId(entry) === targetParentId
      );
    });
  }

  function assetFolderDropHandlers(key: string, folderId: string | null) {
    return {
      dropActive: assetDropTarget === key,
      onDragEnter: (event: React.DragEvent<HTMLButtonElement>) => {
        if (supportsManagedFolderDrag(event.dataTransfer)) {
          if (acceptsFolderDrop(folderId)) setAssetDropTarget(key);
          return;
        }
        if (
          activeCrossWindowAssetDrag ||
          supportsManagedAssetDrag(event.dataTransfer) ||
          supportsExternalImportTransfer(event.dataTransfer)
        ) setAssetDropTarget(key);
      },
      onDragLeave: (event: React.DragEvent<HTMLButtonElement>) => {
        // BUG-DND-001: moving onto a row child (icon/label/count) fires
        // dragleave on the row; only a real exit clears the highlight.
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        setAssetDropTarget((current) => (current === key ? null : current));
        onDropActionBadgeChange?.(null);
      },
      onDragOver: (event: React.DragEvent<HTMLButtonElement>) => {
        if (supportsManagedFolderDrag(event.dataTransfer)) {
          // Not a valid target (own row / current parent / own descendant):
          // leave the event alone so the drop is not accepted at all.
          if (!acceptsFolderDrop(folderId)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          return;
        }
        const isInternalDrag =
          activeCrossWindowAssetDrag ||
          supportsManagedAssetDrag(event.dataTransfer) ||
          Boolean(isInternalAssetDrag?.());
        if (supportsManagedAssetDrag(event.dataTransfer) || activeCrossWindowAssetDrag) {
          const mode = resolveSidebarAssetDropMode(event);
          const allowed = emitFolderDropBadge(event, folderId, mode);
          if (!allowed) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "none";
            setAssetDropTarget(null);
            return;
          }
          setAssetDropTarget(key);
          applyManagedAssetDragOver(event);
          return;
        }
        if (supportsExternalImportTransfer(event.dataTransfer)) {
          setAssetDropTarget(key);
          if (isInternalDrag) {
            emitFolderDropBadge(event, folderId, resolveSidebarAssetDropMode(event));
          }
        }
        onExternalDragOver(event);
      },
      onDrop: (event: React.DragEvent<HTMLButtonElement>) => {
        onDropActionBadgeChange?.(null);
        const folderIds = parseManagedFolderDrag(event.dataTransfer);
        setAssetDropTarget(null);
        if (folderIds && folderIds.length > 0) {
          event.preventDefault();
          onFoldersDroppedOnFolder(folderId, folderIds);
          return;
        }
        const mode = resolveSidebarAssetDropMode(event);
        const ids =
          parseManagedAssetDrag(event.dataTransfer) ??
          (getManagedAssetDragIds
            ? [...(getManagedAssetDragIds() ?? [])]
            : null) ??
          resolveCrossWindowDraggedIds(event.dataTransfer);
        setAssetDropTarget(null);
        if (ids && ids.length > 0) {
          event.preventDefault();
          if (
            mode === "move" &&
            processAssetDragState?.sourceFolderId !== undefined &&
            processAssetDragState.sourceFolderId === folderId
          ) {
            return;
          }
          onAssetsDroppedOnFolder(folderId, ids, mode);
          return;
        }
        const files = Array.from(event.dataTransfer.files);
        const internalAssetDrag = (isInternalAssetDrag?.() ?? false) || activeCrossWindowAssetDrag;
        if (
          files.length > 0 &&
          internalAssetDrag &&
          onResolveManagedAssetDrop
        ) {
          event.preventDefault();
          event.stopPropagation();
          const payload = externalImportPayload(event.dataTransfer);
          void onResolveManagedAssetDrop(files).then((resolvedIds) => {
            if (
              shouldConsumeManagedAssetDrop(
                internalAssetDrag,
                files.length,
                resolvedIds,
              )
            ) {
              onAssetsDroppedOnFolder(folderId, resolvedIds, mode);
              return;
            }
            void onImportDroppedFiles(
              payload.files,
              folderId,
              undefined,
              payload,
            );
          });
          return;
        }
        onExternalDrop(event, folderId, undefined);
      },
    };
  }

  function handleCustomSortDragEnter(event: React.DragEvent<HTMLButtonElement>): boolean {
    if (folderSortPrefs.mode !== "custom") return false;
    return (
      supportsManagedFolderDrag(event.dataTransfer) ||
      supportsLinkedFolderReorderDrag(event.dataTransfer)
    );
  }

  function handleCustomSortDragOver(
    event: React.DragEvent<HTMLButtonElement>,
    folderId: string,
    options: { allowManagedNest: boolean; dropKey?: string },
  ): boolean {
    if (supportsLinkedFolderReorderDrag(event.dataTransfer)) {
      if (folderSortPrefs.mode === "custom") {
        const edge = acceptsLinkedReorderBeside(folderId)
          ? folderDropEdgeAt(event)
          : null;
        if (edge) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setAssetDropTarget(null);
          setFolderInsertEdge((current) =>
            current?.folderId === folderId && current.edge === edge
              ? current
              : { folderId, edge },
          );
          return true;
        }
      }
      setFolderInsertEdge((current) =>
        current?.folderId === folderId ? null : current,
      );
      return true;
    }

    if (
      folderSortPrefs.mode === "custom" &&
      supportsManagedFolderDrag(event.dataTransfer)
    ) {
      const edge = acceptsFolderInsertBeside(folderId)
        ? folderDropEdgeAt(event)
        : null;
      if (edge) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setAssetDropTarget(null);
        setFolderInsertEdge((current) =>
          current?.folderId === folderId && current.edge === edge
            ? current
            : { folderId, edge },
        );
        return true;
      }
      setFolderInsertEdge((current) =>
        current?.folderId === folderId ? null : current,
      );
      if (options.allowManagedNest && options.dropKey && acceptsFolderDrop(folderId)) {
        setAssetDropTarget(options.dropKey);
      }
      return !options.allowManagedNest;
    }

    return false;
  }

  function handleCustomSortDragLeave(
    event: React.DragEvent<HTMLButtonElement>,
    folderId: string,
  ): void {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return;
    }
    setFolderInsertEdge((current) =>
      current?.folderId === folderId ? null : current,
    );
  }

  function handleCustomSortDrop(
    event: React.DragEvent<HTMLButtonElement>,
    folderId: string,
  ): boolean {
    const linkedIds = parseLinkedFolderReorderDrag(event.dataTransfer);
    if (linkedIds !== null) {
      if (
        folderSortPrefs.mode === "custom" &&
        linkedIds.length > 0 &&
        folderInsertEdge?.folderId === folderId &&
        acceptsLinkedReorderBeside(folderId, linkedIds)
      ) {
        event.preventDefault();
        setFolderInsertEdge(null);
        setAssetDropTarget(null);
        reorderFolderBeside(folderId, folderInsertEdge.edge, linkedIds);
      } else {
        setFolderInsertEdge(null);
      }
      return true;
    }

    const folderIds = parseManagedFolderDrag(event.dataTransfer);
    if (
      folderSortPrefs.mode === "custom" &&
      folderIds !== null &&
      folderIds.length > 0 &&
      folderInsertEdge?.folderId === folderId &&
      acceptsFolderInsertBeside(folderId)
    ) {
      event.preventDefault();
      setFolderInsertEdge(null);
      setAssetDropTarget(null);
      reorderFolderBeside(folderId, folderInsertEdge.edge, folderIds);
      return true;
    }
    return false;
  }

  /**
   * Custom-order drop layer: in "自定义" mode the top/bottom 30% of a folder
   * row inserts before/after while the middle keeps the existing
   * move-into-folder behaviour. The insertion line is rendered from
   * `folderInsertEdge`.
   */
  function folderRowDropHandlers(key: string, folderId: string | null) {
    const base = assetFolderDropHandlers(key, folderId);
    if (folderId === null) return base;
    return {
      ...base,
      onDragEnter: (event: React.DragEvent<HTMLButtonElement>) => {
        if (handleCustomSortDragEnter(event)) {
          // The row's top/bottom bands insert beside it; dragOver decides
          // whether this is an insertion or a move-into-folder.
          return;
        }
        base.onDragEnter?.(event);
      },
      onDragOver: (event: React.DragEvent<HTMLButtonElement>) => {
        springExpandRef.current?.onDragOverFolder(
          folderId,
          effectiveCollapsedFolderIds.has(folderId),
          foldersWithChildren.has(folderId),
        );
        if (
          handleCustomSortDragOver(event, folderId, {
            allowManagedNest: true,
            dropKey: key,
          })
        ) {
          return;
        }
        base.onDragOver?.(event);
      },
      onDragLeave: (event: React.DragEvent<HTMLButtonElement>) => {
        springExpandRef.current?.onDragLeaveFolder(folderId);
        base.onDragLeave?.(event);
        handleCustomSortDragLeave(event, folderId);
      },
      onDrop: (event: React.DragEvent<HTMLButtonElement>) => {
        // Compute ancestors of drop target so spring-expanded path stays open.
        const ancestors = new Set<string>();
        let cursor = folderDragFacts.find((f) => f.folderId === folderId)?.parentFolderId ?? null;
        while (cursor) {
          ancestors.add(cursor);
          cursor = folderDragFacts.find((f) => f.folderId === cursor)?.parentFolderId ?? null;
        }
        springExpandRef.current?.onDrop(folderId, ancestors);
        if (handleCustomSortDrop(event, folderId)) {
          return;
        }
        setFolderInsertEdge(null);
        base.onDrop?.(event);
      },
    };
  }

  /**
   * Serpent-6e3b10 / Serpent-b29bc4: the blank area **of the folder section** —
   * the indentation gutter left of the rows and the empty strip below the last
   * row — is a real target. Clicking it returns to the library root; dropping
   * dragged managed folders on it moves them to the root.
   *
   * Scope is the folder list only (2026-09-12 user clarification on a marked-up
   * screenshot): the collections / smart-collections sections below are not
   * blank space, and neither is the rest of the pane. A first version used the
   * whole `.navigation-scroll` and the band under the tree — which is what the
   * user actually aims at — was covered by the next section's heading and its
   * "尚无合集" paragraph, so the click was swallowed.
   *
   * "Blank" means the event does not land on a row or a control. Rows and
   * controls stay foreground so their own handlers keep working untouched, and
   * the indentation gutter counts as blank because it belongs to no row.
   */
  const NAV_FOREGROUND_SELECTOR = [
    ".nav-row",
    ".nav-disclosure",
    ".nav-inline-edit",
    "button",
    "input",
    "textarea",
    "select",
    "label",
    "a[href]",
    "[role]",
    "[tabindex]",
    "[contenteditable='true']",
  ].join(", ");

  function isFolderListBlankTarget(event: {
    target: EventTarget | null;
    currentTarget: EventTarget | null;
  }): boolean {
    if (event.target === event.currentTarget) return true;
    let node = event.target instanceof Element ? event.target : null;
    while (node && node !== event.currentTarget) {
      if (node.matches(NAV_FOREGROUND_SELECTOR)) return false;
      node = node.parentElement;
    }
    return true;
  }

  // An open inline editor owns the click that follows (blur commits it);
  // navigating at the same time would fight that commit.
  const inlineEditorOpen =
    inlineFolderEdit !== null ||
    inlineCollectionRename !== null ||
    inlineSmartCollectionEdit !== null ||
    showCollectionInput;

  /** Handlers for the folder section's blank area (the indentation gutter). */
  function folderListBlankHandlers() {
    return {
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        if (!library || inlineEditorOpen) return;
        if (!isFolderListBlankTarget(event)) return;
        void onChooseFolder("root");
      },
      // Serpent-316493 follow-up: the blank area *is* the library root, so its
      // context menu is the root folder menu (open in file manager, new folder,
      // import linked folder, paste, copy path).
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        if (!library) return;
        if (!isFolderListBlankTarget(event)) return;
        event.preventDefault();
        onOpenRootFolderContextMenu?.({ x: event.clientX, y: event.clientY });
      },
      onDragEnter: (event: React.DragEvent<HTMLElement>) => {
        if (!library || !supportsManagedFolderDrag(event.dataTransfer)) return;
        if (!isFolderListBlankTarget(event)) return;
        // Serpent-374266: folders already at the root would not move anywhere.
        if (!acceptsFolderDrop(null)) return;
        setFolderListDropActive(true);
      },
      onDragOver: (event: React.DragEvent<HTMLElement>) => {
        if (!library || !supportsManagedFolderDrag(event.dataTransfer)) return;
        if (!isFolderListBlankTarget(event) || !acceptsFolderDrop(null)) {
          // A row took over under the pointer, or the drop would change
          // nothing: drop the blank-area highlight so only a real target stays
          // highlighted.
          setFolderListDropActive(false);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setFolderListDropActive(true);
      },
      onDragLeave: (event: React.DragEvent<HTMLElement>) => {
        // Moving onto a child fires dragleave here even though the area is still
        // the drop target; a real exit (or a row taking over in dragover) is
        // what clears the highlight.
        if (event.currentTarget.contains(event.relatedTarget as Node | null))
          return;
        setFolderListDropActive(false);
      },
      onDrop: (event: React.DragEvent<HTMLElement>) => {
        if (!supportsManagedFolderDrag(event.dataTransfer)) return;
        if (!isFolderListBlankTarget(event)) return;
        setFolderListDropActive(false);
        const folderIds = parseManagedFolderDrag(event.dataTransfer);
        if (!library || !folderIds || folderIds.length === 0) return;
        event.preventDefault();
        onFoldersDroppedOnFolder(null, folderIds);
      },
    };
  }

  function acceptsCollectionRootDrop(): boolean {
    if (!draggedCollectionId) return false;
    const dragged = collections.find(
      (collection) => collection.collectionId === draggedCollectionId,
    );
    return dragged?.parentId !== null && dragged !== undefined;
  }

  function isCollectionAncestor(ancestorId: string, nodeId: string): boolean {
    const byId = new Map(
      collections.map((collection) => [collection.collectionId, collection]),
    );
    const seen = new Set<string>();
    let cursor = byId.get(nodeId);
    while (cursor?.parentId) {
      if (cursor.parentId === ancestorId) return true;
      if (seen.has(cursor.parentId)) break;
      seen.add(cursor.parentId);
      cursor = byId.get(cursor.parentId);
    }
    return false;
  }

  function acceptsCollectionNestDrop(targetId: string): boolean {
    if (!draggedCollectionId || draggedCollectionId === targetId) return false;
    if (isCollectionAncestor(draggedCollectionId, targetId)) return false;
    const dragged = collections.find(
      (collection) => collection.collectionId === draggedCollectionId,
    );
    return Boolean(dragged && dragged.parentId !== targetId);
  }

  function collectionParentId(collectionId: string): string | null | undefined {
    for (const [parentId, children] of collectionTree) {
      if (children.some((collection) => collection.collectionId === collectionId)) {
        return parentId;
      }
    }
    return undefined;
  }

  /**
   * Insertion beside a collection puts the dragged collection in the hovered
   * row's parent. Reject drops that would nest a collection inside itself or
   * inside one of its descendants.
   */
  function acceptsCollectionInsertBeside(targetCollectionId: string): boolean {
    if (!draggedCollectionId || draggedCollectionId === targetCollectionId) {
      return false;
    }
    const targetParentId = collectionParentId(targetCollectionId);
    if (targetParentId === undefined) return false;
    if (targetParentId === draggedCollectionId) return false;
    if (
      targetParentId !== null &&
      isCollectionAncestor(draggedCollectionId, targetParentId)
    ) {
      return false;
    }
    return true;
  }

  function highlightCollectionNestTarget(collectionId: string): boolean {
    if (!acceptsCollectionNestDrop(collectionId)) return false;
    setAssetDropTarget(`collection:${collectionId}`);
    setCollectionListDropActive(false);
    return true;
  }

  /**
   * Collections mirror the folder section's blank-area root target. A drop
   * outside a collection row reparents the dragged collection to the root;
   * dropping onto another collection row nests it as a child.
   */
  function handleCollectionListDrop(event: React.DragEvent<HTMLElement>) {
    if (
      !isFolderListBlankTarget(event) ||
      !acceptsCollectionRootDrop() ||
      !draggedCollectionId
    ) {
      return;
    }
    event.preventDefault();
    setCollectionListDropActive(false);
    const batchIds =
      draggedCollectionIdsRef.current.length > 0
        ? draggedCollectionIdsRef.current
        : [draggedCollectionId];
    for (const sourceId of batchIds) {
      onMoveCollectionToRoot(sourceId);
    }
    draggedCollectionIdsRef.current = [];
    onSetDraggedCollectionId(null);
  }

  function collectionListBlankHandlers() {
    return {
      onDragEnter: (event: React.DragEvent<HTMLElement>) => {
        if (
          !isFolderListBlankTarget(event) ||
          !acceptsCollectionRootDrop()
        ) {
          return;
        }
        setCollectionListDropActive(true);
      },
      onDragOver: (event: React.DragEvent<HTMLElement>) => {
        if (
          !isFolderListBlankTarget(event) ||
          !acceptsCollectionRootDrop()
        ) {
          setCollectionListDropActive(false);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setCollectionListDropActive(true);
      },
      onDragLeave: (event: React.DragEvent<HTMLElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
          return;
        }
        setCollectionListDropActive(false);
      },
    };
  }

  const [folderInsertEdge, setFolderInsertEdge] = useState<{
    folderId: string;
    edge: FolderDropEdge;
  } | null>(null);
  const [collectionInsertEdge, setCollectionInsertEdge] = useState<{
    collectionId: string;
    edge: FolderDropEdge;
  } | null>(null);
  useEffect(() => {
    const clear = () => {
      setFolderInsertEdge(null);
      setCollectionInsertEdge(null);
    };
    document.addEventListener("dragend", clear);
    document.addEventListener("drop", clear);
    return () => {
      document.removeEventListener("dragend", clear);
      document.removeEventListener("drop", clear);
    };
  }, []);

  function folderDropEdgeAt(
    event: React.DragEvent<HTMLElement>,
  ): FolderDropEdge | null {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.height <= 0) return null;
    const ratio = (event.clientY - rect.top) / rect.height;
    if (ratio < 0.3) return "before";
    if (ratio > 0.7) return "after";
    return null;
  }

  /** Reorder the dragged folder beside `targetId` and persist the sequence. */
  function reorderFolderBeside(
    targetId: string,
    edge: FolderDropEdge,
    draggedIds: readonly string[],
  ): void {
    if (!library?.libraryId || draggedIds.length === 0) return;
    const target = directoryEntryById.get(targetId);
    if (!target) return;
    const targetParentId = effectiveFolderParentId(target);
    const needsMove = draggedIds.some((folderId) => {
      const entry = directoryEntryById.get(folderId);
      if (entry?.kind !== "managed") return false;
      return effectiveFolderParentId(entry) !== targetParentId;
    });
    const siblings = sortedDirectoryEntries
      .filter((entry) => effectiveFolderParentId(entry) === targetParentId)
      .map((entry) => entry.folderId);
    if (siblings.length === 0 && !needsMove) return;
    const nextSequence = insertBesideSibling(
      siblings,
      draggedIds,
      targetId,
      edge,
    );
    if (nextSequence.join("\u0000") === siblings.join("\u0000")) return;
    const next = applyFolderSiblingOrder(
      folderCustomOrder,
      targetParentId,
      nextSequence,
    );
    setFolderCustomOrder(next);
    saveFolderCustomOrder(library.libraryId, next);
    // Cross-level drop: move first, then the stored order above places it
    // beside the target as soon as the refreshed tree arrives.
    if (needsMove) {
      onFoldersDroppedOnFolder(targetParentId, [...draggedIds], {
        blockingUi: false,
      });
    }
  }

  /** Reorder a collection beside `targetId`; cross-parent drops reparent it. */
  function reorderCollectionBeside(
    targetId: string,
    edge: FolderDropEdge,
    draggedId: string,
  ): void {
    if (!library?.libraryId) return;
    if (!acceptsCollectionInsertBeside(targetId)) return;
    const targetParentId = collectionParentId(targetId);
    if (targetParentId === undefined) return;
    const draggedParentId = collectionParentId(draggedId) ?? null;
    const needsMove = draggedParentId !== targetParentId;
    // Use the visible (custom-ordered) sibling sequence so untouched rows
    // keep their relative order when the sequence is renumbered.
    const siblings = (sortedCollectionTree.get(targetParentId) ?? []).map(
      (collection) => collection.collectionId,
    );
    const nextSequence = insertBesideSibling(
      siblings,
      [draggedId],
      targetId,
      edge,
    );
    if (nextSequence.join("\u0000") === siblings.join("\u0000")) return;
    const next = applyFolderSiblingOrder(
      collectionCustomOrder,
      targetParentId,
      nextSequence,
    );
    setCollectionCustomOrder(next);
    saveCollectionCustomOrder(library.libraryId, next);
    if (needsMove) {
      if (targetParentId === null) {
        onMoveCollectionToRoot(draggedId, { blockingUi: false });
      } else {
        void onNestCollection(draggedId, targetParentId, {
          blockingUi: false,
        });
      }
    }
  }
  const folderSearchActive = folderSearchQuery.trim().length > 0;
  const directoryEntries = useMemo(() => folderSearchActive
    ? filterDirectoryEntriesByName(sortedDirectoryEntries, folderSearchQuery)
    : filterCollapsedDirectoryEntries(sortedDirectoryEntries, effectiveCollapsedFolderIds),
  [folderSearchActive, sortedDirectoryEntries, folderSearchQuery, effectiveCollapsedFolderIds]);
  const collectionSearchActive = collectionSearchQuery.trim().length > 0;
  const visibleCollectionTree = collectionSearchActive
    ? filterCollectionTreeByName(sortedCollectionTree, collectionSearchQuery)
    : sortedCollectionTree;

  function collectionRowCollapsed(collectionId: string): boolean {
    if (collectionSearchActive) return false;
    return collapsedCollectionIds.has(collectionId);
  }

  function selectFolderRange(event: React.MouseEvent, id: string) {
    if (event.shiftKey && props.onSelectFolderRange) {
      const order = directoryEntries
        .filter(item => item.kind === "managed" || item.status !== "offline")
        .map(item => item.folderId);
      const range = visibleRange(order, folderAnchor.current ?? assetScope, id);
      if (range) {
        props.onSelectFolderRange(range);
        return true;
      }
    }
    folderAnchor.current = id;
    return false;
  }

  function renderDirectoryEntries(): ReactNode {
    if (directoryEntries.length === 0 && inlineFolderEdit?.kind !== "create") {
      return (
        <p className="nav-empty">
          {folderSearchActive ? t("nav.searchEmpty") : t("nav.emptyManagedOrLinked")}
        </p>
      );
    }

    const rows: ReactNode[] = directoryEntries.map((entry) => {
      if (entry.kind === "managed") {
        // A rename session swaps the folder's own row for the edit row.
        if (
          inlineFolderEdit?.kind === "rename" &&
          inlineFolderEdit.folderId === entry.folderId
        ) {
          return (
            <InlineFolderEditRow
              depth={entry.depth}
              indentPx={computeNavRowIndentPx(entry.depth, sidebarWidth)}
              key={entry.folderId}
              onCancel={onInlineFolderEditCancel}
              onChange={onInlineFolderEditChange}
              onCommit={onInlineFolderEditCommit}
              state={inlineFolderEdit}
            />
          );
        }
        const hasChildren = foldersWithChildren.has(entry.folderId);
        const expanded = !effectiveCollapsedFolderIds.has(entry.folderId);
        return (
          <NavRow
            active={isManagedFolderNavActive(browseNavFlags, entry.folderId)}
            count={filteredFolderCounts
              ? filteredFolderCounts.byFolderId.get(entry.folderId) ?? 0
              : entry.directAssetCount}
            depth={entry.depth}
            indentPx={computeNavRowIndentPx(entry.depth, sidebarWidth)}
            disclosure={
              hasChildren ? (
                <NavTreeDisclosure
                  entityId={entry.folderId}
                  expanded={expanded}
                  label={
                    expanded
                      ? t("nav.collapseFolder", { name: entry.name })
                      : t("nav.expandFolder", { name: entry.name })
                  }
                  onToggle={toggleFolderCollapsed}
                  springExpandPending={springExpandPendingFolderId === entry.folderId}
                />
              ) : undefined
            }
            icon="folder"
            appearance={entry.appearance}
            key={entry.folderId}
            label={entry.name}
            navFolderId={entry.folderId}
            navFolderKind="managed"
            cut={props.cutFolderIds?.has(entry.folderId)}
            multiSelected={selectedFolderIdSet.has(entry.folderId)}
            insertEdge={
              folderInsertEdge?.folderId === entry.folderId
                ? folderInsertEdge.edge
                : null
            }
            onClick={(event) => {
              if (onOpenFolderInNewTab && isOpenFolderInNewTabClick(event)) {
                event.preventDefault();
                event.stopPropagation();
                onOpenFolderInNewTab(entry.folderId);
                return;
              }
              // Serpent-d7acfa：侧栏树里的文件夹也能 Ctrl/⌘ 多选，复用画布卡片的
              // 同一份选择状态与同一个批量菜单入口（普通点击仍然进文件夹）。
              if (selectFolderRange(event, entry.folderId)) return;
              if (isFolderMultiSelectClick(event)) {
                onToggleFolderSelection(entry.folderId);
                return;
              }
              void onChooseFolder(entry.folderId);
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || !onOpenFolderInNewTab) return;
              event.preventDefault();
              event.stopPropagation();
              onOpenFolderInNewTab(entry.folderId);
            }}
            draggable
            onDragStart={(event) => {
              const selectedManagedIds = resolveDraggedFolderIds(
                entry.folderId,
                selectedFolderIds,
              ).filter((id) => managedFolderIdSet.has(id));
              const ids =
                selectedManagedIds.length > 0
                  ? selectedManagedIds
                  : [entry.folderId];
              // Serpent-374266: remember the ids for drop-target validation
              // (the payload is unreadable during dragover).
              draggedFolderIdsRef.current = [...ids];
              startQuickDrag(event.dataTransfer, librarySectionKey ?? undefined, ids.map(id => ({ kind: "folder", id })));
              event.dataTransfer.setData(
                MANAGED_FOLDERS_DRAG_TYPE,
                JSON.stringify(ids),
              );
              event.dataTransfer.effectAllowed = "move";
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              // Serpent-d7acfa：右键的行属于多选时，直接开批量菜单（回收站/硬盘
              // 删除/设置图标/忽略一次作用于全部选中文件夹）。
              if (
                selectedFolderIds.length > 1 &&
                selectedFolderIdSet.has(entry.folderId)
              ) {
                onOpenContextMenu(
                  {
                    type: "multi-asset",
                    assetIds: [],
                    folderIds: [...selectedFolderIds],
                    count: selectedFolderIds.length,
                  },
                  { x: event.clientX, y: event.clientY },
                );
                return;
              }
              onOpenContextMenu(
                {
                  type: "folder",
                  folderId: entry.folderId,
                  name: entry.name,
                  locationKind: "managed",
                },
                { x: event.clientX, y: event.clientY },
              );
            }}
            {...folderRowDropHandlers(`folder:${entry.folderId}`, entry.folderId)}
          />
        );
      }

      const lf = linkedFoldersById.get(entry.folderId);
      if (!lf) return null;
      // Linked directories are physical folders with virtual ids in the
      // library index.  Keep the same inline rename affordance as managed
      // folders instead of falling back to a dialog or hiding the action.
      if (
        inlineFolderEdit?.kind === "rename" &&
        inlineFolderEdit.folderId === entry.folderId
      ) {
        return (
          <InlineFolderEditRow
            depth={entry.depth}
            key={entry.folderId}
            onCancel={onInlineFolderEditCancel}
            onChange={onInlineFolderEditChange}
            onCommit={onInlineFolderEditCommit}
            state={inlineFolderEdit}
          />
        );
      }
      const offline = entry.status === "offline";
      const linkedAffordance = linkedFolderNavAffordance(entry.status);
      const hasChildren = foldersWithChildren.has(entry.folderId);
      const expanded = !effectiveCollapsedFolderIds.has(entry.folderId);
      const linkedRootId = entry.linkedFolderId;
      const hasCustomLinkedGlyph = Boolean(entry.appearance?.glyphKind);
      return (
        <NavRow
          active={isManagedFolderNavActive(browseNavFlags, entry.folderId)}
          depth={entry.depth}
          disclosure={
            hasChildren ? (
              <NavTreeDisclosure
                entityId={entry.folderId}
                expanded={expanded}
                label={
                  expanded
                    ? t("nav.collapseFolder", { name: entry.name })
                    : t("nav.expandFolder", { name: entry.name })
                }
                onToggle={toggleFolderCollapsed}
                springExpandPending={springExpandPendingFolderId === entry.folderId}
              />
            ) : undefined
          }
          icon={hasCustomLinkedGlyph ? "folder" : linkedAffordance.icon}
          appearance={entry.appearance}
          linkedBadge={hasCustomLinkedGlyph ? (offline ? "link-off" : "link") : undefined}
          iconColor={hasCustomLinkedGlyph ? undefined : linkedAffordance.iconColor}
          key={entry.folderId}
          label={entry.name}
          navFolderId={entry.folderId}
          navFolderKind="linked"
          multiSelected={selectedFolderIdSet.has(entry.folderId)}
          insertEdge={
            folderInsertEdge?.folderId === entry.folderId
              ? folderInsertEdge.edge
              : null
          }
          draggable={quick.enabled || folderSortPrefs.mode === "custom"}
          onDragStart={(event) => {
            if (folderSortPrefs.mode !== "custom") {
              startQuickDrag(event.dataTransfer, library?.libraryId, [{ kind: "folder", id: entry.folderId }]);
              event.dataTransfer.effectAllowed = "move";
              return;
            }
            const parentId = effectiveFolderParentId(entry);
            const selectedSiblings = selectedFolderIdSet.has(entry.folderId)
              ? selectedFolderIds.filter((id) => {
                  const candidate = directoryEntryById.get(id);
                  return (
                    candidate?.kind === "linked" &&
                    effectiveFolderParentId(candidate) === parentId
                  );
                })
              : [entry.folderId];
            const ids =
              selectedSiblings.length > 0
                ? selectedSiblings
                : [entry.folderId];
            startQuickDrag(event.dataTransfer, library?.libraryId, ids.map(id => ({ kind: "folder", id })));
            draggedLinkedReorderRef.current = {
              folderIds: ids,
              parentFolderId: parentId,
            };
            event.dataTransfer.setData(
              LINKED_FOLDER_REORDER_DRAG_TYPE,
              JSON.stringify(ids),
            );
            event.dataTransfer.effectAllowed = "move";
          }}
          count={filteredFolderCounts
            ? filteredFolderCounts.byFolderId.get(entry.folderId) ?? 0
            : entry.assetCount}
          title={linkedFolderHoverDetail(
            entry.status,
            lf.absoluteRootPath,
            {
              online: t("nav.linkedFolder"),
              offline: t("nav.linkedFolderOffline"),
              pathLabel: t("nav.linkedFolderPath"),
            },
          )}
          onClick={(event) => {
            if (!offline && onOpenFolderInNewTab && isOpenFolderInNewTabClick(event)) {
              event.preventDefault();
              event.stopPropagation();
              onOpenFolderInNewTab(entry.folderId);
              return;
            }
            if (!offline && selectFolderRange(event, entry.folderId)) return;
            if (!offline && isFolderMultiSelectClick(event)) {
              onToggleFolderSelection(entry.folderId);
              return;
            }
            // Offline linked folders now enter read-only browse mode with the
            // 3-branch recovery bar (只读查看 / 重新检测 / 重新指定路径).
            void onChooseFolder(entry.folderId);
          }}
          onAuxClick={
            offline
              ? undefined
              : (event) => {
                  if (event.button !== 1 || !onOpenFolderInNewTab) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenFolderInNewTab(entry.folderId);
                }
          }
          onContextMenu={(event) => {
            event.preventDefault();
            // Serpent-d7acfa：多选中的行开批量菜单（链接根也支持外观/忽略）。
            if (
              selectedFolderIds.length > 1 &&
              selectedFolderIdSet.has(entry.folderId)
            ) {
              onOpenContextMenu(
                {
                  type: "multi-asset",
                  assetIds: [],
                  folderIds: [...selectedFolderIds],
                  count: selectedFolderIds.length,
                },
                { x: event.clientX, y: event.clientY },
              );
              return;
            }
            onOpenContextMenu(
              {
                type: "folder",
                folderId: linkedRootId,
                name: entry.name,
                locationKind: "linked",
                status: entry.status,
                linkedRelativePath:
                  entry.relativePath === "" ? undefined : entry.relativePath,
              },
              { x: event.clientX, y: event.clientY },
            );
          }}
          dropActive={assetDropTarget === `linked:${entry.folderId}`}
          onDragEnter={(event) => {
            if (supportsManagedFolderDrag(event.dataTransfer)) {
              const draggedIds = currentDraggedFolderIds();
              if (
                folderSortPrefs.mode !== "custom" &&
                onManagedFolderDroppedOnLinked &&
                entry.status === "available" &&
                draggedIds?.length === 1 &&
                managedFolderIdSet.has(draggedIds[0]!)
              ) {
                setAssetDropTarget(`linked:${entry.folderId}`);
              }
              return;
            }
            if (handleCustomSortDragEnter(event)) {
              return;
            }
            if (
              activeCrossWindowAssetDrag ||
              supportsManagedAssetDrag(event.dataTransfer) ||
              supportsExternalImportTransfer(event.dataTransfer)
            )
              setAssetDropTarget(`linked:${entry.folderId}`);
          }}
          onDragLeave={(event) => {
            springExpandRef.current?.onDragLeaveFolder(entry.folderId);
            handleCustomSortDragLeave(event, entry.folderId);
            if (event.currentTarget.contains(event.relatedTarget as Node | null))
              return;
            setAssetDropTarget((current) =>
              current === `linked:${entry.folderId}` ? null : current,
            );
            onDropActionBadgeChange?.(null);
          }}
          onDragOver={(event) => {
            springExpandRef.current?.onDragOverFolder(
              entry.folderId,
              !expanded,
              hasChildren,
            );
            if (supportsManagedFolderDrag(event.dataTransfer)) {
              const draggedIds = currentDraggedFolderIds();
              if (folderSortPrefs.mode === "custom") {
                const edge = acceptsFolderInsertBeside(entry.folderId)
                  ? folderDropEdgeAt(event)
                  : null;
                if (edge) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  setAssetDropTarget(null);
                  setFolderInsertEdge({ folderId: entry.folderId, edge });
                  return;
                }
                setFolderInsertEdge((current) =>
                  current?.folderId === entry.folderId ? null : current,
                );
              }
              if (
                onManagedFolderDroppedOnLinked &&
                entry.status === "available" &&
                draggedIds?.length === 1 &&
                managedFolderIdSet.has(draggedIds[0]!)
              ) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setAssetDropTarget(`linked:${entry.folderId}`);
              }
              return;
            }
            if (
              handleCustomSortDragOver(event, entry.folderId, {
                allowManagedNest: false,
              })
            ) {
              return;
            }
            if (
              activeCrossWindowAssetDrag ||
              event.dataTransfer.types.includes(
                "application/x-serpent-managed-assets",
              )
            ) {
              const mode = resolveSidebarAssetDropMode(event);
              const allowed = emitFolderDropBadge(event, entry.folderId, mode);
              if (!allowed) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "none";
                setAssetDropTarget(null);
                return;
              }
              setAssetDropTarget(`linked:${entry.folderId}`);
              applyManagedAssetDragOver(event);
              return;
            }
            if (supportsExternalImportTransfer(event.dataTransfer)) {
              event.preventDefault();
              setAssetDropTarget(`linked:${entry.folderId}`);
              if (isInternalAssetDrag?.()) {
                emitFolderDropBadge(
                  event,
                  entry.folderId,
                  resolveSidebarAssetDropMode(event),
                );
              }
            }
          }}
          onDrop={(event) => {
            onDropActionBadgeChange?.(null);
            if (handleCustomSortDrop(event, entry.folderId)) return;
            const managedFolderIds =
              parseManagedFolderDrag(event.dataTransfer) ??
              currentDraggedFolderIds();
            if (
              managedFolderIds?.length === 1 &&
              managedFolderIdSet.has(managedFolderIds[0]!) &&
              entry.status === "available" &&
              onManagedFolderDroppedOnLinked
            ) {
              event.preventDefault();
              setAssetDropTarget(null);
              setFolderInsertEdge(null);
              onManagedFolderDroppedOnLinked({
                folderId: managedFolderIds[0]!,
                linkedFolderId: linkedRootId,
                relativePath: entry.relativePath,
                targetName: entry.name,
              });
              return;
            }
            if (handleCustomSortDrop(event, entry.folderId)) {
              return;
            }
            setFolderInsertEdge(null);
            const ids =
              resolveInternalAssetDropIds(
                event.dataTransfer,
                getManagedAssetDragIds ? getManagedAssetDragIds() : null,
              ) ?? resolveCrossWindowDraggedIds(event.dataTransfer);
            const mode = resolveSidebarAssetDropMode(event);
            if (ids) {
              event.preventDefault();
              setAssetDropTarget(null);
              if (mode === "copy") {
                // Option 拖：复制语义，managed 源保留原位。
                // `lf` retains the virtual child relativePath.  Passing the
                // root summary here silently copied into the linked root and
                // made child folders appear to accept drops without effect.
                void onCopyManagedToLinked(lf, ids);
              } else {
                // 普通拖：与 managed 文件夹一致，走 moveAssets 的链接目标
                // 分支（复制进链接目录 + 删除 managed 源），Serpent-f6f779。
                void onAssetsDroppedOnFolder(entry.folderId, ids, "move");
              }
              return;
            }
            const files = Array.from(event.dataTransfer.files);
            const internalAssetDrag = (isInternalAssetDrag?.() ?? false) || activeCrossWindowAssetDrag;
            if (
              files.length > 0 &&
              internalAssetDrag &&
              onResolveManagedAssetDrop
            ) {
              event.preventDefault();
              setAssetDropTarget(null);
              const payload = externalImportPayload(event.dataTransfer);
              void onResolveManagedAssetDrop(files).then((resolvedIds) => {
                if (
                  shouldConsumeManagedAssetDrop(
                    internalAssetDrag,
                    files.length,
                    resolvedIds,
                  )
                ) {
                  if (mode === "copy") {
                    void onCopyManagedToLinked(lf, resolvedIds);
                  } else {
                    void onAssetsDroppedOnFolder(
                      entry.folderId,
                      resolvedIds,
                      "move",
                    );
                  }
                  return;
                }
                // A native file that is not indexed yet must be imported
                // directly into the selected linked directory.  Falling
                // through to the resolver alone made Explorer/Finder drops
                // appear to do nothing because no managed asset id existed.
                void onImportDroppedFiles(
                  payload.files,
                  lf.folderId,
                  undefined,
                  payload,
                );
              });
            } else if (files.length > 0) {
              event.preventDefault();
              setAssetDropTarget(null);
              const payload = externalImportPayload(event.dataTransfer);
              void onImportDroppedFiles(
                payload.files,
                lf.folderId,
                undefined,
                payload,
              );
            }
          }}
        />
      );
    });

    // A create session adds a pending name-edit row as the parent's first
    // child (top of the list when creating at the library root). A collapsed
    // parent is expanded only as derived view state while the editor exists;
    // its persisted preference changes only after a successful create.
    if (inlineFolderEdit?.kind === "create") {
      rows.splice(
        inlineCreateRowIndex(directoryEntries, inlineFolderEdit.parentFolderId),
        0,
        <InlineFolderEditRow
          depth={inlineFolderEditDepth(inlineFolderEdit, directoryEntries)}
          indentPx={computeNavRowIndentPx(inlineFolderEditDepth(inlineFolderEdit, directoryEntries), sidebarWidth)}
          key="inline-folder-create"
          onCancel={onInlineFolderEditCancel}
          onChange={onInlineFolderEditChange}
          onCommit={commitInlineFolderEditWithVisibleParent}
          state={inlineFolderEdit}
        />,
      );
    }
    return rows;
  }

  // Flat list of visible collection ids for Shift+Click range multi-select.
  const visibleCollectionOrder = useMemo(() => {
    const ordered: string[] = [];
    const walk = (parentId: string | null) => {
      for (const child of visibleCollectionTree.get(parentId) ?? []) {
        ordered.push(child.collectionId);
        if (!(!collectionSearchActive && collapsedCollectionIds.has(child.collectionId))) {
          walk(child.collectionId);
        }
      }
    };
    walk(null);
    return ordered;
  }, [visibleCollectionTree, collapsedCollectionIds, collectionSearchActive]);

  function handleCollectionRowClick(
    event: React.MouseEvent<HTMLButtonElement>,
    collectionId: string,
  ) {
    if (event.shiftKey) {
      const range = visibleRange(visibleCollectionOrder, collectionAnchorIdRef.current ?? activeCollectionId, collectionId);
      if (range) {
        setSelectedCollectionIds(range);
        return;
      }
    }
    if (isFolderMultiSelectClick(event)) {
      collectionAnchorIdRef.current = collectionId;
      setSelectedCollectionIds((current) => {
        const base =
          current.length === 0 && activeCollectionId && activeCollectionId !== collectionId
            ? [activeCollectionId]
            : current;
        return base.includes(collectionId)
          ? base.filter((id) => id !== collectionId)
          : [...base, collectionId];
      });
      return;
    }
    collectionAnchorIdRef.current = collectionId;
    setSelectedCollectionIds([]);
    void onChooseCollection(collectionId);
  }

  // Recursive collection node renderer
  function renderCollectionNodes(
    parentId: string | null,
    depth: number,
  ): ReactNode {
    const children = visibleCollectionTree.get(parentId) ?? [];
    const rows: ReactNode[] = [];
    if (showCollectionInput && newCollectionParentId === parentId) {
      rows.push(
        <InlineCollectionEditRow
          depth={depth}
          indentPx={computeNavRowIndentPx(depth, sidebarWidth)}
          key={`inline-collection-create-${parentId ?? "root"}`}
          onCancel={() => {
            onSetShowCollectionInput(false);
            onSetCollectionInputValue("");
            onSetNewCollectionParentId(null);
          }}
          onChange={onSetCollectionInputValue}
          onCommit={onCollectionInputCommit}
          value={collectionInputValue}
        />,
      );
    }
    rows.push(...children.map((c) => (
      <div
        className="collection-drop-target"
        data-nav-collection-id={c.collectionId}
        draggable={inlineCollectionRename?.collectionId !== c.collectionId}
        key={c.collectionId}
        onDragEnd={() => {
          draggedCollectionIdsRef.current = [];
          onSetDraggedCollectionId(null);
        }}
        onDragEnter={(event) => {
          if (supportsAssetDropTransfer(event.dataTransfer)) {
            setAssetDropTarget(`collection:${c.collectionId}`);
            return;
          }
          if (draggedCollectionId && !isFolderListBlankTarget(event)) {
            highlightCollectionNestTarget(c.collectionId);
          }
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null))
            return;
          setAssetDropTarget((current) =>
            current === `collection:${c.collectionId}` ? null : current,
          );
          onDropActionBadgeChange?.(null);
        }}
        onDragOver={(event) => {
          if (supportsManagedAssetDrag(event.dataTransfer) || activeCrossWindowAssetDrag) {
            setAssetDropTarget(`collection:${c.collectionId}`);
            onDropActionBadgeChange?.({
              visible: true,
              allowed: true,
              icon: "collection",
              text: t("multiWindow.dropAddToCollection", { name: c.name }),
              clientX: event.clientX,
              clientY: event.clientY,
            });
            applyManagedAssetDragOver(event);
            return;
          }
          if (supportsExternalImportTransfer(event.dataTransfer)) {
            setAssetDropTarget(`collection:${c.collectionId}`);
            if (isInternalAssetDrag?.()) {
              onDropActionBadgeChange?.({
                visible: true,
                allowed: true,
                icon: "collection",
                text: t("multiWindow.dropAddToCollection", { name: c.name }),
                clientX: event.clientX,
                clientY: event.clientY,
              });
            }
            onExternalDragOver(event);
            return;
          }
          if (draggedCollectionId) {
            // Gutter / blank hits belong to the list root-drop target; do not
            // claim them as a nest (Serpent-01cff7 follow-up).
            if (isFolderListBlankTarget(event)) return;
            if (!highlightCollectionNestTarget(c.collectionId)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }
        }}
        onDragStart={(event) => {
          event.stopPropagation();
          const batchIds = selectedCollectionIdSet.has(c.collectionId)
            ? [...effectiveSelectedCollectionIds]
            : [c.collectionId];
          startQuickDrag(event.dataTransfer, library?.libraryId, batchIds.map(id => ({ kind: "collection", id })));
          draggedCollectionIdsRef.current = batchIds;
          onSetDraggedCollectionId(c.collectionId);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDrop={(event) => {
          if (draggedCollectionId && isFolderListBlankTarget(event)) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onDropActionBadgeChange?.(null);
          setAssetDropTarget(null);
          const mode = resolveSidebarAssetDropMode(event);
          const assetIds =
            parseManagedAssetDrag(event.dataTransfer) ??
            (getManagedAssetDragIds
              ? [...(getManagedAssetDragIds() ?? [])]
              : null) ??
            resolveCrossWindowDraggedIds(event.dataTransfer);
          if (assetIds && assetIds.length > 0) {
            onAssetsDroppedOnCollection(
              c.collectionId,
              assetIds,
              mode,
            );
            return;
          }
          const internalAssetDrag = (isInternalAssetDrag?.() ?? false) || activeCrossWindowAssetDrag;
          if (draggedCollectionId) {
            if (!acceptsCollectionNestDrop(c.collectionId)) return;
            if (persistedCollapsedCollectionIds.has(c.collectionId)) {
              toggleCollectionCollapsed(c.collectionId);
            }
            const batchIds =
              draggedCollectionIdsRef.current.length > 0
                ? draggedCollectionIdsRef.current
                : [draggedCollectionId];
            for (const sourceId of batchIds) {
              if (sourceId !== c.collectionId && !isCollectionAncestor(sourceId, c.collectionId)) {
                void onNestCollection(sourceId, c.collectionId);
              }
            }
            draggedCollectionIdsRef.current = [];
          } else if (
            event.dataTransfer.files.length > 0 &&
            internalAssetDrag &&
            onResolveManagedAssetDrop
          ) {
            const files = Array.from(event.dataTransfer.files);
            const payload = externalImportPayload(event.dataTransfer);
            void onResolveManagedAssetDrop(files).then((resolvedIds) => {
              if (
                shouldConsumeManagedAssetDrop(
                  internalAssetDrag,
                  files.length,
                  resolvedIds,
                )
              ) {
                onAssetsDroppedOnCollection(
                  c.collectionId,
                  resolvedIds,
                  mode,
                );
                return;
              }
              void onImportDroppedFiles(
                payload.files,
                undefined,
                c.collectionId,
                payload,
              );
            });
          } else if (supportsExternalImportTransfer(event.dataTransfer)) {
            const payload = externalImportPayload(event.dataTransfer);
            void onImportDroppedFiles(
              payload.files,
              undefined,
              c.collectionId,
              payload,
            );
          }
        }}
      >
        {inlineCollectionRename?.collectionId === c.collectionId ? (
          <InlineCollectionEditRow
            ariaLabel={t("nav.renameCollection")}
            depth={depth}
            onCancel={onInlineCollectionRenameCancel}
            onChange={onInlineCollectionRenameChange}
            onCommit={onInlineCollectionRenameCommit}
            placeholder={c.name}
            value={inlineCollectionRename.value}
          />
        ) : (
          <NavRow
            disclosure={
              (visibleCollectionTree.get(c.collectionId) ?? []).length > 0 ? (
                <NavTreeDisclosure
                  entityId={c.collectionId}
                  expanded={!collectionRowCollapsed(c.collectionId)}
                  label={
                    collectionRowCollapsed(c.collectionId)
                      ? t("nav.expandCollection", { name: c.name })
                      : t("nav.collapseCollection", { name: c.name })
                  }
                  onToggle={toggleCollectionCollapsed}
                />
              ) : undefined
            }
            icon="collection"
            appearance={c.appearance}
            label={c.name}
            count={c.assetCount}
            active={activeCollectionId === c.collectionId && !activeTagId}
            depth={depth}
            indentPx={computeNavRowIndentPx(depth, sidebarWidth)}
            multiSelected={selectedCollectionIdSet.has(c.collectionId)}
            navCollectionId={c.collectionId}
            onKeyDown={(event) => {
              if (
                (event.key === "Delete" || (event.metaKey && event.key === "Backspace")) &&
                effectiveSelectedCollectionIds.length > 1 &&
                selectedCollectionIdSet.has(c.collectionId) &&
                onBatchDeleteCollections
              ) {
                event.preventDefault();
                event.stopPropagation();
                onBatchDeleteCollections([...effectiveSelectedCollectionIds]);
                setSelectedCollectionIds([]);
              }
            }}
            dropActive={assetDropTarget === `collection:${c.collectionId}`}
            insertEdge={
              collectionInsertEdge?.collectionId === c.collectionId
                ? collectionInsertEdge.edge
                : null
            }
            onDragEnter={(event) => {
              if (supportsAssetDropTransfer(event.dataTransfer)) {
                event.stopPropagation();
                setAssetDropTarget(`collection:${c.collectionId}`);
                return;
              }
              if (draggedCollectionId) {
                event.stopPropagation();
                // In custom mode the row's top/bottom bands insert beside it
                // and only the middle nests; dragOver makes that call.
                if (collectionSortPrefs.mode !== "custom") {
                  highlightCollectionNestTarget(c.collectionId);
                }
              }
            }}
            onDragLeave={(event) => {
              if (supportsAssetDropTransfer(event.dataTransfer)) {
                event.stopPropagation();
              }
              if (event.currentTarget.contains(event.relatedTarget as Node | null))
                return;
              setAssetDropTarget((current) =>
                current === `collection:${c.collectionId}` ? null : current,
              );
              setCollectionInsertEdge((current) =>
                current?.collectionId === c.collectionId ? null : current,
              );
              onDropActionBadgeChange?.(null);
            }}
            onDragOver={(event) => {
              if (supportsManagedAssetDrag(event.dataTransfer) || activeCrossWindowAssetDrag) {
                event.stopPropagation();
                setAssetDropTarget(`collection:${c.collectionId}`);
                onDropActionBadgeChange?.({
                  visible: true,
                  allowed: true,
                  icon: "collection",
                  text: t("multiWindow.dropAddToCollection", { name: c.name }),
                  clientX: event.clientX,
                  clientY: event.clientY,
                });
                applyManagedAssetDragOver(event);
              } else if (supportsExternalImportTransfer(event.dataTransfer)) {
                event.stopPropagation();
                setAssetDropTarget(`collection:${c.collectionId}`);
                if (isInternalAssetDrag?.()) {
                  onDropActionBadgeChange?.({
                    visible: true,
                    allowed: true,
                    icon: "collection",
                    text: t("multiWindow.dropAddToCollection", { name: c.name }),
                    clientX: event.clientX,
                    clientY: event.clientY,
                  });
                }
                // Native Electron asset drags arrive as Files. The child row
                // owns the event so the parent collection cannot steal the
                // highlight, therefore it must also accept the drop here.
                onExternalDragOver(event);
              } else if (draggedCollectionId) {
                // This handler only runs for the row button itself; gutter and
                // blank hits bubble to the collection list's root-drop target.
                if (collectionSortPrefs.mode === "custom") {
                  const edge = acceptsCollectionInsertBeside(c.collectionId)
                    ? folderDropEdgeAt(event)
                    : null;
                  if (edge) {
                    event.stopPropagation();
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setAssetDropTarget(null);
                    setCollectionInsertEdge((current) =>
                      current?.collectionId === c.collectionId &&
                      current.edge === edge
                        ? current
                        : { collectionId: c.collectionId, edge },
                    );
                    return;
                  }
                  setCollectionInsertEdge((current) =>
                    current?.collectionId === c.collectionId ? null : current,
                  );
                }
                if (!highlightCollectionNestTarget(c.collectionId)) return;
                event.stopPropagation();
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            }}
            onDrop={(event) => {
              if (
                draggedCollectionId &&
                collectionSortPrefs.mode === "custom" &&
                collectionInsertEdge?.collectionId === c.collectionId &&
                acceptsCollectionInsertBeside(c.collectionId)
              ) {
                event.preventDefault();
                event.stopPropagation();
                setAssetDropTarget(null);
                setCollectionInsertEdge(null);
                reorderCollectionBeside(
                  c.collectionId,
                  collectionInsertEdge.edge,
                  draggedCollectionId,
                );
                return;
              }
              setCollectionInsertEdge((current) =>
                current?.collectionId === c.collectionId ? null : current,
              );
              const assetIds =
                parseManagedAssetDrag(event.dataTransfer) ??
                resolveCrossWindowDraggedIds(event.dataTransfer);
              if (!assetIds || assetIds.length === 0) return;
              event.preventDefault();
              event.stopPropagation();
              onDropActionBadgeChange?.(null);
              setAssetDropTarget(null);
              onAssetsDroppedOnCollection(
                c.collectionId,
                assetIds,
                resolveSidebarAssetDropMode(event),
              );
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (
                effectiveSelectedCollectionIds.length > 1 &&
                selectedCollectionIdSet.has(c.collectionId) &&
                onBatchDeleteCollections
              ) {
                onBatchDeleteCollections([...effectiveSelectedCollectionIds]);
                setSelectedCollectionIds([]);
                return;
              }
              onOpenContextMenu(
                {
                  type: "organization",
                  id: c.collectionId,
                  name: c.name,
                },
                { x: e.clientX, y: e.clientY },
              );
            }}
            onClick={(event) => {
              if (onOpenCollectionInNewTab && isOpenFolderInNewTabClick(event)) {
                event.preventDefault();
                event.stopPropagation();
                onOpenCollectionInNewTab(c.collectionId);
                return;
              }
              handleCollectionRowClick(event, c.collectionId);
            }}
            onAuxClick={(event) => {
              if (event.button !== 1 || !onOpenCollectionInNewTab) return;
              event.preventDefault();
              event.stopPropagation();
              onOpenCollectionInNewTab(c.collectionId);
            }}
          />
        )}
        {!collectionRowCollapsed(c.collectionId) &&
          renderCollectionNodes(c.collectionId, depth + 1)}
      </div>
    )));
    return rows;
  }

  return (
    <PaneSurface
      className="navigation-pane"
      data-narrow={isNarrowSidebar ? "true" : undefined}
      data-ui-surface-variant="navigation"
    >
      <nav
        className="navigation-scroll"
        onDragStartCapture={(event) => {
          // A native snapshot of the entire row covers the insertion line.
          // Keep only the source glyph, below and to the right of the pointer.
          const source = event.target;
          if (!(source instanceof Element) || !source.matches(".nav-row, .collection-drop-target")) return;
          const glyph = source.querySelector(".nav-entity-glyph");
          if (glyph) event.dataTransfer.setDragImage?.(glyph, -12, -18);
        }}
        onDragOver={(event) => updateDragAutoScroll(event.clientY)}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            stopAutoScroll();
            springExpandRef.current?.onDragLeaveFolder();
            onDropActionBadgeChange?.(null);
          }
        }}
        onDrop={() => {
          stopAutoScroll();
          onDropActionBadgeChange?.(null);
        }}
        ref={navScrollRef}
      >
        <NavRow
          active={library ? isAllAssetsNavActive(browseNavFlags) : true}
          count={library
            ? (filteredFolderCounts
              ? filteredFolderCounts.all
              : allAssetCount)
            : undefined}
          disabled={!library}
          icon="grid"
          label={t("scope.allAssets")}
          onClick={() => void onChooseAllAssets()}
          {...(library
            ? assetFolderDropHandlers("root", null)
            : {
                onDragOver: onExternalDragOver,
                onDrop: (event: React.DragEvent<HTMLButtonElement>) =>
                  onExternalDrop(event, null, undefined),
            })}
        />
        <NavRow
          active={Boolean(library && isRootFolderNavActive(browseNavFlags))}
          count={library
            ? (filteredFolderCounts
              ? filteredFolderCounts.root
              : rootAssetCount)
            : undefined}
          disabled={!library}
          icon="folder"
          label={t("scope.rootFolder")}
          onClick={(event) => {
            if (onOpenFolderInNewTab && isOpenFolderInNewTabClick(event)) {
              event.preventDefault();
              event.stopPropagation();
              onOpenFolderInNewTab("root");
              return;
            }
            void onChooseFolder("root");
          }}
          onAuxClick={(event) => {
            if (event.button !== 1 || !onOpenFolderInNewTab || !library) return;
            event.preventDefault();
            event.stopPropagation();
            onOpenFolderInNewTab("root");
          }}
          // Serpent-a6c516: the root row opens the same library-root menu as the
          // folder panel's blank area.
          onContextMenu={(event) => {
            if (!library) return;
            event.preventDefault();
            onOpenRootFolderContextMenu?.({ x: event.clientX, y: event.clientY });
          }}
          {...(library
            ? assetFolderDropHandlers("root-assets", null)
            : {
                onDragOver: onExternalDragOver,
                onDrop: (event: React.DragEvent<HTMLButtonElement>) =>
                  onExternalDrop(event, null, undefined),
              })}
        />
        <NavRow
          active={Boolean(library && isTrashNavActive(browseNavFlags))}
          count={trashedAssetCount || undefined}
          disabled={!library}
          icon="trash"
          label={t("scope.trash")}
          onClick={() => void onEnterTrash()}
          onContextMenu={(event) => {
            if (!library) return;
            event.preventDefault();
            onTrashContextMenu?.(event);
          }}
          dropActive={assetDropTarget === "trash"}
          onDragEnter={(event) => {
            if (
              activeCrossWindowAssetDrag ||
              supportsManagedFolderDrag(event.dataTransfer) ||
              supportsManagedAssetDrag(event.dataTransfer) ||
              supportsExternalImportTransfer(event.dataTransfer)
            )
              setAssetDropTarget("trash");
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null))
              return;
            setAssetDropTarget((current) =>
              current === "trash" ? null : current,
            );
            onDropActionBadgeChange?.(null);
          }}
          onDragOver={(event) => {
            if (
              activeCrossWindowAssetDrag ||
              supportsManagedFolderDrag(event.dataTransfer) ||
              supportsManagedAssetDrag(event.dataTransfer)
            ) {
              const effect =
                resolveManagedDropEffect(
                  "move",
                  event.dataTransfer.effectAllowed,
                ) ?? (activeCrossWindowAssetDrag ? "move" : null);
              if (!effect) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = effect;
              setAssetDropTarget("trash");
              if (!supportsManagedFolderDrag(event.dataTransfer)) {
                onDropActionBadgeChange?.({
                  visible: true,
                  allowed: true,
                  icon: "trash",
                  text: t("multiWindow.dropMoveToTrash"),
                  clientX: event.clientX,
                  clientY: event.clientY,
                });
              }
              onManagedAssetCopyModeChange?.(false);
            } else if (supportsExternalImportTransfer(event.dataTransfer)) {
              const internalAssetDrag =
                (isInternalAssetDrag?.() ?? false) || activeCrossWindowAssetDrag;
              const effect = internalAssetDrag
                ? resolveManagedDropEffect(
                    "move",
                    event.dataTransfer.effectAllowed,
                  )
                : null;
              if (internalAssetDrag && !effect) return;
              event.preventDefault();
              if (effect) event.dataTransfer.dropEffect = effect;
              else event.dataTransfer.dropEffect = "move";
              setAssetDropTarget("trash");
              if (internalAssetDrag) {
                onDropActionBadgeChange?.({
                  visible: true,
                  allowed: true,
                  icon: "trash",
                  text: t("multiWindow.dropMoveToTrash"),
                  clientX: event.clientX,
                  clientY: event.clientY,
                });
              }
              onManagedAssetCopyModeChange?.(false);
            }
          }}
          onDrop={(event) => {
            onDropActionBadgeChange?.(null);
            const folderIds = parseManagedFolderDrag(event.dataTransfer);
            setAssetDropTarget(null);
            if (folderIds && folderIds.length > 0) {
              event.preventDefault();
              onFoldersDroppedOnTrash(folderIds);
              return;
            }
            const ids =
              parseManagedAssetDrag(event.dataTransfer) ??
              (getManagedAssetDragIds
                ? [...(getManagedAssetDragIds() ?? [])]
                : null) ??
              resolveCrossWindowDraggedIds(event.dataTransfer);
            setAssetDropTarget(null);
            if (ids && ids.length > 0) {
              event.preventDefault();
              onAssetsDroppedOnTrash(ids);
              return;
            }
            const files = Array.from(event.dataTransfer.files);
            const internalAssetDrag =
              (isInternalAssetDrag?.() ?? false) || activeCrossWindowAssetDrag;
            if (files.length > 0) {
              event.preventDefault();
              if (internalAssetDrag && onResolveManagedAssetDrop) {
                void onResolveManagedAssetDrop(files).then((resolvedIds) => {
                  if (
                    shouldConsumeManagedAssetDrop(
                      internalAssetDrag,
                      files.length,
                      resolvedIds,
                    )
                  ) {
                    onAssetsDroppedOnTrash(resolvedIds);
                  }
                });
              }
            }
          }}
        />
        <NavRow
          active={Boolean(library && isTagManagementNavActive(browseNavFlags))}
          disabled={!library}
          icon="tag"
          label={t("nav.tagManagement")}
          onClick={(event) => {
            if (onOpenTagManagementInNewTab && isOpenFolderInNewTabClick(event)) {
              event.preventDefault();
              event.stopPropagation();
              onOpenTagManagementInNewTab();
              return;
            }
            onEnterTagManagement();
          }}
          onAuxClick={(event) => {
            if (event.button !== 1 || !onOpenTagManagementInNewTab || !library) return;
            event.preventDefault();
            event.stopPropagation();
            onOpenTagManagementInNewTab();
          }}
          onContextMenu={(event) => {
            if (
              !library ||
              (!onOpenTagManagementInNewTab && !onOpenTagManagementInNewWindow)
            ) {
              return;
            }
            event.preventDefault();
            setTagMgmtMenuPos({ x: event.clientX, y: event.clientY });
          }}
        />
        {pluginSidebarViews.map((view) => {
          const rawIcon = view.icon?.trim();
          const isIconUrl = Boolean(
            rawIcon && (rawIcon.startsWith("data:") || rawIcon.startsWith("http") || rawIcon.startsWith("serpent-plugin:") || rawIcon.includes("/")),
          );
          const pendingBadge =
            view.pendingCount ??
            (view.pluginId ? pluginPendingCounts?.get(view.pluginId) : undefined);
          return (
            <NavRow
              active={Boolean(library && isPluginSidebarViewNavActive(browseNavFlags, view.id))}
              count={pendingBadge && pendingBadge > 0 ? pendingBadge : undefined}
              customIconUrl={isIconUrl ? rawIcon : undefined}
              disabled={!library}
              icon={!isIconUrl && rawIcon ? (rawIcon as IconName) : "box"}
              key={view.id}
              label={resolvePluginViewTitle(view, locale)}
              onClick={() => onChoosePluginSidebarView?.(view.id)}
            />
          );
        })}
        {library && quick.enabled && (
          <QuickAccessSection key={library.libraryId} library={library.libraryId}
            nav={props} directories={directoryEntryById} frequent={quick.frequent}
            collapsed={collapsedSections.has("quick-access")} toggle={() => toggleSectionCollapsed("quick-access")}
            Row={NavRow} Group={Section} newTabClick={isOpenFolderInNewTabClick} />
        )}
        <Section
          collapsed={collapsedSections.has("folders")}
          onToggleCollapse={() => toggleSectionCollapsed("folders")}
          title={t("nav.folders")}
          titleActive={Boolean(library && isRootFolderNavActive(browseNavFlags))}
          titleDisabled={!library}
          onTitleClick={(event) => {
            if (!library) return;
            if (onOpenFolderInNewTab && isOpenFolderInNewTabClick(event)) {
              event.preventDefault();
              event.stopPropagation();
              onOpenFolderInNewTab("root");
              return;
            }
            void onChooseFolder("root");
          }}
          onTitleAuxClick={(event) => {
            if (event.button !== 1 || !onOpenFolderInNewTab || !library) return;
            event.preventDefault();
            event.stopPropagation();
            onOpenFolderInNewTab("root");
          }}
          onTitleContextMenu={(event) => {
            if (!library) return;
            event.preventDefault();
            onOpenRootFolderContextMenu?.({ x: event.clientX, y: event.clientY });
          }}
          search={
            library
              ? {
                  open: folderSearchOpen,
                  query: folderSearchQuery,
                  label: t("nav.searchFolders"),
                  placeholder: t("nav.searchNamePlaceholder"),
                  onToggle: toggleFolderSearch,
                  onQueryChange: setFolderSearchQuery,
                  onClose: closeFolderSearch,
                }
              : undefined
          }
          action={library ? onAddFolder : undefined}
          actionLabel={t("nav.addFolder")}
          toggleAction={library ? onToggleShowIgnoredItems : undefined}
          toggleActive={showIgnoredItems}
          toggleLabel={t("nav.showIgnored")}
          secondaryAction={library ? onImportFolderAsLinked : undefined}
          secondaryLabel={t("nav.importLinkedFolder")}
          secondaryActionClassName={
            linkedFolderHintActive
              ? "tiny-action is-feature-hinting"
              : "tiny-action"
          }
          onSecondaryActionMouseEnter={onLinkedFolderHintHover}
          onSecondaryActionMouseLeave={onLinkedFolderHintHoverEnd}
          extraAction={
            library ? (
              <SidebarSortTrigger
                labelKey="nav.sortFolders"
                mode={folderSortPrefs.mode}
                order={folderSortPrefs.order}
                onChange={changeFolderSort}
              />
            ) : undefined
          }
        >
          {library ? (
            <div
              className={`nav-folder-list${folderListDropActive ? " is-root-drop-target" : ""}`}
              {...folderListBlankHandlers()}
            >
              {renderDirectoryEntries()}
            </div>
          ) : (
            <p className="nav-empty">{t("nav.openLibraryFoldersHint")}</p>
          )}
        </Section>
        <Section
          collapsed={collapsedSections.has("collections")}
          onToggleCollapse={() => toggleSectionCollapsed("collections")}
          title={t("nav.collections")}
          search={
            library
              ? {
                  open: collectionSearchOpen,
                  query: collectionSearchQuery,
                  label: t("nav.searchCollections"),
                  placeholder: t("nav.searchNamePlaceholder"),
                  onToggle: toggleCollectionSearch,
                  onQueryChange: setCollectionSearchQuery,
                  onClose: closeCollectionSearch,
                }
              : undefined
          }
          action={
            library
              ? () => onAddCollection(null)
              : undefined
          }
          extraAction={
            library ? (
              <SidebarSortTrigger
                fields={COLLECTION_SORT_FIELDS}
                labelKey="nav.sortCollections"
                mode={collectionSortPrefs.mode}
                order={collectionSortPrefs.order}
                onChange={changeCollectionSort}
              />
            ) : undefined
          }
        >
          {library ? (
            <div
              className={`nav-collection-list${collectionListDropActive ? " is-root-drop-target" : ""}`}
              {...collectionListBlankHandlers()}
              onDrop={handleCollectionListDrop}
            >
              {collections.length ? (
                collectionSearchActive &&
                (visibleCollectionTree.get(null)?.length ?? 0) === 0 &&
                !(showCollectionInput && newCollectionParentId === null) ? (
                  <p className="nav-empty">{t("nav.searchEmpty")}</p>
                ) : (
                  renderCollectionNodes(null, 0)
                )
              ) : (
                showCollectionInput && newCollectionParentId === null ? (
                  renderCollectionNodes(null, 0)
                ) : (
                  <p className="nav-empty">{t("nav.emptyCollections")}</p>
                )
              )}
            </div>
          ) : (
            <p className="nav-empty">{t("nav.openLibraryHint")}</p>
          )}
        </Section>
        {(sidebarSections.smart || inlineSmartCollectionEdit) && <Section
          action={library ? onAddSmartCollection : undefined}
          actionLabel={t("nav.addSmartCollection")}
          collapsed={collapsedSections.has("smart-collections")}
          onToggleCollapse={() => toggleSectionCollapsed("smart-collections")}
          title={t("nav.smartCollections")}
        >
          {library ? (
            <>
              {inlineSmartCollectionEdit?.kind === "create" ? (
                <InlineSmartCollectionEditRow
                  key="inline-smart-collection-create"
                  onCancel={onInlineSmartCollectionEditCancel}
                  onChange={onInlineSmartCollectionEditChange}
                  onCommit={onInlineSmartCollectionEditCommit}
                  state={inlineSmartCollectionEdit}
                />
              ) : null}
              {smartCollections.length ? (
                smartCollections.map((sc) =>
                  inlineSmartCollectionEdit?.kind === "rename" &&
                  inlineSmartCollectionEdit.collectionId === sc.collectionId ? (
                    <InlineSmartCollectionEditRow
                      key={sc.collectionId}
                      onCancel={onInlineSmartCollectionEditCancel}
                      onChange={onInlineSmartCollectionEditChange}
                      onCommit={onInlineSmartCollectionEditCommit}
                      state={inlineSmartCollectionEdit}
                    />
                  ) : (
                    <NavRow
                      active={activeSmartCollectionId === sc.collectionId}
                      count={sc.assetCount}
                      icon="smart"
                      appearance={sc.appearance}
                      key={sc.collectionId}
                      label={sc.name}
                      navSmartCollectionId={sc.collectionId}
                      draggable={quick.enabled}
                      onDragStart={event => {
                        startQuickDrag(event.dataTransfer, library?.libraryId, [{ kind: "smart", id: sc.collectionId }]);
                        event.dataTransfer.effectAllowed = "move";
                      }}
                      onClick={(event) => {
                        if (
                          onOpenSmartCollectionInNewTab &&
                          isOpenFolderInNewTabClick(event)
                        ) {
                          event.preventDefault();
                          event.stopPropagation();
                          onOpenSmartCollectionInNewTab(sc.collectionId);
                          return;
                        }
                        void onChooseSmartCollection(sc.collectionId);
                      }}
                      onAuxClick={(event) => {
                        if (event.button !== 1 || !onOpenSmartCollectionInNewTab) return;
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenSmartCollectionInNewTab(sc.collectionId);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "F2" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                          event.preventDefault();
                          event.stopPropagation();
                          onRenameSmartCollection?.(sc.collectionId, sc.name);
                        }
                      }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onOpenContextMenu(
                          {
                            type: "smart-collection",
                            id: sc.collectionId,
                            name: sc.name,
                          },
                          { x: event.clientX, y: event.clientY },
                        );
                      }}
                    />
                  ),
                )
              ) : inlineSmartCollectionEdit?.kind === "create" ? null : (
                <p className="nav-empty">{t("nav.emptySmartCollections")}</p>
              )}
            </>
          ) : (
            <p className="nav-empty">{t("nav.openLibrarySmartHint")}</p>
          )}
        </Section>}
        {sidebarSections.tags && <SidebarTags key={library?.libraryId} nav={props}
          Row={NavRow} Group={Section} Sort={SidebarSortTrigger} collapsed={collapsedSections.has("tags")}
          toggle={() => toggleSectionCollapsed("tags")} />}
      </nav>
      {tagMgmtMenuPos ? (
        <ContextMenuBackdrop onClose={() => setTagMgmtMenuPos(null)}>
          <ContextMenu
            ariaLabel={t("nav.tagManagement")}
            position={tagMgmtMenuPos}
          >
            <ContextMenuSection>
              {onOpenTagManagementInNewTab ? (
                <ContextMenuItem
                  icon={<Icon name="external-link" size={14} />}
                  label={t("command.folder.openInNewTab")}
                  onAction={() => {
                    setTagMgmtMenuPos(null);
                    onOpenTagManagementInNewTab();
                  }}
                />
              ) : null}
              {onOpenTagManagementInNewWindow ? (
                <ContextMenuItem
                  icon={<Icon name="external-link" size={14} />}
                  label={t("tagMgmt.openInNewWindow")}
                  onAction={() => {
                    setTagMgmtMenuPos(null);
                    onOpenTagManagementInNewWindow();
                  }}
                />
              ) : null}
            </ContextMenuSection>
          </ContextMenu>
        </ContextMenuBackdrop>
      ) : null}
    </PaneSurface>
  );
}
