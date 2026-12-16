/**
 * Email scheduling is not supported.
 *
 * A previous version kept scheduled emails in browser memory and fired them
 * with setTimeout, which silently lost every schedule on reload and only
 * opened a mailto: window. Real scheduling needs a server-side queue and an
 * email provider, so the in-memory scheduler has been removed rather than
 * pretending to work. Only the shape of a scheduled email is kept for callers
 * that still reference the type.
 */
export interface ScheduledEmail {
  id: string;
  to: string;
  subject: string;
  body: string;
  scheduledFor: Date;
  contactId: string;
  template?: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'scheduled' | 'sent' | 'cancelled';
  createdAt: Date;
  sentAt?: Date;
}
