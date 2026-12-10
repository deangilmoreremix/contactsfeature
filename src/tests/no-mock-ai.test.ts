// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Guard: AI features must never fabricate results. Demo contacts are ordinary seed data and are
 * sent to the real server-side AI like any other contact. If you need a new exception, add the
 * file to ALLOWED with a reason.
 */
const SRC = join(process.cwd(), 'src');

// Non-AI code that legitimately uses randomness (ids, phone/meeting placeholders, template phrase picks)
const ALLOWED = new Set([
  'services/twilioService.ts',
  'services/videoCallService.ts',
  'hooks/useEmailAI.ts',
  'components/TestWebSearch.tsx',
  'components/dashboard/TasksAndFunnel.tsx',
  'hooks/sampleContacts.ts',
  'utils/mockDataDetection.ts',
  'components/ui/MockDataIndicator.tsx'
]);

const FORBIDDEN: Array<{ name: string; pattern: RegExp }> = [
  { name: 'generateMock*', pattern: /generateMock\w*/ },
  { name: 'mockAnalysis', pattern: /\bmockAnalysis\b/ },
  { name: 'useMockData / VITE_USE_MOCK_DATA', pattern: /useMockData|VITE_USE_MOCK_DATA/ },
  { name: 'skipIfMock', pattern: /skipIfMock/ },
  { name: 'random numeric value (not an id)', pattern: /Math\.random\(\)\s*[*<>]|Math\.floor\(Math\.random/ },
  { name: 'demo-contact name sniffing', pattern: /name\.includes\('Demo'\)|createdBy === 'demo'|dataSource === 'mock'/ }
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (['tests', 'landing', '__tests__'].includes(entry)) continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe('AI code does not generate mock data', () => {
  const files = walk(SRC).filter(f => !ALLOWED.has(relative(SRC, f).replace(/\\/g, '/')));

  it('scans a meaningful number of files', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  for (const { name, pattern } of FORBIDDEN) {
    it(`has no ${name}`, () => {
      const offenders = files.filter(f => pattern.test(readFileSync(f, 'utf8'))).map(f => relative(SRC, f));
      expect(offenders).toEqual([]);
    });
  }
});
