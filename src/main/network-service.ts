import { createProxiedFetch } from '../shared/net/proxied-fetch';
import { ProxyTunnelError } from '../shared/net/proxy-agent';
import {
  buildCustomProxyEndpoint,
  buildElectronProxyConfig,
  formatResolvedProxySummary,
  isUrlBypassed,
  parseChromiumResolveProxyResult,
  redactProxySecrets,
  validateNetworkTestUrl,
  type NetworkProxyRuntimeConfig,
  type NetworkProxyTestResult,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type ResolvedProxyEndpoint,
  type SaveNetworkProxyInput,
  type TestNetworkProxyInput,
} from '../shared/network-settings';
import type { NetworkSettingsStore } from './network-settings-store';

export type ElectronSessionLike = {
  setProxy(config: {
    mode?: 'direct' | 'auto_detect' | 'pac_script' | 'fixed_servers' | 'system';
    proxyRules?: string;
    proxyBypassRules?: string;
  }): Promise<void>;
  resolveProxy(url: string): Promise<string>;
};

export interface NetworkServiceOptions {
  store: NetworkSettingsStore;
  getSessions?: () => readonly ElectronSessionLike[];
  electronNetFetch?: typeof globalThis.fetch;
  directFetch?: typeof globalThis.fetch;
  testFetchFactory?: (
    resolveProxy: (url: string) => Promise<ResolvedProxyEndpoint>,
  ) => typeof globalThis.fetch;
  onProxyChanged?: (config: NetworkProxyRuntimeConfig) => void;
  onError?: (scope: string, error: unknown) => void;
}

const PROXY_TEST_TIMEOUT_MS = 10_000;
const MAX_LOGIN_ATTEMPTS_PER_AUTH = 2;

