import {
  APP_SETTINGS_CATEGORIES,
  type AppSettingsCategoryId,
} from "./app-settings-sections";
import type { PluginSettingsNavEntry } from "./plugin-settings-detail";

export interface SettingsSearchEntry {
  readonly id: string;
  readonly categoryId: AppSettingsCategoryId;
  readonly sectionId?: string;
  readonly titleKey: string;
  readonly categoryLabelKey: string;
  readonly keywords: readonly string[];
}

export type SettingsSearchHit =
  | {
      readonly kind: "category";
      readonly id: string;
      readonly categoryId: AppSettingsCategoryId;
      readonly sectionId?: string;
      readonly title: string;
      readonly subtitle?: string;
    }
  | {
      readonly kind: "plugin";
      readonly id: string;
      readonly pluginId: string;
      readonly title: string;
      readonly subtitle: string;
    };

/**
 * Bilingual (zh-CN + en) keyword index covering all 12 Settings Center areas
 * (11 core categories + Plugin Settings) and key buried sections such as
 * Browser Extension under General.
 */
export const APP_SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  // General
  {
    id: "general",
    categoryId: "general",
    titleKey: "settings.categoryGeneral",
    categoryLabelKey: "settings.categoryGeneral",
    keywords: [
      "常规",
      "通用",
      "语言",
      "中文",
      "英文",
      "开机",
      "自启",
      "启动",
      "提示音",
      "功能提示",
      "日志",
      "诊断",
      "general",
      "language",
      "locale",
      "startup",
      "login",
      "sound",
      "hints",
      "diagnostics",
      "log",
    ],
  },
  {
    id: "general.browser-extension",
    categoryId: "general",
    sectionId: "app-settings-section-browser-extension",
    titleKey: "settings.browserExtensionTitle",
    categoryLabelKey: "settings.categoryGeneral",
    keywords: [
      "扩展",
      "浏览器扩展",
      "插件下载",
      "chrome",
      "firefox",
      "edge",
      "extension",
      "browser extension",
      "web clipper",
    ],
  },
  // Assets
  {
    id: "assets",
    categoryId: "assets",
    titleKey: "settings.categoryAssets",
    categoryLabelKey: "settings.categoryAssets",
    keywords: [
      "资产",
      "旋转",
      "序列帧",
      "导入",
      "冲突",
      "重名",
      "去重",
      "在线链接",
      "粘贴",
      "白名单",
      "信任站点",
      "网页安全",
      "assets",
      "rotation",
      "sequence",
      "import",
      "conflict",
      "duplicate",
      "online link",
      "whitelist",
      "trusted domains",
      "webpage",
    ],
  },
  // Appearance
  {
    id: "appearance",
    categoryId: "appearance",
    titleKey: "settings.categoryAppearance",
    categoryLabelKey: "settings.categoryAppearance",
    keywords: [
      "外观", "右键菜单", "菜单分组", "分组标题", "context menu", "menu group labels",
      "主题",
      "深色",
      "浅色",
      "配色",
      "强调色",
      "字体",
      "字号",
      "圆角",
      "阴影",
      "背景",
      "亚克力",
      "磨砂",
      "新 UI",
      "旧 UI",
      "appearance",
      "theme",
      "dark",
      "light",
      "accent",
      "color",
      "font",
      "font size",
      "radius",
      "shadow",
      "elevation",
      "background",
      "acrylic",
      "ui",
    ],
  },
  // Browse
  {
    id: "browse.sidebar-sections",
    categoryId: "browse",
    sectionId: "app-settings-sidebar-sections",
    titleKey: "settings.sidebarTags",
    categoryLabelKey: "settings.categoryBrowse",
    keywords: ["标签树", "标签", "侧栏", "侧边栏", "tags", "sidebar"],
  },
  {
    id: "browse.sidebar-smart",
    categoryId: "browse",
    sectionId: "app-settings-sidebar-sections",
    titleKey: "settings.sidebarSmart",
    categoryLabelKey: "settings.categoryBrowse",
    keywords: ["智能合集", "侧栏", "侧边栏", "smart collections", "sidebar"],
  },
  {
    id: "browse.quick-access",
    categoryId: "browse",
    sectionId: "app-settings-quick-access",
    titleKey: "nav.quickAccess",
    categoryLabelKey: "settings.categoryBrowse",
    keywords: ["快捷访问", "常用文件夹", "高频", "固定", "侧栏", "quick access", "frequent folders", "pin", "sidebar"],
  },
  {
    id: "browse",
    categoryId: "browse",
    titleKey: "settings.categoryBrowse",
    categoryLabelKey: "settings.categoryBrowse",
    keywords: [
      "浏览",
      "视图",
      "网格",
      "瀑布流",
      "卡片",
      "角标",
      "文件名",
      "尺寸",
      "同步状态",
      "音频",
      "视频",
      "gif",
      "动图",
      "自动播放",
      "悬停",
      "封面",
      "快进",
      "步进",
      "缺失文件",
      "browse",
      "grid",
      "masonry",
      "card",
      "badge",
      "caption",
      "hover",
      "audio",
      "video",
      "autoplay",
      "seek",
      "sync status",
      "missing",
    ],
  },
  // Shortcuts
  {
    id: "shortcuts",
    categoryId: "shortcuts",
    titleKey: "settings.categoryShortcuts",
    categoryLabelKey: "settings.categoryShortcuts",
    keywords: [
      "快捷键",
      "热键",
      "按键",
      "冲突",
      "鼠标侧键",
      "导出快捷键",
      "导入快捷键",
      "shortcut",
      "shortcuts",
      "hotkey",
      "keybinding",
      "keyboard",
      "conflict",
    ],
  },
  // AI
  {
    id: "ai",
    categoryId: "ai",
    titleKey: "settings.categoryAi",
    categoryLabelKey: "settings.categoryAi",
    keywords: [
      "ai",
      "ai分析",
      "人工智能",
      "模型",
      "接口",
      "api",
      "api key",
      "密钥",
      "提示词",
      "标签",
      "描述",
      "评分",
      "自动分析",
      "并发",
      "openai",
      "anthropic",
      "dashscope",
      "gemini",
      "model",
      "prompt",
      "analysis",
    ],
  },
  // Semantic Search
  {
    id: "semantic-search",
    categoryId: "semantic-search",
    titleKey: "settings.categorySemanticSearch",
    categoryLabelKey: "settings.categorySemanticSearch",
    keywords: [
      "语义",
      "语义搜索",
      "向量",
      "嵌入",
      "以图搜图",
      "相似",
      "本地模型",
      "ollama",
      "semantic",
      "vector",
      "embedding",
      "similar",
      "gemma",
    ],
  },
  // MCP
  {
    id: "mcp",
    categoryId: "mcp",
    titleKey: "settings.categoryMcp",
    categoryLabelKey: "settings.categoryMcp",
    keywords: [
      "mcp",
      "model context protocol",
      "协议",
      "服务端",
      "端口",
      "令牌",
      "token",
      "claude",
      "cursor",
    ],
  },
  // Plugins
  {
    id: "plugins",
    categoryId: "plugins",
    titleKey: "settings.categoryPlugins",
    categoryLabelKey: "settings.categoryPlugins",
    keywords: [
      "插件",
      "插件市场",
      "社区",
      "安装插件",
      "扩展插件",
      "plugin",
      "plugins",
      "community",
      "marketplace",
      "addon",
    ],
  },
  // Network Proxy
  {
    id: "network",
    categoryId: "network",
    titleKey: "settings.categoryNetwork",
    categoryLabelKey: "settings.categoryNetwork",
    keywords: [
      "网络",
      "代理",
      "网络代理",
      "直连",
      "系统代理",
      "自定义代理",
      "http",
      "https",
      "socks5",
      "端口",
      "绕过",
      "proxy",
      "network",
      "direct",
      "bypass",
    ],
  },
  // Sync
  {
    id: "sync",
    categoryId: "sync",
    titleKey: "settings.categorySync",
    categoryLabelKey: "settings.categorySync",
    keywords: [
      "同步",
      "webdav",
      "nas",
      "服务器",
      "自签名",
      "证书",
      "tls",
      "云端",
      "多端",
      "sync",
      "server",
      "certificate",
    ],
  },
];

