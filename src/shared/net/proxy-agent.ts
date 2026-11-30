import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';

import type { ResolvedProxyEndpoint } from '../network-settings';

export type ProxyTunnelErrorCode =
  | 'proxy-auth-failed'
  | 'proxy-unreachable'
  | 'timeout'
  | 'network-error';

export class ProxyTunnelError extends Error {
  readonly code: ProxyTunnelErrorCode;

  constructor(code: ProxyTunnelErrorCode, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'ProxyTunnelError';
    this.code = code;
  }
}

export interface TunnelOptions {
  proxy: Exclude<ResolvedProxyEndpoint, { kind: 'direct' }>;
  targetHost: string;
  targetPort: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function unbracketIpv6(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function encodeProxyAuthHeader(username?: string, password?: string): string | undefined {
  if (!username && !password) return undefined;
  const encoded = Buffer.from(`${username ?? ''}:${password ?? ''}`, 'utf8').toString('base64');
  return `Basic ${encoded}`;
}

function attachTimeoutAndAbort(
  socket: net.Socket,
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined,
  onFail: (error: Error) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    const err = signal?.reason instanceof Error
      ? signal.reason
      : new DOMException('The operation was aborted.', 'AbortError');
    socket.destroy(err);
    onFail(err);
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  if (timeoutMs !== undefined && timeoutMs > 0) {
    timer = setTimeout(() => {
      const err = new ProxyTunnelError('timeout', 'Proxy connection timed out.');
      socket.destroy(err);
      onFail(err);
    }, timeoutMs);
  }
  return () => {
    if (timer !== undefined) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  };
}

function connectSocketToProxy(options: TunnelOptions): Promise<net.Socket> {
  const proxyHost = unbracketIpv6(options.proxy.host);
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const socket = options.proxy.kind === 'https'
      ? tls.connect({ host: proxyHost, port: options.proxy.port, servername: proxyHost })
      : net.connect({ host: proxyHost, port: options.proxy.port });

    const cleanup = attachTimeoutAndAbort(socket, options.timeoutMs, options.signal, fail);
    const connectEvent = options.proxy.kind === 'https' ? 'secureConnect' : 'connect';

    socket.once(connectEvent, () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    });
    socket.once('error', (error: unknown) => {
      if (error instanceof ProxyTunnelError || (error instanceof Error && error.name === 'AbortError')) {
        fail(error);
        return;
      }
      fail(new ProxyTunnelError('proxy-unreachable', 'Failed to connect to proxy server.', error));
    });
  });
}

async function openHttpConnectTunnel(
  socket: net.Socket,
  options: TunnelOptions,
): Promise<net.Socket> {
  const authorityHost = options.targetHost.includes(':') && !options.targetHost.startsWith('[')
    ? `[${options.targetHost}]`
    : options.targetHost;
  const authority = `${authorityHost}:${options.targetPort}`;
  const auth = encodeProxyAuthHeader(options.proxy.username, options.proxy.password);
  const lines = [
    `CONNECT ${authority} HTTP/1.1`,
    `Host: ${authority}`,
    ...(auth ? [`Proxy-Authorization: ${auth}`] : []),
    'Connection: keep-alive',
    '',
    '',
  ];

  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = Buffer.alloc(0);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      socket.destroy();
      reject(error);
    };

    const cleanup = attachTimeoutAndAbort(socket, options.timeoutMs, options.signal, fail);

    const onError = (error: unknown) => {
      if (error instanceof ProxyTunnelError || (error instanceof Error && error.name === 'AbortError')) {
        fail(error);
        return;
      }
      fail(new ProxyTunnelError('network-error', 'HTTP proxy tunnel failed.', error));
    };

    const onClose = () => {
      fail(new ProxyTunnelError('proxy-unreachable', 'Proxy closed the tunnel unexpectedly.'));
    };

    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) {
        if (buffer.length > 16 * 1024) {
          fail(new ProxyTunnelError('network-error', 'HTTP proxy response header exceeded limit.'));
        }
        return;
      }
      const headerText = buffer.slice(0, headerEnd).toString('latin1');
      const statusMatch = /^HTTP\/\d+\.\d+\s+(\d{3})/u.exec(headerText);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      const remainder = buffer.slice(headerEnd + 4);
      settled = true;
      cleanup();
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      if (statusCode === 407) {
        socket.destroy();
        reject(new ProxyTunnelError('proxy-auth-failed', 'Proxy authentication failed (HTTP 407).'));
        return;
      }
      if (statusCode < 200 || statusCode >= 300) {
        socket.destroy();
        reject(new ProxyTunnelError('network-error', `Proxy CONNECT returned HTTP ${statusCode}.`));
        return;
      }
      if (remainder.length > 0) {
        socket.unshift(remainder);
      }
      resolve(socket);
    };

    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.write(lines.join('\r\n'));
  });
}

