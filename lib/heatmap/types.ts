import type { DbClient } from "../memory/db";

export interface HeatmapDeal {
  deal_id: string;
  contact_id: string;
  contact_name: string | null;
  contact_email: string | null;
  stage: string;
  value: number;
  risk_score: number;
  days_since_reply: number;
  objection_level: number;
  stage_stagnation: number;
  updated_at: string;
}

/** Structured model call injected by the caller (Netlify functions pass the Responses API helper). */
export type JsonGenerator = (prompt: string, schema: { name: string; schema: any }) => Promise<any>;

export interface HeatmapOptions {
  /** Supabase client. Defaults to the shared client (anon key; fine for frontend/RLS use only). */
  db?: DbClient;
  /** When set, the deal must belong to a contact owned by this user (contacts.user_id). */
  userId?: string;
  /** Model call. Defaults to lib/core/callOpenAI (Responses API). */
  generate?: JsonGenerator;
}

export interface RiskFactors {
  /** 0 (replied today) .. 1 (30+ days of silence) */
  replyFrequency: number;
  /** 0 .. 1, from stage_stagnation (days in the current stage, capped at 30) */
  stageDuration: number;
  /** 0 .. 1, from objection_level (0-10) */
  objections: number;
  /** Deterministic 0-100 baseline computed from the three factors above */
  baselineScore: number;
  stage: string;
}
