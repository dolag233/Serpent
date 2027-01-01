export interface TagBranchMove { from: string; to: string }

export function inTagBranch(path: string, root: string) {
  return path === root || path.startsWith(root + "/");
}

/** Moving a selected parent already moves all its selected children. */
export function tagReparentMoves(paths: readonly string[], parent: string): TagBranchMove[] {
  const selected = new Set(paths);
  const moves: TagBranchMove[] = [];
  for (const from of selected) {
    if (inTagBranch(parent, from)) return [];
    let pos = from.indexOf("/");
    while (pos >= 0 && !selected.has(from.slice(0, pos))) pos = from.indexOf("/", pos + 1);
    if (pos >= 0) continue;
    const leaf = from.slice(from.lastIndexOf("/") + 1);
    const to = parent ? parent + "/" + leaf : leaf;
    if (to !== from) moves.push({ from, to });
  }
  return moves;
}

export function movedTagPath(path: string, moves: readonly TagBranchMove[]) {
  const move = moves.find(item => inTagBranch(path, item.from));
  return move ? move.to + path.slice(move.from.length) : path;
}

// Match SQLite NOCASE, which folds ASCII only.
const fold = (name: string) => name.replace(/[A-Z]/g, c => c.toLowerCase());

/** Reject collisions with virtual parents too. Reparenting never merges trees. */
export function planTagBranches(tags: readonly { name: string; tagId: string }[], moves: readonly TagBranchMove[]) {
  const changes: {tagId: string; name: string}[] = [];
  const destinations = new Set<string>();
  const occupied = new Set<string>();
  for (const { name } of tags) {
    const parts = fold(name).split("/");
    let path = "";
    for (const part of parts) {
      path = path ? path + "/" + part : part;
      occupied.add(path);
    }
  }
  for (const {from, to} of moves) {
    const dest = fold(to);
    if (!from || !to || to.trim() !== to || to.split("/").some(p => !p.trim()) ||
        inTagBranch(dest, fold(from)) && dest !== fold(from) ||
        moves.some(m => m.from !== from && (inTagBranch(from, m.from) || inTagBranch(to, m.from) || inTagBranch(to, m.to)))) return null;
    if (destinations.has(dest) || (dest !== fold(from) && occupied.has(dest))) return null;
    destinations.add(dest);
  }
  const sources = new Map(moves.map(move => [move.from, move.to]));
  if (sources.size !== moves.length) return null;
  const found = new Set<string>();
  for (const tag of tags) {
    let root = tag.name;
    while (root && !sources.has(root)) root = root.substring(0, root.lastIndexOf("/"));
    if (!root) continue;
    found.add(root);
    const name = sources.get(root)! + tag.name.slice(root.length);
    if (name.length > 255) return null;
    changes.push({ tagId: tag.tagId, name });
  }
  return found.size === moves.length && changes.length ? changes : null;
}
