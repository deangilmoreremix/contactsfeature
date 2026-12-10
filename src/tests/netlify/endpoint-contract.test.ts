// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const functionsDir = path.join(root, 'netlify/functions');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'tests') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.|\.spec\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const deployed = new Set(
  fs
    .readdirSync(functionsDir)
    .filter((f) => /\.(js|cjs|mjs|ts)$/.test(f) && !f.startsWith('_'))
    .map((f) => f.replace(/\.(js|cjs|mjs|ts)$/, ''))
);

/**
 * Frontend references to Netlify functions that do not exist yet. This list was captured by the
 * contacts AI audit. It may only shrink: add the function (or remove the dead caller) and delete the
 * entry. A NEW reference to a missing function fails this test.
 */
const KNOWN_MISSING = new Set([
  // Orphan panels outside the contacts module (voice, video, calendar, heatmap, memory, mood,
  // skills, agent control). Nothing imports these components, so no screen can reach the calls.
  'get-agents',
  'get-personas',
  'save-agent-settings',
  'get-agent-logs',
  'calendar-list',
  'calendar-schedule',
  'deal-heatmap',
  'memory-get',
  'mood-preview',
  'skills-api',
  'video-agent',
  'voice-agent',
  // src/api/contactAgentSettings.ts has no importers.
  'contact-agent-settings',
  // Agent-framework tool definitions only (no UI caller). Deal AI runs as the Supabase edge
  // function `execute-deal-ai`; image/visual generation and semantic search have no backend yet.
  'gemini-image-generator',
  'execute-deal-ai',
  'semantic-search',
  'generate-demo-visuals',
  'contact-analytics',
]);

function referencedFunctions(): Map<string, string[]> {
  const refs = new Map<string, string[]>();
  const re = /\/\.netlify\/functions\/([a-z0-9][a-z0-9-]*)/g;
  for (const file of walk(path.join(root, 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const name = m[1]!;
      refs.set(name, [...(refs.get(name) ?? []), path.relative(root, file)]);
    }
  }
  return refs;
}

describe('frontend → Netlify function contract', () => {
  const refs = referencedFunctions();

  it('finds function references to check', () => {
    expect(refs.size).toBeGreaterThan(10);
  });

  it('does not add new calls to functions that do not exist', () => {
    const newlyMissing = [...refs.keys()].filter((n) => !deployed.has(n) && !KNOWN_MISSING.has(n));
    expect(newlyMissing, `Missing Netlify functions: ${newlyMissing.join(', ')}`).toEqual([]);
  });

  it('keeps KNOWN_MISSING honest (remove entries once the function exists)', () => {
    const stale = [...KNOWN_MISSING].filter((n) => deployed.has(n));
    expect(stale).toEqual([]);
  });

  it('never calls OpenAI directly from browser code', () => {
    const offenders: string[] = [];
    for (const file of walk(path.join(root, 'src'))) {
      const text = fs.readFileSync(file, 'utf8');
      // wss://api.openai.com is the realtime socket, opened with a short-lived token from realtime-session.
      if (/(?<!wss:\/\/)api\.openai\.com/.test(text) && !/\/tests?\//.test(file)) offenders.push(path.relative(root, file));
    }
    expect(offenders).toEqual([]);
  });

  it('never ships an OpenAI key or browser-mode SDK in the client bundle', () => {
    const offenders: string[] = [];
    const dirs = [path.join(root, 'src'), path.join(root, 'lib')];
    for (const dir of dirs) {
      for (const file of walk(dir)) {
        if (/\/tests?\//.test(file)) continue;
        const text = fs.readFileSync(file, 'utf8');
        if (/VITE_OPENAI_API_KEY|dangerouslyAllowBrowser/.test(text)) offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
