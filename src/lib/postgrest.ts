/**
 * A value spliced into a PostgREST `or(...)` / `and(...)` filter string: double-quoted, with quote and backslash stripped,
 * so `,` `(` `)` `*` in user input cannot end the value or inject another condition.
 */
export function pgQuoted(value: unknown): string {
  return `"${String(value ?? '').replace(/["\\]/g, '')}"`;
}

/** `col.ilike."%term%"` for one column. */
export function ilikeContains(column: string, term: string): string {
  return `${column}.ilike.${pgQuoted(`%${term}%`)}`;
}
