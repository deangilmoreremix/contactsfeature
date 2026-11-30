import { describe, it, expect } from 'vitest';
import { compositeFromRow } from '../lib/fields/compositeFields';
import { applyContactRealtime } from '../lib/contacts/softDelete';

describe('realtime contact rows', () => {
  it('maps snake_case composite columns to the camelCase fields the UI reads before merging', () => {
    const existing: any = { id: 'c1', email: 'a@x.io', additionalEmails: [{ label: 'Work', value: 'old@x.io' }] };
    const row: any = { id: 'c1', email: 'a@x.io', additional_emails: [{ label: 'Work', value: 'new@x.io' }], deleted_at: null };
    const next = applyContactRealtime({ contacts: [existing], trashed: [] }, 'UPDATE' as any, compositeFromRow(row), compositeFromRow({}));
    const c: any = next.contacts[0];
    expect(c.additionalEmails).toEqual([{ label: 'Work', value: 'new@x.io' }]);
    expect(c.additional_emails).toBeUndefined();
  });
});
