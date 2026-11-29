import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { createProxiedFetch } from '../../src/shared/net/proxied-fetch';
import { createProxyTunnelAgent, ProxyTunnelError } from '../../src/shared/net/proxy-agent';
import { WebDAVDriver } from '../../src/worker/sync/webdav-driver';

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop()!;
    await close();
  }
});

async function startTargetHttpServer(): Promise<{ url: string; hitPaths: string[] }> {
  const hitPaths: string[] = [];
  const server = http.createServer((req, res) => {
    hitPaths.push(`${req.method ?? 'GET'} ${req.url ?? '/'}`);
    if (req.method === 'PROPFIND') {
      res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' });
      res.end(
        '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const activeSockets = new Set<net.Socket>();
  server.on('connection', (sock) => {
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  });
  closers.push(
    () => new Promise<void>((resolve) => {
      for (const sock of activeSockets) sock.destroy();
      server.close(() => resolve());
    }),
  );
  const address = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${address.port}`, hitPaths };
}

async function startHttpConnectProxy(expectedAuth?: {
  username: string;
  password: string;
}): Promise<{ host: string; port: number; connectCount: () => number }> {
  let connects = 0;
  const server = http.createServer((_req, res) => {
    res.writeHead(405).end();
  });
  server.on('connect', (req, clientSocket, head) => {
    connects += 1;
    if (expectedAuth) {
      const expected = `Basic ${Buffer.from(`${expectedAuth.username}:${expectedAuth.password}`).toString('base64')}`;
      if (req.headers['proxy-authorization'] !== expected) {
        clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        clientSocket.destroy();
        return;
      }
    }
    const [host, portStr] = (req.url ?? '').split(':');
    const upstream = net.connect(Number(portStr), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const activeSockets = new Set<net.Socket>();
  server.on('connection', (sock) => {
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  });
  closers.push(
    () => new Promise<void>((resolve) => {
      for (const sock of activeSockets) sock.destroy();
      server.close(() => resolve());
    }),
  );
  const address = server.address() as net.AddressInfo;
  return { host: '127.0.0.1', port: address.port, connectCount: () => connects };
}

async function startSocks5Proxy(expectedAuth?: {
  username: string;
  password: string;
}): Promise<{ host: string; port: number; connectCount: () => number }> {
  let connects = 0;
  const server = net.createServer((socket) => {
    let stage: 'greeting' | 'auth' | 'connect' | 'tunnel' = 'greeting';
    let buffer: Buffer = Buffer.alloc(0);

    const handleBuffer = () => {
      if (stage === 'tunnel') return;
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const methodCount = buffer[1]!;
        if (buffer.length < 2 + methodCount) return;
        const methods = buffer.subarray(2, 2 + methodCount);
        buffer = buffer.subarray(2 + methodCount);
        if (expectedAuth) {
          if (!methods.includes(0x02)) {
            socket.write(Buffer.from([0x05, 0xff]));
            socket.destroy();
            return;
          }
          socket.write(Buffer.from([0x05, 0x02]));
          stage = 'auth';
        } else {
          socket.write(Buffer.from([0x05, 0x00]));
          stage = 'connect';
        }
        handleBuffer();
        return;
      }
      if (stage === 'auth') {
        if (buffer.length < 2) return;
        const ulen = buffer[1]!;
        if (buffer.length < 3 + ulen) return;
        const plen = buffer[2 + ulen]!;
        if (buffer.length < 3 + ulen + plen) return;
        const username = buffer.subarray(2, 2 + ulen).toString('utf8');
        const password = buffer.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
        buffer = buffer.subarray(3 + ulen + plen);
        if (username !== expectedAuth?.username || password !== expectedAuth?.password) {
          socket.write(Buffer.from([0x01, 0x01]));
          socket.destroy();
          return;
        }
        socket.write(Buffer.from([0x01, 0x00]));
        stage = 'connect';
        handleBuffer();
        return;
      }
      if (stage === 'connect') {
        if (buffer.length < 5) return;
        const atyp = buffer[3]!;
        let targetHost: string;
        let offset: number;
        if (atyp === 0x01) {
          if (buffer.length < 10) return;
          targetHost = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          const hostLen = buffer[4]!;
          if (buffer.length < 5 + hostLen + 2) return;
          targetHost = buffer.subarray(5, 5 + hostLen).toString('utf8');
          offset = 5 + hostLen;
        } else {
          socket.destroy();
          return;
        }
        const targetPort = buffer.readUInt16BE(offset);
        const remainder = buffer.subarray(offset + 2);
        stage = 'tunnel';
        connects += 1;
        const upstream = net.connect(targetPort, targetHost, () => {
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (remainder.length > 0) upstream.write(remainder);
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
      }
    };

    socket.on('data', (chunk: Buffer | string) => {
      if (stage !== 'tunnel') {
        const chunkBuf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        buffer = Buffer.concat([buffer, chunkBuf]);
        handleBuffer();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const activeSockets = new Set<net.Socket>();
  server.on('connection', (sock) => {
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  });
  closers.push(
    () => new Promise<void>((resolve) => {
      for (const sock of activeSockets) sock.destroy();
      server.close(() => resolve());
    }),
  );
  const address = server.address() as net.AddressInfo;
  return { host: '127.0.0.1', port: address.port, connectCount: () => connects };
}

describe('proxy tunnel and proxiedFetch', () => {
  it('routes fetch requests through an authenticated HTTP CONNECT proxy', async () => {
    const target = await startTargetHttpServer();
    const proxy = await startHttpConnectProxy({ username: 'bob', password: 'pw' });
    const proxiedFetch = createProxiedFetch(() => ({
      kind: 'http',
      host: proxy.host,
      port: proxy.port,
      username: 'bob',
      password: 'pw',
    }));

    const response = await proxiedFetch(`${target.url}/hello?x=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, path: '/hello?x=1' });
    expect(proxy.connectCount()).toBe(1);
    expect(target.hitPaths).toEqual(['GET /hello?x=1']);
  });

  it('surfaces proxy-auth-failed when HTTP CONNECT proxy rejects credentials', async () => {
    const target = await startTargetHttpServer();
    const proxy = await startHttpConnectProxy({ username: 'bob', password: 'right' });
    const proxiedFetch = createProxiedFetch(() => ({
      kind: 'http',
      host: proxy.host,
      port: proxy.port,
      username: 'bob',
      password: 'wrong',
    }));

    await expect(proxiedFetch(`${target.url}/fail`)).rejects.toMatchObject({
      name: 'ProxyTunnelError',
      code: 'proxy-auth-failed',
    });
  });

  it('routes fetch requests through an authenticated SOCKS5 proxy', async () => {
    const target = await startTargetHttpServer();
    const socks = await startSocks5Proxy({ username: 'alice', password: 'secret' });
    const proxiedFetch = createProxiedFetch(() => ({
      kind: 'socks5',
      host: socks.host,
      port: socks.port,
      username: 'alice',
      password: 'secret',
    }));

    const response = await proxiedFetch(`${target.url}/via-socks`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, path: '/via-socks' });
    expect(socks.connectCount()).toBe(1);

    const badFetch = createProxiedFetch(() => ({
      kind: 'socks5',
      host: socks.host,
      port: socks.port,
      username: 'alice',
      password: 'bad',
    }));
    await expect(badFetch(`${target.url}/fail`)).rejects.toBeInstanceOf(ProxyTunnelError);
  });

  it('routes WebDAVDriver requests through proxy agent when resolved', async () => {
    const target = await startTargetHttpServer();
    const socks = await startSocks5Proxy();
    const driver = new WebDAVDriver({
      baseUrl: `${target.url}/`,
      allowInsecureTls: true,
      resolveAgent: async (url, timeoutMs) => {
        const protocol = new URL(url).protocol === 'https:' ? 'https:' : 'http:';
        return createProxyTunnelAgent({
          protocol,
          proxy: { kind: 'socks5', host: socks.host, port: socks.port },
          timeoutMs,
        });
      },
    });

    const entries = await driver.list('', '1');
    expect(entries.length).toBeGreaterThan(0);
    expect(socks.connectCount()).toBe(1);
    expect(target.hitPaths).toEqual(['PROPFIND /']);
  });
});
