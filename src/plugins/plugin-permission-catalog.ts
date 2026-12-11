import type { PluginPermission } from './plugin-manifest';
import type { PluginRuntimeMode } from './plugin-runtime-mode';

export type PluginPermissionRiskLevel = 'high' | 'medium' | 'low';
export type PluginPermissionLocale = 'zh-CN' | 'en';

export type PluginPermissionCatalogEntry = {
  readonly risk: PluginPermissionRiskLevel;
  readonly label: {
    readonly 'zh-CN': string;
    readonly en: string;
  };
};

export type FormattedPluginPermission = {
  readonly id: string;
  readonly label: string;
  readonly risk: PluginPermissionRiskLevel;
  readonly riskLabel: string;
};

export type PluginPermissionDiff = {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly unchanged: readonly string[];
  readonly runtimeModeEscalated: boolean;
  readonly hasRiskIncrease: boolean;
};

const RISK_ORDER: Record<PluginPermissionRiskLevel, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

const RISK_LABELS: Record<PluginPermissionRiskLevel, Record<PluginPermissionLocale, string>> = {
  high: { 'zh-CN': '高风险', en: 'High Risk' },
  medium: { 'zh-CN': '中风险', en: 'Medium Risk' },
  low: { 'zh-CN': '基础权限', en: 'Basic' },
};

