export interface ReleaseNotesText {
  readonly zhCN: string;
  readonly en: string;
}

export interface ReleaseNotesItem {
  readonly title: ReleaseNotesText;
  readonly detail?: ReleaseNotesText;
}

export interface ReleaseNotesEntry {
  readonly version: string;
  readonly date: string;
  readonly summary: ReleaseNotesText;
  readonly features: readonly ReleaseNotesItem[];
  readonly fixes: readonly ReleaseNotesItem[];
}

/**
 * Offline changelog bundled with Serpent so users can inspect what changed after
 * upgrading and revisit past versions anytime without network access.
 *
 * Keep ONLY the latest 4 releases here (prune older entries on each release).
 */
export const OFFLINE_RELEASE_NOTES: readonly ReleaseNotesEntry[] = [
  {
    version: "0.4.1",
    date: "2026-12-20",
    summary: {
      zhCN: "实况照片预览、独立查看标签页、大图查看与 WebDAV 同步优化",
      en: "Motion photo previews, separate viewer tabs, smoother large-image viewing, and WebDAV improvements",
    },
    features: [
      {
        title: { zhCN: "实况照片识别与播放", en: "Motion photo detection and playback" },
        detail: {
          zhCN: "支持识别并播放 JPEG 实况照片中的视频，可通过格式筛选快速找到实况照片。",
          en: "Play embedded videos in JPEG motion photos and find them using the format filter.",
        },
      },
      {
        title: { zhCN: "资产可在独立查看标签页打开", en: "Open assets in separate viewer tabs" },
        detail: {
          zhCN: "可在设置中开启独立查看标签页，查看资产后仍可返回原来的浏览位置。",
          en: "Enable separate viewer tabs in Settings and return to the previous browsing position after viewing an asset.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "改善大图缩放与平移，修复部分 Nikon 高效率 NEF 预览及 Windows 窗口按钮重叠问题",
          en: "Smoother large-image zoom and pan, improved Nikon high-efficiency NEF previews, and corrected Windows window-button overlap",
        },
      },
      {
        title: {
          zhCN: "提高 WebDAV 大库同步可靠性，保留同路径重新导入的原文件，并重试上传失败的文件",
          en: "Improve WebDAV sync reliability for large libraries, preserve reimported originals at the same path, and retry failed uploads",
        },
      },
      {
        title: {
          zhCN: "改善 AI 任务退出与资源库恢复，优化插件社区的兼容性和查看器交互",
          en: "Improve AI task shutdown and library recovery, plugin community compatibility, and viewer interactions",
        },
      },
    ],
  },
  {
    version: "0.4.0",
    date: "2026-12-12",
    summary: {
      zhCN: "多窗口协同工作区、3D 查看器 PBR 材质编辑与轴向控件、非图像资产自定义封面及右键快捷新建",
      en: "Multi-window workspace with tab tear-off & pin float, 3D PBR material editor & axis gizmo, custom covers for non-image assets, and quick file creation",
    },
    features: [
      {
        title: {
          zhCN: "多窗口工作区、标签页跨窗拖拽与窗口置顶",
          en: "Multi-window workspace, cross-window tab dragging, and Always-on-Top",
        },
        detail: {
          zhCN: "支持打开多个独立窗口协同浏览，可将工作区标签页拖出新建窗口或拖回其他窗口标签栏停靠，并支持跨窗口拖放资产与工具栏一键置顶浮窗。",
          en: "Browse across multiple windows in the same session, drag tabs out into new windows or dock them into sibling tab strips, drag assets across windows, and toggle Always-on-Top from the toolbar.",
        },
      },
      {
        title: {
          zhCN: "3D 查看器 PBR 材质编辑器、XYZ 坐标轴与库内资源选择器",
          en: "3D viewer PBR material editor, XYZ axis gizmo, and unified library picker",
        },
        detail: {
          zhCN: "新增可切换工作流的 PBR 材质配置面板与交互式 XYZ 坐标轴 Gizmo，支持右键拖拽旋转天空球及通过全新库内资源选择弹窗指定贴图。",
          en: "Configure PBR material slots and workflows with a new unified library resource picker, switch camera views via the interactive XYZ axis gizmo, and orbit environment lighting with right-click drag.",
        },
      },
      {
        title: {
          zhCN: "非图像资产自定义封面与右键「新建」二级菜单",
          en: "Custom covers for non-image assets and expandable \"New\" context menu",
        },
        detail: {
          zhCN: "支持为音视频、3D、字体、文档与在线链接等非图像文件设置并自动压缩自定义封面；文件夹与浏览右键菜单新增可展开「新建」菜单，可快速创建文件夹、.txt/.md 文本文档与在线链接。",
          en: "Assign compressed custom covers to non-image assets via UI, scripts, plugins, or MCP, and create folders, .txt/.md documents, or online links from an expandable \"New\" submenu.",
        },
      },
      {
        title: {
          zhCN: "插件、脚本与 MCP 自动化能力增强",
          en: "Expanded plugin, scripting, and MCP automation capabilities",
        },
        detail: {
          zhCN: "为自动化脚本、插件 SDK 与 MCP 新增自定义封面、3D 材质配置等接口，并同步完善对应开发者文档与插件系统休眠容错。",
          en: "Added automation commands across scripts, plugin SDK, and MCP for custom covers and 3D materials, and prevented false plugin-freeze alerts after system sleep.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "点击侧栏「文件夹」标题可直达根目录并统一层级缩进；窄窗口保持侧栏停靠重排、将「在所在文件夹中显示」默认快捷键调整为 Ctrl+R / ⌘R，并精简若干界面提示与交互体验",
          en: "Click \"Folders\" to jump to the library root, keep side panels docked in narrow windows, rebind Show in Containing Folder to Ctrl+R / ⌘R, and refine viewer and UI interactions",
        },
      },
    ],
  },
  {
    version: "0.3.13",
    date: "2026-12-11",
    summary: {
      zhCN: "10 万级大型资源库性能全面跃升、浏览与查看体验升级、插件社区与设置中心完善",
      en: "Major performance boost for 100k-asset libraries, enhanced browsing & viewer workflows, and improved plugin community & settings",
    },
    features: [
      {
        title: {
          zhCN: "10 万级大型资源库全链路性能优化",
          en: "Full-lifecycle performance boost for 100k-asset libraries",
        },
        detail: {
          zhCN: "大幅优化大型资源库的导入、浏览、缩略图加载、移动、删除及快速定位响应速度，并显著降低内存占用。",
          en: "Significantly faster import, browsing, thumbnail loading, moving, deleting, and quick jump in large libraries, with lower memory usage.",
        },
      },
      {
        title: {
          zhCN: "浏览筛选、历史回退与 3D 查看体验升级",
          en: "Upgraded browsing filters, history restoration, and 3D viewer",
        },
        detail: {
          zhCN: "新增日期范围筛选与标题前缀快速定位；支持回退保留浏览与选中状态、3D 模型朝向调整及贴图缺失提示，并在窄窗口下自动收放左右侧栏。",
          en: "Added date range filtering and prefix typeahead jump, history/selection restoration, 3D orientation & missing-texture notices, and automatic side-panel collapse in narrow windows.",
        },
      },
      {
        title: {
          zhCN: "导入空间预检、链接重映射与最近库重定位",
          en: "Import preflight, batch linked-folder relink, and recent library relocation",
        },
        detail: {
          zhCN: "导入前支持磁盘空间预检，删除或撤销操作时自动取消关联 AI 任务；新增离线链接文件夹提示、批量链接目录重映射向导与最近资源库一键重定位。",
          en: "Preflight disk-space check before import, automatic AI job cancellation on undo/delete, offline linked-folder relink wizard, and one-click recent library relocation.",
        },
      },
      {
        title: {
          zhCN: "插件社区与语义搜索设置体验完善",
          en: "Enhanced Plugin Community and Semantic Search settings",
        },
        detail: {
          zhCN: "插件社区新增封面预览、README 图文详情、官方认证标识及更新权限提示，内置官方插件包并支持卸载清理数据；全局与资源库语义搜索设置支持一键互跳。",
          en: "Added cover previews, README images, verified badges, update permission checks, bundled official plugins, uninstall data cleanup, and cross-links between Global and Library Semantic Search settings.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "设置中心支持关键词搜索与未保存修改拦截确认，并优化侧栏、多选批量编辑、精灵图与查看器进度展示等若干交互与稳定性问题",
          en: "Added Settings search and unsaved-changes confirmation, and polished sidebar, multi-select editing, viewer progress readout, and overall UI stability",
        },
      },
    ],
  },
  {
    version: "0.3.12",
    date: "2026-12-08",
    summary: {
      zhCN: "精灵图（Sprite Sheet）支持、插件平台视图扩展（格式查看器/悬停预览/自定义筛选）与查看器/稳定性全面优化",
      en: "Sprite sheet support, expanded plugin views (format viewers, hover previews, format filters), and viewer/stability improvements",
    },
    features: [
      {
        title: {
          zhCN: "精灵图（Sprite Sheet）识别、播放与筛选",
          en: "Sprite sheet playback, auto-detection, and filtering",
        },
        detail: {
          zhCN: "支持将图片设为精灵图并自动识别行列数与帧数；查看器支持动画/原图切换、网格线预览、调速与逐帧步进，格式筛选「图像」下支持筛选精灵图。",
          en: "Mark images as sprite sheets with automatic grid and frame detection, switch between animated playback and full-sheet grid view, control speed and frames, and filter sprite sheets under Image formats.",
        },
      },
      {
        title: {
          zhCN: "插件平台视图扩展与格式筛选",
          en: "Expanded plugin views and custom format filters",
        },
        detail: {
          zhCN: "插件支持注册自定义格式查看器（含标签页保活与未保存提醒）、资产悬停预览、检查器视图、自定义格式筛选，以及插件数据持久化与隔离粘贴处理。",
          en: "Plugins can now provide custom format viewers (with keepalive and unsaved-change guards), asset hover previews, Inspector views, custom format filters, persistent plugin storage, and isolated paste handling.",
        },
      },
      {
        title: {
          zhCN: "工作区侧栏快捷切换与窄窗口优化",
          en: "Sidebar context toggle and compact toolbar polish",
        },
        detail: {
          zhCN: "支持通过右键菜单快速切换侧栏显示；窄窗口下优先收起搜索框，保留工作区标签页可见性。",
          en: "Toggle sidebar visibility from the workspace context menu, and collapse the search box instead of workspace tabs in compact windows.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "完善视频、GIF、序列帧与精灵图逐帧步进及右键菜单，修复靠近工具栏移入弹出菜单误收起的问题",
          en: "Add frame-step controls to the viewer playback menu, support hold-to-repeat stepping, and keep proximity toolbars open over popups",
        },
      },
      {
        title: {
          zhCN: "启用 3D 缓存 IBL 缩略图；统一缩略图解析并修复小图预览缺失、更新后设置与最近库丢失、Windows 移动重命名瞬时占用及 Inspector 悬停反馈等问题",
          en: "Enable cached 3D IBL thumbnails, fix missing small-image previews, preserve settings and recent libraries across updates, add Windows move/rename lock retries, and refine Inspector hover feedback",
        },
      },
    ],
  },
];

export function listOfflineReleaseNotes(): readonly ReleaseNotesEntry[] {
  return OFFLINE_RELEASE_NOTES;
}

export function findReleaseNotesForVersion(
  version: string,
): ReleaseNotesEntry | undefined {
  const clean = version.trim().replace(/^v/i, "");
  return OFFLINE_RELEASE_NOTES.find((entry) => entry.version === clean);
}

export function resolveInitialReleaseNotesVersion(
  appVersion: string,
  entries: readonly ReleaseNotesEntry[] = OFFLINE_RELEASE_NOTES,
): string {
  const clean = appVersion.trim().replace(/^v/i, "");
  const exact = entries.find((entry) => entry.version === clean);
  if (exact) return exact.version;
  return entries[0]?.version ?? clean;
}
