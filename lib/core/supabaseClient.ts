import { createClient } from "@supabase/supabase-js";
import { getEnv, requireEnv } from "./env";

// lib/ runs server-side only (Netlify functions, autopilot, cron). It uses the service-role key: the anon key cannot
// write queued emails / agent rows now that end-user writes are restricted by RLS, and ownership is enforced in code
// (see toolContextFor / openaiFunctionRouter). Never import this module from browser code.
const SUPABASE_URL = getEnv("SUPABASE_URL") || requireEnv("VITE_SUPABASE_URL");
const SUPABASE_SERVICE_KEY = requireEnv("SUPABASE_SERVICE_ROLE_KEY");

// Create client with fallback for demo mode
export const supabase = SUPABASE_URL && SUPABASE_SERVICE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: {
        persistSession: false
      }
    })
  : createClient('https://placeholder.supabase.co', 'placeholder-key', {
      auth: {
        persistSession: false
      }
    });
