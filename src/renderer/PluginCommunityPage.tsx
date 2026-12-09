import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import type {
  PluginCommunityCatalogSnapshot,
  PluginCommunityPluginSummary,
  PluginManagerPackageSummary,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import type { PluginInstallProgress } from '../shared/plugin-install-progress';
import { pickLocalizedText, resolvePluginDisplayCopy } from '../plugins/plugin-localized-copy';
import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { useEscapeLayer } from './escape-layer-stack';
import { useLocale, useT } from './i18n';
import { formatPluginByteSize, isPluginVersionNewer } from './plugin-display-utils';
import { PluginCommunityDetailPage, PluginCommunityThumb, PluginTierBadge } from './PluginCommunityDetailPage';
import { PluginUninstallDialog } from './PluginUninstallDialog';
import { DialogShell } from './ui/patterns';
import { Select } from './ui/primitives';

type PluginCommunityPageProps = {
  readonly api: SerpentPluginManagerApi | undefined;
  readonly libraryId: string | undefined;
  readonly refreshKey: string | null;
  readonly detailPluginId?: string;
  readonly onDetailPluginIdChange?: (pluginId: string | undefined) => void;
  readonly onDetailTitleChange?: (title: string | undefined) => void;
  readonly onInstalled: () => void;
};

type InstallScope = 'user' | 'library';

type PluginSnapshot = Extract<
  Awaited<ReturnType<SerpentPluginManagerApi['request']>>,
  { ok: true; packages: unknown }
>;

function formatPluginManagerFailure(
  response: Extract<Awaited<ReturnType<SerpentPluginManagerApi['request']>>, { ok: false }>,
  t: ReturnType<typeof useT>,
): string {
  if (response.message !== undefined && response.message.trim() !== '') {
    return t('settings.pluginOperationFailedDetail', {
      code: response.failureCode ?? response.code,
      message: response.message,
    });
  }
  return t('settings.pluginOperationFailed', { code: response.failureCode ?? response.code });
}

export function PluginCommunityPage({
  api,
  libraryId,
  refreshKey,
  detailPluginId,
  onDetailPluginIdChange,
  onDetailTitleChange,
  onInstalled,
}: PluginCommunityPageProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const [catalog, setCatalog] = useState<PluginCommunityCatalogSnapshot | undefined>();
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [packages, setPackages] = useState<readonly PluginManagerPackageSummary[]>([]);
  const [error, setError] = useState<string | undefined>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [installTarget, setInstallTarget] = useState<PluginCommunityPluginSummary | undefined>();
  const [installScope, setInstallScope] = useState<InstallScope>(libraryId === undefined ? 'user' : 'library');
  const [operationId, setOperationId] = useState<string | undefined>();
  const [progress, setProgress] = useState<PluginInstallProgress | undefined>();
  const [installError, setInstallError] = useState<string | undefined>();
  const [pendingUninstall, setPendingUninstall] = useState<{
    readonly pluginId: string;
    readonly version: string;
    readonly scope: InstallScope;
    readonly displayName: string;
  } | null>(null);

  const load = useCallback(async () => {
    if (api === undefined) {
      setError(t('settings.pluginUnavailable'));
      setCatalogLoading(false);
      return;
    }
    setCatalogLoading(true);
    setError(undefined);
    try {
      const [catalogResponse, listResponse] = await Promise.all([
        api.request({ type: 'plugin-manager.community-catalog', refresh: true }),
        api.request({
          type: 'plugin-manager.list',
          ...(libraryId === undefined ? {} : { libraryId }),
        }),
      ]);
      if (!catalogResponse.ok) {
        setError(formatPluginManagerFailure(catalogResponse, t));
        return;
      }
      if (!('catalog' in catalogResponse)) {
        setError(t('settings.pluginOperationFailed', { code: 'unexpected-response' }));
        return;
      }
      setCatalog(catalogResponse.catalog);
      if (listResponse.ok && 'packages' in listResponse) {
        setPackages((listResponse as PluginSnapshot).packages);
      }
      setError(undefined);
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setCatalogLoading(false);
    }
  }, [api, libraryId, t]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => void load(), 0);
    return () => globalThis.clearTimeout(timer);
  }, [load, refreshKey]);

  useEffect(() => {
    if (api?.onInstallProgress === undefined) return undefined;
    return api.onInstallProgress((event) => {
      if (operationId !== undefined && event.operationId === operationId) {
        setProgress(event);
      }
    });
  }, [api, operationId]);

  const installedById = useMemo(() => {
    const map = new Map<string, PluginManagerPackageSummary>();
    for (const item of packages) {
      const current = map.get(item.pluginId);
      if (current === undefined || isPluginVersionNewer(item.version, current.version)) {
        map.set(item.pluginId, item);
      }
    }
    return map;
  }, [packages]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (catalog?.plugins ?? []).filter((plugin) => {
      if (needle === '') return true;
      const copy = resolvePluginDisplayCopy({
        locale,
        fallbackName: plugin.name.en,
        fallbackDescription: plugin.description.en,
        catalog: plugin,
      });
      return copy.name.toLowerCase().includes(needle)
        || copy.description.toLowerCase().includes(needle)
        || plugin.pluginId.toLowerCase().includes(needle);
    });
  }, [catalog?.plugins, locale, query]);

  const canUseLibraryScope = libraryId !== undefined;
  const progressActive = progress !== undefined
    && (progress.state === 'running' || progress.state === 'paused');
  const installTargetInstalled = installTarget === undefined
    ? undefined
    : installedById.get(installTarget.pluginId);
  const installTargetUpdating = installTarget !== undefined
    && installTargetInstalled !== undefined
    && isPluginVersionNewer(installTarget.version, installTargetInstalled.version);
  const detailPlugin = catalog?.plugins.find((plugin) => plugin.pluginId === detailPluginId);

  useEffect(() => {
    if (detailPluginId === undefined) {
      onDetailTitleChange?.(undefined);
      return;
    }
    if (detailPlugin !== undefined) {
      onDetailTitleChange?.(pickLocalizedText(locale, detailPlugin.name));
      return;
    }
    if (catalog !== undefined) onDetailPluginIdChange?.(undefined);
  }, [
    catalog,
    detailPlugin,
    detailPluginId,
    locale,
    onDetailPluginIdChange,
    onDetailTitleChange,
  ]);

  const closeInstall = useCallback(() => {
    if (api !== undefined && operationId !== undefined && progressActive) {
      void api.request({ type: 'plugin-manager.install-control', operationId, action: 'stop' });
    }
    setInstallTarget(undefined);
    setInstallError(undefined);
    setOperationId(undefined);
    setProgress(undefined);
  }, [api, operationId, progressActive]);

  useEscapeLayer(installTarget !== undefined, 'nested-dialog', () => {
    if (!progressActive) closeInstall();
  });

  const startInstall = useCallback(async () => {
    if (api === undefined || installTarget === undefined) return;
    if (installScope === 'library' && libraryId === undefined) {
      setInstallError(t('settings.pluginLibraryClosedHint'));
      return;
    }
    const nextOperationId = globalThis.crypto.randomUUID();
    setOperationId(nextOperationId);
    setProgress({
      operationId: nextOperationId,
      phase: 'resolving',
      state: 'running',
      bytesDownloaded: 0,
    });
    setInstallError(undefined);
    setBusy(true);
    try {
      const response = await api.request({
        type: 'plugin-manager.install-community',
        pluginId: installTarget.pluginId,
        scope: installScope,
        ...(installScope === 'library' && libraryId !== undefined ? { libraryId } : {}),
        operationId: nextOperationId,
      });
      if (!response.ok) {
        if (response.code !== 'selection-cancelled') {
          setInstallError(formatPluginManagerFailure(response, t));
        }
        return;
      }
      closeInstall();
      onInstalled();
    } catch {
      setInstallError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setBusy(false);
    }
  }, [api, closeInstall, installScope, installTarget, libraryId, onInstalled, t]);

  const changeScope = useCallback(async (
    installedPackage: PluginManagerPackageSummary,
    toScope: InstallScope,
  ): Promise<void> => {
    if (api === undefined || installedPackage.scope === toScope) return;
    if (libraryId === undefined) {
      setError(t('settings.pluginLibraryClosedHint'));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const response = await api.request({
        type: 'plugin-manager.change-scope',
        libraryId,
        pluginId: installedPackage.pluginId,
        version: installedPackage.version,
        fromScope: installedPackage.scope,
        toScope,
      });
      if (!response.ok) {
        setError(formatPluginManagerFailure(response, t));
        return;
      }
      await load();
      onInstalled();
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setBusy(false);
    }
  }, [api, libraryId, load, onInstalled, t]);

  const confirmUninstall = useCallback(async (): Promise<void> => {
    if (api === undefined || pendingUninstall === null) return;
    if (pendingUninstall.scope === 'library' && libraryId === undefined) {
      setPendingUninstall(null);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const response = await api.request({
        type: 'plugin-manager.uninstall',
        scope: pendingUninstall.scope,
        ...(pendingUninstall.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
        pluginId: pendingUninstall.pluginId,
        version: pendingUninstall.version,
      });
      if (!response.ok) {
        setError(formatPluginManagerFailure(response, t));
        return;
      }
      setPendingUninstall(null);
      await load();
      onInstalled();
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setBusy(false);
    }
  }, [api, libraryId, load, onInstalled, pendingUninstall, t]);

  function installAction(plugin: PluginCommunityPluginSummary): ReactNode {
    const installedPackage = installedById.get(plugin.pluginId);
    const needsUpdate = installedPackage !== undefined
      && isPluginVersionNewer(plugin.version, installedPackage.version);
    const copy = resolvePluginDisplayCopy({
      locale,
      fallbackName: plugin.name.en,
      fallbackDescription: plugin.description.en,
      catalog: plugin,
    });
    if (installedPackage === undefined) {
      return (
        <button
          className="secondary-button"
          disabled={busy || api === undefined || !plugin.compatible}
          onClick={(event) => {
            event.stopPropagation();
            setInstallTarget(plugin);
            setInstallScope(libraryId === undefined ? 'user' : 'library');
            setInstallError(undefined);
          }}
          type="button"
          {...(!plugin.compatible ? iconActionAttrs(t('settings.pluginCommunityNoPlatform')) : {})}
        >
          {t('settings.pluginCommunityInstall')}
        </button>
      );
    }
    return (
      <div
        className="plugin-community-installed-actions"
        onClick={(event) => event.stopPropagation()}
      >
        <Select
          aria-label={t('settings.pluginInstallScope')}
          className="text-field plugin-scope-inline-select"
          data-hover-tip={!canUseLibraryScope
            ? t('settings.pluginLibraryClosedHint')
            : t('settings.pluginInstallScope')}
          disabled={busy || api === undefined || !canUseLibraryScope}
          onValueChange={(value) => void changeScope(installedPackage, value as InstallScope)}
          options={[
            { value: 'user', label: t('settings.pluginScopeUser') },
            {
              value: 'library',
              label: t('settings.pluginScopeLibrary'),
              disabled: !canUseLibraryScope,
            },
          ]}
          value={installedPackage.scope}
        />
        {needsUpdate ? (
          <button
            className="primary-button"
            disabled={busy || api === undefined || !plugin.compatible}
            onClick={() => {
              setInstallTarget(plugin);
              setInstallScope(installedPackage.scope);
              setInstallError(undefined);
            }}
            type="button"
          >
            {t('settings.pluginCommunityUpdate')}
          </button>
        ) : (
          <span className="plugin-community-installed">
            <Icon name="check" size={12} />
            {t('settings.pluginCommunityInstalled')}
          </span>
        )}
        <button
          className="plugin-settings-icon-action"
          disabled={busy || api === undefined || (installedPackage.scope === 'library' && !canUseLibraryScope)}
          onClick={() => setPendingUninstall({
            pluginId: installedPackage.pluginId,
            version: installedPackage.version,
            scope: installedPackage.scope,
            displayName: copy.name,
          })}
          type="button"
          {...iconActionAttrs(t('settings.pluginUninstall'))}
        >
          <Icon name="trash" size={14} />
        </button>
      </div>
    );
  }

  const installDialog = installTarget === undefined ? null : (
        <div
          className="dialog-backdrop"
          role="presentation"
        >
          <DialogShell
            className="create-dialog plugin-install-dialog"
            dialogId="plugin-community-install-dialog"
            onRequestClose={() => {
              if (!progressActive) closeInstall();
            }}
            footer={progressActive ? (
              <button
                className="secondary-button plugin-install-stop-button"
                onClick={() => {
                  if (operationId !== undefined) {
                    void api?.request({ type: 'plugin-manager.install-control', operationId, action: 'stop' });
                  }
                }}
                type="button"
              >
                {t('settings.pluginInstallStop')}
              </button>
            ) : (
              <button
                className="primary-button"
                disabled={busy || api === undefined || (installScope === 'library' && !canUseLibraryScope)}
                onClick={() => void startInstall()}
                type="button"
              >
                {installTargetUpdating
                  ? t('settings.pluginCommunityUpdate')
                  : t('settings.pluginCommunityInstall')}
              </button>
            )}
            headerActions={(
              <button className="dialog-close" onClick={closeInstall} type="button">
                <Icon name="close" size={16} />
                <span className="visually-hidden">{t('common.cancel')}</span>
              </button>
            )}
            style={{ padding: 0 }}
            title={t(
              installTargetUpdating
                ? 'settings.pluginCommunityUpdateNamed'
                : 'settings.pluginCommunityInstallNamed',
              { name: pickLocalizedText(locale, installTarget.name) },
            )}
          >
            <label className="plugin-install-scope-field">
              <span className="micro-label">{t('settings.pluginInstallScope')}</span>
              <Select
                className="text-field"
                disabled={busy || progressActive}
                onValueChange={(value) => setInstallScope(value as InstallScope)}
                options={[
                  { value: 'user', label: t('settings.pluginScopeUser') },
                  {
                    value: 'library',
                    label: t('settings.pluginScopeLibrary'),
                    disabled: !canUseLibraryScope,
                  },
                ]}
                value={installScope}
              />
            </label>
            {installScope === 'library' && !canUseLibraryScope ? (
              <p className="app-settings-hint">{t('settings.pluginLibraryClosedHint')}</p>
            ) : null}
            {progress === undefined ? null : (
              <div className="plugin-install-progress" role="status">
                <div className="plugin-install-progress-label">
                  <span>
                    {progress.phase === 'resolving'
                      ? t('settings.pluginInstallResolving')
                      : progress.phase === 'installing'
                        ? t('settings.pluginInstallInstalling')
                        : t('settings.pluginInstallDownloading')}
                  </span>
                </div>
                <progress
                  className="plugin-install-progress-bar"
                  max={progress.totalBytes ?? 1}
                  value={progress.totalBytes === undefined ? undefined : progress.bytesDownloaded}
                />
              </div>
            )}
            {installError === undefined ? null : <p className="plugin-settings-error" role="status">{installError}</p>}
          </DialogShell>
        </div>
      );

  if (detailPluginId !== undefined && (detailPlugin !== undefined || catalog === undefined)) {
    return (
      <div className="plugin-community-page">
        {catalog?.stale === true ? (
          <p className="app-settings-hint" role="status">{t('settings.pluginCommunityStale')}</p>
        ) : null}
        {error !== undefined ? <p className="plugin-settings-error" role="status">{error}</p> : null}
        {detailPlugin === undefined ? (
          <p className="app-settings-hint">{t('settings.pluginCommunityReadmeLoading')}</p>
        ) : (
          <PluginCommunityDetailPage
            action={installAction(detailPlugin)}
            api={api}
            key={detailPlugin.pluginId}
            plugin={detailPlugin}
          />
        )}
        {installDialog}
        {pendingUninstall === null ? null : (
          <PluginUninstallDialog
            busy={busy}
            onCancel={() => setPendingUninstall(null)}
            onConfirm={() => void confirmUninstall()}
            pluginName={pendingUninstall.displayName}
            scopeLabel={pendingUninstall.scope === 'user'
              ? t('settings.pluginScopeUser')
              : t('settings.pluginScopeLibrary')}
            version={pendingUninstall.version}
          />
        )}
      </div>
    );
  }

  return (
    <div className="plugin-community-page">
      {catalog?.stale === true ? (
        <p className="app-settings-hint" role="status">{t('settings.pluginCommunityStale')}</p>
      ) : null}
      {error !== undefined ? <p className="plugin-settings-error" role="status">{error}</p> : null}
      <label className="plugin-community-search">
        <span className="visually-hidden">{t('settings.pluginCommunitySearch')}</span>
        <Icon name="search" size={14} />
        <input
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('settings.pluginCommunitySearch')}
          type="search"
          value={query}
        />
      </label>
      {catalogLoading ? (
        <p className="app-settings-hint" role="status">{t('settings.pluginCommunityLoading')}</p>
      ) : null}
      {!catalogLoading && catalog !== undefined && filtered.length === 0 && error === undefined ? (
        <p className="app-settings-hint">{t('settings.pluginCommunityEmpty')}</p>
      ) : null}
      <div className="plugin-community-list">
        {filtered.map((plugin) => {
          const copy = resolvePluginDisplayCopy({
            locale,
            fallbackName: plugin.name.en,
            fallbackDescription: plugin.description.en,
            catalog: plugin,
          });
          return (
            <article className="plugin-community-card" key={plugin.pluginId}>
              <button
                className="plugin-community-card-open"
                data-hover-tip={t('settings.pluginCommunityViewDetails')}
                onClick={() => onDetailPluginIdChange?.(plugin.pluginId)}
                type="button"
              >
                <span aria-hidden="true" className="plugin-community-card-icon">
                  <PluginCommunityThumb fallbackSize={20} iconUrl={plugin.iconUrl} />
                </span>
                <div className="plugin-community-card-copy">
                  <div className="plugin-community-title-row">
                    <strong>{copy.name}</strong>
                    <span className="plugin-settings-package-version-inline">{`v${plugin.version}`}</span>
                    <PluginTierBadge tier={plugin.tier} />
                  </div>
                  <p className="plugin-settings-package-description">{copy.description}</p>
                  <p className="plugin-community-card-meta">
                    <span>{plugin.author}</span>
                    {plugin.downloadSizeBytes === undefined ? null : (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatPluginByteSize(plugin.downloadSizeBytes)}</span>
                      </>
                    )}
                  </p>
                  {!plugin.compatible ? (
                    <p className="app-settings-hint">{t('settings.pluginCommunityNoPlatform')}</p>
                  ) : null}
                </div>
              </button>
              <div className="plugin-community-card-action">
                {installAction(plugin)}
              </div>
            </article>
          );
        })}
      </div>
      {installDialog}
      {pendingUninstall === null ? null : (
        <PluginUninstallDialog
          busy={busy}
          onCancel={() => setPendingUninstall(null)}
          onConfirm={() => void confirmUninstall()}
          pluginName={pendingUninstall.displayName}
          scopeLabel={pendingUninstall.scope === 'user'
            ? t('settings.pluginScopeUser')
            : t('settings.pluginScopeLibrary')}
          version={pendingUninstall.version}
        />
      )}
    </div>
  );
}
