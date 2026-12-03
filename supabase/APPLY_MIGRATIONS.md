# Applying the security & backend migrations (20260401 – 20260406)

> **SmartCRM is BYOK (bring your own key).** The platform holds no OpenAI/ElevenLabs key. Each user saves their own key in Settings → API Keys; it is encrypted server-side (AES-256-GCM) in `user_api_keys` and used for every AI call made for that user (including background autopilot / inbound auto-replies, which use the data owner's key). Without a key, AI endpoints answer HTTP 402 `NO_API_KEY`. **Migration 20260406 and the `API_KEY_ENCRYPTION_SECRET` secret are required before merging to `main`.** The AI quota (migrations 20260404/05) is now optional (`AI_QUOTA_ENABLED=true`).

These five migrations were written but **not applied** to any database (the tooling used to build them
had no access to your production Supabase project, `gadedbrnqzpfqtsdfzcg`). They tighten row-level security
and add columns/functions the new Netlify and edge functions depend on.

**Order matters. Do not merge the backend branch to `main` (production) before step 3 is done**:
`api-keys` and every AI function read `user_api_keys` (migration 20260406). Quota functions are only needed if you set `AI_QUOTA_ENABLED=true`.

## 0. Back up first
Take a backup / point-in-time marker in the Supabase dashboard (Database → Backups) before step 3.
These migrations replace permissive policies (`USING (true)`) with owner-scoped ones, so they can
change what existing queries return.

## 1. Run the read-only pre-flight checks
Paste `supabase/preflight_checks.sql` into the SQL editor. It only reads. Review each result:

| Check | If non-zero |
|---|---|
| `deals_without_owner` | Deals with no `contact_id` and no resolvable owner become service-role-only after 20260401. Assign owners first (see the note in the output). |
| `calendar_events_unowned` | Same for calendar events (20260402). |
| `calendar_overlaps` | The no-double-booking constraint (20260402) is skipped with a NOTICE if overlaps exist. Resolve them, then re-run that block. |
| `emails_queued_with_foreign_recipient` | Queued mail whose recipient is not the contact's own address will be failed by the queue processor (by design). Review before enabling the mail provider. |
| `user_ai_settings_null_owner` | Rows with no owner are removed from view by 20260403. |
| `permissive_policies` | Lists remaining `USING (true)` policies on tenant tables. Expected to be empty after step 3 (except `outbound_agents`, which becomes service-role only). |

## 2. Apply in order (staging copy first if you have one)
```bash
# from the repo root, linked to the production project
supabase link --project-ref gadedbrnqzpfqtsdfzcg
supabase db push          # applies 20260401 … 20260405 in order
```
Or paste each file into the SQL editor, in this order:

1. `20260401000000_media_memory_heatmap.sql` – voice/video/heatmap columns; `deals.user_id` + `agent_memory.user_id` (backfilled from the contact); owner-scoped RLS on `deals` / `agent_memory`.
2. `20260402000000_calendar_skills_playbooks.sql` – `calendar_events.user_id/timezone`, overlap exclusion constraint (needs `btree_gist`), owner-scoped RLS.
3. `20260403000000_ai_settings_and_agents.sql` – `user_ai_settings.settings` (JSONB, used by the AI settings panels), RLS, log indexes.
4. `20260404000000_ai_quota_and_security_fixes.sql` – `ai_usage_quota` + `consume_ai_quota()` (edge functions), private image buckets, owner policies on `generated_images`, `playbooks`, `contact_agent_settings`; `outbound_agents` → service-role only.
6. `20260406000000_user_api_keys_byok.sql` – `user_api_keys` (encrypted per-user OpenAI/ElevenLabs keys; RLS on, no user policies, service role only).
5. `20260405000000_email_write_restrictions_and_quota_fn.sql` – end users may only write **draft** emails to their own contacts (only the server may queue/send); `consume_ai_quota_for()` (Netlify functions); unique index on inbound `message_id`; `contact_agent_settings.auto_send`.

## 3. Verify
```sql
select proname from pg_proc where proname in ('consume_ai_quota','consume_ai_quota_for');   -- both present
select tablename, policyname, cmd from pg_policies
 where tablename in ('deals','agent_memory','calendar_events','emails','user_ai_settings') order by 1,3;
select id, public from storage.buckets where id in ('generated-images','generated-thumbnails');   -- public = false
```
Then sign in to the app and open a contact, the calendar, and AI settings.

## 4. Deploy the edge functions (Deno)
They were edited but never deployed. `_shared/` is bundled automatically.
```bash
supabase functions deploy --project-ref gadedbrnqzpfqtsdfzcg            # all functions
# the gemini-image-generator edge function was deleted; remove it remotely:
supabase functions delete gemini-image-generator --project-ref gadedbrnqzpfqtsdfzcg
supabase secrets set API_KEY_ENCRYPTION_SECRET="$(openssl rand -base64 32)" SDR_FROM_EMAIL=you@yourdomain.com \
  NETLIFY_FUNCTIONS_BASE_URL=https://contacts.smartcrm.vip --project-ref gadedbrnqzpfqtsdfzcg
```
Edge functions need **no** OpenAI key (BYOK). They need `API_KEY_ENCRYPTION_SECRET` (**the same value as on Netlify**; generate once, store safely: losing it makes saved user keys undecryptable) and `SUPABASE_SERVICE_ROLE_KEY`. Optional: `AI_QUOTA_ENABLED=true`, `ALLOW_PLATFORM_KEY=true` (dev only).

## 5. Admin accounts
`admin-user-management` now requires `app_metadata.role = 'admin'` (not user-editable):
```sql
update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data,'{}'::jsonb) || '{"role":"admin"}'
 where email = '<your-admin-email>';
```

## 6. Netlify environment (Site settings → Environment variables)
| Variable | Notes |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | **Must be the service key of the same project as `SUPABASE_URL`** (`gadedbrnqzpfqtsdfzcg`). It currently decodes to a different project (`bzxohkrxcwodllketcpz`); your older `SUPABASE_SERVICE_KEY` has the right project. |
| `API_KEY_ENCRYPTION_SECRET` | **Required.** ≥16 chars; same value as the Supabase secret. Encrypts users' saved keys. Never change it without re-saving keys. |
| `AI_QUOTA_ENABLED` / `AI_DAILY_QUOTA` | optional per-user call budget (off by default; users spend their own credits) |
| `ALLOW_PLATFORM_KEY` | dev only; lets `OPENAI_API_KEY` act as a fallback. Leave unset in production. |
| `ELEVENLABS_MODEL`, `ELEVENLABS_DEFAULT_VOICE_ID` | optional voice defaults (users supply their own ElevenLabs key) |
| `RESEND_API_KEY` or `SENDGRID_API_KEY`, `SDR_FROM_EMAIL` | needed for real email delivery; without them queued mail is not sent (HTTP 503) |
| `INBOUND_EMAIL_WEBHOOK_SECRET` | inbound email webhook rejects everything without it |
| `MCP_AUTH_TOKEN` | required once `MCP_BASE_URL` is set |
| `IMAGE_MAX_VARIANTS` | default 2 (max 4) |
| `FUNCTION_ALLOW_ORIGINS` | optional; comma-separated origins, e.g. `https://contacts.smartcrm.vip` |
| `VIDEO_RENDER_URL` (+ `VIDEO_RENDER_API_KEY`) | enables the scheduled worker to render queued video jobs (it never sends the video). Unset = worker skips video. |
| `VOICE_AUTO_SEND=true` + `MCP_BASE_URL` + `MCP_AUTH_TOKEN` | all three are required before the scheduled worker delivers queued voice messages to contacts. Unset = voice jobs are never sent automatically. |

`SUPABASE_SERVICE_ROLE_KEY`: copy the value of your existing `SUPABASE_SERVICE_KEY` into it, mark it **Secret**, then delete the old `SUPABASE_SERVICE_KEY`. Redeploy so functions pick it up.

**Function timeout:** heavy AI functions (deal heatmap, video agent, image generation) can exceed Netlify's default 10 s. Raise it under Site configuration → Functions → Timeout (up to 26 s on your plan); it cannot be set in `netlify.toml`.

## 7. Clean up unused platform keys (BYOK)
The app is BYOK: users supply their own OpenAI / ElevenLabs keys, so the platform needs **no** AI provider keys.
- Delete the now-unused Netlify variables: `OPENAI_API_KEY`, Gemini, OpenRouter, AgentMail, `ELEVENLABS_API_KEY` / `VITE_ELEVENLABS_API_KEY`, `PUBLIC_API_URL` (AgentMail webhook). Nothing reads them (unless `ALLOW_PLATFORM_KEY=true`, dev only).
- Not covered by BYOK: `DATABASE_URL` (contains the DB password) and the Supabase service-role keys. Rotate those only if you consider them exposed; if you do, update Netlify `SUPABASE_SERVICE_ROLE_KEY` and the Supabase secret together.
- Never change `API_KEY_ENCRYPTION_SECRET` once users have saved keys, or their keys become undecryptable.
