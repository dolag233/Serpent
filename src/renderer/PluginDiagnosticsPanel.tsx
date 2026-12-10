import type { CSSProperties, ReactNode } from 'react';

import type {
  PluginManagerPackageSummary,
  PluginManagerResolutionSummary,
} from '../shared/plugin-manager-api';
import { Icon } from './Icons';
import { useLocale } from './i18n';
import { formatPluginPermissions, formatPluginPermissionsSummary } from '../plugins/plugin-permission-catalog';

export type PluginDiagnosticsContributionsSummary = {
  readonly commands?: number;
  readonly menus?: number;
  readonly total?: number;
  readonly hooks?: number;
  readonly events?: number;
};

export type PluginDiagnosticsPanelProps = {
  readonly pluginPackage: PluginManagerPackageSummary;
  readonly resolution: PluginManagerResolutionSummary | undefined;
  readonly safeMode: boolean;
  readonly contributions?: PluginDiagnosticsContributionsSummary;
};

type DiagnosticStatusTone = 'ok' | 'warn' | 'danger' | 'neutral';

type DiagnosticStatusSummary = {
  readonly label: string;
  readonly tone: DiagnosticStatusTone;
  readonly detail?: string;
};

const panelStyle: CSSProperties = {
  display: 'grid',
  gap: '6px',
  marginTop: '8px',
  padding: '8px 10px',
  borderRadius: 'calc(6px * var(--ui-radius-scale, 1))',
  border: '1px solid var(--border)',
  background: 'var(--raised-2)',
  color: 'var(--text)',
  fontSize: 'calc(11.5px * var(--ui-font-scale, 1))',
  lineHeight: 1.45,
};

const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px 12px',
};

const itemStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
  color: 'var(--secondary)',
};

const labelStyle: CSSProperties = {
  color: 'var(--tertiary)',
};

const valueStyle: CSSProperties = {
  color: 'var(--text)',
};

const monoValueStyle: CSSProperties = {
  color: 'var(--text)',
  fontFamily: 'var(--font-mono)',
  fontSize: 'calc(11px * var(--ui-font-scale, 1))',
};

function statusBadgeStyle(tone: DiagnosticStatusTone): CSSProperties {
  const color = tone === 'ok'
    ? 'var(--success)'
    : tone === 'danger'
      ? 'var(--danger)'
      : tone === 'warn'
        ? 'var(--warning-fg)'
        : 'var(--secondary)';
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    color,
    fontWeight: 600,
  };
}

function detailBoxStyle(tone: DiagnosticStatusTone): CSSProperties {
  const color = tone === 'danger' ? 'var(--danger)' : 'var(--warning-fg)';
  return {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '6px',
    paddingTop: '4px',
    borderTop: '1px solid var(--divider)',
    color,
    fontSize: 'calc(11.5px * var(--ui-font-scale, 1))',
  };
}

function resolveStatusSummary(
  pluginPackage: PluginManagerPackageSummary,
  resolution: PluginManagerResolutionSummary | undefined,
  safeMode: boolean,
  isZh: boolean,
): DiagnosticStatusSummary {
  if (pluginPackage.status === 'invalid') {
    const code = pluginPackage.errorCode ?? 'unknown';
    return {
      label: isZh ? '包校验失败' : 'Invalid Package',
      tone: 'danger',
      detail: isZh
        ? `错误代码：${code}。请检查清单与入口文件，或重新安装插件包。`
        : `Error code: ${code}. Check the plugin manifest and entry file, or reinstall the package.`,
    };
  }

  if (resolution === undefined || resolution.status === 'not-installed') {
    return {
      label: isZh ? '未激活' : 'Inactive',
      tone: 'neutral',
    };
  }

  switch (resolution.status) {
    case 'resolved': {
      const selectedMatchesScope = (resolution.selection === 'use-global' && pluginPackage.scope === 'user')
        || (resolution.selection === 'use-library' && pluginPackage.scope === 'library');
      if (!selectedMatchesScope) {
        return {
          label: isZh ? '由另一安装范围接管' : 'Overridden by other scope',
          tone: 'neutral',
        };
      }
      if (safeMode && pluginPackage.runtimeMode === 'unrestricted') {
        return {
          label: isZh ? '安全模式已暂停' : 'Paused (Safe Mode)',
          tone: 'warn',
          detail: isZh
            ? '安全模式启用期间受信任 Node.js 插件不会运行；关闭上方安全模式即可恢复。'
            : 'Trusted Node.js plugins are suspended while Safe Mode is active; turn off Safe Mode above to resume.',
        };
      }
      return {
        label: isZh ? '已激活' : 'Active',
        tone: 'ok',
      };
    }
    case 'disabled': {
      if (resolution.reason === 'quarantined') {
        return {
          label: isZh ? '已隔离 (Quarantined)' : 'Quarantined',
          tone: 'danger',
          detail: isZh
            ? '插件进程连续异常退出已被自动隔离。请查看诊断日志后点击下方「重新启用」恢复。'
            : 'Isolated after repeated runtime crashes. Review logs and click Re-enable below to restore.',
        };
      }
      if (resolution.reason === 'safe-mode') {
        return {
          label: isZh ? '安全模式已停用' : 'Disabled (Safe Mode)',
          tone: 'warn',
          detail: isZh
            ? '当前开启了安全模式，非受限插件已被停用；关闭安全模式后可恢复运行。'
            : 'Safe Mode is enabled, so unrestricted plugins are disabled. Turn off Safe Mode to restore.',
        };
      }
      return {
        label: isZh ? '已手动停用' : 'Disabled',
        tone: 'neutral',
        detail: isZh
          ? '当前资源库已停用此插件；打开右上角开关即可启用。'
          : 'Disabled for this library; toggle the switch above to enable.',
      };
    }
    case 'awaiting-trust':
      return {
        label: resolution.reason === 'denied'
          ? (isZh ? '已拒绝信任' : 'Trust Denied')
          : (isZh ? '等待信任确认' : 'Awaiting Trust'),
        tone: 'warn',
        detail: isZh
          ? '资源库级插件需要明确授信后才能激活；请打开开关并确认风险提示。'
          : 'Library-scoped plugins require explicit trust before activation. Toggle enable and confirm trust.',
      };
    case 'requires-confirmation': {
      const reasonText = (() => {
        switch (resolution.reason) {
          case 'permissions-increased':
            return isZh ? '插件声明了新的权限' : 'Plugin requested additional permissions';
          case 'runtime-mode-changed':
            return isZh ? '运行模式发生变更' : 'Plugin runtime mode changed';
          case 'source-changed':
            return isZh ? '插件安装来源发生变化' : 'Plugin installation source changed';
          case 'selected-package-unavailable':
            return isZh ? '原选定版本已不可用' : 'Previously selected package is unavailable';
        }
      })();
      return {
        label: isZh ? '需要重新确认' : 'Needs Confirmation',
        tone: 'warn',
        detail: isZh
          ? `${reasonText}，请在下方选择要激活的版本或停用。`
          : `${reasonText}. Choose an action below to confirm or disable.`,
      };
    }
    case 'conflict':
      return {
        label: isZh ? '版本冲突' : 'Scope Conflict',
        tone: 'warn',
        detail: isZh
          ? '全局与当前资源库均安装了该插件，请在下方选择要生效的版本。'
          : 'Both user-level and library-level packages are installed. Select which scope to activate below.',
      };
  }
}

