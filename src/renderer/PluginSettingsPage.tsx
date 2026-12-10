import { requestConfirmation } from "./local-confirmation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type {
  PluginCommunityCatalogSnapshot,
  PluginManagerPackageSummary,
  PluginManagerRequest,
  PluginManagerResolutionCandidate,
  PluginManagerResolutionSummary,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import type { PluginInstallProgress } from '../shared/plugin-install-progress';
import { parseGitHubRepositoryUrl } from '../shared/plugin-github-url';
import { Icon } from './Icons';
import { iconActionAttrs } from './icon-action-attrs';
import { pluginRequiresTrustedCssDisclosure } from '../plugins/plugin-themes';
import { resolvePluginDisplayCopy } from '../plugins/plugin-localized-copy';
import { PluginTierBadge } from './PluginCommunityDetailPage';
import { formatPluginByteSize, isPluginVersionNewer } from './plugin-display-utils';
import {
  PluginDiagnosticsPanel,
  type PluginDiagnosticsContributionsSummary,
} from './PluginDiagnosticsPanel';
import { formatPluginPermissionsSummary } from '../plugins/plugin-permission-catalog';
import type { PluginUpdatePreview } from '../shared/plugin-manager-api';
import { PluginUninstallDialog } from './PluginUninstallDialog';
import { PluginUpdateConfirmDialog } from './PluginUpdateConfirmDialog';
import { DialogShell } from './ui/patterns';
import { Select } from './ui/primitives';
import { useEscapeLayer } from './escape-layer-stack';
import { useLocale, useT } from './i18n';

type PluginSettingsPageProps = {
  readonly api: SerpentPluginManagerApi | undefined;
  readonly libraryId: string | undefined;
  readonly onOpenCommunity?: () => void;
  readonly onOpenPluginSettings?: (pluginId: string) => void;
  readonly refreshKey: string | null;
};

type PluginSnapshot = Extract<
  Awaited<ReturnType<SerpentPluginManagerApi['request']>>,
  { ok: true; packages: unknown }
>;

type InstallScope = 'user' | 'library';

type PendingPluginUpdate = {
  readonly source: 'community' | 'github';
  readonly pluginId: string;
  readonly displayName: string;
  readonly scope: InstallScope;
  readonly currentVersion: string;
  readonly nextVersion: string;
  readonly packageHash: string;
};

type PendingPluginUninstall = {
  readonly pluginId: string;
  readonly version: string;
  readonly scope: InstallScope;
  readonly displayName: string;
  readonly libraryId: string | undefined;
};

type RendererShellApi = {
  openExternalUrl(url: string): Promise<{ ok: boolean }>;
};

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

function candidateLabel(candidate: PluginManagerResolutionCandidate, t: ReturnType<typeof useT>): string {
  return candidate.scope === 'user'
    ? t('settings.pluginUseUserVersion', { version: candidate.version })
    : t('settings.pluginUseLibraryVersion', { version: candidate.version });
}

function isPluginEnabledForScope(
  resolution: PluginManagerResolutionSummary | undefined,
  scope: InstallScope,
): boolean {
  if (resolution?.status !== 'resolved') return false;
  if (resolution.selection === 'use-global') return scope === 'user';
  if (resolution.selection === 'use-library') return scope === 'library';
  return false;
}

function canTogglePluginEnabled(
  resolution: PluginManagerResolutionSummary | undefined,
  libraryId: string | undefined,
): boolean {
  if (libraryId === undefined) return false;
  if (resolution === undefined) return false;
  if (resolution.status === 'resolved') return true;
  if (resolution.status === 'disabled' && resolution.reason === 'user-disabled') return true;
  if (resolution.status === 'awaiting-trust') return true;
  if (resolution.status === 'requires-confirmation') return true;
  return false;
}

function pluginEnableRiskMessage(
  pluginPackage: PluginManagerPackageSummary,
  t: ReturnType<typeof useT>,
  locale: string,
  displayName?: string,
): string {
  const permissions = pluginPackage.permissions.length > 0
    ? formatPluginPermissionsSummary(pluginPackage.permissions, locale)
    : t('settings.pluginNoPermissions');
  const runtime = pluginPackage.runtimeMode === 'unrestricted'
    ? t('settings.pluginRuntimeTrusted')
    : t('settings.pluginRuntimeStandard');
  return t('settings.pluginEnableRisk', {
    plugin: displayName ?? pluginPackage.name,
    runtime,
    permissions,
  });
}

function confirmationPackage(
  resolution: Extract<PluginManagerResolutionSummary, { status: 'requires-confirmation' }>,
): PluginManagerResolutionCandidate {
  return resolution.candidate ?? resolution.current;
}

function confirmationHintKey(
  reason: Extract<PluginManagerResolutionSummary, { status: 'requires-confirmation' }>['reason'],
): 'settings.pluginUpdateNeedsConfirmation'
  | 'settings.pluginConfirmPermissionsIncreased'
  | 'settings.pluginConfirmRuntimeChanged'
  | 'settings.pluginConfirmSourceChanged' {
  switch (reason) {
    case 'permissions-increased':
      return 'settings.pluginConfirmPermissionsIncreased';
    case 'runtime-mode-changed':
      return 'settings.pluginConfirmRuntimeChanged';
    case 'source-changed':
      return 'settings.pluginConfirmSourceChanged';
    case 'selected-package-unavailable':
      return 'settings.pluginUpdateNeedsConfirmation';
  }
}

function shellApi(): RendererShellApi | undefined {
  return (window as unknown as { serpent?: { shell?: RendererShellApi } }).serpent?.shell;
}

