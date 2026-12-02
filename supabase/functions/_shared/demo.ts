/**
 * Demo-mode detection for Supabase Edge Functions (mirrors netlify/functions/_demo.js).
 * A request is a demo request ONLY when the client says so (body.demo === true) or sends a
 * contact/recipient snapshot flagged isMockData / dataSource==='mock' / createdBy==='demo'.
 * Demo responses must be flagged `demo: true`, make no OpenAI call and write nothing.
 */

function isMockSnapshot(c: any): boolean {
  return !!c && typeof c === 'object' && (c.isMockData === true || c.dataSource === 'mock' || c.createdBy === 'demo')
}

export function isDemoRequest(body: any): boolean {
  if (!body || typeof body !== 'object') return false
  if (body.demo === true) return true
  return isMockSnapshot(body.contact) || isMockSnapshot(body.contactData) || isMockSnapshot(body.deal) || isMockSnapshot(body.recipient)
}
