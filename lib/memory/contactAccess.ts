import type { DbClient } from "./db";

/** Error with an HTTP status so Netlify handlers can map it directly. */
export class AccessError extends Error {
  constructor(message: string, public statusCode: number) {
    super(message);
    this.name = "AccessError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/**
 * True for sample/demo records (isMockData / dataSource === 'mock' / createdBy === 'demo').
 * Postgres folds unquoted camelCase columns to lowercase, so both spellings are checked.
 */
export function isDemoRecord(row: any): boolean {
  if (!row || typeof row !== "object") return false;
  return (
    row.isMockData === true || row.ismockdata === true ||
    row.dataSource === "mock" || row.datasource === "mock" ||
    row.createdBy === "demo" || row.createdby === "demo"
  );
}

/** The few contact fields that are safe and useful to show in the UI / put in prompts (no email/phone). */
export function publicContact(c: any) {
  if (!c) return null;
  return {
    id: c.id,
    name: c.name ?? null,
    title: c.title ?? null,
    company: c.company ?? null,
    industry: c.industry ?? null,
    status: c.status ?? null
  };
}

export function publicDeal(d: any) {
  if (!d) return null;
  return {
    id: d.id,
    stage: d.stage ?? null,
    value: d.value ?? null,
    risk_score: d.risk_score ?? 0,
    objection_level: d.objection_level ?? 0,
    stage_stagnation: d.stage_stagnation ?? 0,
    days_since_reply: d.days_since_reply ?? 0
  };
}

/**
 * Loads a contact that MUST belong to `userId` (contacts.user_id) plus its most recent deal.
 * A missing contact and someone else's contact give the same 404 so ids cannot be probed.
 */
export async function loadOwnedContactAndDeal(db: DbClient, contactId: string, userId: string) {
  if (!isUuid(contactId)) throw new AccessError("contactId must be a valid contact UUID", 400);

  const { data: contact, error: cErr } = await db
    .from("contacts")
    .select("*")
    .eq("id", contactId)
    .eq("user_id", userId)
    .maybeSingle();

  // Database detail stays out of the message (it reaches HTTP clients); callers log via their own error handler.
  if (cErr) throw new AccessError("Failed to load contact", 500);
  if (!contact) throw new AccessError("Contact not found", 404);

  const { data: deal, error: dErr } = await db
    .from("deals")
    .select("*")
    .eq("contact_id", contactId)
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (dErr) throw new AccessError("Failed to load deal", 500);

  return { contact: contact as any, deal: (deal || null) as any };
}
