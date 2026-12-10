import type { ReactNode } from 'react';

import type { PluginUpdatePreview } from '../shared/plugin-manager-api';
import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { useEscapeLayer } from './escape-layer-stack';
import { useT } from './i18n';
import { PluginPermissionList } from './PluginPermissionList';
import { DialogShell } from './ui/patterns';

export type PluginUpdateConfirmDialogProps = {
  readonly pluginName: string;
  readonly currentVersion: string;
  readonly nextVersion: string;
  readonly preview: PluginUpdatePreview | undefined;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error?: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
};

/**
 * Update transparency confirmation dialog displaying release notes/changelog,
 * runtime-mode escalation warnings, and newly requested permissions before
 * applying an update.
 */
export function PluginUpdateConfirmDialog({
  pluginName,
  currentVersion,
  nextVersion,
  preview,
  loading,
  busy,
  error,
  onCancel,
  onConfirm,
}: PluginUpdateConfirmDialogProps): ReactNode {
  const t = useT();
  useEscapeLayer(true, 'nested-dialog', () => {
    if (!busy) onCancel();
  });

  const addedPermissions = preview?.addedPermissions ?? [];
  const addedSet = new Set(addedPermissions);

  return (
    <div className="dialog-backdrop" role="presentation">
      <DialogShell
        className="create-dialog plugin-update-confirm-dialog"
        dialogId="plugin-update-confirm-dialog"
        headerActions={(
          <button
            className="dialog-close"
            disabled={busy}
            onClick={onCancel}
            type="button"
            {...iconActionAttrs(t('common.cancel'))}
          >
            <Icon name="close" size={16} />
          </button>
        )}
        onRequestClose={busy ? undefined : onCancel}
        style={{ padding: 0 }}
        title={t('settings.pluginUpdateDialogTitle', { plugin: pluginName })}
      >
        <div className="plugin-update-version-pill">
          {t('settings.pluginUpdateVersionDiff', {
            current: preview?.currentVersion ?? currentVersion,
            next: preview?.nextVersion ?? nextVersion,
          })}
        </div>

        {loading ? (
          <p className="app-settings-hint" role="status">
            {t('settings.pluginUpdateLoadingPreview')}
          </p>
        ) : (
          <>
            {preview?.runtimeModeEscalated === true ? (
              <div className="plugin-update-escalation-warning" role="alert">
                <Icon name="warning" size={15} />
                <span>{t('settings.pluginUpdateRuntimeEscalation')}</span>
              </div>
            ) : null}

            <section className="plugin-update-section">
              <h4 className="plugin-update-section-title">
                {t('settings.pluginUpdateChangelogTitle')}
              </h4>
              {preview?.changelog !== undefined && preview.changelog.trim() !== '' ? (
                <div className="plugin-update-changelog">
                  {preview.changelog}
                </div>
              ) : (
                <p className="app-settings-hint">{t('settings.pluginUpdateNoChangelog')}</p>
              )}
            </section>

            <section className="plugin-update-section">
              <h4 className="plugin-update-section-title">
                {t('settings.pluginUpdateAddedPermissionsTitle')}
              </h4>
              {preview !== undefined && !preview.permissionsVerified ? (
                <p className="app-settings-hint">
                  {t('settings.pluginUpdatePermissionsUnverified')}
                </p>
              ) : addedPermissions.length > 0 ? (
                <PluginPermissionList
                  compact
                  highlightAdded={addedSet}
                  permissions={addedPermissions}
                />
              ) : (
                <p className="app-settings-hint">
                  {t('settings.pluginUpdateNoNewPermissions')}
                </p>
              )}
            </section>
          </>
        )}

        {error === undefined ? null : (
          <p className="plugin-settings-error" role="status">{error}</p>
        )}

        <div className="dialog-actions">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onCancel}
            type="button"
          >
            {t('common.cancel')}
          </button>
          <button
            className="primary-button"
            data-dialog-default-action="true"
            disabled={busy || loading}
            onClick={onConfirm}
            type="button"
          >
            {t('settings.pluginUpdateConfirmAction')}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
