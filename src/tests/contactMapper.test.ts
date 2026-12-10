import { describe, it, expect } from 'vitest';
import { fromDbRow, toDbRow, contactColumn } from '../utils/contactMapper';

describe('contactMapper', () => {
  it('reads canonical snake_case rows', () => {
    const c = fromDbRow({
      id: '1', first_name: 'Ada', last_name: 'Lovelace', email: 'a@x.co', ai_score: 80,
      interest_level: 'hot', is_favorite: true, created_at: '2026-01-01',
    });
    expect(c).toMatchObject({ id: '1', firstName: 'Ada', lastName: 'Lovelace', aiScore: 80, interestLevel: 'hot', isFavorite: true, createdAt: '2026-01-01' });
  });

  it('reads legacy lowercase columns created from unquoted camelCase', () => {
    const c = fromDbRow({ id: '2', firstname: 'Bo', lastname: 'K', aiscore: 55, interestlevel: 'cold', createdat: 't' });
    expect(c).toMatchObject({ firstName: 'Bo', lastName: 'K', aiScore: 55, interestLevel: 'cold', createdAt: 't' });
  });

  it('prefers the canonical column over a legacy one', () => {
    expect(fromDbRow({ id: '3', ai_score: 90, aiscore: 10 })).toMatchObject({ aiScore: 90 });
  });

  it('falls back to lead_score and builds name from parts without inventing values', () => {
    const c = fromDbRow({ id: '4', first_name: 'Cy', last_name: 'D', lead_score: 42 });
    expect(c).toMatchObject({ name: 'Cy D', aiScore: 42 });
    const bare = fromDbRow({ id: '5' }) as unknown as Record<string, unknown>;
    expect(Object.keys(bare)).toEqual(['id']);
  });

  it('writes snake_case, drops undefined and client-only fields', () => {
    const row = toDbRow({
      firstName: 'Ada', lastName: 'L', aiScore: 70, interestLevel: 'hot', notes: undefined,
      activityLog: [], nextSendDate: 'x', isTeamMember: true, id: 'nope',
    } as never);
    expect(row).toEqual({ first_name: 'Ada', last_name: 'L', ai_score: 70, interest_level: 'hot' });
  });

  it('maps filter and sort field names to columns', () => {
    expect(contactColumn('aiScore')).toBe('ai_score');
    expect(contactColumn('interestLevel')).toBe('interest_level');
    expect(contactColumn('createdAt')).toBe('created_at');
    expect(contactColumn('company')).toBe('company');
    expect(contactColumn('something_else')).toBe('something_else');
  });
});
