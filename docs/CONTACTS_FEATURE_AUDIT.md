# Contacts and Contact Detail feature audit

Scope: the contacts list (`ContactsModal`, List/Table/Kanban/Calendar/Dashboard/Timeline views, import/export, bulk actions) and the contact detail view (sidebar, header, and all 11 tabs), including every AI feature on them.

Method: static read of every component, service, Netlify function, edge function and migration; fixes; then new tests. **Nothing was run against live OpenAI or a live Supabase project.** What *is* proven is in "What the tests prove".

Status key: **Fixed** (changed and covered where noted), **Working** (read and found sound, not changed), **Left** (known, intentionally not changed).

## Contacts list

| Feature | Before | Now |
|---|---|---|
| Initial list | Never loaded from the database; always the built-in sample contacts | **Fixed.** Loads from Supabase (paged, "Load more"); labelled demo contacts only when signed out or the user has none |
| Create / update | Worked, but a dev-only fallback showed success when the API failed | **Fixed.** Errors surface; no local fake success |
| Delete (single, bulk, Clear Data) | Never reached the database; Clear Data claimed to | **Fixed.** Real deletes (`deleteContacts`, `clearAllContacts`) with confirmation |
| Selection and bulk actions | List view selection hard-wired off; Add Tags was a dead button | **Fixed.** Selection shared by List and Table; Analyze, Export, Add Tags (persisted) and Delete work |
| Table sort / bulk status+interest | Wrong sort direction; bulk update changed only the first row, through a camelCase path | **Fixed** |
| Table row drag-reorder | Dispatched an event nothing listened to | **Fixed** (removed) |
| Import CSV/XLSX | Lowercased headers dropped `firstName`/`lastName`; invented company/title/avatar; always reported success; silent local fallback | **Fixed.** Header aliases, no invented values, chunked import with real success/failure counts |
| Search | Client search worked; server search broke on commas/parens | **Fixed** (term sanitised) |
| Card AI Score button | Did not exist | **Fixed.** Scores via the real scorer and saves; failures save nothing |
| Card Email / Call | `console.log` only | **Fixed.** `mailto:` / `tel:` |
| Card "agent active" badge | Hard-coded true | **Fixed** (removed) |
| AI Score All / Analyze Selected | One failed save lost the whole batch; no real progress | **Fixed.** Each save independent; real failure counts |
| Timeline view | Invented events and text | **Fixed.** Real created/last-contact/updated/journey events or an empty state |
| Kanban drag/drop, Calendar, view switching, Export (modal) | Read and sound | **Working** |
| Kanban shows only 4 statuses | Contacts with `active`/`pending`/`inactive` appear in no column | **Left** (needs a product decision) |
| Dashboard view statistics | Not audited in depth | **Left** |

## Contact detail view

| Tab / feature | Before | Now |
|---|---|---|
| Header Edit / Save / Cancel / Favorite | No-ops | **Fixed.** Edit mode saves changed fields; Favorite persists (`is_favorite`) |
| Overview field editing, social links, custom fields | Stubs | **Fixed** |
| Sidebar Call / SMS / Email, Files | Did nothing | **Fixed.** Open the call, SMS (device messaging app) and email dialogs; Files opens Journey. "AI Goals" external link removed |
| Sidebar Enrich / AI Auto-Enrich / AI Web Research | Worked (earlier round) | **Working** |
| Journey | Upload bucket not created by any migration; silent failures for demo contacts | **Fixed** (migration file for the bucket; visible errors; no events when every upload failed). File summaries: text/markdown/CSV/JSON only |
| Analytics | Hard-coded KPIs, a placeholder backend call and a `test-contact-123` fallback | **Fixed.** KPIs come from this contact's real `activities` and journey rows, with "No data yet" states. Generate Predictions unchanged |
| Communication (email, SMS, call, invite, proposal) | Worked | **Working** |
| Communication Strategy | Always threw (placeholder backend) | **Fixed.** New `communication-strategy` Netlify function |
| Automation | Local state seeded with sample rules, lost on close; Optimize faked a +10% result | **Fixed.** Rules persist in `contact_automations`; AI suggestions saved as inactive rules; Optimize removed |
| Sales Intelligence | Deal Health used an invented deal; Run Analysis only logged | **Fixed.** Uses the contact's real deal plus a small form for value, close date and stakeholders |
| Sales Intelligence tab opened | **Crashed** (`AgentButton` read `name` of an unexpected row) | **Fixed** (found by the browser test) |
| Playbooks | Mock execution progress; Launch SDR was a stub | **Fixed.** Real progress in `contact_playbook_runs`; Launch opens the SDR modal |
| AI Insights | Web research never reached generation; effect could loop on failure; errors only logged | **Fixed.** Context passed through; runs once per contact; error + Retry. Feedback is saved on this device only (no table column for it) |
| Email tab | "Send" only opened Gmail | **Fixed.** Sends through `send-contact-email` (clear message when no email provider is configured); separate "Open in mail app". Schedule/Analytics sub-tabs removed (in-memory scheduler and mock history) |
| AI Agents / SDR Agents | Save/Start failed (`ON CONFLICT` with no unique constraint) | **Fixed** in the migration file (dedupe + unique index); logic shared in `useContactAgentAutopilot` |
| Rule-based edge functions presented as AI | `smart-score`, `contact-card-ai`, `contact-detail-ai`: no model, no auth | **Fixed.** `smart-score` requires sign-in and is labelled rule-based; the other two (no callers) deleted |

