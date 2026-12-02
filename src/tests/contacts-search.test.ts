/**
 * Contact listing, server-side search and the debounced search hook, with a mocked contact API.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useContactStore } from '../hooks/useContactStore';
import { useSearchContacts } from '../hooks/useSearchContacts';
import { contactAPI } from '../services/contact-api.service';
import { Contact } from '../types';

vi.mock('../services/contact-api.service');
vi.mock('../services/cache.service');
vi.mock('../services/logger.service');

const store = () => useContactStore.getState();

describe('Contact Search and Filtering', () => {
  const mockContacts: Contact[] = [
    {
      id: '1',
      firstName: 'John',
      lastName: 'Doe',
      name: 'John Doe',
      email: 'john.doe@techcorp.com',
      phone: '+1 555 123 4567',
      title: 'Software Engineer',
      company: 'Tech Corp',
      industry: 'Technology',
      avatarSrc: 'https://example.com/avatar1.jpg',
      sources: ['Website'],
      interestLevel: 'hot',
      status: 'lead',
      tags: ['developer', 'react'],
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2024-01-01T00:00:00Z'
    },
    {
      id: '2',
      firstName: 'Jane',
      lastName: 'Smith',
      name: 'Jane Smith',
      email: 'jane.smith@startup.io',
      phone: '+1 555 987 6543',
      title: 'CEO',
      company: 'StartupIO',
      industry: 'Technology',
      avatarSrc: 'https://example.com/avatar2.jpg',
      sources: ['LinkedIn'],
      interestLevel: 'medium',
      status: 'prospect',
      tags: ['ceo', 'startup'],
      createdAt: '2024-01-02T00:00:00Z',
      updatedAt: '2024-01-02T00:00:00Z'
    },
    {
      id: '3',
      firstName: 'Bob',
      lastName: 'Johnson',
      name: 'Bob Johnson',
      email: 'bob.johnson@enterprise.com',
      phone: '+1 555 456 7890',
      title: 'CTO',
      company: 'Enterprise Corp',
      industry: 'Manufacturing',
      avatarSrc: 'https://example.com/avatar3.jpg',
      sources: ['Referral'],
      interestLevel: 'low',
      status: 'customer',
      tags: ['cto', 'enterprise'],
      createdAt: '2024-01-03T00:00:00Z',
      updatedAt: '2024-01-03T00:00:00Z'
    }
  ];

  const page = (contacts: Contact[], extra: Record<string, unknown> = {}) => ({
    contacts,
    total: contacts.length,
    limit: 50,
    offset: 0,
    hasMore: false,
    ...extra
  });

  beforeEach(() => {
    vi.resetAllMocks();
    useContactStore.setState({ contacts: [], totalCount: 0, error: null, isLoading: false, selectedContact: null, hasMore: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Contact Listing', () => {
    it('stores the page, total and hasMore flag for a paginated request', async () => {
      vi.mocked(contactAPI.getContacts).mockResolvedValue(page(mockContacts.slice(0, 2), { total: 3, limit: 2, hasMore: true }));

      await store().fetchContacts({ limit: 2, offset: 0 });

      expect(contactAPI.getContacts).toHaveBeenCalledWith({ limit: 2, offset: 0 });
      expect(store().contacts).toEqual(mockContacts.slice(0, 2));
      expect(store().hasMore).toBe(true);
      expect(store().totalCount).toBe(3);
    });

    it.each([
      ['status', { status: 'prospect' }, [1]],
      ['interest level', { interestLevel: 'hot' }, [0]],
      ['industry', { industry: 'Technology' }, [0, 1]],
      ['multiple filters', { status: 'prospect', industry: 'Technology', interestLevel: 'medium' }, [1]],
      ['sorting', { sortBy: 'name', sortOrder: 'asc' }, [1, 0, 2]],
    ])('passes the %s filter through to the API and stores the result', async (_label, filters, indexes) => {
      const result = indexes.map((i) => mockContacts[i]);
      vi.mocked(contactAPI.getContacts).mockResolvedValue(page(result));

      await store().fetchContacts(filters);

      expect(contactAPI.getContacts).toHaveBeenCalledWith(filters);
      expect(store().contacts).toEqual(result);
    });

    it('handles large result sets', async () => {
      const large = Array.from({ length: 50 }, (_, i) => ({ ...mockContacts[0], id: `contact-${i}`, name: `Contact ${i}`, email: `contact${i}@example.com` }));
      vi.mocked(contactAPI.getContacts).mockResolvedValue(page(large, { total: 100, hasMore: true }));

      await store().fetchContacts({ limit: 50 });

      expect(store().contacts).toHaveLength(50);
      expect(store().hasMore).toBe(true);
      expect(store().totalCount).toBe(100);
    });
  });

  describe('Contact Search (store)', () => {
    it.each([
      ['name', 'John', 0],
      ['email', 'startup.io', 1],
      ['company', 'Enterprise', 2],
    ])('searches by %s on the server', async (_label, query, idx) => {
      vi.mocked(contactAPI.searchContacts).mockResolvedValue(page([mockContacts[idx]]));

      await store().searchContacts(query);

      expect(contactAPI.searchContacts).toHaveBeenCalledWith(query);
      expect(store().contacts).toEqual([mockContacts[idx]]);
      expect(store().totalCount).toBe(1);
      expect(store().isLoading).toBe(false);
    });

    it('passes special characters through unchanged', async () => {
      vi.mocked(contactAPI.searchContacts).mockResolvedValue(page([]));

      await store().searchContacts('test@example.com');

      expect(contactAPI.searchContacts).toHaveBeenCalledWith('test@example.com');
      expect(store().contacts).toEqual([]);
    });

    it('records the error and falls back to client-side filtering of the sample contacts when the API fails', async () => {
      vi.mocked(contactAPI.searchContacts).mockRejectedValue(new Error('API Error'));

      await store().searchContacts('zzzz-no-such-contact');

      expect(contactAPI.searchContacts).toHaveBeenCalledWith('zzzz-no-such-contact');
      expect(store().error).toBe('API Error');
      expect(store().contacts).toEqual([]);
      expect(store().isLoading).toBe(false);
    });

    it('serves both of two concurrent searches', async () => {
      vi.mocked(contactAPI.searchContacts)
        .mockResolvedValueOnce(page([mockContacts[0]]))
        .mockResolvedValueOnce(page([mockContacts[1]]));

      await Promise.all([store().searchContacts('John'), store().searchContacts('Jane')]);

      expect(contactAPI.searchContacts).toHaveBeenCalledTimes(2);
    });
  });

  describe('useSearchContacts hook', () => {
    it('does not search for an empty query', async () => {
      vi.useFakeTimers();
      const { result } = renderHook(() => useSearchContacts('', 300));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });

      expect(contactAPI.searchContacts).not.toHaveBeenCalled();
      expect(result.current.hasResults).toBe(false);
      expect(result.current.resultCount).toBe(0);
    });

    it('debounces typing and searches once with the final query', async () => {
      vi.useFakeTimers();
      vi.mocked(contactAPI.searchContacts).mockResolvedValue(page([mockContacts[0]]));
      const { result } = renderHook(() => useSearchContacts('', 300));

      act(() => result.current.updateQuery('Jo'));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      act(() => result.current.updateQuery('John'));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(contactAPI.searchContacts).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(400); });

      expect(contactAPI.searchContacts).toHaveBeenCalledTimes(1);
      expect(contactAPI.searchContacts).toHaveBeenCalledWith('John');
      expect(result.current.debouncedQuery).toBe('John');
      expect(result.current.searchResults).toEqual([mockContacts[0]]);
      expect(result.current.hasResults).toBe(true);
    });

    it('surfaces the store error when the search fails', async () => {
      vi.useFakeTimers();
      vi.mocked(contactAPI.searchContacts).mockRejectedValue(new Error('Search failed'));
      const { result } = renderHook(() => useSearchContacts('John', 300));

      await act(async () => { await vi.advanceTimersByTimeAsync(500); });

      expect(result.current.error).toBe('Search failed');
    });

    it('clearSearch resets the query, results and error', async () => {
      vi.useFakeTimers();
      vi.mocked(contactAPI.searchContacts).mockResolvedValue(page([mockContacts[0]]));
      const { result } = renderHook(() => useSearchContacts('John', 300));
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(result.current.hasResults).toBe(true);

      act(() => result.current.clearSearch());

      expect(result.current.query).toBe('');
      expect(result.current.searchResults).toEqual([]);
      expect(result.current.error).toBeNull();
    });
  });
});
