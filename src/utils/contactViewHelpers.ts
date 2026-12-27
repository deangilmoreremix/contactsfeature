import type { Contact } from '../types/contact';
import type { KanbanColumn } from '../types/view';

export type ContactStatus = Contact['status'];

/** Id of the synthetic column that holds contacts with no/unknown value. */
export const UNASSIGNED_COLUMN_ID = '__unassigned__';

/** Every status the Contact type allows, in pipeline order. */
export const STATUS_COLUMNS: KanbanColumn[] = [
  { id: 'lead', title: 'Lead', order: 0, color: '#3B82F6' },
  { id: 'prospect', title: 'Prospect', order: 1, color: '#8B5CF6' },
  { id: 'pending', title: 'Pending', order: 2, color: '#F59E0B' },
  { id: 'active', title: 'Active', order: 3, color: '#06B6D4' },
  { id: 'customer', title: 'Customer', order: 4, color: '#10B981' },
  { id: 'inactive', title: 'Inactive', order: 5, color: '#6B7280' },
  { id: 'churned', title: 'Churned', order: 6, color: '#EF4444' }
];

const UNASSIGNED_COLUMN: KanbanColumn = {
  id: UNASSIGNED_COLUMN_ID,
  title: 'Other / Unassigned',
  order: 0,
  color: '#9CA3AF'
};

/**
 * Merge saved columns with every real status so none is hidden. Saved order is
 * kept; missing statuses are appended in pipeline order. The unassigned column
 * is always last. Result orders are renumbered.
 */
export function buildKanbanColumns(
  saved: KanbanColumn[] | null | undefined,
  columnField: string = 'status'
): KanbanColumn[] {
  const base = [...(saved ?? [])]
    .filter(c => c.id !== UNASSIGNED_COLUMN_ID)
    .sort((a, b) => a.order - b.order);
  if (columnField === 'status') {
    const have = new Set(base.map(c => c.id));
    for (const col of STATUS_COLUMNS) {
      if (!have.has(col.id)) base.push({ ...col });
    }
  }
  return [...base, { ...UNASSIGNED_COLUMN }].map((c, i) => ({ ...c, order: i }));
}

/** Group contacts into columns; values matching no column go to Unassigned. */
export function groupContactsByColumn(
  contacts: Contact[],
  columns: KanbanColumn[],
  columnField: string = 'status'
): Record<string, Contact[]> {
  const groups: Record<string, Contact[]> = {};
  for (const col of columns) groups[col.id] = [];
  if (!(UNASSIGNED_COLUMN_ID in groups)) groups[UNASSIGNED_COLUMN_ID] = [];
  for (const contact of contacts) {
    const value = (contact as unknown as Record<string, unknown>)[columnField];
    const key = typeof value === 'string' && value in groups && value !== UNASSIGNED_COLUMN_ID
      ? value
      : UNASSIGNED_COLUMN_ID;
    (groups[key] ??= []).push(contact);
  }
  return groups;
}

export interface DashboardStats {
  total: number;
  /** Mean aiScore over contacts that have a numeric score; null when none. */
  avgAIScore: number | null;
  scoredCount: number;
  hotLeads: number;
  customers: number;
  /** Percentage 0-100 (one decimal); 0 when there are no contacts. */
  conversionRate: number;
  statusDistribution: { id: string; name: string; value: number; color: string }[];
  industryData: { name: string; count: number }[];
  topContacts: Contact[];
}

export function computeDashboardStats(contacts: Contact[]): DashboardStats {
  const total = contacts.length;
  const scored = contacts.filter(
    c => typeof c.aiScore === 'number' && Number.isFinite(c.aiScore)
  );
  const avgAIScore = scored.length
    ? scored.reduce((s, c) => s + (c.aiScore as number), 0) / scored.length
    : null;
  const customers = contacts.filter(c => c.status === 'customer').length;
  const known = new Set(STATUS_COLUMNS.map(c => c.id));

  const statusDistribution = STATUS_COLUMNS.map(col => ({
    id: col.id,
    name: col.title,
    value: contacts.filter(c => c.status === col.id).length,
    color: col.color
  }));
  const other = contacts.filter(c => !known.has(c.status as string)).length;
  if (other > 0) {
    statusDistribution.push({ id: UNASSIGNED_COLUMN_ID, name: 'Other', value: other, color: '#9CA3AF' });
  }

  const industryCounts = new Map<string, number>();
  for (const c of contacts) {
    const name = c.industry?.trim() || 'Unknown';
    industryCounts.set(name, (industryCounts.get(name) ?? 0) + 1);
  }
  const industryData = [...industryCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const topContacts = [...scored]
    .sort((a, b) => (b.aiScore as number) - (a.aiScore as number))
    .slice(0, 5);

  return {
    total,
    avgAIScore,
    scoredCount: scored.length,
    hotLeads: contacts.filter(c => c.interestLevel === 'hot').length,
    customers,
    conversionRate: total > 0 ? Math.round((customers / total) * 1000) / 10 : 0,
    statusDistribution,
    industryData,
    topContacts
  };
}

/** Contacts that existed by the end of each of the last `days` days. */
export function computeContactTrend(
  contacts: Contact[],
  days: number = 7,
  now: Date = new Date()
): { date: string; contacts: number }[] {
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(now);
    date.setDate(date.getDate() - (days - 1 - i));
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);
    return {
      date: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      contacts: contacts.filter(c => {
        const created = new Date(c.createdAt);
        return !Number.isNaN(created.getTime()) && created <= endOfDay;
      }).length
    };
  });
}