Dead code removed: the 8 duplicate tabs in `modals/tabs`, `pages/Contacts.tsx`, `store/contactStore.ts`, `ContactAIToolbar`, `AIEnhancedContactCard` and its children, `InlineEditCell`, `EmailAnalytics`, `EmailScheduler`, `api/contactAgentSettings.ts`, and the placeholder `communication-manager`, `analytics-manager`, `contact-card-ai`, `contact-detail-ai` edge functions.

Also fixed along the way: `lib/core/logger.ts` and `mcpExecutor.ts` read `process.env` in browser code, which throws at load.

## What the tests prove

`pnpm test:e2e:audit` (Playwright, real Chrome against the dev server) fakes a signed-in session and intercepts every Supabase and AI request. 10 tests:

- contacts load from the REST endpoint with a Bearer token and show no demo banner
- card Score sends an authenticated AI request with the contact in the payload, then saves `ai_score` through the contacts table; a 500 from the AI saves nothing and shows no score
- select a card, Actions, Delete Selected issues a real DELETE
- all 11 detail tabs open without a page error
- Favorite persists; Enrich and AI Web Research make authenticated AI calls; AI Insights makes an authenticated call and shows an error when the backend fails
- Analytics shows none of the old hard-coded numbers and never calls the placeholder function

`pnpm test:functions` (Vitest) adds handler tests for the new Netlify functions, store tests (load, demo fallback, delete, chunked import, no fake success), playbook-run tests, and the `no-mock-ai` guard.

This proves wiring, authentication, payload shape, persistence calls and error display. It does **not** prove the quality of live model output.

## BYOK (bring your own OpenAI key)

The platform holds no OpenAI key. Each user adds theirs under Settings -> AI Settings.

- **Storage:** `user_ai_keys` (AES-256-GCM ciphertext, user id bound as AAD, RLS on with no client policies) and `user_ai_settings` (last four characters, preferred model; owner policies). Migration: `20261214000000_byok_user_ai_keys.sql`.
- **Flow:** the browser sends the key once to `ai-key`, which checks it with OpenAI, encrypts it with `KEY_ENCRYPTION_SECRET` and stores it. Only `{hasKey, last4, model}` ever comes back.
- **Use:** every AI Netlify function runs under `withAiAuth`, which loads and decrypts the caller's key and exposes it through `currentAi()`; edge functions use `requireUserAi`. No key means HTTP 428 `{code:'ai_key_required'}`; a key OpenAI rejects (401) is turned into the same 428. The browser shows a banner and the error text; no fallback or fake output.
- **Model:** users pick among the GPT-5.2 family; anything else is ignored.
- **Guards:** `src/tests/byok-guard.test.ts` fails if any server or app code reads `OPENAI_API_KEY`, builds a module-level OpenAI client, or calls OpenAI without a per-request key.
- Email sending is BYOK too: see "BYOK email" below.
- **Autopilot / inbound webhook:** the inbound-email auto-reply uses the contact owner's key and is skipped if they have none.
- **Trade-off:** anyone with both `KEY_ENCRYPTION_SECRET` and the service-role key can decrypt stored keys. Losing or rotating the secret makes saved keys unreadable (users re-enter them).

