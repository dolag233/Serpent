import { useCallback, useEffect, useState, type ReactNode } from 'react';

import type {
  PluginCrashAttributionSummary,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import { PluginCrashAttributionDialog } from './PluginCrashAttributionDialog';

export type PluginCrashAttributionHostProps = {
  readonly pluginApi: SerpentPluginManagerApi | undefined;
  readonly libraryId: string | undefined;
};

/**
 * Checks on startup whether any plugin crashed or hung in the previous session,
 * and surfaces PluginCrashAttributionDialog with 1-click disable and ignore.
 */
export function PluginCrashAttributionHost({
  pluginApi,
  libraryId,
}: PluginCrashAttributionHostProps): ReactNode {
  const [records, setRecords] = useState<readonly PluginCrashAttributionSummary[]>([]);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  useEffect(() => {
    if (pluginApi === undefined) return;
    let cancelled = false;
    void pluginApi.request({
      type: 'plugin-manager.list-crash-attributions',
    }).then((response) => {
      if (cancelled) return;
      if (response.ok && 'crashAttributions' in response && response.crashAttributions.length > 0) {
        setRecords(response.crashAttributions);
      }
    }).catch(() => {
      // Ignore bridge errors during startup.
    });
    return () => {
      cancelled = true;
    };
  }, [pluginApi]);

  const handleDisablePlugin = useCallback((record: PluginCrashAttributionSummary) => {
    if (pluginApi === undefined) return;
    setBusyPluginId(record.pluginId);
    const targetLibraryId = libraryId ?? (record.libraryId !== '__serpent_global_runtime__' ? record.libraryId : undefined);
    void pluginApi.request({
      type: 'plugin-manager.disable-crashed-plugin',
      pluginId: record.pluginId,
      ...(targetLibraryId === undefined ? {} : { libraryId: targetLibraryId }),
    }).then((response) => {
      if (response.ok) {
        setRecords((prev) => prev.filter((item) => item.pluginId !== record.pluginId));
      }
    }).catch(() => {
      // Leave item visible so user can retry or ignore.
    }).finally(() => {
      setBusyPluginId(null);
    });
  }, [libraryId, pluginApi]);

  const handleIgnore = useCallback((record: PluginCrashAttributionSummary) => {
    if (pluginApi === undefined) {
      setRecords((prev) => prev.filter((item) => item.pluginId !== record.pluginId));
      return;
    }
    setBusyPluginId(record.pluginId);
    void pluginApi.request({
      type: 'plugin-manager.dismiss-crash-attribution',
      pluginId: record.pluginId,
    }).finally(() => {
      setRecords((prev) => prev.filter((item) => item.pluginId !== record.pluginId));
      setBusyPluginId(null);
    });
  }, [pluginApi]);

  const handleIgnoreAll = useCallback(() => {
    if (records.length === 0) return;
    const current = [...records];
    setRecords([]);
    if (pluginApi === undefined) return;
    for (const record of current) {
      void pluginApi.request({
        type: 'plugin-manager.dismiss-crash-attribution',
        pluginId: record.pluginId,
      });
    }
  }, [pluginApi, records]);

  return (
    <PluginCrashAttributionDialog
      busyPluginId={busyPluginId}
      onDisablePlugin={handleDisablePlugin}
      onIgnore={handleIgnore}
      onIgnoreAll={handleIgnoreAll}
      records={records}
    />
  );
}