function createSocketByteReader(
  socket: net.Socket,
  options: { timeoutMs?: number; signal?: AbortSignal },
): {
  readExact(count: number): Promise<Buffer>;
  finish(): void;
} {
  let buffer: Buffer = Buffer.alloc(0);
  let terminalError: Error | undefined;
  let waiting:
    | {
        count: number;
        resolve: (data: Buffer) => void;
        reject: (error: Error) => void;
      }
    | undefined;

  const fail = (error: Error) => {
    if (terminalError) return;
    terminalError = error;
    disposeListeners();
    if (waiting) {
      const current = waiting;
      waiting = undefined;
      current.reject(error);
    }
  };

  const cleanupGuard = attachTimeoutAndAbort(socket, options.timeoutMs, options.signal, fail);

  const tryFulfill = () => {
    if (!waiting || buffer.length < waiting.count) return;
    const current = waiting;
    waiting = undefined;
    const exact = buffer.subarray(0, current.count);
    buffer = buffer.subarray(current.count);
    current.resolve(exact);
  };

  const onData = (chunk: Buffer | string) => {
    const chunkBuf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    buffer = Buffer.concat([buffer, chunkBuf]);
    tryFulfill();
  };

  const onError = (error: unknown) => {
    if (error instanceof ProxyTunnelError || (error instanceof Error && error.name === 'AbortError')) {
      fail(error);
      return;
    }
    fail(new ProxyTunnelError('network-error', 'SOCKS5 socket error.', error));
  };

  const onClose = () => {
    fail(new ProxyTunnelError('proxy-unreachable', 'SOCKS5 proxy closed connection early.'));
  };

  const disposeListeners = () => {
    cleanupGuard();
    socket.off('data', onData);
    socket.off('error', onError);
    socket.off('close', onClose);
  };

  socket.on('data', onData);
  socket.once('error', onError);
  socket.once('close', onClose);

  return {
    readExact(count: number): Promise<Buffer> {
      if (terminalError) return Promise.reject(terminalError);
      if (buffer.length >= count) {
        const exact = buffer.subarray(0, count);
        buffer = buffer.subarray(count);
        return Promise.resolve(exact);
      }
      return new Promise((resolve, reject) => {
        waiting = { count, resolve, reject };
      });
    },
    finish() {
      disposeListeners();
      if (buffer.length > 0) {
        socket.unshift(buffer);
        buffer = Buffer.alloc(0);
      }
    },
  };
}

