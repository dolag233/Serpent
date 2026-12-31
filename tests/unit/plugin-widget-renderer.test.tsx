// @vitest-environment happy-dom
import { encodePattern, namingFields, splitPattern } from '../../src/renderer/plugin-pattern-field';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import {
  PluginWidgetRenderer,
  usePluginWidgetForm,
} from '../../src/renderer/plugin-widget-renderer';
import type { PluginWidgetNode, PluginWidgetValue } from '../../src/shared/plugin-widget-ir';

function Harness({
  tree,
  onChange,
  changeRef,
}: {
  readonly tree: PluginWidgetNode;
  readonly onChange?: (nodeId: string, value: PluginWidgetValue) => void;
  readonly changeRef?: { current?: (nodeId: string, value: PluginWidgetValue) => void };
}): ReactNode {
  const form = usePluginWidgetForm(tree);
  useEffect(() => {
    if (changeRef !== undefined) changeRef.current = form.change;
  }, [changeRef, form.change]);
  return createElement(PluginWidgetRenderer, {
    onChange: (nodeId: string, value: PluginWidgetValue) => {
      form.change(nodeId, value);
      onChange?.(nodeId, value);
    },
    tree,
    values: form.values,
  });
}

describe('PluginWidgetRenderer form synchronization', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it('renders a labelled, selectable readonly multiline value', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const tree: PluginWidgetNode = {
      type: 'text', id: 'prompt', label: 'Prompt', value: 'Line one\nLine two',
      multiline: true, rows: 6, readOnly: true, description: 'Generated prompt',
    };
    await act(async () => { root?.render(createElement(Harness, { tree })); });
    const input = container.querySelector('textarea');
    expect(input?.value).toBe(tree.value);
    expect(input?.getAttribute('rows')).toBe('6');
    expect(input?.readOnly).toBe(true);
    expect(input?.labels?.[0]?.textContent).toBe('Prompt');
    expect(document.getElementById(input?.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe('Generated prompt');
  });

  it('uses the shared settings card and an inline labelled switch for groups', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const tree: PluginWidgetNode = {
      type: 'group', title: '参数', children: [
        { type: 'switch', id: 'enabled', label: '自动编号', value: false },
      ],
    };
    await act(async () => { root?.render(createElement(Harness, { tree })); });
    expect(container.querySelector('[data-ui-pattern="settings-card"]')).not.toBeNull();
    expect(container.querySelector('fieldset, legend')).toBeNull();
    const row = container.querySelector('.app-settings-toggle-row');
    expect(row?.querySelector('[role="switch"]')).not.toBeNull();
    expect(row?.querySelector('.ui-field')).toBeNull();
  });

  it('adopts coupled field values from a widget patch', async () => {
    const initialTree: PluginWidgetNode = {
      type: 'row',
      children: [
        { type: 'toggle', id: 'caseSensitive', label: 'Aa', value: true },
        { type: 'toggle', id: 'regex', label: '.*', value: false },
      ],
    };
    const patchedTree: PluginWidgetNode = {
      type: 'row',
      children: [
        { type: 'toggle', id: 'caseSensitive', label: 'Aa', value: false },
        { type: 'toggle', id: 'regex', label: '.*', value: true },
      ],
    };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(Harness, { tree: initialTree }));
    });
    const regex = container.querySelector<HTMLButtonElement>('#regex');
    expect(regex?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      regex?.click();
    });
    // Controlled toggles remain on the last authoritative tree until the
    // plugin snapshot returns, so the pair never renders two enabled modes.
    expect(container.querySelector<HTMLButtonElement>('#caseSensitive')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector<HTMLButtonElement>('#regex')?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      root?.render(createElement(Harness, { tree: patchedTree }));
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    });
    expect(container.querySelector<HTMLButtonElement>('#caseSensitive')?.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector<HTMLButtonElement>('#regex')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('drops an acknowledged optimistic value before applying a later peer patch', async () => {
    const initialTree: PluginWidgetNode = {
      type: 'row',
      children: [
        { type: 'toggle', id: 'caseSensitive', label: 'Aa', value: true },
        { type: 'toggle', id: 'regex', label: '.*', value: false },
      ],
    };
    const regexTree: PluginWidgetNode = {
      type: 'row',
      children: [
        { type: 'toggle', id: 'caseSensitive', label: 'Aa', value: false },
        { type: 'toggle', id: 'regex', label: '.*', value: true },
      ],
    };
    const caseTree: PluginWidgetNode = {
      type: 'row',
      children: [
        { type: 'toggle', id: 'caseSensitive', label: 'Aa', value: true },
        { type: 'toggle', id: 'regex', label: '.*', value: false },
      ],
    };
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(Harness, { tree: initialTree }));
    });
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('#regex')?.click();
    });
    await act(async () => {
      root?.render(createElement(Harness, { tree: regexTree }));
    });
    expect(container.querySelector<HTMLButtonElement>('#caseSensitive')?.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector<HTMLButtonElement>('#regex')?.getAttribute('aria-pressed')).toBe('true');

    // The user turns regex back off after the first patch. The old
    // implementation retained regex=true as a permanent local override and
    // masked this authoritative second patch.
    await act(async () => {
      container?.querySelector<HTMLButtonElement>('#caseSensitive')?.click();
    });
    await act(async () => {
      root?.render(createElement(Harness, { tree: caseTree }));
    });
    expect(container.querySelector<HTMLButtonElement>('#caseSensitive')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector<HTMLButtonElement>('#regex')?.getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the latest local text while older patches arrive', async () => {
    const initialTree: PluginWidgetNode = {
      type: 'text',
      id: 'prefix',
      label: 'Prefix',
      value: '',
    };
    const firstPatch: PluginWidgetNode = {
      type: 'text',
      id: 'prefix',
      label: 'Prefix',
      value: 'a',
    };
    const secondPatch: PluginWidgetNode = {
      type: 'text',
      id: 'prefix',
      label: 'Prefix',
      value: 'ab',
    };
    const changeRef: { current?: (nodeId: string, value: PluginWidgetValue) => void } = {};
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(Harness, {
        changeRef,
        tree: initialTree,
      }));
    });
    // Drive two edits before either IPC patch returns and assert the actual
    // controlled input value rather than only a pure map merge.
    const input = container.querySelector<HTMLInputElement>('#prefix');
    expect(input).not.toBeNull();
    await act(async () => {
      changeRef.current?.('prefix', 'a');
      changeRef.current?.('prefix', 'ab');
    });
    expect(input?.value).toBe('ab');

    await act(async () => {
      root?.render(createElement(Harness, { tree: firstPatch }));
    });
    expect(container.querySelector<HTMLInputElement>('#prefix')?.value).toBe('ab');
    await act(async () => {
      root?.render(createElement(Harness, { tree: secondPatch }));
    });
    expect(container.querySelector<HTMLInputElement>('#prefix')?.value).toBe('ab');
  });

  it('keeps the latest local number while an older numeric patch arrives', async () => {
    const initialTree: PluginWidgetNode = {
      type: 'number',
      id: 'numberingStart',
      label: 'Start',
      value: 1,
    };
    const firstPatch: PluginWidgetNode = { ...initialTree, value: 12 };
    const secondPatch: PluginWidgetNode = { ...initialTree, value: 123 };
    const changeRef: { current?: (nodeId: string, value: PluginWidgetValue) => void } = {};
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(createElement(Harness, { changeRef, tree: initialTree }));
    });
    await act(async () => {
      changeRef.current?.('numberingStart', 12);
      changeRef.current?.('numberingStart', 123);
    });
    expect(container.querySelector<HTMLInputElement>('#numberingStart')?.value).toBe('123');

    await act(async () => {
      root?.render(createElement(Harness, { tree: firstPatch }));
    });
    expect(container.querySelector<HTMLInputElement>('#numberingStart')?.value).toBe('123');
    await act(async () => {
      root?.render(createElement(Harness, { tree: secondPatch }));
    });
    expect(container.querySelector<HTMLInputElement>('#numberingStart')?.value).toBe('123');
  });
});

