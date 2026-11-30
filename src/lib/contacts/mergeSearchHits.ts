/** Server search hits appended after the local (Fuse) results, without repeating a contact the local search already found. */
export function mergeSearchHits<T extends { id: string }>(local: T[], server: T[]): T[] {
  if (server.length === 0) return local;
  const seen = new Set(local.map((c) => c.id));
  const extra = server.filter((c) => !seen.has(c.id));
  return extra.length === 0 ? local : [...local, ...extra];
}

export const SEARCH_MIN_CHARS = 2;
export const SEARCH_DEBOUNCE_MS = 300;
export const SEARCH_HIT_LIMIT = 100;
