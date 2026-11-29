import { describe, it, expect, vi, beforeEach } from 'vitest';

const USER = 'user-1';
let rows: any[] = [];
const moves: Array<[string, string]> = [];
const updates: Array<{ id: string; file_path: string }> = [];
let failMove = false;
let failUpdate = false;

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: USER } } }) },
    from: () => ({
      select: () => ({ in: async () => ({ data: rows, error: null }) }),
      update: (patch: any) => ({ eq: async (_c: string, id: string) => {
        if (failUpdate) return { error: { message: 'rls' } };
        updates.push({ id, file_path: patch.file_path }); return { error: null };
      } }),
    }),
    storage: { from: () => ({ move: async (a: string, b: string) => { moves.push([a, b]); return failMove ? { error: { message: 'denied' } } : { error: null }; } }) },
  },
}));

import { migrateLegacyAttachments } from '../lib/merge/migrateLegacyAttachments';

beforeEach(() => { rows = []; moves.length = 0; updates.length = 0; failMove = false; failUpdate = false; });

describe('migrateLegacyAttachments', () => {
  it('moves legacy `<contactId>/...` objects under the owner folder and updates the rows; leaves new-layout ones alone', async () => {
    rows = [
      { id: 'a1', contact_id: 'c-loser', file_path: 'c-loser/old.pdf' },
      { id: 'a2', contact_id: 'c-loser', file_path: `${USER}/c-loser/new.pdf` },
    ];
    expect(await migrateLegacyAttachments(['c-loser'])).toBe(1);
    expect(moves).toEqual([['c-loser/old.pdf', `${USER}/c-loser/a1-old.pdf`]]);
    expect(updates).toEqual([{ id: 'a1', file_path: `${USER}/c-loser/a1-old.pdf` }]);
  });

  it('aborts (throws) when a move fails so the merge does not delete a still-needed folder', async () => {
    rows = [{ id: 'a1', contact_id: 'c-loser', file_path: 'c-loser/old.pdf' }];
    failMove = true;
    await expect(migrateLegacyAttachments(['c-loser'])).rejects.toThrow(/Could not move/);
    expect(updates).toHaveLength(0);
  });

  it('puts the file back when the row update fails', async () => {
    rows = [{ id: 'a1', contact_id: 'c-loser', file_path: 'c-loser/old.pdf' }];
    failUpdate = true;
    await expect(migrateLegacyAttachments(['c-loser'])).rejects.toThrow(/Could not update/);
    expect(moves).toEqual([['c-loser/old.pdf', `${USER}/c-loser/a1-old.pdf`], [`${USER}/c-loser/a1-old.pdf`, 'c-loser/old.pdf']]);
  });

  it('does nothing without losers', async () => {
    expect(await migrateLegacyAttachments([])).toBe(0);
  });
});