export function PluginDiagnosticsPanel({
  pluginPackage,
  resolution,
  safeMode,
  contributions,
}: PluginDiagnosticsPanelProps): ReactNode {
  const { locale } = useLocale();
  const isZh = locale === 'zh-CN';

  const runtimeLabel = pluginPackage.runtimeMode === 'unrestricted'
    ? (isZh ? 'Trusted Node.js (受信任)' : 'Trusted Node.js')
    : (isZh ? 'Standard QuickJS (沙箱)' : 'Standard QuickJS');

  const statusSummary = resolveStatusSummary(pluginPackage, resolution, safeMode, isZh);

  const permissions = pluginPackage.permissions;
  const formattedPermissions = formatPluginPermissions(permissions, locale);
  const maxPreview = 4;
  const listSeparator = isZh ? '、' : ', ';
  const permissionsText = formattedPermissions.length === 0
    ? (isZh ? '无' : 'None')
    : formattedPermissions.length <= maxPreview
      ? `${formattedPermissions.length} (${formattedPermissions.map((item) => item.label).join(listSeparator)})`
      : `${formattedPermissions.length} (${formattedPermissions.slice(0, maxPreview).map((item) => item.label).join(listSeparator)} +${formattedPermissions.length - maxPreview})`;
  const permissionsFullTip = formattedPermissions.length > maxPreview
    ? formatPluginPermissionsSummary(permissions, locale)
    : undefined;

  const metricParts: string[] = [];
  if (contributions?.total !== undefined) {
    metricParts.push(isZh ? `贡献 ${contributions.total}` : `Contributions ${contributions.total}`);
  }
  if (contributions?.commands !== undefined) {
    metricParts.push(isZh ? `命令 ${contributions.commands}` : `Commands ${contributions.commands}`);
  }
  if (contributions?.menus !== undefined) {
    metricParts.push(isZh ? `菜单 ${contributions.menus}` : `Menus ${contributions.menus}`);
  }
  if (contributions?.hooks !== undefined) {
    metricParts.push(isZh ? `Hook ${contributions.hooks}` : `Hooks ${contributions.hooks}`);
  }
  if (contributions?.events !== undefined) {
    metricParts.push(isZh ? `事件 ${contributions.events}` : `Events ${contributions.events}`);
  }

  return (
    <div
      className="plugin-diagnostics-panel"
      data-plugin-diagnostics={pluginPackage.pluginId}
      style={panelStyle}
    >
      <div style={rowStyle}>
        <span style={itemStyle}>
          <span style={labelStyle}>{isZh ? '状态' : 'Status'}</span>
          <span style={statusBadgeStyle(statusSummary.tone)}>{statusSummary.label}</span>
        </span>
        <span style={itemStyle}>
          <span style={labelStyle}>{isZh ? '运行时' : 'Runtime'}</span>
          <span style={valueStyle}>{runtimeLabel}</span>
        </span>
        <span
          style={itemStyle}
          {...(permissionsFullTip !== undefined ? { 'data-hover-tip': permissionsFullTip } : {})}
        >
          <span style={labelStyle}>{isZh ? '权限' : 'Permissions'}</span>
          <span style={monoValueStyle}>{permissionsText}</span>
        </span>
        {metricParts.length > 0 ? (
          <span style={itemStyle}>
            <span style={labelStyle}>{isZh ? '活跃注册' : 'Active'}</span>
            <span style={valueStyle}>{metricParts.join(' · ')}</span>
          </span>
        ) : null}
      </div>
      {statusSummary.detail !== undefined ? (
        <div role="status" style={detailBoxStyle(statusSummary.tone)}>
          <Icon
            name={statusSummary.tone === 'danger' ? 'alert-circle' : 'info'}
            size={13}
          />
          <span>{statusSummary.detail}</span>
        </div>
      ) : null}
    </div>
  );
}
