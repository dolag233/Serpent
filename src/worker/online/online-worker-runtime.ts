import { randomUUID } from 'node:crypto';
import type { ParentPort } from 'electron';

import {
  parseOnlineMediaDownloadVideoResponse,
  parseOnlineMediaResolveResponse,
  parseOnlineMediaThumbnailResponse,
  type OnlineMediaDownloadVideoRequest,
  type OnlineMediaDownloadVideoResponse,
  type OnlineMediaResolveRequest,
  type OnlineMediaResolveResponse,
  type OnlineMediaThumbnailRequest,
  type OnlineMediaThumbnailResponse,
} from '../../shared/online-asset-protocol';
import { isUrlBypassed } from '../../shared/network-settings';
import { getWorkerNetworkProxyConfig, resolveWorkerProxyEndpoint } from '../net/worker-proxy-runtime';

const RESOLVE_TIMEOUT_MS = 22_000;
const THUMBNAIL_TIMEOUT_MS = 25_000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

interface PendingEntry<T> {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pendingResolveRequests = new Map<string, PendingEntry<OnlineMediaResolveResponse>>();
const pendingThumbnailRequests = new Map<string, PendingEntry<OnlineMediaThumbnailResponse>>();
const pendingDownloadRequests = new Map<string, PendingEntry<OnlineMediaDownloadVideoResponse>>();

export function handleWorkerOnlineMediaResponse(input: unknown): boolean {
  if (!input || typeof input !== 'object' || !('type' in input)) return false;
  const msgType = (input as { type?: unknown }).type;
  if (msgType === 'online-media.resolve.response') {
    let parsed: OnlineMediaResolveResponse;
    try {
      parsed = parseOnlineMediaResolveResponse(input);
    } catch {
      return false;
    }
    const pending = pendingResolveRequests.get(parsed.requestId);
    if (!pending) return true;
    clearTimeout(pending.timer);
    pendingResolveRequests.delete(parsed.requestId);
    pending.resolve(parsed);
    return true;
  }

  if (msgType === 'online-media.thumbnail.response') {
    let parsed: OnlineMediaThumbnailResponse;
    try {
      parsed = parseOnlineMediaThumbnailResponse(input);
    } catch {
      return false;
    }
    const pending = pendingThumbnailRequests.get(parsed.requestId);
    if (!pending) return true;
    clearTimeout(pending.timer);
    pendingThumbnailRequests.delete(parsed.requestId);
    pending.resolve(parsed);
    return true;
  }

  if (msgType === 'online-media.download-video.response') {
    let parsed: OnlineMediaDownloadVideoResponse;
    try {
      parsed = parseOnlineMediaDownloadVideoResponse(input);
    } catch {
      return false;
    }
    const pending = pendingDownloadRequests.get(parsed.requestId);
    if (!pending) return true;
    clearTimeout(pending.timer);
    pendingDownloadRequests.delete(parsed.requestId);
    pending.resolve(parsed);
    return true;
  }

  return false;
}

function sendMainRpc<Req extends { requestId: string }, Res>(
  parentPort: ParentPort,
  pendingMap: Map<string, PendingEntry<Res>>,
  request: Req,
  timeoutMs: number,
  timeoutFallback: Res,
): Promise<Res> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingMap.delete(request.requestId);
      resolve(timeoutFallback);
    }, timeoutMs);
    pendingMap.set(request.requestId, {
      resolve,
      reject: () => resolve(timeoutFallback),
      timer,
    });
    try {
      parentPort.postMessage(request);
    } catch {
      clearTimeout(timer);
      pendingMap.delete(request.requestId);
      resolve(timeoutFallback);
    }
  });
}

export function createWorkerOnlineMediaHooks(parentPort: ParentPort) {
  return {
    onlineMediaResolver: (
      input: Omit<OnlineMediaResolveRequest, 'requestId'> & { requestId?: string },
    ): Promise<OnlineMediaResolveResponse> => {
      const requestId = input.requestId ?? randomUUID();
      const request: OnlineMediaResolveRequest = {
        ...input,
        type: 'online-media.resolve.request',
        requestId,
      };
      return sendMainRpc(parentPort, pendingResolveRequests, request, RESOLVE_TIMEOUT_MS, {
        type: 'online-media.resolve.response',
        requestId,
        result: {
          ok: false,
          errorCode: 'ONLINE_RESOLVE_TIMEOUT',
          reason: 'Online media resolution timed out.',
        },
      });
    },

    onlineThumbnailGenerator: (
      input: Omit<OnlineMediaThumbnailRequest, 'requestId'> & { requestId?: string },
    ): Promise<OnlineMediaThumbnailResponse> => {
      const requestId = input.requestId ?? randomUUID();
      const request: OnlineMediaThumbnailRequest = {
        ...input,
        type: 'online-media.thumbnail.request',
        requestId,
      };
      return sendMainRpc(parentPort, pendingThumbnailRequests, request, THUMBNAIL_TIMEOUT_MS, {
        type: 'online-media.thumbnail.response',
        requestId,
        result: {
          status: 'fallback',
          reason: 'Online cover fetch timed out.',
        },
      });
    },

    onlineVideoDownloader: (
      input: Omit<OnlineMediaDownloadVideoRequest, 'requestId'> & { requestId?: string },
    ): Promise<OnlineMediaDownloadVideoResponse> => {
      const requestId = input.requestId ?? randomUUID();
      const request: OnlineMediaDownloadVideoRequest = {
        ...input,
        type: 'online-media.download-video.request',
        requestId,
      };
      return sendMainRpc(parentPort, pendingDownloadRequests, request, DOWNLOAD_TIMEOUT_MS, {
        type: 'online-media.download-video.response',
        requestId,
        result: {
          ok: false,
          errorCode: 'DOWNLOAD_TIMEOUT',
          reason: 'Online video download timed out.',
        },
      });
    },

    onlineProxyUrlProvider: async (targetUrl?: string): Promise<string | null> => {
      const endpoint = await resolveWorkerProxyEndpoint(
        targetUrl ?? 'https://example.com/',
        { parentPort },
      );
      if (endpoint.kind !== 'http' && endpoint.kind !== 'https') return null;
      const scheme = endpoint.kind;
      const host = endpoint.host.trim();
      if (!host) return null;
      const auth = endpoint.username
        ? `${encodeURIComponent(endpoint.username)}${endpoint.password ? `:${encodeURIComponent(endpoint.password)}` : ''}@`
        : '';
      return `${scheme}://${auth}${host}:${endpoint.port}`;
    },
  };
}

export async function resolveFfmpegHttpProxyForUrl(
  url: string,
  proxyProvider: ((targetUrl?: string) => Promise<string | null> | string | null) | undefined,
): Promise<string | null> {
  if (!proxyProvider) return null;
  const config = getWorkerNetworkProxyConfig();
  if (config.mode === 'direct' || isUrlBypassed(url, config.bypassList)) return null;
  return await proxyProvider(url);
}
