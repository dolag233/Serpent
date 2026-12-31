// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginSettingsWidgetEditor } from '../../src/renderer/plugin-settings-widget-editor';
import type { SerpentPluginManagerApi } from '../../src/shared/plugin-manager-api';

vi.mock('../../src/renderer/i18n', () => ({
  useLocale: () => ({ locale: 'en' }),
  useT: () => (key: string) => key,
}));

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const preview = (text: string) => ({
  ok: true, executed: true,
  data: { type: 'column', children: [
    { type: 'switch', id: 'enabled', label: 'Enabled', value: true },
    { type: 'note', text },
  ] },
});

async function mount(runPluginCommand: ReturnType<typeof vi.fn>) {
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const save = vi.fn(async () => undefined);
  await act(async () => root.render(createElement(PluginSettingsWidgetEditor, {
    api: { runPluginCommand } as unknown as SerpentPluginManagerApi,
    pluginId: 'test.example', libraryId: 'library-one', commandId: 'settings-editor.demo',
    disabled: false, save,
    sections: [{ id: 'enabled', title: 'Enabled', type: 'boolean', default: true, value: true }],
  })));
  const settle = async () => act(async () => { await vi.advanceTimersByTimeAsync(50); });
  await settle();
  return { container, save, settle, unmount: () => act(() => root.unmount()) };
}

it('offers retry after an unavailable command or invalid tree without writing plugin defaults', async () => {
  const run = vi.fn().mockRejectedValueOnce(new Error('Busy'))
    .mockResolvedValueOnce({ ok: true, data: { type: 'unknown' } })
    .mockResolvedValueOnce(preview('ready'));
  const { container, save, settle, unmount } = await mount(run);
  try {
    for (let i = 0; i < 2; i++) {
      expect(container.textContent).toContain('common.retry');
      await act(async () => container.querySelector('button')!.click());
      await settle();
    }
    expect(container.textContent).toContain('ready');
    expect(save).not.toHaveBeenCalled();
  } finally { await unmount(); }
});

it('rejects stale previews and clears the old controls on failure, retaining the edit for retry', async () => {
  let resolveLate!: (result: ReturnType<typeof preview>) => void;
  const pending = new Promise<ReturnType<typeof preview>>(resolve => { resolveLate = resolve; });
  const run = vi.fn().mockResolvedValueOnce(preview('initial')).mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce(preview('restored'));
  const { container, save, settle, unmount } = await mount(run);
  try {
    for (let i = 0; i < 2; i++) {
      await act(async () => container.querySelector('input')!.click());
      await settle();
    }
    await act(async () => resolveLate(preview('stale')));
    expect(container.querySelector('input')).toBeNull();
    expect(container.textContent).toContain('common.retry');
    await act(async () => container.querySelector('button')!.click());
    await settle();
    expect(container.textContent).toContain('restored');
    expect(run.mock.calls.at(-1)?.[0].input.values.enabled).toBe(true);
    expect(save.mock.calls).toHaveLength(2);
  } finally { await unmount(); }
});
