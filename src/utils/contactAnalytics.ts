/**
 * Derive contact analytics from real `contact_activities` rows.
 * Pure functions: no network, no randomness, no sample data.
 */

export interface ActivityRow {
  activity_type?: string | null;
  created_at?: string | null;
  metadata?: Record<string, unknown> | null;
}

export type Channel = 'email' | 'call' | 'sms' | 'meeting' | 'linkedin' | 'other';
export type TimeRange = '1m' | '3m' | '6m' | '1y';

const RANGE_DAYS: Record<TimeRange, number> = { '1m': 30, '3m': 90, '6m': 180, '1y': 365 };
const DAY_MS = 86_400_000;

export const CHANNEL_COLORS: Record<Channel, string> = {
  email: '#3b82f6',
  call: '#10b981',
  sms: '#8b5cf6',
  meeting: '#f59e0b',
  linkedin: '#0077b5',
  other: '#9ca3af',
};

const CHANNEL_LABELS: Record<Channel, string> = {
  email: 'Email',
  call: 'Call',
  sms: 'SMS',
  meeting: 'Meeting',
  linkedin: 'LinkedIn',
  other: 'Other',
};

export function channelOf(activityType: string | null | undefined): Channel {
  const t = (activityType ?? '').toLowerCase();
  if (t.includes('email') || t.includes('mail')) return 'email';
  if (t.includes('call') || t.includes('phone')) return 'call';
  if (t.includes('sms') || t.includes('text_message')) return 'sms';
  if (t.includes('meeting') || t.includes('demo') || t.includes('video')) return 'meeting';
  if (t.includes('linkedin')) return 'linkedin';
  return 'other';
}

/** Activity types that are communication touchpoints, as opposed to record edits. */
const isInteraction = (a: ActivityRow): boolean => {
  const t = (a.activity_type ?? '').toLowerCase();
  if (t.includes('updated') || t.includes('field') || t.includes('created') || t.includes('added')) return false;
  return channelOf(t) !== 'other';
};

const toDate = (a: ActivityRow): Date | null => {
  if (!a.created_at) return null;
  const d = new Date(a.created_at);
  return Number.isNaN(d.getTime()) ? null : d;
};

export interface DerivedAnalytics {
  interactions: number;
  previousInteractions: number;
  byChannel: Record<Channel, number>;
  previousByChannel: Record<Channel, number>;
  monthly: Array<{ month: string; email: number; call: number; meeting: number; sms: number }>;
  channels: Array<{ name: string; channel: Channel; value: number; percent: number; color: string }>;
  weekday: Array<{ day: string; interactions: number }>;
  lastInteractionDaysAgo: number | null;
  hasData: boolean;
}

const emptyChannels = (): Record<Channel, number> => ({ email: 0, call: 0, sms: 0, meeting: 0, linkedin: 0, other: 0 });

export function deriveAnalytics(activities: ActivityRow[], range: TimeRange, now: Date = new Date()): DerivedAnalytics {
  const days = RANGE_DAYS[range];
  const start = now.getTime() - days * DAY_MS;
  const prevStart = start - days * DAY_MS;

  const byChannel = emptyChannels();
  const previousByChannel = emptyChannels();
  const monthlyMap = new Map<string, { month: string; email: number; call: number; meeting: number; sms: number; sort: number }>();
  const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];
  let interactions = 0;
  let previousInteractions = 0;
  let last: number | null = null;

  for (const a of activities) {
    if (!isInteraction(a)) continue;
    const d = toDate(a);
    if (!d) continue;
    const ts = d.getTime();
    const channel = channelOf(a.activity_type);
    if (last === null || ts > last) last = ts;

    if (ts >= start && ts <= now.getTime()) {
      interactions += 1;
      byChannel[channel] += 1;
      weekdayCounts[d.getDay()] = (weekdayCounts[d.getDay()] ?? 0) + 1;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const row = monthlyMap.get(key) ?? {
        month: d.toLocaleString('en-US', { month: 'short', year: days > 180 ? '2-digit' : undefined }),
        email: 0, call: 0, meeting: 0, sms: 0, sort: d.getFullYear() * 12 + d.getMonth(),
      };
      if (channel === 'email' || channel === 'call' || channel === 'meeting' || channel === 'sms') row[channel] += 1;
      monthlyMap.set(key, row);
    } else if (ts >= prevStart && ts < start) {
      previousInteractions += 1;
      previousByChannel[channel] += 1;
    }
  }

  const monthly = [...monthlyMap.values()]
    .sort((a, b) => a.sort - b.sort)
    .map(({ sort: _sort, ...rest }) => rest);

  const channels = (Object.keys(byChannel) as Channel[])
    .filter((c) => byChannel[c] > 0)
    .map((c) => ({
      name: CHANNEL_LABELS[c],
      channel: c,
      value: byChannel[c],
      percent: interactions ? Math.round((byChannel[c] / interactions) * 100) : 0,
      color: CHANNEL_COLORS[c],
    }));

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekday = dayNames.map((day, i) => ({ day, interactions: weekdayCounts[i] ?? 0 }));

  return {
    interactions,
    previousInteractions,
    byChannel,
    previousByChannel,
    monthly,
    channels,
    weekday,
    lastInteractionDaysAgo: last === null ? null : Math.max(0, Math.floor((now.getTime() - last) / DAY_MS)),
    hasData: interactions + previousInteractions > 0,
  };
}

/** Percent change string, or "n/a" when there is no previous period to compare with. */
export function formatChange(current: number, previous: number): { text: string; trend: 'up' | 'down' | 'flat' } {
  if (previous === 0) return { text: current === 0 ? '0%' : 'new', trend: current === 0 ? 'flat' : 'up' };
  const pct = ((current - previous) / previous) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return { text: `${rounded > 0 ? '+' : ''}${rounded}%`, trend: rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat' };
}
