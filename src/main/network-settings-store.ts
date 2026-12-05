import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import {
  DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG,
  DEFAULT_NETWORK_PROXY_SETTINGS,
  DEFAULT_NETWORK_WEB_SECURITY_SETTINGS,
  DEFAULT_PROXY_BYPASS_LIST,
  MAX_PROXY_BYPASS_ENTRIES,
  MAX_TRUSTED_DOMAINS,
  normalizeProxyHost,
  normalizeTrustedDomain,
  proxyModeSchema,
  proxyProtocolSchema,
  type NetworkProxyRuntimeConfig,
  type NetworkSettingsMutationResult,
  type NetworkSettingsSnapshot,
  type NetworkWebSecuritySettings,
  type SaveNetworkProxyInput,
} from '../shared/network-settings';
import { quarantineUnreadableUserFile } from './unreadable-user-file';

export const NETWORK_SETTINGS_FILE_NAME = 'network-settings.json';

const persistedNetworkSettingsSchema = z.strictObject({
  version: z.literal(1),
  proxy: z.strictObject({
    mode: proxyModeSchema,
    protocol: proxyProtocolSchema,
    host: z.string().max(255),
    port: z.number().int().min(1).max(65535).nullable(),
    username: z.string().max(255),
    passwordEncryptedBase64: z.string().max(4096).nullable(),
    bypassList: z.array(z.string().min(1).max(255)).max(MAX_PROXY_BYPASS_ENTRIES),
    bypassWebdavSync: z.boolean(),
  }),
  webSecurity: z.strictObject({
    allowAnyWebpage: z.boolean(),
    trustedDomains: z.array(z.string().min(1).max(255)).max(MAX_TRUSTED_DOMAINS),
  }),
});

type PersistedNetworkSettings = z.infer<typeof persistedNetworkSettingsSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validField<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fallback;
}

/**
 * Field-by-field recovery for a file the strict schema rejects: every field
 * that is still valid is kept, only the broken ones fall back to defaults.
 */
function recoverPersisted(raw: unknown): PersistedNetworkSettings {
  const fallback = defaultPersisted();
  const source = isRecord(raw) ? raw : {};
  const proxy = isRecord(source.proxy) ? source.proxy : {};
  const webSecurity = isRecord(source.webSecurity) ? source.webSecurity : {};
  const trustedDomainEntry = z.string().min(1).max(255);
  return {
    version: 1,
    proxy: {
      mode: validField(proxyModeSchema, proxy.mode, fallback.proxy.mode),
      protocol: validField(proxyProtocolSchema, proxy.protocol, fallback.proxy.protocol),
      host: validField(z.string().max(255), proxy.host, fallback.proxy.host),
      port: validField(
        z.number().int().min(1).max(65535).nullable(),
        proxy.port,
        fallback.proxy.port,
      ),
      username: validField(z.string().max(255), proxy.username, fallback.proxy.username),
      passwordEncryptedBase64: validField(
        z.string().max(4096).nullable(),
        proxy.passwordEncryptedBase64,
        null,
      ),
      bypassList: Array.isArray(proxy.bypassList)
        ? proxy.bypassList
            .filter((entry): entry is string => trustedDomainEntry.safeParse(entry).success)
            .slice(0, MAX_PROXY_BYPASS_ENTRIES)
        : fallback.proxy.bypassList,
      bypassWebdavSync: validField(
        z.boolean(),
        proxy.bypassWebdavSync,
        fallback.proxy.bypassWebdavSync,
      ),
    },
    webSecurity: {
      allowAnyWebpage: validField(
        z.boolean(),
        webSecurity.allowAnyWebpage,
        fallback.webSecurity.allowAnyWebpage,
      ),
      trustedDomains: Array.isArray(webSecurity.trustedDomains)
        ? webSecurity.trustedDomains
            .filter((entry): entry is string => trustedDomainEntry.safeParse(entry).success)
            .slice(0, MAX_TRUSTED_DOMAINS)
        : fallback.webSecurity.trustedDomains,
    },
  };
}

export interface NetworkCredentialCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
}

export function networkSettingsFilePath(userDataPath: string): string {
  return path.join(userDataPath, NETWORK_SETTINGS_FILE_NAME);
}

function defaultPersisted(): PersistedNetworkSettings {
  return {
    version: 1,
    proxy: {
      mode: DEFAULT_NETWORK_PROXY_SETTINGS.mode,
      protocol: DEFAULT_NETWORK_PROXY_SETTINGS.protocol,
      host: DEFAULT_NETWORK_PROXY_SETTINGS.host,
      port: DEFAULT_NETWORK_PROXY_SETTINGS.port,
      username: DEFAULT_NETWORK_PROXY_SETTINGS.username,
      passwordEncryptedBase64: null,
      bypassList: [...DEFAULT_PROXY_BYPASS_LIST],
      bypassWebdavSync: DEFAULT_NETWORK_PROXY_SETTINGS.bypassWebdavSync,
    },
    webSecurity: {
      allowAnyWebpage: DEFAULT_NETWORK_WEB_SECURITY_SETTINGS.allowAnyWebpage,
      trustedDomains: [],
    },
  };
}

