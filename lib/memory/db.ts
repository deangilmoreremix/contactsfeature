/**
 * Minimal structural type for a Supabase client so memory/voice/video/heatmap helpers can run with
 * either the shared client (lib/core/supabaseClient) or a server-side client injected by a
 * Netlify function. Kept loose on purpose: it only has to be a supabase-js client.
 */
export type DbClient = { from: (table: string) => any };
