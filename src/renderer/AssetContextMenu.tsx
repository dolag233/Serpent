import { useMenuPaste } from "./use-menu-paste";
import { changePins, quickKey, useQuickOptions, useQuickState, type QuickTarget } from "./quick-access";
import { Children, useEffect, useMemo, useState, type ReactNode } from "react";
import type { SerpentLibraryApi } from "../shared/library-api";
import type {
  SmartCollectionSummary,
  TagSummary,
  CollectionSummary,
  LinkedFolderSummary,
  AssetSummary,
  ManagedFolderSummary,
} from "../shared/asset-types";
import { assetParentFolderCoverTarget } from "../shared/folder-cover-target";
import { LIBRARY_ROOT_FOLDER_ID, isLibraryRootFolderId } from "../shared/library-root-folder";
import {
  isOnlineAssetExtension,
} from "../shared/media-formats";
import { isSpriteEligibleAsset } from "./sprite-sheet-playback";

type RendererWindow = Window & {
  serpent?: {
    library?: SerpentLibraryApi;
    plugins?: SerpentPluginManagerApi;
  };
};
import type { EntityAppearance, EntityAppearanceTarget } from "../shared/entity-appearance";
import { EntityAppearancePicker } from "./EntityAppearancePicker";
import { planFolderBatch } from "./folder-batch-actions";
import { folderCoverClearTargets } from "./folder-cover";
import {
  ContextMenu,
  ContextMenuBackdrop,
  ContextMenuItem,
  ContextMenuSection,
  ContextMenuSubmenu,
  useContextMenu,
  type ContextMenuDescriptor,
} from "./context-menu";
import { canFindSimilarForAsset } from "./find-similar";
import { isSemanticSearchModelId } from "../shared/embedding/profile";
import {
  embeddingInputModalitiesForAdapter,
  LOCAL_SEMANTIC_ENCODE_MODALITIES,
  type EmbeddingModality,
} from "../shared/embedding/modalities";
import type { EmbeddingHttpAdapter } from "../shared/embedding/http-service";
import { Icon, type IconName } from "./Icons";
import { formatRuntimeShortcut } from "./shortcut-runtime";
import { TagPickerEntry, TagPickerMenu } from "./TagPickerMenu";
import { CollectionPickerMenu } from "./CollectionPickerMenu";
import { ColorSpaceSubmenuItems } from "./ColorSpacePickerMenu";
import { isMacPlatform } from "./commands/command-types";
import { createCommandRegistry } from "./commands/command-registry";
import { useLocale, useT, type TranslateFn } from "./i18n";
import {
  assetCommandDefinitions,
  type AssetCommandContext,
} from "./commands/asset-commands";
import {
  assetMultiCommandDefinitions,
  type AssetMultiCommandContext,
} from "./commands/asset-multi-commands";
import {
  sidebarCommandDefinitions,
  type SidebarCommandContext,
} from "./commands/sidebar-commands";
import {
  indexMembershipsByCollection,
  resolveCollectionMenuForSelection,
  type CollectionMembershipRow,
} from "./collection-menu-membership";
import {
  buildMultiAssetMenuSkipReport,
  formatMultiAssetMenuSkipFooter,
  type MenuSkipScopeOptions,
} from "./menu-skip-report";
import { canCreateImageSequenceFromSelection } from "./image-sequence-selection";
import type { SerpentPluginManagerApi } from "../shared/plugin-manager-api";
import type { PluginContributionContext } from "../plugins/plugin-context";
import {
  placePluginMenuItemsAroundHost,
  placeMultiAssetPluginMenuItems,
  runPluginMenuCommand,
  usePluginMenuContributions,
  type PluginMenuHostPlacement,
  type PluginMenuDescriptor,
} from "./plugin-menu-contributions";
import { createPluginMenuContributionContext, resolvePluginMenuAssets } from "./plugin-contribution-context";
import { linkedRevealFolderId, parseLinkedVirtualFolderId } from "../shared/linked-folder-tree";

const isMac = isMacPlatform(navigator.userAgent);

function pluginMenuGroupLabel(group: string, t: TranslateFn): string {
  if (group === "image-processing") {
    return t("contextMenu.pluginGroups.imageProcessing");
  }
  if (group === "media-tools") {
    return t("contextMenu.pluginGroups.mediaTools");
  }
  return group;
}

const PLUGIN_MENU_ICON_NAMES: ReadonlySet<IconName> = new Set<IconName>([
  "activity", "archive", "box", "clipboard", "copy", "edit", "file", "folder",
  "globe", "grid", "heart", "info", "link", "refresh", "search", "settings",
  "sliders", "star", "tag", "trash", "upload", "warning",
]);

function pluginMenuIcon(name: string | undefined): IconName {
  return name !== undefined && PLUGIN_MENU_ICON_NAMES.has(name as IconName)
    ? name as IconName
    : "box";
}

function NewItemsSubmenu(props: {
  folderLabel?: string;
  linkedFolder?: { label: string; create: () => void };
  folderMenu?: boolean;
  folderShortcut?: string;
  onCreateFolder?: () => void;
  targetFolderId: string | null;
  disabled?: boolean;
  onCreateTextAsset?: (folderId: string | null, format: "txt" | "md") => void;
  onAddOnlineLink?: (folderId: string | null) => void;
}) {
  const t = useT();
  const hasFolderItem = Boolean(props.folderLabel && props.onCreateFolder);
  if (!hasFolderItem && !props.linkedFolder && !props.onCreateTextAsset && !props.onAddOnlineLink) {
    return null;
  }
  return (
    <ContextMenuSubmenu
      icon={<Icon name="plus" size={14} />}
      label={props.folderMenu ? t("contextMenu.createSubmenu") : t("contextMenu.newSubmenu")}
    >
      {hasFolderItem && (
        <ContextMenuItem
          icon={<Icon name="folder" size={14} />}
          label={props.folderLabel!}
          shortcut={props.folderShortcut}
          disabled={props.disabled}
          onAction={() => props.onCreateFolder?.()}
        />
      )}
      {props.linkedFolder && (
        <ContextMenuItem
          icon={<Icon name="link" size={14} />}
          label={props.linkedFolder.label}
          disabled={props.disabled}
          onAction={props.linkedFolder.create}
        />
      )}
      {props.onCreateTextAsset && (
        <>
          <ContextMenuItem
            icon={<Icon name="file" size={14} />}
            label={t("contextMenu.newTextFile")}
            disabled={props.disabled}
            onAction={() => props.onCreateTextAsset?.(props.targetFolderId, "txt")}
          />
          <ContextMenuItem
            icon={<Icon name="code" size={14} />}
            label={t("contextMenu.newMarkdownFile")}
            disabled={props.disabled}
            onAction={() => props.onCreateTextAsset?.(props.targetFolderId, "md")}
          />
        </>
      )}
      {props.onAddOnlineLink && (
        <ContextMenuItem
          icon={<Icon name="link" size={14} />}
          label={t("contextMenu.newOnlineLink")}
          disabled={props.disabled}
          onAction={() => props.onAddOnlineLink?.(props.targetFolderId)}
        />
      )}
    </ContextMenuSubmenu>
  );
}

function PluginMenuCommandsSection(props: {
  items: readonly PluginMenuDescriptor[];
  onRun: (item: PluginMenuDescriptor) => void;
  label: string;
}) {
  const t = useT();
  if (props.items.length === 0) return null;
  const hasNamedGroup = props.items.some((item) => (item.group ?? "").length > 0);
  // Named plugin groups already provide the section title; avoid nesting them
  // under the generic "Plugin commands" header.
  if (hasNamedGroup) {
    return (
      <PluginMenuItems
        items={props.items}
        onRun={props.onRun}
        resolveGroupLabel={(group) => pluginMenuGroupLabel(group, t)}
        showGroupLabels
      />
    );
  }
  return (
    <ContextMenuSection label={props.label}>
      <PluginMenuItems items={props.items} onRun={props.onRun} />
    </ContextMenuSection>
  );
}

function PluginMenuItems(props: {
  items: readonly PluginMenuDescriptor[];
  onRun: (item: PluginMenuDescriptor) => void;
  showGroupLabels?: boolean;
  resolveGroupLabel?: (group: string) => string;
}) {
  if (props.items.length === 0) return null;
  const grouped = new Map<string, PluginMenuDescriptor[]>();
  for (const item of props.items) {
    const group = item.group ?? "";
    const current = grouped.get(group) ?? [];
    current.push(item);
    grouped.set(group, current);
  }
  const renderItem = (item: PluginMenuDescriptor): ReactNode => {
    if (item.children.length > 0) {
      return (
        <ContextMenuSubmenu
          icon={<Icon name={pluginMenuIcon(item.icon)} size={14} />}
          key={item.id}
          label={item.label}
          disabled={item.disabled}
        >
          {item.children.map(renderItem)}
        </ContextMenuSubmenu>
      );
    }
    if (item.commandId === undefined) return null;
    return (
      <ContextMenuItem
        key={item.id}
        icon={<Icon name={pluginMenuIcon(item.icon)} size={14} />}
        label={item.label}
        shortcut={item.shortcut}
        disabled={item.disabled}
        checked={item.checked}
        onAction={() => props.onRun(item)}
      />
    );
  };
  const hasNamedGroup = [...grouped.keys()].some((group) => group.length > 0);
  if (props.showGroupLabels !== true || !hasNamedGroup) {
    return <>{props.items.map(renderItem)}</>;
  }
  return (
    <>
      {[...grouped.entries()].map(([group, items]) => (
        <ContextMenuSection
          key={group || "default"}
          label={group
            ? (props.resolveGroupLabel?.(group) ?? group)
            : undefined}
          labelCase="preserve"
        >
          {items.map(renderItem)}
        </ContextMenuSection>
      ))}
    </>
  );
}

type PluginHostMenuGroup = "open" | "organize" | "metadata" | "delete";

const HOST_MENU_ANCHORS: Record<PluginHostMenuGroup, readonly string[]> = {
  open: [
    "asset.view",
    "asset.open-external",
    "asset.reveal-in-folder",
    "asset.show-in-library-folder",
    "folder.open-in-file-manager",
  ],
  organize: [
    "asset.remove-from-current-collection",
    "asset.relink",
    "asset.move-to-folder",
    "asset.cut",
    "asset.copy",
    "asset.paste",
    "asset.copy-file-path",
    "asset.rename",
    "folder.create-subfolder",
    "folder.rename",
    "folder.linked-rules",
    "folder.copy",
    "folder.paste",
    "folder.clone",
    "folder.copy-path",
    "folder.find-duplicates",
  ],
  metadata: ["asset.ai-analyze", "asset.clear-ai-content"],
  delete: [
    "asset.move-to-trash",
    "asset.delete-from-disk",
    "asset.delete-permanent",
    "folder.move-to-trash",
    "folder.delete-from-disk",
    "folder.remove-from-library",
  ],
};
const INLINE_HOST_ANCHORS = new Set(["asset.rename", "folder.rename"]);

function pluginItemsForHostGroup(
  placement: PluginMenuHostPlacement,
  group: PluginHostMenuGroup,
  edge: "before" | "after",
): PluginMenuDescriptor[] {
  return placement.groups.get(group)?.[edge] ?? [];
}

function pluginItemsAtHostAnchor(
  placement: PluginMenuHostPlacement,
  anchor: string,
  edge: "before" | "after",
): PluginMenuDescriptor[] {
  return placement.anchors.get(anchor)?.[edge] ?? [];
}

function pluginItemsOutsideHostGroups(
  placement: PluginMenuHostPlacement,
): PluginMenuDescriptor[] {
  return placement.outside;
}


// 0015-B: 单资产右键菜单的静态项由统一命令注册表驱动（REQ-COMMAND-001）；
// 注册表是纯数据，模块级构建一次即可。0015-C: 多资产分支同样接入。
// 0015-D: 文件夹 / 合集 / 智能合集三个侧边栏分支同样接入。
const assetCommandRegistry = createCommandRegistry(assetCommandDefinitions);
const assetMultiCommandRegistry = createCommandRegistry(
  assetMultiCommandDefinitions,
);
const sidebarCommandRegistry = createCommandRegistry(sidebarCommandDefinitions);

/** Which tag action the in-menu picker is performing, and on which assets. */
interface TagPickerState {
  mode: "assign" | "remove";
  assetIds: string[];
  /** Single-asset assign routes to onAssignTag; everything else is batch. */
  single: boolean;
}

/** Stable identity of the open menu, used to reset picker state on change. */
function descriptorKey(descriptor: ContextMenuDescriptor): string {
  switch (descriptor.type) {
    case "asset":
      return `asset:${descriptor.assetId}`;
    case "multi-asset":
      return `multi-asset:${descriptor.assetIds.join(",")}:${(descriptor.folderIds ?? []).join(",")}`;
    case "organization":
      return `organization:${descriptor.id}`;
    case "smart-collection":
      return `smart-collection:${descriptor.id}`;
    case "folder":
      return `folder:${descriptor.folderId}`;
    case "trash":
      return "trash";
    case "trashed-folder":
      return `trashed-folder:${descriptor.tombstoneId}`;
    case "workspace":
      return `workspace:${(descriptor.assetIds ?? []).join(",")}`;
    case "workspace-tab":
      return `workspace-tab:${descriptor.tabId}`;
  }
}

function FolderCoverMenuItems({
  folderIds,
  customFolderCoverIds,
  onChooseFromLibrary,
  onChooseFromFile,
  onClear,
}: {
  folderIds: readonly string[];
  customFolderCoverIds: ReadonlySet<string>;
  onChooseFromLibrary: (folderIds: readonly string[]) => void;
  onChooseFromFile: (folderIds: readonly string[]) => void;
  onClear: (folderIds: readonly string[]) => void;
}) {
  const t = useT();
  if (folderIds.length === 0) return null;
  const clearFolderIds = folderCoverClearTargets(folderIds, customFolderCoverIds);
  return (
    <ContextMenuSection label={t("command.folder.chooseCover")}>
        <ContextMenuItem
          label={t("command.folder.chooseCoverFromLibrary")}
          onAction={() => onChooseFromLibrary(folderIds)}
        />
        <ContextMenuItem
          label={t("command.folder.chooseCoverFromFile")}
          onAction={() => onChooseFromFile(folderIds)}
        />
      {clearFolderIds.length > 0 ? (
        <ContextMenuItem
          icon={<Icon name="eye-off" size={14} />}
          label={t("command.folder.clearCover")}
          onAction={() => onClear(clearFolderIds)}
        />
      ) : null}
    </ContextMenuSection>
  );
}

