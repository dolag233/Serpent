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
  {
    version: "0.3.11",
    date: "2026-12-04",
    summary: {
      zhCN: "支持导入与打开 Eagle/Billfish 素材包与资源库，并修复多处弹窗期间提前显示进度条的问题",
      en: "Separate Eagle/Billfish library folders and material packs, and fix premature progress overlays",
    },
    features: [
      {
        title: {
          zhCN: "明确区分 Eagle / Billfish「资源库」与「素材包」",
          en: "Distinct Eagle / Billfish library folder and material pack flows",
        },
        detail: {
          zhCN: "支持打开与导入 Eagle 资源库及 .eaglepack 素材包、Billfish 资源库及 .billfishpack 素材包，并在打开和导入入口清晰区分目录与素材包选择。",
          en: "Open and import both Eagle/Billfish library folders and .eaglepack / .billfishpack material packs with dedicated folder and file pickers.",
        },
      },
    ],
    fixes: [
      {
        title: {
          zhCN: "修复创建、删除、导出与复制导入资源库时在确认或选择位置前提前显示进度条的问题",
          en: "Prevent premature progress overlays before confirming deletion or choosing save/source paths",
        },
        detail: {
          zhCN: "在确认弹窗等待操作或系统文件选择器打开期间不再提前弹出加载或操作进度条，仅在实际开始执行后展示进度。",
          en: "Loading and transfer progress overlays now appear only after confirmation or path selection completes.",
        },
      },
    ],
  },
  {
    version: "0.3.10",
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
