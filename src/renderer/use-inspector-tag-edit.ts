import { useRef, useState } from 'react';

export function useInspectorTagEdit(selectionKey: string, onRemove?: (id: string) => void | Promise<void | boolean>,
  onAdd?: (names: string[]) => void | Promise<boolean>,
  existing: readonly { id: string; name: string }[] = [],
) {
  const initial = () => ({ key: selectionKey, active: false, saving: false, removed: [] as string[], added: [] as string[] });
  const [state, setState] = useState(initial);
  const committing = useRef(false);
  if (state.key !== selectionKey) setState(initial());
  const active = state.key === selectionKey && state.active;
  function stage(current: typeof state, names: string[]) {
    const known = new Map(existing.map(tag => [tag.name.toLocaleLowerCase(), tag.id]));
    const added = new Map(current.added.map(name => [name.toLocaleLowerCase(), name]));
    const removed = new Set(current.removed);
    for (const name of names) {
      const key = name.toLocaleLowerCase();
      const id = known.get(key);
      if (id) removed.delete(id);
      else if (!added.has(key)) added.set(key, name);
    }
    return { ...current, added: [...added.values()], removed: [...removed] };
  }
  return {
    active,
    added: state.added,
    add: (names: string[]) => setState(current =>
      current.active && !current.saving && current.key === selectionKey ? stage(current, names) : current),
    discard: (name: string) => setState(current => ({
      ...current, added: current.added.filter(item => item !== name),
    })),
    saving: state.saving,
    removed: state.removed,
    begin: () => setState({ ...initial(), active: true }),
    cancel: () => { if (!state.saving) setState(initial()); },
    remove: (id: string) => {
      if (!active) { void onRemove?.(id); return; }
      if (!state.saving) setState(current => ({ ...current,
        removed: [...new Set([...current.removed, id])],
      }));
    },
    commit: async (names: string[] = []) => {
      if (!active || state.saving || committing.current) return;
      committing.current = true;
      const key = selectionKey;
      const draft = stage(state, names);
      setState({ ...draft, saving: true });
      try {
        if (draft.added.length && await onAdd?.(draft.added) === false) {
          setState(current => current.key === key ? { ...current, saving: false } : current);
          return;
        }
        setState(current => current.key === key ? { ...current, added: [] } : current);
        for (const id of draft.removed) {
          if (await onRemove?.(id) === false) {
            setState(current => current.key === key ? { ...current, saving: false } : current);
            return;
          }
          setState(current => current.key === key
            ? { ...current, removed: current.removed.filter(item => item !== id) } : current);
        }
        setState(current => current.key === key ? initial() : current);
      } catch {
        setState(current => current.key === key ? { ...current, saving: false } : current);
      } finally { committing.current = false; }
    },
  };
}
