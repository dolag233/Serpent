// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ScriptSandboxPreviewDialog } from '../../src/renderer/ScriptSandboxPreviewDialog';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { SerpentAutomationScriptApi } from '../../src/shared/automation-script-api';

function createAutomationMock(): SerpentAutomationScriptApi {
  return {
    open: vi.fn(async () => ({ ok: false as const, code: 'cancelled' as const })),
    save: vi.fn(async ({ source }: { source: string }) => ({
      ok: true as const,
      scriptId: '11111111-1111-4111-8111-111111111111',
      displayName: 'demo.serpent.ts',
      source,
    })),
    recentList: vi.fn(async () => ({
      ok: true as const,
      entries: [
        {
          handle: '22222222-2222-4222-8222-222222222222',
          displayName: 'demo.serpent.ts',
          lastOpenedAt: '2026-12-01T00:00:00.000Z',
        },
      ],
    })),
    openRecent: vi.fn(async ({ handle }: { handle: string }) => ({
      ok: true as const,
      scriptId: '11111111-1111-4111-8111-111111111111',
      displayName: 'demo.serpent.ts',
      source: `// loaded ${handle}\nreturn await serpent.library.inspect();`,
    })),
    start: vi.fn(async () => ({
      ok: true as const,
      executionId: 'exec-1',
      logId: 'log-1',
      capabilities: ['library.read'],
    })),
    execute: vi.fn(async () => ({
      ok: true as const,
      value: { ok: true },
      output: ['hello workbench'],
    })),
    command: vi.fn(),
    complete: vi.fn(),
    cancel: vi.fn(async () => undefined),
    history: vi.fn(async () => ({
      ok: true as const,
      entries: [
        {
          executionId: 'exec-0',
          logId: 'log-0',
          source: 'script' as const,
          status: 'succeeded',
          commandCount: 2,
          succeededCommandCount: 2,
          failedCommandCount: 0,
          failureCode: null,
          createdAt: '2026-12-01T00:00:00.000Z',
          finishedAt: '2026-12-01T00:00:01.000Z',
        },
      ],
    })),
    undo: vi.fn(async () => ({
      ok: true as const,
      historyEntryIds: ['hist-1'],
      undoneCount: 1,
      skippedCount: 0,
    })),
  };
}

