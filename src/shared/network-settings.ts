import { z } from 'zod';

export const PROXY_MODES = ['system', 'direct', 'custom'] as const;
export type ProxyMode = (typeof PROXY_MODES)[number];

export const PROXY_PROTOCOLS = ['http', 'https', 'socks5'] as const;
export type ProxyProtocol = (typeof PROXY_PROTOCOLS)[number];

export const DEFAULT_PROXY_TEST_URL = 'https://www.github.com';

export const DEFAULT_PROXY_BYPASS_LIST: readonly string[] = [
  'localhost',
  '127.0.0.1',
  '::1',
  '<local>',
  '10.*',
  '172.16.*',
  '192.168.*',
];

export const MAX_TRUSTED_DOMAINS = 500;
export const MAX_PROXY_BYPASS_ENTRIES = 128;

export const proxyModeSchema = z.enum(PROXY_MODES);
export const proxyProtocolSchema = z.enum(PROXY_PROTOCOLS);

export const networkProxySettingsSchema = z.strictObject({
  mode: proxyModeSchema,
  protocol: proxyProtocolSchema,
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535).nullable(),
  username: z.string().max(255),
  hasPassword: z.boolean(),
  bypassList: z.array(z.string().min(1).max(255)).max(MAX_PROXY_BYPASS_ENTRIES),
  bypassWebdavSync: z.boolean(),
});

export type NetworkProxySettings = z.infer<typeof networkProxySettingsSchema>;

export const networkWebSecuritySettingsSchema = z.strictObject({
  allowAnyWebpage: z.boolean(),
  trustedDomains: z.array(z.string().min(1).max(255)).max(MAX_TRUSTED_DOMAINS),
});

export type NetworkWebSecuritySettings = z.infer<typeof networkWebSecuritySettingsSchema>;

export const networkSettingsSnapshotSchema = z.strictObject({
  proxy: networkProxySettingsSchema,
  webSecurity: networkWebSecuritySettingsSchema,
  credentialStorageAvailable: z.boolean(),
});

export type NetworkSettingsSnapshot = z.infer<typeof networkSettingsSnapshotSchema>;

export const saveNetworkProxyInputSchema = z.strictObject({
  mode: proxyModeSchema,
  protocol: proxyProtocolSchema,
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535).nullable(),
  username: z.string().max(255).optional().default(''),
  password: z.string().max(1024).optional(),
  clearPassword: z.boolean().optional().default(false),
  bypassList: z.array(z.string().min(1).max(255)).max(MAX_PROXY_BYPASS_ENTRIES).optional(),
  bypassWebdavSync: z.boolean().optional().default(false),
});

export type SaveNetworkProxyInput = z.infer<typeof saveNetworkProxyInputSchema>;

export const testNetworkProxyInputSchema = z.strictObject({
  testUrl: z.string().max(2048).optional(),
  proxy: saveNetworkProxyInputSchema.optional(),
});

export type TestNetworkProxyInput = z.infer<typeof testNetworkProxyInputSchema>;

export const networkSettingsMutationResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    snapshot: networkSettingsSnapshotSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'unauthorized-sender',
      'invalid-proxy-host',
      'invalid-proxy-port',
      'credential-storage-unavailable',
      'invalid-domain',
      'trusted-domain-limit',
      'save-failed',
    ]),
    snapshot: networkSettingsSnapshotSchema.optional(),
  }),
]);

export type NetworkSettingsMutationResult = z.infer<typeof networkSettingsMutationResultSchema>;

export const networkProxyTestResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    latencyMs: z.number().int().nonnegative(),
    statusCode: z.number().int().min(100).max(599),
    resolvedProxySummary: z.string().max(255),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum([
      'unauthorized-sender',
      'invalid-test-url',
      'invalid-proxy-host',
      'invalid-proxy-port',
      'proxy-auth-failed',
      'proxy-unreachable',
      'timeout',
      'network-error',
    ]),
    message: z.string().max(500).optional(),
    resolvedProxySummary: z.string().max(255).optional(),
  }),
]);

export type NetworkProxyTestResult = z.infer<typeof networkProxyTestResultSchema>;

