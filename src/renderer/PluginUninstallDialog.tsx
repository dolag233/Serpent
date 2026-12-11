import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { useEscapeLayer } from './escape-layer-stack';
import { useT } from './i18n';
import { formatPluginByteSize } from './plugin-display-utils';
import { DialogShell } from './ui/patterns';

export type PluginUninstallDialogProps = {
  readonly pluginName: string;
  readonly scopeLabel: string;
  readonly version: string;
  readonly dataSizeBytes?: number;
  readonly dataFootprintLoading?: boolean;
  readonly purgeData?: boolean;
  readonly onPurgeDataChange?: (checked: boolean) => void;
  readonly busy?: boolean;
  readonly error?: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
};

/** Confirmation gate for removing one installed plugin package. */
export function PluginUninstallDialog({
  pluginName,
  scopeLabel,
  version,
  dataSizeBytes,
  dataFootprintLoading = false,
  purgeData = false,
  onPurgeDataChange,
  busy = false,
  error,
  onCancel,
  onConfirm,
}: PluginUninstallDialogProps) {
  const t = useT();
  useEscapeLayer(true, 'nested-dialog', () => {
    if (!busy) onCancel();
  });

  const formattedFootprint = dataSizeBytes === undefined
    ? '0 B'
    : formatPluginByteSize(dataSizeBytes);

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
    >
      <DialogShell
        className="create-dialog plugin-uninstall-dialog"
        dialogId="plugin-uninstall-dialog"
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
        title={t('settings.pluginUninstallTitle')}
      >
        <p className="dialog-body-copy">
          {t('settings.pluginUninstallConfirm', {
            plugin: pluginName,
            scope: scopeLabel,
            version,
          })}
        </p>
        {onPurgeDataChange !== undefined ? (
          <div className="plugin-uninstall-cleanup">
            <p className="app-settings-hint plugin-uninstall-footprint">
              {dataFootprintLoading
                ? t('settings.pluginUninstallDataFootprintLoading')
                : t('settings.pluginUninstallDataFootprint', { size: formattedFootprint })}
            </p>
            <label className="plugin-checkbox-row">
              <input
                checked={purgeData}
                disabled={busy}
                onChange={(event) => onPurgeDataChange(event.target.checked)}
                type="checkbox"
              />
              <span>{t('settings.pluginUninstallPurgeData')}</span>
            </label>
          </div>
        ) : null}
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
            disabled={busy}
            onClick={onConfirm}
            type="button"
          >
            {t('settings.pluginUninstall')}
          </button>
        </div>
      </DialogShell>
    </div>
  );
}
