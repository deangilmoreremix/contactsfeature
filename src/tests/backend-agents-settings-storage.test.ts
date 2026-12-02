import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  server: null as any,            // stored user_ai_settings.settings (null = no row)
  readError: null as string | null,
  writeError: null as string | null,
  upserts: [] as any[],
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            state.readError ? { data: null, error: { message: state.readError } } : { data: state.server ? { settings: state.server } : null, error: null },
        }),
      }),
      upsert: async (row: any) => {
        if (state.writeError) return { error: { message: state.writeError } };
        state.upserts.push(row);
        state.server = row.settings;
        return { error: null };
      },
    }),
  },
}));

import { loadPanelSettings, savePanelSettings } from '../components/ai-sales-intelligence/settingsStorage';

const defaults = { a: 1, b: 'x' };
const key = 'smartcrm:ai_settings:user-1';

beforeEach(() => {
  state.server = null;
  state.readError = null;
  state.writeError = null;
  state.upserts = [];
  localStorage.clear();
});

describe('panel settings storage (Supabase with browser cache)', () => {
  it('saves to the server first, keeps other panels\' keys and refreshes the cache', async () => {
    state.server = { sdr_autopilot_settings: { enabled: true } };
    await savePanelSettings('ai_settings', { a: 2 });
    expect(state.upserts[0]).toMatchObject({ user_id: 'user-1', settings: { sdr_autopilot_settings: { enabled: true }, ai_settings: { a: 2 } } });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ value: { a: 2 }, pendingSync: false });
  });

  it('a failed server save throws the real error and keeps the value flagged for sync', async () => {
    state.writeError = 'column "settings" does not exist';
    await expect(savePanelSettings('ai_settings', { a: 3 })).rejects.toThrow(/column "settings" does not exist/);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ value: { a: 3 }, pendingSync: true });
  });

  it('load: the server value wins over a synced cache and is merged with defaults', async () => {
    localStorage.setItem(key, JSON.stringify({ value: { a: 9 }, updatedAt: 'x', pendingSync: false }));
    state.server = { ai_settings: { a: 5 } };
    const loaded = await loadPanelSettings('ai_settings', defaults);
    expect(loaded).toEqual({ value: { a: 5, b: 'x' }, source: 'server' });
  });

  it('load: a pending local edit is pushed to the server and returned', async () => {
    localStorage.setItem(key, JSON.stringify({ value: { a: 7 }, updatedAt: 'x', pendingSync: true }));
    state.server = { ai_settings: { a: 1 } };
    const loaded = await loadPanelSettings('ai_settings', defaults);
    expect(loaded.value).toEqual({ a: 7, b: 'x' });
    expect(state.server.ai_settings).toEqual({ a: 7, b: 'x' });
    expect(JSON.parse(localStorage.getItem(key)!).pendingSync).toBe(false);
  });

  it('load: legacy browser-only settings are migrated to the server', async () => {
    localStorage.setItem(key, JSON.stringify({ a: 4 }));
    const loaded = await loadPanelSettings('ai_settings', defaults);
    expect(loaded.value).toEqual({ a: 4, b: 'x' });
    expect(state.server.ai_settings).toEqual({ a: 4, b: 'x' });
  });

  it('load: when the server cannot be read it returns the cache with a visible warning', async () => {
    localStorage.setItem(key, JSON.stringify({ value: { a: 6 }, updatedAt: 'x', pendingSync: false }));
    state.readError = 'network down';
    const loaded = await loadPanelSettings('ai_settings', defaults);
    expect(loaded.source).toBe('cache');
    expect(loaded.warning).toMatch(/network down/);
    expect(loaded.value.a).toBe(6);
  });

  it('load: with no server and no cache it throws instead of silently using defaults', async () => {
    state.readError = 'permission denied';
    await expect(loadPanelSettings('ai_settings', defaults)).rejects.toThrow(/permission denied/);
  });

  it('load: nothing stored anywhere returns defaults', async () => {
    expect(await loadPanelSettings('ai_settings', defaults)).toEqual({ value: defaults, source: 'defaults' });
  });
});
