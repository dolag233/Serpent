// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useInspectorTagEdit } from '../../src/renderer/use-inspector-tag-edit';

it('stages removal, cancels without persistence and saves only on confirmation', async () => {
  const root = createRoot(document.createElement('div'));
  const remove = vi.fn(async () => {});
  let editor: ReturnType<typeof useInspectorTagEdit>;
  function Harness({ selection }: { selection: string }) {
    editor = useInspectorTagEdit(selection, remove);
    return null;
  }
  try {
    await act(() => root.render(createElement(Harness, { selection: 'first' })));
    await act(() => editor.begin());
    await act(() => editor.remove('tag-one'));
    expect(editor!.removed).toEqual(['tag-one']);
    expect(remove).not.toHaveBeenCalled();
    await act(() => editor.cancel());
    expect(editor!.removed).toEqual([]);
    expect(editor!.active).toBe(false);
    expect(remove).not.toHaveBeenCalled();
    await act(() => editor.begin());
    await act(() => { editor.remove('tag-one'); editor.remove('tag-two'); });
    await act(() => editor.commit());
    expect(remove.mock.calls).toEqual([['tag-one'], ['tag-two']]);
    expect(editor!.active).toBe(false);
    await act(() => editor.begin());
    await act(() => editor.remove('tag-three'));
    await act(() => root.render(createElement(Harness, { selection: 'second' })));
    expect(editor!.active).toBe(false);
    expect(editor!.removed).toEqual([]);
    expect(remove).toHaveBeenCalledTimes(2);
  } finally { await act(() => root.unmount()); }
});

it('stages additions, restores removed tags, and saves typed names only on confirmation', async () => {
  const root = createRoot(document.createElement('div'));
  const remove = vi.fn(async () => {});
  const add = vi.fn(async () => true);
  let editor: ReturnType<typeof useInspectorTagEdit>;
  function Harness() {
    editor = useInspectorTagEdit('first', remove, add, [{ id: 'one', name: 'Original' }]);
    return null;
  }
  try {
    await act(() => root.render(createElement(Harness)));
    await act(() => editor.begin());
    await act(() => editor.add(['城市/上海']));
    expect(editor!.added).toEqual(['城市/上海']);
    await act(() => editor.cancel());
    expect(editor!.added).toEqual([]);
    expect(add).not.toHaveBeenCalled();
    await act(() => editor.begin());
    await act(() => { editor.remove('one'); editor.add(['original', '城市/上海']); });
    expect(editor!.removed).toEqual([]);
    await act(() => editor.commit(['城市/上海', '城市/杭州']));
    expect(add).toHaveBeenCalledWith(['城市/上海', '城市/杭州']);
    expect(remove).not.toHaveBeenCalled();
    expect(editor!.active).toBe(false);
  } finally { await act(() => root.unmount()); }
});

it('keeps only unfinished edits for retry after a removal fails', async () => {
  const root = createRoot(document.createElement('div'));
  const remove = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValue(true);
  const add = vi.fn(async () => true);
  let editor: ReturnType<typeof useInspectorTagEdit>;
  function Harness() {
    editor = useInspectorTagEdit('first', remove, add);
    return null;
  }
  try {
    await act(() => root.render(createElement(Harness)));
    await act(() => editor.begin());
    await act(() => { editor.remove('one'); editor.remove('two'); });
    await act(() => editor.commit(['Scene']));
    expect(editor!.removed).toEqual(['two']);
    expect(editor!.active).toBe(true);
    await act(() => editor.commit());
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls.flat()).toEqual(['one', 'two', 'two']);
    expect(editor!.active).toBe(false);
  } finally { await act(() => root.unmount()); }
});
