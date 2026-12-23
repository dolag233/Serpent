import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import type https from 'node:https';
import type { ParentPort } from 'electron';

import { createProxiedFetch } from '../../shared/net/proxied-fetch';
import { createProxyTunnelAgent } from '../../shared/net/proxy-agent';
import { parseNetworkResolveProxyResponse } from '../../shared/network-proxy-protocol';
import {
  buildCustomProxyEndpoint,
  DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG,
  isUrlBypassed,
  parseChromiumResolveProxyResult,
  type NetworkProxyRuntimeConfig,
  type ResolvedProxyEndpoint,
} from '../../shared/network-settings';

const RESOLVE_PROXY_TIMEOUT_MS = 3_000;

let workerProxyConfig: NetworkProxyRuntimeConfig = {
  ...DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG,
  bypassList: [...DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG.bypassList],
};

interface PendingProxyResolution {
  resolve: (proxyString: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingProxyResolutions = new Map<string, PendingProxyResolution>();

export function setWorkerNetworkProxyConfig(config: NetworkProxyRuntimeConfig): void {
  workerProxyConfig = {
    ...config,
    bypassList: [...config.bypassList],
  };
}

export function getWorkerNetworkProxyConfig(): NetworkProxyRuntimeConfig {
  return workerProxyConfig;
}

export function handleWorkerNetworkResolveProxyResponse(input: unknown): boolean {
  let response;
  try {
    response = parseNetworkResolveProxyResponse(input);
  } catch {
    return false;
  }
  const pending = pendingProxyResolutions.get(response.requestId);
  if (!pending) return true;
  clearTimeout(pending.timer);
  pendingProxyResolutions.delete(response.requestId);
  pending.resolve(response.proxyString);
  return true;
}

function requestMainSystemProxyString(
  parentPort: ParentPort,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('The operation was aborted.', 'AbortError'),
    );
  }
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      pendingProxyResolutions.delete(requestId);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('The operation was aborted.', 'AbortError'),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      pendingProxyResolutions.delete(requestId);
      resolve('DIRECT');
    }, RESOLVE_PROXY_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    pendingProxyResolutions.set(requestId, {
      resolve: (proxyString) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(proxyString);
      },
      timer,
    });
    try {
      parentPort.postMessage({
        type: 'network.resolve-proxy.request',
        requestId,
        url,
      });
    } catch {
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      pendingProxyResolutions.delete(requestId);
      resolve('DIRECT');
    }
  });
}

export async function resolveWorkerProxyEndpoint(
  url: string,
  options: {
    parentPort?: ParentPort;
    isWebdavSync?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<ResolvedProxyEndpoint> {
  const config = workerProxyConfig;
  if (options.isWebdavSync && config.bypassWebdavSync) {
    return { kind: 'direct' };
  }
  if (config.mode === 'direct' || isUrlBypassed(url, config.bypassList)) {
    return { kind: 'direct' };
  }
  if (config.mode === 'custom') {
    return buildCustomProxyEndpoint(config);
  }
  if (!options.parentPort) {
    return { kind: 'direct' };
  }
  const proxyString = await requestMainSystemProxyString(
    options.parentPort,
    url,
    options.signal,
  );
  return parseChromiumResolveProxyResult(proxyString);
}

export function createWorkerProxiedFetch(
  parentPort?: ParentPort,
): typeof globalThis.fetch {
  return createProxiedFetch((url, signal) =>
    resolveWorkerProxyEndpoint(url, { parentPort, signal }),
  );
}

export function createWorkerWebdavAgentResolver(
  parentPort?: ParentPort,
): (url: string, timeoutMs?: number) => Promise<http.Agent | https.Agent | undefined> {
  return async (url: string, timeoutMs?: number) => {
    const endpoint = await resolveWorkerProxyEndpoint(url, {
      parentPort,
      isWebdavSync: true,
    });
    if (endpoint.kind === 'direct') return undefined;
    const protocol = new URL(url).protocol === 'https:' ? 'https:' : 'http:';
    return createProxyTunnelAgent({
      protocol,
      proxy: endpoint,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  };
}
