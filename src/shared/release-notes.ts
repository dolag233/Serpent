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
    version: "3.10.0",
    date: "2026-12-04",
    summary: {
      zhCN: "查找重复资源、动态 GIF 抽帧 AI 分析，以及跨文件夹按名称自然排序",
      en: "Duplicate asset cleanup, animated GIF AI contact sheets, and natural filename sorting",
    },
    features: [
      {
        title: {
          zhCN: "按内容哈希查找与清理重复资源",
          en: "Find and clean up duplicate assets by content hash",
        },
        detail: {
          zhCN: "在侧栏任意文件夹或资源库根目录右键选择「查找重复资源…」，按大小与内容哈希识别真实重复文件，支持按最新、最旧或最重要快捷保留并移入回收站。",
          en: "Right-click any folder or library root in the sidebar to scan for exact duplicates by size and content hash, keep the newest, oldest, or most-curated copy, and trash extras.",
        },
      },
      {
        title: {
          zhCN: "动态 GIF 支持按时间抽帧进行 AI 分析",
          en: "Animated GIF AI analysis with timestamped contact sheets",
        },
        detail: {
          zhCN: "动态 GIF 在 AI 分析时改用带时间戳的抽帧联系表并优化提示词，更准确理解动态内容（单帧静态 GIF 仍按单图处理）。",
          en: "Animated GIFs use timestamped frame contact sheets and anti-collage prompts during AI analysis, while single-frame GIFs remain single images.",
        },
      },
      {
        title: {
          zhCN: "浏览器扩展支持保存网页音频",
          en: "Save web audio via the browser extension",
        },
        detail: {
          zhCN: "配合最新版浏览器扩展，可在网页音频元素或音频直链上右键直接保存到 Serpent 资源库。",
          en: "Right-click web audio elements or direct audio links with the updated browser extension to save them into Serpent.",
        },
      },
      {
        title: {
          zhCN: "格式筛选支持 Markdown 与最近库上限增至 15 个",
          en: "Markdown format filter and up to 15 recent libraries",
        },
        detail: {
          zhCN: "格式筛选栏新增 Markdown（.md / .markdown）筛选；最近打开的资源库记录上限提升至 15 个。",
          en: "Filter Markdown (.md / .markdown) files from the format bar, and keep up to 15 recent libraries across menus and dialogs.",
        },
      },
      {
        title: {
          zhCN: "插件运行诊断与 MCP / 脚本上下文增强",
          en: "Plugin runtime diagnostics and MCP / script context integration",
        },
        detail: {
          zhCN: "在「设置 → 插件」可展开查看插件运行状态、环境与授权权限；MCP 与脚本支持读取桌面端当前状态并在弹窗确认后运行脚本。",
          en: "Inspect plugin status, runtime mode, and granted permissions in Settings -> Plugins, and expose active desktop state to scripts and approved MCP runs.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "修复跨文件夹与合集「按名称」排序实际按路径排列的问题",
          en: "Sort assets by filename in natural numeric order across folders and collections",
        },
        detail: {
          zhCN: "统一改为只按末级文件名、不区分大小写的自然数字顺序排序，修复编号与跨目录顺序错乱。",
          en: "Order assets by basename using case-insensitive natural numeric sorting instead of full relative path.",
        },
      },
      {
        title: {
          zhCN: "支持 380×280 紧凑浮窗与折叠侧栏防误触",
          en: "Allow compact 380×280 windows and prevent collapsed sidebar edge misfires",
        },
      },
      {
        title: {
          zhCN: "支持查看器内直接复制当前资产并优化主题界面细节",
          en: "Allow copying the current asset inside the Viewer and refine theme UI polish",
        },
      },
    ],
  },
  {
    version: "0.3.9",
    date: "2026-11-30",
    summary: {
      zhCN: "支持收藏在线网页与视频、按库配置 AI，以及搜索相关度排序",
      en: "Save online webpages and videos, customize AI per library, and sort searches by relevance",
    },
    features: [
      {
        title: {
          zhCN: "收藏在线网页与在线视频",
          en: "Save online webpages and videos",
        },
        detail: {
          zhCN: "可通过链接或浏览器扩展添加网页与视频为资源库资产，自动抓取封面与信息、播放并截取视频帧保存，或转存为本地视频文件。",
          en: "Add webpages and online videos to your library via URL or the browser extension, capture covers and frames, or download videos locally.",
        },
      },
      {
        title: {
          zhCN: "内置网络代理与可信域名设置",
          en: "Network proxy and trusted webpage domain settings",
        },
        detail: {
          zhCN: "可在设置中配置网络代理及网页内嵌可信域名，方便捕获封面和浏览在线资产。",
          en: "Configure network proxy settings and trusted domains for webpage cover capture and embedded online assets.",
        },
      },
      {
        title: {
          zhCN: "按资源库单独配置 AI 与离线更新日志",
          en: "Per-library AI settings and offline release notes",
        },
        detail: {
          zhCN: "可为不同资源库独立选择 AI 服务、模型及自定义提示词；更新后支持在「关于 > 查看更新日志」随时回看近四版更新内容。",
          en: "Choose AI services, models, and custom prompts independently per library, and view recent changelogs offline from About.",
        },
      },
      {
        title: {
          zhCN: "搜索与找相似支持「相关度」排序并单独记忆",
          en: "Relevance sorting and separate search sort memory",
        },
        detail: {
          zhCN: "关键词搜索、语义搜索和找相似时新增相关度排序（升序自动置灰），并与常规浏览排序分开保存、互不覆盖。",
          en: "Sort keyword search, semantic search, and Find Similar by relevance, remembered separately from regular browsing sort.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "统一「找相似」横幅文案并显示源资产缩略图",
          en: "Unify Find Similar banner text and show the source asset thumbnail",
        },
      },
      {
        title: {
          zhCN: "修复 Linux 版导入及处理图片时的崩溃问题",
          en: "Fix Linux crashes when importing or decoding images",
        },
      },
      {
        title: {
          zhCN: "完善语义搜索回退、全屏查看缩放与界面操作稳定性",
          en: "Improve semantic search fallback, fullscreen viewer scaling, and editing reliability",
        },
      },
    ],
  },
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
