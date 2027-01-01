import { isMacPlatform } from "./commands/command-types";
import { useTagDrag, type TagDragActions } from "./use-tag-drag";
import { useTagTree } from "./tag-tree";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";

import type { TagSummary } from "../shared/asset-types";
import {
  ContextMenu,
  ContextMenuBackdrop,
  ContextMenuItem,
  ContextMenuSection,
} from "./context-menu";
import { Icon } from "./Icons";
import { useEscapeLayer } from "./escape-layer-stack";
import { useLocale, useT } from "./i18n";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import {
  applyTagSelectionClick,
  filterTagsByQuery,
  resolveTagMenuTargetIds,
  sortTags,
  type TagSelectionState,
  type TagSortDirection,
  type TagSortKey,
} from "./tag-management-model";
import {
  DEFAULT_TAG_MANAGEMENT_VIEW_STATE,
  type TagManagementViewState,
} from "./workspace-nav-history";
import { useDialogFocusTrap } from "./use-dialog-focus-trap";
import { DialogShell } from "./ui/patterns";

export type TagManagementWorkspaceProps = {
  tagDrag?: TagDragActions;
  tags: readonly TagSummary[];
  busy: boolean;
  onCreate: (name: string) => Promise<boolean>;
  onRename: (tagId: string, name: string) => Promise<boolean>;
  onDeleteMany: (tagIds: string[]) => Promise<boolean>;
  onMerge: (tagIds: string[], name: string) => Promise<boolean>;
  /** Leave management and browse assets with this one tag. */
  onOpenTag: (tagId: string) => void;
  /** Open a new sibling workspace window directly into this tag scope. */
  onOpenTagInNewWindow?: (tagId: string) => void;
  /** Leave management and browse assets matching all/any of the tag names. */
  onSearchTags: (tagNames: string[], match: "all" | "any") => void;
  /** Initial view state restored from workspace navigation history. */
  initialViewState?: TagManagementViewState | null;
  /** Emitted whenever search query or sort order changes so history can preserve it. */
  onViewStateChange?: (state: TagManagementViewState) => void;
};

type MenuState = {
  x: number;
  y: number;
  targetIds: string[];
};

