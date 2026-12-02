import { supabase } from "../core/supabaseClient";
import { buildMemoryPrompt } from "../memory/memoryPrompt";
import { loadAgentMemory } from "../memory/loadMemory";
import { loadOwnedContactAndDeal, publicContact, publicDeal } from "../memory/contactAccess";
import type { DbClient } from "../memory/db";
import { determineMood } from "../mood/determineMood";
import { applyMood } from "../mood/applyMood";
import type { VideoPlan } from "./types";

export type VideoPlanGenerator = (
  prompt: string,
  schema: { name: string; schema: any },
  ctx: { productUrl?: string | undefined }
) => Promise<VideoPlan>;

export interface CreateVideoScriptOptions {
  db?: DbClient;
  /** REQUIRED: the contact must belong to this user. */
  userId: string;
  /** Page the video is about. The model reads it through the web_search tool; the server never fetches it. */
  productUrl?: string;
  generate?: VideoPlanGenerator;
}

export const VIDEO_PLAN_SCHEMA = {
  name: "video_plan",
  schema: {
    type: "object",
    properties: {
      script: { type: "string", description: "Full narration, ready to read aloud" },
      storyboard: {
        type: "array",
        items: {
          type: "object",
          properties: {
            scene: { type: "number" },
            durationSeconds: { type: "number" },
            visual: { type: "string" },
            narration: { type: "string" },
            onScreenText: { type: "string" }
          },
          required: ["scene", "durationSeconds", "visual", "narration", "onScreenText"]
        }
      }
    },
    required: ["script", "storyboard"]
  }
};

async function defaultGenerate(prompt: string, schema: { name: string; schema: any }, ctx: { productUrl?: string | undefined }, userId?: string) {
  const { callOpenAI } = await import("../core/callOpenAI");
  return callOpenAI(prompt, { tier: "default", jsonSchema: schema, webSearch: !!ctx.productUrl, userId });
}

export async function createVideoScript(contactId: string, template: string, opts: CreateVideoScriptOptions) {
  if (!opts || !opts.userId) throw new Error("createVideoScript requires a userId");
  const db = opts.db ?? supabase;
  const generate: VideoPlanGenerator = opts.generate ?? ((p, s, c) => defaultGenerate(p, s, c, opts.userId));

  const { contact, deal } = await loadOwnedContactAndDeal(db, contactId, opts.userId);

  const memory = await loadAgentMemory(contactId, db);
  const memoryBlock = buildMemoryPrompt(memory.short, memory.mid, memory.long);
  const mood = determineMood(contact, deal);

  const basePrompt = `
You are creating a short personalized sales video script and storyboard.

Video goal / template type: ${template}
${opts.productUrl ? `Product or landing page to feature: ${opts.productUrl}\nUse web search on that page to ground every product claim. Do not invent features, prices or customers.` : ""}

Contact:
${JSON.stringify(publicContact(contact), null, 2)}

Deal:
${JSON.stringify(publicDeal(deal), null, 2)}

${memoryBlock}

Task:
- Write a 45-60 second video script with an intro, main value points and a clear call-to-action.
- Use first person ("I", "we") and speak directly to the viewer by name if available.
- Break it into 4-7 storyboard scenes with a duration, a visual direction, the narration for that scene and short on-screen text.
  `;

  const plan = await generate(applyMood(basePrompt, mood), VIDEO_PLAN_SCHEMA, { productUrl: opts.productUrl });
  const scriptText = String(plan?.script || "").trim();
  if (!scriptText || !Array.isArray(plan?.storyboard)) {
    throw new Error("The model returned an invalid video plan");
  }

  return { scriptText, storyboard: plan.storyboard, mood };
}
