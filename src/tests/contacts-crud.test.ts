/**
 * Contact CRUD operations through the contact store (useContactStore) with a mocked contact API.
 * Failures must surface as rejected promises / error state; the store never fabricates a contact locally.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useContactStore } from '../hooks/useContactStore';
import { contactAPI } from '../services/contact-api.service';
import { automationService } from '../services/automation.service';
import { Contact } from '../types';

vi.mock('../services/contact-api.service');
vi.mock('../services/cache.service');
vi.mock('../services/logger.service');
vi.mock('../services/automation.service', () => ({
  automationService: { processContactAutomation: vi.fn().mockResolvedValue(undefined) },
}));

const get = () => useContactStore.getState();

describe('Contact CRUD Operations', () => {
  const newContact: Omit<Contact, 'id' | 'createdAt' | 'updatedAt'> = {
    firstName: 'John',
    lastName: 'Doe',
    name: 'John Doe',
    email: 'john.doe@example.com',
    phone: '+1 555 123 4567',
    title: 'Software Engineer',
    company: 'Tech Corp',
    industry: 'Technology',
    avatarSrc: 'https://example.com/avatar.jpg',
    sources: ['Website'],
    interestLevel: 'medium',
    status: 'lead',
    tags: ['developer', 'tech'],
  };

  const savedContact: Contact = {
    ...newContact,
    id: 'test-contact-1',
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(automationService.processContactAutomation).mockResolvedValue(undefined as never);
    // The store is a module singleton seeded with sample contacts; start every test from a known state.
    useContactStore.setState({ contacts: [], totalCount: 0, error: null, isLoading: false, selectedContact: null, hasMore: false });
  });

  describe('create', () => {
    it('creates a contact through the API and prepends it to the store', async () => {
      vi.mocked(contactAPI.createContact).mockResolvedValue(savedContact);

      const result = await get().createContact(newContact);

      expect(contactAPI.createContact).toHaveBeenCalledWith(newContact);
      expect(result).toEqual(savedContact);
      expect(get().contacts).toEqual([savedContact]);
      expect(get().totalCount).toBe(1);
      expect(get().isLoading).toBe(false);
      expect(get().error).toBeNull();
    });

    it('rejects with the API error, records it and does not add a contact', async () => {
      vi.mocked(contactAPI.createContact).mockRejectedValue(new Error('API Error'));

      await expect(get().createContact(newContact)).rejects.toThrow('API Error');

      expect(get().contacts).toHaveLength(0);
      expect(get().totalCount).toBe(0);
      expect(get().error).toContain('API Error');
      expect(get().isLoading).toBe(false);
    });

    it('surfaces API validation failures instead of creating a local copy', async () => {
      vi.mocked(contactAPI.createContact).mockRejectedValue(new Error('Contact validation failed: Invalid email format'));

      await expect(get().createContact({ ...newContact, email: 'invalid-email' })).rejects.toThrow('Invalid email format');
      expect(get().contacts).toHaveLength(0);
    });
  });

  describe('read', () => {
    it('fetches contacts with default filters and stores the paging info', async () => {
      vi.mocked(contactAPI.getContacts).mockResolvedValue({ contacts: [savedContact], total: 41, limit: 1, offset: 0, hasMore: true });

      await get().fetchContacts();

      expect(contactAPI.getContacts).toHaveBeenCalledWith({});
      expect(get().contacts).toEqual([savedContact]);
      expect(get().totalCount).toBe(41);
      expect(get().hasMore).toBe(true);
    });

    it('passes custom filters to the API', async () => {
      vi.mocked(contactAPI.getContacts).mockResolvedValue({ contacts: [savedContact], total: 1, limit: 10, offset: 0, hasMore: false });
      const filters = { status: 'lead', limit: 10 };

      await get().fetchContacts(filters);

      expect(contactAPI.getContacts).toHaveBeenCalledWith(filters);
    });

    it('records the error and falls back to the bundled sample contacts when the first load fails', async () => {
      vi.mocked(contactAPI.getContacts).mockRejectedValue(new Error('API Error'));

      await get().fetchContacts();

      expect(get().error).toContain('API Error');
      expect(get().contacts.length).toBeGreaterThan(0); // sample data keeps the UI usable
      expect(get().isLoading).toBe(false);
    });
  });

  describe('update', () => {
    beforeEach(() => {
      useContactStore.setState({ contacts: [savedContact], totalCount: 1 });
    });

    it('replaces the contact with the API response', async () => {
      const updated = { ...savedContact, title: 'Senior Software Engineer', phone: '+1 555 987 6543', updatedAt: '2024-02-01T00:00:00Z' };
      vi.mocked(contactAPI.updateContact).mockResolvedValue(updated);

      const result = await get().updateContact(savedContact.id, { title: updated.title, phone: updated.phone });

      expect(contactAPI.updateContact).toHaveBeenCalledWith(savedContact.id, { title: updated.title, phone: updated.phone });
      expect(result).toEqual(updated);
      expect(get().contacts[0]).toEqual(updated);
    });

    it('keeps the selected contact in sync', async () => {
      useContactStore.setState({ selectedContact: savedContact });
      const updated = { ...savedContact, title: 'CTO' };
      vi.mocked(contactAPI.updateContact).mockResolvedValue(updated);

      await get().updateContact(savedContact.id, { title: 'CTO' });

      expect(get().selectedContact).toEqual(updated);
    });

    it('rejects when the API fails and leaves the stored contact untouched', async () => {
      vi.mocked(contactAPI.updateContact).mockRejectedValue(new Error('Contact not found'));

      await expect(get().updateContact('non-existent-id', { title: 'New Title' })).rejects.toBeTruthy();
      await expect(get().updateContact(savedContact.id, { title: 'Nope' })).rejects.toBeTruthy();

      expect(get().contacts).toEqual([savedContact]);
    });
  });

  describe('delete', () => {
    beforeEach(() => {
      useContactStore.setState({ contacts: [savedContact], totalCount: 1 });
    });

    it('removes the contact after the API confirms the delete', async () => {
      vi.mocked(contactAPI.deleteContact).mockResolvedValue(undefined);

      await get().deleteContact(savedContact.id);

      expect(contactAPI.deleteContact).toHaveBeenCalledWith(savedContact.id);
      expect(get().contacts).toHaveLength(0);
      expect(get().totalCount).toBe(0);
    });

    it('keeps the contact and rejects when the API delete fails', async () => {
      vi.mocked(contactAPI.deleteContact).mockRejectedValue(new Error('API Error'));

      await expect(get().deleteContact(savedContact.id)).rejects.toThrow('API Error');

      expect(get().contacts).toEqual([savedContact]);
      expect(get().totalCount).toBe(1);
    });

    it('clears the selection when the selected contact is deleted', async () => {
      useContactStore.setState({ selectedContact: savedContact });
      vi.mocked(contactAPI.deleteContact).mockResolvedValue(undefined);

      await get().deleteContact(savedContact.id);

      expect(get().selectedContact).toBeNull();
    });
  });

  describe('selection', () => {
    it('selects and clears a contact', () => {
      get().selectContact(savedContact);
      expect(get().selectedContact).toEqual(savedContact);

      get().selectContact(null);
      expect(get().selectedContact).toBeNull();
    });
  });
});
