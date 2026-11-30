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
): Promise<string> {
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingProxyResolutions.delete(requestId);
      resolve('DIRECT');
    }, RESOLVE_PROXY_TIMEOUT_MS);
    pendingProxyResolutions.set(requestId, { resolve, timer });
    try {
      parentPort.postMessage({
        type: 'network.resolve-proxy.request',
        requestId,
        url,
      });
    } catch {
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
  const proxyString = await requestMainSystemProxyString(options.parentPort, url);
  return parseChromiumResolveProxyResult(proxyString);
}

export function createWorkerProxiedFetch(
  parentPort?: ParentPort,
): typeof globalThis.fetch {
  return createProxiedFetch((url) =>
    resolveWorkerProxyEndpoint(url, { parentPort }),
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
