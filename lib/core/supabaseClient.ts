import { createClient } from "@supabase/supabase-js";
import { requireEnv } from "./env";

const rawSchema = import.meta.env['VITE_SUPABASE_SCHEMA'];
const SCHEMA = ((typeof rawSchema === 'string' && rawSchema.trim()) || 'public') as 'public';

const SUPABASE_URL = requireEnv("VITE_SUPABASE_URL");
const SUPABASE_SERVICE_KEY = requireEnv("VITE_SUPABASE_ANON_KEY");

// Create client with fallback for demo mode
export const supabase = SUPABASE_URL && SUPABASE_SERVICE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      db: { schema: SCHEMA },
      auth: {
        persistSession: false
      }
    })
  : createClient('https://placeholder.supabase.co', 'placeholder-key', {
      db: { schema: SCHEMA },
      auth: {
        persistSession: false
      }
    });
