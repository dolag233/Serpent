import { useEffect, useLayoutEffect, useRef } from 'react';

import { isImeKeyboardEvent } from './ime-safe-dismiss';

/**
 * Canonical Escape dismissal hierarchy (UI direction 0009).
 * Every Escape key press dismisses strictly ONE (the highest-priority active) layer.
 */
export type EscapeLayerTier =
  | 'inline-capture'
  | 'popover'
  | 'nested-dialog'
  | 'dialog-subview'
  | 'app-dialog'
  | 'workspace-surface';

const TIER_PRIORITY: Readonly<Record<EscapeLayerTier, number>> = {
  'inline-capture': 600,
  popover: 500,
  'nested-dialog': 400,
  'dialog-subview': 300,
  'app-dialog': 200,
  'workspace-surface': 100,
};

export type EscapeLayerHandler = (event: KeyboardEvent) => boolean | void;

interface EscapeLayerEntry {
  readonly id: number;
  readonly tier: EscapeLayerTier;
  readonly order: number;
  readonly handlerRef: { current: EscapeLayerHandler };
}

let nextId = 1;
let nextOrder = 1;
const entries = new Map<number, EscapeLayerEntry>();
const handledEvents = new WeakSet<Event>();
let listenerAttached = false;

function handleEscapeCapture(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return;
  if (handledEvents.has(event)) return;
  if (isImeKeyboardEvent(event)) return;
  if (entries.size === 0) return;

  const sorted = [...entries.values()].sort((left, right) => {
    const priorityDiff = TIER_PRIORITY[right.tier] - TIER_PRIORITY[left.tier];
    if (priorityDiff !== 0) return priorityDiff;
    return right.order - left.order;
  });

  for (const entry of sorted) {
    const handled = entry.handlerRef.current(event);
    if (handled === false) continue;
    handledEvents.add(event);
    event.preventDefault();
    event.stopPropagation();
    return;
  }
}

function attachListenerIfNeeded(): void {
  if (listenerAttached || entries.size === 0) return;
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleEscapeCapture, true);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', handleEscapeCapture, true);
  }
  listenerAttached = true;
}

function detachListenerIfIdle(): void {
  if (!listenerAttached || entries.size > 0) return;
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleEscapeCapture, true);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', handleEscapeCapture, true);
  }
  listenerAttached = false;
}

export function registerEscapeLayer(
  tier: EscapeLayerTier,
  handlerRef: { current: EscapeLayerHandler },
): () => void {
  const id = nextId++;
  const order = nextOrder++;
  entries.set(id, { id, tier, order, handlerRef });
  attachListenerIfNeeded();
  return () => {
    entries.delete(id);
    detachListenerIfIdle();
  };
}

/**
 * Registers an active Escape dismissal layer for this component while `active` is true.
 * Returning `false` from `onEscape` lets the next lower layer handle the event.
 */
export function useEscapeLayer(
  active: boolean,
  tier: EscapeLayerTier,
  onEscape: EscapeLayerHandler,
): void {
  const handlerRef = useRef<EscapeLayerHandler>(onEscape);
  useLayoutEffect(() => {
    handlerRef.current = onEscape;
  });

  useEffect(() => {
    if (!active) return undefined;
    return registerEscapeLayer(tier, handlerRef);
  }, [active, tier]);
}

/** Test-only diagnostic helper. */
export function activeEscapeLayerCount(): number {
  return entries.size;
}
