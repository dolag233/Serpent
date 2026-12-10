import type { ReactNode } from 'react';

import { formatPluginPermissions } from '../plugins/plugin-permission-catalog';
import { useLocale, useT } from './i18n';

export type PluginPermissionListProps = {
  readonly permissions: readonly string[];
  readonly highlightAdded?: ReadonlySet<string>;
  readonly emptyText?: string;
  readonly compact?: boolean;
};

/**
 * Renders plugin permissions as a clean vertical list with localized human-readable
 * descriptions and risk level badges (高风险 / 中风险 / 基础权限).
 */
export function PluginPermissionList({
  permissions,
  highlightAdded,
  emptyText,
  compact = false,
}: PluginPermissionListProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const formatted = formatPluginPermissions(permissions, locale);

  if (formatted.length === 0) {
    return (
      <p className="app-settings-hint plugin-permission-empty">
        {emptyText ?? t('settings.pluginNoPermissions')}
      </p>
    );
  }

  return (
    <ul className={`plugin-permission-list${compact ? ' plugin-permission-list--compact' : ''}`}>
      {formatted.map((item) => {
        const isAdded = highlightAdded?.has(item.id) === true;
        return (
          <li
            className={`plugin-permission-item${isAdded ? ' plugin-permission-item--added' : ''}`}
            key={item.id}
          >
            <span className={`plugin-permission-risk-badge plugin-permission-risk-badge--${item.risk}`}>
              {item.riskLabel}
            </span>
            <span className="plugin-permission-label">{item.label}</span>
            {isAdded ? (
              <span className="plugin-permission-added-badge">
                {t('settings.pluginPermissionAddedBadge')}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