interface AssetContextMenuProps {
  libraryId?: string;
  busy?: boolean;
  fetchPluginSelectionOrder?: () => Promise<string[] | null>;
  pluginBrowseScope?: Partial<PluginContributionContext["browse"]>;
  pluginViewerState?: Partial<PluginContributionContext["viewer"]>;
  pluginApi?: SerpentPluginManagerApi;
  pluginContributionRefreshKey?: string | null;
  tags: TagSummary[];
  collections: CollectionSummary[];
  linkedFolders: LinkedFolderSummary[];
  managedFolders: ManagedFolderSummary[];
  smartCollections: SmartCollectionSummary[];
  activeCollectionId: string | null;
  assets: AssetSummary[];
  /** Current browse-scope IDs so select-all is not treated as "out of scope". */
  menuSkipScope?: MenuSkipScopeOptions;
  onRenameSmartCollection: (id: string, name: string) => void;
  onUpdateSmartCollection: (id: string) => void;
  onDeleteSmartCollection: (id: string, name: string) => void;
  onRenameOrganization: (id: string, name: string) => void;
  onCreateSubcollection: (collectionId: string) => void;
  onEditCollectionDetails: (collectionId: string) => void;
  onDeleteOrganization: (id: string, name: string) => void;
  onCreateSubfolder: (folderId: string) => void;
  onExpandFolderTree: (folderId: string) => void;
  onCollapseFolderTree: (folderId: string) => void;
  /** Serpent-316493: 导入链接文件夹 as a child of this managed folder. */
  onImportLinkedFolderInto: (folderId: string) => void;
  onSetIgnore: (args: {
    locationKind: "managed" | "linked";
    linkedFolderId?: string | null;
    relativePath: string;
    pathKind: "asset" | "folder" | "extension";
    ignored: boolean;
    name: string;
  }) => void;
  onRenameFolder: (folderId: string, currentName: string) => void;
  onOpenFolderInNewTab?: (folderId: string) => void;
  onOpenFolderInNewWindow?: (folderId: string) => void;
  onOpenCollectionInNewTab?: (collectionId: string) => void;
  onOpenCollectionInNewWindow?: (collectionId: string) => void;
  onOpenSmartCollectionInNewTab?: (collectionId: string) => void;
  onOpenSmartCollectionInNewWindow?: (collectionId: string) => void;
  onOpenFolderInFileManager: (folderId: string) => void;
  onCopyFolderPath: (folderId: string) => void;
  onCopyFolder: (folderId: string) => void;
  onCutFolders?: (folderIds: string[]) => void;
  onPasteIntoFolder: (folderId: string | null) => void;
  onImportIntoFolder: (kind: "files" | "folder", folderId: string) => void;
  onCloneFolder: (folderId: string) => void;
  onMoveFolder: (folderIds: string[]) => void;
  onFindDuplicatesInFolder?: (folderId: string | null, folderName: string) => void;
  onOpenLinkedRules: (folder: LinkedFolderSummary) => void;
  onTrashManagedFolder: (folderId: string, name: string) => void;
  onDeleteFolderFromDisk: (args: {
    folderId: string;
    name: string;
    locationKind: "managed" | "linked";
    linkedRelativePath?: string;
  }) => void;
  onRemoveLinkedFolder: (folderId: string, name: string) => void;
  onConvertLinkedFolder?: (folderId: string, name: string) => void;
  onSetEntityAppearance: (
    target: EntityAppearanceTarget,
    appearance: EntityAppearance | null,
  ) => void;
  onChooseFolderCover: (folderIds: readonly string[]) => void;
  onChooseFolderCoverFromLibrary: (folderIds: readonly string[]) => void;
  onClearFolderCover: (folderIds: readonly string[]) => void;
  customFolderCoverIds: ReadonlySet<string>;
  /** Single image asset: set its parent folder cover to this asset. */
  onUseAssetAsFolderCover: (assetId: string, folderId: string) => void;
  /** Single non-image asset: set custom cover from an in-library image asset. */
  onSetAssetCustomCoverFromLibrary?: (asset: AssetSummary) => void;
  /** Single non-image asset: set custom cover from a local image file dialog. */
  onSetAssetCustomCoverFromFile?: (asset: AssetSummary) => void;
  /** Single non-image asset: clear custom cover and restore automatic thumbnail. */
  onClearAssetCustomCover?: (asset: AssetSummary) => void;
  onBatchAssignTag: (tagId: string, assetIds: string[]) => void;
  onBatchAssignTagNames: (tagNames: string[], assetIds: string[]) => void;
  onBatchRemoveTag: (tagId: string, assetIds: string[]) => void;
  onBatchAddToCollection: (collectionId: string, assetIds: string[]) => void;
  onBatchRemoveFromCollection: (collectionId: string, assetIds: string[]) => void;
  onMoveToFolder: (assetIds: string[], folderIds?: readonly string[]) => void;
  onTrash: (assetIds: string[], folderIds?: readonly string[]) => void;
  onDeleteFromDisk: (assetIds: string[], folderIds?: readonly string[]) => void;
  onRestore: (assetIds: string[]) => void;
  onPermanentDelete: (assetIds: string[]) => void;
  onRelink: (assetId: string) => void;
  onAnalyze: (assetId: string, batchIds?: readonly string[]) => void;
  onClearAiContent: (assetIds: string[]) => void;
  canAnalyze: boolean;
  /** Serpent-rsbt: show link-off on AI analyze when connection is unavailable. */
  aiDisconnected: boolean;
  onCopyToLinked: (folder: LinkedFolderSummary, assetIds: string[]) => void;
  onClearSelection: () => void;
  onOpenExternal: (assetId: string) => void;
  onAddOnlineLink?: (folderId: string | null) => void;
  onCreateTextAsset?: (folderId: string | null, format: "txt" | "md") => void;
  onRefreshOnlineAsset?: (assetId: string) => void;
  onOpenOnlineOriginalUrl?: (assetId: string) => void;
  onViewAsset: (assetId: string) => void;
  onSetAssetColorSpace: (assetId: string, colorSpace: string | null) => void;
  onCreateImageSequence: (assetIds: string[]) => void;
  onSetImageSequenceFps: (
    sequenceId: string,
    frameCount: number,
    fps: number,
  ) => void;
  onDissolveImageSequence: (sequenceId: string) => void;
  onDissolveImageSequences: (sequenceIds: string[]) => void;
  onSetAssetsSpriteSheet?: (assetIds: string[], enable: boolean) => void;
  onRevealInFolder: (assetId: string) => void;
  onShowInLibraryFolder: (assetId: string) => void;
  semanticSearchEnabled: boolean;
  embeddingSelectionId?: string | null;
  embeddingAdapter?: EmbeddingHttpAdapter | null;
  embeddingModalities?: readonly EmbeddingModality[] | null;
  onFindSimilar: (assetId: string) => void;
  onCopyFilePath: (assetId: string) => void;
  /** OS file clipboard copy (Finder/Explorer interoperable). */
  onCopyAssetFiles: (assetIds: string[]) => void;
  onCutAssetFiles?: (assetIds: string[], folderIds?: string[]) => void;
  /**
   * Managed folder that receives OS clipboard paste from asset menus.
   * Typically the current browse folder; null hides paste.
   */
  pasteTargetFolderId: string | null | undefined;
  onRenameAssetFile: (assetId: string) => void;
  onRemoveFromCurrentCollection: (assetId: string) => void;
  onRemoveFromCollection: (assetId: string, collectionId: string) => void;
  onAssignTag: (assetId: string, tagId: string) => void;
  onAddToCollection: (assetId: string, collectionId: string) => void;
  /** CU-B4: load direct memberships for the menu selection. */
  onLoadCollectionMemberships: (
    assetIds: string[],
  ) => Promise<CollectionMembershipRow[]>;
  trashedAssetCount: number;
  /** Folder tombstones in trash (Serpent-b3kf / empty-trash enablement). */
  trashedFolderCount: number;
  onRestoreTrashedFolder: (tombstoneId: string, name: string) => void;
  onEmptyTrash: () => void;
  onCloseWorkspaceTab: (tabId: string) => void;
  onCloseOtherWorkspaceTabs: (tabId: string) => void;
  onRevealWorkspaceTabEntity: (
    entity: { kind: "folder" | "collection"; id: string },
  ) => void;
  onCopyWorkspaceTabName: (name: string) => void;
  sidePanelsOpen?: boolean;
  onToggleSidePanels?: () => void;
}