export class NetworkService {
  readonly #store: NetworkSettingsStore;
  readonly #getSessions: () => readonly ElectronSessionLike[];
  readonly #electronNetFetch: typeof globalThis.fetch | undefined;
  readonly #directFetch: typeof globalThis.fetch;
  readonly #testFetchFactory: (
    resolveProxy: (url: string) => Promise<ResolvedProxyEndpoint>,
  ) => typeof globalThis.fetch;
  readonly #onProxyChanged?: (config: NetworkProxyRuntimeConfig) => void;
  readonly #onError?: (scope: string, error: unknown) => void;
  readonly #loginAttempts = new Map<string, number>();

  constructor(options: NetworkServiceOptions) {
    this.#store = options.store;
    this.#getSessions = options.getSessions ?? (() => []);
    this.#electronNetFetch = options.electronNetFetch;
    this.#directFetch = options.directFetch ?? globalThis.fetch.bind(globalThis);
    this.#testFetchFactory =
      options.testFetchFactory ??
      ((resolveProxy) => createProxiedFetch(resolveProxy, this.#directFetch));
    this.#onProxyChanged = options.onProxyChanged;
    this.#onError = options.onError;
  }

  getSnapshot(): NetworkSettingsSnapshot {
    return this.#store.getSnapshot();
  }

  getRuntimeProxyConfig(): NetworkProxyRuntimeConfig {
    return this.#store.getRuntimeProxyConfig();
  }

  async applyCurrentProxyToSessions(): Promise<void> {
    this.#loginAttempts.clear();
    const config = this.#store.getRuntimeProxyConfig();
    const electronConfig = buildElectronProxyConfig(config);
    const sessions = this.#getSessions();
    await Promise.all(
      sessions.map(async (targetSession) => {
        try {
          await targetSession.setProxy(electronConfig);
        } catch (error) {
          this.#onError?.('network.session-proxy', error);
        }
      }),
    );
    this.#onProxyChanged?.(config);
  }

  async resolveSystemProxyString(targetUrl: string): Promise<string> {
    const config = this.#store.getRuntimeProxyConfig();
    if (isUrlBypassed(targetUrl, config.bypassList)) {
      return 'DIRECT';
    }
    const primarySession = this.#getSessions()[0];
    if (!primarySession) return 'DIRECT';
    try {
      return await primarySession.resolveProxy(targetUrl);
    } catch {
      return 'DIRECT';
    }
  }

  async resolveEndpointForConfig(
    config: NetworkProxyRuntimeConfig,
    targetUrl: string,
  ): Promise<ResolvedProxyEndpoint> {
    if (config.mode === 'direct' || isUrlBypassed(targetUrl, config.bypassList)) {
      return { kind: 'direct' };
    }
    if (config.mode === 'custom') {
      return buildCustomProxyEndpoint(config);
    }
    const primarySession = this.#getSessions()[0];
    if (!primarySession) return { kind: 'direct' };
    try {
      const raw = await primarySession.resolveProxy(targetUrl);
      return parseChromiumResolveProxyResult(raw);
    } catch {
      return { kind: 'direct' };
    }
  }

  /**
   * Proxy-aware fetch for Main process network callers (updates, embedding downloads,
   * GitHub plugin downloads, Main AI planner/model listing). Loopback always goes direct.
   */
  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    if (isUrlBypassed(url, ['localhost', '127.0.0.1', '::1'])) {
      return this.#directFetch(input, init);
    }
    if (this.#electronNetFetch) {
      return this.#electronNetFetch(input, init);
    }
    return this.rawFetch(input, init);
  };

  /**
   * Node/proxied fetch that preserves caller `Referer` / `Origin` / `User-Agent` headers
   * and yields a Node-compatible `ReadableStream` for CDN media & video downloads.
   */
  readonly rawFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    if (isUrlBypassed(url, ['localhost', '127.0.0.1', '::1'])) {
      return this.#directFetch(input, init);
    }
    const runtime = this.#store.getRuntimeProxyConfig();
    const proxied = createProxiedFetch(
      (targetUrl) => this.resolveEndpointForConfig(runtime, targetUrl),
      this.#directFetch,
    );
    return proxied(input, init);
  };

  /**
   * Direct Node fetch bypassing configured system/custom proxies (used strictly for
   * explicit bypass or domestic CDN fallback when system proxy triggers WAF 412).
   */
  readonly directFetch: typeof globalThis.fetch = (input, init) => {
    return this.#directFetch(input, init);
  };

  /**
   * Handles Chromium `app.on('login', ...)` for 407 proxy authentication prompts.
   * Caps retries per auth key to prevent credential loops when username/password fail.
   */
  handleProxyLogin(
    authInfo: { isProxy?: boolean; host?: string; port?: number; scheme?: string },
    callback: (username?: string, password?: string) => void,
  ): boolean {
    if (!authInfo.isProxy) return false;
    const config = this.#store.getRuntimeProxyConfig();
    if (config.mode !== 'custom' || (!config.username && !config.password)) {
      return false;
    }
    const attemptKey = `${config.protocol}://${config.host}:${config.port ?? ''}:${config.username}`;
    const attempts = (this.#loginAttempts.get(attemptKey) ?? 0) + 1;
    if (attempts > MAX_LOGIN_ATTEMPTS_PER_AUTH) {
      this.#loginAttempts.delete(attemptKey);
      callback();
      return true;
    }
    this.#loginAttempts.set(attemptKey, attempts);
    callback(config.username, config.password);
    return true;
  }

  async saveProxy(input: SaveNetworkProxyInput): Promise<NetworkSettingsMutationResult> {
    const result = this.#store.saveProxy(input);
    if (result.ok) {
      await this.applyCurrentProxyToSessions();
    }
    return result;
  }

  setAllowAnyWebpage(allowAnyWebpage: boolean): NetworkSettingsMutationResult {
    return this.#store.setAllowAnyWebpage(allowAnyWebpage);
  }

  addTrustedDomain(domain: string): NetworkSettingsMutationResult {
    return this.#store.addTrustedDomain(domain);
  }

  removeTrustedDomain(domain: string): NetworkSettingsMutationResult {
    return this.#store.removeTrustedDomain(domain);
  }

  async testProxyConnection(input: TestNetworkProxyInput): Promise<NetworkProxyTestResult> {
    const targetUrl = validateNetworkTestUrl(input.testUrl);
    if (!targetUrl) {
      return { ok: false, code: 'invalid-test-url' };
    }

    let config: NetworkProxyRuntimeConfig;
    if (input.proxy) {
      const resolvedDraft = this.#store.resolveDraftProxyConfig(input.proxy);
      if (!resolvedDraft.ok) {
        return {
          ok: false,
          code: resolvedDraft.code === 'credential-storage-unavailable'
            ? 'proxy-auth-failed'
            : resolvedDraft.code,
        };
      }
      config = resolvedDraft.runtime;
    } else {
      config = this.#store.getRuntimeProxyConfig();
    }

    const firstEndpoint = await this.resolveEndpointForConfig(config, targetUrl);
    const summary = formatResolvedProxySummary(firstEndpoint);
    const testFetch = this.#testFetchFactory((url) => this.resolveEndpointForConfig(config, url));
    const startedAt = performance.now();

    try {
      const response = await testFetch(targetUrl, {
        method: 'HEAD',
        redirect: 'follow',
        signal: AbortSignal.timeout(PROXY_TEST_TIMEOUT_MS),
      });
      const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
      return {
        ok: true,
        latencyMs,
        statusCode: response.status,
        resolvedProxySummary: summary,
      };
    } catch (error) {
      if (error instanceof ProxyTunnelError) {
        return {
          ok: false,
          code: error.code,
          message: redactProxySecrets(error.message),
          resolvedProxySummary: summary,
        };
      }
      const message = error instanceof Error ? redactProxySecrets(error.message) : 'Network error.';
      const isTimeout =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      return {
        ok: false,
        code: isTimeout ? 'timeout' : 'network-error',
        message,
        resolvedProxySummary: summary,
      };
    }
  }
}
