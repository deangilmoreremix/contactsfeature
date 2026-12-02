/** Date/timezone helpers. All stored values are UTC ISO strings; IANA zones are only used for input and slot generation. */

export const DEFAULT_DURATION_MIN = 30;

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface LocalParts { y: number; mo: number; d: number; h: number; mi: number; s: number }

export function localParts(date: Date, tz: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") };
}

function offsetMs(date: Date, tz: string): number {
  const p = localParts(date, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** Wall-clock time in `tz` -> the matching UTC instant (DST-safe except for non-existent local times). */
export function zonedTimeToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - offsetMs(new Date(guess), tz);
  const second = guess - offsetMs(new Date(first), tz);
  return new Date(second);
}

const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;
const LOCAL_ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

/**
 * Parses an ISO datetime. With an explicit offset/Z it is used as is; otherwise the wall-clock
 * value is interpreted in `timezone` (default UTC). Returns null when unparseable.
 */
export function parseDateTime(input: unknown, timezone = "UTC"): Date | null {
  if (typeof input !== "string" || !input.trim()) return null;
  const s = input.trim();
  if (HAS_OFFSET.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  const m = LOCAL_ISO.exec(s);
  if (!m) return null;
  const n = (i: number) => Number(m[i]);
  const d = zonedTimeToUtc(n(1), n(2), n(3), n(4), n(5), timezone);
  return isNaN(d.getTime()) ? null : d;
}