export const PLUGIN_PERMISSION_CATALOG: Record<PluginPermission, PluginPermissionCatalogEntry> = {
  'library.read': {
    risk: 'low',
    label: { 'zh-CN': '读取资源库基本信息', en: 'Read basic library information' },
  },
  'history.write': {
    risk: 'medium',
    label: { 'zh-CN': '写入撤销与重做历史记录', en: 'Write undo/redo history entries' },
  },
  'folder.read': {
    risk: 'low',
    label: { 'zh-CN': '读取文件夹结构', en: 'Read folder structure' },
  },
  'folder.write': {
    risk: 'medium',
    label: { 'zh-CN': '创建、修改或整理文件夹', en: 'Create, modify, or organize folders' },
  },
  'asset.read': {
    risk: 'low',
    label: { 'zh-CN': '读取素材列表与基础信息', en: 'Read asset list and basic info' },
  },
  'metadata.read': {
    risk: 'low',
    label: { 'zh-CN': '读取素材元数据与属性', en: 'Read asset metadata and properties' },
  },
  'tag.read': {
    risk: 'low',
    label: { 'zh-CN': '读取标签信息', en: 'Read tags' },
  },
  'collection.read': {
    risk: 'low',
    label: { 'zh-CN': '读取合集与智能集合', en: 'Read collections and smart folders' },
  },
  'job.read': {
    risk: 'low',
    label: { 'zh-CN': '查看后台任务状态', en: 'View background job status' },
  },
  'metadata.write': {
    risk: 'medium',
    label: { 'zh-CN': '修改素材元数据与备注', en: 'Modify asset metadata and notes' },
  },
  'tag.write': {
    risk: 'medium',
    label: { 'zh-CN': '添加、修改或移除素材标签', en: 'Add, edit, or remove asset tags' },
  },
  'collection.write': {
    risk: 'medium',
    label: { 'zh-CN': '创建或修改合集内容', en: 'Create or modify collections' },
  },
  'ai.enqueue': {
    risk: 'medium',
    label: { 'zh-CN': '触发 AI 分析或处理任务', en: 'Enqueue AI analysis or processing tasks' },
  },
  'job.manage': {
    risk: 'medium',
    label: { 'zh-CN': '创建、暂停或取消后台任务', en: 'Create, pause, or cancel background jobs' },
  },
  'file.import': {
    risk: 'medium',
    label: { 'zh-CN': '向资源库导入新文件', en: 'Import new files into the library' },
  },
  'file.move': {
    risk: 'high',
    label: { 'zh-CN': '移动素材文件位置', en: 'Move asset files' },
  },
  'file.rename': {
    risk: 'high',
    label: { 'zh-CN': '重命名素材文件', en: 'Rename asset files' },
  },
  'trash.write': {
    risk: 'high',
    label: { 'zh-CN': '将素材移入回收站', en: 'Move assets to trash' },
  },
  'clipboard.read': {
    risk: 'medium',
    label: { 'zh-CN': '读取系统剪贴板内容', en: 'Read system clipboard contents' },
  },
  'clipboard.write': {
    risk: 'low',
    label: { 'zh-CN': '写入内容到系统剪贴板', en: 'Write content to system clipboard' },
  },
  'content.read': {
    risk: 'medium',
    label: { 'zh-CN': '读取素材原始文件内容', en: 'Read raw asset file contents' },
  },
  'content.write': {
    risk: 'high',
    label: { 'zh-CN': '修改或覆盖素材原始文件内容', en: 'Modify or overwrite raw asset file contents' },
  },
  'net.fetch': {
    risk: 'high',
    label: { 'zh-CN': '访问外部网络与远程接口', en: 'Access external network and remote APIs' },
  },
  'storage.read': {
    risk: 'low',
    label: { 'zh-CN': '读取插件自身存储的数据', en: 'Read plugin-owned storage data' },
  },
  'storage.write': {
    risk: 'low',
    label: { 'zh-CN': '保存插件自身配置与数据', en: 'Save plugin-owned settings and data' },
  },
  'data.files': {
    risk: 'medium',
    label: { 'zh-CN': '在插件专属数据目录读写文件', en: 'Read and write files in plugin data directory' },
  },
  'secrets.read': {
    risk: 'high',
    label: { 'zh-CN': '读取插件保存的密钥或凭据', en: 'Read stored plugin secrets or credentials' },
  },
  'secrets.write': {
    risk: 'high',
    label: { 'zh-CN': '保存或修改插件密钥与凭据', en: 'Store or update plugin secrets and credentials' },
  },
  'ui.workspace': {
    risk: 'low',
    label: { 'zh-CN': '在主工作区展示自定义视图', en: 'Display custom views in workspace' },
  },
  'ui.inspector': {
    risk: 'low',
    label: { 'zh-CN': '在右侧检查器展示自定义面板', en: 'Display custom panels in inspector' },
  },
  'ui.viewer': {
    risk: 'low',
    label: { 'zh-CN': '在素材查看器中添加扩展视图或浮层', en: 'Add views or overlays in asset viewer' },
  },
  'ui.settings': {
    risk: 'low',
    label: { 'zh-CN': '提供插件专属设置页面', en: 'Provide custom plugin settings pages' },
  },
  'ui.notify': {
    risk: 'low',
    label: { 'zh-CN': '发送应用内通知提示', en: 'Show in-app notifications' },
  },
  'ui.dialogs': {
    risk: 'low',
    label: { 'zh-CN': '弹出插件交互对话框', en: 'Open interactive plugin dialogs' },
  },
  'media.binaries': {
    risk: 'high',
    label: { 'zh-CN': '调用内置或外部媒体处理工具', en: 'Invoke bundled or external media binaries' },
  },
  'input.shortcut': {
    risk: 'low',
    label: { 'zh-CN': '注册自定义快捷键', en: 'Register custom keyboard shortcuts' },
  },
  'input.capture.viewer': {
    risk: 'medium',
    label: { 'zh-CN': '在查看器内监听键盘与指针输入', en: 'Capture keyboard and pointer input in viewer' },
  },
  'input.capture.application': {
    risk: 'high',
    label: { 'zh-CN': '在应用全局监听键盘与指针输入', en: 'Capture application-wide keyboard and pointer input' },
  },
  'hook.blocking': {
    risk: 'high',
    label: { 'zh-CN': '拦截并阻止资源库操作流程', en: 'Intercept and block library actions' },
  },
  'preview.provider': {
    risk: 'low',
    label: { 'zh-CN': '为特定格式提供素材预览', en: 'Provide asset previews for custom formats' },
  },
  'thumbnail.provider': {
    risk: 'low',
    label: { 'zh-CN': '为特定格式生成缩略图', en: 'Generate thumbnails for custom formats' },
  },
  'metadata.extractor': {
    risk: 'low',
    label: { 'zh-CN': '提取特定格式的素材元数据', en: 'Extract metadata for custom formats' },
  },
  'import.provider': {
    risk: 'medium',
    label: { 'zh-CN': '自定义文件导入解析流程', en: 'Provide custom file import handling' },
  },
  'export.provider': {
    risk: 'medium',
    label: { 'zh-CN': '自定义素材导出流程', en: 'Provide custom asset export handling' },
  },
  'ai.provider': {
    risk: 'medium',
    label: { 'zh-CN': '提供自定义 AI 分析能力', en: 'Provide custom AI analysis capabilities' },
  },
  'derived-field.provider': {
    risk: 'low',
    label: { 'zh-CN': '计算并展示素材派生字段', en: 'Compute and display derived asset fields' },
  },
  'search.provider': {
    risk: 'low',
    label: { 'zh-CN': '扩展素材搜索与筛选能力', en: 'Extend asset search and filtering' },
  },
  'theme.trusted-css': {
    risk: 'high',
    label: { 'zh-CN': '注入自定义样式表以修改界面外观', en: 'Inject custom CSS stylesheets into the UI' },
  },
};

