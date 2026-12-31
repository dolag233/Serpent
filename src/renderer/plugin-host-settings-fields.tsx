import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import type { PluginLocaleId } from '../plugins/plugin-localized-copy';
import type {
  PluginManagerPluginSettingDiagnostic,
  PluginManagerPluginSettingSection,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import { settingsEditorGroup, type PluginUiDescriptor } from '../shared/plugin-ui-descriptor';
import { useLocale, useT } from './i18n';
import { PluginUiDescriptorRenderer } from './plugin-ui-descriptor-renderer';
import { PluginSettingsWidgetEditor } from './plugin-settings-widget-editor';
import {
  Field,
  getFieldAriaProps,
  getFieldIds,
  Select,
  Slider,
  Switch,
  TextField,
  Tooltip,
} from './ui/primitives';

type PluginHostSettingsFieldsProps = {
  readonly api: SerpentPluginManagerApi | undefined;
  readonly pluginId: string;
  readonly scope: 'user' | 'library';
  readonly libraryId: string | undefined;
  readonly disabled?: boolean;
  readonly uiDescriptor?: PluginUiDescriptor;
};

export function localizePluginSettingSection(
  section: PluginManagerPluginSettingSection,
  locale: PluginLocaleId,
): PluginManagerPluginSettingSection {
  const title = section.titleLocales?.[locale]
    ?? (locale === 'en' ? undefined : section.titleLocales?.en)
    ?? section.title;
  const description = section.descriptionLocales?.[locale]
    ?? (locale === 'en' ? undefined : section.descriptionLocales?.en)
    ?? section.description;
  const options = section.options?.map((option) => ({
    ...option,
    label: option.labelLocales?.[locale]
      ?? (locale === 'en' ? undefined : option.labelLocales?.en)
      ?? option.label,
  }));
  return {
    ...section,
    title,
    ...(description === undefined ? {} : { description }),
    ...(options === undefined ? {} : { options }),
  };
}

export function resolvePluginSettingSelectValue(
  section: Pick<PluginManagerPluginSettingSection, 'value' | 'default' | 'options'>,
): string {
  const options = section.options ?? [];
  const isOptionValue = (value: unknown): value is string => (
    typeof value === 'string' && options.some((option) => option.value === value)
  );
  if (isOptionValue(section.value)) return section.value;
  if (isOptionValue(section.default)) return section.default;
  return options[0]?.value ?? '';
}

export function PluginHostSettingsFields({
  api,
  pluginId,
  scope,
  libraryId,
  disabled = false,
  uiDescriptor,
}: PluginHostSettingsFieldsProps): ReactNode {
  const t = useT();
  const { locale } = useLocale();
  const [sections, setSections] = useState<PluginManagerPluginSettingSection[]>([]);
  const [diagnostics, setDiagnostics] = useState<PluginManagerPluginSettingDiagnostic[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    if (api === undefined) return;
    if (scope === 'library' && libraryId === undefined) {
      setSections([]);
      setDiagnostics([]);
      return;
    }
    setLoading(true);
    try {
      const response = await api.request({
        type: 'plugin-manager.get-plugin-settings',
        pluginId,
        scope,
        ...(scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
      });
      if (!response.ok || !('sections' in response)) {
        setError(t('settings.pluginOperationFailed', { code: response.ok ? 'unexpected-response' : response.code }));
        setSections([]);
        setDiagnostics([]);
        return;
      }
      setSections(response.sections);
      setDiagnostics(response.diagnostics);
      setError(undefined);
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
      setSections([]);
      setDiagnostics([]);
    } finally {
      setLoading(false);
    }
  }, [api, libraryId, pluginId, scope, t]);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => void load(), 0);
    return () => globalThis.clearTimeout(timer);
  }, [load]);

  const save = useCallback(async (
    section: PluginManagerPluginSettingSection,
    value: boolean | number | string,
  ): Promise<void> => {
    if (api === undefined || disabled) return;
    if (scope === 'library' && libraryId === undefined) return;
    setSavingId(section.id);
    try {
      const response = await api.request({
        type: 'plugin-manager.set-plugin-setting',
        pluginId,
        scope,
        settingId: section.id,
        value,
        ...(scope === 'library' && libraryId !== undefined ? { libraryId } : {}),
      });
      if (!response.ok) {
        setError(t('settings.pluginOperationFailed', { code: response.code }));
        return;
      }
      setSections((current) => current.map((item) => (
        item.id === section.id ? { ...item, value } : item
      )));
      setDiagnostics((current) => current.filter((item) => item.settingId !== section.id));
      setError(undefined);
    } catch {
      setError(t('settings.pluginOperationFailed', { code: 'bridge-unavailable' }));
    } finally {
      setSavingId(undefined);
    }
  }, [api, disabled, libraryId, pluginId, scope, t]);

  const localizedSections = useMemo(
    () => sections.map((section) => localizePluginSettingSection(section, locale)),
    [locale, sections],
  );

  if (loading) {
    return <p className="app-settings-hint">{t('settings.pluginSettingsLoading')}</p>;
  }
  if (localizedSections.length === 0) return null;

  const descriptorGroups = uiDescriptor?.settings?.groups;
  const editor = settingsEditorGroup(uiDescriptor);
  if (api && libraryId && editor && descriptorGroups
    && localizedSections.every(section => descriptorGroups.some(group => group.items.some(item => item.settingId === section.id)))) {
    return (
      <div className="plugin-host-settings-fields">
        {error && <p className="plugin-settings-error" role="status">{error}</p>}
        <PluginSettingsWidgetEditor
          key={JSON.stringify([pluginId, libraryId, scope, editor.id])}
          api={api} pluginId={pluginId} libraryId={libraryId} commandId={editor.id}
          sections={localizedSections} disabled={disabled} save={save}
        />
      </div>
    );
  }
  if (!editor && uiDescriptor !== undefined && descriptorGroups !== undefined && descriptorGroups.length > 0) {
    return (
      <div className="plugin-host-settings-fields">
        {error === undefined ? null : (
          <p className="plugin-settings-error" role="status">{error}</p>
        )}
        <PluginUiDescriptorRenderer
          descriptor={uiDescriptor}
          disabled={disabled || savingId !== undefined}
          settingErrors={new Map(diagnostics.map((item) => [item.settingId, item.message]))}
          settings={localizedSections}
          surfaces={{ settings: true, menus: false, notices: false, activities: false, jobs: false }}
          onSettingChange={(settingId, value) => {
            const section = sections.find((item) => item.id === settingId);
            if (section !== undefined) void save(section, value);
          }}
        />
      </div>
    );
  }

  const withDescriptionTooltip = (section: PluginManagerPluginSettingSection, node: ReactNode): ReactNode => (
    section.description === undefined ? node : (
      <Tooltip label={section.description}>{node}</Tooltip>
    )
  );

  return (
    <div className="plugin-host-settings-fields">
      {error === undefined ? null : (
        <p className="plugin-settings-error" role="status">{error}</p>
      )}
      {localizedSections.filter(section => !section.editorOnly).map((section) => {
        const fieldDisabled = disabled || savingId !== undefined;
        const diagnostic = diagnostics.find((item) => item.settingId === section.id);
        const fieldLoading = savingId === section.id;
        const fieldError = diagnostic?.message;
        const controlId = `plugin-setting-${encodeURIComponent(section.id)}`;
        const fieldAria = getFieldAriaProps(getFieldIds(controlId), {
          hasDescription: section.description !== undefined,
          hasError: fieldError !== undefined,
        });
        if (section.type === 'boolean') {
          const checked = section.value === true;
          return (
            <label className="plugin-host-settings-field app-settings-toggle-row" key={section.id}>
              <span className="app-settings-row-copy">
                <strong>{section.title}</strong>
                {section.description && <span id={getFieldIds(controlId).descriptionId}>{section.description}</span>}
                {fieldError && <span id={getFieldIds(controlId).errorId} role="status">{fieldError}</span>}
              </span>
              <Switch
                {...fieldAria}
                aria-label={section.title}
                checked={checked}
                disabled={fieldDisabled}
                id={controlId}
                loading={fieldLoading}
                onChange={(event) => void save(section, event.target.checked)}
              />
            </label>
          );
        }
        if (section.type === 'select') {
          const options = section.options ?? [];
          const selectValue = resolvePluginSettingSelectValue(section);
          return (
            <Field
              description={section.description}
              error={fieldError}
              htmlFor={controlId}
              key={section.id}
              label={section.title}
            >
              {withDescriptionTooltip(section, (
                <Select
                  {...fieldAria}
                  disabled={fieldDisabled}
                  id={controlId}
                  loading={fieldLoading}
                  onValueChange={(value) => void save(section, value)}
                  options={options}

                  value={selectValue}
                />
              ))}
            </Field>
          );
        }
        if (section.type === 'number') {
          const numericValue = typeof section.value === 'number' ? section.value : '';
          return (
            <Field
              description={section.description}
              error={fieldError}
              htmlFor={controlId}
              key={section.id}
              label={section.title}
            >
              {withDescriptionTooltip(section, (
                <TextField
                  {...fieldAria}
                  disabled={fieldDisabled}
                  id={controlId}
                  loading={fieldLoading}
                  max={section.maximum}
                  min={section.minimum}
                  onChange={(event) => {
                    const next = event.target.value.trim();
                    if (next === '') return;
                    const parsed = Number(next);
                    if (!Number.isFinite(parsed)) return;
                    void save(section, parsed);
                  }}

                  type="number"
                  value={numericValue}
                />
              ))}
            </Field>
          );
        }
        if (section.type === 'slider') {
          const numericValue = typeof section.value === 'number'
            ? section.value
            : typeof section.default === 'number' ? section.default : section.minimum ?? 0;
          return (
            <Field
              description={section.description}
              error={fieldError}
              htmlFor={controlId}
              key={section.id}
              label={section.title}
            >
              {withDescriptionTooltip(section, (
                <Slider
                  {...fieldAria}
                  disabled={fieldDisabled}
                  id={controlId}
                  loading={fieldLoading}
                  max={section.maximum}
                  min={section.minimum}
                  onValueChange={(next) => void save(section, next)}
                  step={section.step}
                  value={numericValue}
                  valueText={String(numericValue)}
                  showValue
                />
              ))}
            </Field>
          );
        }
        const textValue = typeof section.value === 'string' ? section.value : '';
        return (
          <Field
            description={section.description}
            error={fieldError}
            htmlFor={controlId}
            key={section.id}
            label={section.title}
          >
            {withDescriptionTooltip(section, (
              <TextField
                {...fieldAria}
                disabled={fieldDisabled}
                id={controlId}
                loading={fieldLoading}
                onBlur={(event) => void save(section, event.target.value)}
                onChange={(event) => {
                  const next = event.target.value;
                  setSections((current) => current.map((item) => (
                    item.id === section.id ? { ...item, value: next } : item
                  )));
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.currentTarget.blur();
                }}

                type="text"
                value={textValue}
              />
            ))}
          </Field>
        );
      })}
    </div>
  );
}