export function TagManagementWorkspace({
  tagDrag,
  tags,
  busy,
  onCreate,
  onRename,
  onDeleteMany,
  onMerge,
  onOpenTag,
  onOpenTagInNewWindow,
  onSearchTags,
  initialViewState,
  onViewStateChange,
}: TagManagementWorkspaceProps) {
  const t = useT();
  const mac = isMacPlatform(navigator.userAgent);
  const { locale } = useLocale();
  const resolvedInitial = initialViewState ?? DEFAULT_TAG_MANAGEMENT_VIEW_STATE;
  const [query, setQuery] = useState(resolvedInitial.query);
  const [sortKey, setSortKey] = useState<TagSortKey>(resolvedInitial.sortKey);
  const [sortDirection, setSortDirection] = useState<TagSortDirection>(
    resolvedInitial.sortDirection,
  );
  const onViewStateChangeRef = useRef(onViewStateChange);
  useEffect(() => {
    onViewStateChangeRef.current = onViewStateChange;
  });

  useEffect(() => {
    onViewStateChangeRef.current?.({ query, sortKey, sortDirection });
  }, [query, sortKey, sortDirection]);
  const [draftName, setDraftName] = useState("");
  const draftRevisionRef = useRef(0);
  const [selection, setSelection] = useState<TagSelectionState>({
    selectedIds: [],
    anchorId: null,
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[] | null>(
    null,
  );
  const [pendingMergeIds, setPendingMergeIds] = useState<string[] | null>(null);
  const [mergeName, setMergeName] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const mergeInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus({ preventScroll: true });
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  useEffect(() => {
    if (pendingMergeIds) mergeInputRef.current?.focus();
  }, [pendingMergeIds]);

  const tagById = useMemo(
    () => new Map(tags.map((tag) => [tag.tagId, tag])),
    [tags],
  );

  // Selection may briefly reference ids removed by delete/merge; prune them
  // derivatively instead of syncing state in an effect. Every selection
  // transition below rebases onto this pruned list, so stale ids clean
  // themselves up on the next interaction.
  const prunedSelectedIds = useMemo(
    () => selection.selectedIds.filter((id) => tagById.has(id)),
    [selection.selectedIds, tagById],
  );

  const matches = useMemo(
    () => sortTags(filterTagsByQuery(tags, query), sortKey, sortDirection),
    [tags, query, sortKey, sortDirection],
  );
  const tree = useTagTree(matches, true, undefined, !!query.trim());
  const visible = tree.values;
  const visibleOrder = useMemo(
    () => visible.map((tag) => tag.tagId),
    [visible],
  );
  const selectedIdSet = useMemo(
    () => new Set(prunedSelectedIds),
    [prunedSelectedIds],
  );

  const draggable = !!tagDrag && !renamingId && !busy;
  const drag = useTagDrag(draggable ? tagDrag : undefined,
    visible.filter(tag => selectedIdSet.has(tag.tagId)).map(tag => tag.name), tree.folded, tree.toggle);

  function handleSortClick(key: TagSortKey) {
    if (key === sortKey) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setSortKey(key);
    // Name reads naturally A→Z; count reads naturally most-used-first.
    setSortDirection(key === "count" ? "desc" : "asc");
  }

  async function submitCreate() {
    const name = draftName.trim();
    if (!name || busy) return;
    const submittedRevision = draftRevisionRef.current;
    // Clear before awaiting the IPC round trip so a user can start the next
    // tag immediately. A late completion must not erase that newer draft.
    setDraftName("");
    if (!(await onCreate(name)) && draftRevisionRef.current === submittedRevision) {
      // Preserve the failed name when the user has not started another draft.
      setDraftName(name);
    }
  }

  function beginRename(tagId: string) {
    const tag = tagById.get(tagId);
    if (!tag || busy) return;
    setRenamingId(tagId);
    setRenameValue(tag.name);
  }

  async function submitRename(tagId: string) {
    const name = renameValue.trim();
    if (!name || busy) return;
    if (await onRename(tagId, name)) {
      setRenamingId(null);
      setRenameValue("");
    }
  }

  function cancelRename() {
    setRenamingId(null);
    setRenameValue("");
  }

  function openMenu(event: MouseEvent, tagId: string) {
    event.preventDefault();
    const targetIds = resolveTagMenuTargetIds(prunedSelectedIds, tagId);
    setSelection({ selectedIds: targetIds, anchorId: tagId });
    setMenu({ x: event.clientX, y: event.clientY, targetIds });
  }

  function targetNames(ids: readonly string[]): string[] {
    return ids
      .map((id) => tagById.get(id)?.name)
      .filter((name): name is string => Boolean(name));
  }

  function requestDelete(ids: string[]) {
    if (busy || !ids.length) return;
    if (ids.every(id => tagById.get(id)?.assetCount === 0)) void onDeleteMany(ids);
    else setPendingDeleteIds(ids);
  }

  async function confirmDelete() {
    if (!pendingDeleteIds || busy) return;
    if (await onDeleteMany(pendingDeleteIds)) setPendingDeleteIds(null);
  }

  async function confirmMerge() {
    const name = mergeName.trim();
    if (!pendingMergeIds || !name || busy) return;
    if (await onMerge(pendingMergeIds, name)) {
      setPendingMergeIds(null);
      setMergeName("");
    }
  }

  const activeDialog = pendingDeleteIds !== null || pendingMergeIds !== null;
  useDialogFocusTrap(activeDialog);
  useEscapeLayer(renamingId !== null, "inline-capture", () => {
    cancelRename();
  });
  useEscapeLayer(activeDialog, "nested-dialog", () => {
    setPendingDeleteIds(null);
    setPendingMergeIds(null);
    setMergeName("");
  });

  const menuSingle = menu !== null && menu.targetIds.length === 1;
  const pendingDeleteTags =
    pendingDeleteIds?.map((id) => tagById.get(id)).filter(Boolean) ?? [];
  const pendingMergeNames = pendingMergeIds
    ? targetNames(pendingMergeIds)
    : [];
  const pendingMergeNamesText = new Intl.ListFormat(locale, {
    style: "narrow",
    type: "conjunction",
  }).format(pendingMergeNames);

  return (
    // stopPropagation keeps canvas-level handlers (marquee selection, blank
    // canvas focus steal) from intercepting management-page interactions.
    <div
      {...drag}
      className="tag-management"
      data-testid="tag-management-workspace"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || isImeKeyboardEvent(event.nativeEvent)) return;
        if (!menu && !activeDialog && !busy && prunedSelectedIds.length &&
            (event.key === "Delete" || (mac && event.metaKey && event.key === "Backspace"))) {
          event.preventDefault();
          event.stopPropagation();
          requestDelete(prunedSelectedIds);
          return;
        }
        if (event.key === "Escape" && !menu && !activeDialog) {
          setSelection({ selectedIds: [], anchorId: null });
        }
        if (
          event.key === "F2" &&
          prunedSelectedIds.length === 1 &&
          !renamingId
        ) {
          event.preventDefault();
          beginRename(prunedSelectedIds[0]!);
        }
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <header className="tag-management-header">
        <Icon name="search" size={15} />
        <input
          aria-label={t("tagMgmt.search")}
          className="text-field tag-management-search"
          disabled={busy}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("tagMgmt.searchPlaceholder")}
          type="search"
          value={query}
        />

        <div
          aria-label={t("tagMgmt.sortLabel")}
          className="tag-management-sort"
          role="group"
        >
          {(["name", "count"] as const).map((key) => (
            <button
              aria-pressed={sortKey === key}
              className={`dimension-filter-btn${sortKey === key ? " is-active" : ""}`}
              key={key}
              onClick={() => handleSortClick(key)}
              data-hover-tip={
                sortKey === key
                  ? t(
                      sortDirection === "asc"
                        ? "tagMgmt.sortAscending"
                        : "tagMgmt.sortDescending",
                    )
                  : undefined
              }
              type="button"
            >
              {t(key === "name" ? "tagMgmt.sortName" : "tagMgmt.sortCount")}
              {sortKey === key ? (
                <span aria-hidden="true" className="sort-order-glyph">
                  <Icon
                    name={sortDirection === "asc" ? "sort-asc" : "sort-desc"}
                    size={14}
                  />
                </span>
              ) : null}
            </button>
          ))}
        </div>

      </header>
      <div className="tag-management-toolbar">
        <form
          className="tag-management-create"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCreate();
          }}
        >
          <input
            aria-label={t("tagMgmt.newTagName")}
            className="text-field"
            disabled={busy}
            maxLength={80}
            onChange={(event) => {
              draftRevisionRef.current += 1;
              setDraftName(event.target.value);
            }}
            placeholder={t("tagMgmt.newTagPlaceholder")}
            type="text"
            value={draftName}
          />
          <button
            className="secondary-button"
            disabled={busy || !draftName.trim()}
            type="submit"
          >
            <Icon name="plus" size={14} /> {t("tagMgmt.create")}
          </button>
        </form>

        {prunedSelectedIds.length > 0 && (
          <div className="tag-management-selection">
            <span>
              {t("tagMgmt.selectedCount", {
                count: prunedSelectedIds.length,
              })}
            </span>
            <button
              className="secondary-button"
              onClick={() => setSelection({ selectedIds: [], anchorId: null })}
              type="button"
            >
              {t("tagMgmt.clearSelection")}
            </button>
          </div>
        )}
      </div>

      {matches.length === 0 ? (
        <p className="tag-management-empty">
          {tags.length === 0 ? t("tagMgmt.empty") : t("tagMgmt.noMatches")}
        </p>
      ) : (
        <div
          aria-label={t("tagMgmt.title")}
          aria-multiselectable="true"
          className="tag-management-grid"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setSelection({ selectedIds: [], anchorId: null });
            }
          }}
          role="listbox"
        >
          {tree.render((tag) => {
            const selected = selectedIdSet.has(tag.tagId);
            const renaming = renamingId === tag.tagId;
            return (
              <div
                draggable={draggable && !tree.rows || undefined}
                data-tag-path={draggable && !tree.rows ? tag.name : undefined}
                aria-selected={selected}
                className={`tag-management-chip${selected ? " is-selected" : ""}`}
                key={tag.tagId}
                onClick={(event) => {
                  if (renaming) return;
                  setSelection(
                    applyTagSelectionClick(
                      { ...selection, selectedIds: prunedSelectedIds },
                      tag.tagId,
                      visibleOrder,
                      {
                        toggle: event.metaKey || event.ctrlKey,
                        range: event.shiftKey,
                      },
                    ),
                  );
                }}
                onContextMenu={(event) => openMenu(event, tag.tagId)}
                onDoubleClick={() => {
                  if (!renaming) onOpenTag(tag.tagId);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !renaming) {
                    event.preventDefault();
                    onOpenTag(tag.tagId);
                  }
                }}
                role="option"
                tabIndex={0}
                data-hover-tip={t("tagMgmt.openHint")}
              >
                <Icon name="tag" size={13} />
                {renaming ? (
                  <input
                    aria-label={t("tagMgmt.rename")}
                    className="text-field tag-management-chip-rename"
                    disabled={busy}
                    maxLength={80}
                    onChange={(event) => setRenameValue(event.target.value)}
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (isImeKeyboardEvent(event)) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void submitRename(tag.tagId);
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        cancelRename();
                      }
                    }}
                    ref={renameInputRef}
                    type="text"
                    value={renameValue}
                  />
                ) : (
                  <span className="tag-management-chip-name" data-hover-tip={tag.name}>{tag.name}</span>
                )}
                <span className="tag-management-chip-count">
                  {tag.assetCount}
                </span>
              </div>
            );
          }, draggable)}
        </div>
      )}

      {menu && (
        <ContextMenuBackdrop onClose={() => setMenu(null)}>
          <ContextMenu
            ariaLabel={t("tagMgmt.menuAriaLabel", {
              count: menu.targetIds.length,
            })}
            position={{ x: menu.x, y: menu.y }}
          >
            {menuSingle ? (
              <ContextMenuSection>
                <ContextMenuItem
                  icon={<Icon name="tag" size={14} />} shortcut="Enter"
                  label={t("tagMgmt.openTag")}
                  onAction={() => {
                    setMenu(null);
                    onOpenTag(menu.targetIds[0]!);
                  }}
                />
                {onOpenTagInNewWindow ? (
                  <ContextMenuItem
                    icon={<Icon name="external-link" size={14} />}
                    label={t("tagMgmt.openInNewWindow")}
                    onAction={() => {
                      setMenu(null);
                      onOpenTagInNewWindow(menu.targetIds[0]!);
                    }}
                  />
                ) : null}
                <ContextMenuItem
                  icon={<Icon name="edit" size={14} />} shortcut="F2"
                  label={t("tagMgmt.rename")}
                  onAction={() => {
                    setMenu(null);
                    beginRename(menu.targetIds[0]!);
                  }}
                />
              </ContextMenuSection>
            ) : (
              <ContextMenuSection>
                <ContextMenuItem
                  icon={<Icon name="search" size={14} />}
                  label={t("tagMgmt.searchAll", {
                    count: menu.targetIds.length,
                  })}
                  onAction={() => {
                    setMenu(null);
                    onSearchTags(targetNames(menu.targetIds), "all");
                  }}
                />
                <ContextMenuItem
                  icon={<Icon name="search" size={14} />}
                  label={t("tagMgmt.searchAny", {
                    count: menu.targetIds.length,
                  })}
                  onAction={() => {
                    setMenu(null);
                    onSearchTags(targetNames(menu.targetIds), "any");
                  }}
                />
                <ContextMenuItem
                  icon={<Icon name="link" size={14} />}
                  label={t("tagMgmt.merge", { count: menu.targetIds.length })}
                  onAction={() => {
                    setMenu(null);
                    setMergeName("");
                    setPendingMergeIds(menu.targetIds);
                  }}
                />
              </ContextMenuSection>
            )}
            <ContextMenuSection>
              <ContextMenuItem
                danger
                icon={<Icon name="trash" size={14} />}
                shortcut={mac ? "⌘⌫" : "Delete"}
                label={
                  menuSingle
                    ? t("tagMgmt.delete")
                    : t("tagMgmt.deleteMany", {
                        count: menu.targetIds.length,
                      })
                }
                onAction={() => {
                  setMenu(null);
                  requestDelete(menu.targetIds);
                }}
              />
            </ContextMenuSection>
          </ContextMenu>
        </ContextMenuBackdrop>
      )}

      {pendingDeleteIds && (
        <div
          className="dialog-backdrop"
          role="presentation"
        >
          <DialogShell
            className="create-dialog"
            dialogId="tag-delete-dialog"
            onRequestClose={() => setPendingDeleteIds(null)}
            style={{ padding: 0 }}
            title={t("tagMgmt.delete")}
          >
            <p className="dialog-body-copy">
              {pendingDeleteIds.length === 1 && pendingDeleteTags[0]
                ? t("tagMgmt.deleteConfirm", {
                    name: pendingDeleteTags[0].name,
                    count: pendingDeleteTags[0].assetCount,
                  })
                : t("tagMgmt.deleteManyConfirm", {
                    count: pendingDeleteIds.length,
                  })}
            </p>
            <div className="dialog-actions">
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => setPendingDeleteIds(null)}
                type="button"
              >
                {t("common.cancel")}
              </button>
              <button
                className="primary-button"
                disabled={busy}
                onClick={() => void confirmDelete()}
                type="button"
              >
                {t("tagMgmt.delete")}
              </button>
            </div>
          </DialogShell>
        </div>
      )}

      {pendingMergeIds && (
        <div
          className="dialog-backdrop"
          role="presentation"
        >
          <DialogShell
            className="create-dialog"
            dialogId="tag-merge-dialog"
            onRequestClose={() => {
              setPendingMergeIds(null);
              setMergeName("");
            }}
            style={{ padding: 0 }}
            title={t("tagMgmt.mergeTitle")}
          >
            <p className="dialog-body-copy">
              {t("tagMgmt.mergeHint", {
                count: pendingMergeIds.length,
                names: pendingMergeNamesText,
              })}
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void confirmMerge();
              }}
            >
              <input
                aria-label={t("tagMgmt.mergeNameLabel")}
                className="text-field"
                disabled={busy}
                maxLength={80}
                onChange={(event) => setMergeName(event.target.value)}
                placeholder={t("tagMgmt.newTagPlaceholder")}
                ref={mergeInputRef}
                type="text"
                value={mergeName}
              />
              <div className="dialog-actions">
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => {
                    setPendingMergeIds(null);
                    setMergeName("");
                  }}
                  type="button"
                >
                  {t("common.cancel")}
                </button>
                <button
                  className="primary-button"
                  disabled={busy || !mergeName.trim()}
                  type="submit"
                >
                  {t("tagMgmt.mergeSubmit")}
                </button>
              </div>
            </form>
          </DialogShell>
        </div>
      )}
    </div>
  );
}
