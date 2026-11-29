/**
 * Projection applied to each row of an import before it is persisted (shared by both contact stores).
 * The wizard can map more than the basic columns (extra emails/phones, links, address, social profiles, custom fields);
 * those keys are carried through when present so a successful import never silently drops mapped data.
 */
const EXTRA_KEYS = ['additionalEmails', 'additionalPhones', 'links', 'address', 'socialProfiles', 'customFields'] as const;

const hasValue = (v: unknown): boolean =>
  v != null && v !== '' && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);

export function projectImportedContact(contact: Record<string, any>): Record<string, any> {
  const extras: Record<string, unknown> = {};
  for (const key of EXTRA_KEYS) {
    if (hasValue(contact[key])) extras[key] = contact[key];
  }
  return {
    firstName: contact['firstName'] || '',
    lastName: contact['lastName'] || '',
    name: contact['name'] || `${contact['firstName'] || ''} ${contact['lastName'] || ''}`.trim(),
    email: contact['email'] || '',
    phone: contact['phone'],
    title: contact['title'] || '',
    company: contact['company'] || '',
    industry: contact['industry'],
    sources: contact['sources'] || ['Manual Import'],
    interestLevel: contact['interestLevel'] || 'medium',
    status: contact['status'] || 'lead',
    notes: contact['notes'],
    tags: contact['tags'],
    ...extras,
  };
}
