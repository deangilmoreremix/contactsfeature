# Deploy checklist: what is done, what is yours

## 1. Database (done on the shared project; your steps listed)
Chosen: a dedicated `smartcrm` schema inside the shared "VideoRemix Product" project. It is **already installed** (details and findings in `docs/SUPABASE_SHARED_PROJECT_DIFF.md`, section "Installed").
Your steps: expose `smartcrm` under Dashboard -> API -> Exposed schemas; set `VITE_SUPABASE_SCHEMA=smartcrm` and `SUPABASE_SCHEMA=smartcrm` (Netlify build + functions env, and the Supabase edge-function secrets);
decide about the `handle_new_user` trigger that blocks Supabase Auth sign-ups in that project.
For a **dedicated** Supabase project instead: apply `supabase/migrations/*` in file order (all 67 apply on a clean project) and leave both schema variables unset (default `public`).

## 2. Migrations
Repo chain: `supabase/migrations/` (67 files). New in this PR: `20260401000000` RLS fix and private attachments bucket, `000100` enrichments, `000200` view presets, `000300` position,
`000400` merge + duplicates, `000500` contact tasks/notes, `000600` custom field types, `000700` messaging providers, `000800` AI usage log, `000900` agent settings,
`001000` calendar + semantic search, `001100` sequences/automation/webhooks, `001200` deals ownership, `001300` soft delete, `001400` composite fields, `001500` AI jobs,
`001600` document uploads bucket, `001700` AI batches, `001800` agent memory, `001900` view enhancements, `002000` Mailgun replay tokens, `002100` adaptive playbook columns,
`002200` index queue, `002300` `updated_at` trigger fix (every UPDATE on the camelCase `contacts` table used to fail), `002400` removes leftover `USING (true)` policies for signed-in users (agent_threads, autopilot_state, calendar_events were readable/writable across users; tooltips, playbooks, outbound agents are now read-only for them). Three older files were made re-runnable.
Namespaced install for any shared project: `node scripts/namespace-sql.cjs smartcrm` writes `supabase/namespaced/smartcrm/` (not committed). Rehearse first: `npx vitest run tests/migration-rehearsal.test.ts tests/namespaced-install.test.ts`.

## 3. Secrets / environment (Netlify; nothing is set by this PR)
Required: `OPENAI_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`,
`MESSAGING_ENCRYPTION_KEY` (64 hex chars), `OPENAI_WEBHOOK_SECRET`, `INBOUND_EMAIL_WEBHOOK_SECRET` (generic inbound) and/or `MAILGUN_WEBHOOK_SECRET`.
Schema (only on a shared project): `VITE_SUPABASE_SCHEMA`, `SUPABASE_SCHEMA`. Optional: `CRON_SECRET`, `SMARTCRM_<ROLE>_MODEL` / `SMARTCRM_<ROLE>_EFFORT`, `SMARTCRM_EMBEDDING_MODEL`. Supabase Auth `SITE_URL` must be the deployed URL.
Register the OpenAI webhook at `/.netlify/functions/openai-webhook` and point the inbound-email provider at `/.netlify/functions/inbound-email-webhook`.

## 4. Scheduled functions (declared in `netlify.toml`)
`process-email-queue-scheduled` (5 min), `sequence-advance-scheduled` (5 min), `autopilot-scheduled` (10 min), `ai-batch-poll` (15 min), `ai-index-scheduled` (30 min, background semantic-search indexing).

## 5. Edge functions
`docs/EDGE_FUNCTIONS_DEPLOY.md` lists the 23 retired and 28 kept functions. Nothing was deleted or deployed.

## 6. Checks only you can run
- `node scripts/openai-smoke.cjs --tasks` (needs the real key; also validates real response shapes against the sweep's stubs).
- Watch one long streaming answer on the deployed Netlify site (time limits only show on a live deploy).
- Merge the PR when satisfied.

## Verified in this repo (not on a live system)
Typecheck 0 errors, `tests/*.test.ts` and `src` suites green, build, `scripts/check-stack.sh`, AI census, and the full AI controls sweep (63 controls: 58 pass, 5 documented skips, 0 fail) against a fake streaming server, not real OpenAI.
