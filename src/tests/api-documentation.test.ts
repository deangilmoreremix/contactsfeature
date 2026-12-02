/**
 * API documentation validation: the public surface described in the docs (contact API, contact store,
 * encryption service) exists and behaves as documented. Runs against the real services in local-storage mode
 * (no Supabase key), so no network access is involved.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { contactAPI } from '../services/contact-api.service';
import { useContactStore } from '../hooks/useContactStore';
import { encryptionService } from '../utils/encryption';

vi.mock('../services/cache.service');
vi.mock('../services/logger.service');
vi.mock('../services/automation.service', () => ({
  automationService: { processContactAutomation: vi.fn(async () => undefined) },
}));

const validContact = {
  firstName: 'Test',
  lastName: 'User',
  name: 'Test User',
  email: 'test@example.com',
  title: 'Developer',
  company: 'Test Corp',
  sources: ['Website'],
  interestLevel: 'medium' as const,
  status: 'lead' as const,
  avatarSrc: 'https://example.com/avatar.jpg',
};

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('API Documentation Validation', () => {
  describe('Contact API service', () => {
    it('exposes the documented CRUD, search, batch and export methods', () => {
      for (const method of [
        'createContact', 'getContact', 'getContacts', 'updateContact', 'deleteContact',
        'searchContacts', 'createContactsBatch', 'updateContactsBatch', 'exportContacts',
      ] as const) {
        expect(typeof contactAPI[method]).toBe('function');
      }
    });

    it('createContact returns the stored contact for valid input', async () => {
      const created = await contactAPI.createContact(validContact);
      expect(created).toMatchObject({ firstName: 'Test', email: 'test@example.com' });
      expect(created.id).toBeTruthy();
      expect(created.createdAt).toBeTruthy();
    });

    it('createContact rejects invalid data with a "validation failed" error', async () => {
      await expect(contactAPI.createContact({ ...validContact, firstName: '', email: 'invalid-email' }))
        .rejects.toThrow('Contact validation failed');
    });

    it('getContact rejects for an unknown or empty id with a descriptive message', async () => {
      await expect(contactAPI.getContact('non-existent-id')).rejects.toThrow('Contact with ID non-existent-id not found');
      await expect(contactAPI.getContact('')).rejects.toThrow('not found');
    });

    it('getContacts accepts the documented filter parameters', async () => {
      const result = await contactAPI.getContacts({ search: 'jane', status: 'prospect', limit: 10, offset: 0, sortBy: 'name', sortOrder: 'asc' });
      expect(result).toMatchObject({ limit: 10, offset: 0 });
      expect(Array.isArray(result.contacts)).toBe(true);
      expect(typeof result.total).toBe('number');
      expect(typeof result.hasMore).toBe('boolean');
    });
  });

  describe('Contact store hook', () => {
    const store = () => useContactStore.getState();

    it('exports the documented methods', () => {
      for (const method of ['fetchContacts', 'createContact', 'updateContact', 'deleteContact', 'searchContacts', 'selectContact', 'importContacts', 'exportContacts'] as const) {
        expect(typeof store()[method]).toBe('function');
      }
    });

    it('has the documented state shape', () => {
      expect(Array.isArray(store().contacts)).toBe(true);
      expect(typeof store().isLoading).toBe('boolean');
      expect(store().error === null || typeof store().error === 'string').toBe(true);
      expect(store().selectedContact === null || typeof store().selectedContact === 'object').toBe(true);
      expect(typeof store().totalCount).toBe('number');
      expect(typeof store().hasMore).toBe('boolean');
    });

    it('rejects updates that cannot be applied (no changes / unknown contact)', async () => {
      await expect(store().updateContact('non-existent', {})).rejects.toBeTruthy();
      await expect(store().updateContact('non-existent', { title: 'x' })).rejects.toBeTruthy();
    });

    it('fetches a limited page of contacts into the store', async () => {
      await store().fetchContacts({ limit: 5 });
      expect(store().contacts.length).toBeGreaterThan(0);
      expect(store().contacts.length).toBeLessThanOrEqual(5);
      expect(store().error).toBeNull();
    });
  });

  describe('Encryption service', () => {
    it('exposes the documented methods', () => {
      for (const method of ['encrypt', 'decrypt', 'setEncryptedItem', 'getDecryptedItem', 'removeEncryptedItem'] as const) {
        expect(typeof encryptionService[method]).toBe('function');
      }
    });

    it('encrypts and decrypts without leaking plaintext', () => {
      const sensitive = { email: 'user@company.com', phone: '+1234567890', notes: 'Confidential information' };
      const encrypted = encryptionService.encrypt(sensitive);

      expect(encrypted).not.toContain('user@company.com');
      expect(encryptionService.decrypt(encrypted)).toEqual(sensitive);
    });

    it('stores and reads back secure localStorage items', () => {
      encryptionService.setEncryptedItem('test-key', { secret: 'classified' });
      expect(localStorage.getItem('test-key')).not.toContain('classified');
      expect(encryptionService.getDecryptedItem('test-key')).toEqual({ secret: 'classified' });
    });

    it('throws the documented error for invalid ciphertext', () => {
      expect(() => encryptionService.decrypt('invalid-encrypted-data')).toThrow('Failed to decrypt data');
    });
  });
});
