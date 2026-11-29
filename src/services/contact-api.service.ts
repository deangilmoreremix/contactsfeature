/**
 * Contact API Service
 * RESTful contact management with full CRUD operations
 *
 * This service provides a unified interface for contact operations,
 * supporting both Supabase database and localStorage fallbacks.
 * It includes caching, validation, encryption, and comprehensive error handling.
 *
 * @example
 * ```typescript
 * import { contactAPI } from './services/contact-api.service';
 *
 * // Create a contact
 * const contact = await contactAPI.createContact({
 *   firstName: 'John',
 *   lastName: 'Doe',
 *   email: 'john@example.com',
 *   title: 'Developer',
 *   company: 'Tech Corp'
 * });
 *
 * // Search contacts
 * const results = await contactAPI.searchContacts('john');
 * ```
 */

import { validationService } from './validation.service';
import { cacheService } from './cache.service';
import { logger } from './logger.service';
import { supabase } from './supabaseClient';
import { compositeFromRow, compositeToRow } from '../lib/fields/compositeFields';
import { ilikeContains } from '../lib/postgrest';
import { encryptionService } from '../utils/encryption';
import { Contact } from '../types/contact';
import { normalizeContactRow } from '../lib/contacts/softDelete';
import { contactsToCsvBlob } from '../utils/contactCsv';

export interface ContactFilters {
  /** Restrict to these contact ids (used by export to honour client-side view filters / selection). */
  ids?: string[];
  search?: string;
  interestLevel?: string;
  status?: string;
  industry?: string;
  sources?: string[];
  tags?: string[];
  hasAIScore?: boolean;
  scoreRange?: { min: number; max: number };
  dateRange?: { start: string; end: string };
  limit?: number;
  offset?: number;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
  /** Soft delete: 'exclude' (default) hides deleted contacts, 'only' lists the Trash. */
  deleted?: 'exclude' | 'only';
}