function normalizeLocale(locale: string): PluginPermissionLocale {
  return locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export function getPluginPermissionRiskLabel(
  risk: PluginPermissionRiskLevel,
  locale: string,
): string {
  return RISK_LABELS[risk][normalizeLocale(locale)];
}

export function describePluginPermission(
  permission: string,
  locale: string,
): FormattedPluginPermission {
  const normalizedLocale = normalizeLocale(locale);
  const entry = (PLUGIN_PERMISSION_CATALOG as Record<string, PluginPermissionCatalogEntry | undefined>)[permission];
  if (entry === undefined) {
    return {
      id: permission,
      label: permission,
      risk: 'medium',
      riskLabel: RISK_LABELS.medium[normalizedLocale],
    };
  }
  return {
    id: permission,
    label: entry.label[normalizedLocale],
    risk: entry.risk,
    riskLabel: RISK_LABELS[entry.risk][normalizedLocale],
  };
}

/**
 * Translates and deduplicates plugin permissions, ordered from highest risk to
 * lowest so security-relevant capabilities appear first.
 */
export function formatPluginPermissions(
  permissions: readonly string[],
  locale: string,
): FormattedPluginPermission[] {
  const seen = new Set<string>();
  const items: FormattedPluginPermission[] = [];
  for (const permission of permissions) {
    if (seen.has(permission)) continue;
    seen.add(permission);
    items.push(describePluginPermission(permission, locale));
  }
  return items.sort((left, right) => {
    const riskDiff = RISK_ORDER[left.risk] - RISK_ORDER[right.risk];
    if (riskDiff !== 0) return riskDiff;
    return left.id.localeCompare(right.id);
  });
}

export function formatPluginPermissionsSummary(
  permissions: readonly string[],
  locale: string,
): string {
  const separator = normalizeLocale(locale) === 'zh-CN' ? '、' : ', ';
  return formatPluginPermissions(permissions, locale)
    .map((item) => item.label)
    .join(separator);
}

/**
 * Computes added/removed permissions and runtime-mode escalation between an
 * installed plugin package and an incoming update candidate.
 */
export function diffPluginPermissions(input: {
  currentPermissions: readonly string[];
  nextPermissions: readonly string[];
  currentRuntimeMode?: PluginRuntimeMode;
  nextRuntimeMode?: PluginRuntimeMode;
}): PluginPermissionDiff {
  const currentSet = new Set(input.currentPermissions);
  const nextSet = new Set(input.nextPermissions);
  const added: string[] = [];
  const unchanged: string[] = [];
  const removed: string[] = [];

  for (const permission of nextSet) {
    if (currentSet.has(permission)) {
      unchanged.push(permission);
    } else {
      added.push(permission);
    }
  }
  for (const permission of currentSet) {
    if (!nextSet.has(permission)) {
      removed.push(permission);
    }
  }

  added.sort();
  unchanged.sort();
  removed.sort();

  const runtimeModeEscalated = input.currentRuntimeMode === 'restricted'
    && input.nextRuntimeMode === 'unrestricted';

  return {
    added,
    removed,
    unchanged,
    runtimeModeEscalated,
    hasRiskIncrease: added.length > 0 || runtimeModeEscalated,
  };
}
