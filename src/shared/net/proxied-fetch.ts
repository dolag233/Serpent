import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

import type { ResolvedProxyEndpoint } from '../network-settings';
import { createProxyTunnelAgent, ProxyTunnelError } from './proxy-agent';

export type ProxyResolverForUrl = (
  url: string,
  signal?: AbortSignal,
) => Promise<ResolvedProxyEndpoint> | ResolvedProxyEndpoint;

const MAX_REDIRECTS = 5;

async function readInitBody(init: RequestInit | undefined): Promise<Buffer | undefined> {
  const body = init?.body;
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  const req = new Request('http://localhost', { method: 'POST', body });
  return Buffer.from(await req.arrayBuffer());
}

function normalizeHeaders(headersInit: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  const normalized = new Headers(headersInit);
  normalized.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function sendViaTunnel(input: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Buffer | undefined;
  proxy: Exclude<ResolvedProxyEndpoint, { kind: 'direct' }>;
  signal?: AbortSignal;
}): Promise<{ status: number; statusText: string; headers: Headers; stream: ReadableStream<Uint8Array> | null }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(input.url);
    const protocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
    const agent = createProxyTunnelAgent({
      protocol,
      proxy: input.proxy,
    });
    const transport = protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { ...input.headers };
    if (input.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['content-length'] = String(input.body.length);
    }

    let settled = false;
    let activeResponse: http.IncomingMessage | undefined;
    const onAbort = () => {
      const reason = input.signal?.reason instanceof Error
        ? input.signal.reason
        : new DOMException('The operation was aborted.', 'AbortError');
      activeResponse?.destroy(reason);
      request.destroy(reason);
    };

    const request = transport.request(
      {
        protocol,
        hostname: parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
          ? parsed.hostname.slice(1, -1)
          : parsed.hostname,
        port: parsed.port || (protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: input.method,
        headers,
        agent,
      },
      (response) => {
        if (settled) {
          response.resume();
          return;
        }
        settled = true;
        activeResponse = response;
        const status = response.statusCode ?? 200;
        const statusText = response.statusMessage ?? '';
        const responseHeaders = new Headers();
        for (const [key, rawValue] of Object.entries(response.headers)) {
          if (rawValue === undefined) continue;
          if (Array.isArray(rawValue)) {
            for (const item of rawValue) responseHeaders.append(key, item);
          } else {
            responseHeaders.append(key, rawValue);
          }
        }
        const nullBody = status === 204 || status === 205 || status === 304 || input.method === 'HEAD';
        if (isRedirectStatus(status) || nullBody) {
          input.signal?.removeEventListener('abort', onAbort);
          response.resume();
          resolve({ status, statusText, headers: responseHeaders, stream: null });
          return;
        }
        const cleanup = () => {
          input.signal?.removeEventListener('abort', onAbort);
        };
        response.once('end', cleanup);
        response.once('close', cleanup);
        response.once('error', cleanup);
        const webStream = Readable.toWeb(response) as ReadableStream<Uint8Array>;
        resolve({
          status,
          statusText,
          headers: responseHeaders,
          stream: webStream,
        });
      },
    );

    if (input.signal) {
      if (input.signal.aborted) {
        onAbort();
        return;
      }
      input.signal.addEventListener('abort', onAbort, { once: true });
    }

    request.on('error', (error: unknown) => {
      if (settled) return;
      settled = true;
      input.signal?.removeEventListener('abort', onAbort);
      if (
        error instanceof ProxyTunnelError
        || (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
      ) {
        reject(error);
        return;
      }
      reject(new ProxyTunnelError('network-error', 'Proxied fetch request failed.', error));
    });

    if (input.body !== undefined) {
      request.write(input.body);
    }
    request.end();
  });
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Drop-in `fetch` implementation that delegates direct traffic to `directFetch`
 * and tunnels proxied traffic through HTTP, HTTPS, or SOCKS5 proxies.
 */
export function createProxiedFetch(
  resolveProxy: ProxyResolverForUrl,
  directFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): typeof globalThis.fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const baseRequest = input instanceof Request ? input : undefined;
    let currentUrl = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    let method = (init?.method ?? baseRequest?.method ?? 'GET').toUpperCase();
    const signal = init?.signal ?? baseRequest?.signal ?? undefined;
    let body = init?.body !== undefined
      ? await readInitBody(init)
      : baseRequest?.body
        ? Buffer.from(await baseRequest.clone().arrayBuffer())
        : undefined;
    const headers = normalizeHeaders(init?.headers ?? baseRequest?.headers);
    const redirectMode = init?.redirect ?? baseRequest?.redirect ?? 'follow';

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const endpoint = await resolveProxy(currentUrl, signal);
      if (endpoint.kind === 'direct') {
        return directFetch(currentUrl, {
          ...init,
          method,
          headers,
          redirect: redirectMode,
          ...(body === undefined ? {} : { body: new Uint8Array(body) }),
          ...(signal === undefined ? {} : { signal }),
        });
      }

      const raw = await sendViaTunnel({
        url: currentUrl,
        method,
        headers,
        body,
        proxy: endpoint,
        signal,
      });

      if (isRedirectStatus(raw.status) && redirectMode !== 'manual') {
        const location = raw.headers.get('location');
        if (location) {
          if (redirectMode === 'error') {
            throw new TypeError('Failed to fetch: redirect mode is error.');
          }
          if (hop === MAX_REDIRECTS) {
            throw new TypeError('Failed to fetch: too many redirects.');
          }
          const nextUrl = new URL(location, currentUrl);
          if (nextUrl.origin !== new URL(currentUrl).origin) {
            delete headers.authorization;
            delete headers.Authorization;
          }
          if (raw.status === 303 || ((raw.status === 301 || raw.status === 302) && method === 'POST')) {
            method = 'GET';
            body = undefined;
          }
          currentUrl = nextUrl.toString();
          continue;
        }
      }

      return new Response(raw.stream, {
        status: raw.status,
        statusText: raw.statusText,
        headers: raw.headers,
      });
    }

    throw new TypeError('Failed to fetch: unexpected redirect termination.');
  };
}
