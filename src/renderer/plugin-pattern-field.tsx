import { useLayoutEffect, useRef } from 'react';
import type { PluginWidgetNode, PluginWidgetValue } from '../shared/plugin-widget-ir';
import { Icon } from './Icons';
import { useLocale } from './i18n';
import { PluginWidgetSelect } from './plugin-widget-select';
import { Field } from './ui/primitives/Field';
import './plugin-pattern-field.css';

type TextNode = Extract<PluginWidgetNode, { type: 'text' }>;
type SelectNode = Extract<PluginWidgetNode, { type: 'select' }>;

// Recognise the paired name pattern and insertion menu, never arbitrary text fields.
export function namingFields(children: readonly PluginWidgetNode[]) {
  const pattern = children.find((node): node is TextNode => node.type === 'text' && node.id === 'pattern');
  if (!pattern || pattern.multiline || pattern.disabled || pattern.readOnly) return;
  for (const row of children) {
    if (row.type !== 'row') continue;
    const insert = row.children.find((node): node is SelectNode =>
      node.type === 'select' && node.id === 'insert-pattern');
    if (insert && insert.value === 'none' && insert.options.some(o => /^%N+$/.test(o.value))
      && ['*', '%D'].every(token => insert.options.some(o => o.value === token))) {
      return { pattern, insert, row };
    }
  }
}

// The plugin stores one string setting. Only pre-block rules use placeholder syntax.
// The colon cannot occur in a valid legacy filename. Odd slots are explicit variables.
const prefix = ':blocks:1:';
export function splitPattern(value: string): string[] {
  if (!value.startsWith(prefix)) return value.split(/(%N+|%D{1,3}|%T|\*|＊|\{n\}|\{name\})/g);
  try {
    const parts: unknown = JSON.parse(value.slice(prefix.length));
    if (Array.isArray(parts) && parts.length % 2 && parts.every((item, i) =>
      typeof item === 'string' && (!(i % 2) || /^(?:%N+|%D{1,3}|%T|\*|＊|\{n\}|\{name\})$/.test(item)))) return parts;
  } catch { /* Malformed data should never become active variables. */ }
  return [value];
}

export function encodePattern(parts: string[]) {
  return prefix + JSON.stringify(parts);
}

export function PluginPatternField({ field, insert, value, change, siblings }: {
  field: TextNode;
  insert: SelectNode;
  value: string;
  change: (id: string, value: PluginWidgetValue) => void;
  siblings: React.ReactNode;
}) {
  const en = useLocale().locale === 'en';
  const parts = splitPattern(value);
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const drag = useRef<number | null>(null);
  const cursor = useRef<{ index: number; start: number; end: number } | null>(null);
  const focus = useRef<{ index: number; offset: number } | null>(null);
  const label = (token: string) => {
    if (token === '%T') return en ? 'Tags' : '标签';
    if (token.startsWith('%D')) return en ? 'Date' : '日期';
    if (token.startsWith('%N') || token === '{n}') return en ? 'Number' : '编号';
    return en ? 'Original name' : '原名';
  };
  useLayoutEffect(() => {
    const target = focus.current;
    if (!target) return;
    focus.current = null;
    const input = inputs.current.get(target.index);
    input?.focus();
    input?.setSelectionRange(target.offset, target.offset);
  }, [value]);

  function update(next: string[], index: number, offset: number) {
    focus.current = { index, offset };
    cursor.current = null;
    change(field.id, encodePattern(next));
  }
  function insertToken(token: string) {
    if (token === 'none') return;
    const spot = cursor.current;
    const index = spot?.index ?? parts.length - 1;
    const text = parts[index] ?? '';
    const next = [...parts];
    next.splice(index, 1, text.slice(0, spot?.start ?? text.length), token, text.slice(spot?.end ?? text.length));
    update(next, index + 2, 0);
  }
  function remove(index: number) {
    const next = [...parts];
    const left = parts[index - 1]!;
    next.splice(index - 1, 3, left + parts[index + 1]!);
    update(next, index - 1, left.length);
  }
  function move(from: number, to: number) {
    if (from === to || to < 1 || to >= parts.length || !parts[from]) return;
    const token = parts[from];
    // Move through the variable slots, keeping separators in place.
    const tokens = parts.filter((_, i) => i % 2 === 1);
    tokens.splice((from - 1) / 2, 1);
    tokens.splice((to - 1) / 2, 0, token!);
    const reordered = parts.map((text, i) => i % 2 ? tokens[(i - 1) / 2] : text);
    update(reordered, to + 1, 0);
  }
  return <>
    <Field className="plugin-pattern" label={field.label} htmlFor={field.id} description={field.description}>
      <div className="plugin-pattern-line" onClick={event => {
        if (event.target === event.currentTarget) inputs.current.get(parts.length - 1)?.focus();
      }}>
        {parts.map((part, index) => {
          if (index % 2) {
            const title = label(part);
            const hint = insert.options.find(item => item.value === part)?.label ?? title;
            return <span key={index} className="ui-status-badge plugin-pattern-chip"
              draggable data-hover-tip={hint} onDragStart={event => {
                drag.current = index;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-serpent-pattern', String(index));
              }} onDragEnd={() => { drag.current = null; }}
              onDragOver={event => { if (drag.current !== null) event.preventDefault(); }}
              onDrop={event => {
                if (drag.current === null) return;
                event.preventDefault();
                move(drag.current, index);
                drag.current = null;
              }}>
              {title}
              <button type="button" aria-label={en ? 'Remove ' + title : '移除' + title}
                onClick={() => remove(index)}
                onKeyDown={event => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                  event.preventDefault();
                  move(index, index + (event.key === 'ArrowLeft' ? -2 : 2));
                }}>
                <Icon name="close" size={12} />
              </button>
            </span>;
          }

          return <input key={index}
            ref={element => { if (element) inputs.current.set(index, element); else inputs.current.delete(index); }}
            id={index === 0 ? field.id : undefined}
            aria-label={index === 0 ? field.label : (en ? 'Text after ' : '文字 · ') + label(parts[index - 1]!)}
            value={part} spellCheck={false}
            onFocus={event => {
              const input = event.currentTarget;
              cursor.current = { index, start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 };
            }}
            onSelect={event => {
              const input = event.currentTarget;
              cursor.current = { index, start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 };
            }}
            onChange={event => {
              const input = event.currentTarget;
              const next = [...parts];
              next[index] = input.value;
              cursor.current = { index, start: input.selectionStart ?? 0, end: input.selectionEnd ?? 0 };
              change(field.id, encodePattern(next));
            }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              const { selectionStart, selectionEnd } = event.currentTarget;
              if (selectionStart !== selectionEnd) return;
              if (event.key === 'Backspace' && !selectionStart && index > 0) {
                event.preventDefault();
                remove(index - 1);
              } else if (event.key === 'Delete' && selectionStart === part.length && index + 1 < parts.length) {
                event.preventDefault();
                remove(index + 1);
              }
            }}
          />;
        })}
      </div>
    </Field>
    <div className="plugin-widget-row">
      <PluginWidgetSelect {...insert} disabled={insert.disabled || parts.length >= 257} onValueChange={insertToken} />
      {siblings}
    </div>
  </>;
}
