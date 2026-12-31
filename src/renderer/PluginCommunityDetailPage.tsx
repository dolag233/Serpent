import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  buildPluginCommunityMediaUrl,
  parsePluginReadmeMarkdown,
} from '../plugins/plugin-community-readme';
import { resolvePluginDisplayCopy } from '../plugins/plugin-localized-copy';
import type {
  PluginCommunityPluginSummary,
  PluginCommunityReadmeSnapshot,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import { Icon } from './Icons';
import { useLocale, useT } from './i18n';
import { formatPluginByteSize } from './plugin-display-utils';
import { PluginReadmeView } from './PluginReadmeView';

export function PluginTierBadge({
  tier,
}: {
  readonly tier: 'first-party' | 'certified';
}): ReactNode {
  const t = useT();
  if (tier === 'first-party') {
    return (
      <span className="plugin-community-badge plugin-community-badge--first-party">
        <Icon name="verified-badge" size={12} />
        {t('settings.pluginCommunityOfficial')}
      </span>
    );
  }
  return (
    <span
      aria-label={t('settings.pluginCommunityCertified')}
      className="plugin-community-verified-seal"
      data-hover-tip={t('settings.pluginCommunityCertified')}
      role="img"
    >
      <Icon name="verified-badge" size={15} />
    </span>
  );
}

type RendererShellApi = {
  openExternalUrl(url: string): Promise<{ ok: boolean }>;
};

export function PluginCommunityThumb({
  iconUrl,
  alt = '',
  fallbackSize = 20,
}: {
  readonly iconUrl?: string;
  readonly alt?: string;
  readonly fallbackSize?: number;
}): ReactNode {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const canShowImage = iconUrl !== undefined && iconUrl !== '' && failedUrl !== iconUrl;

  if (canShowImage) {
    return (
      <img
        alt={alt}
        className="plugin-community-thumb-img"
        loading="lazy"
        onError={() => setFailedUrl(iconUrl)}
        src={iconUrl}
      />
    );
  }
  return <Icon name="box" size={fallbackSize} />;
}

type PluginCommunityDetailPageProps = {
  readonly api: SerpentPluginManagerApi | undefined;
  readonly plugin: PluginCommunityPluginSummary;
  readonly action: ReactNode;
};

function shellApi(): RendererShellApi | undefined {
  return (window as Window & { serpent?: { shell?: RendererShellApi } }).serpent?.shell;
}

export function formatSerpentRange(range: string): string {
  return range.replace(/>=/gu, '≥ ').replace(/<=/gu, '≤ ')
    .replace(/([<>])(?=\d)/gu, '$1 ').replace(/\s+/gu, ' ').trim();
}

export function PluginCommunityDetailPage({
  api,
  plugin,
  action,
}: PluginCommunityDetailPageProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const [readme, setReadme] = useState<PluginCommunityReadmeSnapshot | null | undefined>();
  const [readmeError, setReadmeError] = useState<string | undefined>();

  const copy = resolvePluginDisplayCopy({
    locale,
    fallbackName: plugin.name.en,
    fallbackDescription: plugin.description.en,
    catalog: plugin,
  });

  useEffect(() => {
    if (api === undefined) return undefined;
    let cancelled = false;
    const timer = globalThis.setTimeout(() => {
      if (cancelled) return;
      setReadme(undefined);
      setReadmeError(undefined);
      void api.request({
        type: 'plugin-manager.community-readme',
        pluginId: plugin.pluginId,
        locale,
      }).then((response) => {
        if (cancelled) return;
        if (!response.ok) {
          setReadme(null);
          setReadmeError(t('settings.pluginCommunityReadmeUnavailable'));
          return;
        }
        if (!('readme' in response)) {
          setReadme(null);
          setReadmeError(t('settings.pluginCommunityReadmeUnavailable'));
          return;
        }
        setReadme(response.readme);
      }).catch(() => {
        if (cancelled) return;
        setReadme(null);
        setReadmeError(t('settings.pluginCommunityReadmeUnavailable'));
      });
    }, 0);
    return () => {
      cancelled = true;
      globalThis.clearTimeout(timer);
    };
  }, [api, locale, plugin.pluginId, plugin.releaseTag, t]);

  const openUrl = useCallback((href: string) => {
    void shellApi()?.openExternalUrl(href);
  }, []);

  const blocks = useMemo(() => {
    if (readme === undefined || readme === null) return [];
    return parsePluginReadmeMarkdown(readme.markdown, {
      repositoryUrl: plugin.repository,
      releaseTag: readme.ref ?? plugin.releaseTag,
    });
  }, [plugin.releaseTag, plugin.repository, readme]);

  const runtimeLabel = plugin.runtimeMode === 'unrestricted'
    ? t('settings.pluginRuntimeTrusted')
    : t('settings.pluginRuntimeStandard');

  return (
    <div className="plugin-community-card plugin-community-detail">
      <header className="plugin-community-detail-hero">
        <span aria-hidden="true" className="plugin-community-card-icon plugin-community-detail-icon">
          <PluginCommunityThumb fallbackSize={28} iconUrl={plugin.iconUrl} />
        </span>
        <div className="plugin-community-detail-hero-main">
          <div className="plugin-community-title-row">
            <h4>{copy.name}</h4>
            <span className="plugin-settings-package-version-inline">{`v${plugin.version}`}</span>
            <PluginTierBadge tier={plugin.tier} />
          </div>
          <div className="plugin-community-detail-subline">
            <span>{plugin.author}</span>
            {plugin.downloadSizeBytes === undefined ? null : (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatPluginByteSize(plugin.downloadSizeBytes)}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <button
              className="plugin-community-readme-link"
              onClick={() => openUrl(plugin.repository)}
              type="button"
            >
              {plugin.repository.replace(/^https:\/\/github\.com\//u, '')}
              <Icon name="external-link" size={12} />
            </button>
          </div>
          <p className="plugin-settings-package-description">{copy.description}</p>
          <div className="plugin-community-detail-actions">
            {action}
          </div>
          {plugin.compatible && plugin.compatibility?.length && plugin.compatibility[0]?.version !== plugin.version ? (
            <p className="app-settings-hint">
              {t('settings.pluginCommunityFallback', { version: plugin.version })}
            </p>
          ) : null}
          {!plugin.compatible ? (
            <p className="app-settings-hint">
              {plugin.incompatibilityReason === 'serpent-version' && plugin.minSerpent !== undefined
                ? t('settings.pluginCommunityRequiresNewerSerpent', {
                  version: formatSerpentRange(plugin.minSerpent),
                })
                : t('settings.pluginCommunityNoPlatform')}
            </p>
          ) : null}
        </div>
      </header>

      <div className="plugin-community-detail-body">
        <section className="plugin-community-readme-section" aria-labelledby="plugin-community-readme-heading">
          <h4 id="plugin-community-readme-heading">{t('settings.pluginCommunityReadme')}</h4>
          {plugin.compatibility && plugin.compatibility.length > 1 && (
            <details className="plugin-community-compatibility">
              <summary>{t('settings.pluginCommunityCompatibility')}</summary>
              <dl className="metadata-list">
                {plugin.compatibility.map(({ version, range, platforms }) => (
                  <div key={version}>
                    <dt>v{version}</dt>
                    <dd>
                      {range === '*' ? t('settings.pluginCommunityAnyHost') : 'Serpent ' + formatSerpentRange(range)}
                      {!platforms.includes('any') && ' · ' + platforms.join(', ')}
                      {plugin.compatible && version === plugin.version && <strong> · {t('settings.pluginCommunityRecommended')}</strong>}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          {api === undefined ? (
            <p className="app-settings-hint" role="status">{t('settings.pluginUnavailable')}</p>
          ) : readme === undefined ? (
            <p className="app-settings-hint">{t('settings.pluginCommunityReadmeLoading')}</p>
          ) : readmeError !== undefined ? (
            <p className="app-settings-hint" role="status">{readmeError}</p>
          ) : readme === null ? (
            <p className="app-settings-hint">{t('settings.pluginCommunityReadmeMissing')}</p>
          ) : (
            <PluginReadmeView
              blocks={blocks}
              empty={t('settings.pluginCommunityReadmeMissing')}
              imageLabel={t('settings.pluginCommunityReadmeImage')}
              onOpenUrl={openUrl}
              resolveImageSrc={buildPluginCommunityMediaUrl}
            />
          )}
        </section>

        <aside className="plugin-community-detail-sidebar">
          <dl className="metadata-list plugin-community-meta">
            <div>
              <dt>{t('settings.pluginCommunityVersion')}</dt>
              <dd>{`v${plugin.version}`}</dd>
            </div>
            {plugin.downloadSizeBytes === undefined ? null : (
              <div>
                <dt>{t('settings.pluginCommunityDownloadSize')}</dt>
                <dd>{formatPluginByteSize(plugin.downloadSizeBytes)}</dd>
              </div>
            )}
            <div>
              <dt>{t('settings.pluginCommunityAuthor')}</dt>
              <dd>{plugin.author}</dd>
            </div>
            <div>
              <dt>{t('settings.pluginCommunityRuntime')}</dt>
              <dd>{runtimeLabel}</dd>
            </div>
            <div>
              <dt>{t('settings.pluginCommunityPlatforms')}</dt>
              <dd>{plugin.platforms.join(' · ')}</dd>
            </div>
            {plugin.minSerpent === undefined || plugin.minSerpent === '*' ? null : (
              <div>
                <dt>{t('settings.pluginCommunityMinSerpent')}</dt>
                <dd>{formatSerpentRange(plugin.minSerpent)}</dd>
              </div>
            )}
            <div>
              <dt>{t('settings.pluginCommunityRepository')}</dt>
              <dd>
                <button
                  className="plugin-community-readme-link"
                  onClick={() => openUrl(plugin.repository)}
                  type="button"
                >
                  {plugin.repository.replace(/^https:\/\/github\.com\//u, '')}
                  <Icon name="external-link" size={12} />
                </button>
              </dd>
            </div>
          </dl>
        </aside>
      </div>
    </div>
  );
}
