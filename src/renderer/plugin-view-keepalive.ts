import { useEffect, useMemo, useRef, useState } from 'react';

export interface KeepAliveRecord<T> {
  key: string;
  value: T;
  lastActiveAt: number;
}

/**
 * Pure eviction helper for LRU + idle-TTL keep-alive caches used by plugin
 * sidebar views and format viewers (e.g. .serpboard) across tab switches.
 */
export function pruneKeepAliveRecords<T>(
  records: readonly KeepAliveRecord<T>[],
  options: {
    activeKey: string | null;
    now: number;
    maxEntries: number;
    idleTtlMs: number;
  },
): KeepAliveRecord<T>[] {
  const { activeKey, now, maxEntries, idleTtlMs } = options;
  const fresh = records.filter(
    (entry) => entry.key === activeKey || now - entry.lastActiveAt < idleTtlMs,
  );
  if (fresh.length <= maxEntries) return fresh;
  const sorted = [...fresh].sort((left, right) => {
    if (left.key === activeKey) return -1;
    if (right.key === activeKey) return 1;
    return right.lastActiveAt - left.lastActiveAt;
  });
  return sorted.slice(0, maxEntries);
}

/**
 * Retains recently visited heavy plugin iframe views mounted in a hidden layer
 * for `idleTtlMs` so rapid tab switching back to a board restores immediately
 * without reloading its WebView or asset thumbnails.
 */
export function useKeepAliveEntries<T>(options: {
  activeKey: string | null;
  activeValue: T | null;
  maxEntries?: number;
  idleTtlMs?: number;
  resetKey: string | null | undefined;
}): KeepAliveRecord<T>[] {
  const {
    activeKey,
    activeValue,
    maxEntries = 4,
    idleTtlMs = 5 * 60 * 1000,
    resetKey,
  } = options;
  const [records, setRecords] = useState<KeepAliveRecord<T>[]>([]);
  const lastResetKeyRef = useRef<string | null | undefined>(resetKey);
  const lastActiveKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const resetChanged = lastResetKeyRef.current !== resetKey;
    lastResetKeyRef.current = resetKey;
    const now = Date.now();
    const leavingKey =
      lastActiveKeyRef.current && lastActiveKeyRef.current !== activeKey
        ? lastActiveKeyRef.current
        : null;
    lastActiveKeyRef.current = activeKey;

    setRecords((prev) => {
      const base = resetChanged ? [] : prev;
      let next = base.map((entry) =>
        entry.key === leavingKey ? { ...entry, lastActiveAt: now } : entry,
      );
      if (activeKey !== null && activeValue !== null) {
        const existingIndex = next.findIndex((entry) => entry.key === activeKey);
        if (existingIndex >= 0) {
          next = next.map((entry, idx) =>
            idx === existingIndex
              ? { key: activeKey, value: activeValue, lastActiveAt: now }
              : entry,
          );
        } else {
          next = [...next, { key: activeKey, value: activeValue, lastActiveAt: now }];
        }
      }
      return pruneKeepAliveRecords(next, { activeKey, now, maxEntries, idleTtlMs });
    });
  }, [activeKey, activeValue, idleTtlMs, maxEntries, resetKey]);

  useEffect(() => {
    const inactive = records.filter((entry) => entry.key !== activeKey);
    if (inactive.length === 0) return;
    const now = Date.now();
    let minDelay = idleTtlMs;
    for (const entry of inactive) {
      minDelay = Math.min(minDelay, Math.max(50, entry.lastActiveAt + idleTtlMs - now));
    }
    const timer = window.setTimeout(() => {
      const cutoffNow = Date.now();
      setRecords((prev) =>
        pruneKeepAliveRecords(prev, {
          activeKey,
          now: cutoffNow,
          maxEntries,
          idleTtlMs,
        }),
      );
    }, minDelay);
    return () => window.clearTimeout(timer);
  }, [activeKey, idleTtlMs, maxEntries, records]);

  return useMemo(() => {
    if (activeKey === null || activeValue === null) return records;
    if (records.some((entry) => entry.key === activeKey)) {
      return records.map((entry) =>
        entry.key === activeKey ? { ...entry, value: activeValue } : entry,
      );
    }
    return [...records, { key: activeKey, value: activeValue, lastActiveAt: 0 }];
  }, [activeKey, activeValue, records]);
}
