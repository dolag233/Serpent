import { useMemo, useState, type ReactNode } from "react";
import { Icon } from "./Icons";

// Paths are a projection of existing names. No parent tag is implicitly assigned.
// Preserve legacy names containing empty segments as literal, selectable tags.
export function tagParts(name: string) {
  const parts = name.split("/");
  return parts.every(part => part.trim()) ? parts : [name];
}

interface Node<T> {
  path: string;
  children: Map<string, Node<T>>;
  value?: T;
}

export function tagRows<T extends { name: string }>(
  tags: readonly T[], folded: ReadonlySet<string>, enabled: boolean,
  compare?: (a: string, b: string) => number,
) {
  const values: T[] = [];
  const rows: { path: string; depth: number; branch: boolean; index: number }[] = [];
  if (!enabled || !tags.some(tag => tag.name.includes("/"))) {
    return { values: tags, rows: null };
  }
  const roots = new Map<string, Node<T>>();
  for (const tag of tags) {
    let level = roots;
    let path = "";
    for (const part of tagParts(tag.name)) {
      path = path ? path + "/" + part : part;
      let node = level.get(part);
      if (!node) {
        node = { path, children: new Map() };
        level.set(part, node);
      }
      level = node.children;
      if (path === tag.name) node.value = tag;
    }
  }
  function visit(level: Map<string, Node<T>>, depth: number) {
    const nodes = compare ? [...level.values()].sort((a, b) => compare(a.path, b.path)) : level.values();
    for (const { path, children, value } of nodes) {
      const branch = children.size > 0;
      rows.push({ path, depth, branch, index: value ? values.push(value) - 1 : -1 });
      if (branch && !folded.has(path)) visit(children, depth + 1);
    }
  }
  visit(roots, 0);
  return { values, rows };
}

export function useTagTree<T extends { name: string }>(
  tags: readonly T[], enabled: boolean, onToggle?: () => void, expandAll = false,
  compare?: (a: string, b: string) => number,
) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const { values, rows } = useMemo(() => tagRows(tags, expandAll ? new Set<string>() : folded, enabled, compare), [tags, folded, enabled, expandAll, compare]);
  function toggle(path: string) {
    setFolded(current => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    onToggle?.();
  }
  function render(option: (value: T, index: number) => ReactNode, draggable = false) {
    if (!rows) return values.map(option);
    return rows.map(({ path, depth, branch, index }) => (
      <div key={path} data-tag-path={draggable ? path : undefined} draggable={draggable || undefined} className={depth ? "tag-path-row" : "tag-path-row tag-path-root"} role="presentation"
        style={{ paddingInlineStart: Math.min(depth * 20, 84) }}>
        {branch ? (
          <button type="button" className="tag-path-toggle" aria-expanded={expandAll || !folded.has(path)} disabled={expandAll}
            data-hover-tip={path} aria-label={path} onMouseDown={e => e.preventDefault()} onClick={() => toggle(path)}>
            <Icon name="chevron-right" size={12} />
            {index < 0 && <><Icon name="tag" size={14} /><span>{path}</span></>}
          </button>
        ) : <span className="tag-path-spacer" />}
        {index >= 0 && option(values[index]!, index)}
      </div>
    ));
  }
  return { values, rows, folded, toggle, render };
}
