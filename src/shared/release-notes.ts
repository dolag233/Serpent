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
    version: "0.3.8",
    date: "2026-11-23",
    summary: {
      zhCN: "回车查看后回到原处，安装版可以运行脚本",
      en: "Enter returns to the same place, and the installed app can run scripts",
    },
    features: [
      {
        title: {
          zhCN: "大型资源库性能优化",
          en: "Large library performance improvements",
        },
        detail: {
          zhCN: "切换位置、远跳和从查看器返回后，当前看到的预览会继续补齐。",
          en: "Large libraries keep the current view filling in after moving, jumping, or returning from the viewer.",
        },
      },
      {
        title: {
          zhCN: "回车快速进入并退回查看器原位",
          en: "Press Enter to open and return to the same position",
        },
        detail: {
          zhCN: "选中文件后按 Enter 打开查看器，再按一次 Enter 回到打开前的位置；用双击或空格打开时，Enter 不会关闭查看器。",
          en: "Select a file and press Enter to open the viewer, then press Enter again to return where you came from. Double-click or Space keeps Enter from closing it.",
        },
      },
      {
        title: {
          zhCN: "浏览空白处右键菜单",
          en: "Context menu on empty canvas area",
        },
        detail: {
          zhCN: "在浏览空白处右键，可以新建文件夹、粘贴，或导入文件和文件夹。",
          en: "Right-click empty space in the browser to create a folder, paste, or import files and folders.",
        },
      },
      {
        title: {
          zhCN: "慢速文件预览保留原画面并提示加载",
          en: "Clear loading indicator for slower files",
        },
        detail: {
          zhCN: "查看较慢的文件时，超过一秒会显示「正在加载…」，此前画面会保留到下一项准备好。",
          en: "When a file takes over a second to appear, the viewer shows a loading status while keeping the previous image until the next is ready.",
        },
      },
      {
        title: {
          zhCN: "插件检查器与弹窗增强",
          en: "Enhanced plugin Inspector and dialog controls",
        },
        detail: {
          zhCN: "插件检查器跟随当前选择，插件弹窗可以更宽并使用多行文本。",
          en: "Inspector plugins follow the current selection, and plugin dialogs support wider layouts and multi-line text.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "修正竖拍 ARW 缩略图与尺寸方向",
          en: "Fix portrait ARW thumbnail and dimension orientation",
        },
        detail: {
          zhCN: "竖拍 ARW 缩略图和检查器中的宽高均按拍摄方向正常显示。",
          en: "Portrait ARW thumbnails and Inspector dimensions stay upright according to camera orientation.",
        },
      },
      {
        title: {
          zhCN: "恢复安装版脚本运行支持",
          en: "Restore JavaScript and TypeScript script execution in installed builds",
        },
      },
      {
        title: {
          zhCN: "修复 Linux 图片导入组件冲突",
          en: "Fix Linux image-import library conflict",
        },
      },
      {
        title: {
          zhCN: "修复 FBX 预览残余文件与异常中断问题",
          en: "Prevent leftover FBX conversion files and keep other previews running",
        },
      },
      {
        title: {
          zhCN: "完善更新磁盘空间检查与临时文件清理",
          en: "Check free disk space before updates and clean temporary installer files",
        },
      },
      {
        title: {
          zhCN: "支持持久化暂停全部预览生成",
          en: "Persist pause-all preview state across restarts",
        },
      },
      {
        title: {
          zhCN: "优化重命名文字选择与浏览稳定性",
          en: "Refine text selection during rename and improve browsing stability",
        },
      },
    ],
  },
  {
    version: "0.3.7",
    date: "2026-11-15",
    summary: {
      zhCN: "RAW 查看更快，标签可以复制",
      en: "RAW viewing is faster, and tags can be copied",
    },
    features: [
      {
        title: {
          zhCN: "RAW 预览速度与色彩明暗优化",
          en: "Faster RAW preview with closer camera brightness",
        },
        detail: {
          zhCN: "查看 RAW 文件时清晰画面更快出现，明暗表现更接近相机内嵌预览。",
          en: "RAW files reach a clear image sooner with brightness closer to the camera preview.",
        },
      },
      {
        title: {
          zhCN: "检查器标签交互增强",
          en: "Expanded Inspector tag actions",
        },
        detail: {
          zhCN: "支持标签复制、粘贴、快速查看以及更便捷的编辑。",
          en: "Copy, paste, quick-view, and edit tags directly from the Inspector.",
        },
      },
      {
        title: {
          zhCN: "双击文件名重命名",
          en: "Double-click a file name to rename",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "优化评分悬停点亮与保存提示",
          en: "Refine rating hover preview and reduce noisy success toasts",
        },
      },
      {
        title: {
          zhCN: "收窄查看器左右切换边缘热区并统一控件对齐",
          en: "Narrow viewer side navigation zones and align dock input styling",
        },
      },
    ],
  },
  {
    version: "0.3.6",
    date: "2026-11-12",
    summary: {
      zhCN: "软件内可剪切复制，播放支持设置模式",
      en: "Cut and copy inside the app, and playback modes can be set",
    },
    features: [
      {
        title: {
          zhCN: "应用内剪切与复制资产和文件夹",
          en: "Cut and copy assets and folders inside the app",
        },
        detail: {
          zhCN: "支持 Ctrl+X / Ctrl+C / Ctrl+V（macOS 使用 Cmd），同一资源库内剪切会移动并保留层级、标签与资产身份。",
          en: "Cut moves items inside a library while keeping folder structure, tags, and asset identity; copy creates new assets.",
        },
      },
      {
        title: {
          zhCN: "文件夹卡片支持 F2 / 右键重命名",
          en: "Rename folder cards with F2 or context menu",
        },
      },
      {
        title: {
          zhCN: "视频与音频支持播放模式切换",
          en: "Configurable video and audio playback modes",
        },
        detail: {
          zhCN: "可切换「播完停止」「单曲循环」「顺序播放」，并记住上次选择。",
          en: "Switch between stop at end, repeat one, and sequential playback with persisted preference.",
        },
      },
      {
        title: {
          zhCN: "浏览器扩展支持保存分段视频",
          en: "Browser extension supports saving segmented videos",
        },
      },
      {
        title: {
          zhCN: "增强标签编辑与 Ctrl/Cmd+单击筛选",
          en: "Enhanced tag editing and Ctrl/Cmd-click tag filtering",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "支持从系统文件管理器一次粘贴多个文件",
          en: "Paste multiple files at once from File Explorer",
        },
      },
      {
        title: {
          zhCN: "优化界面表面亮度与控件视觉对齐",
          en: "Refine theme surfaces, tab outlines, and Inspector headings",
        },
      },
    ],
  },
  {
    version: "0.3.5",
    date: "2026-11-07",
    summary: {
      zhCN: "搜索和标签过滤共用条件语法",
      en: "Search and tag filters share one condition syntax",
    },
    features: [
      {
        title: {
          zhCN: "搜索与标签过滤统一高级条件语法",
          en: "Unified boolean query syntax for search and tag filtering",
        },
        detail: {
          zhCN: "支持空格与条件、| 或条件、- 排除、双引号短语及括号分组，以及 tag: / tag= 字段过滤。",
          en: "Supports AND spaces, OR pipes, - negation, quoted phrases, parentheses grouping, and field filters.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "扩展 AI 分析接口兼容并支持同步传输中保存设置",
          en: "Broaden AI API compatibility and keep sync settings savable during transfers",
        },
      },
      {
        title: {
          zhCN: "修复页签快捷键、输入法确认以及界面细节对齐",
          en: "Fix tab shortcuts, IME Enter handling during rename, and UI alignment",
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
