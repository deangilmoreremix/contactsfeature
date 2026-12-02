import { CalendarEventRow, eventRange, generateFreeSlots, Slot } from "./availability";
import { DEFAULT_DURATION_MIN } from "./time";

export interface ProposeAI {
  json<T = any>(prompt: string, opts: { name: string; schema: any; tier?: "fast" | "default" | "thinking" }): Promise<T>;
}

export interface ProposeTimesInput {
  contact?: any;
  events: CalendarEventRow[];
  timezone: string;
  /** Without an AI client the first free slot per day is returned (source: "availability"). */
  ai?: ProposeAI | undefined;
  count?: number | undefined;
  durationMinutes?: number | undefined;
  now?: Date | undefined;
}

export interface ProposedSlot extends Slot { reason?: string | undefined }

const PICK_SCHEMA = {
  type: "object",
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        properties: { index: { type: "integer" }, reason: { type: "string" } },
        required: ["index", "reason"],
      },
    },
  },
  required: ["picks"],
};

/**
 * Proposes meeting times that are actually free for the user. Candidate slots come from real
 * availability (weekday business hours in the user's timezone minus existing events); the AI only
 * chooses among them, so it can never invent a time that collides. AI errors propagate.
 */
export async function proposeTimes(input: ProposeTimesInput): Promise<{ slots: ProposedSlot[]; source: "ai" | "availability"; timezone: string }> {
  const count = Math.max(1, Math.min(input.count || 3, 5));
  const busy = input.events.map(eventRange).filter((r): r is { start: number; end: number } => !!r);
  const candidates = generateFreeSlots(busy, {
    timezone: input.timezone,
    now: input.now,
    durationMinutes: input.durationMinutes || DEFAULT_DURATION_MIN,
    maxSlots: 60,
  });
  if (candidates.length === 0) return { slots: [], source: input.ai ? "ai" : "availability", timezone: input.timezone };

  if (!input.ai) {
    const seenDays = new Set<string>();
    const picked: ProposedSlot[] = [];
    for (const c of candidates) {
      const day = new Date(c.start).toLocaleDateString("en-CA", { timeZone: input.timezone });
      if (seenDays.has(day)) continue;
      seenDays.add(day);
      picked.push(c);
      if (picked.length >= count) break;
    }
    return { slots: picked, source: "availability", timezone: input.timezone };
  }

  const c = input.contact || {};
  const list = candidates
    .map((s, i) => `${i}: ${new Date(s.start).toLocaleString("en-US", { timeZone: input.timezone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`)
    .join("\n");
  const prompt = `Choose ${count} meeting slots for a sales call with this contact from the numbered free slots (times shown in ${input.timezone}).
Prefer different days, avoid very early or very late times, and spread the options.
Contact: ${JSON.stringify({ name: c.name, company: c.company, title: c.title })}

Free slots:
${list}

Return only picks that use the slot numbers above, with a one-sentence reason each.`;
  const out = await input.ai.json<{ picks: Array<{ index: number; reason: string }> }>(prompt, {
    name: "propose_times",
    schema: PICK_SCHEMA,
    tier: "fast",
  });
  const used = new Set<number>();
  const slots: ProposedSlot[] = [];
  for (const p of out.picks || []) {
    if (!Number.isInteger(p.index) || p.index < 0 || p.index >= candidates.length || used.has(p.index)) continue;
    used.add(p.index);
    const cand = candidates[p.index];
    if (!cand) continue;
    slots.push({ ...cand, reason: p.reason });
    if (slots.length >= count) break;
  }
  if (slots.length === 0) throw new Error("The AI did not select any valid meeting slot");
  slots.sort((a, b) => a.start.localeCompare(b.start));
  return { slots, source: "ai", timezone: input.timezone };
}
