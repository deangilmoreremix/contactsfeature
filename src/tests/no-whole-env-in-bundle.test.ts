import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

/**
 * Vite embeds EVERY VITE_* variable in the public bundle when code references `import.meta.env`
 * as a whole object (including `(import.meta.env as any).X`). Only direct property access
 * (`import.meta.env.VITE_X` or `import.meta.env['VITE_X']`) is statically replaced. This guard
 * keeps secrets that happen to be stored under VITE_ names from leaking into the browser.
 */
const ROOT = resolve(__dirname, '..');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'tests' || name === 'node_modules' ? [] : walk(p);
    return /\.(ts|tsx|js|jsx)$/.test(name) ? [p] : [];
  });

describe('no whole-object import.meta.env usage', () => {
  it('only uses direct property access', () => {
    const offenders: string[] = [];
    for (const file of walk(ROOT)) {
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        // `import.meta.env` not followed by `.name` or `['name']`
        if (/import\.meta\.env(?![.\[\w$])/.test(code)) offenders.push(`${file.replace(ROOT, 'src')}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