export interface ContactListResponse {
  contacts: Contact[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface ContactStats {
  total: number;
  byStatus: Record<string, number>;
  byInterestLevel: Record<string, number>;
  byIndustry: Record<string, number>;
  withAIScore: number;
  averageScore: number;
}

class ContactAPIService {
  private supabaseKey: string | null = null;
  private isMockMode = import.meta.env.DEV || import.meta.env['VITE_ENV'] === 'development';
  
  constructor() {
    // For contact operations, use direct database access instead of Edge Functions
    // Edge Functions are more suitable for complex operations like AI enrichment
    this.supabaseKey = import.meta.env['VITE_SUPABASE_ANON_KEY'];
    this.isMockMode = false; // Use Supabase instead of local storage

    console.log('ContactAPI Constructor: Supabase key loaded?', !!this.supabaseKey);
    console.log('ContactAPI Constructor: isMockMode?', this.isMockMode);
    console.log('Using Supabase for contact management');
  }
  
  // Check if we should use fallback mode
  /** True when contacts are stored in the database (not the browser-only demo fallback). */
  usesDatabase(): boolean {
    return !this.shouldUseFallback();
  }

  private shouldUseFallback(): boolean {
    const fallback = !this.supabaseKey || this.isMockMode; // Use Supabase if key is available
    console.log('ContactAPI shouldUseFallback:', fallback, 'supabaseKey:', !!this.supabaseKey, 'isMockMode:', this.isMockMode);
    return fallback;
  }
  
  // Initialize local storage with sample data if needed
  private initializeLocalStorage(): Contact[] {
    try {
      const stored = encryptionService.getDecryptedItem('contacts');
      if (stored) {
        return stored;
      }
    } catch (e) {
      // If localStorage is corrupted, reset it
      logger.warn('Failed to decrypt contacts from localStorage, resetting data');
    }

    // Default sample data
    const sampleContacts: Contact[] = [
      {
        id: '1',
        firstName: 'Jane',
        lastName: 'Doe',
        name: 'Jane Doe',
        email: 'jane.doe@microsoft.com',
        phone: '+1 425 882 8080',
        title: 'Marketing Director',
        company: 'Microsoft',
        industry: 'Technology',
        avatarSrc: 'https://images.pexels.com/photos/1239291/pexels-photo-1239291.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['LinkedIn', 'Email'],
        interestLevel: 'hot',
        status: 'prospect',
        lastConnected: '2024-01-15',
        aiScore: 85,
        tags: ['Enterprise', 'High Value'],
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-15T14:30:00Z'
      },
      {
        id: '2',
        firstName: 'John',
        lastName: 'Smith',
        name: 'John Smith',
        email: 'john.smith@example.com',
        title: 'Developer',
        company: 'Tech Company',
        avatarSrc: 'https://images.pexels.com/photos/220453/pexels-photo-220453.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['Website'],
        interestLevel: 'medium',
        status: 'lead',
        createdAt: '2024-01-02T00:00:00Z',
        updatedAt: '2024-01-02T00:00:00Z'
      },
      {
        id: '3',
        firstName: 'Sarah',
        lastName: 'Johnson',
        name: 'Sarah Johnson',
        email: 'sarah.johnson@salesforce.com',
        phone: '+1 415 901 7000',
        title: 'VP of Sales',
        company: 'Salesforce',
        industry: 'Technology',
        avatarSrc: 'https://images.pexels.com/photos/762020/pexels-photo-762020.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['Conference', 'LinkedIn'],
        interestLevel: 'hot',
        status: 'prospect',
        lastConnected: '2024-01-20',
        aiScore: 92,
        tags: ['Enterprise', 'Decision Maker'],
        createdAt: '2024-01-03T00:00:00Z',
        updatedAt: '2024-01-20T09:15:00Z'
      },
      {
        id: '4',
        firstName: 'Michael',
        lastName: 'Chen',
        name: 'Michael Chen',
        email: 'michael.chen@startup.io',
        title: 'Founder & CEO',
        company: 'StartupIO',
        industry: 'Technology',
        avatarSrc: 'https://images.pexels.com/photos/834863/pexels-photo-834863.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['Referral'],
        interestLevel: 'medium',
        status: 'lead',
        lastConnected: '2024-01-18',
        aiScore: 78,
        tags: ['Startup', 'Founder'],
        createdAt: '2024-01-05T00:00:00Z',
        updatedAt: '2024-01-18T16:45:00Z'
      },
      {
        id: '5',
        firstName: 'Emily',
        lastName: 'Rodriguez',
        name: 'Emily Rodriguez',
        email: 'emily.rodriguez@enterprise.com',
        phone: '+1 555 123 4567',
        title: 'Operations Manager',
        company: 'Enterprise Corp',
        industry: 'Manufacturing',
        avatarSrc: 'https://images.pexels.com/photos/415829/pexels-photo-415829.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['Cold Email'],
        interestLevel: 'medium',
        status: 'prospect',
        lastConnected: '2024-01-22',
        aiScore: 65,
        tags: ['Manufacturing', 'Operations'],
        createdAt: '2024-01-08T00:00:00Z',
        updatedAt: '2024-01-22T11:30:00Z'
      },
      {
        id: '6',
        firstName: 'David',
        lastName: 'Kim',
        name: 'David Kim',
        email: 'david.kim@consulting.com',
        title: 'Senior Consultant',
        company: 'Strategy Consulting',
        industry: 'Consulting',
        avatarSrc: 'https://images.pexels.com/photos/1040880/pexels-photo-1040880.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['LinkedIn'],
        interestLevel: 'cold',
        status: 'lead',
        lastConnected: '2024-01-10',
        tags: ['Consulting'],
        createdAt: '2024-01-10T00:00:00Z',
        updatedAt: '2024-01-10T00:00:00Z'
      },
      {
        id: '7',
        firstName: 'Brooklyn',
        lastName: 'Martinez',
        name: 'Brooklyn Martinez',
        email: 'brooklyn@acmeretail.com',
        phone: '+1 555 987 6543',
        title: 'Retail Manager',
        company: 'ACME Retail',
        industry: 'Retail',
        avatarSrc: 'https://images.pexels.com/photos/1181686/pexels-photo-1181686.jpeg?auto=compress&cs=tinysrgb&w=150&h=150&dpr=2',
        sources: ['Website', 'Email'],
        interestLevel: 'medium',
        status: 'prospect',
        lastConnected: '2024-01-25',
        aiScore: 73,
        tags: ['Retail', 'Manager'],
        createdAt: '2024-01-12T00:00:00Z',
        updatedAt: '2024-01-25T14:20:00Z'
      }
    ];
    
    localStorage.setItem('contacts', JSON.stringify(sampleContacts));
    return sampleContacts;
  }
  
  // Get all contacts from localStorage
  private getLocalContacts(): Contact[] {
    try {
      const stored = encryptionService.getDecryptedItem('contacts');
      if (stored) {
        return stored;
      }
    } catch (e) {
      // If localStorage is corrupted, reinitialize
      logger.warn('Failed to decrypt contacts from localStorage, reinitializing');
    }
    return this.initializeLocalStorage();
  }
  
  // Save contacts to localStorage
  private saveLocalContacts(contacts: Contact[]): void {
    try {
      encryptionService.setEncryptedItem('contacts', contacts);
    } catch (e) {
      logger.error('Failed to save encrypted contacts to localStorage', e as Error);
    }
  }
  
  /**
   * Create a new contact
   *
   * Validates input data, sanitizes it, and creates a new contact record.
   * Supports both Supabase database and localStorage fallback modes.
   *
   * @param contactData - Contact data without system-generated fields
   * @returns Promise resolving to the created contact
   * @throws {ContactError} When validation fails or creation fails
   *
   * @example
   * ```typescript
   * const contact = await contactAPI.createContact({
   *   firstName: 'John',
   *   lastName: 'Doe',
   *   email: 'john@example.com',
   *   title: 'Developer',
   *   company: 'Tech Corp'
   * });
   * ```
   */
  async createContact(contactData: Omit<Contact, 'id' | 'createdAt' | 'updatedAt'>): Promise<Contact> {
    // Validate input
    const sanitized = validationService.sanitizeContact(contactData);
    const validation = validationService.validateContact(sanitized);

    if (!validation.isValid) {
      const errorMessage = Object.values(validation.errors).flat().join(', ');
      const error = new Error(`Contact validation failed: ${errorMessage}`);
      logger.error('Contact validation failed', error, validation.errors);
      throw error;
    }

    if (this.shouldUseFallback()) {
      // Local storage fallback
      logger.info('Using local storage for contact creation');
      const contacts = this.getLocalContacts();
      const newContact: Contact = {
        ...sanitized as any,
        id: `local-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      contacts.push(newContact);
      this.saveLocalContacts(contacts);

      // Cache the new contact
      cacheService.setContact(newContact.id, newContact);

      return newContact;
    }

    try {
      // Use Supabase
      logger.info('Using Supabase for contact creation');
      const { data, error } = await supabase
        .from('contacts')
        .insert([compositeToRow(sanitized)])
        .select()
        .single();

      if (error) {
        logger.error('Supabase contact creation failed', error);
        throw error;
      }

      const created = compositeFromRow(data);
      // Cache the new contact
      cacheService.setContact(created.id, created);

      return created;
    } catch (error) {
      logger.error('Contact creation failed', error as Error);
      throw error;
    }
  }
  
  async getContact(contactId: string): Promise<Contact> {
    // Check cache first
    const cached = cacheService.getContact(contactId);
    if (cached) {
      return cached;
    }
    
    // Local storage fallback
    logger.info('Using local storage for contact retrieval');
    const contacts = this.getLocalContacts();
    const contact = contacts.find(c => c.id === contactId);
    
    if (!contact) {
      throw new Error(`Contact with ID ${contactId} not found`);
    }
    
    // Cache the contact
    cacheService.setContact(contactId, contact);
    
    return contact;
  }
  
  async updateContact(contactId: string, updates: Partial<Contact>): Promise<Contact> {
    // Validate updates
    if (Object.keys(updates).length === 0) {
      throw new Error('No updates provided');
    }

    const sanitized = validationService.sanitizePartialContact(updates);

    // Check if using fallback mode
    const usingFallback = this.shouldUseFallback();
    console.log('ContactAPI updateContact: Using fallback mode?', usingFallback);
    console.log('ContactAPI updateContact: Supabase key available?', !!this.supabaseKey);
    console.log('ContactAPI updateContact: isMockMode?', this.isMockMode);

    if (usingFallback) {
      // Local storage fallback
      logger.info('Using local storage for contact update');
      const contacts = this.getLocalContacts();
      const contactIndex = contacts.findIndex(c => c.id === contactId);

      if (contactIndex === -1) {
        throw new Error(`Contact with ID ${contactId} not found`);
      }

      // Apply updates
      const updatedContact: Contact = {
        ...contacts[contactIndex],
        ...sanitized as any,
        updatedAt: new Date().toISOString()
      };

      contacts[contactIndex] = updatedContact;
      this.saveLocalContacts(contacts);

      // Update cache
      cacheService.setContact(contactId, updatedContact);

      // Invalidate related cache entries
      cacheService.invalidateAllContacts();

      logger.info('Contact updated successfully via localStorage', { contactId, updates: Object.keys(updates) });

      return updatedContact;
    } else {
      // Use Supabase
      logger.info('Using Supabase for contact update');
      try {
        const { data, error } = await supabase
          .from('contacts')
          .update(compositeToRow(sanitized))
          .eq('id', contactId)
          .select()
          .single();

        if (error) {
          logger.error('Supabase contact update failed', error);
          throw error;
        }

        const updated = compositeFromRow(data);
        // Update cache
        cacheService.setContact(contactId, updated);

        // Invalidate related cache entries
        cacheService.invalidateAllContacts();

        logger.info('Contact updated successfully via Supabase', { contactId, updates: Object.keys(updates) });

        return updated;
      } catch (error) {
        logger.error('Contact update failed', error as Error);
        throw error;
      }
    }
  }
  
  /**
   * Soft delete: moves the contact to the Trash (sets deleted_at / deletedAt). Use
   * restoreContact to bring it back and destroyContact to remove it for good.
   */
  async deleteContact(contactId: string): Promise<void> {
    const deletedAt = new Date().toISOString();
    if (this.shouldUseFallback()) {
      logger.info('Using local storage for contact soft deletion');
      this.setLocalDeletedAt(contactId, deletedAt);
    } else {
      const { error } = await supabase.from('contacts').update({ deleted_at: deletedAt }).eq('id', contactId);
      if (error) {
        logger.error('Supabase contact soft delete failed', error);
        throw error;
      }
    }
    cacheService.invalidateContact(contactId);
    cacheService.invalidateAllContacts();
    logger.info('Contact moved to trash', { contactId });
  }

  /** Bring a contact back from the Trash. */
  async restoreContact(contactId: string): Promise<void> {
    if (this.shouldUseFallback()) {
      this.setLocalDeletedAt(contactId, null);
    } else {
      const { error } = await supabase.from('contacts').update({ deleted_at: null }).eq('id', contactId);
      if (error) {
        logger.error('Supabase contact restore failed', error);
        throw error;
      }
    }
    cacheService.invalidateContact(contactId);
    cacheService.invalidateAllContacts();
    logger.info('Contact restored from trash', { contactId });
  }

  /** Permanently delete a contact (from the Trash). Cannot be undone. */
  async destroyContact(contactId: string): Promise<void> {
    if (this.shouldUseFallback()) {
      const contacts = this.getLocalContacts();
      const remaining = contacts.filter(c => c.id !== contactId);
      if (remaining.length === contacts.length) {
        throw new Error(`Contact with ID ${contactId} not found`);
      }
      this.saveLocalContacts(remaining);
    } else {
      const { error } = await supabase.from('contacts').delete().eq('id', contactId);
      if (error) {
        logger.error('Supabase contact permanent delete failed', error);
        throw error;
      }
    }
    cacheService.invalidateContact(contactId);
    cacheService.invalidateAllContacts();
    logger.info('Contact permanently deleted', { contactId });
  }

  /** Contacts currently in the Trash (newest deletion first). */
  async getDeletedContacts(): Promise<Contact[]> {
    const result = await this.getContacts({ deleted: 'only', limit: 500 });
    return result.contacts
      .map(c => normalizeContactRow(c) as Contact)
      .sort((a, b) => String(b.deletedAt ?? '').localeCompare(String(a.deletedAt ?? '')));
  }

  private setLocalDeletedAt(contactId: string, deletedAt: string | null): void {
    const contacts = this.getLocalContacts();
    const index = contacts.findIndex(c => c.id === contactId);
    const existing = contacts[index];
    if (index === -1 || !existing) {
      throw new Error(`Contact with ID ${contactId} not found`);
    }
    contacts[index] = { ...existing, deletedAt, updatedAt: new Date().toISOString() };
    this.saveLocalContacts(contacts);
  }

  /**
   * Retrieve contacts with optional filtering, sorting, and pagination
   *
   * Fetches contacts from cache first, then database or localStorage.
   * Supports complex filtering by search terms, status, industry, etc.
   *
   * @param filters - Optional filters for search, status, industry, etc.
   * @returns Promise resolving to paginated contact list with metadata
   *
   * @example
   * ```typescript
   * // Get all contacts
   * const allContacts = await contactAPI.getContacts();
   *
   * // Search with filters
   * const filtered = await contactAPI.getContacts({
   *   search: 'john',
   *   status: 'active',
   *   limit: 20,
   *   sortBy: 'name'
   * });
   * ```
   */
  async getContacts(filters: ContactFilters = {}): Promise<ContactListResponse> {
    // Check cache first
    const cached = cacheService.getContactList(filters);
    if (cached) {
      return cached;
    }

    if (this.shouldUseFallback()) {
      return this.getContactsFromLocalStorage(filters);
    }

    return this.getContactsFromSupabase(filters);
  }

  /**
   * Get contacts from local storage with filtering, sorting, and pagination
   */
  private async getContactsFromLocalStorage(filters: ContactFilters): Promise<ContactListResponse> {
    logger.info('Using local storage for contacts list');
    let contacts = this.getLocalContacts();

    // Apply all filters
    contacts = this.applyFilters(contacts, filters);

    // Apply sorting
    contacts = this.applySorting(contacts, filters);

    // Apply pagination
    const result = this.applyPagination(contacts, filters);

    // Cache results
    this.cacheContactsResult(result, filters);

    return result;
  }

  /**
   * Get contacts from Supabase with filtering, sorting, and pagination
   */
  private async getContactsFromSupabase(filters: ContactFilters): Promise<ContactListResponse> {
    try {
      logger.info('Using Supabase for contacts list');

      let query: any = supabase
        .from('contacts')
        .select('*', { count: 'exact' });

      // Soft delete: the active list never contains deleted rows; the Trash asks for them explicitly.
      query = filters.deleted === 'only' ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null);

      // Apply filters to query
      query = this.applySupabaseFilters(query, filters);

      // Apply sorting
      query = this.applySupabaseSorting(query, filters);

      // Apply pagination
      const { limit, offset } = this.getPaginationParams(filters);
      query = query.range(offset, offset + limit - 1);

      const { data, error, count } = await query;

      if (error) {
        logger.error('Supabase contacts query failed', error);
        throw error;
      }

      const result: ContactListResponse = {
        contacts: (data || []).map((row: Contact) => compositeFromRow(row)),
        total: count || 0,
        limit,
        offset,
        hasMore: (count || 0) > offset + (data?.length || 0)
      };

      // Cache results
      this.cacheContactsResult(result, filters);

      return result;
    } catch (error) {
      logger.error('Contacts list failed', error as Error);
      throw error;
    }
  }


  private applyFilters(contacts: Contact[], filters: ContactFilters): Contact[] {
    let filteredContacts = filters.deleted === 'only'
      ? contacts.filter(c => !!c.deletedAt)
      : contacts.filter(c => !c.deletedAt);

    if (filters.search) {
      const search = filters.search.toLowerCase();
      filteredContacts = filteredContacts.filter(c =>
        c.name.toLowerCase().includes(search) ||
        c.email.toLowerCase().includes(search) ||
        c.company.toLowerCase().includes(search)
      );
    }

    if (filters.interestLevel && filters.interestLevel !== 'all') {
      filteredContacts = filteredContacts.filter(c => c.interestLevel === filters.interestLevel);
    }

    if (filters.status && filters.status !== 'all') {
      filteredContacts = filteredContacts.filter(c => c.status === filters.status);
    }

    if (filters.industry) {
      filteredContacts = filteredContacts.filter(c => c.industry === filters.industry);
    }

    if (filters.hasAIScore !== undefined) {
      filteredContacts = filteredContacts.filter(c =>
        filters.hasAIScore ? !!c.aiScore : !c.aiScore
      );
    }

    return filteredContacts;
  }

  private applySorting(contacts: Contact[], filters: ContactFilters): Contact[] {
    if (!filters.sortBy) return contacts;

    return [...contacts].sort((a: any, b: any) => {
      const aValue = a[filters.sortBy!];
      const bValue = b[filters.sortBy!];

      if (aValue < bValue) return filters.sortOrder === 'asc' ? -1 : 1;
      if (aValue > bValue) return filters.sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
  }

  private applyPagination(contacts: Contact[], filters: ContactFilters): ContactListResponse {
    const limit = filters.limit || 50;
    const offset = filters.offset || 0;

    const paginatedContacts = contacts.slice(offset, offset + limit);

    return {
      contacts: paginatedContacts,
      total: contacts.length,
      limit,
      offset,
      hasMore: offset + paginatedContacts.length < contacts.length
    };
  }

  private applySupabaseFilters(query: any, filters: ContactFilters): any {
    if (filters.search) {
      const search = filters.search.toLowerCase();
      // Quoted so a term containing , ( ) * cannot break out of the filter or add conditions.
      query = query.or([ilikeContains('name', search), ilikeContains('email', search), ilikeContains('company', search)].join(','));
    }

    if (filters.interestLevel && filters.interestLevel !== 'all') {
      query = query.eq('interestLevel', filters.interestLevel);
    }

    if (filters.status && filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }

    if (filters.industry) {
      query = query.eq('industry', filters.industry);
    }

    if (filters.hasAIScore !== undefined) {
      if (filters.hasAIScore) {
        query = query.not('aiScore', 'is', null);
      } else {
        query = query.is('aiScore', null);
      }
    }

    return query;
  }

  private applySupabaseSorting(query: any, filters: ContactFilters): any {
    if (filters.sortBy) {
      query = query.order(filters.sortBy, { ascending: filters.sortOrder === 'asc' });
    } else {
      query = query.order('created_at', { ascending: false });
    }

    return query;
  }

  private getPaginationParams(filters: ContactFilters): { limit: number; offset: number } {
    return {
      limit: filters.limit || 50,
      offset: filters.offset || 0
    };
  }

  private cacheContactsResult(result: ContactListResponse, filters: ContactFilters): void {
    // Cache individual contacts
    result.contacts.forEach(contact => {
      cacheService.setContact(contact.id, contact, 300000);
    });

    // Cache the list
    cacheService.setContactList(filters, result);
  }
  
  async searchContacts(query: string, filters: Partial<ContactFilters> = {}): Promise<ContactListResponse> {
    const searchFilters = {
      ...filters,
      search: query,
      limit: filters.limit || 50,
    };
    
    return this.getContacts(searchFilters);
  }
  
  // Batch Operations
  async createContactsBatch(contacts: Array<Omit<Contact, 'id' | 'createdAt' | 'updatedAt'>>): Promise<Contact[]> {
    if (contacts.length === 0) {
      throw new Error('No contacts provided');
    }

    if (contacts.length > 100) {
      throw new Error('Batch size cannot exceed 100 contacts');
    }

    // Validate all contacts
    const validatedContacts: any[] = [];
    const validationErrors: string[] = [];

    contacts.forEach((contact, index) => {
      const sanitized = validationService.sanitizeContact(contact);
      const validation = validationService.validateContact(sanitized);

      if (validation.isValid) {
        validatedContacts.push(sanitized);
      } else {
        validationErrors.push(`Contact ${index + 1}: ${Object.values(validation.errors).flat().join(', ')}`);
      }
    });

    if (validationErrors.length > 0) {
      const error = new Error(`Batch validation failed: ${validationErrors.join('; ')}`);
      logger.error('Batch contact validation failed', error, { validationErrors });
      throw error;
    }

    if (this.shouldUseFallback()) {
      // Local storage fallback
      logger.info('Using local storage for batch contact creation');
      const existingContacts = this.getLocalContacts();

      const createdContacts: Contact[] = validatedContacts.map((contact, index) => ({
        ...contact,
        id: `batch-${Date.now()}-${index}`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }));

      const allContacts = [...existingContacts, ...createdContacts];
      this.saveLocalContacts(allContacts);

      // Cache created contacts
      createdContacts.forEach(contact => {
        cacheService.setContact(contact.id, contact);
      });

      // Invalidate lists
      cacheService.deleteByTag('list');

      return createdContacts;
    }

    try {
      // Use Supabase
      logger.info('Using Supabase for batch contact creation');
      const { data, error } = await supabase
        .from('contacts')
        .insert(validatedContacts.map((c) => compositeToRow(c)))
        .select();

      if (error) {
        logger.error('Supabase batch contact creation failed', error);
        throw error;
      }

      // Map the snake_case composite columns back to camelCase (same as createContact)
      const created = (data || []).map((row: Contact) => compositeFromRow(row));

      // Cache created contacts
      created.forEach(contact => {
        cacheService.setContact(contact.id, contact);
      });

      // Invalidate all contact-related cache
      cacheService.invalidateAllContacts();

      return created;
    } catch (error) {
      logger.error('Batch contact creation failed', error as Error);
      throw error;
    }
  }
  
  async updateContactsBatch(updates: Array<{ id: string; data: Partial<Contact> }>): Promise<Contact[]> {
    if (updates.length === 0) {
      throw new Error('No updates provided');
    }
    
    if (updates.length > 50) {
      throw new Error('Batch update size cannot exceed 50 contacts');
    }
    
    // Local storage fallback
    logger.info('Using local storage for batch contact update');
    const contacts = this.getLocalContacts();
    const updatedContacts: Contact[] = [];
    
    for (const update of updates) {
      const contactIndex = contacts.findIndex(c => c.id === update.id);
      const existingContact = contacts[contactIndex];
      if (contactIndex !== -1 && existingContact) {
        // Apply updates
        const updatedContact: Contact = {
          ...existingContact,
          ...update.data,
          updatedAt: new Date().toISOString()
        };
        
        contacts[contactIndex] = updatedContact;
        updatedContacts.push(updatedContact);
        
        // Update cache
        cacheService.setContact(updatedContact.id, updatedContact);
      }
    }
    
    this.saveLocalContacts(contacts);
    
    // Invalidate lists
    cacheService.deleteByTag('list');
    
    return updatedContacts;
  }
  
  // Export Operations
  async exportContacts(filters: ContactFilters = {}, format: 'csv' | 'json' = 'csv'): Promise<Blob> {
    const { ids, ...queryFilters } = filters;
    filters = queryFilters;
    const idSet = ids ? new Set(ids) : null;
    const pick = (contacts: Contact[]) => (idSet ? contacts.filter(c => idSet.has(c.id)) : contacts);
    if (this.shouldUseFallback()) {
      // Local storage fallback
      logger.info('Using local storage for contact export');

      // Get contacts
      const result = await this.getContacts(filters);

      if (format === 'json') {
        const jsonString = JSON.stringify(pick(result.contacts), null, 2);
        return new Blob([jsonString], { type: 'application/json' });
      } else {
        // CSV export (escaped + formula-injection safe)
        return contactsToCsvBlob(pick(result.contacts));
      }
    }

    try {
      // Use Supabase
      logger.info('Using Supabase for contact export');

      // Get all contacts matching filters (without pagination for export)
      const allFilters: ContactFilters = { ...filters };
      delete allFilters.limit;
      delete allFilters.offset;
      const result = await this.getContacts(allFilters);

      if (format === 'json') {
        const jsonString = JSON.stringify(pick(result.contacts), null, 2);
        return new Blob([jsonString], { type: 'application/json' });
      } else {
        // CSV export (escaped + formula-injection safe)
        return contactsToCsvBlob(pick(result.contacts));
      }
    } catch (error) {
      logger.error('Contact export failed', error as Error);
      throw error;
    }
  }
}

export const contactAPI = new ContactAPIService();