describe('ScriptSandboxPreviewDialog', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  async function renderDialog(overrides?: {
    selectedAssetIds?: readonly string[];
    automation?: SerpentAutomationScriptApi;
    onOpenExecutionLog?: (logId: string) => void;
  }) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const automation = overrides?.automation ?? createAutomationMock();
    await act(async () => {
      root?.render(
        createElement(LocaleProvider, {
          initialPreference: 'en',
          children: createElement(ScriptSandboxPreviewDialog, {
            open: true,
            libraryId: 'lib-1',
            selectedAssetIds: overrides?.selectedAssetIds,
            automation,
            onOpenExecutionLog: overrides?.onOpenExecutionLog,
            onClose: vi.fn(),
          }),
        }),
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    return { automation };
  }

  it('renders standardized dialog chrome with meta bar, recent select, and collapsed output by default', async () => {
    await renderDialog({
      selectedAssetIds: ['a1', 'a2'],
    });

    const dialog = container?.querySelector('.create-dialog.script-dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector('[data-dialog-header="true"] .dialog-close')).not.toBeNull();
    expect(dialog?.querySelector('[data-dialog-footer="true"] > .dialog-actions')).not.toBeNull();
    expect(container?.querySelector('.script-workbench-sidebar')).toBeNull();
    expect(container?.querySelector('.script-dialog-meta-bar')).not.toBeNull();
    expect(container?.querySelector('.script-dialog-status-bar')).not.toBeNull();
    expect(container?.querySelector('.script-dialog-drawer')).toBeNull();
    expect(container?.querySelector('textarea.text-field.script-dialog-editor')).not.toBeNull();
    expect(container?.querySelector('.script-dialog-recent-select .ui-select-trigger')).not.toBeNull();
    expect(container?.textContent).toContain('Targets 2 selected asset(s)');
    expect(container?.textContent).toContain('Unsaved draft');
    expect(container?.textContent).toContain('Ready.');
  });

  async function selectRecentScript(handle: string) {
    const trigger = container?.querySelector<HTMLButtonElement>(
      '.script-dialog-recent-select .ui-select-trigger',
    );
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });
    const option = document.body.querySelector<HTMLButtonElement>(
      `.script-dialog-recent-menu [role="option"][data-value="${handle}"]`,
    );
    expect(option).not.toBeNull();
    await act(async () => {
      option?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  it('loads a recent script from the select, runs it via dialog-actions, and auto-expands output', async () => {
    const onOpenExecutionLog = vi.fn();
    const { automation } = await renderDialog({ onOpenExecutionLog });

    await selectRecentScript('22222222-2222-4222-8222-222222222222');

    expect(automation.openRecent).toHaveBeenCalledWith({
      handle: '22222222-2222-4222-8222-222222222222',
    });
    const recentTrigger = container?.querySelector<HTMLButtonElement>(
      '.script-dialog-recent-select .ui-select-trigger',
    );
    expect(recentTrigger?.getAttribute('data-value')).toBe('');
    const editor = container?.querySelector<HTMLTextAreaElement>('#script-sandbox-preview-source');
    expect(editor?.value).toContain('serpent.library.inspect');
    expect(container?.querySelector('.script-dialog-file-name')?.textContent).toBe('demo.serpent.ts');

    const runBtn = container?.querySelector<HTMLButtonElement>(
      '[data-dialog-footer="true"] .dialog-actions .ui-button--primary.script-dialog-run-btn',
    );
    expect(runBtn).not.toBeNull();
    await act(async () => {
      runBtn?.click();
    });

    expect(automation.start).toHaveBeenCalledTimes(1);
    expect(automation.execute).toHaveBeenCalledTimes(1);
    expect(container?.querySelector('.script-dialog-drawer')).not.toBeNull();
    expect(
      container?.querySelector('.script-sandbox-preview-result[data-state="completed"]'),
    ).not.toBeNull();
    expect(container?.textContent).toContain('hello workbench');
    expect(
      container?.querySelector('.script-dialog-capabilities')?.getAttribute('data-hover-tip'),
    ).toContain('Read library info');

    const historyTab = Array.from(container?.querySelectorAll('[role="tab"]') ?? []).find((tab) =>
      tab.textContent?.includes('History'),
    ) as HTMLButtonElement | undefined;
    expect(historyTab).toBeDefined();
    await act(async () => {
      historyTab?.click();
    });
    expect(container?.querySelector('.script-dialog-history-list')).not.toBeNull();

    const logBtn = container?.querySelector<HTMLButtonElement>(
      '[data-dialog-footer="true"] .dialog-actions .script-dialog-log-btn',
    );
    expect(logBtn).not.toBeNull();
    logBtn?.click();
    expect(onOpenExecutionLog).toHaveBeenCalledWith('log-1');
  });

  it('inserts two spaces on Tab and supports Undo from dialog-actions after completion', async () => {
    const { automation } = await renderDialog();
    const editor = container?.querySelector<HTMLTextAreaElement>('#script-sandbox-preview-source');
    expect(editor).not.toBeNull();

    await act(async () => {
      editor?.focus();
      editor?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      );
    });
    expect(editor?.value).toBe('  ');

    await selectRecentScript('22222222-2222-4222-8222-222222222222');

    const runBtn = container?.querySelector<HTMLButtonElement>(
      '[data-dialog-footer="true"] .dialog-actions .ui-button--primary.script-dialog-run-btn',
    );
    await act(async () => {
      runBtn?.click();
    });

    const undoBtn = container?.querySelector<HTMLButtonElement>(
      '[data-dialog-footer="true"] .dialog-actions .ui-button--secondary.script-dialog-undo-btn',
    );
    expect(undoBtn).not.toBeNull();
    await act(async () => {
      undoBtn?.click();
    });
    expect(automation.undo).toHaveBeenCalledWith({ executionId: 'exec-1' });
    expect(container?.querySelector('.script-dialog-status-text')?.textContent).toContain(
      'Undid 1 action(s).',
    );
  });
});
