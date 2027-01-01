import { useMemo, useState, type DragEvent } from "react";
import type { NavigationSidebarProps, NavRow, Section } from "./NavigationSidebar";
import type { UnifiedDirectoryNavEntry } from "./unified-directory-nav";
import { useT } from "./i18n";
import { IconActionButton } from "./icon-action-button";
import { linkedFolderNavAffordance } from "./availability-affordance";
import {
  changePins,
  frequentFolders,
  quickDragType,
  quickKey,
  readQuickDrag,
  startQuickDrag,
  useQuickState,
  type QuickTarget,
} from "./quick-access";

type Props = {
  nav: NavigationSidebarProps;
  library: string;
  directories: ReadonlyMap<string, UnifiedDirectoryNavEntry>;
  frequent: boolean;
  collapsed: boolean;
  toggle: () => void;
  Row: typeof NavRow;
  Group: typeof Section;
  newTabClick: (event: React.MouseEvent) => boolean;
};

export function QuickAccessSection({
  nav,
  library,
  directories,
  frequent,
  collapsed,
  toggle,
  Row,
  Group,
  newTabClick,
}: Props) {
  const t = useT();
  const state = useQuickState(library);
  const [over, setOver] = useState<string | null>(null);
  const collections = useMemo(
    () => new Map(nav.collections.map((c) => [c.collectionId, c])),
    [nav.collections],
  );
  const smart = useMemo(
    () => new Map(nav.smartCollections.map((c) => [c.collectionId, c])),
    [nav.smartCollections],
  );
  function resolve({ kind, id }: QuickTarget) {
    return kind === "folder"
      ? directories.get(id)
      : kind === "smart"
        ? smart.get(id)
        : collections.get(id);
  }
  const pins = state.pins.filter(resolve);
  const recent = frequent ? frequentFolders(state, (id) => directories.has(id)) : [];
  const current: QuickTarget | null =
    nav.showTrash || nav.showTagManagement || nav.activePluginSidebarViewId || nav.activeTagId
      ? null
      : nav.activeSmartCollectionId
        ? { kind: "smart", id: nav.activeSmartCollectionId }
        : nav.activeCollectionId
          ? { kind: "collection", id: nav.activeCollectionId }
          : directories.has(nav.assetScope)
            ? { kind: "folder", id: nav.assetScope }
            : null;

  function add(items: QuickTarget[], before?: string) {
    if (!items.length) return;
    if (changePins(library, items, false, before) && collapsed) toggle();
  }
  function insertion(event: DragEvent) {
    const item = (event.target as Element).closest<HTMLElement>("[data-quick-pin]");
    if (!item) return undefined;
    const bounds = item.getBoundingClientRect();
    if (event.clientY < bounds.top + bounds.height / 2) return item.dataset.quickPin;
    return item.nextElementSibling?.getAttribute("data-quick-pin") ?? undefined;
  }
  function row(item: QuickTarget, pinned: boolean) {
    const { id, kind } = item;
    const entry = resolve(item);
    if (!entry) return null;
    const key = quickKey(item);
    const folder = kind === "folder" ? directories.get(id) : undefined;
    const linked = folder?.kind === "linked" ? folder : undefined;
    const openTab =
      kind === "folder"
        ? nav.onOpenFolderInNewTab
        : kind === "smart"
          ? nav.onOpenSmartCollectionInNewTab
          : nav.onOpenCollectionInNewTab;
    const choose =
      kind === "folder"
        ? nav.onChooseFolder
        : kind === "smart"
          ? nav.onChooseSmartCollection
          : nav.onChooseCollection;
    return (
      <div className="quick-access-row" key={key} data-quick-pin={pinned ? key : undefined}>
        <Row
          label={entry.name}
          title={pinned ? t("nav.quickPinned") : t("nav.quickFrequent")}
          icon={linked ? linkedFolderNavAffordance(linked.status).icon : kind}
          appearance={entry.appearance}
          active={current !== null && quickKey(current) === key}
          insertEdge={over === key ? "before" : over === "" && item === pins.at(-1) ? "after" : null}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            startQuickDrag(event.dataTransfer, library, [item]);
          }}
          onClick={(event) => {
            if (openTab && newTabClick(event)) openTab(id);
            else choose(id);
          }}
          onAuxClick={(event) => {
            if (event.button === 1) openTab?.(id);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            const position = { x: event.clientX, y: event.clientY };
            if (folder) {
              nav.onOpenContextMenu(
                {
                  type: "folder",
                  name: entry.name,
                  folderId: linked?.linkedFolderId ?? id,
                  locationKind: folder.kind,
                  status: linked?.status,
                  linkedRelativePath: linked?.relativePath || undefined,
                },
                position,
              );
            } else {
              nav.onOpenContextMenu(
                { type: kind === "smart" ? "smart-collection" : "organization", id, name: entry.name },
                position,
              );
            }
          }}
        />
        <span className="quick-access-action">
          {!pinned && (
            <IconActionButton label={t("nav.quickAdd")} icon="pin" onClick={() => add([item])} />
          )}
          <IconActionButton
            label={t("nav.quickRemove")}
            icon="close"
            onClick={() => changePins(library, [item], true)}
          />
        </span>
      </div>
    );
  }
  return (
    <div
      className={over === null ? "quick-access" : "quick-access is-root-drop-target"}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(quickDragType)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOver(insertion(event) ?? "");
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
          setOver(null);
      }}
      onDrop={(event) => {
        setOver(null);
        if (!event.dataTransfer.types.includes(quickDragType)) return;
        event.preventDefault();
        add(readQuickDrag(event.dataTransfer, library).filter(resolve), insertion(event));
      }}
    >
      <Group
        title={t("nav.quickAccess")}
        collapsed={collapsed}
        onToggleCollapse={toggle}
        action={
          current && !pins.some((p) => quickKey(p) === quickKey(current))
            ? () => add([current])
            : undefined
        }
        actionLabel={t("nav.quickAddCurrent")}
      >
        {pins.map((item) => row(item, true))}
        {recent.length > 0 && <div className="quick-access-frequent">{t("nav.quickFrequent")}</div>}
        {recent.map((item) => row(item, false))}
        {!pins.length && !recent.length && <p className="nav-empty">{t("nav.quickEmpty")}</p>}
      </Group>
    </div>
  );
}