## Before this works live

1. **Apply the migrations** to the project that serves this app, in order: `20261210000000_create_contact_ai_result_tables.sql`, `20261211000000_product_intelligence_tables.sql`, `20261214000000_byok_user_ai_keys.sql` (BYOK key storage; apply before deploying), `20261212000000_reconcile_contacts_columns.sql` (**before deploying this build**; contact writes are now snake_case), `20261213000000_contact_automations_and_storage.sql`. The last was run twice on a throwaway Postgres (dedupe, unique index, RLS, storage policies); the others were not all run. None has been applied to any project from here.
2. **Netlify env:** `KEY_ENCRYPTION_SECRET` (32 random bytes, base64; BYOK, no platform OpenAI key), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SMARTCRM_MODEL` / `SMARTCRM_THINKING_MODEL` / `SMARTCRM_FAST_MODEL`, and `RESEND_API_KEY` or `SENDGRID_API_KEY` (+ `FROM_EMAIL`) for sending email.
3. **Build env:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
4. **Supabase edge function secrets:** the same `KEY_ENCRYPTION_SECRET` (must match Netlify), `SMARTCRM_MODEL`, `SMARTCRM_FAST_MODEL`; deploy the edge functions.
5. **Smoke test once with a real user:** first add an OpenAI key under Settings -> AI (AI stays off until then), then open a contact and run Score, Enrich, AI Web Research, AI Insights, Communication Strategy, Discovery Questions, and Send email; check the Netlify and Supabase logs for 200s.

## Known limits

- Live OpenAI/Supabase behaviour, realtime voice, Resend/SendGrid delivery and RLS against the real database are unverified.
- `src/tests/edge-function-service.test.ts` has failing tests that call the real Supabase client without a mock; it is not part of `test:functions` and was not fixed.
- The type-check gate allows the existing baseline; it now stands lower than before this work.
- The `contact-files` bucket is public (matching `contact-attachments`); a private bucket with signed URLs would be a follow-up.
- The CRM setup flow is still not transactional.

## OpenAI compatibility audit (BYOK, OpenAI only)

Goal: every feature must work with only a user's own OpenAI key. Static audit of Netlify functions, edge
functions, shared `lib/` code and browser call sites; fixes below. **Nothing was run against live OpenAI.**

| Finding | Fix |
|---|---|
| `callOpenAI` (used by ~20 SDR/agent functions, autopilot, inbound webhook) and `run-ae-agent` sent `temperature` and `max_tokens`, which GPT-5.x rejects | Removed `temperature`; `max_tokens` -> `max_completion_tokens` (floor 2000 because reasoning tokens count against the cap) |
| 4 Responses-API functions sent `temperature` | Removed |
| `lead-nurturing`, `sales-forecasting`, `_validation` hard-coded `gpt-4o` | Use the caller's chosen model (GPT-5.2 family) |
| 7 functions had Gemini as alternate/fallback and needed a server `GEMINI_API_KEY` | Gemini branches removed; OpenAI only (`ai_provider: 'openai'`) |
| Image generation was Gemini only: browser `VITE_GEMINI_API_KEY`, and the `gemini-image-generator` edge function returned `placeholder.com` URLs (a silent mock) | New `openai-image` Netlify function and `_shared/images.ts`: `gpt-image-1` (edits when seeds are given), `dall-e-3` fallback for plain generation. Placeholder function deleted. `GeminiImageModal`, `imageAgentService`, `agentFramework`, `ai-ae`, `email-composer` all use it |
| Settings pickers and `api.config.ts` listed gpt-4o / gpt-3.5 / Gemini, and read `VITE_GEMINI_API_KEY` / `VITE_ANTHROPIC_API_KEY` in the browser | GPT-5.2 family only; Gemini and Anthropic providers disabled, browser keys removed |
| `lib/core/callGemini.ts` (Gemini SDK at import time) used by two skills | Replaced by `lib/core/callModel.ts` (via `ai-proxy`); `callGemini.ts` deleted |
| `src/lib/outboundAgent.ts` and `src/agents/runOutboundAgent.ts` used `openai('gpt-4o')` from the browser and had no importers | Deleted |

Guards (in `src/tests/byok-guard.test.ts`): no Gemini endpoints/keys/SDK, no `temperature`/`max_tokens`/`top_p` in
server code that calls `api.openai.com`, no pre-GPT-5 chat model literals in server code.
New tests: `src/tests/netlify/openai-image.test.ts` (auth, 428 without a key, user's key used, dall-e-3 fallback,
edits with seeds, seed validation, upstream 401, key never returned).

**Caveats**
- `gpt-image-1` needs a verified OpenAI organization. Without it, generation falls back to `dall-e-3`; editing with
  seed images returns a clear 403 message.
- Image generation costs the user's credits per image.
- SDR agents keep per-task model routing, so the user's chosen model applies to proxy/structured-JSON paths.
- Audio (`whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-tts`) and the realtime model
  (`SMARTCRM_REALTIME_MODEL`) are OpenAI models but were not verified; the `lib/voice` helpers are not wired to a
  server function.
- `@google/generative-ai` is still in `package.json` (unused); remove it with `pnpm remove` when you can refresh
  the lockfile.

## BYOK email (Resend or SendGrid)

Users connect their own email account instead of the platform holding a provider key. **Nothing here has
sent a real email or run against a real provider or database.**

**How it works**
- Settings -> Email (also reachable from the "Connect email" banner in the contact's Email tab, and the
  contact detail "API configuration" panel) takes a provider (Resend or SendGrid), the API key, a from
  address and an optional from name. `email-key` verifies the key with the provider, encrypts it with
  `KEY_ENCRYPTION_SECRET` (bound to the user as `email:<user id>`) and stores it in `user_email_keys`; only the
  last four characters and the sender come back to the browser.
- `send-contact-email` and `process-email-queue` send through the caller's own provider and sender
  (`getUserEmail`). With nothing connected they answer 428 `email_key_required`; `authedFetch` turns that, and a
  provider-rejected key (`email_key_rejected`), into one clear "Connect your email in Settings" error. There is no
  fallback sender. AI drafting and analysis do not need email connected.
- `process-email-queue` now only touches the signed-in user's own queued mail (before, any signed-in user could
  trigger everyone's). A scheduler can instead send `x-queue-secret` (= `EMAIL_QUEUE_SECRET`, 24+ chars) to
  process every owner's queue, each with that owner's own key; owners who never connected have their mail marked
  failed.
- The `send-email` edge function (used by the SDR agent) was open to anonymous callers and reported "success" with
  a made-up message id without sending. It now requires a signed-in user who can see the contact, only queues the
  message under that user, and the queue sends it. It returns `queued: true` instead of a send time.
- The old browser-side email setup (SendGrid/Mailgun/SMTP keys and passwords in `localStorage`, sent straight from
  the browser by `emailService.ts`) is removed.

**Before deploying**
1. Apply `supabase/migrations/20261215000000_byok_user_email_keys.sql` (file only; not applied anywhere).
2. `KEY_ENCRYPTION_SECRET` must already be set in Netlify and Supabase edge secrets (same as for OpenAI keys).
3. Remove any platform `RESEND_API_KEY` / `SENDGRID_API_KEY` / `FROM_EMAIL`; they are no longer read.
4. Optional: set `EMAIL_QUEUE_SECRET` and point a scheduler at `process-email-queue` if you want autopilot mail
   sent in the background.

**Things to know**
- A provider only sends from a sender or domain the user has verified in their own account. An unverified sender
  is reported by the provider on the first send, and the message is shown to the user.
- Resend keys limited to "Sending access" cannot list domains; they are accepted. SendGrid keys must include the
  Mail Send permission.
- Existing users have no email connected after deploy, so Send is off until they connect.
- Mailbox (Gmail/Outlook OAuth) and SMTP are not supported.

**Tests**: `email-key.test.ts` (validation, provider checks, encryption at rest, sender updates, rate limit),
`email-queue.test.ts` (per-owner keys, scheduler secret, failed vs retryable), send/provider cases in
`ai-functions.test.ts`, email guards in `byok-guard.test.ts` (no platform email env, no browser calls to the
providers), and 3 mocked-browser tests (banner, connect with key never shown, disconnect).

## Private contact files and atomic CRM setup

**1. `contact-files` bucket is now private** (`20261216000000_contact_files_private_bucket.sql`, file only; not applied).
- Bucket `public = false`; public-read and the four earlier policies are dropped and replaced by separate
  SELECT / INSERT / UPDATE / DELETE policies. New object path: `<auth.uid()>/<contact id>/<file>`
  (`(storage.foldername(name))[1] = auth.uid()::text`). Legacy `contacts/<contact id>/...` objects stay readable and
  deletable by the contact's owner only; uploads and updates must use the new convention.
- App: `src/utils/contactFilePaths.ts` builds paths and signs URLs (`createSignedUrl`, 5 minute expiry);
  `fileStorage.service.ts` no longer calls `getPublicUrl`, stores no URL (`public_url = ''`), and exposes
  `getSignedUrl()`. `ContactJourneyTimeline` signs at click time for open/download and for the document summarizer
  fetch. Stored legacy public URLs and paths are both resolved to a bucket path before signing.
- Data to migrate by the data owner: existing `contact_files.public_url` and journey `metadata.fileUrl` values are old
  public URLs and stop working directly; they are signed from their path at read time, so no rewrite is required.
  Objects still under `contacts/<contact id>/` can optionally be moved to `<owner id>/<contact id>/`.
- Tests: `src/tests/contactFilePaths.test.ts` (9).

**2. CRM setup is all-or-nothing** (`20261216000100_create_crm_setup_rpc.sql`, file only; not applied).
- `create_crm_setup(p_product, p_opportunity, p_workflow)` is a SECURITY INVOKER function (RLS applies, `user_id` from
  `auth.uid()`, EXECUTE only for `authenticated`) inserting the product, opportunity and workflow in one transaction.
- `crm-integration` has a new `create-setup` action that validates input then calls the RPC with the caller's JWT;
  errors return a generic `Database error`. `createCompleteCRMSetup` now makes one request instead of three.
- Tests: `src/tests/netlify/crm-setup.test.ts` (6). SQL checked on a throwaway Postgres 16: both migrations apply
  twice cleanly; a failing workflow/opportunity insert leaves no product row; other users and anon see no rows and anon
  cannot execute the function.


## Shared Supabase project: `cf_` tables and live migration (applied)

The app's database is the shared "VideoRemix Product" project (`bzxohkrxcwodllketcpz`), which also hosts other apps.

**Why a prefix.** Nine of this app's table names already existed there as other apps' tables, and four of them
(`contacts`, `deals`, `activities`, `calendar_events`) had `open_all_*` policies (`USING (true)`) for `anon`.
This app's versions are therefore `cf_contacts`, `cf_deals`, `cf_activities`, `cf_calendar_events`, `cf_tasks`,
`cf_notes`, `cf_generated_images`, `cf_voice_jobs` and `cf_ai_usage_logs`. Every other table keeps its name.
`src/tests/table-names-guard.test.ts` fails if code uses an old name as a table again. Generic helper functions
(`update_updated_at_column` and similar) and every storage policy on `storage.objects` also carry a `cf_` prefix.

**Dedicated buckets.** Three buckets with this app's names already belonged to other apps. This app uses
`cf-contact-attachments` (private, owner-only, signed URLs), `cf-generated-images` and `cf-generated-thumbnails`
(public, as before), plus its own `contact-files` (private).

**Labelling.** Every migration file starts with `-- [app: contactsfeature]`; every table carries the comment
`[app: contactsfeature] ...`; all 52 files are recorded in `supabase_migrations.schema_migrations` as
`contactsfeature_<file name>`.

**What was applied (2026-12-28).** All 52 files, in file-name order, one transaction each, after a read-only
preflight (`scripts/db/preflight_live_collisions.sql`) found no name collisions. A before/after snapshot of the
project's relations, columns, policies, functions, triggers, indexes, grants, buckets and row security showed
0 objects removed and 0 changed; only this app's 69 tables, 9 functions, 4 buckets and 15 storage policies were
added. The chain was also replayed twice on a throwaway Postgres first (all files ok both times).

**Live checks.** All 69 tables have row security. The only always-true policies are two service-role policies and
a read-only `agent_metadata` SELECT. `anon` has SELECT only on the two tooltip tables. `emails_contact_id_fkey`
and `autopilot_state_lead_id_fkey` point at `cf_contacts`. The other app's `contacts` table is unchanged.

**Not yet verified live.** Behaviour of the running app against these tables (no real user has signed in), RLS as
a second real user, and storage uploads. `authenticated` still holds the default TRUNCATE grant on this app's
tables. `supabase/schema.sql` and a few `scripts/*.sql` still use the old table names.

**Edge functions.** 39 of the 46 function names in this repo already existed in the project as this app's own
earlier deployments (built from this repo, version 48). The existing `contacts` function belongs to another app,
so this app's version is now `cf-contacts` (`supabase/functions/cf-contacts`, called from
`src/services/edgeFunctionService.ts`). `cf-contacts` is deployed and active. `KEY_ENCRYPTION_SECRET` is set in the
project's edge function secrets (the same value must be set in Netlify). The other 45 functions still need
deploying; until then the live versions are the old ones, which use the old table names.


## Live test against real OpenAI and the live project (2026-12-28)

Run with the user's own testing key (spend capped at $2.00; the whole run cost well under $1). The real
Netlify handlers were executed locally with only login and database lookups stubbed, so these are real
OpenAI responses. Row-level security was tested on the live project inside a transaction that always rolls
back.

### Bugs found and fixed
| Finding | Effect before the fix | Fix |
| --- | --- | --- |
| `gpt-5.2-thinking` and `gpt-5.2-instant` are not OpenAI model ids (`model_not_found`) | Every SDR agent, "fast" helper and any user who picked those models in Settings failed | `netlify/functions/_modelMap.js` and `supabase/functions/_shared/model.ts` map them to `gpt-5.2` with reasoning effort `medium` / `none` at every request builder |
| `text.format: json_object` needs the word "json" in the **input**, not `instructions` | 7 functions (deal health, lead nurturing, sales forecasting, email analyzer, communication optimization, adaptive playbook, discovery questions) returned HTTP 400 on every call | `jsonInput()` in `_responsesText.js`, applied in all 7 plus `_aiJson.js` |
| `gpt-image-1` and `dall-e-3` do not exist on every account (this one only has `gpt-image-2`) | Image generation failed | `openai-image` and the edge helper try `gpt-image-2`, `gpt-image-1`, `dall-e-3` and move on only when the model is unavailable |
| `user_ai_settings` already existed with other columns, so the BYOK migration skipped it | Saving the key's last four digits and the preferred model would fail | `20261218000000_user_ai_settings_byok_columns.sql` (applied live) |
| `authenticated` had no table privileges on this app's tables on the shared project | Every signed-in request failed with "permission denied" before RLS | `20261218000100_grant_authenticated_dml.sql` (applied live; never grants the key tables, TRUNCATE, REFERENCES or TRIGGER) |

### Verified against real OpenAI
openai-contact-analysis, communication-strategy, discovery-questions, deal-health-analysis, lead-nurturing,
sales-forecasting, email-analyzer, adaptive-playbook, cold-email-sdr, email-composer, ai-insights,
openai-email-template, ai-proxy, run-ae-agent, product-intelligence, contact-research (live `web_search`
with citations) and openai-image (`gpt-image-2`).

### Verified on the live project (rolled back)
A signed-in user sees and changes only their own contacts and settings, cannot read or write `user_ai_keys`,
cannot insert rows for another user, cannot TRUNCATE, and `anon` is denied on both tables.

### Status after the follow-up round (2026-12-29)
The items that were listed here as failing or at risk are handled in the next section.

## Follow-up round (2026-12-29)

### Fixed
| Finding | Effect | Fix |
| --- | --- | --- |
| `follow-up-sdr` was wrapped in `withAuth`, not `withAiAuth`, so `currentAi()` had no key | Every Follow-up SDR request returned 500 | Switched to `withAiAuth`; `byok-guard.test.ts` now fails if any model-calling function skips the wrapper (verified it catches the old code) |
| Reasoning models spent the whole 2,000-token cap thinking | `competitive-intelligence` returned an empty overview, `deal-analysis` a cut-off answer | `callOpenAI` adds reasoning headroom, caps chat-path effort at `low`, and throws when `finish_reason` is `length` instead of returning a partial answer |
| A timed-out request was retried 2 more times (3 x 45s) | A hung call took 142s, far past the 60s function limit | `retryOnTimeout: false` for the model call; the loop now stops on the first timeout |
| Slow structured agents | adaptive-playbook 76s, lead-nurturing 43s, competitive-intelligence 30s+, deal-analysis 31-45s, negotiation-coach 36s, revenue-intelligence timeout | Compact-output instructions: 31s, 14s, 12s, 10s, 15s, 8s |
| `contact_activities` exists on the shared project and belongs to another app (different columns, tenant policy, `anon` access) | Every activity-log write from the contact service and `journey-manager` failed | New `cf_contact_activities` (owner RLS); the table-name guard now blocks the old name |
| `ai_tool_analytics` was written by every AI panel but never created | Silent analytics loss | Created with owner insert/select policies |
| Avatars went to the `avatars` bucket that belongs to another app | Uploads failed or wrote into another app's bucket | New `cf-avatars` bucket; writes only inside the caller's own `<user id>/` folder |
| The voice widget answered every message with a canned reply and a hard-coded user id, and was not mounted anywhere | The assistant did nothing | Rebuilt on the GA Realtime API (`realtimeSession.ts`, `useRealtimeAssistant.ts`), mounted in the contacts view next to "AI Images" |

Migration `20261219000000_contact_activities_avatars_analytics.sql` was rehearsed twice on a throwaway Postgres and
applied to the live project as `contactsfeature_contact_activities_avatars_analytics`.

### Verified against real OpenAI (this round)
cold-call, discovery, objection-handler, reactivation, win-back and follow-up SDRs; competitive-intelligence,
content-creation, deal-analysis, email-deliverability, email-personalization, negotiation-coach,
revenue-intelligence and social-selling agents; playbooks-ai; communication-optimization; content-generation
(`generate-sms`); product-intelligence (`analyze-document`); run-agent; and image **edit with a seed image**
(`gpt-image-2`). Latencies are now 4-16s, under Netlify's 60s synchronous limit.

### Signed-in test on the deployed site (real project, real browser)
Ran `scripts/live-smoke.mjs` against https://contactsfeature-byok-test.netlify.app and the live project as a
throwaway user, then deleted the user (the delete cascaded; every `cf_` table, `ai_tool_analytics`, the key
tables and storage were checked and are empty).

| Check | Result |
| --- | --- |
| Insert own contact / activity / analytics row | 201 / 201 / 201 |
| Insert a contact as another user | 403 (RLS blocks it) |
| `ai-key` status with no key | 200, `hasKey: false`, model list |
| `ai-key` save with a bad key | 400 "OpenAI rejected this key" |
| `openai-contact-analysis`, `follow-up-sdr` with no key | 428 `ai_key_required` |
| `email-key` status | 200, not connected |
| Function with no auth header | 401 |
| Contacts list in the browser | Reads `cf_contacts` (200), shows the user's contact, no demo banner |
| Key prompt | "Add your OpenAI API key" banner with a Settings link |
| Card "Score" with no key | `ai-proxy` 428, prompt shown, no invented score |
| Detail view | Opens; Email, Journey, Insights, Analytics tabs present; no mock markers; no page errors |

### Signup on the shared project (not changed)
A plain `POST /auth/v1/signup` on this project returns 500 (`null value in column "clerk_id"`): the trigger
`on_auth_user_created` runs another app's `public.handle_new_user()`, which needs a Clerk id. This app is
mounted by the SmartCRM host, which owns sign-in, so it never calls signup itself. The function was **not**
modified. The test user was created directly in `auth.users` instead. If this app ever needs its own signup on
this project, the function needs an early return for it (that is another app's code, so it needs its owner).

### Not verified live
- The Realtime WebSocket and microphone path: the sandbox proxy does not pass WebSocket upgrades. The session
  config was validated through the REST `client_secrets` endpoint (HTTP 200) and the event handling is covered
  by unit tests with a fake socket.
- Key save with a real key through the deployed site, then an AI action on that key (the real-key AI calls
  were verified at handler level, above), and email sending (needs the user's own Resend or SendGrid key).
- `crm-integration` and the SMS composer were not exercised against OpenAI (no model call).

### Dead code that references tables that do not exist
`lib/events/*`, `src/services/agentCustomizationService.ts`, `src/services/agentWorkflowIntegration.ts` and
`src/components/analytics/AgentPerformanceDashboard.tsx` read tables such as `agent_ab_tests`,
`agent_interactions`, `autopilots`, `engagement_history`, `events`, `sequence_steps` and `workflow_events`.
Nothing in the app imports these modules, so they never run; they were left in place and should be deleted or
given a migration before anyone wires them up.
