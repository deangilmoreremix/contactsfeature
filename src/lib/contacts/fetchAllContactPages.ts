/**
 * Loads a contact list page by page. The contacts screens search, filter, deduplicate and export against the array held in
 * the store, so loading only the API's default first page (50) made every later contact unreachable. When the caller did not
 * ask for a specific page (`limit`/`offset` unset) all pages are loaded, up to `cap` rows so a huge database cannot freeze the
 * browser; `hasMore` is true when the cap cut the list short. A call with an explicit limit/offset is a single page, as before.
 */
export interface ContactPage<T> {
  contacts: T[];
  total: number;
  hasMore: boolean;
}

export interface FetchAllOptions {
  pageSize?: number;
  cap?: number;
}

export const DEFAULT_PAGE_SIZE = 500;
export const DEFAULT_CAP = 5000;

export async function fetchAllContactPages<T>(
  getPage: (filters: { limit: number; offset: number } & Record<string, unknown>) => Promise<ContactPage<T>>,
  filters: Record<string, unknown> = {},
  { pageSize = DEFAULT_PAGE_SIZE, cap = DEFAULT_CAP }: FetchAllOptions = {},
): Promise<ContactPage<T>> {
  if (filters['limit'] !== undefined || filters['offset'] !== undefined) {
    return getPage({ ...filters } as { limit: number; offset: number });
  }
  const all: T[] = [];
  let total = 0;
  let hasMore = false;
  while (all.length < cap) {
    const page = await getPage({ ...filters, limit: Math.min(pageSize, cap - all.length), offset: all.length });
    all.push(...page.contacts);
    total = page.total;
    hasMore = page.hasMore;
    if (!page.hasMore || page.contacts.length === 0) break;
  }
  return { contacts: all, total, hasMore };
}
