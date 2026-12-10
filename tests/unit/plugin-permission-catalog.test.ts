import { describe, expect, it } from 'vitest';

import { pluginPermissionSchema } from '../../src/plugins/plugin-manifest';
import {
  PLUGIN_PERMISSION_CATALOG,
  describePluginPermission,
  diffPluginPermissions,
  formatPluginPermissions,
  formatPluginPermissionsSummary,
} from '../../src/plugins/plugin-permission-catalog';

describe('plugin-permission-catalog', () => {
  it('defines Chinese and English descriptions and risk levels for every manifest permission', () => {
    for (const permission of pluginPermissionSchema.options) {
      const entry = PLUGIN_PERMISSION_CATALOG[permission];
      expect(entry).toBeDefined();
      expect(entry.label['zh-CN'].trim().length).toBeGreaterThan(0);
      expect(entry.label.en.trim().length).toBeGreaterThan(0);
      expect(['high', 'medium', 'low']).toContain(entry.risk);
    }
  });

  it('formats and sorts permissions by risk level (high -> medium -> low) in Chinese and English', () => {
    const formattedZh = formatPluginPermissions(
      ['asset.read', 'net.fetch', 'tag.write', 'net.fetch', 'file.rename'],
      'zh-CN',
    );
    expect(formattedZh.map((item) => item.id)).toEqual([
      'file.rename',
      'net.fetch',
      'tag.write',
      'asset.read',
    ]);
    expect(formattedZh[0]?.riskLabel).toBe('高风险');
    expect(formattedZh[2]?.riskLabel).toBe('中风险');
    expect(formattedZh[3]?.riskLabel).toBe('基础权限');

    const formattedEn = formatPluginPermissions(['net.fetch', 'asset.read'], 'en');
    expect(formattedEn[0]?.riskLabel).toBe('High Risk');
    expect(formattedEn[1]?.riskLabel).toBe('Basic');
  });

  it('falls back gracefully for unknown permission IDs and builds localized summaries', () => {
    const unknown = describePluginPermission('future.experimental', 'zh-CN');
    expect(unknown.id).toBe('future.experimental');
    expect(unknown.label).toBe('future.experimental');
    expect(unknown.risk).toBe('medium');

    const summaryZh = formatPluginPermissionsSummary(['asset.read', 'net.fetch'], 'zh-CN');
    expect(summaryZh).toContain('、');
    expect(summaryZh).not.toContain('net.fetch');
  });

  it('diffs added/removed permissions and detects runtime-mode escalation on updates', () => {
    const escalated = diffPluginPermissions({
      currentPermissions: ['asset.read', 'tag.read'],
      nextPermissions: ['asset.read', 'net.fetch', 'file.move'],
      currentRuntimeMode: 'restricted',
      nextRuntimeMode: 'unrestricted',
    });
    expect(escalated.added).toEqual(['file.move', 'net.fetch']);
    expect(escalated.removed).toEqual(['tag.read']);
    expect(escalated.unchanged).toEqual(['asset.read']);
    expect(escalated.runtimeModeEscalated).toBe(true);
    expect(escalated.hasRiskIncrease).toBe(true);

    const safeUpdate = diffPluginPermissions({
      currentPermissions: ['asset.read', 'tag.write'],
      nextPermissions: ['asset.read'],
      currentRuntimeMode: 'restricted',
      nextRuntimeMode: 'restricted',
    });
    expect(safeUpdate.added).toEqual([]);
    expect(safeUpdate.removed).toEqual(['tag.write']);
    expect(safeUpdate.runtimeModeEscalated).toBe(false);
    expect(safeUpdate.hasRiskIncrease).toBe(false);
  });
});
