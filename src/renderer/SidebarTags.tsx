import { isMacPlatform } from "./commands/command-types";
import { tagReparentMoves } from "../shared/tag-branches";
import { useTagDrag } from "./use-tag-drag";
import { visibleRange } from "./sidebar-range";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TagSummary } from "../shared/asset-types";
import type { NavigationSidebarProps, NavRow, Section, SidebarSortTrigger } from "./NavigationSidebar";
import { ContextMenu, ContextMenuBackdrop, ContextMenuItem, ContextMenuSection } from "./context-menu";
import { DialogShell } from "./ui/patterns";
import { NavTreeDisclosure } from "./nav-tree-disclosure";
import { useT } from "./i18n";
import { IconActionButton } from "./icon-action-button";
import { Icon } from "./Icons";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import { filterTagsByQuery, sortTags, type TagSortDirection, type TagSortKey } from "./tag-management-model";
import { resolveTagScope, tagBranchKey } from "./tag-browse-definition";
import { useTagTree } from "./tag-tree";

const sortFields = [
  { mode: "name", labelKey: "tagMgmt.sortName" },
  { mode: "count", labelKey: "tagMgmt.sortCount" },
] as const;
const sortKey = "serpent.sidebar-tag-sort.v1";
type SortState = { mode: TagSortKey; order: TagSortDirection };
function loadSort(): SortState {
  try {
    const item = JSON.parse(localStorage.getItem(sortKey) ?? "null");
    if (["name", "count"].includes(item?.mode) && ["asc", "desc"].includes(item?.order)) return item;
  } catch { /* Use the default if storage is unavailable. */ }
  return { mode: "name", order: "asc" };
}