describe('naming blocks', () => {
  it('round-trips literals, adjacent blocks, variable widths and legacy aliases', () => {
    const pattern = '图_%DDD*＊%NNNNNNN-%T_{name}_{n}';
    const slots = splitPattern(pattern);
    expect(slots.filter((_, index) => index % 2)).toEqual(['%DDD', '*', '＊', '%NNNNNNN', '%T', '{name}', '{n}']);
    expect(slots.join('')).toBe(pattern);
    const typed = ['*＊%N{n}%T{name}', '%NN', 'N%D'];
    expect(splitPattern(encodePattern(typed))).toEqual(typed);
    expect(splitPattern(encodePattern(['*']))).toEqual(['*']);
    expect(splitPattern('%N')).toEqual(['', '%N', '']);
    expect(splitPattern('文件名')).toEqual(['文件名']);
  });

  it('requires an editable pattern with a matching variable menu', () => {
    const text = { type: 'text', id: 'pattern', label: 'Pattern', value: '*' } as const;
    const row = { type: 'row', children: [{ type: 'select', id: 'insert-pattern', label: 'Insert',
      value: 'none', options: ['none', '*', '%NNN', '%D'].map(value => ({ value, label: value })) }] } as const;
    expect(namingFields([text])).toBeUndefined();
    expect(namingFields([{ ...text, readOnly: true }, row])).toBeUndefined();
    expect(namingFields([text, row])?.pattern).toBe(text);
  });
});
