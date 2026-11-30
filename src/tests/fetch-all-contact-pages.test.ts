import { describe, it, expect, vi } from 'vitest';
import { fetchAllContactPages } from '../lib/contacts/fetchAllContactPages';

const makeApi = (total: number) => vi.fn(async (f: { limit: number; offset: number }) => {
  const contacts = Array.from({ length: Math.max(0, Math.min(f.limit, total - f.offset)) }, (_, i) => ({ id: f.offset + i }));
  return { contacts, total, hasMore: f.offset + contacts.length < total };
});

describe('fetchAllContactPages', () => {
  it('loads every page when no page was requested (more than the API default of 50)', async () => {
    const api = makeApi(1234);
    const res = await fetchAllContactPages(api, {}, { pageSize: 500 });
    expect(res.contacts).toHaveLength(1234);
    expect(res.total).toBe(1234);
    expect(res.hasMore).toBe(false);
    expect(api.mock.calls.map((c) => [c[0].limit, c[0].offset])).toEqual([[500, 0], [500, 500], [500, 1000]]);
    expect(new Set(res.contacts.map((c: any) => c.id)).size).toBe(1234); // no overlap, no gaps
  });

  it('a small list is a single request', async () => {
    const api = makeApi(30);
    const res = await fetchAllContactPages(api, {});
    expect(res.contacts).toHaveLength(30);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('stops at the cap and reports hasMore', async () => {
    const api = makeApi(10_000);
    const res = await fetchAllContactPages(api, {}, { pageSize: 500, cap: 1500 });
    expect(res.contacts).toHaveLength(1500);
    expect(res.total).toBe(10_000);
    expect(res.hasMore).toBe(true);
  });

  it('an explicit limit/offset is one page, untouched', async () => {
    const api = makeApi(1000);
    const res = await fetchAllContactPages(api, { limit: 25, offset: 50 });
    expect(res.contacts).toHaveLength(25);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]![0]).toMatchObject({ limit: 25, offset: 50 });
  });

  it('passes other filters through on every page', async () => {
    const api = makeApi(700);
    await fetchAllContactPages(api, { search: 'ada' }, { pageSize: 500 });
    expect(api.mock.calls.every((c) => (c[0] as any).search === 'ada')).toBe(true);
  });
});
