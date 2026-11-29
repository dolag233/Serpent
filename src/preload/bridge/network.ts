import { ipcRenderer } from 'electron';

import {
  NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_GET_CHANNEL,
  NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL,
  NETWORK_SETTINGS_SAVE_PROXY_CHANNEL,
  NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL,
  NETWORK_SETTINGS_TEST_PROXY_CHANNEL,
  NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL,
  NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
  NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
} from '../../shared/protocol/channels';
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  networkProxyTestResultSchema,
  networkSettingsMutationResultSchema,
  networkSettingsSnapshotSchema,
  type NetworkProxyTestResult,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type SaveNetworkProxyInput,
  type SerpentNetworkApi,
  type TestNetworkProxyInput,
} from '../../shared/network-settings';

function parseSnapshot(payload: unknown): NetworkSettingsSnapshot {
  const parsed = networkSettingsSnapshotSchema.safeParse(payload);
  return parsed.success ? parsed.data : DEFAULT_NETWORK_SETTINGS_SNAPSHOT;
}

function parseMutationResult(payload: unknown): NetworkSettingsMutationResult {
  const parsed = networkSettingsMutationResultSchema.safeParse(payload);
  return parsed.success ? parsed.data : { ok: false, code: 'save-failed' };
}

function parseTestResult(payload: unknown): NetworkProxyTestResult {
  const parsed = networkProxyTestResultSchema.safeParse(payload);
  return parsed.success ? parsed.data : { ok: false, code: 'network-error' };
}

export const network: SerpentNetworkApi = Object.freeze({
  async get() {
    return parseSnapshot(await ipcRenderer.invoke(NETWORK_SETTINGS_GET_CHANNEL));
  },
  async saveProxy(input: SaveNetworkProxyInput) {
    return parseMutationResult(await ipcRenderer.invoke(NETWORK_SETTINGS_SAVE_PROXY_CHANNEL, input));
  },
  async testProxy(input?: TestNetworkProxyInput) {
    return parseTestResult(await ipcRenderer.invoke(NETWORK_SETTINGS_TEST_PROXY_CHANNEL, input ?? {}));
  },
  async setAllowAnyWebpage(allowAnyWebpage: boolean) {
    return parseMutationResult(
      await ipcRenderer.invoke(NETWORK_SETTINGS_SET_ALLOW_ANY_WEBPAGE_CHANNEL, { allowAnyWebpage }),
    );
  },
  async addTrustedDomain(domain: string) {
    return parseMutationResult(
      await ipcRenderer.invoke(NETWORK_SETTINGS_ADD_TRUSTED_DOMAIN_CHANNEL, { domain }),
    );
  },
  async removeTrustedDomain(domain: string) {
    return parseMutationResult(
      await ipcRenderer.invoke(NETWORK_SETTINGS_REMOVE_TRUSTED_DOMAIN_CHANNEL, { domain }),
    );
  },
  async readClipboardOnlineLink() {
    const result = await ipcRenderer.invoke(NETWORK_READ_CLIPBOARD_ONLINE_LINK_CHANNEL) as unknown;
    if (!result || typeof result !== 'object' || !('url' in result)) return null;
    const url = (result as { url?: unknown }).url;
    const title = (result as { title?: unknown }).title;
    if (typeof url !== 'string' || !url) return null;
    return {
      url,
      ...(typeof title === 'string' && title ? { title } : {}),
    };
  },
  async resolveOnlineLinkPreview(inputUrl: string) {
    const result = await ipcRenderer.invoke(
      NETWORK_RESOLVE_ONLINE_LINK_PREVIEW_CHANNEL,
      inputUrl,
    ) as unknown;
    if (!result || typeof result !== 'object' || !('url' in result)) return null;
    const url = (result as { url?: unknown }).url;
    const title = (result as { title?: unknown }).title;
    const kind = (result as { kind?: unknown }).kind;
    if (typeof url !== 'string' || !url) return null;
    const resolvedKind = kind === 'webpage' ? ('webpage' as const) : kind === 'video' ? ('video' as const) : undefined;
    return {
      url,
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(resolvedKind ? { kind: resolvedKind } : {}),
    };
  },
  async resolveEmbedFrameUrl(embedUrl: string) {
    const result = await ipcRenderer.invoke(
      NETWORK_RESOLVE_EMBED_FRAME_URL_CHANNEL,
      embedUrl,
    ) as unknown;
    return typeof result === 'string' && result.length > 0 ? result : null;
  },
});
