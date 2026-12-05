import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  NetworkSettingsStore,
  type NetworkCredentialCipher,
} from '../../src/main/network-settings-store';
import { NetworkService } from '../../src/main/network-service';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempSettingsPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'serpent-net-'));
  tempDirs.push(dir);
  return path.join(dir, 'network-settings.json');
}

function createFakeCipher(available = true): NetworkCredentialCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plaintext) => Buffer.from(`enc:${plaintext}`, 'utf8'),
    decryptString: (ciphertext) => {
      const text = ciphertext.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('corrupt ciphertext');
      return text.slice(4);
    },
  };
}

describe('NetworkSettingsStore & NetworkService', () => {
  it('persists proxy settings with encrypted password and preserves password when omitted', () => {
    const filePath = createTempSettingsPath();
    const store = new NetworkSettingsStore(filePath, createFakeCipher(true));

    const saved = store.saveProxy({
      mode: 'custom',
      protocol: 'socks5',
      host: 'http://127.0.0.1/',
      port: 1080,
      username: 'user1',
      password: 'top-secret-password',
      clearPassword: false,
      bypassList: ['localhost', '192.168.*'],
      bypassWebdavSync: true,
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.snapshot.proxy.host).toBe('127.0.0.1');
      expect(saved.snapshot.proxy.hasPassword).toBe(true);
      expect(saved.snapshot.proxy.bypassWebdavSync).toBe(true);
    }

    // Re-open store from disk, save host/port without password -> password stays intact.
    const reopened = new NetworkSettingsStore(filePath, createFakeCipher(true));
    expect(reopened.getRuntimeProxyConfig().password).toBe('top-secret-password');

    const updated = reopened.saveProxy({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: 'user1',
      clearPassword: false,
      bypassWebdavSync: false,
    });
    expect(updated.ok).toBe(true);
    expect(reopened.getRuntimeProxyConfig().password).toBe('top-secret-password');

    // Explicit clearPassword wipes it.
    reopened.saveProxy({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: 'user1',
      clearPassword: true,
      bypassWebdavSync: false,
    });
    expect(reopened.getSnapshot().proxy.hasPassword).toBe(false);
    expect(reopened.getRuntimeProxyConfig().password).toBe('');
  });

  it('refuses plaintext password persistence when safeStorage is unavailable and recovers corrupt files', () => {
    const filePath = createTempSettingsPath();
    writeFileSync(filePath, '{not valid json', 'utf8');
    const store = new NetworkSettingsStore(filePath, createFakeCipher(false));
    expect(store.getSnapshot().proxy.mode).toBe('system');

    const failed = store.saveProxy({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: 'u',
      password: 'p',
      clearPassword: false,
      bypassWebdavSync: false,
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.code).toBe('credential-storage-unavailable');
    }
  });

  it('keeps a copy of a corrupt file and recovers the valid fields of an out-of-date one', () => {
    const corruptPath = createTempSettingsPath();
    writeFileSync(corruptPath, '{not valid json', 'utf8');
    new NetworkSettingsStore(corruptPath, createFakeCipher(true));
    const corruptDir = path.dirname(corruptPath);
    const corruptCopies = readdirSync(corruptDir).filter((name) => name.includes('.unreadable-'));
    expect(corruptCopies).toHaveLength(1);
    expect(readFileSync(path.join(corruptDir, corruptCopies[0]!), 'utf8')).toBe('{not valid json');

    // A file with an unknown field, a bad port and one bad domain used to reset
    // everything; now only the broken pieces fall back.
    const stalePath = createTempSettingsPath();
    const stale = {
      version: 2,
      newerField: true,
      proxy: {
        mode: 'custom',
        protocol: 'socks5',
        host: '10.0.0.5',
        port: 99999,
        username: 'kept-user',
        passwordEncryptedBase64: Buffer.from('enc:pw', 'utf8').toString('base64'),
        bypassList: ['localhost', '', 'intranet.local'],
        bypassWebdavSync: true,
        futureProxyField: 1,
      },
      webSecurity: {
        allowAnyWebpage: true,
        trustedDomains: ['example.com', '', 'docs.example.org'],
      },
    };
    writeFileSync(stalePath, JSON.stringify(stale), 'utf8');
    const store = new NetworkSettingsStore(stalePath, createFakeCipher(true));
    const snapshot = store.getSnapshot();

    expect(snapshot.proxy).toMatchObject({
      mode: 'custom',
      protocol: 'socks5',
      host: '10.0.0.5',
      username: 'kept-user',
      hasPassword: true,
      bypassWebdavSync: true,
    });
    expect(snapshot.proxy.port).toBeNull();
    expect(snapshot.proxy.bypassList).toEqual(['localhost', 'intranet.local']);
    expect(snapshot.webSecurity.allowAnyWebpage).toBe(true);
    expect(snapshot.webSecurity.trustedDomains).toEqual(['docs.example.org', 'example.com']);
    expect(store.getRuntimeProxyConfig().password).toBe('pw');

    const staleDir = path.dirname(stalePath);
    const staleCopies = readdirSync(staleDir).filter((name) => name.includes('.unreadable-'));
    expect(staleCopies).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(staleDir, staleCopies[0]!), 'utf8'))).toEqual(stale);
  });

  it('applies proxy to Chromium session, handles bounded login auth, and tests connections', async () => {
    const filePath = createTempSettingsPath();
    const store = new NetworkSettingsStore(filePath, createFakeCipher(true));
    const appliedConfigs: unknown[] = [];
    const notifiedRuntime: unknown[] = [];

    const service = new NetworkService({
      store,
      getSessions: () => [
        {
          setProxy: async (config) => {
            appliedConfigs.push(config);
          },
          resolveProxy: async () => 'PROXY 127.0.0.1:7890',
        },
      ],
      testFetchFactory: () => async () => new Response(null, { status: 200 }),
      onProxyChanged: (config) => notifiedRuntime.push(config),
    });

    const saveRes = await service.saveProxy({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: 'alice',
      password: 'pw',
      clearPassword: false,
      bypassWebdavSync: false,
    });
    expect(saveRes.ok).toBe(true);
    expect(appliedConfigs).toEqual([
      {
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: 'localhost,127.0.0.1,::1,<local>,10.*,172.16.*,192.168.*',
      },
    ]);
    expect(notifiedRuntime.length).toBe(1);

    // Non-proxy login is ignored; proxy login replies up to cap then cancels loop.
    const calls: Array<[string | undefined, string | undefined]> = [];
    expect(service.handleProxyLogin({ isProxy: false }, (u, p) => calls.push([u, p]))).toBe(false);
    expect(service.handleProxyLogin({ isProxy: true }, (u, p) => calls.push([u, p]))).toBe(true);
    expect(service.handleProxyLogin({ isProxy: true }, (u, p) => calls.push([u, p]))).toBe(true);
    expect(service.handleProxyLogin({ isProxy: true }, (u, p) => calls.push([u, p]))).toBe(true);
    expect(calls).toEqual([
      ['alice', 'pw'],
      ['alice', 'pw'],
      [undefined, undefined],
    ]);

    const testResult = await service.testProxyConnection({ testUrl: 'https://example.com' });
    expect(testResult).toMatchObject({
      ok: true,
      statusCode: 200,
      resolvedProxySummary: 'HTTP 127.0.0.1:7890',
    });

    const trustAdd = service.addTrustedDomain('https://ArtStation.com/user');
    expect(trustAdd.ok).toBe(true);
    if (trustAdd.ok) {
      expect(trustAdd.snapshot.webSecurity.trustedDomains).toEqual(['artstation.com']);
    }
    const allowAny = service.setAllowAnyWebpage(true);
    expect(allowAny.ok).toBe(true);
    if (allowAny.ok) {
      expect(allowAny.snapshot.webSecurity.allowAnyWebpage).toBe(true);
    }
  });
});
