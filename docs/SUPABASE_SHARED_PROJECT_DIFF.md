# This repo's migrations vs the shared "VideoRemix Product" Supabase project

Read-only snapshot taken with the Supabase MCP on 2026-11-29 (project `bzxohkrxcwodllketcpz`), **followed by the dedicated-schema install described under "Installed" at the end.** The rehearsal below replays this repo's migrations offline (PGlite) so the answer was known before anyone touched the project.

## What the shared project is
- A multi-app production project: ~150 migrations from other products, **230 edge functions**, Clerk-style identity and a tenant model
  (`app_tenant()` reading `request.jwt.claims.tenant_id`). It already has its own CRM tables; its migration history does **not** contain this repo's migrations.
- Tables with the same name as this repo's tables but a **different shape**:

| Table | Live shape | Collision with this repo |
|---|---|---|
| `contacts` | snake_case (`first_name`, `interest_level`, ...), many NOT NULL columns, CHECKs on `interest_level`/`status`, policy `open_all_contacts` = `true` for anon + authenticated, 0 rows | repo expects `firstName`/`interestLevel` style columns and owner RLS |
| `deals` | text `value`/`probability`, `open_all_deals` | different columns/policies |
| `calendar_events` | `start_date`, no `contact_id`, `open_all_calendar_events` | calendar migration expects `contact_id`, `scheduled_for` |
| `tasks` / `notes` | text ids, FK to `workspaces` / `records` | repo's SDR `tasks`/`notes` are keyed by `contact_id` |
| `contact_notes` | `body`, `tenant_id` NOT NULL, FK to `bi_contacts` | repo's `contact_notes` is keyed by `contact_id` + `user_id` |
| `ai_usage_logs`, `generated_images`, `workflows`, `voice_jobs` | tenant/Clerk text ids | repo uses uuid `user_id` |

- Repo tables that do **not** exist live (would be created): `emails`, `contact_timeline`, `contact_attachments`, `view_presets`, `kanban_configs`,
  `contact_embeddings`, `contact_enrichments`, `sequences*`, `ai_batches`, `ai_jobs`, `autopilot_state`, `agent_threads`, `agent_logs`,
  `adaptive_playbooks`, `messaging_providers`, `agent_memory`, `unified_messages`, ...

## Rehearsal results (`npx vitest run tests/migration-rehearsal.test.ts`)
- **Clean new project**: all 67 files apply now. Before this PR's fixes 3 old files failed (they fail on `main` too): `20251207171655_create_tooltip_tables.sql`, `20251212145131_initial_schema.sql`, `20260107220000_gpt_5_2_upgrade.sql`.
- **Baseline shaped like the shared project** (repo chain installed into `public`): 45 of 67 apply. 16 old files fail on the collisions above, and they cascade into 7 of this PR's files:
  `000500` (contact tasks/notes), `000700` (messaging, needs `emails`), `001000` (calendar), `001100` (sequences, needs `emails`), `001300` (soft delete),
  `001800` (agent memory), `002200` (index queue).

## What this means
Applying this repo's migrations to the shared project is **not** a drop-in step: the core tables collide, and the repo's owner-based RLS (`auth.uid()`)
assumes Supabase Auth while that project uses Clerk/tenant claims. Even where statements succeed they would change policies other apps rely on.

Options (decision needed from the project owner):
1. **Separate Supabase project for SmartCRM** (cleanest; the clean replay passes after fixing the 3 old files).
2. **Dedicated schema in the shared project** (for example `smartcrm`): requires `CREATE SCHEMA`, schema-qualified/`search_path` migrations, exposing the schema to PostgREST and passing `db: { schema: 'smartcrm' }` in every Supabase client (browser, Netlify functions, edge functions).
3. Adapt the repo to the shared project's existing tables (largest change; touches app code).

