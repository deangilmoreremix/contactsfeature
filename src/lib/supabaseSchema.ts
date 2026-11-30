/**
 * The Postgres schema SmartCRM's tables live in. `public` (default) for a dedicated Supabase project; set VITE_SUPABASE_SCHEMA=smartcrm
 * when SmartCRM shares a project with other apps (install the namespaced migrations from `scripts/namespace-sql.cjs`, and add the
 * schema to the project's API "Exposed schemas"). Server code reads SUPABASE_SCHEMA the same way.
 */
const raw = import.meta.env['VITE_SUPABASE_SCHEMA'];
export const SUPABASE_SCHEMA: string = (typeof raw === 'string' && raw.trim()) || 'public';
