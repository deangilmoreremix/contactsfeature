import { supabase } from '../../lib/supabase';

/**
 * Per-user panel settings, stored in `user_ai_settings.settings` (jsonb, one key per panel) in Supabase.
 * Migration: supabase/migrations/20260403000000_ai_settings_and_agents.sql
 *
 * The browser copy is only a cache / offline fallback and is reconciled like this:
 *  - save: the server is written first. On success the cache is refreshed. On failure the value is kept in the cache
 *    flagged `pendingSync` and the error is thrown so the UI can show it; the next load pushes it to the server.
 *  - load: the server wins unless the cache has a pending (unsynced) edit - or is an old unwrapped value from before
 *    settings were stored server-side - in which case that local value is pushed to the server first.
 *  - if the server cannot be read, the cached copy is returned together with a warning (never silently).
 */

interface CacheEntry<T> {
  value: T;
  updatedAt: string;
  pendingSync: boolean;
}

export interface LoadedSettings<T> {
  value: T;
  source: 'server' | 'cache' | 'defaults';
  /** Set when the value shown may differ from the server's; the UI should display it. */
  warning?: string;
}

async function currentUserId(): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user?.id) throw new Error('Please sign in to save settings.');
  return session.user.id;
}

const cacheKey = (name: string, userId: string) => `smartcrm:${name}:${userId}`;

function readCache<T extends object>(name: string, userId: string): CacheEntry<T> | null {
  try {
    const raw = localStorage.getItem(cacheKey(name, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if ('value' in parsed && 'updatedAt' in parsed) return parsed as CacheEntry<T>;
    // Legacy format: the bare settings object that used to be the only copy. Treat it as an unsynced edit.
    return { value: parsed as T, updatedAt: new Date(0).toISOString(), pendingSync: true };
  } catch {
    return null;
  }
}

function writeCache<T>(name: string, userId: string, entry: CacheEntry<T>): void {
  try {
    localStorage.setItem(cacheKey(name, userId), JSON.stringify(entry));
  } catch {
    /* cache only: a full or blocked storage must not fail a successful server save */
  }
}

async function readServerSettings(userId: string): Promise<Record<string, any>> {
  const { data, error } = await supabase
    .from('user_ai_settings')
    .select('settings')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const settings = (data as { settings?: unknown } | null)?.settings;
  return settings && typeof settings === 'object' ? (settings as Record<string, any>) : {};
}

async function writeServerSettings(userId: string, name: string, value: object): Promise<void> {
  const current = await readServerSettings(userId);
  // The generated DB types do not know user_ai_settings.settings yet (added by the 20260403000000 migration).
  const { error } = await (supabase.from('user_ai_settings') as any)
    .upsert(
      { user_id: userId, settings: { ...current, [name]: value }, updated_at: new Date().toISOString() },
      { onConflict: 'user_id' }
    );
  if (error) throw new Error(error.message);
}

export async function loadPanelSettings<T extends object>(name: string, defaults: T): Promise<LoadedSettings<T>> {
  const userId = await currentUserId();
  const cached = readCache<T>(name, userId);

  let server: Record<string, any>;
  try {
    server = await readServerSettings(userId);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    if (cached) {
      return {
        value: { ...defaults, ...cached.value },
        source: 'cache',
        warning: `Could not load your saved settings from your account (${reason}). Showing the copy stored on this device.`,
      };
    }
    throw new Error(`Could not load your settings: ${reason}`);
  }

  if (cached?.pendingSync) {
    const local = { ...defaults, ...cached.value };
    try {
      await writeServerSettings(userId, name, local);
      writeCache(name, userId, { value: local, updatedAt: new Date().toISOString(), pendingSync: false });
      return { value: local, source: 'server' };
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'unknown error';
      return {
        value: local,
        source: 'cache',
        warning: `Your last changes are only stored on this device and could not be synced to your account yet (${reason}).`,
      };
    }
  }

  const remote = server[name];
  if (remote && typeof remote === 'object') {
    const value = { ...defaults, ...(remote as T) };
    writeCache(name, userId, { value, updatedAt: new Date().toISOString(), pendingSync: false });
    return { value, source: 'server' };
  }
  return { value: defaults, source: 'defaults' };
}

/** Saves to the user's account. Throws a user-presentable Error when the server save fails. */
export async function savePanelSettings<T extends object>(name: string, value: T): Promise<void> {
  const userId = await currentUserId();
  try {
    await writeServerSettings(userId, name, value);
  } catch (err) {
    writeCache(name, userId, { value, updatedAt: new Date().toISOString(), pendingSync: true });
    const reason = err instanceof Error ? err.message : 'unknown error';
    throw new Error(`Could not save to your account: ${reason}. Your changes are kept on this device and will sync the next time settings load.`);
  }
  writeCache(name, userId, { value, updatedAt: new Date().toISOString(), pendingSync: false });
}
