/** Shift stays anchored while the target moves in either direction. */
export function visibleRange(order: readonly string[], anchor: string | null, target: string) {
  if (!anchor) return null;
  const start = order.indexOf(anchor);
  const end = order.indexOf(target);
  if (start < 0 || end < 0) return null;
  return order.slice(Math.min(start, end), Math.max(start, end) + 1);
}