async function openSocks5Tunnel(
  socket: net.Socket,
  options: TunnelOptions,
): Promise<net.Socket> {
  const reader = createSocketByteReader(socket, options);
  const hasAuth = Boolean(options.proxy.username || options.proxy.password);
  const greeting = hasAuth
    ? Buffer.from([0x05, 0x02, 0x00, 0x02])
    : Buffer.from([0x05, 0x01, 0x00]);
  socket.write(greeting);

  const methodReply = await reader.readExact(2);
  if (methodReply[0] !== 0x05) {
    reader.finish();
    socket.destroy();
    throw new ProxyTunnelError('network-error', 'Invalid SOCKS5 greeting response.');
  }
  const chosenMethod = methodReply[1]!;
  if (chosenMethod === 0xff) {
    reader.finish();
    socket.destroy();
    throw new ProxyTunnelError('proxy-auth-failed', 'SOCKS5 proxy rejected authentication methods.');
  }
  if (chosenMethod === 0x02) {
    const userBuf = Buffer.from(options.proxy.username ?? '', 'utf8');
    const passBuf = Buffer.from(options.proxy.password ?? '', 'utf8');
    if (userBuf.length > 255 || passBuf.length > 255) {
      reader.finish();
      socket.destroy();
      throw new ProxyTunnelError('proxy-auth-failed', 'SOCKS5 credentials exceed 255 bytes.');
    }
    const authPacket = Buffer.concat([
      Buffer.from([0x01, userBuf.length]),
      userBuf,
      Buffer.from([passBuf.length]),
      passBuf,
    ]);
    socket.write(authPacket);
    const authReply = await reader.readExact(2);
    if (authReply[1] !== 0x00) {
      reader.finish();
      socket.destroy();
      throw new ProxyTunnelError('proxy-auth-failed', 'SOCKS5 username/password authentication failed.');
    }
  } else if (chosenMethod !== 0x00) {
    reader.finish();
    socket.destroy();
    throw new ProxyTunnelError('proxy-auth-failed', `Unsupported SOCKS5 auth method ${chosenMethod}.`);
  }

  const host = unbracketIpv6(options.targetHost);
  const ipKind = net.isIP(host);
  let addrHeader: Buffer;
  if (ipKind === 4) {
    addrHeader = Buffer.concat([Buffer.from([0x01]), Buffer.from(host.split('.').map(Number))]);
  } else {
    const hostBytes = Buffer.from(host, 'utf8');
    if (hostBytes.length > 255) {
      reader.finish();
      socket.destroy();
      throw new ProxyTunnelError('network-error', 'Target hostname exceeds SOCKS5 limit.');
    }
    addrHeader = Buffer.concat([Buffer.from([0x03, hostBytes.length]), hostBytes]);
  }
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(options.targetPort, 0);
  socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrHeader, portBuf]));

  const replyHead = await reader.readExact(4);
  if (replyHead[0] !== 0x05 || replyHead[1] !== 0x00) {
    reader.finish();
    socket.destroy();
    throw new ProxyTunnelError('network-error', `SOCKS5 CONNECT failed with status ${replyHead[1]}.`);
  }
  const atyp = replyHead[3]!;
  if (atyp === 0x01) {
    await reader.readExact(6);
  } else if (atyp === 0x04) {
    await reader.readExact(18);
  } else if (atyp === 0x03) {
    const lenBuf = await reader.readExact(1);
    await reader.readExact(lenBuf[0]! + 2);
  } else {
    reader.finish();
    socket.destroy();
    throw new ProxyTunnelError('network-error', `Unexpected SOCKS5 ATYP ${atyp}.`);
  }
  reader.finish();
  return socket;
}

/** Establishes a connected raw socket through HTTP, HTTPS, or SOCKS5 proxy. */
export async function openProxyTunnel(options: TunnelOptions): Promise<net.Socket> {
  const socket = await connectSocketToProxy(options);
  if (options.proxy.kind === 'socks5') {
    return openSocks5Tunnel(socket, options);
  }
  return openHttpConnectTunnel(socket, options);
}

/**
 * Node `http`/`https` Agent backed by `openProxyTunnel` for a single resolved proxy endpoint.
 * Preserves TLS options (`rejectUnauthorized`, `servername`) on HTTPS targets.
 */
export function createProxyTunnelAgent(input: {
  protocol: 'http:' | 'https:';
  proxy: Exclude<ResolvedProxyEndpoint, { kind: 'direct' }>;
  timeoutMs?: number;
}): http.Agent | https.Agent {
  const AgentCtor = input.protocol === 'https:' ? https.Agent : http.Agent;
  const agent = new AgentCtor({ keepAlive: false });
  const createConnection: NonNullable<http.Agent['createConnection']> = (
    options,
    callback?: (error: Error | null, stream: Duplex) => void,
  ) => {
    const rawOptions = options as http.ClientRequestArgs & {
      rejectUnauthorized?: boolean;
      servername?: string;
    };
    const targetHost = String(rawOptions.host || rawOptions.hostname || '');
    const targetPort = Number(rawOptions.port || (input.protocol === 'https:' ? 443 : 80));
    void openProxyTunnel({
      proxy: input.proxy,
      targetHost,
      targetPort,
      timeoutMs: input.timeoutMs,
    })
      .then((tunnelSocket) => {
        if (input.protocol !== 'https:') {
          callback?.(null, tunnelSocket);
          return;
        }
        const tlsSocket = tls.connect({
          socket: tunnelSocket,
          servername: rawOptions.servername ?? unbracketIpv6(targetHost),
          rejectUnauthorized: rawOptions.rejectUnauthorized ?? true,
        });
        callback?.(null, tlsSocket);
      })
      .catch((error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        if (callback) {
          callback(err, undefined as unknown as Duplex);
        }
      });
    return undefined;
  };
  agent.createConnection = createConnection;
  return agent;
}
