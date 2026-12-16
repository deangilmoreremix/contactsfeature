import { describe, it, expect, vi, beforeEach } from 'vitest';

const getSession = vi.fn();
const api = {
  getContacts: vi.fn(),
  createContact: vi.fn(),
  updateContact: vi.fn(),
  deleteContacts: vi.fn(),
  clearAllContacts: vi.fn(),
  createContactsBatch: vi.fn(),
  searchContacts: vi.fn(),
  exportContacts: vi.fn()
};

vi.mock('../lib/supabase', () => ({ supabase: { auth: { getSession: (...a: unknown[]) => getSession(...a) } } }));
vi.mock('../services/contact-api.service', () => ({ contactAPI: api }));
vi.mock('../services/automation.service', () => ({
  automationService: { processContactAutomation: vi.fn().mockResolvedValue(undefined) }
}));

const realContact = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Real ${id}`, email: `${id}@example.com`, company: 'Acme', title: 'CEO',
  status: 'lead', interestLevel: 'medium', ...extra
});

async function freshStore() {
  vi.resetModules();
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
  const mod = await import('../hooks/useContactStore');
  return mod.useContactStore;
}

describe('useContactStore', () => {
  beforeEach(() => {
    Object.values(api).forEach(fn => fn.mockReset());
    getSession.mockReset();
    getSession.mockResolvedValue({ data: { session: { user: { id: 'u1' } } } });
  });

  it('loads contacts from the API for a signed-in user', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a'), realContact('b')], total: 2, hasMore: false });
    const store = await freshStore();
    await store.getState().ensureLoaded();
    const s = store.getState();
    expect(api.getContacts).toHaveBeenCalledTimes(1);
    expect(s.contacts.map(c => c.id)).toEqual(['a', 'b']);
    expect(s.isDemo).toBe(false);
    expect(s.hasLoaded).toBe(true);
  });

  it('shows labelled demo contacts when signed out, without calling the API', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const store = await freshStore();
    await store.getState().ensureLoaded();
    const s = store.getState();
    expect(api.getContacts).not.toHaveBeenCalled();
    expect(s.isDemo).toBe(true);
    expect(s.contacts.length).toBeGreaterThan(0);
    expect(s.contacts.every(c => c.isMockData === true)).toBe(true);
  });

  it('shows demo contacts when the signed-in user has none', async () => {
    api.getContacts.mockResolvedValue({ contacts: [], total: 0, hasMore: false });
    const store = await freshStore();
    await store.getState().ensureLoaded();
    expect(store.getState().isDemo).toBe(true);
  });

  it('surfaces a load failure instead of inventing contacts', async () => {
    api.getContacts.mockRejectedValue(new Error('boom'));
    const store = await freshStore();
    await store.getState().ensureLoaded();
    const s = store.getState();
    expect(s.error).toBeTruthy();
    expect(s.contacts).toEqual([]);
    expect(s.isDemo).toBe(false);
  });

  it('does not report a created contact when the API fails (no local fallback)', async () => {
    api.createContact.mockRejectedValue(new Error('insert failed'));
    const store = await freshStore();
    await expect(store.getState().createContact({ name: 'X' } as never)).rejects.toBeTruthy();
    expect(store.getState().contacts).toEqual([]);
  });

  it('replaces demo contacts with the first real contact', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    api.createContact.mockResolvedValue(realContact('new'));
    const store = await freshStore();
    await store.getState().ensureLoaded();
    await store.getState().createContact({ name: 'New' } as never);
    const s = store.getState();
    expect(s.isDemo).toBe(false);
    expect(s.contacts.map(c => c.id)).toEqual(['new']);
  });

  it('deletes real contacts through the API and demo contacts in memory only', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a'), realContact('b')], total: 2, hasMore: false });
    api.deleteContacts.mockResolvedValue(undefined);
    const store = await freshStore();
    await store.getState().ensureLoaded();
    await store.getState().deleteContacts(['a']);
    expect(api.deleteContacts).toHaveBeenCalledWith(['a']);
    expect(store.getState().contacts.map(c => c.id)).toEqual(['b']);
  });

  it('keeps the contact when the API delete fails', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a')], total: 1, hasMore: false });
    api.deleteContacts.mockRejectedValue(new Error('denied'));
    const store = await freshStore();
    await store.getState().ensureLoaded();
    await expect(store.getState().deleteContacts(['a'])).rejects.toThrow('denied');
    expect(store.getState().contacts.map(c => c.id)).toEqual(['a']);
  });

  it('edits demo contacts in memory without calling the API', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const store = await freshStore();
    await store.getState().ensureLoaded();
    const first = store.getState().contacts[0]!;
    await store.getState().updateContact(first.id, { notes: 'hello' });
    expect(api.updateContact).not.toHaveBeenCalled();
    expect(store.getState().contacts[0]!.notes).toBe('hello');
  });

  it('clears real contacts through the API', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a')], total: 1, hasMore: false });
    api.clearAllContacts.mockResolvedValue(undefined);
    const store = await freshStore();
    await store.getState().ensureLoaded();
    await store.getState().clearContacts();
    expect(api.clearAllContacts).toHaveBeenCalled();
    expect(store.getState().contacts).toEqual([]);
  });

  it('imports in chunks of 100 and reports partial failures', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a')], total: 1, hasMore: false });
    api.createContactsBatch
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => realContact(`i${i}`)))
      .mockRejectedValueOnce(new Error('batch 2 failed'));
    const store = await freshStore();
    await store.getState().ensureLoaded();
    const rows = Array.from({ length: 150 }, (_, i) => ({ firstName: 'F', lastName: String(i), email: `e${i}@x.com` }));
    const result = await store.getState().importContacts(rows);
    expect(api.createContactsBatch).toHaveBeenCalledTimes(2);
    expect(result.imported).toBe(100);
    expect(result.failed).toBe(50);
    expect(result.errors[0]).toContain('batch 2 failed');
  });

  it('throws when every import chunk fails', async () => {
    api.getContacts.mockResolvedValue({ contacts: [realContact('a')], total: 1, hasMore: false });
    api.createContactsBatch.mockRejectedValue(new Error('nope'));
    const store = await freshStore();
    await store.getState().ensureLoaded();
    await expect(store.getState().importContacts([{ firstName: 'A', lastName: 'B', email: 'a@b.co' }])).rejects.toThrow('nope');
    expect(store.getState().contacts.map(c => c.id)).toEqual(['a']);
  });
});