function writeAtomicJson(filePath: string, payload: PersistedNetworkSettings): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flush: true,
  });
  renameSync(tempPath, filePath);
}

export class NetworkSettingsStore {
  readonly #filePath: string;
  readonly #cipher: NetworkCredentialCipher;
  #state: PersistedNetworkSettings;

  constructor(filePath: string, cipher: NetworkCredentialCipher) {
    this.#filePath = filePath;
    this.#cipher = cipher;
    this.#state = this.#load();
  }

  #load(): PersistedNetworkSettings {
    if (!existsSync(this.#filePath)) return defaultPersisted();
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.#filePath, 'utf8'));
    } catch {
      quarantineUnreadableUserFile(this.#filePath);
      return defaultPersisted();
    }
    const strict = persistedNetworkSettingsSchema.safeParse(raw);
    let parsed: PersistedNetworkSettings;
    if (strict.success) {
      parsed = strict.data;
    } else {
      // Another Serpent version wrote fields this one does not know, or this
      // version tightened a rule. Keep a copy, then recover everything that is
      // still valid instead of resetting the user's proxy and trusted domains.
      quarantineUnreadableUserFile(this.#filePath);
      parsed = recoverPersisted(raw);
    }
    return {
      version: 1,
      proxy: {
        ...parsed.proxy,
        bypassList: parsed.proxy.bypassList.length > 0
          ? [...parsed.proxy.bypassList]
          : [],
      },
      webSecurity: {
        allowAnyWebpage: parsed.webSecurity.allowAnyWebpage,
        trustedDomains: [...new Set(
          parsed.webSecurity.trustedDomains
            .map((domain) => normalizeTrustedDomain(domain))
            .filter((domain): domain is string => domain !== null),
        )].sort(),
      },
    };
  }

  getSnapshot(): NetworkSettingsSnapshot {
    return {
      proxy: {
        mode: this.#state.proxy.mode,
        protocol: this.#state.proxy.protocol,
        host: this.#state.proxy.host,
        port: this.#state.proxy.port,
        username: this.#state.proxy.username,
        hasPassword: this.#state.proxy.passwordEncryptedBase64 !== null,
        bypassList: [...this.#state.proxy.bypassList],
        bypassWebdavSync: this.#state.proxy.bypassWebdavSync,
      },
      webSecurity: {
        allowAnyWebpage: this.#state.webSecurity.allowAnyWebpage,
        trustedDomains: [...this.#state.webSecurity.trustedDomains],
      },
      credentialStorageAvailable: this.#cipher.isEncryptionAvailable(),
    };
  }

  getRuntimeProxyConfig(): NetworkProxyRuntimeConfig {
    let password = '';
    if (this.#state.proxy.passwordEncryptedBase64 && this.#cipher.isEncryptionAvailable()) {
      try {
        password = this.#cipher.decryptString(
          Buffer.from(this.#state.proxy.passwordEncryptedBase64, 'base64'),
        );
      } catch {
        password = '';
      }
    }
    return {
      mode: this.#state.proxy.mode,
      protocol: this.#state.proxy.protocol,
      host: this.#state.proxy.host,
      port: this.#state.proxy.port,
      username: this.#state.proxy.username,
      password,
      bypassList: [...this.#state.proxy.bypassList],
      bypassWebdavSync: this.#state.proxy.bypassWebdavSync,
    };
  }

  getWebSecuritySettings(): NetworkWebSecuritySettings {
    return {
      allowAnyWebpage: this.#state.webSecurity.allowAnyWebpage,
      trustedDomains: [...this.#state.webSecurity.trustedDomains],
    };
  }

  resolveDraftProxyConfig(draft: SaveNetworkProxyInput): {
    ok: true;
    runtime: NetworkProxyRuntimeConfig;
    nextEncryptedBase64: string | null;
  } | {
    ok: false;
    code: 'invalid-proxy-host' | 'invalid-proxy-port' | 'credential-storage-unavailable';
  } {
    const normalizedHost = normalizeProxyHost(draft.host);
    if (normalizedHost === null) {
      return { ok: false, code: 'invalid-proxy-host' };
    }
    if (draft.mode === 'custom') {
      if (!normalizedHost) {
        return { ok: false, code: 'invalid-proxy-host' };
      }
      if (draft.port === null || !Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) {
        return { ok: false, code: 'invalid-proxy-port' };
      }
    }

    let nextEncryptedBase64 = this.#state.proxy.passwordEncryptedBase64;
    let password = this.getRuntimeProxyConfig().password;

    if (draft.clearPassword) {
      nextEncryptedBase64 = null;
      password = '';
    } else if (draft.password !== undefined) {
      if (draft.password.length > 0) {
        if (!this.#cipher.isEncryptionAvailable()) {
          return { ok: false, code: 'credential-storage-unavailable' };
        }
        nextEncryptedBase64 = this.#cipher.encryptString(draft.password).toString('base64');
        password = draft.password;
      }
    }

    const bypassList = draft.bypassList !== undefined
      ? [...new Set(draft.bypassList.map((entry) => entry.trim()).filter(Boolean))]
      : [...this.#state.proxy.bypassList];

    return {
      ok: true,
      nextEncryptedBase64,
      runtime: {
        ...DEFAULT_NETWORK_PROXY_RUNTIME_CONFIG,
        mode: draft.mode,
        protocol: draft.protocol,
        host: normalizedHost,
        port: draft.port,
        username: (draft.username ?? '').trim(),
        password,
        bypassList,
        bypassWebdavSync: draft.bypassWebdavSync ?? false,
      },
    };
  }

  saveProxy(input: SaveNetworkProxyInput): NetworkSettingsMutationResult {
    const resolved = this.resolveDraftProxyConfig(input);
    if (!resolved.ok) {
      return {
        ok: false,
        code: resolved.code,
        snapshot: this.getSnapshot(),
      };
    }

    const nextState: PersistedNetworkSettings = {
      ...this.#state,
      proxy: {
        mode: resolved.runtime.mode,
        protocol: resolved.runtime.protocol,
        host: resolved.runtime.host,
        port: resolved.runtime.port,
        username: resolved.runtime.username,
        passwordEncryptedBase64: resolved.nextEncryptedBase64,
        bypassList: resolved.runtime.bypassList,
        bypassWebdavSync: resolved.runtime.bypassWebdavSync,
      },
    };

    try {
      writeAtomicJson(this.#filePath, nextState);
      this.#state = nextState;
      return { ok: true, snapshot: this.getSnapshot() };
    } catch {
      return { ok: false, code: 'save-failed', snapshot: this.getSnapshot() };
    }
  }

  setAllowAnyWebpage(allowAnyWebpage: boolean): NetworkSettingsMutationResult {
    const nextState: PersistedNetworkSettings = {
      ...this.#state,
      webSecurity: {
        ...this.#state.webSecurity,
        allowAnyWebpage,
      },
    };
    try {
      writeAtomicJson(this.#filePath, nextState);
      this.#state = nextState;
      return { ok: true, snapshot: this.getSnapshot() };
    } catch {
      return { ok: false, code: 'save-failed', snapshot: this.getSnapshot() };
    }
  }

  addTrustedDomain(rawDomain: string): NetworkSettingsMutationResult {
    const domain = normalizeTrustedDomain(rawDomain);
    if (!domain) {
      return { ok: false, code: 'invalid-domain', snapshot: this.getSnapshot() };
    }
    const current = this.#state.webSecurity.trustedDomains;
    if (current.includes(domain)) {
      return { ok: true, snapshot: this.getSnapshot() };
    }
    if (current.length >= MAX_TRUSTED_DOMAINS) {
      return { ok: false, code: 'trusted-domain-limit', snapshot: this.getSnapshot() };
    }
    const nextState: PersistedNetworkSettings = {
      ...this.#state,
      webSecurity: {
        ...this.#state.webSecurity,
        trustedDomains: [...current, domain].sort(),
      },
    };
    try {
      writeAtomicJson(this.#filePath, nextState);
      this.#state = nextState;
      return { ok: true, snapshot: this.getSnapshot() };
    } catch {
      return { ok: false, code: 'save-failed', snapshot: this.getSnapshot() };
    }
  }

  removeTrustedDomain(rawDomain: string): NetworkSettingsMutationResult {
    const domain = normalizeTrustedDomain(rawDomain) ?? rawDomain.trim().toLowerCase();
    const filtered = this.#state.webSecurity.trustedDomains.filter((item) => item !== domain);
    const nextState: PersistedNetworkSettings = {
      ...this.#state,
      webSecurity: {
        ...this.#state.webSecurity,
        trustedDomains: filtered,
      },
    };
    try {
      writeAtomicJson(this.#filePath, nextState);
      this.#state = nextState;
      return { ok: true, snapshot: this.getSnapshot() };
    } catch {
      return { ok: false, code: 'save-failed', snapshot: this.getSnapshot() };
    }
  }
}