export interface NetworkProxyRuntimeConfig {
  mode: ProxyMode;
  protocol: ProxyProtocol;
  host: string;
  port: number | null;
  username: string;
  password: string;
  bypassList: string[];
  bypassWebdavSync: boolean;
}

export type ResolvedProxyEndpoint =
  | { kind: 'direct' }
  | {
      kind: ProxyProtocol;
      host: string;
      port: number;
      username?: string;
      password?: string;
    };

export const DEFAULT_NETWORK_PROXY_SETTINGS: NetworkProxySettings = {
  mode: 'system',
  protocol: 'http',
  host: '',
  port: null,
  username: '',
  hasPassword: false,
  bypassList: [...DEFAULT_PROXY_BYPASS_LIST],
  bypassWebdavSync: false,
};

export const DEFAULT_NETWORK_WEB_SECURITY_SETTINGS: NetworkWebSecuritySettings = {
  allowAnyWebpage: false,
  trustedDomains: [],
};

export const DEFAULT_NETWORK_SETTINGS_SNAPSHOT: NetworkSettingsSnapshot = {
  proxy: DEFAULT_NETWORK_PROXY_SETTINGS,
  webSecurity: DEFAULT_NETWORK_WEB_SECURITY_SETTINGS,
  credentialStorageAvailable: true,
};

export const DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG: NetworkProxyRuntimeConfig = {
  mode: 'system',
  protocol: 'http',
  host: '',
  port: null,
  username: '',
  password: '',
  bypassList: [...DEFAULT_PROXY_BYPASS_LIST],
  bypassWebdavSync: false,
};

function hasControlOrWhitespaceOrAt(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code === 127) return true;
  }
  return value.includes('@');
}

/** Strips accidental schemes/trailing slashes and validates a proxy hostname or IP. */
export function normalizeProxyHost(raw: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed) return '';
  trimmed = trimmed.replace(/^(?:https?|socks5h?|socks):\/\//iu, '');
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex >= 0) trimmed = trimmed.slice(0, slashIndex);
  if (hasControlOrWhitespaceOrAt(trimmed)) return null;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1);
    return /^[0-9a-fA-F:]+$/u.test(inner) ? trimmed : null;
  }
  // Reject host:port combined strings here because port has its own validated field.
  if (trimmed.includes(':')) return null;
  if (!/^[A-Za-z0-9.-]+$/u.test(trimmed) || trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return null;
  }
  return trimmed;
}

export function parseProxyBypassText(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/u)) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.length > 255) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_PROXY_BYPASS_ENTRIES) break;
  }
  return out;
}

export function formatProxyBypassText(entries: readonly string[]): string {
  return entries.join(', ');
}

function unbracketIpv6(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1).toLowerCase()
    : hostname.toLowerCase();
}

function isLoopbackOrPrivateHost(hostname: string): boolean {
  const normalized = unbracketIpv6(hostname);
  if (
    normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '::1'
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
    || normalized.startsWith('fe80:')
  ) {
    return true;
  }
  if (!normalized.includes('.')) {
    // Single-label intranet hostnames match Chromium <local>.
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(normalized);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function matchWildcardHost(hostname: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/gu, '\\$&')
    .replace(/\*/gu, '.*');
  return new RegExp(`^${escaped}$`, 'iu').test(hostname);
}

/** Evaluates whether a target URL should bypass any configured proxy. */
export function isUrlBypassed(targetUrl: string, bypassList: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  const hostname = unbracketIpv6(parsed.hostname);
  const port = parsed.port;
  if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') {
    return true;
  }

  for (const rawRule of bypassList) {
    const rule = rawRule.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '<local>') {
      if (isLoopbackOrPrivateHost(hostname)) return true;
      continue;
    }
    // Strip optional scheme prefix from rule if user entered e.g. http://intranet
    const cleaned = rule.replace(/^[a-z]+:\/\//iu, '');
    const ruleHostPort = cleaned.split('/')[0] ?? '';
    let ruleHost: string;
    let rulePort = '';
    if (!ruleHostPort.startsWith('[') && ruleHostPort.includes(':')) {
      const idx = ruleHostPort.lastIndexOf(':');
      ruleHost = ruleHostPort.slice(0, idx);
      rulePort = ruleHostPort.slice(idx + 1);
    } else {
      ruleHost = unbracketIpv6(ruleHostPort);
    }
    if (rulePort && port && rulePort !== port) continue;
    if (!ruleHost) continue;

    if (ruleHost.includes('*')) {
      if (matchWildcardHost(hostname, ruleHost)) return true;
      continue;
    }
    if (ruleHost.startsWith('.')) {
      if (hostname.endsWith(ruleHost) || hostname === ruleHost.slice(1)) return true;
      continue;
    }
    if (hostname === ruleHost || hostname.endsWith(`.${ruleHost}`)) {
      return true;
    }
  }
  return false;
}

