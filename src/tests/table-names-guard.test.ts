// @vitest-environment node
/**
 * Guard: this app's Postgres tables carry a `cf_` prefix because the shared Supabase
 * project already has other apps' tables with the un-prefixed names. This test fails if
 * any non-test source file still passes one of the old names as a table.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const OLD = ['contacts', 'deals', 'activities', 'calendar_events', 'tasks', 'notes', 'generated_images', 'voice_jobs', 'ai_usage_logs', 'contact_activities'];
const NAMES = OLD.join('|');
const Q = `["'\`]`;

const PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: ".from('<table>')", re: new RegExp(`\\.from\\(\\s*${Q}(${NAMES})${Q}`, 'g') },
  { label: ".table('<table>')", re: new RegExp(`\\.table\\(\\s*${Q}(${NAMES})${Q}`, 'g') },
  { label: "table: '<table>' (realtime filters)", re: new RegExp(`\\btable\\s*[:=]\\s*${Q}(${NAMES})${Q}`, 'g') },
  { label: 'REST path /rest/v1/<table>', re: new RegExp(`/rest/v1/(${NAMES})\\b`, 'g') },
  { label: 'PostgREST embed <table>!fk', re: new RegExp(`(?<![\\w.])(${NAMES})![a-z_]+`, 'g') },
  { label: 'PostgREST embed alias:<table>(...)', re: new RegExp(`:(${NAMES})\\s*\\(`, 'g') },
  { label: 'TABLE_NAME constant', re: new RegExp(`TABLE_NAME\\s*=\\s*${Q}(${NAMES})${Q}`, 'g') },
];

const ROOTS = ['src', 'netlify', 'lib', 'supabase/functions'];
const EXT = /\.(ts|tsx|js|jsx|cjs|mjs)$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'tests', '__tests__', 'docs', '.netlify']);
const IS_TEST = /\.(test|spec)\.[a-z]+$/;

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIR.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (EXT.test(entry.name) && !IS_TEST.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

describe('cf_ table-name guard', () => {
  it('no source file passes an un-prefixed app table name', () => {
    const root = process.cwd();
    const offenders: string[] = [];
    for (const file of ROOTS.flatMap(r => walk(path.join(root, r)))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        for (const { label, re } of PATTERNS) {
          re.lastIndex = 0;
          if (re.test(line)) offenders.push(`${path.relative(root, file)}:${i + 1} [${label}] ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(offenders, `Use the cf_-prefixed table names:\n${offenders.join('\n')}`).toEqual([]);
  });
});
