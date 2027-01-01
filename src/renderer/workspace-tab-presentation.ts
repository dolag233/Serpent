import { resolveTagScope } from "./tag-browse-definition";
import type {
  AssetSummary,
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SmartCollectionSummary,
  TagSummary,
} from "../shared/asset-types";
import type { EntityAppearance } from "../shared/entity-appearance";
import type { IconName } from "./Icons";
import type { TranslateFn } from "./i18n";
import { resolvePluginViewTitle } from "./plugin-iframe-view-host";
import type { PluginSidebarViewDescriptor } from "./plugin-sidebar-views";
import type { WorkspaceNavLocation } from "./workspace-nav-history";
import type { WorkspaceTabSession } from "./workspace-tabs";

export interface WorkspaceTabPresentation {
  id: string;
  title: string;
  /** Hover text: a folder's location, otherwise the title. */
  tip: string;
  icon: IconName;
  appearance?: EntityAppearance | null;
  linkedBadge?: "link" | "link-off" | null;
  entity:
    | { kind: "folder"; id: string; name: string }
    | { kind: "collection"; id: string; name: string }
    | null;
}

export interface WorkspaceTabPresentationInput {
  folders: readonly ManagedFolderSummary[];
  linkedFolders: readonly LinkedFolderSummary[];
  collections: readonly CollectionSummary[];
  smartCollections: readonly SmartCollectionSummary[];
  tags: readonly TagSummary[];
  assets: readonly AssetSummary[];
  pluginViews: readonly PluginSidebarViewDescriptor[];
  locale?: string;
  t: TranslateFn;
}

function normalizeRelativePath(value: string | undefined): string {
  return (value ?? "").trim().replace(/^\/+|\/+$/gu, "");
}

/**
 * The path a folder tab shows on hover. A managed folder lives inside the
 * library, so the path the user actually navigates by (Assets-relative) is what
 * tells two same-named folders apart. A linked folder lives on someone else's
 * disk, so its root is the only path that identifies it. Both are assembled
 * from data the Renderer already holds — no new path capability is exposed.
 */
export function folderTabHoverPath(
  managed: Pick<ManagedFolderSummary, "relativePath"> | undefined,
  linked:
    | Pick<LinkedFolderSummary, "absoluteRootPath" | "relativePath">
    | undefined,
  fallback: string,
): string {
  if (linked) {
    const root = linked.absoluteRootPath.trim().replace(/[\\/]+$/u, "");
    if (!root) return fallback;
    const relative = normalizeRelativePath(linked.relativePath);
    if (!relative) return root;
    const separator = root.includes("\\") ? "\\" : "/";
    return `${root}${separator}${relative.split("/").filter(Boolean).join(separator)}`;
  }
  const relative = normalizeRelativePath(managed?.relativePath);
  return relative || fallback;
}

/** Resolves labels from shared navigation data so inactive tabs stay meaningful. */
export function presentWorkspaceTab(
  tab: WorkspaceTabSession,
  input: WorkspaceTabPresentationInput,
): WorkspaceTabPresentation {
  const location = tab.location;
  const presented = presentLocation(location, tab, input);
  return {
    ...presented,
    tip: presented.tip ?? presented.title,
  };
}

function presentLocation(
  location: WorkspaceNavLocation,
  tab: WorkspaceTabSession,
  input: WorkspaceTabPresentationInput,
): Omit<WorkspaceTabPresentation, "tip"> & { tip?: string } {
  switch (location.kind) {
    case "all":
      return { id: tab.id, title: input.t("scope.allAssets"), icon: "grid", entity: null };
    case "root":
      return { id: tab.id, title: input.t("scope.rootFolder"), icon: "folder", entity: null };
    case "folder": {
      const managed = input.folders.find((folder) => folder.folderId === location.folderId);
      const linked = input.linkedFolders.find((folder) => folder.folderId === location.folderId);
      const name = managed?.name ?? linked?.displayName ?? tab.cachedTitle ?? input.t("scope.workspace");
      const linkedRoot = Boolean(linked && (linked.relativePath ?? "") === "");
      const appearance = managed?.appearance ?? (linkedRoot ? linked?.appearance : null) ?? null;
      const customGlyph = Boolean(appearance?.glyphKind);
      const linkedOffline = linked?.status === "offline";
      return {
        id: tab.id,
        title: name,
        tip: folderTabHoverPath(managed, linked, name),
        icon: linked
          ? (customGlyph ? "folder" : linkedOffline ? "link-off" : "link")
          : "folder",
        appearance,
        linkedBadge: linked && customGlyph ? (linkedOffline ? "link-off" : "link") : null,
        entity: { kind: "folder", id: location.folderId, name },
      };
    }
    case "tag": {
      const name = resolveTagScope(input.tags, location.tagId)?.name;
      return {
        id: tab.id,
        title: name ? input.t("scope.tagNamed", { name }) : (tab.cachedTitle ?? input.t("scope.tagFilter")),
        icon: "tag",
        entity: null,
      };
    }
    case "collection": {
      const collection = input.collections.find(
        (item) => item.collectionId === location.collectionId,
      );
      const name = collection?.name ?? tab.cachedTitle ?? input.t("scope.collectionView");
      return {
        id: tab.id,
        title: name,
        icon: "collection",
        appearance: collection?.appearance ?? null,
        entity: { kind: "collection", id: location.collectionId, name },
      };
    }
    case "smart-collection": {
      const collection = input.smartCollections.find(
        (item) => item.collectionId === location.collectionId,
      );
      const name = collection?.name ?? tab.cachedTitle ?? input.t("scope.smartCollections");
      return { id: tab.id, title: name, icon: "smart", appearance: collection?.appearance ?? null, entity: null };
    }
    case "trash":
      return { id: tab.id, title: input.t("scope.trash"), icon: "trash", entity: null };
    case "preview": {
      const name = input.assets.find((asset) => asset.assetId === location.assetId)?.displayName;
      return {
        id: tab.id,
        title: name ?? tab.cachedTitle ?? input.t("scope.workspace"),
        icon: "file",
        entity: null,
      };
    }
    case "tag-management":
      return { id: tab.id, title: input.t("scope.tagManagement"), icon: "tag", entity: null };
    case "plugin-sidebar": {
      const matchedView = input.pluginViews.find((view) => view.id === location.viewId);
      const name = matchedView ? resolvePluginViewTitle(matchedView, input.locale ?? "zh-CN") : undefined;
      return {
        id: tab.id,
        title: name ?? tab.cachedTitle ?? input.t("scope.workspace"),
        icon: "box",
        entity: null,
      };
    }
    case "similar":
      return {
        id: tab.id,
        title: input.t("settings.semanticSearch.similarBanner"),
        icon: "scan-qr-code",
        entity: null,
      };
  }
}