## Installed (option 2): dedicated `smartcrm` schema, applied 2026-11-29
Chosen by the project owner. Generated with `node scripts/namespace-sql.cjs smartcrm` (68 files: the 65 older repo migrations, `002300` trigger fix, `002400` permissive-policy removal, and a final API-grants file; `002300`/`002400` were applied as separate migrations after the 11 batches) and applied in 11 batches through the Supabase MCP.
- **Created**: schema `smartcrm` with 74 tables (73 with RLS; the 74th, `agent_metadata_backup_pre_gpt52`, is an internal backup and is not granted to API roles), 258 policies, 167 indexes, 15 functions; `vector` 0.8.0 installed in schema `extensions`; storage buckets `generated-images`, `generated-thumbnails` (public, as in the repo), `contact-attachments`, `contact-documents` (private) with owner-scoped policies on `storage.objects`; `smartcrm.contacts`, `deals`, `unified_messages` added to `supabase_realtime`.
- **Not touched**: every object in `public` (verified: `public.contacts` still has 0 rows and its single `open_all_contacts` policy), the 230 edge functions, Auth settings, `pgrst.db_schemas`.
- **Skipped on purpose**: `20251029170000_005_insert_closing_email_templates.sql` is byte-identical to `20251029162020_005_...`; applying both inserts every closing template twice, so the live schema has 13 default templates, not 23.
- **Guards scoped to the schema**: catalog checks (`information_schema.columns`, `pg_policies`, `DROP INDEX`) are rewritten to look only at `smartcrm`, so same-named tables of other apps can never change what the install does (test: `tests/namespaced-install.test.ts`, clean and live-shaped baselines give the same `smartcrm` shape).
- **Function privileges**: `anon` and `authenticated` can execute only `merge_contacts`, `find_contact_duplicates`, `match_contacts`, `unindexed_contact_count` and the two helpers they call; the SECURITY DEFINER helpers (`update_contact_status`, `write_score`, `save_activity`, ...) and `contacts_needing_embedding` are `service_role` only.
- **Smoke test (rolled back)**: `unindexed_contact_count`, `contacts_needing_embedding`, `find_contact_duplicates`, a dry-run and a real `merge_contacts` all worked against synthetic rows; nothing persisted.
- **Advisors before/after**: the only new findings from `smartcrm` were `inbound_webhook_tokens` (RLS on, no policy: intended, service role only) and `_merge_jsonb_empty` search_path (fixed afterwards). Every other finding in the project predates this install.

### Still yours
1. **Expose the schema**: Supabase Dashboard -> Project Settings -> API -> Exposed schemas -> add `smartcrm`. Until then PostgREST answers 406 for `smartcrm` and the app cannot read its data. (`pgrst.db_schemas` was deliberately not changed from SQL.)
2. **Point the app at it**: set `VITE_SUPABASE_SCHEMA=smartcrm` (Netlify build env) and `SUPABASE_SCHEMA=smartcrm` (Netlify functions env and the edge-function secrets). Default is `public`.
3. **Auth caveat in this project**: `auth.users` has a trigger `handle_new_user` (belongs to another app) that inserts into `public.users`, whose `clerk_id` is NOT NULL. A plain Supabase Auth email/password signup therefore fails here, and SmartCRM's sign-up uses exactly that. Fix it in that app's trigger (not done: it is not ours) or use a project without it.
4. **Anonymous sign-ins**: the advisor reports `auth_allow_anonymous_sign_ins` on every `authenticated`-role policy. If anonymous sign-ins are enabled on the project, anonymous users count as `authenticated`; keep them disabled for SmartCRM.
5. **Found and fixed during the install**: older migrations left `FOR ALL TO authenticated USING (true)` policies on `agent_threads`, `autopilot_state`, `calendar_events`, `outbound_agents`, `playbooks` and the tooltip tables (a policy-name mismatch kept the tightening migration from dropping them), so any signed-in user could read/write every user's rows. Migration `20260401002400` removes them, live and in the repo; `tests/namespaced-install.test.ts` now fails if any non-service-role `USING (true)` policy appears outside read-only reference data. Review the project's own advisors again after exposing the schema.
