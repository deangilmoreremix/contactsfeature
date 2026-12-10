#!/usr/bin/env node
/**
 * Typecheck gate. Runs `tsc -p tsconfig.app.json --noEmit` and compares the error count of each
 * file with scripts/typecheck-baseline.json. It fails when any file gets MORE errors than its
 * baseline (or a file with no baseline entry has any), so existing debt is tolerated but cannot grow.
 *
 *   node scripts/typecheck-gate.mjs            check against the baseline
 *   node scripts/typecheck-gate.mjs --update   rewrite the baseline (only after reducing errors)
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = join(root, 'scripts', 'typecheck-baseline.json');

const run = spawnSync('npx', ['tsc', '-p', 'tsconfig.app.json', '--noEmit', '--pretty', 'false'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 1024 * 1024 * 200,
});
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;

const counts = {};
for (const line of output.split('\n')) {
  const match = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
  if (match) counts[match[1]] = (counts[match[1]] ?? 0) + 1;
}
const total = Object.values(counts).reduce((a, b) => a + b, 0);

if (process.argv.includes('--update')) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(baselinePath, `${JSON.stringify({ total, files: sorted }, null, 2)}\n`);
  console.log(`Baseline updated: ${total} errors in ${Object.keys(sorted).length} files`);
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('No baseline found. Run: node scripts/typecheck-gate.mjs --update');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));

const regressions = [];
for (const [file, count] of Object.entries(counts)) {
  const allowed = baseline.files[file] ?? 0;
  if (count > allowed) regressions.push(`${file}: ${count} errors (baseline ${allowed})`);
}
const improved = Object.entries(baseline.files).filter(([file, n]) => (counts[file] ?? 0) < n).length;

console.log(`Type errors: ${total} (baseline ${baseline.total}); files improved: ${improved}`);
if (regressions.length > 0) {
  console.error('\nNew type errors introduced:');
  for (const line of regressions) console.error(`  ${line}`);
  console.error('\nFix them (run `pnpm typecheck:strict` for details).');
  process.exit(1);
}
console.log('Typecheck gate passed.');
