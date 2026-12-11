import type { ReactNode } from 'react';

import type { PluginCrashAttributionSummary } from '../shared/plugin-manager-api';
import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { useT } from './i18n';
import { DialogShell } from './ui/patterns';

export type PluginCrashAttributionDialogProps = {
  readonly records: readonly PluginCrashAttributionSummary[];
  readonly busyPluginId: string | null;
  readonly onDisablePlugin: (record: PluginCrashAttributionSummary) => void;
  readonly onIgnore: (record: PluginCrashAttributionSummary) => void;
  readonly onIgnoreAll: () => void;
};

/**
 * Startup crash/hang attribution dialog naming the exact culprit plugin
 * (name + ID + crashed/hung reason) with 1-click Disable and Ignore actions.
 */
export function PluginCrashAttributionDialog({
  records,
  busyPluginId,
  onDisablePlugin,
  onIgnore,
  onIgnoreAll,
}: PluginCrashAttributionDialogProps): ReactNode {
  const t = useT();
  if (records.length === 0) return null;

  const isBusy = busyPluginId !== null;

  function reasonLabel(reason: PluginCrashAttributionSummary['reason']): string {
    switch (reason) {
      case 'hung':
        return t('dialog.pluginCrashAttribution.reasonHung');
      case 'startup-failed':
        return t('dialog.pluginCrashAttribution.reasonStartupFailed');
      case 'crashed':
        return t('dialog.pluginCrashAttribution.reasonCrashed');
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog plugin-crash-attribution-dialog"
        dialogId="plugin-crash-attribution"
        headerActions={
          <button
            className="dialog-close"
            disabled={isBusy}
            onClick={onIgnoreAll}
            type="button"
            {...iconActionAttrs(t('dialog.pluginCrashAttribution.ignore'))}
          >
            <Icon name="close" size={16} />
          </button>
        }
        onRequestClose={isBusy ? undefined : onIgnoreAll}
        style={{ padding: 0 }}
        title={t('dialog.pluginCrashAttribution.title')}
      >
        <p className="dialog-body-copy">
          {t('dialog.pluginCrashAttribution.body')}
        </p>
        <ul className="plugin-crash-attribution-list">
          {records.map((record) => {
            const rowBusy = busyPluginId === record.pluginId;
            return (
              <li className="plugin-crash-attribution-item" key={record.pluginId}>
                <div className="plugin-crash-attribution-meta">
                  <div className="plugin-crash-attribution-title-row">
                    <strong>{record.pluginName}</strong>
                    <span
                      className={`plugin-crash-reason-badge plugin-crash-reason-badge--${record.reason}`}
                    >
                      {reasonLabel(record.reason)}
                    </span>
                  </div>
                  <span className="app-settings-hint plugin-crash-attribution-id">
                    {record.pluginId}
                  </span>
                </div>
                <div className="plugin-crash-attribution-actions">
                  <button
                    className="secondary-button"
                    disabled={isBusy}
                    onClick={() => onIgnore(record)}
                    type="button"
                  >
                    {t('dialog.pluginCrashAttribution.ignore')}
                  </button>
                  <button
                    className="primary-button"
                    disabled={isBusy}
                    onClick={() => onDisablePlugin(record)}
                    type="button"
                  >
                    {rowBusy
                      ? t('common.loading')
                      : t('dialog.pluginCrashAttribution.disablePlugin')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </DialogShell>
    </div>
  );
}
