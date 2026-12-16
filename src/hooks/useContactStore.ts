/**
 * Contact Store
 *
 * Zustand store for contacts. Contacts are loaded from Supabase (via
 * `contactAPI`) for signed-in users. When there is no signed-in user, or the
 * user has no contacts yet, the labelled demo contacts (`isMockData: true`)
 * are shown so people can explore the features. Demo contacts are never
 * written to the database; edits to them stay in memory only.
 *
 * Failures are surfaced (state.error / thrown), never replaced with local
 * "success" results.
 */

import { create } from 'zustand';
import { Contact } from '../types';
import { contactAPI, type ContactFilters } from '../services/contact-api.service';
import { automationService } from '../services/automation.service';
import { logger } from '../services/logger.service';
import { supabase } from '../lib/supabase';
import { sampleContacts } from './sampleContacts';
import { handleError, logError, withErrorHandling } from '../utils/errorHandling';

const PAGE_SIZE = 100;

interface ContactState {
  contacts: Contact[];
  isLoading: boolean;
  error: string | null;
  selectedContact: Contact | null;
  totalCount: number;
  hasMore: boolean;
  /** True while the list shows the built-in demo contacts instead of database rows. */
  isDemo: boolean;
  /** True once the first load attempt has finished (success or failure). */
  hasLoaded: boolean;
}

export interface ImportResult {
  imported: number;
  failed: number;
  errors: string[];
}

interface ContactActions {
  ensureLoaded: () => Promise<void>;
  fetchContacts: (filters?: ContactFilters) => Promise<void>;
  loadMore: () => Promise<void>;
  createContact: (contact: Omit<Contact, 'id' | 'createdAt' | 'updatedAt'>) => Promise<Contact>;
  updateContact: (id: string, updates: Partial<Contact>) => Promise<Contact>;
  deleteContact: (id: string) => Promise<void>;
  deleteContacts: (ids: string[]) => Promise<void>;
  clearContacts: () => Promise<void>;
  selectContact: (contact: Contact | null) => void;
  importContacts: (contacts: any[]) => Promise<ImportResult>;
  exportContacts: (format: 'csv' | 'json') => Promise<void>;
  searchContacts: (query: string) => Promise<void>;
}

interface ContactStore extends ContactState, ContactActions {}

const isDemoContact = (c: Contact | undefined): boolean => !!c && c.isMockData === true;

/** Demo state: labelled sample contacts, held in memory only. */
const demoState = (): Pick<ContactState, 'contacts' | 'totalCount' | 'hasMore' | 'isDemo'> => ({
  contacts: sampleContacts,
  totalCount: sampleContacts.length,
  hasMore: false,
  isDemo: true
});

let inFlightLoad: Promise<void> | null = null;

