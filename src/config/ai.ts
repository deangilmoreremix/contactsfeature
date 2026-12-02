/**
 * Central AI configuration for SmartCRM.
 *
 * All AI runs through the OpenAI Responses API on the server (Netlify functions).
 * A "tier" is a model id plus a reasoning effort. The authoritative tier -> model mapping
 * lives in netlify/functions/_responses.js; this file mirrors it for UI display and typing.
 * Override with SMARTCRM_MODEL / SMARTCRM_THINKING_MODEL / SMARTCRM_FAST_MODEL (server env).
 */

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ModelTier = 'default' | 'thinking' | 'fast' | 'pro';

export interface TierConfig {
  model: string;
  effort: ReasoningEffort;
  mode?: 'standard' | 'pro';
}

export const MODEL_TIERS: Record<ModelTier, TierConfig> = {
  default: { model: 'gpt-6.2-astra', effort: 'medium' },
  thinking: { model: 'gpt-6.2-astra', effort: 'high' },
  fast: { model: 'gpt-6-luna', effort: 'low' },
  pro: { model: 'gpt-6.2-astra', effort: 'high', mode: 'pro' },
};

export const SMARTCRM_DEFAULT_MODEL = MODEL_TIERS.default.model;
export const SMARTCRM_THINKING_MODEL = MODEL_TIERS.thinking.model;
export const SMARTCRM_FAST_MODEL = MODEL_TIERS.fast.model;

export type SmartCRMTask =
  | 'sdr' | 'ae' | 'autopilot' | 'summary' | 'ui-helper'
  | 'research' | 'communication' | 'analysis';

export function getTierForTask(task: SmartCRMTask): ModelTier {
  switch (task) {
    case 'sdr':
    case 'ae':
    case 'autopilot':
    case 'research':
    case 'analysis':
      return 'thinking';
    case 'communication':
      return 'default';
    case 'summary':
    case 'ui-helper':
    default:
      return 'fast';
  }
}

export function getModelForTask(task: SmartCRMTask): string {
  return MODEL_TIERS[getTierForTask(task)].model;
}

export interface SmartCRMModels {
  core: string;
  fast: string;
  thinking: string;
}

export async function resolveSmartcrmModelsForUser(_userId?: string): Promise<SmartCRMModels> {
  return {
    core: SMARTCRM_DEFAULT_MODEL,
    fast: SMARTCRM_FAST_MODEL,
    thinking: SMARTCRM_THINKING_MODEL,
  };
}

// Legacy names that may still be stored in user settings or old rows.
export const LEGACY_MODELS = {
  DEFAULT: 'gpt-5.2',
  THINKING: 'gpt-5.2-thinking',
  FAST: 'gpt-5.2-instant',
  PRO: 'gpt-5.2-pro',
  DEFAULT_51: 'gpt-5.1',
  THINKING_51: 'gpt-5.1-thinking',
  FAST_51: 'gpt-5.1-instant',
};

export function isLegacyModel(model: string): boolean {
  return Object.values(LEGACY_MODELS).includes(model);
}

export function migrateModelToCurrent(model: string): string {
  switch (model) {
    case LEGACY_MODELS.DEFAULT:
    case LEGACY_MODELS.DEFAULT_51:
      return SMARTCRM_DEFAULT_MODEL;
    case LEGACY_MODELS.THINKING:
    case LEGACY_MODELS.THINKING_51:
      return SMARTCRM_THINKING_MODEL;
    case LEGACY_MODELS.FAST:
    case LEGACY_MODELS.FAST_51:
      return SMARTCRM_FAST_MODEL;
    case LEGACY_MODELS.PRO:
      return MODEL_TIERS.pro.model;
    default:
      return model;
  }
}

// SDR-specific helpers
export const SMARTCRM_SDR_MODEL = MODEL_TIERS.thinking.model;
export const SMARTCRM_SDR_FAST = MODEL_TIERS.fast.model;
export const SMARTCRM_SDR_PRO = MODEL_TIERS.pro.model;

export function pickModelForSdrTask(task: 'autopilot' | 'inline' | 'analytics') {
  if (task === 'autopilot') return SMARTCRM_SDR_MODEL;
  if (task === 'analytics') return SMARTCRM_SDR_PRO;
  return SMARTCRM_SDR_FAST;
}
