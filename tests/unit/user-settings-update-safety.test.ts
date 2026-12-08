import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { McpPermissionPolicyStore } from '../../src/main/mcp-permission-policy-store';
import { McpSettingsStore } from '../../src/main/mcp-settings-store';
import {
  readShortcutBindings,
  writeShortcutBindings,
} from '../../src/main/shortcut-bindings-store';
import {
  readStartupPreferences,
  writeStartupPreferences,
} from '../../src/main/startup-preferences-store';
import { readUserJsonFile } from '../../src/main/unreadable-user-file';
import { DEFAULT_SHORTCUT_BINDINGS } from '../../src/shared/shortcut-bindings';
import { DEFAULT_STARTUP_PREFERENCES } from '../../src/shared/startup-preferences';

/**
 * An update must never cost the user their settings. Every Main-owned
 * settings file is read tolerantly, and anything it cannot understand is kept
 * as a copy before a default can replace it.
 */

const roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-settings-safety-'));
  roots.push(root);
  return root;
}

function copiesIn(root: string): string[] {
  return readdirSync(root).filter((entry) => entry.includes('.unreadable-'));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('readUserJsonFile', () => {
  it('tells missing, ok and unreadable apart, and only copies the unreadable one', () => {
    const root = makeRoot();
    const filename = path.join(root, 'servers.json');

    expect(readUserJsonFile(filename)).toEqual({ status: 'missing' });
    expect(copiesIn(root)).toHaveLength(0);

    writeFileSync(filename, '[{"id":"a"}]');
    expect(readUserJsonFile(filename)).toEqual({ status: 'ok', value: [{ id: 'a' }] });
    expect(copiesIn(root)).toHaveLength(0);

    writeFileSync(filename, '[{"id":"a"');
    expect(readUserJsonFile(filename)).toEqual({ status: 'unreadable' });
    expect(copiesIn(root)).toHaveLength(1);
    expect(readFileSync(path.join(root, copiesIn(root)[0]!), 'utf8')).toBe('[{"id":"a"');
  });
});

describe('shortcut bindings file', () => {
  it('keeps a copy when the document is from an unknown schema version, not when it is valid', () => {
    const root = makeRoot();
    const filename = path.join(root, 'shortcut-bindings.json');

    writeFileSync(filename, JSON.stringify({ version: 1, platforms: {} }));
    expect(readShortcutBindings(filename)).not.toBe(DEFAULT_SHORTCUT_BINDINGS);
    expect(copiesIn(root)).toHaveLength(0);

    writeFileSync(filename, JSON.stringify({ version: 99, platforms: { mac: { x: 1 } } }));
    expect(readShortcutBindings(filename)).toBe(DEFAULT_SHORTCUT_BINDINGS);
    expect(copiesIn(root)).toHaveLength(1);

    writeFileSync(filename, '{broken');
    expect(readShortcutBindings(filename)).toBe(DEFAULT_SHORTCUT_BINDINGS);
    expect(copiesIn(root)).toHaveLength(2);
  });

  it('writes the file atomically and reads it back', () => {
    const root = makeRoot();
    const filename = path.join(root, 'shortcut-bindings.json');
    writeShortcutBindings(filename, DEFAULT_SHORTCUT_BINDINGS);
    expect(readShortcutBindings(filename).version).toBe(DEFAULT_SHORTCUT_BINDINGS.version);
    expect(readdirSync(root)).toEqual(['shortcut-bindings.json']);
  });
});

describe('startup preferences file', () => {
  it('keeps a copy of a document it rejects, and reads a valid one untouched', () => {
    const root = makeRoot();
    const filename = path.join(root, 'startup-preferences.json');

    writeFileSync(filename, JSON.stringify({ version: 1, openAtLogin: true }));
    expect(readStartupPreferences(filename).openAtLogin).toBe(true);
    expect(copiesIn(root)).toHaveLength(0);

    writeFileSync(filename, JSON.stringify({ version: 2, openAtLogin: true }));
    expect(readStartupPreferences(filename)).toBe(DEFAULT_STARTUP_PREFERENCES);
    expect(copiesIn(root)).toHaveLength(1);
  });

  it('round-trips through the atomic writer', () => {
    const root = makeRoot();
    const filename = path.join(root, 'startup-preferences.json');
    writeStartupPreferences(filename, { ...DEFAULT_STARTUP_PREFERENCES, openAtLogin: true });
    expect(readStartupPreferences(filename).openAtLogin).toBe(true);
    expect(readdirSync(root)).toEqual(['startup-preferences.json']);
  });
});

describe('MCP settings files', () => {
  it('keeps the user choices when the file carries fields from another version', () => {
    const root = makeRoot();
    writeFileSync(
      path.join(root, 'mcp-settings.json'),
      JSON.stringify({
        version: 1,
        futureTopLevel: true,
        preferences: { enabled: true, autoStart: true, port: 4321, futureFlag: 'x' },
      }),
    );

    expect(new McpSettingsStore(root).preferences).toMatchObject({
      enabled: true,
      autoStart: true,
      port: 4321,
    });
    expect(copiesIn(root)).toHaveLength(0);
  });

  it('keeps a copy of a settings file it cannot parse', () => {
    const root = makeRoot();
    writeFileSync(path.join(root, 'mcp-settings.json'), '{"version":1,"preferences":');

    expect(new McpSettingsStore(root).preferences.enabled).toBe(false);
    expect(copiesIn(root)).toHaveLength(1);
  });

  it('keeps credential permissions when the policy file has extra fields', () => {
    const root = makeRoot();
    const credentialId = randomUUID();
    writeFileSync(
      path.join(root, 'mcp-permission-policies.json'),
      JSON.stringify({
        version: 2,
        futureTopLevel: 1,
        credentials: [{ credentialId, mode: 'full-access', futureField: 'x' }],
      }),
    );

    expect(new McpPermissionPolicyStore(root).getMode(credentialId)).toBe('full-access');
    expect(copiesIn(root)).toHaveLength(0);
  });

  it('keeps a copy of a policy file it rejects and falls back to the safe mode', () => {
    const root = makeRoot();
    const credentialId = randomUUID();
    writeFileSync(
      path.join(root, 'mcp-permission-policies.json'),
      JSON.stringify({ version: 7, credentials: [{ credentialId, mode: 'full-access' }] }),
    );

    expect(new McpPermissionPolicyStore(root).getMode(credentialId)).toBe('auto');
    expect(copiesIn(root)).toHaveLength(1);
  });
});