export function SidebarTags({ nav, Row, Group, Sort, collapsed, toggle }: {
  nav: NavigationSidebarProps;
  Row: typeof NavRow;
  Group: typeof Section;
  Sort: typeof SidebarSortTrigger;
  collapsed: boolean;
  toggle: () => void;
}) {
  const t = useT();
  const mac = isMacPlatform(navigator.userAgent);
  const [draft, setDraft] = useState<string | null>(null);
  const [renameId, setRenameId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState<string | null>(null);
  const [sort, setSort] = useState(loadSort);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; id: string; tag?: TagSummary }>();
  const [deleting, setDeleting] = useState<TagSummary>();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renameId) input.current?.select();
  }, [renameId]);
  const tags = useMemo(() => sortTags(filterTagsByQuery(nav.tags ?? [], search ?? ""), sort.mode, sort.order),
    [nav.tags, search, sort]);
  const searching = !!search?.trim();
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const tag of nav.tags ?? []) result.set(tag.name, tag.assetCount);
    for (const tag of nav.tags ?? []) {
      let end = -1;
      for (const count of tag.ancestorCounts ?? []) {
        end = tag.name.indexOf("/", end + 1);
        result.set(tag.name.slice(0, end), count);
      }
    }
    return result;
  }, [nav.tags]);
  const compare = useMemo(() => {
    const direction = sort.order === "asc" ? 1 : -1;
    const byName = new Intl.Collator(undefined, { sensitivity: "base" });
    return (a: string, b: string) => sort.mode === "name"
      ? direction * byName.compare(a, b)
      : direction * ((counts.get(a) ?? 0) - (counts.get(b) ?? 0)) || byName.compare(a, b);
  }, [counts, sort]);
  const tree = useTagTree(tags, true, undefined, searching, compare);
  const rows = tree.rows ?? tags.map((tag, index) => ({ path: tag.name, depth: 0, index, branch: false }));
  const anchor = useRef<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    anchor.current = null;
    setSelected(current => current.size ? new Set() : current);
  }, [nav.activeTagId]);
  const selectedPaths = selected.size > 1
    ? rows.filter(row => selected.has(row.path)).map(row => row.path) : [];
  const drag = useTagDrag(draft === null && !busy ? nav.tagDrag : undefined, selectedPaths, tree.folded, tree.toggle,
    () => { setSelected(new Set()); anchor.current = null; });
  const multiple = menu && selected.has(menu.path) && selectedPaths.length > 1;
  function select(event: React.MouseEvent, path: string, id: string) {
    if (event.metaKey || event.ctrlKey) {
      if (event.shiftKey) { nav.onTagNewTab?.(id); return; }
      const active = resolveTagScope(tags, nav.activeTagId ?? "")?.name;
      const next = new Set(selected.size || !active ? selected : [active]);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      anchor.current = path;
      setSelected(next);
      return;
    }
    if (event.shiftKey) {
      const start = anchor.current ?? resolveTagScope(tags, nav.activeTagId ?? "")?.name ?? null;
      const range = visibleRange(rows.map(row => row.path), start, path);
      if (range) { setSelected(new Set(range)); return; }
    }
    anchor.current = path;
    setSelected(new Set());
    nav.onBrowseTag?.(id);
  }
  function edit(name: string, id?: string) {
    if (collapsed) toggle();
    setSearch(null);
    setRenameId(id);
    setDraft(name);
    input.current?.focus();
  }
  async function save() {
    const name = draft?.trim();
    if (!name || busy || name.endsWith("/")) return;
    setBusy(true);
    try {
      const virtual = renameId && !tags.some(tag => tag.tagId === renameId)
        ? resolveTagScope(tags, renameId) : undefined;
      const ok = virtual ? await nav.tagDrag?.move([{ from: virtual.name, to: name }]) : renameId ? await nav.onRenameSidebarTag?.(renameId, name) : await nav.onCreateTag?.(name);
      if (ok) {
        for (const path of tree.folded) if (name.startsWith(path + "/")) tree.toggle(path);
        setDraft(null);
      } else input.current?.focus();
    } finally { setBusy(false); }
  }
  function requestDelete(tag: TagSummary) {
    if (busy) return;
    if (tag.assetCount === 0) void remove(tag);
    else setDeleting(tag);
  }
  async function remove(tag: TagSummary) {
    setBusy(true);
    try {
      if (await nav.onDeleteSidebarTag?.(tag.tagId)) setDeleting(undefined);
    } finally { setBusy(false); }
  }
  const action = (run: () => void) => () => { setMenu(undefined); run(); };
  return (
    <Group tagDragHandlers={drag} title={t("inspector.tags")} collapsed={collapsed} onToggleCollapse={toggle}
      search={nav.library ? {
        open: search !== null, query: search ?? "", label: t("tagMgmt.search"),
        placeholder: t("tagMgmt.searchPlaceholder"), onQueryChange: setSearch,
        onClose: () => setSearch(null), onToggle: () => {
          if (collapsed) toggle();
          setSearch(search === null || collapsed ? "" : null);
        },
      } : undefined}
      extraAction={nav.library && <Sort {...sort} labelKey="tagMgmt.sortLabel" fields={sortFields}
        onChange={(mode, order) => {
          if (mode !== "name" && mode !== "count") return;
          setSort({ mode, order });
          try { localStorage.setItem(sortKey, JSON.stringify({ mode, order })); }
          catch { /* Retain the in-memory choice. */ }
        }} />}
      actionLabel={t("tagMgmt.create")} action={nav.library && nav.onCreateTag ? () => edit("") : undefined}>
      {draft !== null && <div className="nav-tree-row">
        <span className="nav-disclosure-spacer" />
        <div className="nav-inline-edit">
          <Icon name="tag" size={15} />
          <input ref={input} autoFocus className="text-field" maxLength={80}
            aria-label={t("tagMgmt.newTagName")} placeholder={t("tagMgmt.pathExample")}
            value={draft} readOnly={busy} onChange={e => setDraft(e.target.value)}
            onBlur={() => { if (!busy && !draft.trim()) setDraft(null); }}
            onKeyDown={e => {
              e.stopPropagation();
              if (busy || isImeKeyboardEvent(e)) return;
              if (e.key === "Escape") setDraft(null);
              if (e.key === "Enter") { e.preventDefault(); void save(); }
            }} />
          <IconActionButton icon="check" label={t(renameId ? "tagMgmt.rename" : "tagMgmt.create")}
            disabled={busy || !draft.trim() || draft.trim().endsWith("/")} onClick={() => void save()} />
          <IconActionButton icon="close" label={t("common.cancel")} disabled={busy} onClick={() => setDraft(null)} />
        </div>
      </div>}
      {!nav.library ? <p className="nav-empty">{t("tagMgmt.openLibraryHint")}</p> :
        !rows.length && draft === null ? <p className="nav-empty">{t(searching ? "tagMgmt.noMatches" : "tagMgmt.empty")}</p> : null}
      {nav.library && rows.map(({ index, depth, path, branch }) => {
        const tag = tree.values[index];
        const exact = tag && (nav.activeTagId === tag.tagId || (nav.activeTagId !== tagBranchKey(path) && nav.exactTag?.(tag.tagId)));
        const id = !tag || (branch && !exact) ? tagBranchKey(path) : tag.tagId;
        return <Row key={path} tagPath={path} draggable={!!nav.tagDrag && draft === null && !busy} icon="tag" label={path} depth={Math.min(depth, 6)}
          multiSelected={selected.has(path)} count={exact ? tag.assetCount : counts.get(path)} active={nav.activeTagId === tagBranchKey(path) || nav.activeTagId === tag?.tagId}
          disclosure={branch && !searching ? <NavTreeDisclosure entityId={path} label={path}
            expanded={!tree.folded.has(path)} onToggle={tree.toggle} /> : undefined}
          onContextMenu={e => {
            e.preventDefault();
            e.stopPropagation();
            if (!selected.has(path)) setSelected(new Set());
            setMenu({ x: e.clientX, y: e.clientY, path, id, tag });
          }}
          onKeyDown={e => {
            if (isImeKeyboardEvent(e) || busy) return;
            if (selected.size > 1 && selected.has(path) && ["F2", "Delete", "Backspace"].includes(e.key)) return;
            if (branch && !searching && ((e.key === "ArrowRight" && tree.folded.has(path)) ||
                (e.key === "ArrowLeft" && !tree.folded.has(path)))) tree.toggle(path);
            else if (e.key === "F2" && (tag || nav.tagDrag)) edit(path, tag?.tagId ?? tagBranchKey(path));
            else if ((e.key === "Delete" || (mac && e.key === "Backspace" && e.metaKey)) && tag) requestDelete(tag);
            else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") void navigator.clipboard.writeText(selected.has(path) ? [...selected].join("\n") : path);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onAuxClick={e => { if (e.button === 1) nav.onTagNewTab?.(id); }}
          onClick={e => select(e, path, id)} />;
      })}
      {menu && <ContextMenuBackdrop onClose={() => setMenu(undefined)}>
        <ContextMenu position={menu} ariaLabel={menu.path}>
          {nav.tagDrag && tagReparentMoves(multiple ? selectedPaths : [menu.path], "").length > 0 &&
            <ContextMenuSection>
              <ContextMenuItem icon={<Icon name="folders" size={14} />} label={t("tagMgmt.moveRoot")}
                onAction={action(() => void nav.tagDrag?.move(tagReparentMoves(multiple ? selectedPaths : [menu.path], "")))} />
            </ContextMenuSection>}
          {multiple ? <ContextMenuSection>
            <ContextMenuItem icon={<Icon name="copy" size={14} />} shortcut={mac ? "⌘C" : "Ctrl+C"} label={t("tagMgmt.copyPaths", { count: selectedPaths.length })}
              onAction={action(() => void navigator.clipboard.writeText(selectedPaths.join("\n")))} />
          </ContextMenuSection> : <>
          <ContextMenuSection>
            <ContextMenuItem icon={<Icon name="external-link" size={14} />} shortcut={mac ? "⌘⇧Click" : "Ctrl+Shift+Click"} label={t("command.folder.openInNewTab")} onAction={action(() => nav.onTagNewTab?.(menu.id))} />
            <ContextMenuItem icon={<Icon name="external-link" size={14} />} label={t("tagMgmt.openInNewWindow")} onAction={action(() => nav.onTagNewWindow?.(menu.id))} />
          </ContextMenuSection>
          <ContextMenuSection>
            <ContextMenuItem icon={<Icon name="plus" size={14} />} label={t("tagMgmt.createChild")} onAction={action(() => edit(menu.path + "/"))} />
            {!menu.tag && <ContextMenuItem icon={<Icon name="tag" size={14} />} label={t("tagMgmt.create")} onAction={action(() => edit(menu.path))} />}
            <ContextMenuItem icon={<Icon name="copy" size={14} />} shortcut={mac ? "⌘C" : "Ctrl+C"} label={t("tagMgmt.copyPath")} onAction={action(() => void navigator.clipboard.writeText(menu.path))} />
            {(menu.tag || nav.tagDrag) && <ContextMenuItem icon={<Icon name="edit" size={14} />} shortcut="F2" label={t("tagMgmt.rename")} onAction={action(() => edit(menu.path, menu.tag?.tagId ?? tagBranchKey(menu.path)))} />}
          </ContextMenuSection>
          {menu.tag && <ContextMenuSection>
            <ContextMenuItem danger icon={<Icon name="trash" size={14} />} shortcut={mac ? "⌘⌫" : "Delete"} label={t("tagMgmt.delete")} onAction={action(() => requestDelete(menu.tag!))} />
          </ContextMenuSection>}
          </>}
        </ContextMenu>
      </ContextMenuBackdrop>}
      {deleting && <div className="dialog-backdrop" role="presentation">
        <DialogShell className="create-dialog" dialogId="tag-delete-dialog" style={{ padding: 0 }}
          onRequestClose={() => { if (!busy) setDeleting(undefined); }} title={t("tagMgmt.delete")}>
          <p className="dialog-body-copy">{t("tagMgmt.deleteConfirm", { name: deleting.name, count: deleting.assetCount })}</p>
          <div className="dialog-actions">
            <button className="secondary-button" disabled={busy} onClick={() => setDeleting(undefined)}>{t("common.cancel")}</button>
            <button className="primary-button" disabled={busy} onClick={() => void remove(deleting)}>{t("tagMgmt.delete")}</button>
          </div>
        </DialogShell>
      </div>}
    </Group>
  );
}
