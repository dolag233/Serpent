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
    version: "0.4.3",
    date: "2027-01-01",
    summary: {
      zhCN: "快捷访问、自动命名与图片快速预览",
      en: "Quick Access, Auto Naming and quick image previews",
    },
    features: [
      {
        title: {
          zhCN: "新增快捷访问功能，支持将文件夹、合集等固定到快捷访问，也可自动显示常用文件夹。",
          en: "Quick Access now supports pinned folders and collections, with an option to show frequently used folders.",
        },
      },
      {
        title: {
          zhCN: "新增官方插件「自动命名」，支持为不同文件夹设置独立的命名规则。",
          en: "The new Auto Naming plugin supports separate naming rules for each folder.",
        },
      },
      {
        title: {
          zhCN: "批量重命名支持自定义排序，默认沿用当前浏览顺序。",
          en: "Batch Renamer now uses the current browser order by default and supports custom sorting.",
        },
      },
      {
        title: {
          zhCN: "支持使用空格快速预览图片，再按一次即可关闭。",
          en: "Space now opens and closes image previews.",
        },
      },
      {
        title: {
          zhCN: "新增 HEIC 和 HEIF 图片预览支持。",
          en: "Image previews now support HEIC and HEIF files.",
        },
      },
      {
        title: {
          zhCN: "插件社区支持安装与当前 Serpent 版本兼容的历史版本。",
          en: "The plugin community now offers releases compatible with your version of Serpent.",
        },
      },
      {
        title: {
          zhCN: "精简右键菜单和任务进度栏，优化文件夹卡片与拖放提示。",
          en: "Context menus and task controls are more compact, with updated folder cards and clearer drag indicators.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "修复按住 Shift 跨页选择时遗漏资产的问题。",
          en: "Fixed missing assets in Shift selections spanning multiple pages.",
        },
      },
      {
        title: {
          zhCN: "优化资产移动后文件夹内资产计数的刷新速度。",
          en: "Folder counts update faster after moving assets.",
        },
      },
      {
        title: {
          zhCN: "减少切换标签页时重新加载大图的情况。",
          en: "Large images reload less often when switching tabs.",
        },
      },
    ],
  },
  {
    version: "0.4.2",
    date: "2026-12-29",
    summary: {
      zhCN: "批量文件操作与浏览提速、GIF 播放控制、缩略图和同步体验改进",
      en: "Faster batch operations and browsing, GIF playback controls, and thumbnail and sync improvements",
    },
    features: [
      {
        title: { zhCN: "按文件后缀排序", en: "Sort by file extension" },
        detail: {
          zhCN: "可按文件后缀整理浏览顺序，快速将相同格式的资产放在一起。",
          en: "Group assets of the same format together by sorting on file extension.",
        },
      },
      {
        title: { zhCN: "GIF 自动播放设置", en: "GIF autoplay settings" },
        detail: {
          zhCN: "可控制浏览时 GIF 是否自动播放，关闭后卡片显示静态首帧。",
          en: "Choose whether GIFs autoplay while browsing. Disabled GIFs show their first frame.",
        },
      },
      {
        title: {
          zhCN: "重新生成资源库缩略图",
          en: "Regenerate library thumbnails",
        },
        detail: {
          zhCN: "可重新生成缩略图，细长图片保留更清晰的短边细节。",
          en: "Regenerate thumbnails with more detail for narrow images.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "改善大量文件移动、复制、改名和恢复的可靠性与进度反馈，加快链接目录和缩略图浏览",
          en: "Improve reliability and progress feedback for large file operations, and speed up linked-folder and thumbnail browsing",
        },
      },
      {
        title: {
          zhCN: "细化 WebDAV 同步进度，改善同步与 AI 任务的响应、取消和资源库切换恢复",
          en: "Show more detailed WebDAV progress and improve sync, AI cancellation, and library-switch recovery",
        },
      },
      {
        title: {
          zhCN: "修复部分 GLB/glTF 模型预览和 MCP 缩略图读取问题",
          en: "Fix previews for some GLB/glTF models and thumbnail access through MCP",
        },
      },
    ],
  },
  {
    version: "0.4.1",
    date: "2026-12-20",
    summary: {
      zhCN: "实况照片预览、独立查看标签页、大图查看与 WebDAV 同步优化",
      en: "Motion photo previews, separate viewer tabs, smoother large-image viewing, and WebDAV improvements",
    },
    features: [
      {
        title: {
          zhCN: "实况照片识别与播放",
          en: "Motion photo detection and playback",
        },
        detail: {
          zhCN: "支持识别并播放 JPEG 实况照片中的视频，可通过格式筛选快速找到实况照片。",
          en: "Play embedded videos in JPEG motion photos and find them using the format filter.",
        },
      },
      {
        title: {
          zhCN: "资产可在独立查看标签页打开",
          en: "Open assets in separate viewer tabs",
        },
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
          en: 'Custom covers for non-image assets and expandable "New" context menu',
        },
        detail: {
          zhCN: "支持为音视频、3D、字体、文档与在线链接等非图像文件设置并自动压缩自定义封面；文件夹与浏览右键菜单新增可展开「新建」菜单，可快速创建文件夹、.txt/.md 文本文档与在线链接。",
          en: 'Assign compressed custom covers to non-image assets via UI, scripts, plugins, or MCP, and create folders, .txt/.md documents, or online links from an expandable "New" submenu.',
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
          en: 'Click "Folders" to jump to the library root, keep side panels docked in narrow windows, rebind Show in Containing Folder to Ctrl+R / ⌘R, and refine viewer and UI interactions',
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
