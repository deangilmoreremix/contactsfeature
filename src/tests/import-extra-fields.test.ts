/** Fields mapped in the import wizard (extra emails/phones, links, address, ...) must reach persistence, not just the preview. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { projectImportedContact } from '../lib/import/projectImportedContact';

const inserts: any[][] = [];
vi.mock('../services/supabaseClient', () => {
  const chain: any = {
    insert: (rows: any[]) => { inserts.push(rows); chain._rows = rows; return chain; },
    select: () => Promise.resolve({
      data: (chain._rows || []).map((r: any, i: number) => ({ id: `db-${i}`, ...r })),
      error: null,
    }),
  };
  return { supabase: { from: () => chain } };
});
vi.mock('../services/cache.service', () => ({
  cacheService: { setContact: vi.fn(), deleteByTag: vi.fn(), invalidateAllContacts: vi.fn(), get: vi.fn(), set: vi.fn() },
}));
vi.mock('../services/logger.service', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

const row = {
  firstName: 'Ada', lastName: 'Lovelace', email: 'ada@acme.com', company: 'Acme', title: 'CTO',
  additionalEmails: [{ label: 'Work', value: 'ada@work.io' }],
  additionalPhones: [{ label: 'Mobile', value: '+1 555 000 1111' }],
  links: [{ label: 'Website', url: 'https://ada.dev' }],
  address: { city: 'London', country: 'UK' },
  socialProfiles: { linkedin: 'https://linkedin.com/in/ada' }, customFields: { Plan: 'Pro' },
};

describe('projectImportedContact', () => {
  it('keeps every mapped extra field and the basic ones', () => {
    const out = projectImportedContact(row);
    expect(out).toMatchObject({ firstName: 'Ada', email: 'ada@acme.com', status: 'lead', interestLevel: 'medium', sources: ['Manual Import'] });
    expect(out['additionalEmails']).toEqual(row.additionalEmails);
    expect(out['additionalPhones']).toEqual(row.additionalPhones);
    expect(out['links']).toEqual(row.links);
    expect(out['address']).toEqual(row.address);
    expect(out['socialProfiles']).toEqual(row.socialProfiles);
    expect(out['customFields']).toEqual(row.customFields);
  });

  it('omits extras that are empty so nothing blank is written', () => {
    const out = projectImportedContact({ firstName: 'Bo', additionalEmails: [], links: [], address: {}, customFields: {} });
    expect(Object.keys(out)).not.toContain('additionalEmails');
    expect(Object.keys(out)).not.toContain('links');
    expect(Object.keys(out)).not.toContain('address');
    expect(Object.keys(out)).not.toContain('customFields');
  });
});

describe('createContactsBatch (database path)', () => {
  beforeEach(() => { inserts.length = 0; });

  it('writes the snake_case composite columns and returns camelCase contacts', async () => {
    const { contactAPI } = await import('../services/contact-api.service');
    (contactAPI as any).supabaseKey = 'k';
    (contactAPI as any).isMockMode = false;
    const created = await contactAPI.createContactsBatch([projectImportedContact(row)] as any);
    const sent = inserts[0]![0];
    expect(sent.additional_emails).toEqual(row.additionalEmails);
    expect(sent.additional_phones).toEqual(row.additionalPhones);
    expect(sent.links).toHaveLength(1); // normalised by the service (url canonicalised), still the same link
    expect(sent.links[0].url).toContain('ada.dev');
    expect(sent.address).toEqual(row.address);
    expect(sent.additionalEmails).toBeUndefined();
    expect((created[0] as any).additionalEmails).toEqual(row.additionalEmails);
    expect((created[0] as any).additional_emails).toBeUndefined();
  });
});
