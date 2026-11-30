import { useEffect, useState } from 'react';
import { contactAPI } from '../services/contact-api.service';
import type { Contact } from '../types';
import { SEARCH_DEBOUNCE_MS, SEARCH_HIT_LIMIT, SEARCH_MIN_CHARS } from '../lib/contacts/mergeSearchHits';

/**
 * When only part of the contact list is loaded in the browser (`enabled`: the list hit its load cap), the typed term is
 * also searched on the server so contacts beyond the cap can still be found. Debounced; a newer term or unmount cancels
 * the older result so stale hits never show.
 */
export function useServerContactSearch(term: string, enabled: boolean): { hits: Contact[]; searching: boolean } {
  const [hits, setHits] = useState<Contact[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const q = term.trim();
    if (!enabled || q.length < SEARCH_MIN_CHARS) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      contactAPI.searchContacts(q, { limit: SEARCH_HIT_LIMIT, offset: 0 })
        .then((res) => { if (!cancelled) setHits(res.contacts); })
        .catch(() => { if (!cancelled) setHits([]); }) // local results still show; a failed server search is not an error state
        .finally(() => { if (!cancelled) setSearching(false); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [term, enabled]);

  return { hits, searching };
}