const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp',
  'com.tw', 'org.tw', 'net.tw', 'com.hk', 'org.hk',
  'com.au', 'net.au', 'org.au',
  'co.kr', 'or.kr', 'co.nz', 'com.br', 'com.sg',
]);

/**
 * Reduces a URL or subdomain host (e.g. `space.bilibili.com`, `www.youtube.com`)
 * to its registrable root domain (`bilibili.com`, `youtube.com`) for trust rules.
 */
export function toTrustedRootDomain(raw: string): string | null {
  const normalized = normalizeTrustedDomain(raw);
  if (!normalized) return null;
  if (normalized.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(normalized)) {
    return normalized;
  }
  const labels = normalized.split('.').filter(Boolean);
  if (labels.length <= 2) return normalized;
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

export function normalizeTrustedDomain(raw: string): string | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      trimmed = url.hostname;
    } catch {
      return null;
    }
  } else {
    const slashIdx = trimmed.indexOf('/');
    if (slashIdx >= 0) trimmed = trimmed.slice(0, slashIdx);
    const colonIdx = trimmed.lastIndexOf(':');
    if (colonIdx > 0 && !trimmed.startsWith('[')) {
      const suffix = trimmed.slice(colonIdx + 1);
      if (!/^\d{1,5}$/u.test(suffix)) return null;
      const port = Number(suffix);
      if (port < 1 || port > 65535) return null;
      trimmed = trimmed.slice(0, colonIdx);
    }
  }
  const normalized = unbracketIpv6(trimmed).replace(/^\.+|\.+$/gu, '');
  if (!normalized || normalized.length > 255 || hasControlOrWhitespaceOrAt(normalized) || normalized.includes('*') || normalized.includes('?')) {
    return null;
  }
  if (!/^[a-z0-9.-]+$/u.test(normalized) && !/^[0-9a-f:]+$/u.test(normalized)) {
    return null;
  }
  return normalized;
}

export type WebpageTrustDecision =
  | { allowed: true; reason: 'trusted' | 'allow-any'; domain: string }
  | { allowed: false; reason: 'prompt-required'; domain: string }
  | { allowed: false; reason: 'invalid-url' | 'unsupported-scheme' };

/** Checks whether an online webpage URL can load automatically under security policy. */
export function evaluateWebpageTrust(
  rawUrl: string,
  security: Pick<NetworkWebSecuritySettings, 'allowAnyWebpage' | 'trustedDomains'>,
): WebpageTrustDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, reason: 'invalid-url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'unsupported-scheme' };
  }
  const domain = unbracketIpv6(parsed.hostname);
  if (!domain) return { allowed: false, reason: 'invalid-url' };
  if (security.allowAnyWebpage) {
    return { allowed: true, reason: 'allow-any', domain };
  }
  const matched = security.trustedDomains.some((trusted) => {
    const normalized = trusted.trim().toLowerCase();
    return normalized.length > 0 && (domain === normalized || domain.endsWith(`.${normalized}`));
  });
  return matched
    ? { allowed: true, reason: 'trusted', domain }
    : { allowed: false, reason: 'prompt-required', domain };
}

