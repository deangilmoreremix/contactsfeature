import { supabase } from "../core/supabaseClient";
import { logger } from "../core/logger";
import { updateShortTerm } from "../memory/updateShortTerm";
import { loadAgentMemory } from "../memory/loadMemory";
import { buildMemoryPrompt } from "../memory/memoryPrompt";
import { loadOwnedContactAndDeal, publicContact, publicDeal } from "../memory/contactAccess";
import type { DbClient } from "../memory/db";
import { applyMood } from "../mood/applyMood";
import { determineMood } from "../mood/determineMood";
import { queueVoiceJob } from "./queueVoiceJob";
import type { SynthesizedAudio } from "./createVoiceMessage";

export type TextGenerator = (prompt: string) => Promise<string>;

export interface VoiceAgentOptions {
  /** Supabase client. Defaults to the shared client. */
  db?: DbClient;
  /** Required for user-initiated runs: the contact must belong to this user. */
  userId?: string;
  /** Rep's talking points / draft to turn into the voicemail. */
  talkingPoints?: string;
  /** Use talkingPoints as the final script (still personalised with {{name}}) instead of rewriting. */
  verbatim?: boolean;
  /** Model call (Responses API). Defaults to lib/core/callOpenAI "fast" tier. */
  generateText?: TextGenerator;
  /** Text-to-speech. When omitted the job is queued 'pending' for processPendingVoiceJobs. */
  synthesize?: (script: string) => Promise<SynthesizedAudio>;
}

async function defaultGenerateText(prompt: string): Promise<string> {
  const { callOpenAI } = await import("../core/callOpenAI");
  const out = await callOpenAI(prompt, { tier: "fast" });
  return typeof out === "string" ? out : JSON.stringify(out);
}

/** Replaces {{name}} / {{first_name}} / {{company}} placeholders from the contact record. */
export function fillPlaceholders(text: string, contact: any): string {
  const name = String(contact.name || "").trim();
  const first = name.split(/\s+/)[0] || "there";
  return text
    .replace(/\{\{\s*(first_?name|name)\s*\}\}/gi, (_m, k: string) => (/first/i.test(k) ? first : name || first))
    .replace(/\{\{\s*company\s*\}\}/gi, String(contact.company || "your company"));
}

/**
 * High-level voice SDR/AE agent:
 *  - builds a personalised voicemail script (mood + memory aware)
 *  - synthesizes audio when a synthesizer is supplied, and stores a voice_jobs row
 * It never delivers anything: delivery is a separate provider-backed step (processPendingVoiceJobs).
 */
export async function runVoiceAgent(contactId: string, mode: "sdr" | "ae" = "sdr", opts: VoiceAgentOptions = {}) {
  const db = opts.db ?? supabase;
  const generateText = opts.generateText ?? defaultGenerateText;

  let contact: any;
  let deal: any;
  if (opts.userId) {
    ({ contact, deal } = await loadOwnedContactAndDeal(db, contactId, opts.userId));
  } else {
    const { data, error } = await db.from("contacts").select("*").eq("id", contactId).maybeSingle();
    if (error || !data) throw new Error("Contact not found");
    contact = data;
    const { data: d } = await db.from("deals").select("*").eq("contact_id", contactId)
      .order("updated_at", { ascending: false }).limit(1).maybeSingle();
    deal = d || null;
  }

  const memory = await loadAgentMemory(contactId, db);
  const mood = determineMood(contact, deal);
  const memoryBlock = buildMemoryPrompt(memory.short, memory.mid, memory.long);

  let scriptText: string;
  const points = (opts.talkingPoints || "").trim();
  if (opts.verbatim && points) {
    scriptText = fillPlaceholders(points, contact);
  } else {
    const role =
      mode === "sdr"
        ? "You are an SDR leaving a short, friendly voicemail."
        : "You are an AE leaving a concise, value-packed voicemail.";

    const prompt = `
${role}

Contact:
${JSON.stringify(publicContact(contact), null, 2)}

Deal:
${JSON.stringify(publicDeal(deal), null, 2)}

${memoryBlock}

${points ? `Rep's talking points / draft (the source of truth for what to say):\n${fillPlaceholders(points, contact)}\n` : ""}
Task:
- Write a 20-40 second voice message script.
- Make it sound natural when spoken.${points ? "\n- Only use claims that appear in the talking points or the context above; do not invent facts, numbers or customers." : ""}
- End with a clear but low-pressure call-to-action.
Return ONLY the voicemail script text.
  `;
    scriptText = (await generateText(applyMood(prompt, mood))).trim();
  }

  if (!scriptText) throw new Error("The model returned an empty voicemail script");

  let audio: SynthesizedAudio | null = null;
  let jobError: string | null = null;
  if (opts.synthesize) {
    try {
      audio = await opts.synthesize(scriptText);
    } catch (e: any) {
      jobError = e?.message || "Voice synthesis failed";
      // Keep the script on a failed job so the work is not lost, then surface the real error.
      await queueVoiceJob({ contact_id: contactId, script: scriptText, mood, status: "failed", error: jobError }, db);
      throw e;
    }
  }

  const job = await queueVoiceJob(
    {
      contact_id: contactId,
      script: scriptText,
      mood,
      status: audio ? "ready" : "pending",
      audio_base64: audio?.base64 ?? null,
      audio_mime: audio?.mimeType ?? null
    },
    db
  );

  // Save to short-term memory (best effort: returns {error}, never throws)
  await updateShortTerm(
    contactId,
    { last_message: scriptText, last_agent: mode === "sdr" ? "voice_sdr" : "voice_ae", last_channel: "voice" },
    db
  );

  logger.info("Voice agent saved job", { contactId, jobId: job.id, status: job.status });

  return {
    job_id: job.id as string,
    script: scriptText,
    mood,
    status: job.status as string,
    audio
  };
}
