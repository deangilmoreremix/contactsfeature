import { describe, it, expect } from 'vitest';
import type { Contact } from '../types/contact';
import {
  STATUS_COLUMNS,
  UNASSIGNED_COLUMN_ID,
  buildKanbanColumns,
  groupContactsByColumn
} from '../utils/contactViewHelpers';

const make = (id: string, status: unknown): Contact =>
  ({ id, status } as unknown as Contact);

describe('buildKanbanColumns', () => {
  it('has a column for every status the Contact type allows', () => {
    const ids = buildKanbanColumns(null).map(c => c.id);
    for (const s of ['active', 'pending', 'inactive', 'lead', 'prospect', 'customer', 'churned']) {
      expect(ids).toContain(s);
    }
    expect(ids[ids.length - 1]).toBe(UNASSIGNED_COLUMN_ID);
    expect(STATUS_COLUMNS).toHaveLength(7);
  });

  it('keeps saved order and appends missing statuses', () => {
    const saved = [
      { id: 'customer', title: 'Customer', order: 0, color: '#000' },
      { id: 'lead', title: 'Lead', order: 1, color: '#000' }
    ];
    const ids = buildKanbanColumns(saved).map(c => c.id);
    expect(ids.slice(0, 2)).toEqual(['customer', 'lead']);
    expect(ids).toContain('churned');
  });

  it('does not add status columns for other fields', () => {
    const ids = buildKanbanColumns([], 'interestLevel').map(c => c.id);
    expect(ids).toEqual([UNASSIGNED_COLUMN_ID]);
  });
});

describe('groupContactsByColumn', () => {
  it('puts unknown/undefined status into Unassigned and loses nobody', () => {
    const cols = buildKanbanColumns(null);
    const contacts = [make('1', 'lead'), make('2', undefined), make('3', 'weird'), make('4', 'churned')];
    const g = groupContactsByColumn(contacts, cols);
    expect(g['lead']?.map(c => c.id)).toEqual(['1']);
    expect(g['churned']?.map(c => c.id)).toEqual(['4']);
    expect(g[UNASSIGNED_COLUMN_ID]?.map(c => c.id)).toEqual(['2', '3']);
    const total = Object.values(g).reduce((n, a) => n + a.length, 0);
    expect(total).toBe(contacts.length);
  });
});
