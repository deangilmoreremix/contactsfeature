import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { OUTBOUND_PERSONAS } from '../agents/personas';
import { loadCjs } from './backend-agents-settings-helpers';

describe('persona catalog consistency', () => {
  const server = loadCjs('_personas.js').OUTBOUND_PERSONAS;

  it('netlify/functions/_personas.js is identical to src/agents/personas.ts (regenerate it when this fails)', () => {
    expect(server).toHaveLength(30);
    expect(server).toEqual(JSON.parse(JSON.stringify(OUTBOUND_PERSONAS)));
  });

  it('PERSONA_IDS covers every persona id exactly once', () => {
    const { PERSONA_IDS } = loadCjs('_personas.js');
    expect(PERSONA_IDS).toEqual(OUTBOUND_PERSONAS.map((p) => p.id));
    expect(new Set(PERSONA_IDS).size).toBe(30);
  });
});

describe('built-in agent catalog consistency', () => {
  it('netlify catalog ids equal the allowlist in the agent-runner edge function', () => {
    const { BUILTIN_AGENTS } = loadCjs('_agentCatalog.js');
    const edge = readFileSync(resolve(__dirname, '../../supabase/functions/agent-runner/index.ts'), 'utf8');
    const block = edge.slice(edge.indexOf('const BUILTIN_AGENTS'), edge.indexOf('const UUID_RE'));
    const edgeIds = [...block.matchAll(/^\s+"([a-z-]+)": \{ name:/gm)].map((m) => m[1]);
    expect(edgeIds.sort()).toEqual(BUILTIN_AGENTS.map((a: { id: string }) => a.id).sort());
  });

  it('agent-runner authenticates, ignores a client-supplied userId and never calls chat completions', () => {
    const edge = readFileSync(resolve(__dirname, '../../supabase/functions/agent-runner/index.ts'), 'utf8');
    expect(edge).toContain('requireUser(req)');
    expect(edge).toContain('auth.user');
    expect(edge).toContain('.eq("user_id", user.id)');
    expect(edge).toContain('createStructured');
    expect(edge).not.toMatch(/chat\/completions|temperature|max_tokens/);
    expect(edge).not.toMatch(/body\.userId/);
  });
});