/** Only group concrete, conditional menu items. A lone command stays directly accessible. */
function ActionGroup({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  if (Children.toArray(children).length < 2) return <>{children}</>;
  return <ContextMenuSubmenu icon={icon} label={label}>{children}</ContextMenuSubmenu>;
}

function QuickAccessItem({ library, items }: { library?: string; items: QuickTarget[] }) {
  const t = useT();
  const prefs = useQuickOptions();
  const state = useQuickState(library ?? "");
  if (!library || !prefs.enabled || !items.length) return null;
  const pinned = new Set(state.pins.map(quickKey));
  const missing = items.filter(item => !pinned.has(quickKey(item)));
  return <ContextMenuItem icon={<Icon name="pin" size={14} />}
    label={missing.length ? t("nav.quickAdd") : t("nav.quickRemove")}
    onAction={() => changePins(library, missing.length ? missing : items, !missing.length)} />;
}

export function AssetContextMenu(props: AssetContextMenuProps) {
  const { locale, t } = useLocale();
  const {
    tags,
    collections,
    linkedFolders,
    managedFolders,
    smartCollections,
    activeCollectionId,
    assets,
    menuSkipScope,
    onRenameSmartCollection,
    onUpdateSmartCollection,
    onDeleteSmartCollection,
    onRenameOrganization,
    onCreateSubcollection,
    onEditCollectionDetails,
    onDeleteOrganization,
    onCreateSubfolder,
    onExpandFolderTree,
    onCollapseFolderTree,
    onImportLinkedFolderInto,
    onSetIgnore,
    onRenameFolder,
    onOpenFolderInNewTab,
    onOpenFolderInNewWindow,
    onOpenCollectionInNewTab,
    onOpenCollectionInNewWindow,
    onOpenSmartCollectionInNewTab,
    onOpenSmartCollectionInNewWindow,
    onOpenFolderInFileManager,
    onCopyFolderPath,
    onCopyFolder,
    onCutFolders,
    onPasteIntoFolder,
    onImportIntoFolder,
    onCloneFolder,
    onMoveFolder,
    onFindDuplicatesInFolder,
    onOpenLinkedRules,
    onTrashManagedFolder,
    onDeleteFolderFromDisk,
    onRemoveLinkedFolder,
    onConvertLinkedFolder,
    onSetEntityAppearance,
    onChooseFolderCover,
    onChooseFolderCoverFromLibrary,
    onClearFolderCover,
    customFolderCoverIds,
    onBatchAssignTag,
    onBatchAssignTagNames,
    onBatchRemoveTag,
    onBatchAddToCollection,
    onBatchRemoveFromCollection,
    onMoveToFolder,
    onTrash,
    onDeleteFromDisk,
    onRestore,
    onPermanentDelete,
    onRelink,
    onAnalyze,
    onClearAiContent,
    canAnalyze,
    aiDisconnected,
    onClearSelection,
    onOpenExternal,
    onAddOnlineLink,
    onCreateTextAsset,
    onRefreshOnlineAsset,
    onOpenOnlineOriginalUrl,
    onViewAsset,
    onRevealInFolder,
    onShowInLibraryFolder,
    semanticSearchEnabled,
    embeddingSelectionId = null,
    embeddingAdapter = null,
    embeddingModalities = null,
    onFindSimilar,
    onCopyFilePath,
    onCopyAssetFiles,
    onCutAssetFiles,
    pasteTargetFolderId,
    onRenameAssetFile,
    onRemoveFromCurrentCollection,
    onRemoveFromCollection,
    onAssignTag,
    onAddToCollection,
    onLoadCollectionMemberships,
    sidePanelsOpen,
    onToggleSidePanels,
  } = props;

  const { active: activeContextMenu } = useContextMenu();
  const canPaste = useMenuPaste(activeContextMenu);
  const [tagPicker, setTagPicker] = useState<TagPickerState | null>(null);
  // null = memberships still loading (hide add/remove pairs until known).
  const [memberIdsByCollection, setMemberIdsByCollection] = useState<Map<
    string,
    Set<string>
  > | null>(null);

  // The picker swaps the menu body in place; never let it leak into the next
  // menu. Adjust during render (React-sanctioned derived-state pattern):
  // whenever the open menu changes descriptor or closes, drop the picker.
  const activeDescriptorKey = activeContextMenu
    ? descriptorKey(activeContextMenu.descriptor)
    : null;
  const pluginContributionContext = useMemo(() => {
    if (activeContextMenu === null) return undefined;
    return createPluginMenuContributionContext({
      descriptor: activeContextMenu.descriptor,
      assets: props.assets,
      libraryId: props.libraryId,
      busy: props.busy,
      locale,
      browse: props.pluginBrowseScope,
      viewer: props.pluginViewerState,
    });
  }, [
    activeContextMenu,
    locale,
    props.busy,
    props.assets,
    props.libraryId,
    props.pluginBrowseScope,
    props.pluginViewerState,
  ]);
  const [pickerMenuKey, setPickerMenuKey] = useState(activeDescriptorKey);
  if (pickerMenuKey !== activeDescriptorKey) {
    setPickerMenuKey(activeDescriptorKey);
    setTagPicker(null);
    setMemberIdsByCollection(null);
  }

  // 「AI分析未分析项」：多选菜单打开时预取选中里没有任何 AI 数据的资产
  //（运行时判断 ai_content 有无记录，不动数据库字段）。key 变化时在
  // render 期重置（与 pickerMenuKey 同模式），effect 只做异步查询。
  const [aiPendingKey, setAiPendingKey] = useState(activeDescriptorKey);
  const [aiPendingAssetIds, setAiPendingAssetIds] = useState<readonly string[]>([]);
  if (aiPendingKey !== activeDescriptorKey) {
    setAiPendingKey(activeDescriptorKey);
    setAiPendingAssetIds([]);
  }
  useEffect(() => {
    const descriptor = activeContextMenu?.descriptor;
    if (
      !descriptor ||
      (descriptor.type !== "multi-asset" && descriptor.type !== "asset") ||
      (descriptor.type === "asset" && descriptor.isDeleted) ||
      !props.libraryId
    ) {
      return;
    }
    const assetIds = descriptor.type === "asset" ? [descriptor.assetId] : [...descriptor.assetIds];
    if (assetIds.length === 0) {
      return;
    }
    let cancelled = false;
    void (window as RendererWindow).serpent?.library
      ?.pendingAiAssets({ libraryId: props.libraryId, assetIds })
      .then((result) => {
        if (!cancelled && result.ok) {
          setAiPendingAssetIds(result.value.assetIds);
        }
      })
      .catch(() => {
        if (!cancelled) setAiPendingAssetIds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeDescriptorKey, activeContextMenu, props.libraryId]);

  useEffect(() => {
    const descriptor = activeContextMenu?.descriptor;
    if (
      !descriptor ||
      (descriptor.type !== "asset" && descriptor.type !== "multi-asset")
    ) {
      return;
    }
    const assetIds =
      descriptor.type === "asset" ? [descriptor.assetId] : [...descriptor.assetIds];
    let cancelled = false;
    void onLoadCollectionMemberships(assetIds)
      .then((rows) => {
        if (!cancelled) {
          setMemberIdsByCollection(indexMembershipsByCollection(rows));
        }
      })
      .catch(() => {
        // Fail closed: unknown membership → treat as non-members (add only).
        if (!cancelled) setMemberIdsByCollection(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [activeDescriptorKey, activeContextMenu, onLoadCollectionMemberships]);

  const pluginAssetMenuItems = usePluginMenuContributions(
    props.pluginApi,
    props.libraryId,
    "menus.asset",
    activeContextMenu?.descriptor.type === "asset"
      || activeContextMenu?.descriptor.type === "multi-asset",
    `${props.pluginContributionRefreshKey ?? ""}:${activeDescriptorKey}`,
    pluginContributionContext,
  );
  const pluginFolderMenuItems = usePluginMenuContributions(
    props.pluginApi,
    props.libraryId,
    "menus.folder",
    activeContextMenu?.descriptor.type === "folder",
    `${props.pluginContributionRefreshKey ?? ""}:${activeDescriptorKey}`,
    pluginContributionContext,
  );
  const singleSelection = activeContextMenu?.descriptor.type === "asset";
  const pluginAssetMenuPlacement = useMemo(
    () => placePluginMenuItemsAroundHost(
      singleSelection
        ? pluginAssetMenuItems.filter(item => item.pluginId !== "com.dolag.serpent.renamer" ||
            !["rename-selected", "rename-selected-en"].includes(item.commandId ?? ""))
        : pluginAssetMenuItems,
      HOST_MENU_ANCHORS,
      INLINE_HOST_ANCHORS,
    ),
    [pluginAssetMenuItems, singleSelection],
  );
  const pluginFolderMenuPlacement = useMemo(
    () => placePluginMenuItemsAroundHost(
      pluginFolderMenuItems,
      HOST_MENU_ANCHORS,
      INLINE_HOST_ANCHORS,
    ),
    [pluginFolderMenuItems],
  );
  const pluginCollectionMenuItems = usePluginMenuContributions(
    props.pluginApi,
    props.libraryId,
    "menus.collection",
    activeContextMenu?.descriptor.type === "organization",
    `${props.pluginContributionRefreshKey ?? ""}:${activeDescriptorKey}`,
    pluginContributionContext,
  );
  const pluginWorkspaceMenuItems = usePluginMenuContributions(
    props.pluginApi,
    props.libraryId,
    "menus.workspace",
    activeContextMenu?.descriptor.type === "workspace",
    `${props.pluginContributionRefreshKey ?? ""}:${activeDescriptorKey}`,
    pluginContributionContext,
  );

  const runPluginCommand = async (
    item: PluginMenuDescriptor,
    context: {
      assetIds?: string[];
      folderIds?: string[];
      collectionIds?: string[];
    },
  ) => {
    if (!props.pluginApi || !props.libraryId) return;
    let assetIds = context.assetIds;
    if (assetIds && assetIds.length > 1) {
      const selected = new Set(assetIds);
      const order = props.fetchPluginSelectionOrder
        ? await props.fetchPluginSelectionOrder()
        : props.assets.map(asset => asset.assetId);
      if (!order) return;
      const ordered = order.filter(id => selected.delete(id));
      assetIds = [...ordered, ...selected];
    }
    void runPluginMenuCommand(props.pluginApi, props.libraryId, item, {
      ...context,
      ...(assetIds ? { assetIds } : {}),
      assets: resolvePluginMenuAssets(props.assets, assetIds ?? []),
      contributionContext: pluginContributionContext,
    });
  };

  if (!activeContextMenu) return null;
  // Suppress a blank workspace menu when neither a built-in action nor a
  // plugin contribution is available. Late contributions can still appear.
  if (
    activeContextMenu.descriptor.type === "workspace" &&
    activeContextMenu.descriptor.folder === undefined &&
    pluginWorkspaceMenuItems.length === 0 &&
    !onToggleSidePanels
  ) {
    return null;
  }

  const ariaLabel =
    activeContextMenu.descriptor.type === "multi-asset"
      ? t("menu.batchAssetOps", {
          count: activeContextMenu.descriptor.assetIds.length,
        })
      : activeContextMenu.descriptor.type === "asset"
        ? t("menu.assetOps", {
            name: activeContextMenu.descriptor.displayName,
          })
        : activeContextMenu.descriptor.type === "organization"
          ? t("menu.collectionOps", {
              name: activeContextMenu.descriptor.name,
            })
          : activeContextMenu.descriptor.type === "folder"
            ? t("menu.folderOps", {
                name: activeContextMenu.descriptor.name,
              })
            : activeContextMenu.descriptor.type === "workspace"
              ? t("scope.workspace")
            : activeContextMenu.descriptor.type === "workspace-tab"
              ? activeContextMenu.descriptor.name
            : activeContextMenu.descriptor.type === "trash"
              ? t("scope.trash")
              : activeContextMenu.descriptor.type === "trashed-folder"
                ? t("menu.folderOps", {
                    name: activeContextMenu.descriptor.name,
                  })
                : t("menu.smartCollectionOps", {
                  name: activeContextMenu.descriptor.name,
                });

  return (
    <ContextMenuBackdrop>
      <ContextMenu
        ariaLabel={
          tagPicker
            ? tagPicker.mode === "assign"
              ? t("batch.assignTag")
              : t("batch.removeTag")
            : ariaLabel
        }
        position={activeContextMenu.position}
      >
        {tagPicker ? (
          <TagPickerMenu
            mode={tagPicker.mode}
            onPick={(tagId) => {
              if (tagPicker.mode === "assign") {
                const [singleAssetId] = tagPicker.assetIds;
                if (tagPicker.single && singleAssetId) {
                  onAssignTag(singleAssetId, tagId);
                } else {
                  onBatchAssignTag(tagId, tagPicker.assetIds);
                }
              } else {
                onBatchRemoveTag(tagId, tagPicker.assetIds);
              }
            }}
            tags={tags}
          />
        ) : (
          <>
        {activeContextMenu.descriptor.type === "workspace" && (() => {
          const desc = activeContextMenu.descriptor;
          if (desc.type !== "workspace") return null;
          const assetIds = desc.assetIds;
          const folder = desc.folder;
          return (
            <>
              {folder ? (
                <ContextMenuSection label={folder.name} labelCase="preserve" subject>
                  <NewItemsSubmenu
                    folderLabel={
                      isLibraryRootFolderId(folder.id)
                        ? t("command.folder.newFolder")
                        : t("command.folder.newSubfolder")
                    }
                    folderShortcut={
                      formatRuntimeShortcut(
                        "folder.create-subfolder",
                        isMac ? "mac" : "windows",
                      ) ?? undefined
                    }
                    onCreateFolder={() => onCreateSubfolder(folder.id)}
                    targetFolderId={
                      isLibraryRootFolderId(folder.id) ? null : folder.id
                    }
                    disabled={props.busy}
                    onCreateTextAsset={onCreateTextAsset}
                    onAddOnlineLink={onAddOnlineLink}
                  />
                  {canPaste && (
                    <ContextMenuItem
                      icon={<Icon name="clipboard" size={14} />}
                      label={t("command.folder.paste")}
                      shortcut={formatRuntimeShortcut("asset.paste", isMac ? "mac" : "windows") ?? undefined}
                      disabled={props.busy}
                      onAction={() => onPasteIntoFolder(folder.id)}
                    />
                  )}
                  <ContextMenuItem
                    icon={<Icon name="file" size={14} />}
                    label={`${t("toolbar.importFiles")}…`}
                    disabled={props.busy}
                    onAction={() => onImportIntoFolder("files", folder.id)}
                  />
                  <ContextMenuItem
                    icon={<Icon name="folder" size={14} />}
                    label={`${t("toolbar.importFolder")}…`}
                    disabled={props.busy}
                    onAction={() => onImportIntoFolder("folder", folder.id)}
                  />
                </ContextMenuSection>
              ) : (
                <ContextMenuSection>
                  <NewItemsSubmenu
                    folderLabel={t("command.folder.newFolder")}
                    onCreateFolder={() => onCreateSubfolder(LIBRARY_ROOT_FOLDER_ID)}
                    targetFolderId={null}
                    disabled={props.busy}
                    onCreateTextAsset={onCreateTextAsset}
                    onAddOnlineLink={onAddOnlineLink}
                  />
                </ContextMenuSection>
              )}
              <PluginMenuCommandsSection
                items={pluginWorkspaceMenuItems}
                label={t("contextMenu.pluginCommands")}
                onRun={(item) => runPluginCommand(
                  item,
                  assetIds === undefined || assetIds.length === 0
                    ? {}
                    : { assetIds: [...assetIds] },
                )}
              />
              {onToggleSidePanels ? (
                <ContextMenuSection>
                  <ContextMenuItem
                    icon={<Icon name={sidePanelsOpen ? "panel-left-close" : "panel-left"} size={14} />}
                    label={sidePanelsOpen ? t("shell.collapseSidePanels") : t("shell.expandSidePanels")}
                    shortcut={isMac ? "⌘B" : "Ctrl+B"}
                    onAction={onToggleSidePanels}
                  />
                </ContextMenuSection>
              ) : null}
            </>
          );
        })()}
        {activeContextMenu.descriptor.type === "workspace-tab" && (() => {
          const desc = activeContextMenu.descriptor;
          if (desc.type !== "workspace-tab") return null;
          return (
            <>
              <ContextMenuSection>
                {desc.canClose ? (
                  <ContextMenuItem
                    icon={<Icon name="close" size={14} />}
                    label={t("tabs.close")}
                    shortcut={formatRuntimeShortcut(
                      "workspace.close-tab",
                      isMac ? "mac" : "windows",
                    ) ?? undefined}
                    onAction={() => props.onCloseWorkspaceTab(desc.tabId)}
                  />
                ) : null}
                <ContextMenuItem
                  disabled={!desc.canCloseOthers}
                  icon={<Icon name="close" size={14} />}
                  label={t("tabs.closeOthers")}
                  onAction={() => props.onCloseOtherWorkspaceTabs(desc.tabId)}
                />
              </ContextMenuSection>
              {desc.entity ? (
                <ContextMenuSection>
                  <ContextMenuItem
                    icon={<Icon name={desc.entity.kind === "folder" ? "folder-tree" : "collection"} size={14} />}
                    label={
                      desc.entity.kind === "folder"
                        ? t("tabs.revealFolder")
                        : t("tabs.revealCollection")
                    }
                    onAction={() => props.onRevealWorkspaceTabEntity(desc.entity!)}
                  />
                  <ContextMenuItem
                    icon={<Icon name="copy" size={14} />}
                    label={t("tabs.copyName")}
                    onAction={() => props.onCopyWorkspaceTabName(desc.name)}
                  />
                  {desc.entity.kind === "folder" ? (
                    <>
                      <ContextMenuItem
                        icon={<Icon name="copy" size={14} />}
                        label={t("tabs.copyPath")}
                        onAction={() => onCopyFolderPath(desc.entity!.id)}
                      />
                      <ContextMenuItem
                        icon={<Icon name="external-link" size={14} />}
                        label={
                          isMac
                            ? t("command.folder.revealInFinder")
                            : t("command.folder.revealInExplorer")
                        }
                        shortcut={isMac ? "⌘⇧S" : "Ctrl+Shift+S"}
                        onAction={() => onOpenFolderInFileManager(desc.entity!.id)}
                      />
                    </>
                  ) : null}
                </ContextMenuSection>
              ) : null}
            </>
          );
        })()}
        {activeContextMenu.descriptor.type === "trash" && (
          <ContextMenuSection label={t("command.group.delete")}>
            <ContextMenuItem
              danger
              disabled={
                props.trashedAssetCount === 0 &&
                props.trashedFolderCount === 0
              }
              disabledReason={
                props.trashedAssetCount === 0 &&
                props.trashedFolderCount === 0
                  ? t("empty.trashTitle")
                  : undefined
              }
              icon={<Icon name="trash" size={14} />}
              label={t("toolbar.emptyTrash")}
              onAction={props.onEmptyTrash}
            />
          </ContextMenuSection>
        )}
        {activeContextMenu.descriptor.type === "trashed-folder" && (
          <ContextMenuSection label={t("command.group.trashActions")}>
            <ContextMenuItem
              icon={<Icon name="refresh" size={14} />}
              label={t("menu.restoreTrashedFolder")}
              onAction={() => {
                const desc = activeContextMenu.descriptor;
                if (desc.type !== "trashed-folder") return;
                props.onRestoreTrashedFolder(desc.tombstoneId, desc.name);
              }}
            />
          </ContextMenuSection>
        )}
        {activeContextMenu.descriptor.type === "smart-collection" && (() => {
          const desc = activeContextMenu.descriptor;
          if (desc.type !== "smart-collection") return null;
          // 0015-D: 静态项的标题/可见性由注册表 resolveMenu 求值；删除确认
          // （window.confirm）保留在命令的 run 内，danger 样式仍在 JSX 声明。
          const commandContext: SidebarCommandContext = {
            surface: "sidebar",
            locale,
            platform: isMac ? "mac" : "windows",
            selectedAssetIds: [],
            primaryAssetId: null,
            assetScope: "none",
            trashMode: false,
            menuKind: "smart-collection",
            subjectId: desc.id,
            subjectName: desc.name,
            linkedFolderResolved: false,
            actions: {
              openFolderInFileManager: onOpenFolderInFileManager,
              createSubfolder: onCreateSubfolder,
              importLinkedFolderInto: onImportLinkedFolderInto,
              renameFolder: onRenameFolder,
              openLinkedRules: onOpenLinkedRules,
              copyFolderPath: onCopyFolderPath,
              copyFolder: onCopyFolder,
              cutFolders: onCutFolders,
              pasteIntoFolder: onPasteIntoFolder,
              cloneFolder: onCloneFolder,
              expandFolderTree: onExpandFolderTree,
              collapseFolderTree: onCollapseFolderTree,
              moveFolder: onMoveFolder,
              findDuplicatesInFolder: onFindDuplicatesInFolder,
              trashManagedFolder: onTrashManagedFolder,
              deleteFolderFromDisk: (folderId, name) =>
                onDeleteFolderFromDisk({
                  folderId,
                  name,
                  locationKind: "managed",
                }),
              removeLinkedFolder: onRemoveLinkedFolder,
              convertLinkedFolder: onConvertLinkedFolder,
              renameOrganization: onRenameOrganization,
              createSubcollection: onCreateSubcollection,
              editCollectionDetails: onEditCollectionDetails,
              deleteOrganization: onDeleteOrganization,
              renameSmartCollection: onRenameSmartCollection,
              updateSmartCollection: onUpdateSmartCollection,
              deleteSmartCollection: onDeleteSmartCollection,
            },
          };
          const resolvedById = new Map(
            sidebarCommandRegistry
              .resolveMenu(commandContext)
              .map((item) => [item.id, item]),
          );
          const runSidebarCommand = (id: string) => {
            const item = resolvedById.get(id);
            if (!item || item.disabled) return;
            void sidebarCommandRegistry.get(id)?.run(commandContext);
          };
          const renameItem = resolvedById.get("smart-collection.rename");
          const updateQueryItem = resolvedById.get(
            "smart-collection.update-query",
          );
          const deleteItem = resolvedById.get("smart-collection.delete");
          return (
            <>
              <QuickAccessItem library={props.libraryId} items={[{ kind: "smart", id: desc.id }]} />
              {renameItem && (
                <ContextMenuItem
                  icon={<Icon name="smart" size={14} />}
                  label={renameItem.label}
                  shortcut={renameItem.shortcutLabel ?? undefined}
                  onAction={() => runSidebarCommand("smart-collection.rename")}
                />
              )}
              <ContextMenuSubmenu
                icon={<Icon name="palette" size={14} />}
                label={t("command.smartCollection.appearance")}
              >
                <EntityAppearancePicker
                  value={
                    smartCollections.find((collection) => collection.collectionId === desc.id)
                      ?.appearance ?? null
                  }
                  onChange={(appearance) =>
                    onSetEntityAppearance(
                      { kind: "smart-collection", id: desc.id },
                      appearance,
                    )
                  }
                />
              </ContextMenuSubmenu>
              {updateQueryItem && (
                <ContextMenuItem
                  icon={<Icon name="refresh" size={14} />}
                  label={updateQueryItem.label}
                  onAction={() =>
                    runSidebarCommand("smart-collection.update-query")
                  }
                />
              )}
              <ActionGroup icon={<Icon name="external-link" size={14} />} label={t("command.group.open")}>
                {onOpenSmartCollectionInNewTab && (
                  <ContextMenuItem
                    icon={<Icon name="external-link" size={14} />}
                    label={t("command.smartCollection.openInNewTab")}
                    onAction={() => onOpenSmartCollectionInNewTab(desc.id)}
                  />
                )}
                {onOpenSmartCollectionInNewWindow && (
                  <ContextMenuItem
                    icon={<Icon name="external-link" size={14} />}
                    label={t("command.smartCollection.openInNewWindow")}
                    onAction={() => onOpenSmartCollectionInNewWindow(desc.id)}
                  />
                )}
              </ActionGroup>
              {deleteItem && (
                <ContextMenuItem
                  icon={<Icon name="trash" size={14} />}
                  label={deleteItem.label}
                  shortcut={deleteItem.shortcutLabel ?? undefined}
                  danger
                  onAction={() => runSidebarCommand("smart-collection.delete")}
                />
              )}
            </>
          );
        })()}
        {activeContextMenu.descriptor.type === "organization" && (() => {
          const desc = activeContextMenu.descriptor;
          if (desc.type !== "organization") return null;
          // 0015-D: 合集分支三项恒可见；删除确认（window.confirm）保留在
          // 命令的 run 内，danger 样式仍在 JSX 声明。
          const commandContext: SidebarCommandContext = {
            surface: "sidebar",
            locale,
            platform: isMac ? "mac" : "windows",
            selectedAssetIds: [],
            primaryAssetId: null,
            assetScope: "none",
            trashMode: false,
            menuKind: "organization",
            subjectId: desc.id,
            subjectName: desc.name,
            linkedFolderResolved: false,
            actions: {
              openFolderInFileManager: onOpenFolderInFileManager,
              createSubfolder: onCreateSubfolder,
              importLinkedFolderInto: onImportLinkedFolderInto,
              renameFolder: onRenameFolder,
              openLinkedRules: onOpenLinkedRules,
              copyFolderPath: onCopyFolderPath,
              copyFolder: onCopyFolder,
              cutFolders: onCutFolders,
              pasteIntoFolder: onPasteIntoFolder,
              cloneFolder: onCloneFolder,
              expandFolderTree: onExpandFolderTree,
              collapseFolderTree: onCollapseFolderTree,
              moveFolder: onMoveFolder,
              findDuplicatesInFolder: onFindDuplicatesInFolder,
              trashManagedFolder: onTrashManagedFolder,
              deleteFolderFromDisk: (folderId, name) =>
                onDeleteFolderFromDisk({
                  folderId,
                  name,
                  locationKind: "managed",
                }),
              removeLinkedFolder: onRemoveLinkedFolder,
              convertLinkedFolder: onConvertLinkedFolder,
              renameOrganization: onRenameOrganization,
              createSubcollection: onCreateSubcollection,
              editCollectionDetails: onEditCollectionDetails,
              deleteOrganization: onDeleteOrganization,
              renameSmartCollection: onRenameSmartCollection,
              updateSmartCollection: onUpdateSmartCollection,
              deleteSmartCollection: onDeleteSmartCollection,
            },
          };
          const resolvedById = new Map(
            sidebarCommandRegistry
              .resolveMenu(commandContext)
              .map((item) => [item.id, item]),
          );
          const runSidebarCommand = (id: string) => {
            const item = resolvedById.get(id);
            if (!item || item.disabled) return;
            void sidebarCommandRegistry.get(id)?.run(commandContext);
          };
          const renameItem = resolvedById.get("collection.rename");
          const createSubcollectionItem = resolvedById.get(
            "collection.create-subcollection",
          );
          const editDetailsItem = resolvedById.get("collection.edit-details");
          const deleteItem = resolvedById.get("collection.delete");
          return (
            <>
              <QuickAccessItem library={props.libraryId} items={[{ kind: "collection", id: desc.id }]} />
              {createSubcollectionItem && (
                <ContextMenuItem
                  icon={<Icon name="collection" size={14} />}
                  label={createSubcollectionItem.label}
                  shortcut={createSubcollectionItem.shortcutLabel ?? undefined}
                  onAction={() =>
                    runSidebarCommand("collection.create-subcollection")
                  }
                />
              )}
              {renameItem && (
                <ContextMenuItem
                  icon={<Icon name="collection" size={14} />}
                  label={renameItem.label}
                  shortcut={renameItem.shortcutLabel ?? undefined}
                  onAction={() => runSidebarCommand("collection.rename")}
                />
              )}
              <ContextMenuSubmenu
                icon={<Icon name="palette" size={14} />}
                label={t("command.collection.appearance")}
              >
                <EntityAppearancePicker
                  value={
                    collections.find((collection) => collection.collectionId === desc.id)
                      ?.appearance ?? null
                  }
                  onChange={(appearance) =>
                    onSetEntityAppearance(
                      { kind: "collection", id: desc.id },
                      appearance,
                    )
                  }
                />
              </ContextMenuSubmenu>
              {editDetailsItem && (
                <ContextMenuItem
                  icon={<Icon name="info" size={14} />}
                  label={editDetailsItem.label}
                  onAction={() => runSidebarCommand("collection.edit-details")}
                />
              )}
              <ActionGroup icon={<Icon name="external-link" size={14} />} label={t("command.group.open")}>
                {onOpenCollectionInNewTab && (
                  <ContextMenuItem
                    icon={<Icon name="external-link" size={14} />}
                    label={t("command.collection.openInNewTab")}
                    onAction={() => onOpenCollectionInNewTab(desc.id)}
                  />
                )}
                {onOpenCollectionInNewWindow && (
                  <ContextMenuItem
                    icon={<Icon name="external-link" size={14} />}
                    label={t("command.collection.openInNewWindow")}
                    onAction={() => onOpenCollectionInNewWindow(desc.id)}
                  />
                )}
              </ActionGroup>
              {deleteItem && (
                <ContextMenuItem
                  icon={<Icon name="trash" size={14} />}
                  label={deleteItem.label}
                  shortcut={deleteItem.shortcutLabel ?? undefined}
                  danger
                  onAction={() => runSidebarCommand("collection.delete")}
                />
              )}
              <PluginMenuCommandsSection
                items={pluginCollectionMenuItems}
                label={t("contextMenu.pluginCommands")}
                onRun={(item) => runPluginCommand(item, { collectionIds: [desc.id] })}
              />
            </>
          );
        })()}
        {activeContextMenu.descriptor.type === "folder" && (() => {
          const desc = activeContextMenu.descriptor;
          if (desc.type !== "folder") return null;
          // REQ-MENU-006: open/copy-path apply to managed and linked folders.
          // Offline linked roots disable the path actions, mirroring the
          // unavailable-asset convention (disabled + reason, not an error).
          // 0015-D: 标题/可见性/禁用原因由注册表 resolveMenu 求值；此处把
          // descriptor 与 linkedFolders 解析结果组装成 SidebarCommandContext。
          const isLinkedChild =
            desc.locationKind === "linked" &&
            desc.linkedRelativePath !== undefined;
          const linkedFolder =
            desc.locationKind === "linked"
              ? linkedFolders.find((folder) => folder.folderId === desc.folderId)
              : undefined;
          // Linked child rows are virtual ids.  Actions that operate on the
          // selected directory (create, rename, paste and copy) must receive
          // that virtual scope, while disk-delete/trash still need the root
          // id plus the relative path below.
          const commandSubjectId =
            desc.locationKind === "linked"
              ? linkedRevealFolderId(desc.folderId, desc.linkedRelativePath)
              : desc.folderId;
          const commandContext: SidebarCommandContext = {
            surface: "sidebar",
            locale,
            platform: isMac ? "mac" : "windows",
            selectedAssetIds: [],
            primaryAssetId: null,
            assetScope: "none",
            trashMode: false,
            menuKind: "folder",
            subjectId: commandSubjectId,
            subjectName: desc.name,
            locationKind: desc.locationKind,
            status: desc.status,
            linkedFolderResolved: linkedFolder !== undefined,
            linkedFolder,
            isLinkedRoot: desc.locationKind === "linked" ? !isLinkedChild : undefined,
            linkedRelativePath: desc.linkedRelativePath,
            isLibraryRoot: desc.isLibraryRoot === true,
            actions: {
              openFolderInFileManager: onOpenFolderInFileManager,
              createSubfolder: onCreateSubfolder,
              importLinkedFolderInto: onImportLinkedFolderInto,
              renameFolder: onRenameFolder,
              openLinkedRules: onOpenLinkedRules,
              copyFolderPath: onCopyFolderPath,
              copyFolder: onCopyFolder,
              cutFolders: onCutFolders,
              pasteIntoFolder: onPasteIntoFolder,
              cloneFolder: onCloneFolder,
              expandFolderTree: onExpandFolderTree,
              collapseFolderTree: onCollapseFolderTree,
              moveFolder: onMoveFolder,
              findDuplicatesInFolder: onFindDuplicatesInFolder,
              trashManagedFolder: onTrashManagedFolder,
              deleteFolderFromDisk: (_folderId, name) =>
                onDeleteFolderFromDisk({
                  folderId: desc.folderId,
                  name,
                  locationKind: desc.locationKind,
                  linkedRelativePath: desc.linkedRelativePath,
                }),
              removeLinkedFolder: onRemoveLinkedFolder,
              convertLinkedFolder: onConvertLinkedFolder,
              renameOrganization: onRenameOrganization,
              createSubcollection: onCreateSubcollection,
              editCollectionDetails: onEditCollectionDetails,
              deleteOrganization: onDeleteOrganization,
              renameSmartCollection: onRenameSmartCollection,
              updateSmartCollection: onUpdateSmartCollection,
              deleteSmartCollection: onDeleteSmartCollection,
            },
          };
          const resolvedById = new Map(
            sidebarCommandRegistry
              .resolveMenu(commandContext)
              .map((item) => [item.id, item]),
          );
          const runSidebarCommand = (id: string) => {
            const item = resolvedById.get(id);
            if (!item || item.disabled) return;
            void sidebarCommandRegistry.get(id)?.run(commandContext);
          };
          const openInFileManagerItem = resolvedById.get(
            "folder.open-in-file-manager",
          );
          const createSubfolderItem = resolvedById.get(
            "folder.create-subfolder",
          );
          const expandAllItem = resolvedById.get("folder.expand-all");
          const collapseAllItem = resolvedById.get("folder.collapse-all");
          const importLinkedItem = resolvedById.get("folder.import-linked");
          const renameItem = resolvedById.get("folder.rename");
          const linkedRulesItem = resolvedById.get("folder.linked-rules");
          const copyPathItem = resolvedById.get("folder.copy-path");
          const findDuplicatesItem = resolvedById.get("folder.find-duplicates");
          const cutFolderItem = resolvedById.get("folder.cut");
          const copyItem = resolvedById.get("folder.copy");
          const pasteItem = resolvedById.get("folder.paste");
          const cloneItem = resolvedById.get("folder.clone");
          const trashItem = resolvedById.get("folder.move-to-trash");
          const deleteFromDiskItem = resolvedById.get(
            "folder.delete-from-disk",
          );
          const removeFromLibraryItem = resolvedById.get(
            "folder.remove-from-library",
          );
          // Serpent-316493 follow-up: the library root has no managed_folders
          // row, so plugin folder commands (which receive a folder id) are not
          // offered for the blank-area menu.
          const folderPluginItems = (
            group: "open" | "organize" | "delete",
            placement: "before" | "after",
          ) =>
            desc.isLibraryRoot
              ? []
              : pluginItemsForHostGroup(pluginFolderMenuPlacement, group, placement);
          return (
            <>
              {/* Serpent-a6c516: name the subject — the root has no row of its
                  own in the menu, so the panel's blank area / root row menu
                  starts by saying what it acts on. Quiet caption weight: the
                  shared summary class is the emphasized multi-select style. */}
              {desc.isLibraryRoot && (
                <div className="context-menu-selection-summary context-menu-subject">
                  {t("menu.libraryRoot")}
                </div>
              )}
              <ContextMenuSection label={t("command.group.folders")}>
                {!desc.isLibraryRoot && <QuickAccessItem library={props.libraryId} items={[{ kind: "folder", id: commandSubjectId }]} />}
                <PluginMenuItems
                  items={folderPluginItems("organize", "before")}
                  onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                />
                <NewItemsSubmenu
                  folderMenu
                  linkedFolder={importLinkedItem ? {
                    label: importLinkedItem.label,
                    create: () => runSidebarCommand("folder.import-linked"),
                  } : undefined}
                  folderLabel={createSubfolderItem?.label}
                  folderShortcut={createSubfolderItem?.shortcutLabel ?? undefined}
                  onCreateFolder={
                    createSubfolderItem
                      ? () => runSidebarCommand("folder.create-subfolder")
                      : undefined
                  }
                  targetFolderId={desc.isLibraryRoot ? null : desc.folderId}
                  disabled={
                    props.busy ||
                    (desc.locationKind === "linked" && desc.status === "offline")
                  }
                  onCreateTextAsset={onCreateTextAsset}
                  onAddOnlineLink={onAddOnlineLink}
                />
                <ActionGroup icon={<Icon name="folder-tree" size={14} />} label={t("contextMenu.expandCollapse")}>
                  {expandAllItem && (
                    <ContextMenuItem
                      icon={<Icon name="folders" size={14} />}
                      label={expandAllItem.label}
                      onAction={() => runSidebarCommand("folder.expand-all")}
                    />
                  )}
                  {collapseAllItem && (
                    <ContextMenuItem
                      icon={<Icon name="folder-tree" size={14} />}
                      label={collapseAllItem.label}
                      onAction={() => runSidebarCommand("folder.collapse-all")}
                    />
                  )}
                </ActionGroup>
                {renameItem && (
                  <>
                    <PluginMenuItems
                      items={pluginItemsAtHostAnchor(pluginFolderMenuPlacement, "folder.rename", "before")}
                      onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                    />
                    <ContextMenuItem
                      icon={<Icon name="edit" size={14} />}
                      label={renameItem.label}
                      shortcut={renameItem.shortcutLabel ?? undefined}
                      onAction={() => runSidebarCommand("folder.rename")}
                    />
                    {!desc.isLibraryRoot && (
                      <ContextMenuSubmenu icon={<Icon name="palette" size={14} />} label={t("contextMenu.style")}>
                        {(desc.locationKind === "managed" || !desc.linkedRelativePath) && (
                          <ContextMenuSection label={t("command.folder.appearance")}>
                            <EntityAppearancePicker
                              value={
                                desc.locationKind === "linked"
                                  ? linkedFolders.find((folder) => folder.folderId === desc.folderId)
                                      ?.appearance ?? null
                                  : managedFolders.find((folder) => folder.folderId === desc.folderId)
                                      ?.appearance ?? null
                              }
                              onChange={(appearance) =>
                                onSetEntityAppearance(
                                  {
                                    kind:
                                      desc.locationKind === "linked"
                                        ? "linked-folder"
                                        : "managed-folder",
                                    id: desc.folderId,
                                  },
                                  appearance,
                                )
                              }
                            />
                          </ContextMenuSection>
                        )}
                        <FolderCoverMenuItems
                          folderIds={[commandSubjectId]}
                          customFolderCoverIds={customFolderCoverIds}
                          onChooseFromFile={onChooseFolderCover}
                          onChooseFromLibrary={onChooseFolderCoverFromLibrary}
                          onClear={onClearFolderCover}
                        />
                      </ContextMenuSubmenu>
                    )}
                    <PluginMenuItems
                      items={pluginItemsAtHostAnchor(pluginFolderMenuPlacement, "folder.rename", "after")}
                      onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                    />
                  </>
                )}
                {linkedRulesItem && (
                  <ContextMenuItem
                    icon={<Icon name="link" size={14} />}
                    label={linkedRulesItem.label}
                    onAction={() => runSidebarCommand("folder.linked-rules")}
                  />
                )}
                {cutFolderItem && (
                  <ContextMenuItem icon={<Icon name="scissors" size={14} />} label={cutFolderItem.label}
                    disabled={cutFolderItem.disabled} disabledReason={cutFolderItem.disabledReason ?? undefined}
                    shortcut={cutFolderItem.shortcutLabel ?? undefined} onAction={() => runSidebarCommand("folder.cut")} />
                )}
                {copyItem && (
                  <ContextMenuItem
                    icon={<Icon name="clipboard" size={14} />}
                    label={copyItem.label}
                    disabled={copyItem.disabled}
                    disabledReason={copyItem.disabledReason ?? undefined}
                    shortcut={copyItem.shortcutLabel ?? undefined}
                    onAction={() => runSidebarCommand("folder.copy")}
                  />
                )}
                {canPaste && pasteItem && (
                  <ContextMenuItem
                    icon={<Icon name="clipboard" size={14} />}
                    label={pasteItem.label}
                    shortcut={pasteItem.shortcutLabel ?? undefined}
                    onAction={() => runSidebarCommand("folder.paste")}
                  />
                )}
                {cloneItem && (
                  <ContextMenuItem
                    icon={<Icon name="folder" size={14} />}
                    label={cloneItem.label}
                    onAction={() => runSidebarCommand("folder.clone")}
                  />
                )}
                {openInFileManagerItem && (
                  <ContextMenuItem
                    icon={<Icon name="folder" size={14} />}
                    label={openInFileManagerItem.label}
                    disabled={openInFileManagerItem.disabled}
                    disabledReason={
                      openInFileManagerItem.disabledReason ?? undefined
                    }
                    onAction={() =>
                      runSidebarCommand("folder.open-in-file-manager")
                    }
                    shortcut={openInFileManagerItem.shortcutLabel ?? undefined}
                  />
                )}
                {copyPathItem && (
                  <ContextMenuItem
                    icon={<Icon name="file" size={14} />}
                    label={copyPathItem.label}
                    shortcut={copyPathItem.shortcutLabel ?? undefined}
                    disabled={copyPathItem.disabled}
                    disabledReason={copyPathItem.disabledReason ?? undefined}
                    onAction={() => runSidebarCommand("folder.copy-path")}
                  />
                )}
                {findDuplicatesItem && (
                  <ContextMenuItem
                    icon={<Icon name="search" size={14} />}
                    label={findDuplicatesItem.label}
                    disabled={findDuplicatesItem.disabled}
                    disabledReason={findDuplicatesItem.disabledReason ?? undefined}
                    onAction={() => runSidebarCommand("folder.find-duplicates")}
                  />
                )}
                <PluginMenuItems
                  items={folderPluginItems("organize", "after")}
                  onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                />
                {/* Serpent-a6c516: the library root cannot be ignored — it has
                    no managed folder row, so this entry would build an ignore
                    rule from the menu's own label instead of a real path. */}
                {!desc.isLibraryRoot && (
                  <ContextMenuItem
                    icon={<Icon name="close" size={14} />}
                    label={t("menu.ignoreFolder")}
                    onAction={() => {
                      const managed = desc.locationKind === "managed"
                        ? managedFolders.find((folder) => folder.folderId === desc.folderId)
                        : undefined;
                      const linkedRef = desc.locationKind === "linked"
                        ? parseLinkedVirtualFolderId(desc.folderId)
                        : null;
                      onSetIgnore({
                        locationKind: desc.locationKind,
                        linkedFolderId: desc.locationKind === "linked"
                          ? linkedRef?.linkedFolderId ?? desc.folderId
                          : null,
                        relativePath: desc.locationKind === "linked"
                          ? desc.linkedRelativePath ?? linkedRef?.relativePath ?? ""
                          : managed?.relativePath ?? desc.name,
                        pathKind: "folder",
                        ignored: true,
                        name: desc.name,
                      });
                    }}
                  />
                )}
              </ContextMenuSection>
              {(onOpenFolderInNewTab || onOpenFolderInNewWindow ||
                folderPluginItems("open", "before").length > 0 || folderPluginItems("open", "after").length > 0) && (
                <ContextMenuSection label={t("command.group.open")}>
                  <PluginMenuItems
                    items={folderPluginItems("open", "before")}
                    onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                  />
                  <ActionGroup icon={<Icon name="external-link" size={14} />} label={t("command.group.open")}>
                    {onOpenFolderInNewTab && (
                      <ContextMenuItem
                        icon={<Icon name="external-link" size={14} />}
                        label={t("command.folder.openInNewTab")}
                        disabled={desc.locationKind === "linked" && desc.status === "offline"}
                        disabledReason={
                          desc.locationKind === "linked" && desc.status === "offline"
                            ? t("command.reason.linkedOffline")
                            : undefined
                        }
                        shortcut={isMac ? "⌘⇧Click" : "Ctrl+Shift+Click"}
                        onAction={() =>
                          onOpenFolderInNewTab(desc.isLibraryRoot ? "root" : commandSubjectId)
                        }
                      />
                    )}
                    {onOpenFolderInNewWindow && (
                      <ContextMenuItem
                        icon={<Icon name="external-link" size={14} />}
                        label={t("command.folder.openInNewWindow")}
                        disabled={desc.locationKind === "linked" && desc.status === "offline"}
                        disabledReason={
                          desc.locationKind === "linked" && desc.status === "offline"
                            ? t("command.reason.linkedOffline")
                            : undefined
                        }
                        onAction={() =>
                          onOpenFolderInNewWindow(desc.isLibraryRoot ? "root" : commandSubjectId)
                        }
                      />
                    )}
                  </ActionGroup>
                  <PluginMenuItems
                    items={folderPluginItems("open", "after")}
                    onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                  />
                </ContextMenuSection>
              )}
              {(trashItem
                || deleteFromDiskItem
                || removeFromLibraryItem
                || folderPluginItems("delete", "before").length > 0
                || folderPluginItems("delete", "after").length > 0) && (
                <ContextMenuSection label={t("command.group.delete")}>
                  <PluginMenuItems
                    items={folderPluginItems("delete", "before")}
                    onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                  />
                  {trashItem && (
                    <ContextMenuItem
                      icon={<Icon name="trash" size={14} />}
                      label={trashItem.label}
                      shortcut={trashItem.shortcutLabel ?? undefined}
                      danger
                      disabled={trashItem.disabled}
                      disabledReason={trashItem.disabledReason ?? undefined}
                      onAction={() => runSidebarCommand("folder.move-to-trash")}
                    />
                  )}
                  {/* 2026-09-15 用户要求：链接文件夹的「移除链接文件夹」排在「强制从硬盘删除」之前
                      ——移除只删链接记录（可再次导入），比永久删除更安全，因此放在前面。 */}
                  {removeFromLibraryItem && (
                    <ContextMenuItem
                      icon={<Icon name="trash" size={14} />}
                      label={removeFromLibraryItem.label}
                      danger
                      onAction={() =>
                        runSidebarCommand("folder.remove-from-library")
                      }
                    />
                  )}
                  {deleteFromDiskItem && (
                    <ContextMenuItem
                      icon={<Icon name="trash" size={14} />}
                      label={deleteFromDiskItem.label}
                      shortcut={deleteFromDiskItem.shortcutLabel ?? undefined}
                      danger
                      disabled={deleteFromDiskItem.disabled}
                      disabledReason={
                        deleteFromDiskItem.disabledReason ?? undefined
                      }
                      onAction={() =>
                        runSidebarCommand("folder.delete-from-disk")
                      }
                    />
                  )}
                  <PluginMenuItems
                    items={folderPluginItems("delete", "after")}
                    onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
                  />
                </ContextMenuSection>
              )}
              <PluginMenuCommandsSection
                items={pluginItemsOutsideHostGroups(pluginFolderMenuPlacement)}
                label={t("contextMenu.pluginCommands")}
                onRun={(item) => runPluginCommand(item, { folderIds: [desc.folderId] })}
              />
            </>
          );
        })()}
        {activeContextMenu.descriptor.type === "multi-asset" &&
          (() => {
            const descriptor = activeContextMenu.descriptor;
            const targetAssetIds = [...descriptor.assetIds];
            const addToCollectionLabel = t("menu.addToCollectionCount", {
              count: targetAssetIds.length,
            });
            const targetFolderIds = [...(descriptor.folderIds ?? [])];
            const targetIdSet = new Set(targetAssetIds);
            const targetAssets = assets.filter((asset) =>
              targetIdSet.has(asset.assetId),
            );
            // REQ-MENU-004 / Serpent-koy: process/skip counts + reasons from a
            // pure module (folders join trash/disk-delete; move skips them).
            const skipReport = buildMultiAssetMenuSkipReport(
              targetAssetIds,
              targetAssets,
              targetFolderIds,
              menuSkipScope,
            );
            const trashAssetIds = [...skipReport.trash.processAssetIds];
            const linkedIdSet = new Set(
              targetAssets
                .filter((asset) => asset.locationKind === "linked")
                .map((asset) => asset.assetId),
            );
            const linkedAssetIds = trashAssetIds.filter((assetId) =>
              linkedIdSet.has(assetId),
            );
            const managedAssetIds = trashAssetIds.filter(
              (assetId) => !linkedIdSet.has(assetId),
            );
            const availableManagedAssetIds = [
              ...skipReport.move.processAssetIds,
            ];
            const loadedAvailableIds = targetAssets
              .filter((asset) => asset.availability === "available")
              .map((asset) => asset.assetId);
            const loadedAvailableSet = new Set(loadedAvailableIds);
            const availableAssetIds = [
              ...loadedAvailableIds,
              ...availableManagedAssetIds.filter(
                (assetId) => !loadedAvailableSet.has(assetId),
              ),
            ];
            const processFolderIds = [...skipReport.trash.processFolderIds];
            const moveFolderIds = [...skipReport.move.processFolderIds];
            // Serpent-d7acfa：多选文件夹的「设置图标 / 忽略」资格与跳过原因由
            // folder-batch-actions 统一计算（链接子目录、资源库根等会被跳过）。
            const linkedRootFolders = linkedFolders.map((folder) => ({
              folderId: folder.folderId,
              name: folder.displayName,
              relativePath: folder.relativePath ?? "",
            }));
            const appearancePlan = planFolderBatch({
              folderIds: targetFolderIds,
              managedFolders,
              linkedFolders: linkedRootFolders,
              action: "appearance",
            });
            const coverPlan = planFolderBatch({
              folderIds: targetFolderIds,
              managedFolders,
              linkedFolders: linkedRootFolders,
              action: "cover",
            });
            const ignorePlan = planFolderBatch({
              folderIds: targetFolderIds,
              managedFolders,
              linkedFolders: linkedRootFolders,
              action: "ignore",
            });
            const allTrashed = skipReport.allTrashed;
            const canCreateImageSequence = canCreateImageSequenceFromSelection({
              selectedCount: targetAssetIds.length,
              loadedSelectedAssets: targetAssets,
            });
            const sequenceIdsToDissolve = targetAssets
              .map((asset) => asset.sequence?.sequenceId)
              .filter((sequenceId): sequenceId is string => sequenceId !== undefined);
            const canDissolveImageSequences =
              targetAssets.length === targetAssetIds.length &&
              targetAssets.length > 0 &&
              sequenceIdsToDissolve.length === targetAssets.length;
            const skipFooter = formatMultiAssetMenuSkipFooter(
              skipReport,
              locale,
            );
            const multiAssetPluginPlacement = placeMultiAssetPluginMenuItems(
              pluginAssetMenuPlacement,
            );

            // 0015-C: 静态项的标题/快捷键/可见性/禁用原因由注册表 resolveMenu
            // 求值；此处把每次打开时算出的集合与 props 组装成
            // AssetMultiCommandContext。动态行（批量合集、外部目录）保持内联；
            // 跳过报告由 menu-skip-report 生成简洁页脚。
            const commandContext: AssetMultiCommandContext = {
              surface: "asset-multi",
              locale,
              platform: isMac ? "mac" : "windows",
              selectedAssetIds: targetAssetIds,
              primaryAssetId: null,
              assetScope: "multi",
              trashMode: allTrashed,
              selectionCount: skipReport.selectionCount,
              aiPendingAssetIds,
              managedCount: managedAssetIds.length,
              availableManagedCount: availableManagedAssetIds.length,
              linkedCount: linkedAssetIds.length,
              linkedAssetIds,
              folderCount: moveFolderIds.length,
              processFolderIds: moveFolderIds,
              cutFolderIds: moveFolderIds.filter(id => managedFolders.some(folder => folder.folderId === id)),
              trashedAll: allTrashed,
              managedAssetIds,
              availableManagedAssetIds,
              availableAssetIds,
              pasteTargetFolderId,
              appearanceFolderTargets: appearancePlan.targets,
              ignoreFolderTargets: ignorePlan.targets,
              actions: {
                openAssignTagPicker: (assetIds) =>
                  setTagPicker({ mode: "assign", assetIds, single: false }),
                openRemoveTagPicker: (assetIds) =>
                  setTagPicker({ mode: "remove", assetIds, single: false }),
                copyFiles: onCopyAssetFiles,
                cutFiles: onCutAssetFiles,
                pasteIntoFolder: onPasteIntoFolder,
                moveToFolder: onMoveToFolder,
                moveToTrash: (assetIds, folderIds) =>
                  onTrash(assetIds, folderIds ?? processFolderIds),
                deleteFromDisk: (assetIds, folderIds) =>
                  onDeleteFromDisk(assetIds, folderIds ?? processFolderIds),
                restore: onRestore,
                deletePermanent: onPermanentDelete,
                clearSelection: onClearSelection,
                aiAnalyze: (assetIds) => {
                  const primary = assetIds[0];
                  if (!primary) return;
                  onAnalyze(primary, assetIds);
                },
                clearAiContent: onClearAiContent,
                setFolderAppearance: (targets, appearance) => {
                  for (const target of targets) {
                    onSetEntityAppearance(
                      { kind: target.kind, id: target.folderId },
                      appearance,
                    );
                  }
                },
                ignoreSelection: ({ assetIds, folderTargets }) => {
                  const assetById = new Map(
                    assets.map((asset) => [asset.assetId, asset]),
                  );
                  for (const assetId of assetIds) {
                    const asset = assetById.get(assetId);
                    if (!asset) continue;
                    onSetIgnore({
                      locationKind: asset.locationKind,
                      linkedFolderId: asset.linkedFolderId ?? null,
                      relativePath: asset.relativeFilePath,
                      pathKind: "asset",
                      ignored: true,
                      name: asset.displayName,
                    });
                  }
                  for (const target of folderTargets) {
                    const linkedRef = parseLinkedVirtualFolderId(target.folderId);
                    onSetIgnore({
                      locationKind:
                        target.kind === "linked-folder" ? "linked" : "managed",
                      linkedFolderId:
                        target.kind === "linked-folder"
                          ? linkedRef?.linkedFolderId ?? target.folderId
                          : null,
                      relativePath: target.relativePath,
                      pathKind: "folder",
                      ignored: true,
                      name: target.name,
                    });
                  }
                },
              },
            };
            const resolvedById = new Map(
              assetMultiCommandRegistry
                .resolveMenu(commandContext)
                .map((item) => [item.id, item]),
            );
            const runMultiCommand = (id: string) => {
              const item = resolvedById.get(id);
              if (!item || item.disabled) return;
              void assetMultiCommandRegistry.get(id)?.run(commandContext);
            };
            const restoreItem = resolvedById.get("assets.restore");
            const deletePermanentItem = resolvedById.get(
              "assets.delete-permanent",
            );
            const assignTagItem = resolvedById.get("assets.assign-tag");
            const removeTagItem = resolvedById.get("assets.remove-tag");
            const allPending = targetAssetIds.length > 0 && aiPendingAssetIds.length === targetAssetIds.length;
            const aiAnalyzeMissingItem = allPending ? undefined : resolvedById.get("assets.ai-analyze-pending");
            const aiAnalyzeItem = resolvedById.get("assets.ai-analyze");
            const clearAiContentItem = allPending ? undefined : resolvedById.get("assets.clear-ai-content");
            const moveToFolderItem = resolvedById.get("assets.move-to-folder");
            const appearanceItem = resolvedById.get("assets.appearance");
            const ignoreItem = resolvedById.get("assets.ignore");
            const copyItem = resolvedById.get("assets.copy");
            const cutItem = resolvedById.get("assets.cut");
            const pasteItem = resolvedById.get("assets.paste");
            const moveToTrashItem = resolvedById.get("assets.move-to-trash");
            const deleteFromDiskItem = resolvedById.get(
              "assets.delete-from-disk",
            );
            const clearSelectionItem = resolvedById.get(
              "assets.clear-selection",
            );
            const addableCollectionIds = memberIdsByCollection
              ? new Set(
                  collections
                    .filter(
                      (collection) =>
                        resolveCollectionMenuForSelection(
                          targetAssetIds,
                          collection.collectionId,
                          memberIdsByCollection,
                        ).showAdd,
                    )
                    .map((collection) => collection.collectionId),
                )
              : null;
            const removableCollectionIds = memberIdsByCollection
              ? new Set(
                  collections
                    .filter(
                      (collection) =>
                        resolveCollectionMenuForSelection(
                          targetAssetIds,
                          collection.collectionId,
                          memberIdsByCollection,
                        ).showRemove,
                    )
                    .map((collection) => collection.collectionId),
                )
              : null;

            return (
              <>
                <div className="context-menu-selection-summary">
                  {t("common.selectedCount", {
                    count: skipReport.selectionCount,
                  })}
                </div>
                {allTrashed ? (
                  <ContextMenuSection label={t("command.group.trashActions")}>
                    {restoreItem && (
                      <ContextMenuItem
                        icon={<Icon name="upload" size={14} />}
                        label={restoreItem.label}
                        onAction={() => runMultiCommand("assets.restore")}
                      />
                    )}
                    {deletePermanentItem && (
                      <ContextMenuItem
                        icon={<Icon name="trash" size={14} />}
                        label={deletePermanentItem.label}
                        danger
                        onAction={() =>
                          runMultiCommand("assets.delete-permanent")
                        }
                      />
                    )}
                  </ContextMenuSection>
                ) : (
                  <>
                {skipFooter && (
                  <div className="context-menu-scope-note" role="note">
                    {skipFooter}
                  </div>
                )}
            {(targetAssetIds.length > 0 &&
              (aiAnalyzeMissingItem || aiAnalyzeItem || clearAiContentItem)) && (
              <ContextMenuSection label={t("command.group.metadata")}>
                <ActionGroup icon={<Icon name="smart" size={14} />} label={t("command.asset.aiAnalyze")}>
                  {aiAnalyzeMissingItem && (
                    <ContextMenuItem
                      icon={<Icon name="smart" size={14} />}
                      label={
                        !canAnalyze
                          ? `${aiAnalyzeMissingItem.label}${t("command.reason.aiDisconnectedSuffix")}`
                          : aiAnalyzeMissingItem.label
                      }
                      disabled={aiAnalyzeMissingItem.disabled || !canAnalyze}
                      disabledReason={
                        !canAnalyze
                          ? t("command.reason.aiSetupHint")
                          : (aiAnalyzeMissingItem.disabledReason ?? undefined)
                      }
                      onAction={() => runMultiCommand("assets.ai-analyze-pending")}
                    />
                  )}
                  {aiAnalyzeItem && (
                    <ContextMenuItem
                      icon={
                        <Icon
                          name={aiDisconnected ? "link-off" : "smart"}
                          size={14}
                        />
                      }
                      label={
                        !canAnalyze
                          ? `${aiAnalyzeItem.label}${t("command.reason.aiDisconnectedSuffix")}`
                          : aiAnalyzeItem.label
                      }
                      disabled={aiAnalyzeItem.disabled || !canAnalyze}
                      disabledReason={
                        !canAnalyze
                          ? t("command.reason.aiSetupHint")
                          : (aiAnalyzeItem.disabledReason ?? undefined)
                      }
                      onAction={() => runMultiCommand("assets.ai-analyze")}
                    />
                  )}
                  {clearAiContentItem && (
                    <ContextMenuItem
                      icon={<Icon name="close" size={14} />}
                      label={clearAiContentItem.label}
                      disabled={clearAiContentItem.disabled}
                      disabledReason={clearAiContentItem.disabledReason ?? undefined}
                      onAction={() => runMultiCommand("assets.clear-ai-content")}
                    />
                  )}
                </ActionGroup>
              </ContextMenuSection>
            )}
            {pluginItemsOutsideHostGroups(pluginAssetMenuPlacement).length > 0 && (
              <PluginMenuCommandsSection
                items={pluginItemsOutsideHostGroups(pluginAssetMenuPlacement)}
                label={t("contextMenu.pluginCommands")}
                onRun={(item) => runPluginCommand(item, { assetIds: targetAssetIds })}
              />
            )}
            {/* Serpent-d7acfa：只选文件夹卡片时同样要有组织区（移动到文件夹 /
                设置图标 / 忽略）；资产专属项（复制、粘贴、标签、合集、AI）各自
                另有闸门，不会因为放宽这一层而冒出来。 */}
            {(targetAssetIds.length > 0 || targetFolderIds.length > 0) && (
            <ContextMenuSection label={t("command.group.organize")}>
              {!targetAssetIds.length && <QuickAccessItem library={props.libraryId}
                items={targetFolderIds.map(id => ({ kind: "folder", id }))} />}
              <PluginMenuItems
                items={multiAssetPluginPlacement.organizeBefore}
                onRun={(item) => runPluginCommand(item, { assetIds: targetAssetIds })}
              />
              <ContextMenuItem
                icon={<Icon name="collection" size={14} />}
                label={t("menu.createImageSequence")}
                disabled={!canCreateImageSequence}
                onAction={() => props.onCreateImageSequence(targetAssetIds)}
              />
              {canDissolveImageSequences && (
                <ContextMenuItem
                  icon={<Icon name="close" size={14} />}
                  label={t("menu.dissolveImageSequencesCount", {
                    count: sequenceIdsToDissolve.length,
                  })}
                  onAction={() => props.onDissolveImageSequences(sequenceIdsToDissolve)}
                />
              )}
              {(() => {
                const eligibleSpriteAssets = targetAssets.filter(
                  (item) => !item.deletedAt && !item.sequence && isSpriteEligibleAsset(item),
                );
                if (eligibleSpriteAssets.length === 0 || !props.onSetAssetsSpriteSheet) return null;
                const enableTargets = eligibleSpriteAssets.filter((item) => !item.spriteSheet);
                const disableTargets = eligibleSpriteAssets.filter((item) => Boolean(item.spriteSheet));
                return (
                  <>
                    {enableTargets.length > 0 && (
                      <ContextMenuItem
                        icon={<Icon name="grid" size={14} />}
                        label={t("menu.enableSpriteSheet")}
                        onAction={() =>
                          props.onSetAssetsSpriteSheet?.(
                            enableTargets.map((item) => item.assetId),
                            true,
                          )
                        }
                      />
                    )}
                    {disableTargets.length > 0 && (
                      <ContextMenuItem
                        icon={<Icon name="close" size={14} />}
                        label={t("menu.disableSpriteSheet")}
                        onAction={() =>
                          props.onSetAssetsSpriteSheet?.(
                            disableTargets.map((item) => item.assetId),
                            false,
                          )
                        }
                      />
                    )}
                  </>
                );
              })()}
            {tags.length > 0 && assignTagItem && removeTagItem && (
              <ContextMenuSection label={t("command.group.batchTags")}>
                <TagPickerEntry
                  icon={<Icon name="tag" size={14} />}
                  label={assignTagItem.label}
                >
                  {() => (
                    <TagPickerMenu
                      mode="assign"
                      onPick={(tagId) => onBatchAssignTag(tagId, targetAssetIds)}
                      onPickNames={(tagNames) => onBatchAssignTagNames(tagNames, targetAssetIds)}
                      tags={tags}
                    />
                  )}
                </TagPickerEntry>
                <TagPickerEntry
                  icon={<Icon name="close" size={14} />}
                  label={removeTagItem.label}
                >
                  {() => (
                    <TagPickerMenu
                      mode="remove"
                      onPick={(tagId) => onBatchRemoveTag(tagId, targetAssetIds)}
                      tags={tags}
                    />
                  )}
                </TagPickerEntry>
              </ContextMenuSection>
            )}
            {collections.length > 0 && memberIdsByCollection && (
              <ContextMenuSection label={t("command.group.batchCollections")}>
                {addableCollectionIds && addableCollectionIds.size > 0 && (
                  <ContextMenuSubmenu
                    icon={<Icon name="collection" size={14} />}
                    label={addToCollectionLabel}
                  >
                    <CollectionPickerMenu
                      collections={collections}
                      excludedCollectionIds={new Set(
                        collections
                          .filter(
                            (collection) =>
                              !addableCollectionIds.has(collection.collectionId),
                          )
                          .map((collection) => collection.collectionId),
                      )}
                      onPick={(collectionId) =>
                        onBatchAddToCollection(collectionId, targetAssetIds)
                      }
                      title={addToCollectionLabel}
                    />
                  </ContextMenuSubmenu>
                )}
                {removableCollectionIds && removableCollectionIds.size > 0 && (
                  <ContextMenuSubmenu
                    icon={<Icon name="close" size={14} />}
                    label={t("menu.removeFromCollection")}
                  >
                    <CollectionPickerMenu
                      collections={collections}
                      excludedCollectionIds={new Set(
                        collections
                          .filter(
                            (collection) =>
                              !removableCollectionIds.has(collection.collectionId),
                          )
                          .map((collection) => collection.collectionId),
                      )}
                      onPick={(collectionId) =>
                        onBatchRemoveFromCollection(collectionId, targetAssetIds)
                      }
                      title={t("menu.removeFromCollection")}
                    />
                  </ContextMenuSubmenu>
                )}
              </ContextMenuSection>
            )}
              {moveToFolderItem && (
                <ContextMenuItem
                  icon={<Icon name="folder" size={14} />}
                  label={moveToFolderItem.label}
                  disabled={moveToFolderItem.disabled}
                  disabledReason={moveToFolderItem.disabledReason ?? undefined}
                  onAction={() => runMultiCommand("assets.move-to-folder")}
                />
              )}
              {(appearanceItem || coverPlan.targets.length > 0) && (
                <ContextMenuSubmenu icon={<Icon name="palette" size={14} />} label={t("contextMenu.style")}>
                  {appearanceItem && (
                    <ContextMenuSection label={appearanceItem.label}>
                      <EntityAppearancePicker
                        value={null}
                        onChange={(appearance) =>
                          commandContext.actions.setFolderAppearance?.(
                            commandContext.appearanceFolderTargets,
                            appearance,
                          )
                        }
                      />
                    </ContextMenuSection>
                  )}
                  {coverPlan.targets.length > 0 ? (
                    <FolderCoverMenuItems
                      folderIds={coverPlan.targets.map((target) => target.folderId)}
                      customFolderCoverIds={customFolderCoverIds}
                      onChooseFromFile={onChooseFolderCover}
                      onChooseFromLibrary={onChooseFolderCoverFromLibrary}
                      onClear={onClearFolderCover}
                    />
                  ) : null}
                </ContextMenuSubmenu>
              )}
              <PluginMenuItems
                items={multiAssetPluginPlacement.organizeAfter}
                onRun={(item) => runPluginCommand(item, { assetIds: targetAssetIds })}
              />
              <ContextMenuItem
                icon={<Icon name="close" size={14} />}
                label={ignoreItem?.label ?? t("menu.ignore")}
                disabled={ignoreItem?.disabled ?? false}
                disabledReason={ignoreItem?.disabledReason ?? undefined}
                onAction={() => runMultiCommand("assets.ignore")}
              />
                  {cutItem && (
                    <ContextMenuItem
                      icon={<Icon name="scissors" size={14} />}
                      label={cutItem.label}
                      shortcut={cutItem.shortcutLabel ?? undefined}
                      disabled={cutItem.disabled}
                      disabledReason={cutItem.disabledReason ?? undefined}
                      onAction={() => runMultiCommand("assets.cut")}
                    />
                  )}
                  {copyItem && targetAssetIds.length > 0 && (
                    <ContextMenuItem
                      icon={<Icon name="clipboard" size={14} />}
                      label={copyItem.label}
                      shortcut={copyItem.shortcutLabel ?? undefined}
                      disabled={copyItem.disabled}
                      disabledReason={copyItem.disabledReason ?? undefined}
                      onAction={() => runMultiCommand("assets.copy")}
                    />
                  )}
                  {canPaste && pasteItem && targetAssetIds.length > 0 && (
                    <ContextMenuItem
                      icon={<Icon name="clipboard" size={14} />}
                      label={pasteItem.label}
                      shortcut={pasteItem.shortcutLabel ?? undefined}
                      onAction={() => runMultiCommand("assets.paste")}
                    />
                  )}
            </ContextMenuSection>
            )}
            <ContextMenuSection label={t("command.group.delete")}>
              {moveToTrashItem && (
                <ContextMenuItem
                  icon={<Icon name="trash" size={14} />}
                  label={moveToTrashItem.label}
                  shortcut={moveToTrashItem.shortcutLabel ?? undefined}
                  danger
                  disabled={moveToTrashItem.disabled}
                  disabledReason={moveToTrashItem.disabledReason ?? undefined}
                  onAction={() => runMultiCommand("assets.move-to-trash")}
                />
              )}
              {deleteFromDiskItem && (
                <ContextMenuItem
                  icon={<Icon name="trash" size={14} />}
                  label={deleteFromDiskItem.label}
                  shortcut={deleteFromDiskItem.shortcutLabel ?? undefined}
                  danger
                  disabled={deleteFromDiskItem.disabled}
                  disabledReason={
                    deleteFromDiskItem.disabledReason ?? undefined
                  }
                  onAction={() => runMultiCommand("assets.delete-from-disk")}
                />
              )}
            </ContextMenuSection>
                  </>
                )}
            {clearSelectionItem && (
              <ContextMenuItem
                icon={<Icon name="close" size={14} />}
                label={clearSelectionItem.label}
                onAction={() => runMultiCommand("assets.clear-selection")}
              />
            )}
              </>
            );
          })()}
        {activeContextMenu.descriptor.type === "asset" &&
          (() => {
            const {
              assetId,
              displayName,
              locationKind,
              isAvailable,
              isDeleted,
            } = activeContextMenu.descriptor;
            const singleManaged = locationKind === "managed";
            const singleAsset = assets.find((asset) => asset.assetId === assetId);
            const parentFolderCoverId = !isDeleted && singleAsset
              ? assetParentFolderCoverTarget(singleAsset)
              : null;
            const showColorSpace = singleAsset?.mediaType === "image" || singleAsset?.mediaType === "video";
            const showSprite = singleAsset && !singleAsset.sequence && isSpriteEligibleAsset(singleAsset)
              && Boolean(props.onSetAssetsSpriteSheet);
            const customCover = singleAsset && singleAsset.mediaType !== "image" &&
              (props.onSetAssetCustomCoverFromLibrary || props.onSetAssetCustomCoverFromFile ||
                (singleAsset.hasCustomCover && props.onClearAssetCustomCover));
            const resolvedPasteTarget =
              pasteTargetFolderId ??
              (singleManaged ? singleAsset?.managedFolderId ?? null : null);
            // 0015-B: 静态项的标题/快捷键/可见性/禁用原因由注册表 resolveMenu
            // 求值；此处把 descriptor 与 props 组装成 AssetCommandContext。
            // 动态行（外部目录、合集、标签）与汇总/提示块保持内联不变。
            const sourceModalities = !embeddingSelectionId
              ? []
              : isSemanticSearchModelId(embeddingSelectionId)
                ? LOCAL_SEMANTIC_ENCODE_MODALITIES
                : embeddingAdapter
                  ? embeddingInputModalitiesForAdapter(embeddingAdapter, embeddingModalities ?? ["text"])
                  : [];
            const sourceSupported = Boolean(singleAsset && semanticSearchEnabled
              && canFindSimilarForAsset(singleAsset, sourceModalities));
            const commandContext: AssetCommandContext = {
              surface: "asset-single",
              locale,
              platform: isMac ? "mac" : "windows",
              selectedAssetIds: [assetId],
              primaryAssetId: assetId,
              assetScope: "single",
              trashMode: isDeleted,
              locationKind,
              assetAvailable: isAvailable,
              assetDeleted: isDeleted,
              activeCollectionId,
              aiCanAnalyze: canAnalyze,
              pasteTargetFolderId: resolvedPasteTarget,
              semanticSearchEnabled,
              similarSourceSupported: sourceSupported,
              actions: {
                view: onViewAsset,
                openExternal: onOpenExternal,
                revealInFolder: onRevealInFolder,
                showInLibraryFolder: onShowInLibraryFolder,
                findSimilar: onFindSimilar,
                copyFiles: onCopyAssetFiles,
                cutFiles: onCutAssetFiles,
                pasteIntoFolder: onPasteIntoFolder,
                copyFilePath: onCopyFilePath,
                rename: onRenameAssetFile,
                aiAnalyze: onAnalyze,
                clearAiContent: onClearAiContent,
                moveToTrash: onTrash,
                deleteFromDisk: onDeleteFromDisk,
                moveToFolder: onMoveToFolder,
                relink: onRelink,
                restore: onRestore,
                deletePermanent: onPermanentDelete,
                removeFromCurrentCollection: onRemoveFromCurrentCollection,
              },
            };
            const resolvedById = new Map(
              assetCommandRegistry
                .resolveMenu(commandContext)
                .map((item) => [item.id, item]),
            );
            const runAssetCommand = (id: string) => {
              const item = resolvedById.get(id);
              if (!item || item.disabled) return;
              void assetCommandRegistry.get(id)?.run(commandContext);
            };
            const restoreItem = resolvedById.get("asset.restore");
            const deletePermanentItem = resolvedById.get(
              "asset.delete-permanent",
            );
            const openExternalItem = resolvedById.get("asset.open-external");
            const viewItem = resolvedById.get("asset.view");
            const revealInFolderItem = resolvedById.get(
              "asset.reveal-in-folder",
            );
            const showInLibraryFolderItem = resolvedById.get(
              "asset.show-in-library-folder",
            );
            const findSimilarItem = resolvedById.get("asset.find-similar");
            const removeFromCurrentCollectionItem = resolvedById.get(
              "asset.remove-from-current-collection",
            );
            const relinkItem = resolvedById.get("asset.relink");
            const moveToFolderItem = resolvedById.get("asset.move-to-folder");
            const copyItem = resolvedById.get("asset.copy");
            const cutItem = resolvedById.get("asset.cut");
            const pasteItem = resolvedById.get("asset.paste");
            const copyFilePathItem = resolvedById.get("asset.copy-file-path");
            const renameItem = resolvedById.get("asset.rename");
            const aiAnalyzeItem = resolvedById.get("asset.ai-analyze");
            const clearAiContentItem = aiPendingAssetIds.includes(assetId) ? undefined : resolvedById.get("asset.clear-ai-content");
            const moveToTrashItem = resolvedById.get("asset.move-to-trash");
            const deleteFromDiskItem = resolvedById.get(
              "asset.delete-from-disk",
            );
            const addableCollectionIds = memberIdsByCollection
              ? new Set(
                  collections
                    .filter(
                      (collection) =>
                        resolveCollectionMenuForSelection(
                          [assetId],
                          collection.collectionId,
                          memberIdsByCollection,
                        ).showAdd,
                    )
                    .map((collection) => collection.collectionId),
                )
              : null;
            const removableCollectionIds = memberIdsByCollection
              ? new Set(
                  collections
                    .filter(
                      (collection) =>
                        resolveCollectionMenuForSelection(
                          [assetId],
                          collection.collectionId,
                          memberIdsByCollection,
                        ).showRemove,
                    )
                    .map((collection) => collection.collectionId),
                )
              : null;
            return (
              <>
                {isDeleted ? (
                  <ContextMenuSection label={t("command.group.trashActions")}>
                    {restoreItem && (
                      <ContextMenuItem
                        icon={<Icon name="upload" size={14} />}
                        label={restoreItem.label}
                        onAction={() => runAssetCommand("asset.restore")}
                      />
                    )}
                    {deletePermanentItem && (
                      <ContextMenuItem
                        icon={<Icon name="trash" size={14} />}
                        label={deletePermanentItem.label}
                        danger
                        onAction={() =>
                          runAssetCommand("asset.delete-permanent")
                        }
                      />
                    )}
                  </ContextMenuSection>
                ) : (
                  <>
                <ContextMenuSection label={t("command.group.open")}>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "open", "before")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                  {viewItem && (
                    <ContextMenuItem
                      icon={<Icon name="file" size={14} />}
                      label={viewItem.label}
                      shortcut={viewItem.shortcutLabel ?? undefined}
                      disabled={viewItem.disabled}
                      disabledReason={viewItem.disabledReason ?? undefined}
                      onAction={() => runAssetCommand("asset.view")}
                    />
                  )}
                  {openExternalItem && (
                    <ContextMenuItem
                      icon={<Icon name="upload" size={14} />}
                      label={openExternalItem.label}
                      shortcut={openExternalItem.shortcutLabel ?? undefined}
                      disabled={openExternalItem.disabled}
                      disabledReason={
                        openExternalItem.disabledReason ?? undefined
                      }
                      onAction={() => runAssetCommand("asset.open-external")}
                    />
                  )}
                  {singleAsset && isOnlineAssetExtension(singleAsset.relativeFilePath) && onOpenOnlineOriginalUrl ? (
                    <ContextMenuItem
                      icon={<Icon name="external-link" size={14} />}
                      label={t("online.openInSystemBrowser")}
                      disabled={props.busy}
                      onAction={() => onOpenOnlineOriginalUrl(assetId)}
                    />
                  ) : null}
                  {singleAsset && isOnlineAssetExtension(singleAsset.relativeFilePath) && onRefreshOnlineAsset ? (
                    <ContextMenuItem
                      icon={<Icon name="refresh" size={14} />}
                      label={t("online.refreshInfo")}
                      disabled={props.busy}
                      onAction={() => onRefreshOnlineAsset(assetId)}
                    />
                  ) : null}
                  {revealInFolderItem && (
                    <ContextMenuItem
                      icon={<Icon name="folder" size={14} />}
                      label={revealInFolderItem.label}
                      shortcut={revealInFolderItem.shortcutLabel ?? undefined}
                      disabled={revealInFolderItem.disabled}
                      disabledReason={
                        revealInFolderItem.disabledReason ?? undefined
                      }
                      onAction={() =>
                        runAssetCommand("asset.reveal-in-folder")
                      }
                    />
                  )}
                  {showInLibraryFolderItem && (
                    <ContextMenuItem
                      icon={<Icon name="folder-tree" size={14} />}
                      label={showInLibraryFolderItem.label}
                      shortcut={showInLibraryFolderItem.shortcutLabel ?? undefined}
                      disabled={showInLibraryFolderItem.disabled}
                      disabledReason={
                        showInLibraryFolderItem.disabledReason ?? undefined
                      }
                      onAction={() =>
                        runAssetCommand("asset.show-in-library-folder")
                      }
                    />
                  )}
                  {findSimilarItem && (
                    <ContextMenuItem
                      icon={<Icon name="scan-qr-code" size={14} />}
                      label={findSimilarItem.label}
                      disabled={findSimilarItem.disabled}
                      disabledReason={findSimilarItem.disabledReason ?? undefined}
                      onAction={() => runAssetCommand("asset.find-similar")}
                    />
                  )}
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "open", "after")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                </ContextMenuSection>
                {pluginItemsOutsideHostGroups(pluginAssetMenuPlacement).length > 0 && (
                  <PluginMenuCommandsSection
                    items={pluginItemsOutsideHostGroups(pluginAssetMenuPlacement)}
                    label={t("contextMenu.pluginCommands")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                )}
                <ContextMenuSection label={t("command.group.organize")}>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "organize", "before")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                  {singleAsset?.sequence ? (
                    <ContextMenuItem
                      icon={<Icon name="sliders" size={14} />}
                      label={t("menu.setImageSequenceFps")}
                      onAction={() =>
                        props.onSetImageSequenceFps(
                          singleAsset.sequence!.sequenceId,
                          singleAsset.sequence!.frameCount,
                          singleAsset.sequence!.fps,
                        )
                      }
                    />
                  ) : null}
                  {singleAsset?.sequence ? (
                    <ContextMenuItem
                      icon={<Icon name="close" size={14} />}
                      label={t("menu.dissolveImageSequence")}
                      onAction={() =>
                        props.onDissolveImageSequence(
                          singleAsset.sequence!.sequenceId,
                        )
                      }
                    />
                  ) : null}
                  {removeFromCurrentCollectionItem && (
                    <ContextMenuItem
                      icon={<Icon name="close" size={14} />}
                      label={removeFromCurrentCollectionItem.label}
                      onAction={() =>
                        runAssetCommand("asset.remove-from-current-collection")
                      }
                    />
                  )}
                  {relinkItem && (
                    <ContextMenuItem
                      icon={<Icon name="search" size={14} />}
                      label={relinkItem.label}
                      onAction={() => runAssetCommand("asset.relink")}
                    />
                  )}
                  {cutItem && (
                    <ContextMenuItem
                      icon={<Icon name="scissors" size={14} />}
                      label={cutItem.label}
                      shortcut={cutItem.shortcutLabel ?? undefined}
                      disabled={cutItem.disabled}
                      disabledReason={cutItem.disabledReason ?? undefined}
                      onAction={() => runAssetCommand("asset.cut")}
                    />
                  )}
                  {copyItem && (
                    <ContextMenuItem
                      icon={<Icon name="clipboard" size={14} />}
                      label={copyItem.label}
                      shortcut={copyItem.shortcutLabel ?? undefined}
                      disabled={copyItem.disabled}
                      disabledReason={copyItem.disabledReason ?? undefined}
                      onAction={() => runAssetCommand("asset.copy")}
                    />
                  )}
                  {canPaste && pasteItem && (
                    <ContextMenuItem
                      icon={<Icon name="clipboard" size={14} />}
                      label={pasteItem.label}
                      shortcut={pasteItem.shortcutLabel ?? undefined}
                      onAction={() => runAssetCommand("asset.paste")}
                    />
                  )}
                  {copyFilePathItem && (
                    <ContextMenuItem
                      icon={<Icon name="file" size={14} />}
                      label={copyFilePathItem.label}
                      shortcut={copyFilePathItem.shortcutLabel ?? undefined}
                      disabled={copyFilePathItem.disabled}
                      disabledReason={
                        copyFilePathItem.disabledReason ?? undefined
                      }
                      onAction={() => runAssetCommand("asset.copy-file-path")}
                    />
                  )}
                  {renameItem && (
                    <>
                    <PluginMenuItems
                      items={pluginItemsAtHostAnchor(pluginAssetMenuPlacement, "asset.rename", "before")}
                      onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                    />
                    <ContextMenuItem
                      icon={<Icon name="edit" size={14} />}
                      label={renameItem.label}
                      shortcut={renameItem.shortcutLabel ?? undefined}
                      disabled={renameItem.disabled}
                      disabledReason={renameItem.disabledReason ?? undefined}
                      onAction={() => runAssetCommand("asset.rename")}
                    />
                    <PluginMenuItems
                      items={pluginItemsAtHostAnchor(pluginAssetMenuPlacement, "asset.rename", "after")}
                      onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                    />
                    </>
                  )}
                  {moveToFolderItem && (
                    <ContextMenuItem
                      icon={<Icon name="folder" size={14} />}
                      label={moveToFolderItem.label}
                      onAction={() => runAssetCommand("asset.move-to-folder")}
                    />
                  )}
                  {addableCollectionIds && addableCollectionIds.size > 0 && (
                    <ContextMenuSubmenu
                      icon={<Icon name="collection" size={14} />}
                      label={t("menu.addToCollection")}
                    >
                      <CollectionPickerMenu
                        collections={collections}
                        excludedCollectionIds={new Set(
                          collections
                            .filter(
                              (collection) =>
                                !addableCollectionIds.has(collection.collectionId),
                            )
                            .map((collection) => collection.collectionId),
                        )}
                        onPick={(collectionId) =>
                          onAddToCollection(assetId, collectionId)
                        }
                        title={t("menu.addToCollection")}
                      />
                    </ContextMenuSubmenu>
                  )}
                  {removableCollectionIds && removableCollectionIds.size > 0 && (
                    <ContextMenuSubmenu
                      icon={<Icon name="close" size={14} />}
                      label={t("menu.removeFromCollection")}
                    >
                      <CollectionPickerMenu
                        collections={collections}
                        excludedCollectionIds={new Set(
                          collections
                            .filter(
                              (collection) =>
                                !removableCollectionIds.has(collection.collectionId),
                            )
                            .map((collection) => collection.collectionId),
                        )}
                        onPick={(collectionId) =>
                          onRemoveFromCollection(assetId, collectionId)
                        }
                        title={t("menu.removeFromCollection")}
                      />
                    </ContextMenuSubmenu>
                  )}
                  {tags.length > 0 && (
                    <TagPickerEntry
                      icon={<Icon name="tag" size={14} />}
                      label={t("command.asset.addTags")}
                    >
                      {() => (
                        <TagPickerMenu
                          mode="assign"
                          onPick={(tagId) => onAssignTag(assetId, tagId)}
                          tags={tags}
                        />
                      )}
                    </TagPickerEntry>
                  )}
                  {(parentFolderCoverId || showColorSpace || showSprite || customCover) ? (
                    <ContextMenuSubmenu icon={<Icon name="settings" size={14} />} label={t("contextMenu.assetSettings")}>
                      {parentFolderCoverId && (
                        <ContextMenuItem label={t("command.asset.useAsFolderCover")}
                          onAction={() => props.onUseAssetAsFolderCover(assetId, parentFolderCoverId)} />
                      )}
                      {showSprite && props.onSetAssetsSpriteSheet && singleAsset ? (
                        <ContextMenuItem
                          icon={<Icon name={singleAsset.spriteSheet ? "close" : "grid"} size={14} />}
                          label={
                            singleAsset.spriteSheet
                              ? t("menu.disableSpriteSheet")
                              : t("menu.enableSpriteSheet")
                          }
                          onAction={() =>
                            props.onSetAssetsSpriteSheet?.(
                              [assetId],
                              !singleAsset.spriteSheet,
                            )
                          }
                        />
                      ) : null}
                      {customCover && singleAsset && (
                        <ContextMenuSection label={t("command.asset.setCustomCover")}>
                          {props.onSetAssetCustomCoverFromLibrary && (
                            <ContextMenuItem label={t("command.asset.setCustomCoverFromLibrary")}
                              onAction={() => props.onSetAssetCustomCoverFromLibrary?.(singleAsset)} />
                          )}
                          {props.onSetAssetCustomCoverFromFile && (
                            <ContextMenuItem label={t("command.asset.setCustomCoverFromFile")}
                              onAction={() => props.onSetAssetCustomCoverFromFile?.(singleAsset)} />
                          )}
                          {singleAsset.hasCustomCover && props.onClearAssetCustomCover && (
                            <ContextMenuItem label={t("command.asset.clearCustomCover")}
                              onAction={() => props.onClearAssetCustomCover?.(singleAsset)} />
                          )}
                        </ContextMenuSection>
                      )}
                      {showColorSpace && (
                        <ContextMenuSection label={t("menu.colorSpace")}>
                          <ColorSpaceSubmenuItems onPick={value => props.onSetAssetColorSpace(assetId, value)} />
                        </ContextMenuSection>
                      )}
                    </ContextMenuSubmenu>
                  ) : null}
                  <ActionGroup icon={<Icon name="eye-off" size={14} />} label={t("command.asset.ignore")}>
                    <ContextMenuItem
                      icon={<Icon name="close" size={14} />}
                      label={t("menu.ignore")}
                      onAction={() => {
                        const relativePath = singleAsset?.relativeFilePath;
                        if (!relativePath) return;
                        onSetIgnore({
                          locationKind,
                          linkedFolderId: singleAsset?.locationKind === "linked"
                            ? singleAsset.linkedFolderId
                            : null,
                          relativePath,
                          pathKind: "asset",
                          ignored: true,
                          name: displayName,
                        });
                      }}
                    />
                    {singleAsset?.relativeFilePath?.includes(".") && (
                      <ContextMenuItem
                        icon={<Icon name="close" size={14} />}
                        label={t("menu.ignoreExtension", {
                          extension: singleAsset.relativeFilePath.split(".").pop()?.toLowerCase() ?? "",
                        })}
                        onAction={() => {
                          const extension = singleAsset.relativeFilePath.split(".").pop()?.toLowerCase();
                          if (!extension) return;
                          onSetIgnore({
                            locationKind,
                            linkedFolderId: singleAsset.locationKind === "linked" ? singleAsset.linkedFolderId : null,
                            relativePath: extension,
                            pathKind: "extension",
                            ignored: true,
                            name: extension,
                          });
                        }}
                      />
                    )}
                  </ActionGroup>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "organize", "after")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                </ContextMenuSection>
                <ContextMenuSection label={t("command.group.metadata")}>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "metadata", "before")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                  <ActionGroup icon={<Icon name="smart" size={14} />} label={t("command.asset.aiAnalyze")}>
                    {aiAnalyzeItem && (
                      <ContextMenuItem
                        icon={
                          <Icon
                            name={aiDisconnected ? "link-off" : "smart"}
                            size={14}
                          />
                        }
                        label={
                          !canAnalyze
                            ? `${aiAnalyzeItem.label}${t("command.reason.aiDisconnectedSuffix")}`
                            : clearAiContentItem ? t("contextMenu.analyzeSelection") : aiAnalyzeItem.label
                        }
                        disabled={aiAnalyzeItem.disabled || !canAnalyze}
                        disabledReason={
                          !canAnalyze
                            ? t("command.reason.aiSetupHint")
                            : (aiAnalyzeItem.disabledReason ?? undefined)
                        }
                        onAction={() => runAssetCommand("asset.ai-analyze")}
                      />
                    )}
                    {clearAiContentItem && (
                      <ContextMenuItem
                        icon={<Icon name="close" size={14} />}
                        label={clearAiContentItem.label}
                        disabled={clearAiContentItem.disabled}
                        disabledReason={clearAiContentItem.disabledReason ?? undefined}
                        onAction={() => runAssetCommand("asset.clear-ai-content")}
                      />
                    )}
                  </ActionGroup>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "metadata", "after")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                </ContextMenuSection>
                <ContextMenuSection label={t("command.group.delete")}>
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "delete", "before")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                  {moveToTrashItem && (
                    <ContextMenuItem
                      icon={<Icon name="trash" size={14} />}
                      label={moveToTrashItem.label}
                      shortcut={moveToTrashItem.shortcutLabel ?? undefined}
                      danger
                      disabled={moveToTrashItem.disabled}
                      disabledReason={
                        moveToTrashItem.disabledReason ?? undefined
                      }
                      onAction={() => runAssetCommand("asset.move-to-trash")}
                    />
                  )}
                  {deleteFromDiskItem && (
                    <ContextMenuItem
                      icon={<Icon name="trash" size={14} />}
                      label={deleteFromDiskItem.label}
                      shortcut={deleteFromDiskItem.shortcutLabel ?? undefined}
                      danger
                      disabled={deleteFromDiskItem.disabled}
                      disabledReason={
                        deleteFromDiskItem.disabledReason ?? undefined
                      }
                      onAction={() =>
                        runAssetCommand("asset.delete-from-disk")
                      }
                    />
                  )}
                  <PluginMenuItems
                    items={pluginItemsForHostGroup(pluginAssetMenuPlacement, "delete", "after")}
                    onRun={(item) => runPluginCommand(item, { assetIds: [assetId] })}
                  />
                </ContextMenuSection>
                  </>
                )}
              </>
            );
          })()}
          </>
        )}
      </ContextMenu>
    </ContextMenuBackdrop>
  );
}
