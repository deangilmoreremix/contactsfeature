/**
 * Contact API service (src/services/contact-api.service.ts).
 *
 * Two modes are covered:
 *  - local fallback (no Supabase anon key): contacts live in (encrypted) localStorage, seeded with 7 sample contacts;
 *  - Supabase mode (anon key present): every operation goes through the Supabase client and errors propagate.
 * Validation uses the real validation service; cache, logger and the Supabase client are mocked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Contact } from '../types';

vi.mock('../services/http-client.service');
vi.mock('../services/cache.service');
vi.mock('../services/logger.service');

const newContact: Omit<Contact, 'id' | 'createdAt' | 'updatedAt'> = {
  firstName: 'Ada',
  lastName: 'Lovelace',
  name: 'Ada Lovelace',
  email: 'ada@analytical.io',
  phone: '+1 555 123 4567',
  title: 'Engineer',
  company: 'Analytical Engines',
  industry: 'Technology',
  avatarSrc: 'https://example.com/avatar.jpg',
  sources: ['Website'],
  interestLevel: 'medium',
  status: 'lead',
};

const blobText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsText(blob);
  });

async function loadApi(opts: { supabaseKey?: string; supabase?: unknown } = {}) {
  vi.resetModules();
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', opts.supabaseKey ?? '');
  vi.doMock('../services/supabaseClient', () => ({ supabase: opts.supabase ?? { from: vi.fn() } }));
  const mod = await import('../services/contact-api.service');
  return mod.contactAPI;
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Contact API service (local fallback mode)', () => {
  it('seeds the sample contacts on first use', async () => {
    const api = await loadApi();
    const res = await api.getContacts();
    expect(res.total).toBe(7);
    expect(res.contacts.map((c) => c.name)).toContain('Jane Doe');
    expect(res.hasMore).toBe(false);
  });

  describe('create', () => {
    it('stores a validated contact with a generated id and timestamps', async () => {
      const api = await loadApi();
      const created = await api.createContact(newContact);

      expect(created.id).toMatch(/^local-/);
      expect(created).toMatchObject({ firstName: 'Ada', email: 'ada@analytical.io' });
      expect(created.createdAt).toBeTruthy();

      const list = await api.getContacts();
      expect(list.total).toBe(8);
      expect(list.contacts.some((c) => c.id === created.id)).toBe(true);
    });

    it('rejects an invalid email and stores nothing', async () => {
      const api = await loadApi();
      await expect(api.createContact({ ...newContact, email: 'invalid-email' })).rejects.toThrow('Contact validation failed');
      expect((await api.getContacts()).total).toBe(7);
    });
  });

  describe('read', () => {
    it('retrieves a stored contact by id', async () => {
      const api = await loadApi();
      expect(await api.getContact('1')).toMatchObject({ id: '1', name: 'Jane Doe' });
    });

    it('throws for an unknown id', async () => {
      const api = await loadApi();
      await expect(api.getContact('nope')).rejects.toThrow('Contact with ID nope not found');
    });
  });

  describe('update', () => {
    it('applies a partial update and persists it', async () => {
      const api = await loadApi();
      const updated = await api.updateContact('2', { title: 'Staff Engineer' });

      expect(updated).toMatchObject({ id: '2', title: 'Staff Engineer', firstName: 'John' });
      expect(updated.updatedAt).not.toBe('2024-01-02T00:00:00Z');

      const reloaded = await loadApi();
      expect((await reloaded.getContacts()).contacts.find((c) => c.id === '2')?.title).toBe('Staff Engineer');
    });

    it('rejects empty updates and unknown ids', async () => {
      const api = await loadApi();
      await expect(api.updateContact('2', {})).rejects.toThrow('No updates provided');
      await expect(api.updateContact('nope', { title: 'x' })).rejects.toThrow('Contact with ID nope not found');
    });
  });

  describe('delete', () => {
    it('removes the contact', async () => {
      const api = await loadApi();
      await api.deleteContact('3');
      const list = await api.getContacts();
      expect(list.total).toBe(6);
      expect(list.contacts.some((c) => c.id === '3')).toBe(false);
    });

    it('throws for an unknown id', async () => {
      const api = await loadApi();
      await expect(api.deleteContact('nope')).rejects.toThrow('Contact with ID nope not found');
    });
  });

  describe('listing and filtering', () => {
    it('filters by status', async () => {
      const api = await loadApi();
      const res = await api.getContacts({ status: 'prospect' });
      expect(res.contacts.map((c) => c.id).sort()).toEqual(['1', '5', '7']);
      expect(res.total).toBe(3);
    });

    it('filters by interest level', async () => {
      const api = await loadApi();
      const res = await api.getContacts({ interestLevel: 'hot' });
      expect(res.contacts.map((c) => c.id).sort()).toEqual(['1', '3']);
    });

    it('treats "all" as no filter and filters by AI score presence', async () => {
      const api = await loadApi();
      expect((await api.getContacts({ status: 'all' })).total).toBe(7);
      expect((await api.getContacts({ hasAIScore: true })).total).toBe(5);
      expect((await api.getContacts({ hasAIScore: false })).total).toBe(2);
    });

    it('paginates and reports hasMore', async () => {
      const api = await loadApi();
      const page = await api.getContacts({ limit: 3, offset: 3 });
      expect(page.contacts).toHaveLength(3);
      expect(page).toMatchObject({ total: 7, limit: 3, offset: 3, hasMore: true });
      expect((await api.getContacts({ limit: 3, offset: 6 })).hasMore).toBe(false);
    });

    it('sorts ascending and descending', async () => {
      const api = await loadApi();
      const asc = await api.getContacts({ sortBy: 'name', sortOrder: 'asc' });
      expect(asc.contacts[0]?.name).toBe('Brooklyn Martinez');
      const desc = await api.getContacts({ sortBy: 'name', sortOrder: 'desc' });
      expect(desc.contacts[0]?.name).toBe('Sarah Johnson');
    });

    it('combines filters', async () => {
      const api = await loadApi();
      const res = await api.getContacts({ status: 'prospect', interestLevel: 'warm' });
      expect(res.contacts.map((c) => c.id).sort()).toEqual(['5', '7']);
    });
  });

  describe('search', () => {
    it.each([
      ['name', 'jane', ['1']],
      ['email', 'startup.io', ['4']],
      ['company', 'salesforce', ['3']],
    ])('matches on %s (case-insensitive)', async (_label, query, ids) => {
      const api = await loadApi();
      const res = await api.searchContacts(query);
      expect(res.contacts.map((c) => c.id)).toEqual(ids);
    });

    it('returns an empty page when nothing matches', async () => {
      const api = await loadApi();
      expect(await api.searchContacts('zzzzzz')).toMatchObject({ contacts: [], total: 0, hasMore: false });
    });
  });

  describe('batch operations', () => {
    it('creates several contacts at once', async () => {
      const api = await loadApi();
      const created = await api.createContactsBatch([
        newContact,
        { ...newContact, email: 'grace@navy.mil', firstName: 'Grace', lastName: 'Hopper', name: 'Grace Hopper' },
      ]);
      expect(created).toHaveLength(2);
      expect(created.every((c) => c.id.startsWith('batch-'))).toBe(true);
      expect((await api.getContacts()).total).toBe(9);
    });

    it('rejects empty batches and batches over 100 contacts', async () => {
      const api = await loadApi();
      await expect(api.createContactsBatch([])).rejects.toThrow('No contacts provided');
      await expect(api.createContactsBatch(Array.from({ length: 101 }, () => newContact))).rejects.toThrow('cannot exceed 100');
    });

    it('rejects the whole batch when any contact is invalid and reports which', async () => {
      const api = await loadApi();
      await expect(api.createContactsBatch([newContact, { ...newContact, email: 'bad' }])).rejects.toThrow(/Batch validation failed: Contact 2/);
      expect((await api.getContacts()).total).toBe(7);
    });

    it('updates several contacts and skips unknown ids', async () => {
      const api = await loadApi();
      const updated = await api.updateContactsBatch([
        { id: '1', data: { title: 'CMO' } },
        { id: 'nope', data: { title: 'x' } },
      ]);
      expect(updated).toHaveLength(1);
      expect(updated[0]).toMatchObject({ id: '1', title: 'CMO' });
    });
  });

  describe('export', () => {
    it('exports CSV with a header row and quoted commas', async () => {
      const api = await loadApi();
      await api.createContact({ ...newContact, company: 'Acme, Inc.' });
      const blob = await api.exportContacts({}, 'csv');
      const text = await blobText(blob);
      const lines = text.split('\n');

      expect(blob.type).toBe('text/csv');
      expect(lines[0]).toBe('id,firstName,lastName,email,phone,title,company,industry,interestLevel,status,aiScore');
      expect(lines).toHaveLength(9);
      expect(text).toContain('"Acme, Inc."');
    });

    it('exports JSON and respects filters', async () => {
      const api = await loadApi();
      const blob = await api.exportContacts({ status: 'prospect' }, 'json');
      const parsed = JSON.parse(await blobText(blob));
      expect(blob.type).toBe('application/json');
      expect(parsed).toHaveLength(3);
    });
  });

  it('re-seeds the sample contacts when stored data is corrupted', async () => {
    const api = await loadApi();
    await api.getContacts(); // seed
    localStorage.setItem('contacts', 'not-valid-ciphertext');
    const fresh = await loadApi();
    expect((await fresh.getContacts()).total).toBe(7);
  });
});

describe('Contact API service (Supabase mode)', () => {
  const row = { id: 'db-1', name: 'Ada Lovelace', email: 'ada@analytical.io', company: 'AE' };

  /** Chainable, awaitable fake of a supabase-js query builder. */
  function builder(result: unknown) {
    const b: any = {};
    for (const m of ['select', 'insert', 'update', 'delete', 'eq', 'or', 'order', 'range', 'not', 'is']) b[m] = vi.fn(() => b);
    b.single = vi.fn(async () => result);
    b.maybeSingle = vi.fn(async () => result);
    b.then = (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, fail);
    return b;
  }
  const withTable = (b: any) => ({ from: vi.fn(() => b) });

  it('creates a contact through the Supabase client', async () => {
    const b = builder({ data: row, error: null });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(b) });

    expect(await api.createContact(newContact)).toEqual(row);
    expect(b.insert).toHaveBeenCalledWith([expect.objectContaining({ email: 'ada@analytical.io' })]);
  });

  it('propagates the database error when creating fails (no local copy is made)', async () => {
    const b = builder({ data: null, error: new Error('duplicate key value') });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(b) });

    await expect(api.createContact(newContact)).rejects.toThrow('duplicate key value');
    expect(localStorage.getItem('contacts')).toBeNull();
  });

  it('reads one contact from Supabase and reports a missing row', async () => {
    const found = builder({ data: row, error: null });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(found) });
    expect(await api.getContact('db-1')).toEqual(row);
    expect(found.eq).toHaveBeenCalledWith('id', 'db-1');

    const missing = builder({ data: null, error: null });
    const api2 = await loadApi({ supabaseKey: 'anon', supabase: withTable(missing) });
    await expect(api2.getContact('db-2')).rejects.toThrow('Contact with ID db-2 not found');
  });

  it('deletes through Supabase, and reports when no row was deleted', async () => {
    const ok = builder({ data: [{ id: 'db-1' }], error: null });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(ok) });
    await expect(api.deleteContact('db-1')).resolves.toBeUndefined();
    expect(ok.delete).toHaveBeenCalled();
    expect(ok.eq).toHaveBeenCalledWith('id', 'db-1');

    const none = builder({ data: [], error: null });
    const api2 = await loadApi({ supabaseKey: 'anon', supabase: withTable(none) });
    await expect(api2.deleteContact('db-1')).rejects.toThrow('Contact with ID db-1 not found');

    const failing = builder({ data: null, error: new Error('permission denied') });
    const api3 = await loadApi({ supabaseKey: 'anon', supabase: withTable(failing) });
    await expect(api3.deleteContact('db-1')).rejects.toThrow('permission denied');
  });

  it('lists with server-side filters, paging and sorting', async () => {
    const b = builder({ data: [row], error: null, count: 12 });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(b) });

    const res = await api.getContacts({ status: 'lead', limit: 5, offset: 5, sortBy: 'name', sortOrder: 'asc' });

    expect(b.eq).toHaveBeenCalledWith('status', 'lead');
    expect(b.order).toHaveBeenCalledWith('name', { ascending: true });
    expect(b.range).toHaveBeenCalledWith(5, 9);
    expect(res).toMatchObject({ contacts: [row], total: 12, limit: 5, offset: 5, hasMore: true });
  });

  it('surfaces list errors instead of falling back to sample data', async () => {
    const b = builder({ data: null, error: new Error('connection refused'), count: null });
    const api = await loadApi({ supabaseKey: 'anon', supabase: withTable(b) });
    await expect(api.getContacts()).rejects.toThrow('connection refused');
  });
});
