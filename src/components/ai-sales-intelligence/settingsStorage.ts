import { supabase } from '../../lib/supabase';

/**
 * Per-user panel settings. The `user_ai_settings` table only stores model names, so these
 * UI preferences are kept per signed-in user in the browser.
 */
async function storageKey(name: string): Promise<string> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user?.id) throw new Error('Please sign in to save settings.');
  return `smartcrm:${name}:${session.user.id}`;
}

export async function loadPanelSettings<T extends object>(name: string, defaults: T): Promise<T> {
  try {
    const raw = localStorage.getItem(await storageKey(name));
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

/** Throws a user-presentable Error when settings cannot be saved. */
export async function savePanelSettings<T extends object>(name: string, value: T): Promise<void> {
  const key = await storageKey(name);
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new Error('Browser storage is unavailable, so settings could not be saved.');
  }
}