function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase();
}

export function searchAppSettings(
  rawQuery: string,
  t: (key: string) => string,
  pluginEntries: readonly PluginSettingsNavEntry[] = [],
): SettingsSearchHit[] {
  const query = normalizeQuery(rawQuery);
  if (!query) return [];

  const tokens = query.split(/\s+/u).filter(Boolean);
  const hits: SettingsSearchHit[] = [];
  const seenCategoryOnly = new Set<AppSettingsCategoryId>();

  for (const entry of APP_SETTINGS_SEARCH_ENTRIES) {
    const title = t(entry.titleKey);
    const categoryLabel = t(entry.categoryLabelKey);
    const haystack = [
      title,
      categoryLabel,
      entry.categoryId,
      ...entry.keywords,
    ]
      .join(" ")
      .toLowerCase();

    if (!tokens.every((token) => haystack.includes(token))) continue;

    if (!entry.sectionId) {
      seenCategoryOnly.add(entry.categoryId);
      hits.push({
        kind: "category",
        id: entry.id,
        categoryId: entry.categoryId,
        title,
      });
    } else {
      hits.push({
        kind: "category",
        id: entry.id,
        categoryId: entry.categoryId,
        sectionId: entry.sectionId,
        title,
        subtitle: categoryLabel,
      });
    }
  }

  // Also check any category label not already matched
  for (const category of APP_SETTINGS_CATEGORIES) {
    if (seenCategoryOnly.has(category.id)) continue;
    const label = t(category.labelKey);
    const haystack = `${label} ${category.id}`.toLowerCase();
    if (tokens.every((token) => haystack.includes(token))) {
      hits.push({
        kind: "category",
        id: category.id,
        categoryId: category.id,
        title: label,
      });
    }
  }

  // Match plugin settings entries
  const pluginCategoryLabel = t("settings.categoryPluginSettings");
  for (const plugin of pluginEntries) {
    const haystack = `${plugin.name} ${plugin.pluginId} ${pluginCategoryLabel} 插件设置 plugin settings`.toLowerCase();
    if (tokens.every((token) => haystack.includes(token))) {
      hits.push({
        kind: "plugin",
        id: `plugin:${plugin.pluginId}`,
        pluginId: plugin.pluginId,
        title: plugin.name,
        subtitle: pluginCategoryLabel,
      });
    }
  }

  return hits;
}
