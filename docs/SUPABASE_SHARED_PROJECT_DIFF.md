# This repo's migrations vs the shared "VideoRemix Product" Supabase project

Read-only snapshot taken with the Supabase MCP on 2026-11-29 (project `bzxohkrxcwodllketcpz`). **Nothing was applied to that project.**
The rehearsal below replays this repo's migrations offline (PGlite) so the answer is known before anyone touches production.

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
- **Clean new project**: 62 of 65 files apply, and **all 23 migrations added by this PR (`20260401*`) apply**. The 3 failures are old files this PR did not touch
  and that fail on `main` too: `20251207171655_create_tooltip_tables.sql`, `20251212145131_initial_schema.sql`, `20260107220000_gpt_5_2_upgrade.sql`.
- **Baseline shaped like the shared project**: 42 of 65 apply. 16 old files fail on the collisions above, and they cascade into 7 of this PR's files:
  `000500` (contact tasks/notes), `000700` (messaging, needs `emails`), `001000` (calendar), `001100` (sequences, needs `emails`), `001300` (soft delete),
  `001800` (agent memory), `002200` (index queue).

## What this means
Applying this repo's migrations to the shared project is **not** a drop-in step: the core tables collide, and the repo's owner-based RLS (`auth.uid()`)
assumes Supabase Auth while that project uses Clerk/tenant claims. Even where statements succeed they would change policies other apps rely on.

Options (decision needed from the project owner):
1. **Separate Supabase project for SmartCRM** (cleanest; the clean replay passes after fixing the 3 old files).
2. **Dedicated schema in the shared project** (for example `smartcrm`): requires `CREATE SCHEMA`, schema-qualified/`search_path` migrations, exposing the schema to PostgREST and passing `db: { schema: 'smartcrm' }` in every Supabase client (browser, Netlify functions, edge functions).
3. Adapt the repo to the shared project's existing tables (largest change; touches app code).