export const useContactStore = create<ContactStore>((set, get) => ({
  contacts: [],
  isLoading: false,
  error: null,
  selectedContact: null,
  totalCount: 0,
  hasMore: false,
  isDemo: false,
  hasLoaded: false,

  ensureLoaded: async () => {
    if (get().hasLoaded) return;
    if (!inFlightLoad) {
      inFlightLoad = get().fetchContacts().finally(() => { inFlightLoad = null; });
    }
    return inFlightLoad;
  },

  fetchContacts: async (filters = {}) => {
    set({ isLoading: true, error: null });

    try {
      // Without a signed-in user there is nothing to load: show the labelled demo contacts.
      if (import.meta.env['VITE_SUPABASE_ANON_KEY']) {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user) {
          set({ ...demoState(), isLoading: false, hasLoaded: true });
          return;
        }
      }

      const response = await contactAPI.getContacts({ limit: PAGE_SIZE, ...filters });
      const hasFilters = Object.keys(filters).some(k => !['limit', 'offset', 'sortBy', 'sortOrder'].includes(k));

      if (response.contacts.length === 0 && !hasFilters && !filters.offset) {
        // Signed in but no contacts yet: show the demo contacts so the features can be explored.
        set({ ...demoState(), isLoading: false, hasLoaded: true });
        return;
      }

      set(state => ({
        contacts: filters.offset ? [...state.contacts, ...response.contacts] : response.contacts,
        isLoading: false,
        hasLoaded: true,
        isDemo: false,
        totalCount: response.total,
        hasMore: response.hasMore
      }));

      logger.info('Contacts fetched successfully', { count: response.contacts.length });
    } catch (error) {
      const appError = handleError(error, { operation: 'fetchContacts', filters });
      logError(appError);
      // Show the error; the list stays as it was (empty on first load).
      set({ error: appError.message, isLoading: false, hasLoaded: true });
    }
  },

  loadMore: async () => {
    const { hasMore, isLoading, isDemo, contacts } = get();
    if (!hasMore || isLoading || isDemo) return;
    await get().fetchContacts({ offset: contacts.length });
  },

  createContact: async (contactData) => {
    return withErrorHandling(async () => {
      set({ isLoading: true, error: null });

      const contact = await contactAPI.createContact(contactData);

      set(state => ({
        // The first real contact replaces the demo contacts.
        contacts: state.isDemo ? [contact] : [contact, ...state.contacts],
        isLoading: false,
        isDemo: false,
        totalCount: state.isDemo ? 1 : state.totalCount + 1
      }));

      logger.info('Contact created successfully', { contactId: contact.id });

      // Trigger automations for contact creation (non-blocking)
      automationService.processContactAutomation(contact, 'contact_created')
        .catch(automationError => {
          logger.warn('Contact creation automation failed', { contactId: contact.id, error: automationError });
        });

      return contact;
    }, { operation: 'createContact', contactData }).catch((error) => {
      const appError = handleError(error, { operation: 'createContact', contactData });
      logError(appError);
      set({ error: appError.message, isLoading: false });
      throw appError;
    });
  },

  updateContact: async (id, updates) => {
    const existing = get().contacts.find(c => c.id === id);

    // Demo contacts are not database rows: edit them in memory only.
    if (isDemoContact(existing)) {
      const updated: Contact = { ...existing!, ...updates, updatedAt: new Date().toISOString() };
      set(state => ({
        contacts: state.contacts.map(c => c.id === id ? updated : c),
        selectedContact: state.selectedContact?.id === id ? updated : state.selectedContact
      }));
      return updated;
    }

    return withErrorHandling(async () => {
      const contact = await contactAPI.updateContact(id, updates);

      set(state => ({
        contacts: state.contacts.map(c => c.id === id ? contact : c),
        selectedContact: state.selectedContact?.id === id ? contact : state.selectedContact
      }));

      logger.info('Contact updated successfully', { contactId: id });

      // Trigger automations for contact updates (non-blocking)
      automationService.processContactAutomation(contact, 'contact_updated', Object.keys(updates))
        .catch(automationError => {
          logger.warn('Contact update automation failed', { contactId: id, error: automationError });
        });

      return contact;
    }, { operation: 'updateContact', contactId: id, updates }).catch((error) => {
      const appError = handleError(error, { operation: 'updateContact', contactId: id, updates });
      logError(appError);
      throw appError;
    });
  },

  deleteContact: async (id) => {
    await get().deleteContacts([id]);
  },

  deleteContacts: async (ids) => {
    if (ids.length === 0) return;
    const { contacts } = get();
    const idSet = new Set(ids);
    const realIds = contacts.filter(c => idSet.has(c.id) && !isDemoContact(c)).map(c => c.id);

    try {
      if (realIds.length > 0) {
        await contactAPI.deleteContacts(realIds);
      }
    } catch (error) {
      logger.error('Failed to delete contacts', error as Error);
      throw error;
    }

    set(state => ({
      contacts: state.contacts.filter(c => !idSet.has(c.id)),
      totalCount: Math.max(0, state.totalCount - ids.length),
      selectedContact: state.selectedContact && idSet.has(state.selectedContact.id) ? null : state.selectedContact
    }));
    logger.info('Contacts deleted', { count: ids.length });
  },

  clearContacts: async () => {
    try {
      // Demo contacts live only in memory; real contacts are deleted from the database.
      if (!get().isDemo) {
        await contactAPI.clearAllContacts();
      }
      set({
        contacts: [],
        totalCount: 0,
        hasMore: false,
        isDemo: false,
        selectedContact: null
      });
      logger.info('All contacts cleared successfully');
    } catch (error) {
      logger.error('Failed to clear contacts', error as Error);
      throw error;
    }
  },

  selectContact: (contact) => {
    set({ selectedContact: contact });
  },

  importContacts: async (newContacts) => {
    set({ isLoading: true, error: null });

    const formatted = newContacts.map(contact => ({
      firstName: contact.firstName || '',
      lastName: contact.lastName || '',
      name: contact.name || `${contact.firstName || ''} ${contact.lastName || ''}`.trim(),
      email: contact.email || '',
      phone: contact.phone,
      title: contact.title || '',
      company: contact.company || '',
      industry: contact.industry,
      sources: contact.sources || ['Manual Import'],
      interestLevel: contact.interestLevel || 'medium',
      status: contact.status || 'lead',
      notes: contact.notes,
      tags: contact.tags
    }));

    const result: ImportResult = { imported: 0, failed: 0, errors: [] };
    const created: Contact[] = [];

    // The API accepts at most 100 contacts per batch: import chunk by chunk and
    // report exactly what succeeded and what failed (no silent local fallback).
    for (let i = 0; i < formatted.length; i += 100) {
      const chunk = formatted.slice(i, i + 100);
      try {
        created.push(...await contactAPI.createContactsBatch(chunk as any));
        result.imported += chunk.length;
      } catch (error) {
        result.failed += chunk.length;
        result.errors.push(error instanceof Error ? error.message : 'Import failed');
        logger.error('Contact import chunk failed', error as Error);
      }
    }

    set(state => ({
      contacts: created.length > 0
        ? (state.isDemo ? created : [...state.contacts, ...created])
        : state.contacts,
      isDemo: created.length > 0 ? false : state.isDemo,
      totalCount: created.length > 0 ? (state.isDemo ? created.length : state.totalCount + created.length) : state.totalCount,
      isLoading: false,
      error: result.failed > 0 ? result.errors[0] ?? 'Import failed' : null
    }));

    if (result.imported === 0 && result.failed > 0) {
      throw new Error(result.errors[0] ?? 'Failed to import contacts');
    }
    logger.info('Contacts imported', { imported: result.imported, failed: result.failed });
    return result;
  },

  exportContacts: async (format: 'csv' | 'json' = 'csv') => {
    try {
      const blob = await contactAPI.exportContacts({}, format);

      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `contacts_export_${new Date().toISOString().slice(0, 10)}.${format}`);
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
      window.URL.revokeObjectURL(url);

      logger.info('Contacts exported successfully', { format });
    } catch (error) {
      logger.error('Failed to export contacts', error as Error);
      throw error;
    }
  },

  searchContacts: async (query: string) => {
    set({ isLoading: true, error: null });

    try {
      // Demo contacts are in memory, so search them locally.
      if (get().isDemo) {
        const q = query.trim().toLowerCase();
        const matches = q
          ? sampleContacts.filter(c =>
              c.name.toLowerCase().includes(q) ||
              c.email.toLowerCase().includes(q) ||
              c.company.toLowerCase().includes(q))
          : sampleContacts;
        set({ contacts: matches, totalCount: matches.length, hasMore: false, isLoading: false });
        return;
      }

      const response = await contactAPI.searchContacts(query);

      set({
        contacts: response.contacts,
        isLoading: false,
        totalCount: response.total,
        hasMore: response.hasMore
      });

      logger.info('Server-side search completed', { query, resultCount: response.contacts.length });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to search contacts';
      set({ error: errorMessage, isLoading: false });
      logger.error('Failed to search contacts', error as Error);
    }
  }
}));
