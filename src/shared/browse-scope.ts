/**
 * Browse-scope fetch limits (Serpent-6w7n / 100k+ optimization).
 * One query returns every lightweight row or ID for the current scope;
 * thumbnails and heavy metadata stay on-demand. Raised from 50k to 1M so
 * 100k+ asset libraries are never silently truncated during Select-All,
 * Invert Selection, or BrowseSession ID snapshots.
 */
export const BROWSE_SCOPE_MAX_ASSETS = 1_000_000;
