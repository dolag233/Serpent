import { describe, expect, it } from 'vitest';

import { pruneKeepAliveRecords } from '../../src/renderer/plugin-view-keepalive';

describe('pruneKeepAliveRecords', () => {
  it('retains inactive entries within TTL and keeps active entry regardless of age', () => {
    const now = 1_000_000;
    const records = [
      { key: 'board-a', value: 'A', lastActiveAt: now - 60_000 },
      { key: 'board-b', value: 'B', lastActiveAt: now - 400_000 },
      { key: 'board-c', value: 'C', lastActiveAt: now - 500_000 },
    ];
    const pruned = pruneKeepAliveRecords(records, {
      activeKey: 'board-c',
      now,
      maxEntries: 4,
      idleTtlMs: 300_000,
    });
    expect(pruned.map((item) => item.key)).toEqual(['board-a', 'board-c']);
  });

  it('evicts least recently active inactive entries when exceeding maxEntries', () => {
    const now = 1_000_000;
    const records = [
      { key: 'board-1', value: '1', lastActiveAt: now - 40_000 },
      { key: 'board-2', value: '2', lastActiveAt: now - 20_000 },
      { key: 'board-3', value: '3', lastActiveAt: now - 10_000 },
      { key: 'board-4', value: '4', lastActiveAt: now - 5_000 },
    ];
    const pruned = pruneKeepAliveRecords(records, {
      activeKey: 'board-1',
      now,
      maxEntries: 3,
      idleTtlMs: 300_000,
    });
    expect(pruned.map((item) => item.key)).toEqual(['board-1', 'board-4', 'board-3']);
  });
});
