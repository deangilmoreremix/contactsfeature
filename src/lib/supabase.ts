/**
 * Supabase Client Configuration
 * Centralized Supabase client setup with proper error handling
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_SCHEMA } from './supabaseSchema';

/** Untyped-schema client (no generated Database types): table rows are `any`, not `never`. */
export type AppSupabaseClient = SupabaseClient<any, 'public', any>;

// Environment variables
const supabaseUrl = import.meta.env['VITE_SUPABASE_URL'];
const supabaseAnonKey = import.meta.env['VITE_SUPABASE_ANON_KEY'];

// Track if client has been initialized
let supabaseInstance: AppSupabaseClient | null = null;
let placeholderInstance: AppSupabaseClient | null = null;

/** False when VITE_SUPABASE_* are missing (demo mode): realtime/presence must not try to connect. */
export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

/** Local stand-in for fetch when Supabase is not configured: no network, a clean 503 the callers already handle. */
export const notConfiguredFetch: typeof fetch = async () =>
  new Response(JSON.stringify({ message: 'Supabase is not configured', code: 'NOT_CONFIGURED' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });

// Create Supabase client with optimized settings - lazy initialization
function getSupabaseClient() {
  if (!supabaseUrl || !supabaseAnonKey) {
    // Return a mock client that won't crash the app
    // One shared instance: creating a client per property access opened a new realtime socket each time.
    if (!placeholderInstance) {
      placeholderInstance = createClient('https://placeholder.supabase.co', 'placeholder-key', {
        db: { schema: SUPABASE_SCHEMA as 'public' },
        auth: { autoRefreshToken: false, persistSession: false },
        // Demo mode: answer locally instead of sending requests to a host that does not exist.
        global: { fetch: notConfiguredFetch }
      });
    }
    return placeholderInstance;
  }
  
  if (!supabaseInstance) {
    supabaseInstance = createClient(supabaseUrl, supabaseAnonKey, {
      db: { schema: SUPABASE_SCHEMA as 'public' },
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true
      },
      global: {
        headers: {
          'X-Client-Info': 'smartcrm-web'
        }
      }
    });
  }
  
  return supabaseInstance;
}

export const supabase = new Proxy({} as AppSupabaseClient, {
  get(_, prop) {
    const client = getSupabaseClient();
    const value = (client as any)[prop];
    if (typeof value === 'function') {
      return value.bind(client);
    }
    return value;
  }
});

// Helper function to call Edge Functions with proper error handling
export async function callEdgeFunction(
  functionName: string,
  payload: any = {},
  options: {
    headers?: Record<string, string>;
    method?: 'POST' | 'GET' | 'PUT' | 'DELETE';
  } = {}
) {
  try {
    console.log(`Calling Edge Function: ${functionName}`, { payload });

    // Get current session for authentication
    const { data: { session } } = await supabase.auth.getSession();

    // Prepare headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...options.headers
    };

    // Add authorization if user is logged in
    if (session?.access_token) {
      headers['Authorization'] = `Bearer ${session.access_token}`;
    }

    // Call the Edge Function
    const { data, error } = await supabase.functions.invoke(functionName, {
      body: payload,
      headers,
      method: options.method || 'POST'
    });

    if (error) {
      console.error(`Edge Function ${functionName} error:`, error);
      throw new Error(error.message || `Failed to call ${functionName}`);
    }

    console.log(`Edge Function ${functionName} success:`, data);
    return data;

  } catch (error) {
    console.error(`Failed to call Edge Function ${functionName}:`, error);

    // Provide user-friendly error messages
    if (error instanceof Error) {
      if (error.message.includes('Failed to fetch')) {
        throw new Error('Network error: Please check your internet connection and try again.');
      }
      if (error.message.includes('401')) {
        throw new Error('Authentication required. Please sign in again.');
      }
      if (error.message.includes('403')) {
        throw new Error('Access denied. You may not have permission to perform this action.');
      }
      if (error.message.includes('500')) {
        throw new Error('Server error. Please try again later.');
      }
    }

    throw error;
  }
}

// Helper to check if user is authenticated
export async function isAuthenticated(): Promise<boolean> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    return !!session;
  } catch {
    return false;
  }
}

// Helper to get current user
export async function getCurrentUser() {
  try {
    const { data: { user } } = await supabase.auth.getUser();
    return user;
  } catch {
    return null;
  }
}

// Export types for better TypeScript support
export type { User, Session } from '@supabase/supabase-js';