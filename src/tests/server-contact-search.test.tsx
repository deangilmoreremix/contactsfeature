import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { pgQuoted, ilikeContains } from '../lib/postgrest';
import { mergeSearchHits } from '../lib/contacts/mergeSearchHits';

const orArgs: string[] = [];
vi.mock('../services/supabaseClient', () => {
  const chain: any = {};
  for (const m of ['select', 'is', 'not', 'eq', 'order', 'range']) chain[m] = () => chain;
  chain.or = (s: string) => { orArgs.push(s); return chain; };
  chain.then = (res: any) => Promise.resolve({ data: [], error: null, count: 0 }).then(res);
  return { supabase: { from: () => chain } };
});
vi.mock('../services/cache.service', () => ({
  cacheService: { getContactList: () => null, setContact: vi.fn(), deleteByTag: vi.fn(), invalidateAllContacts: vi.fn(), get: vi.fn(), set: vi.fn(), setContactList: vi.fn() },
}));
vi.mock('../services/logger.service', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { contactAPI } from '../services/contact-api.service';
import { useServerContactSearch } from '../hooks/useServerContactSearch';

describe('PostgREST value quoting', () => {
  it('keeps , ( ) * and quotes inside ONE quoted value and strips quote/backslash', () => {
    expect(pgQuoted('a,b)c(d*e')).toBe('"a,b)c(d*e"');
    expect(pgQuoted('x"y\\z')).toBe('"xyz"');
    expect(pgQuoted(null)).toBe('""');
    expect(ilikeContains('name', 'ada,lovelace')).toBe('name.ilike."%ada,lovelace%"');
  });

  it('the Supabase list query sends a search term with filter syntax as a single quoted value per column', async () => {
    (contactAPI as any).supabaseKey = 'k';
    (contactAPI as any).isMockMode = false;
    orArgs.length = 0;
    await contactAPI.getContacts({ search: 'x),email.eq.a@b.io,(y', limit: 10, offset: 0 });
    expect(orArgs).toHaveLength(1);
    expect(orArgs[0]).toBe(
      'name.ilike."%x),email.eq.a@b.io,(y%",email.ilike."%x),email.eq.a@b.io,(y%",company.ilike."%x),email.eq.a@b.io,(y%"',
    );
  });
});

describe('mergeSearchHits', () => {
  it('appends server hits the local search did not find, never repeats one, keeps local order', () => {
    const local = [{ id: 'b' }, { id: 'a' }];
    expect(mergeSearchHits(local, [{ id: 'a' }, { id: 'z' }, { id: 'y' }]).map((c) => c.id)).toEqual(['b', 'a', 'z', 'y']);
    expect(mergeSearchHits(local, [])).toBe(local);
    expect(mergeSearchHits(local, [{ id: 'a' }])).toBe(local);
  });
});

describe('useServerContactSearch', () => {
  const search = vi.fn();
  beforeEach(() => { vi.useFakeTimers(); search.mockReset(); (contactAPI as any).searchContacts = search; });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing when the list is not capped or the term is too short', async () => {
    const { result, rerender } = renderHook(({ t, e }) => useServerContactSearch(t, e), { initialProps: { t: 'ada', e: false } });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(search).not.toHaveBeenCalled();
    rerender({ t: 'a', e: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(search).not.toHaveBeenCalled();
    expect(result.current.hits).toEqual([]);
  });

  it('searches the server once, debounced, when capped and the term is long enough', async () => {
    search.mockResolvedValue({ contacts: [{ id: 'far-away' }], total: 1, limit: 100, offset: 0, hasMore: false });
    const { result, rerender } = renderHook(({ t }) => useServerContactSearch(t, true), { initialProps: { t: 'ad' } });
    rerender({ t: 'ada' });
    rerender({ t: 'adal' }); // typing fast: only the last term is searched
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith('adal', { limit: 100, offset: 0 });
    expect(result.current.hits.map((c) => c.id)).toEqual(['far-away']);
    expect(result.current.searching).toBe(false);
  });

  it('drops a stale answer when the term changed meanwhile, and survives a failed search', async () => {
    let resolveFirst: (v: any) => void = () => {};
    search.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));
    const { result, rerender } = renderHook(({ t }) => useServerContactSearch(t, true), { initialProps: { t: 'old' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    search.mockRejectedValueOnce(new Error('boom'));
    rerender({ t: 'new' });
    await act(async () => { resolveFirst({ contacts: [{ id: 'stale' }], total: 1, limit: 100, offset: 0, hasMore: false }); await vi.advanceTimersByTimeAsync(400); });
    expect(result.current.hits).toEqual([]);
  });
});
