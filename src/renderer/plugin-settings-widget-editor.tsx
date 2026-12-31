import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import type { PluginManagerPluginSettingSection, SerpentPluginManagerApi } from '../shared/plugin-manager-api';
import { parsePluginWidgetTree, type PluginWidgetNode, type PluginWidgetValue } from '../shared/plugin-widget-ir';
import { useLocale, useT } from './i18n';
import { PluginWidgetRenderer } from './plugin-widget-renderer';

type Section = PluginManagerPluginSettingSection;

/** A settings-editor.* group opts into a same-named command. Its response
 * describes the view only. Only explicit edits to declared fields are saved. */
export function PluginSettingsWidgetEditor({
  api, pluginId, libraryId, commandId, sections, disabled, save,
}: {
  api: SerpentPluginManagerApi;
  pluginId: string;
  libraryId: string;
  commandId: string;
  sections: readonly Section[];
  disabled: boolean;
  save: (section: Section, value: PluginWidgetValue) => Promise<void>;
}): ReactNode {
  const { locale } = useLocale();
  const t = useT();
  const [values, setValues] = useState(() => new Map(sections.map(item => [item.id, item.value])));
  const [tree, setTree] = useState<PluginWidgetNode>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(new Map<string, () => Promise<void>>());
  const writes = useRef(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);

  // Keep editing responsive while the plugin computes a new preview. Late
  // responses must never bring back controls from a previous mode or scope.
  useEffect(() => {
    let current = true;
    const refresh = window.setTimeout(async () => {
      try {
        const response = await api.runPluginCommand({
          type: 'plugin-manager.run-command', libraryId, pluginId, commandId,
          input: { locale, values: Object.fromEntries(values) },
        });
        if (!current) return;
        if (!response.ok) throw new Error('Settings editor unavailable');
        setTree(parsePluginWidgetTree(response.data));
        setFailed(false);
      } catch {
        if (current) {
          setTree(undefined);
          setFailed(true);
        }
      }
    }, 32);
    return () => { current = false; window.clearTimeout(refresh); };
  }, [api, commandId, libraryId, locale, pluginId, values, attempt]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    for (const write of pending.current.values()) writes.current = writes.current.then(write, write);
    pending.current.clear();
  }, []);
  useEffect(() => flush, [flush]);

  function change(id: string, value: PluginWidgetValue) {
    if (disabled) return;
    // Transient selects insert their token into a string field. They never
    // acquire their own persisted setting or overwrite the target on render.
    const insert = !values.has(id) && id.startsWith('insert-');
    const key = insert ? id.slice('insert-'.length) : id;
    const field = sections.find(item => item.id === key);
    if (!field || typeof value !== typeof field.value) return;
    if (insert && (field.type !== 'string' || value === 'none')) return;
    const next = insert ? String(values.get(key)) + String(value) : value;
    if (next === values.get(key)) return;
    if (field.type === 'select') setTree(undefined);
    setValues(new Map(values).set(key, next));
    pending.current.set(key, () => save(field, next));
    window.clearTimeout(timer.current);
    if (!insert && (field.type === 'string' || field.type === 'number')) {
      timer.current = window.setTimeout(flush, 300);
    } else {
      flush();
    }
  }

  return (
    <div inert={disabled} onBlurCapture={flush}>
      {failed && <p className="plugin-settings-error" role="status">
        {t('settings.pluginOperationFailed', { code: 'operation-failed' })}
        <button className="compact-action" type="button" onClick={() => {
          setFailed(false);
          setAttempt(value => value + 1);
        }}>{t('common.retry')}</button>
      </p>}
      {!tree && !failed && <p className="app-settings-hint">{t('settings.pluginSettingsLoading')}</p>}
      {tree && <PluginWidgetRenderer tree={tree} values={values} onChange={change} />}
    </div>
  );
}
