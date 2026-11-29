// @vitest-environment node
/** Rehearses the whole migration chain against a baseline shaped like the shared Supabase project (see helpers/migrationRehearsal.ts). */
import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'fs';
vi.setConfig({ testTimeout: 240000, hookTimeout: 240000 });
import { makeCleanDb, makeLiveShapedDb, replayMigrations } from './helpers/migrationRehearsal';

describe('migration rehearsal on a live-shaped baseline', () => {
  it('reports which migrations apply on a clean project and on the live-shaped one', async () => {
    const clean = await replayMigrations(await makeCleanDb());
    const live = await replayMigrations(await makeLiveShapedDb());
    writeFileSync(process.env.REHEARSAL_REPORT || '/tmp/rehearsal-report.json', JSON.stringify({ clean, live }, null, 2));
    const fail = (rows: typeof clean) => rows.filter((r) => !r.ok);
    console.log(`clean: ${clean.length - fail(clean).length}/${clean.length} applied`);
    for (const f of fail(clean)) console.log(`CLEAN-FAIL ${f.file}: ${f.error}`);
    console.log(`live-shaped: ${live.length - fail(live).length}/${live.length} applied`);
    for (const f of fail(live)) console.log(`LIVE-FAIL ${f.file}: ${f.error}`);
    expect(clean.length).toBeGreaterThan(60);
    // Every migration THIS PR added (20260401*) must apply on a brand-new project.
    expect(clean.filter((r) => r.file.startsWith('20260401') && !r.ok)).toEqual([]);
    // The only clean-project failures are three OLD files this PR never touched (they fail on main too).
    expect(fail(clean).map((r) => r.file)).toEqual([
      '20251207171655_create_tooltip_tables.sql',
      '20251212145131_initial_schema.sql',
      '20260107220000_gpt_5_2_upgrade.sql',
    ]);
    // Documented incompatibility with the shared project: the live-shaped replay must keep failing where tables collide,
    // so nobody mistakes the shared project for a drop-in target. (Update this number when the chain is made coexistence-safe.)
    expect(fail(live).length).toBeGreaterThan(fail(clean).length);
  });
});
