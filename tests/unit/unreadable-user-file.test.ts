import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  UNREADABLE_COPY_KEEP,
  UNREADABLE_COPY_MARKER,
  quarantineUnreadableUserFile,
} from '../../src/main/unreadable-user-file';

const roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-unreadable-'));
  roots.push(root);
  return root;
}

function copiesIn(root: string): string[] {
  return readdirSync(root).filter((entry) => entry.includes(UNREADABLE_COPY_MARKER));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('quarantineUnreadableUserFile', () => {
  it('keeps a copy and leaves the original untouched', () => {
    const root = makeRoot();
    const filename = path.join(root, 'settings.json');
    writeFileSync(filename, '{"version":99,"mystery":true}');

    const result = quarantineUnreadableUserFile(filename);

    expect(result?.created).toBe(true);
    expect(readFileSync(filename, 'utf8')).toBe('{"version":99,"mystery":true}');
    expect(readFileSync(result!.path, 'utf8')).toBe('{"version":99,"mystery":true}');
  });

  it('is idempotent for identical content', () => {
    const root = makeRoot();
    const filename = path.join(root, 'settings.json');
    writeFileSync(filename, 'not json');

    const first = quarantineUnreadableUserFile(filename);
    const second = quarantineUnreadableUserFile(filename);

    expect(first?.created).toBe(true);
    expect(second).toEqual({ path: first!.path, created: false });
    expect(copiesIn(root)).toHaveLength(1);
  });

  it('keeps only the newest few distinct copies', () => {
    const root = makeRoot();
    const filename = path.join(root, 'settings.json');
    for (let index = 0; index < UNREADABLE_COPY_KEEP + 2; index += 1) {
      // Different lengths: the handled-state memo keys on size + mtime.
      writeFileSync(filename, `broken-${index}-${'x'.repeat(index)}`);
      const result = quarantineUnreadableUserFile(filename);
      const stamp = new Date(2026, 0, 1 + index);
      utimesSync(result!.path, stamp, stamp);
    }

    const remaining = copiesIn(root);
    expect(remaining).toHaveLength(UNREADABLE_COPY_KEEP);
    const contents = remaining.map((entry) => readFileSync(path.join(root, entry), 'utf8'));
    expect(contents.some((text) => text.startsWith('broken-0-'))).toBe(false);
    expect(contents.some((text) => text.startsWith(`broken-${UNREADABLE_COPY_KEEP + 1}-`))).toBe(true);
  });

  it('does nothing for a missing file and never throws', () => {
    const root = makeRoot();
    const onError = vi.fn();
    expect(quarantineUnreadableUserFile(path.join(root, 'absent.json'), onError)).toBeUndefined();
    expect(existsSync(path.join(root, 'absent.json'))).toBe(false);
    expect(onError).not.toHaveBeenCalled();

    // A directory is not a readable file: the failure goes to the sink only.
    const directory = path.join(root, 'is-a-directory.json');
    writeFileSync(path.join(root, 'placeholder'), '');
    rmSync(path.join(root, 'placeholder'));
    expect(() => quarantineUnreadableUserFile(directory, onError)).not.toThrow();
  });
});