export function buildElectronProxyConfig(
  proxy: Pick<NetworkProxySettings, 'mode' | 'protocol' | 'host' | 'port' | 'bypassList'>,
): { mode: 'direct' | 'system' | 'fixed_servers'; proxyRules?: string; proxyBypassRules?: string } {
  if (proxy.mode === 'direct') {
    return { mode: 'direct' };
  }
  if (proxy.mode === 'custom' && proxy.host.trim().length > 0 && proxy.port !== null) {
    const scheme = proxy.protocol === 'socks5'
      ? 'socks5'
      : proxy.protocol === 'https'
        ? 'https'
        : 'http';
    const proxyRules = `${scheme}://${proxy.host.trim()}:${proxy.port}`;
    const bypass = [...new Set(['localhost', '127.0.0.1', '::1', '<local>', ...proxy.bypassList])];
    return {
      mode: 'fixed_servers',
      proxyRules,
      proxyBypassRules: bypass.join(','),
    };
  }
  return { mode: 'system' };
}

export function parseChromiumResolveProxyResult(raw: string): ResolvedProxyEndpoint {
  const candidates = raw.split(';').map((item) => item.trim()).filter(Boolean);
  for (const entry of candidates) {
    if (/^DIRECT$/iu.test(entry)) return { kind: 'direct' };
    const match = /^(PROXY|HTTP|HTTPS|SOCKS5|SOCKS4|SOCKS)\s+(.+)$/iu.exec(entry);
    if (!match) continue;
    const token = match[1]!.toUpperCase();
    const target = match[2]!.trim();
    const bracketed = /^\[([^\]]+)\]:(\d+)$/u.exec(target);
    let host: string;
    let portText: string;
    if (bracketed) {
      host = `[${bracketed[1]!}]`;
      portText = bracketed[2]!;
    } else {
      const colonIdx = target.lastIndexOf(':');
      if (colonIdx <= 0) continue;
      host = target.slice(0, colonIdx);
      portText = target.slice(colonIdx + 1);
    }
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (token === 'SOCKS5' || token === 'SOCKS' || token === 'SOCKS4') {
      return { kind: 'socks5', host, port };
    }
    if (token === 'HTTPS') {
      return { kind: 'https', host, port };
    }
    return { kind: 'http', host, port };
  }
  return { kind: 'direct' };
}

export function validateNetworkTestUrl(raw?: string): string | null {
  const value = raw?.trim() || DEFAULT_PROXY_TEST_URL;
  const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(value) ? value : `https://${value}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function redactProxySecrets(text: string): string {
  return text.replace(
    /((?:https?|socks5h?|socks):\/\/)([^:@\s/]+):([^@\s/]+)@/giu,
    '$1$2:[REDACTED]@',
  );
}

export function formatResolvedProxySummary(endpoint: ResolvedProxyEndpoint): string {
  if (endpoint.kind === 'direct') return 'DIRECT';
  return `${endpoint.kind.toUpperCase()} ${endpoint.host}:${endpoint.port}`;
}

export function buildCustomProxyEndpoint(
  config: Pick<NetworkProxyRuntimeConfig, 'mode' | 'protocol' | 'host' | 'port' | 'username' | 'password'>,
): ResolvedProxyEndpoint {
  if (config.mode !== 'custom' || !config.host.trim() || config.port === null) {
    return { kind: 'direct' };
  }
  return {
    kind: config.protocol,
    host: config.host.trim(),
    port: config.port,
    ...(config.username.trim() ? { username: config.username.trim() } : {}),
    ...(config.password ? { password: config.password } : {}),
  };
}

export interface SerpentNetworkApi {
  get(): Promise<NetworkSettingsSnapshot>;
  saveProxy(input: SaveNetworkProxyInput): Promise<NetworkSettingsMutationResult>;
  testProxy(input?: TestNetworkProxyInput): Promise<NetworkProxyTestResult>;
  setAllowAnyWebpage(allowAnyWebpage: boolean): Promise<NetworkSettingsMutationResult>;
  addTrustedDomain(domain: string): Promise<NetworkSettingsMutationResult>;
  removeTrustedDomain(domain: string): Promise<NetworkSettingsMutationResult>;
  readClipboardOnlineLink?(): Promise<{ url: string; title?: string } | null>;
  resolveOnlineLinkPreview?(url: string): Promise<{
    url: string;
    title?: string;
    kind?: 'webpage' | 'video';
  } | null>;
  resolveEmbedFrameUrl?(embedUrl: string): Promise<string | null>;
}
