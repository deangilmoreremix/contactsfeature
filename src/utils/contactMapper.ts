/**
 * Maps between the app's camelCase `Contact` and the snake_case `contacts` table.
 *
 * Reads accept all three spellings that exist in this project's history:
 *   snake_case (canonical, see 20261212000000_reconcile_contacts_columns.sql),
 *   the legacy lowercase columns Postgres created from unquoted camelCase (`firstname`),
 *   and camelCase (rows that already went through this mapper, or JSON blobs).
 * Writes always use snake_case.
 */
import type { Contact } from '../types/contact';

/** camelCase app field -> canonical snake_case column. */
export const CONTACT_COLUMNS = {
  name: 'name',
  email: 'email',
  phone: 'phone',
  title: 'title',
  company: 'company',
  industry: 'industry',
  sources: 'sources',
  status: 'status',
  notes: 'notes',
  tags: 'tags',
  firstName: 'first_name',
  lastName: 'last_name',
  avatarSrc: 'avatar_src',
  interestLevel: 'interest_level',
  lastConnected: 'last_connected',
  aiScore: 'ai_score',
  isFavorite: 'is_favorite',
  socialProfiles: 'social_profiles',
  customFields: 'custom_fields',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  isMockData: 'is_mock_data',
  isExample: 'is_example',
  dataSource: 'data_source',
  createdBy: 'created_by',
  mockDataType: 'mock_data_type',
} as const;

type ContactField = keyof typeof CONTACT_COLUMNS;
type Row = Record<string, unknown>;

/** Client-only fields that have no column and are never sent to the database. */
const CLIENT_ONLY_FIELDS = new Set([
  'id',
  'activityLog',
  'gamificationStats',
  'nextSendDate',
  'isTeamMember',
  'role',
]);

/** Column name for a field (used for filters and sorting). Unknown names pass through. */
export function contactColumn(field: string): string {
  return (CONTACT_COLUMNS as Record<string, string>)[field] ?? field;
}

const pick = (row: Row, field: ContactField): unknown => {
  const snake = CONTACT_COLUMNS[field];
  const lower = field.toLowerCase();
  if (row[snake] !== undefined && row[snake] !== null) return row[snake];
  if (row[field] !== undefined && row[field] !== null) return row[field];
  if (row[lower] !== undefined && row[lower] !== null) return row[lower];
  return undefined;
};

/** Database row -> app Contact. Missing optional values stay undefined; nothing is invented. */
export function fromDbRow(row: Row): Contact {
  const out: Row = { id: row['id'] };
  for (const field of Object.keys(CONTACT_COLUMNS) as ContactField[]) {
    const value = pick(row, field);
    if (value !== undefined) out[field] = value;
  }

  const first = typeof out['firstName'] === 'string' ? out['firstName'] : '';
  const last = typeof out['lastName'] === 'string' ? out['lastName'] : '';
  if (!out['name'] && (first || last)) out['name'] = `${first} ${last}`.trim();
  // Legacy `lead_score` held the AI score before ai_score existed.
  if (out['aiScore'] === undefined && typeof row['lead_score'] === 'number') out['aiScore'] = row['lead_score'];

  return out as unknown as Contact;
}

/** App Contact (or partial update) -> snake_case row. Undefined values and client-only fields are omitted. */
export function toDbRow(contact: Partial<Contact> | Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(contact)) {
    if (value === undefined || CLIENT_ONLY_FIELDS.has(key)) continue;
    const column = (CONTACT_COLUMNS as Record<string, string>)[key];
    if (column) out[column] = value;
  }
  return out;
}
