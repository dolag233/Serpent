/**
 * Parse the comma-separated tag names accepted by batch tag assignment.
 * Empty entries are ignored and duplicate names are removed case-insensitively
 * while preserving the first spelling and input order.
 */
export function parseBatchTagNames(input: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of input.split(/[,，]/)) {
    const name = part.trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}
