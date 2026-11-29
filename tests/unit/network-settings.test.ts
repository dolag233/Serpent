import { describe, expect, it } from 'vitest';

import {
  buildElectronProxyConfig,
  DEFAULT_PROXY_BYPASS_LIST,
  evaluateWebpageTrust,
  isUrlBypassed,
  normalizeProxyHost,
  normalizeTrustedDomain,
  parseChromiumResolveProxyResult,
  parseProxyBypassText,
  redactProxySecrets,
  toTrustedRootDomain,
} from '../../src/shared/network-settings';

describe('network-settings shared rules', () => {
  it('normalizes proxy host inputs and rejects invalid host strings', () => {
    expect(normalizeProxyHost('  https://proxy.example.com/path  ')).toBe('proxy.example.com');
    expect(normalizeProxyHost('socks5://127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeProxyHost('[::1]')).toBe('[::1]');
    expect(normalizeProxyHost('')).toBe('');
    expect(normalizeProxyHost('127.0.0.1:7890')).toBeNull();
    expect(normalizeProxyHost('user@proxy.example.com')).toBeNull();
    expect(normalizeProxyHost('bad host')).toBeNull();
  });

  it('evaluates bypass rules for loopback, private LAN, domains, and wildcards', () => {
    expect(isUrlBypassed('http://127.0.0.1:19876/health', [])).toBe(true);
    expect(isUrlBypassed('http://localhost:5173', [])).toBe(true);
    expect(isUrlBypassed('http://192.168.1.50:5005/dav', DEFAULT_PROXY_BYPASS_LIST)).toBe(true);
    expect(isUrlBypassed('http://nas-box/dav', DEFAULT_PROXY_BYPASS_LIST)).toBe(true);
    expect(isUrlBypassed('https://www.artstation.com/artwork', DEFAULT_PROXY_BYPASS_LIST)).toBe(false);
    expect(isUrlBypassed('https://cdn.example.com/a.mp4', ['*.example.com'])).toBe(true);
    expect(parseProxyBypassText('localhost, 10.*\n*.local ; localhost')).toEqual([
      'localhost',
      '10.*',
      '*.local',
    ]);
  });

  it('builds Electron session proxy config and parses resolveProxy results', () => {
    expect(
      buildElectronProxyConfig({
        mode: 'direct',
        protocol: 'http',
        host: '127.0.0.1',
        port: 7890,
        bypassList: [],
      }),
    ).toEqual({ mode: 'direct' });

    expect(
      buildElectronProxyConfig({
        mode: 'custom',
        protocol: 'socks5',
        host: '127.0.0.1',
        port: 1080,
        bypassList: ['example.com'],
      }),
    ).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'socks5://127.0.0.1:1080',
      proxyBypassRules: 'localhost,127.0.0.1,::1,<local>,example.com',
    });

    expect(parseChromiumResolveProxyResult('DIRECT')).toEqual({ kind: 'direct' });
    expect(parseChromiumResolveProxyResult('PROXY 127.0.0.1:7890; DIRECT')).toEqual({
      kind: 'http',
      host: '127.0.0.1',
      port: 7890,
    });
    expect(parseChromiumResolveProxyResult('SOCKS5 [::1]:1080')).toEqual({
      kind: 'socks5',
      host: '[::1]',
      port: 1080,
    });
  });

  it('validates webpage trust decisions, schemes, and secret redaction', () => {
    expect(normalizeTrustedDomain('https://www.Bilibili.com/video/BV1xx')).toBe('www.bilibili.com');
    expect(toTrustedRootDomain('https://space.bilibili.com/19552499')).toBe('bilibili.com');
    expect(toTrustedRootDomain('player.bilibili.com')).toBe('bilibili.com');
    expect(toTrustedRootDomain('news.bbc.co.uk')).toBe('bbc.co.uk');
    expect(toTrustedRootDomain('192.168.1.10')).toBe('192.168.1.10');
    expect(normalizeTrustedDomain('javascript:alert(1)')).toBeNull();
    expect(normalizeTrustedDomain('*.example.com')).toBeNull();

    expect(
      evaluateWebpageTrust('https://www.bilibili.com/video/BV1', {
        allowAnyWebpage: false,
        trustedDomains: ['bilibili.com'],
      }),
    ).toEqual({ allowed: true, reason: 'trusted', domain: 'www.bilibili.com' });

    expect(
      evaluateWebpageTrust('https://unknown.example.org/page', {
        allowAnyWebpage: false,
        trustedDomains: ['bilibili.com'],
      }),
    ).toEqual({ allowed: false, reason: 'prompt-required', domain: 'unknown.example.org' });

    expect(
      evaluateWebpageTrust('https://unknown.example.org/page', {
        allowAnyWebpage: true,
        trustedDomains: [],
      }),
    ).toEqual({ allowed: true, reason: 'allow-any', domain: 'unknown.example.org' });

    expect(
      evaluateWebpageTrust('file:///etc/passwd', {
        allowAnyWebpage: true,
        trustedDomains: [],
      }),
    ).toEqual({ allowed: false, reason: 'unsupported-scheme' });

    expect(redactProxySecrets('connect http://alice:secret123@127.0.0.1:7890 failed')).toBe(
      'connect http://alice:[REDACTED]@127.0.0.1:7890 failed',
    );
  });
});