export function PluginSettingsPage({
  api,
  libraryId,
  onOpenCommunity,
  onOpenPluginSettings,
  refreshKey,
}: PluginSettingsPageProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const currentLibraryId = useRef(libraryId);
  useLayoutEffect(() => { currentLibraryId.current = libraryId; }, [libraryId]);
  const [snapshot, setSnapshot] = useState<PluginSnapshot | undefined>();
  const [catalog, setCatalog] = useState<PluginCommunityCatalogSnapshot | undefined>();
  const [contributionsByPlugin, setContributionsByPlugin] = useState<
    ReadonlyMap<string, PluginDiagnosticsContributionsSummary>
  >(() => new Map());
  const [installOpen, setInstallOpen] = useState(false);
  const [installScope, setInstallScope] = useState<InstallScope>('user');
  const [githubRepository, setGithubRepository] = useState('');
  const [githubInstallOpen, setGithubInstallOpen] = useState(false);
  const [githubOperationId, setGithubOperationId] = useState<string | undefined>();
  const [githubProgress, setGithubProgress] = useState<PluginInstallProgress | undefined>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [installError, setInstallError] = useState<string | undefined>();
  const [pendingUninstall, setPendingUninstall] = useState<PendingPluginUninstall | null>(null);
  const [uninstallFootprintBytes, setUninstallFootprintBytes] = useState<number | undefined>();
  const [uninstallFootprintLoading, setUninstallFootprintLoading] = useState(false);
  const [uninstallPurgeData, setUninstallPurgeData] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<PendingPluginUpdate | null>(null);
  const [updatePreview, setUpdatePreview] = useState<PluginUpdatePreview | undefined>();
  const [updatePreviewLoading, setUpdatePreviewLoading] = useState(false);
  const footprintRequestSeq = useRef(0);
  const updatePreviewRequestSeq = useRef(0);

  useEffect(() => {
    if (api?.onInstallProgress === undefined) return undefined;
    return api.onInstallProgress((event) => {
      if (event.operationId === githubOperationId) setGithubProgress(event);
    });
  }, [api, githubOperationId]);

  const load = useCallback(async () => {
    if (api === undefined) {
      setError(t('settings.pluginUnavailable'));
      return;
    }
    setLoading(true);
    try {
      const response = await api.request({
        type: 'plugin-manager.list',
        ...(libraryId === undefined ? {} : { libraryId }),
      });
      if (!response.ok) {
        setError(formatPluginManagerFailure(response, t));
        return;
      }
      if (!('packages' in response)) {
        setError(t('settings.pluginOperationFailed', { code: 'unexpected-response' }));
        return;
      }
      setSnapshot(response);
      setError(undefined);
      if (libraryId === undefined) {
        setContributionsByPlugin(new Map());
      } else {
        try {
          const [menusRes, commandsRes] = await Promise.all([
            api.request({ type: 'plugin-manager.list-contributions', libraryId }),
            api.request({ type: 'plugin-manager.list-contributions', libraryId, target: 'commands' }),
          ]);
          const counts = new Map<string, { commands: number; menus: number; total: number }>();
          const bump = (pluginId: string, field: 'commands' | 'menus') => {
            const current = counts.get(pluginId) ?? { commands: 0, menus: 0, total: 0 };
            current[field] += 1;
            current.total += 1;
            counts.set(pluginId, current);
          };
          if (menusRes.ok && 'contributions' in menusRes) {
            for (const entry of menusRes.contributions) bump(entry.pluginId, 'menus');
          }
          if (commandsRes.ok && 'contributions' in commandsRes) {
            for (const entry of commandsRes.contributions) bump(entry.pluginId, 'commands');
          }
          setContributionsByPlugin(counts);
        } catch {
          // Contribution diagnostics are optional; keep plugin list usable.
        }
      }
      // Refresh the optional directory overlay in the background so local plugin
      // actions (uninstall, toggle, scope switch) never block on remote network I/O.
      void api.request({
        type: 'plugin-manager.community-catalog',
        refresh: true,
      }).then((catalogResponse) => {
        if (catalogResponse.ok && 'catalog' in catalogResponse) {
          setCatalog(catalogResponse.catalog);
        }
      }).catch(() => {
        // Directory overlay is optional; the installed list remains usable.
      });
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setLoading(false);
    }
  }, [api, libraryId, t]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => void load(), 0);
    return () => globalThis.clearTimeout(timer);
  }, [load, refreshKey]);

  const execute = useCallback(async (request: PluginManagerRequest): Promise<boolean> => {
    if (api === undefined) {
      setError(t('settings.pluginUnavailable'));
      return false;
    }
    setBusy(true);
    try {
      const response = await api.request(request);
      if (!response.ok) {
        if (response.code !== 'selection-cancelled') {
          setError(formatPluginManagerFailure(response, t));
        }
        return false;
      }
      setError(undefined);
      await load();
      return true;
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, load, t]);

  const resolutionByPluginId = useMemo(
    () => new Map(snapshot?.resolutions.map((resolution) => [resolution.pluginId, resolution]) ?? []),
    [snapshot],
  );

  const packagesByScope = useMemo(() => {
    const user: PluginManagerPackageSummary[] = [];
    const library: PluginManagerPackageSummary[] = [];
    for (const item of snapshot?.packages ?? []) {
      if (item.scope === 'user') user.push(item);
      else library.push(item);
    }
    const sortPackages = (items: PluginManagerPackageSummary[]) => [...items].sort((left, right) => {
      const byId = left.pluginId.localeCompare(right.pluginId);
      if (byId !== 0) return byId;
      if (left.version === right.version) return 0;
      return isPluginVersionNewer(right.version, left.version) ? 1 : -1;
    });
    return {
      user: sortPackages(user),
      library: sortPackages(library),
    };
  }, [snapshot]);

  const canUseLibraryScope = libraryId !== undefined;

  const githubPackages = useMemo(
    () => snapshot?.packages.filter((item) => item.source.kind === 'github' && item.status === 'valid') ?? [],
    [snapshot],
  );
  const globalAutoUpdate = snapshot?.autoUpdateAll
    ?? (githubPackages.length > 0 && githubPackages.every((item) => item.autoUpdate === true));

  const setGlobalAutoUpdate = useCallback(async (enabled: boolean): Promise<void> => {
    if (enabled && !await requestConfirmation(t('settings.pluginAutoUpdateRisk'))) return;
    await execute({
      type: 'plugin-manager.set-global-auto-update',
      enabled,
    });
  }, [execute, t]);

  const setEnabledForPackage = useCallback(async (
    pluginPackage: PluginManagerPackageSummary,
    enabled: boolean,
    displayName?: string,
  ): Promise<void> => {
    if (libraryId === undefined) return;
    if (!enabled) {
      await execute({
        type: 'plugin-manager.resolve',
        libraryId,
        pluginId: pluginPackage.pluginId,
        selection: 'disabled',
        ...(pluginPackage.scope === 'user' ? { propagateUserScoped: true } : {}),
      });
      return;
    }
    if (pluginPackage.scope === 'library' && pluginPackage.trust !== 'trusted') {
      if (!(await requestConfirmation(pluginEnableRiskMessage(pluginPackage, t, locale, displayName)))
        || currentLibraryId.current !== libraryId) return;
      const trustSaved = await execute({
        type: 'plugin-manager.trust',
        scope: 'library',
        libraryId,
        pluginId: pluginPackage.pluginId,
        packageHash: pluginPackage.packageHash,
        decision: 'trusted',
      });
      if (!trustSaved) return;
    }
    await execute({
      type: 'plugin-manager.resolve',
      libraryId,
      pluginId: pluginPackage.pluginId,
      selection: pluginPackage.scope === 'user' ? 'use-global' : 'use-library',
      packageHash: pluginPackage.packageHash,
      ...(pluginPackage.scope === 'user' ? { propagateUserScoped: true } : {}),
    });
  }, [execute, libraryId, locale, t]);

  const openInstallDialog = useCallback(() => {
    setGithubRepository('');
    setInstallError(undefined);
    setGithubInstallOpen(false);
    setGithubOperationId(undefined);
    setGithubProgress(undefined);
    setInstallScope('user');
    setInstallOpen(true);
  }, []);

  const closeInstallDialog = useCallback(() => {
    const progress = githubProgress;
    const operationId = githubOperationId;
    if (api !== undefined
      && operationId !== undefined
      && progress !== undefined
      && (progress.state === 'running' || progress.state === 'paused')) {
      void api.request({ type: 'plugin-manager.install-control', operationId, action: 'stop' });
    }
    setInstallOpen(false);
    setGithubInstallOpen(false);
    setGithubRepository('');
    setInstallError(undefined);
    setGithubOperationId(undefined);
    setGithubProgress(undefined);
  }, [api, githubOperationId, githubProgress]);

  const installScoped = useCallback(async (
    request: Extract<PluginManagerRequest, { type: 'plugin-manager.install-local' }>,
  ): Promise<void> => {
    if (api === undefined) {
      setInstallError(t('settings.pluginUnavailable'));
      return;
    }
    setBusy(true);
    setInstallError(undefined);
    try {
      const response = await api.request(request);
      if (!response.ok) {
        if (response.code !== 'selection-cancelled') {
          setInstallError(formatPluginManagerFailure(response, t));
        }
        return;
      }
      setInstallError(undefined);
      setError(undefined);
      await load();
      closeInstallDialog();
    } catch {
      setInstallError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setBusy(false);
    }
  }, [api, closeInstallDialog, load, t]);

  const startGithubInstall = useCallback(async (): Promise<void> => {
    if (api === undefined) {
      setInstallError(t('settings.pluginUnavailable'));
      return;
    }
    let repository: string;
    try {
      repository = parseGitHubRepositoryUrl(githubRepository.trim()).repository;
    } catch {
      setInstallError(t('settings.pluginGitHubInvalidRepository'));
      return;
    }
    const operationId = globalThis.crypto.randomUUID();
    setGithubOperationId(operationId);
    setGithubProgress({
      operationId,
      phase: 'resolving',
      state: 'running',
      bytesDownloaded: 0,
    });
    setInstallError(undefined);
    setBusy(true);
    try {
      const response = await api.request({
        type: 'plugin-manager.install-github',
        scope: installScope,
        ...(installScope === 'library' && libraryId !== undefined ? { libraryId } : {}),
        repository,
        operationId,
      });
      if (!response.ok) {
        if (response.code !== 'selection-cancelled') {
          setInstallError(formatPluginManagerFailure(response, t));
        }
        return;
      }
      setError(undefined);
      await load();
      setInstallOpen(false);
      setGithubInstallOpen(false);
      setGithubRepository('');
      setGithubOperationId(undefined);
      setGithubProgress(undefined);
    } catch {
      setInstallError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setBusy(false);
    }
  }, [api, githubRepository, installScope, libraryId, load, t]);

  const githubProgressActive = githubProgress?.state === 'running' || githubProgress?.state === 'paused';

  useEscapeLayer(installOpen, 'nested-dialog', () => {
    if (githubInstallOpen) {
      if (!githubProgressActive && !busy) setGithubInstallOpen(false);
      return;
    }
    if (!busy) closeInstallDialog();
  });
  const controlGithubInstall = useCallback((action: 'pause' | 'resume' | 'stop') => {
    if (api === undefined || githubOperationId === undefined) return;
    if (action === 'stop') {
      closeInstallDialog();
      return;
    }
    void api.request({
      type: 'plugin-manager.install-control',
      operationId: githubOperationId,
      action,
    });
  }, [api, closeInstallDialog, githubOperationId]);

  const scopeHoverTip = (scope: InstallScope): string => (
    scope === 'library'
      ? t('settings.pluginScopeLibraryHint')
      : t('settings.pluginScopeUserTip')
  );

  const requestUninstall = useCallback((input: PendingPluginUninstall): void => {
    const seq = ++footprintRequestSeq.current;
    setError(undefined);
    setUninstallPurgeData(false);
    setUninstallFootprintBytes(undefined);
    setPendingUninstall(input);
    if (api === undefined) return;
    setUninstallFootprintLoading(true);
    void api.request({
      type: 'plugin-manager.uninstall-footprint',
      scope: input.scope,
      ...(libraryId !== undefined ? { libraryId } : {}),
      pluginId: input.pluginId,
    }).then((response) => {
      if (footprintRequestSeq.current !== seq) return;
      if (response.ok && 'footprint' in response) {
        setUninstallFootprintBytes(response.footprint.totalBytes);
      } else {
        setUninstallFootprintBytes(0);
      }
    }).catch(() => {
      if (footprintRequestSeq.current !== seq) return;
      setUninstallFootprintBytes(0);
    }).finally(() => {
      if (footprintRequestSeq.current === seq) setUninstallFootprintLoading(false);
    });
  }, [api, libraryId]);

  const confirmUninstall = useCallback(async (): Promise<void> => {
    if (pendingUninstall === null) return;
    const { pluginId, version, scope, libraryId: targetLibraryId } = pendingUninstall;
    if (scope === 'library' && targetLibraryId !== libraryId) {
      // The settings surface can outlive a library switch. Never resolve a
      // captured package against a different open library.
      setPendingUninstall(null);
      return;
    }
    const completed = await execute({
      type: 'plugin-manager.uninstall',
      scope,
      ...(scope === 'library' && targetLibraryId !== undefined
        ? { libraryId: targetLibraryId }
        : uninstallPurgeData && libraryId !== undefined
          ? { libraryId }
          : {}),
      pluginId,
      version,
      ...(uninstallPurgeData ? { purgeData: true } : {}),
    });
    if (completed) setPendingUninstall(null);
  }, [execute, libraryId, pendingUninstall, uninstallPurgeData]);

  const requestUpdate = useCallback((input: PendingPluginUpdate): void => {
    const seq = ++updatePreviewRequestSeq.current;
    setError(undefined);
    setUpdatePreview(undefined);
    setPendingUpdate(input);
    if (api === undefined) return;
    setUpdatePreviewLoading(true);
    void api.request({
      type: 'plugin-manager.preview-update',
      source: input.source,
      scope: input.scope,
      ...(input.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
      pluginId: input.pluginId,
      packageHash: input.packageHash,
    }).then((response) => {
      if (updatePreviewRequestSeq.current !== seq) return;
      if (response.ok && 'updatePreview' in response) {
        setUpdatePreview(response.updatePreview);
      }
    }).catch(() => {
      // Fallback to basic version info when preview cannot be fetched.
    }).finally(() => {
      if (updatePreviewRequestSeq.current === seq) setUpdatePreviewLoading(false);
    });
  }, [api, libraryId]);

  const confirmUpdate = useCallback(async (): Promise<void> => {
    if (pendingUpdate === null) return;
    const completed = pendingUpdate.source === 'community'
      ? await execute({
        type: 'plugin-manager.install-community',
        pluginId: pendingUpdate.pluginId,
        scope: pendingUpdate.scope,
        ...(pendingUpdate.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
      })
      : await execute({
        type: 'plugin-manager.update-github',
        scope: pendingUpdate.scope,
        ...(pendingUpdate.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
        pluginId: pendingUpdate.pluginId,
        packageHash: pendingUpdate.packageHash,
      });
    if (completed) {
      setPendingUpdate(null);
      setUpdatePreview(undefined);
    }
  }, [execute, libraryId, pendingUpdate]);

  const renderInstallCard = (scope: InstallScope): ReactNode => {
    const packages = packagesByScope[scope];
    const scopeDisabled = scope === 'library' && !canUseLibraryScope;
    const pluginGroups = new Map<string, PluginManagerPackageSummary[]>();
    for (const item of packages) {
      const group = pluginGroups.get(item.pluginId) ?? [];
      group.push(item);
      pluginGroups.set(item.pluginId, group);
    }
    const grouped = [...pluginGroups.entries()];

    return (
      <section className="app-settings-card plugin-settings-scope-card" key={scope}>
        <div className="app-settings-row-copy">
          <strong
            className="plugin-settings-scope-title"
            {...(scope === 'library'
              ? { 'data-hover-tip': t('settings.pluginScopeLibraryHint') }
              : {})}
          >
            {scope === 'user' ? t('settings.pluginScopeUser') : t('settings.pluginScopeLibrary')}
          </strong>
        </div>
        {scopeDisabled ? <p className="app-settings-hint">{t('settings.pluginLibraryClosedHint')}</p> : null}

        {grouped.length === 0 && !scopeDisabled ? (
          <p className="app-settings-hint">{t('settings.pluginEmpty')}</p>
        ) : null}

        {grouped.map(([pluginId, pluginPackages], groupIndex) => {
          const resolution = resolutionByPluginId.get(pluginId);
          const newest = pluginPackages[0];
          if (newest === undefined) return null;
          const enabled = isPluginEnabledForScope(resolution, scope);
          const toggleEnabled = canTogglePluginEnabled(resolution, libraryId)
            && newest.status === 'valid';
          const canRollback = enabled
            && libraryId !== undefined
            && pluginPackages.length > 1;
          const showSettingsAction = newest.status === 'valid'
            && newest.hasSettingsUi
            && onOpenPluginSettings !== undefined;
          const catalogEntry = catalog?.plugins.find((item) => item.pluginId === pluginId);
          const catalogUpdateVersion = catalogEntry !== undefined
            && catalogEntry.compatible
            && isPluginVersionNewer(catalogEntry.version, newest.version)
            ? catalogEntry.version
            : undefined;
          const copy = resolvePluginDisplayCopy({
            locale,
            fallbackName: newest.name,
            fallbackDescription: newest.description ?? pluginId,
            manifestLocales: newest.locales,
            catalog: catalogEntry,
          });
          const removed = catalog?.removed.some((item) => item.pluginId === pluginId) === true;
          const githubRepository = newest.source.kind === 'github' ? newest.source.repository : undefined;
          const permissionsTip = newest.permissions.length > 0
            ? t('settings.pluginPermissionsTip', {
              permissions: formatPluginPermissionsSummary(newest.permissions, locale),
            })
            : undefined;

          return (
            <div
              className={`plugin-settings-package${groupIndex > 0 ? ' has-divider' : ''}`}
              key={`${scope}:${pluginId}`}
            >
              <div className="plugin-settings-package-header">
                <div className="plugin-settings-package-title-row">
                  <div className="plugin-settings-package-title">
                    <span
                      className="plugin-settings-package-name"
                      {...(copy.description.trim() !== ''
                        ? { 'data-hover-tip': copy.description }
                        : {})}
                    >
                      {copy.name}
                      <span className="plugin-settings-package-version-inline">{`v${newest.version}`}</span>
                    </span>
                    {catalogEntry !== undefined ? (
                      <PluginTierBadge tier={catalogEntry.tier} />
                    ) : null}
                    {removed ? (
                      <span
                        className="plugin-community-badge plugin-community-badge--removed"
                        data-hover-tip={t('settings.pluginCommunityRemovedHint')}
                      >
                        {t('settings.pluginCommunityRemoved')}
                      </span>
                    ) : null}
                    <div className="plugin-settings-package-source-actions">
                      {githubRepository !== undefined ? (
                        <button
                          className="plugin-settings-icon-action"
                          disabled={busy}
                          onClick={() => { void shellApi()?.openExternalUrl(githubRepository); }}
                          type="button"
                          {...iconActionAttrs(t('settings.pluginOpenGitHubSource'))}
                        >
                          <Icon name="github" size={14} />
                        </button>
                      ) : (
                        <button
                          className="plugin-settings-icon-action"
                          disabled={busy || (newest.scope === 'library' && libraryId === undefined)}
                          onClick={() => void execute({
                            type: 'plugin-manager.reveal-package',
                            scope: newest.scope,
                            ...(newest.scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
                            pluginId,
                            version: newest.version,
                          })}
                          type="button"
                          {...iconActionAttrs(t('settings.pluginRevealPackage'))}
                        >
                          <Icon name="folder" size={14} />
                        </button>
                      )}
                      {permissionsTip !== undefined ? (
                        <span
                          aria-label={permissionsTip}
                          className="plugin-settings-permissions-info"
                          data-hover-tip={permissionsTip}
                          role="img"
                        >
                          <Icon name="alert-circle" size={14} />
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="plugin-settings-package-controls">
                    <Select
                      aria-label={t('settings.pluginInstallScope')}
                      className="plugin-settings-icon-action"
                      data-hover-tip={!canUseLibraryScope
                        ? t('settings.pluginLibraryClosedHint')
                        : `${t('settings.pluginInstallScope')}: ${newest.scope === 'user' ? t('settings.pluginScopeUser') : t('settings.pluginScopeLibrary')}`}
                      disabled={busy || api === undefined || !canUseLibraryScope}
                      iconTrigger={<Icon name="wrench" size={14} />}
                      menuClassName="plugin-scope-menu"
                      onValueChange={(value) => {
                        const targetScope = value as InstallScope;
                        if (libraryId === undefined || targetScope === newest.scope) return;
                        void execute({
                          type: 'plugin-manager.change-scope',
                          libraryId,
                          pluginId,
                          version: newest.version,
                          fromScope: newest.scope,
                          toScope: targetScope,
                        });
                      }}
                      options={[
                        { value: 'user', label: t('settings.pluginScopeUser') },
                        {
                          value: 'library',
                          label: t('settings.pluginScopeLibrary'),
                          disabled: !canUseLibraryScope,
                        },
                      ]}
                      value={newest.scope}
                    />
                    <button
                      className="plugin-settings-icon-action"
                      disabled={busy || api === undefined}
                      onClick={() => void execute({
                        type: 'plugin-manager.reload',
                        ...(libraryId === undefined ? {} : { libraryId }),
                      })}
                      type="button"
                      {...iconActionAttrs(t('settings.pluginReload'))}
                    >
                      <Icon name="refresh" size={14} />
                    </button>
                    {showSettingsAction ? (
                      <button
                        className="plugin-settings-icon-action"
                        disabled={busy}
                        onClick={() => onOpenPluginSettings(pluginId)}
                        type="button"
                        {...iconActionAttrs(t('settings.pluginOpenSettings'))}
                      >
                        <Icon name="settings" size={14} />
                      </button>
                    ) : null}
                    <button
                      className="plugin-settings-icon-action"
                      disabled={busy || (newest.scope === 'library' && libraryId === undefined)}
                      onClick={() => requestUninstall({
                        pluginId,
                        version: newest.version,
                        scope: newest.scope,
                        displayName: copy.name,
                        libraryId: newest.scope === 'library' ? libraryId : undefined,
                      })}
                      type="button"
                      {...iconActionAttrs(t('settings.pluginUninstall'))}
                    >
                      <Icon name="trash" size={14} />
                    </button>
                    <label
                      className="app-settings-toggle-row plugin-settings-enable-toggle"
                    >
                      <span className="visually-hidden">{t('settings.pluginEnable')}</span>
                      <span className="app-settings-toggle-control">
                        <input
                          aria-label={t('settings.pluginEnable')}
                          checked={enabled}
                          disabled={busy || !toggleEnabled}
                          onChange={(event) => void setEnabledForPackage(newest, event.target.checked, copy.name)}
                          type="checkbox"
                        />
                        <span aria-hidden="true" className="app-settings-toggle-track" />
                      </span>
                    </label>
                  </div>
                </div>
                {catalogUpdateVersion !== undefined ? (
                  <div className="plugin-settings-update-row">
                    <span className="plugin-settings-update-available">
                      <Icon name="download" size={13} />
                      <span>{t('settings.pluginUpdateAvailable', { version: catalogUpdateVersion })}</span>
                    </span>
                    <button
                      className="primary-button plugin-settings-update-btn"
                      disabled={busy || (newest.scope === 'library' && libraryId === undefined)}
                      onClick={() => requestUpdate({
                        source: 'community',
                        pluginId,
                        displayName: copy.name,
                        scope: newest.scope,
                        currentVersion: newest.version,
                        nextVersion: catalogUpdateVersion,
                        packageHash: newest.packageHash,
                      })}
                      type="button"
                    >
                      {t('settings.pluginUpdateNow')}
                    </button>
                  </div>
                ) : newest.source.kind === 'github' && newest.availableUpdate !== undefined ? (
                  <div className="plugin-settings-update-row">
                    <span className="plugin-settings-update-available">
                      <Icon name="download" size={13} />
                      <span>{t('settings.pluginUpdateAvailable', { version: newest.availableUpdate.version })}</span>
                    </span>
                    <button
                      className="primary-button plugin-settings-update-btn"
                      disabled={busy || (newest.scope === 'library' && libraryId === undefined)}
                      onClick={() => requestUpdate({
                        source: 'github',
                        pluginId,
                        displayName: copy.name,
                        scope: newest.scope,
                        currentVersion: newest.version,
                        nextVersion: newest.availableUpdate!.version,
                        packageHash: newest.packageHash,
                      })}
                      type="button"
                    >
                      {t('settings.pluginUpdateNow')}
                    </button>
                  </div>
                ) : null}
                {newest.status === 'valid'
                  && pluginRequiresTrustedCssDisclosure(newest.permissions)
                  ? <p className="app-settings-hint">{t('settings.pluginThemeTrustedCssHint')}</p>
                  : null}
                {newest.runtimeMode === 'unrestricted'
                  && newest.trust === 'trusted'
                  && enabled
                  && catalogEntry?.tier !== 'first-party'
                  && catalogEntry?.tier !== 'certified' ? (
                  <p className="plugin-settings-unrestricted-warning">
                    <Icon name="warning" size={14} />
                    <span>{t('settings.pluginRuntimeTrustedHint')}</span>
                  </p>
                ) : null}
                {newest.status === 'invalid'
                  ? <p className="plugin-settings-error">{t('settings.pluginInvalid', { code: newest.errorCode ?? 'unknown' })}</p>
                  : null}
              </div>

              <PluginDiagnosticsPanel
                contributions={contributionsByPlugin.get(pluginId)}
                pluginPackage={newest}
                resolution={resolution}
                safeMode={snapshot?.safeMode ?? false}
              />

              {canRollback ? (
                <div className="plugin-settings-resolution">
                  <span>{t('settings.pluginRollbackHint')}</span>
                  <button
                    className="secondary-button"
                    disabled={busy || libraryId === undefined}
                    onClick={() => void execute({
                      type: 'plugin-manager.rollback',
                      libraryId: libraryId!,
                      pluginId,
                    })}
                    type="button"
                  >
                    {t('settings.pluginRollback')}
                  </button>
                </div>
              ) : null}

              {resolution?.status === 'disabled' && resolution.reason === 'quarantined' ? (
                <div className="plugin-settings-resolution">
                  <span>{t('settings.pluginQuarantineHint')}</span>
                  <button
                    className="secondary-button"
                    disabled={busy || libraryId === undefined}
                    onClick={() => void execute({
                      type: 'plugin-manager.clear-quarantine',
                      libraryId: libraryId!,
                      pluginId,
                      packageHash: resolution.packageHash,
                    })}
                    type="button"
                  >
                    {t('settings.pluginReenable')}
                  </button>
                </div>
              ) : null}

              {resolution?.status === 'conflict' ? (
                <div className="plugin-settings-resolution">
                  <span>{t('settings.pluginConflictHint')}</span>
                  {resolution.candidates.map((candidate) => (
                    <button
                      className="secondary-button"
                      disabled={busy || libraryId === undefined}
                      key={`${candidate.scope}:${candidate.packageHash}`}
                      onClick={() => void execute({
                        type: 'plugin-manager.resolve',
                        libraryId: libraryId!,
                        pluginId,
                        selection: candidate.scope === 'user' ? 'use-global' : 'use-library',
                        packageHash: candidate.packageHash,
                        ...(candidate.scope === 'user' ? { propagateUserScoped: true } : {}),
                      })}
                      type="button"
                    >
                      {candidateLabel(candidate, t)}
                    </button>
                  ))}
                  <button
                    className="secondary-button"
                    disabled={busy || libraryId === undefined}
                    onClick={() => void execute({
                      type: 'plugin-manager.resolve',
                      libraryId: libraryId!,
                      pluginId,
                      selection: 'disabled',
                      propagateUserScoped: true,
                    })}
                    type="button"
                  >
                    {t('settings.pluginDisable')}
                  </button>
                </div>
              ) : null}

              {resolution?.status === 'requires-confirmation' ? (
                <div className="plugin-settings-resolution">
                  <span>{t(confirmationHintKey(resolution.reason))}</span>
                  <button
                    className="secondary-button"
                    disabled={busy || libraryId === undefined}
                    onClick={() => {
                      const target = confirmationPackage(resolution);
                      void execute({
                        type: 'plugin-manager.resolve',
                        libraryId: libraryId!,
                        pluginId,
                        selection: target.scope === 'user' ? 'use-global' : 'use-library',
                        packageHash: target.packageHash,
                        ...(target.scope === 'user' ? { propagateUserScoped: true } : {}),
                      });
                    }}
                    type="button"
                  >
                    {candidateLabel(confirmationPackage(resolution), t)}
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy || libraryId === undefined}
                    onClick={() => void execute({
                      type: 'plugin-manager.resolve',
                      libraryId: libraryId!,
                      pluginId,
                      selection: 'disabled',
                      propagateUserScoped: true,
                    })}
                    type="button"
                  >
                    {t('settings.pluginDisable')}
                  </button>
                </div>
              ) : null}

              {resolution?.status === 'disabled' && resolution.reason === 'safe-mode' ? (
                <p className="app-settings-hint">{t('settings.pluginStatusSafeMode')}</p>
              ) : null}
            </div>
          );
        })}
      </section>
    );
  };

  const libraryInstallDisabled = installScope === 'library' && !canUseLibraryScope;

  return (
    <div className="plugin-settings-page">
      <section className="app-settings-card plugin-settings-overview">
        <div className="app-settings-row app-settings-row-stack plugin-settings-overview-header">
          <div className="app-settings-row-copy">
            <strong>{t('settings.pluginsTitle')}</strong>
            <span>{t('settings.pluginsHint')}</span>
          </div>
          <div className="plugin-settings-overview-actions">
            <button
              className="primary-button"
              disabled={busy || api === undefined || onOpenCommunity === undefined}
              onClick={onOpenCommunity}
              type="button"
            >
              {t('settings.pluginCommunityOpen')}
              <Icon name="external-link" size={13} />
            </button>
            <button
              className="secondary-button"
              disabled={busy || api === undefined}
              onClick={openInstallDialog}
              type="button"
            >
              {t('settings.pluginCommunityAdvanced')}
            </button>
          </div>
        </div>
        <label className="app-settings-toggle-row plugin-settings-safe-mode">
          <span className="app-settings-row-copy">
            <strong>{t('settings.pluginSafeMode')}</strong>
            <span>{t('settings.pluginSafeModeHint')}</span>
          </span>
          <span className="app-settings-toggle-control">
            <input
              checked={snapshot?.safeMode ?? false}
              disabled={busy || api === undefined}
              onChange={(event) => void execute({
                type: 'plugin-manager.safe-mode',
                enabled: event.target.checked,
              })}
              type="checkbox"
            />
            <span aria-hidden="true" className="app-settings-toggle-track" />
          </span>
        </label>
        <label className="app-settings-toggle-row plugin-settings-global-auto-update">
          <span className="app-settings-row-copy">
            <strong>{t('settings.pluginAutoUpdate')}</strong>
            <span>{t('settings.pluginAutoUpdateHint')}</span>
          </span>
          <span className="app-settings-toggle-control">
            <input
              aria-label={t('settings.pluginAutoUpdate')}
              checked={globalAutoUpdate}
              disabled={busy || api === undefined}
              onChange={(event) => void setGlobalAutoUpdate(event.target.checked)}
              type="checkbox"
            />
            <span aria-hidden="true" className="app-settings-toggle-track" />
          </span>
        </label>
      </section>

      {error === undefined ? null : <p className="plugin-settings-error" role="status">{error}</p>}
      {loading ? <p className="app-settings-hint">{t('settings.pluginLoading')}</p> : null}

      {renderInstallCard('user')}
      {renderInstallCard('library')}

      {installOpen ? (
        <div
          className="dialog-backdrop plugin-install-dialog-backdrop"
          role="presentation"
        >
          <DialogShell
            className="create-dialog plugin-install-dialog"
            dialogId="plugin-install-dialog"
            onRequestClose={() => {
              if (!busy) closeInstallDialog();
            }}
            headerActions={(
              <button
                className="dialog-close"
                onClick={closeInstallDialog}
                type="button"
              >
                <Icon name="close" size={16} />
                <span className="visually-hidden">{t('common.cancel')}</span>
              </button>
            )}
            style={{ padding: 0 }}
            title={githubInstallOpen ? t('settings.pluginGitHubInstallTitle') : t('settings.pluginInstall')}
          >
            <label className="plugin-install-scope-field">
              <span className="micro-label">{t('settings.pluginInstallScope')}</span>
              <Select
                className="text-field"
                data-hover-tip={canUseLibraryScope ? scopeHoverTip(installScope) : t('settings.pluginLibraryClosedHint')}
                disabled={busy}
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
            {scopeHoverTip(installScope) ? <p className="app-settings-hint">{scopeHoverTip(installScope)}</p> : null}
            {!canUseLibraryScope ? <p className="app-settings-hint">{t('settings.pluginLibraryClosedHint')}</p> : null}

            {githubInstallOpen ? (
              <div className="plugin-install-github-view">
                <button
                  className="plugin-install-back"
                  disabled={githubProgressActive}
                  onClick={() => setGithubInstallOpen(false)}
                  type="button"
                >
                  <Icon name="chevron-left" size={14} />
                  {t('settings.pluginInstallBack')}
                </button>
                <div className="plugin-install-github-intro">
                  <span className="plugin-install-choice-icon github"><Icon name="github" size={22} /></span>
                  <div>
                    <strong>{t('settings.pluginGitHubInstallTitle')}</strong>
                    <p>{t('settings.pluginInstallGitHubHint')}</p>
                  </div>
                </div>
                <label className="plugin-install-repository-field">
                  <span className="micro-label">{t('settings.pluginGitHubRepository')}</span>
                  <input
                    aria-label={t('settings.pluginGitHubRepository')}
                    className="text-field"
                    disabled={busy || api === undefined || libraryInstallDisabled || githubProgressActive}
                    onChange={(event) => setGithubRepository(event.target.value)}
                    placeholder={t('settings.pluginGitHubPlaceholder')}
                    type="text"
                    value={githubRepository}
                  />
                </label>
                {githubProgress === undefined ? null : (
                  <div className="plugin-install-progress" role="status">
                    <div className="plugin-install-progress-label">
                      <span>
                        {githubProgress.phase === 'resolving'
                          ? t('settings.pluginInstallResolving')
                          : githubProgress.phase === 'installing'
                            ? t('settings.pluginInstallInstalling')
                            : t('settings.pluginInstallDownloading')}
                      </span>
                      {githubProgress.totalBytes === undefined ? null : (
                        <span>{Math.round((githubProgress.bytesDownloaded / Math.max(1, githubProgress.totalBytes)) * 100)}%</span>
                      )}
                    </div>
                    <progress
                      aria-label={t('settings.pluginInstallDownloading')}
                      className="plugin-install-progress-bar"
                      max={githubProgress.totalBytes ?? 1}
                      value={githubProgress.totalBytes === undefined ? undefined : githubProgress.bytesDownloaded}
                    />
                    {githubProgress.phase === 'downloading' ? (
                      <span className="app-settings-hint">
                        {t('settings.pluginInstallDownloaded', {
                          downloaded: formatPluginByteSize(githubProgress.bytesDownloaded),
                          total: githubProgress.totalBytes === undefined ? '' : ` / ${formatPluginByteSize(githubProgress.totalBytes)}`,
                        })}
                      </span>
                    ) : null}
                    {githubProgress.message !== undefined ? <p className="plugin-settings-error">{githubProgress.message}</p> : null}
                  </div>
                )}
                {installError === undefined ? null : <p className="plugin-settings-error" role="status">{installError}</p>}
                <div className="plugin-install-github-actions">
                  {githubProgressActive ? (
                    <>
                      <button
                        className="secondary-button"
                        onClick={() => controlGithubInstall(githubProgress?.state === 'paused' ? 'resume' : 'pause')}
                        type="button"
                      >
                        {githubProgress?.state === 'paused' ? t('settings.pluginInstallResume') : t('settings.pluginInstallPause')}
                      </button>
                      <button className="secondary-button plugin-install-stop-button" onClick={() => controlGithubInstall('stop')} type="button">
                        {t('settings.pluginInstallStop')}
                      </button>
                    </>
                  ) : (
                    <button
                      className="primary-button"
                      disabled={busy || githubRepository.trim() === '' || api === undefined || libraryInstallDisabled}
                      onClick={() => void startGithubInstall()}
                      type="button"
                    >
                      {t('settings.pluginGitHubInstallStart')}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <>
                {installError === undefined ? null : <p className="plugin-settings-error" role="status">{installError}</p>}
                <div className="plugin-install-choice-grid">
                  <button
                    className="plugin-install-choice"
                    disabled={busy || api === undefined || libraryInstallDisabled}
                    onClick={() => void installScoped({
                      type: 'plugin-manager.install-local',
                      sourceKind: 'zip',
                      scope: installScope,
                      ...(installScope === 'library' && libraryId !== undefined ? { libraryId } : {}),
                    })}
                    type="button"
                  >
                    <span className="plugin-install-choice-icon"><Icon name="archive" size={22} /></span>
                    <span className="plugin-install-choice-copy">
                      <strong>{t('settings.pluginInstallLocalZipAction')}</strong>
                      <span>{t('settings.pluginInstallLocalZipHint')}</span>
                    </span>
                    <Icon name="chevron-right" size={16} />
                  </button>
                  <button
                    className="plugin-install-choice"
                    disabled={busy || api === undefined || libraryInstallDisabled}
                    onClick={() => void installScoped({
                      type: 'plugin-manager.install-local',
                      sourceKind: 'folder',
                      scope: installScope,
                      ...(installScope === 'library' && libraryId !== undefined ? { libraryId } : {}),
                    })}
                    type="button"
                  >
                    <span className="plugin-install-choice-icon"><Icon name="folder" size={22} /></span>
                    <span className="plugin-install-choice-copy">
                      <strong>{t('settings.pluginInstallLocalFolderAction')}</strong>
                      <span>{t('settings.pluginInstallLocalFolderHint')}</span>
                    </span>
                    <Icon name="chevron-right" size={16} />
                  </button>
                  <button
                    className="plugin-install-choice"
                    disabled={busy || api === undefined || libraryInstallDisabled}
                    onClick={() => {
                      setGithubRepository('');
                      setInstallError(undefined);
                      setGithubInstallOpen(true);
                    }}
                    type="button"
                  >
                    <span className="plugin-install-choice-icon github"><Icon name="github" size={22} /></span>
                    <span className="plugin-install-choice-copy">
                      <strong>{t('settings.pluginInstallGitHubAction')}</strong>
                      <span>{t('settings.pluginInstallGitHubHint')}</span>
                    </span>
                    <Icon name="chevron-right" size={16} />
                  </button>
                </div>
              </>
            )}
          </DialogShell>
        </div>
      ) : null}

      {pendingUpdate === null ? null : (
        <PluginUpdateConfirmDialog
          busy={busy}
          currentVersion={pendingUpdate.currentVersion}
          error={error}
          loading={updatePreviewLoading}
          nextVersion={pendingUpdate.nextVersion}
          onCancel={() => {
            if (!busy) {
              setPendingUpdate(null);
              setUpdatePreview(undefined);
              setError(undefined);
            }
          }}
          onConfirm={() => void confirmUpdate()}
          pluginName={pendingUpdate.displayName}
          preview={updatePreview}
        />
      )}

      {pendingUninstall === null ? null : (
        <PluginUninstallDialog
          busy={busy}
          dataFootprintLoading={uninstallFootprintLoading}
          dataSizeBytes={uninstallFootprintBytes}
          error={error}
          onCancel={() => {
            if (!busy) {
              setPendingUninstall(null);
              setError(undefined);
            }
          }}
          onConfirm={() => void confirmUninstall()}
          onPurgeDataChange={setUninstallPurgeData}
          pluginName={pendingUninstall.displayName}
          purgeData={uninstallPurgeData}
          scopeLabel={pendingUninstall.scope === 'library'
            ? t('settings.pluginScopeLibrary')
            : t('settings.pluginScopeUser')}
          version={pendingUninstall.version}
        />
      )}
    </div>
  );
}
