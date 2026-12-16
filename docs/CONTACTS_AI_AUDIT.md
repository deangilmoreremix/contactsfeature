# Contacts AI audit

Scope: AI features in the contacts and "advanced contacts" modules. There is no module called "advanced contacts" in the code. The nearest definition is the "Enhanced Contacts Module" in `ENHANCED_CONTACTS_MODULE.md`, which in code is `ContactsModal`, `ContactDetailView` and its tabs, the SDR panels, playbooks and sales-intelligence panels.

Method: static read of the frontend, Netlify functions, Supabase edge functions, migrations and tests; then fixes with lint, build and new tests as evidence. **Nothing was run against live OpenAI or a live database**, so end-to-end behaviour with real keys is unverified.

Status key: **Fixed** (changed and covered by lint/build/tests where noted), **Open** (known, not fixed), **Verify** (needs a live run).

## Summary

| Area | Before | Now |
|---|---|---|
| `pnpm lint` | 6 errors | 0 errors (59 existing warnings) |
| `pnpm build` | not checked | passes |
| Netlify functions loading under Node | root `type: module` made CommonJS functions fail to load; one syntax error | all load |
| Unauthenticated Netlify functions | 10 | 0 (verified by tests returning 401) |
| Browser-held OpenAI key in the contact AI path | 6 services | orchestrator, web search, enrichment, tools service go through `ai-proxy`; 2 services still direct (see Open) |
| Tests for the above | none | 25 Vitest tests (`pnpm test:functions`) |

## Important: `pnpm typecheck` does not check anything

The root `tsconfig.json` has `"files": []` with project references, so `tsc --noEmit` checks no files and always passes. `tsc -p tsconfig.app.json` stops at syntax errors in `src/tests/integration/performance.test.ts` and `src/tests/agent-system-integration.test.ts` and reports no type errors at all. With those tests excluded there are about 1,400 strict-mode type errors across `src`. They were not fixed. Errors in files touched by this work were checked and none were added beyond existing ones. **Open.**

## Findings

### Broken at runtime

| Item | Status |
|---|---|
| `ai-insights.js`, `email-composer.js` import `createStreamingResponse` which was not exported, so every call returned 500 | Fixed (`_streamingUtils.js`; test) |
| Netlify functions are CommonJS but the root package is `type: module` | Fixed (`netlify/functions/package.json`) |
| `communication-optimization`, `deal-health-analysis`, `discovery-questions` read `item.type === 'text'`, which never matches | Fixed (`_responsesText.js`) |
| `email-analyzer` read `content` before initialization | Fixed |
| `discovery-sdr.cjs` syntax error; `CommunicationSettings.tsx` was truncated mid-JSX; `useSmartAI.ts` had stray text | Fixed (CommunicationSettings tail was reconstructed from its handlers; review it) |
| Responses API calls sent `max_tokens` and `temperature`, which GPT-5.x rejects | Fixed in `_openaiClient.js`, the four raw-fetch functions and the `email-composer` edge function |
| `json_schema` strict blocks without `additionalProperties: false` | Fixed (`json_object`) |
| SDR, autopilot, `AgentButton` and thread calls sent no `Authorization` header (401) | Fixed (`authedFetch`) |
| `AgentButton` nested its options under `input`; fallback called a non-existent `agent-runner` | Fixed |
| `composeEmail` sent `{contactData, emailType}` but the edge function needs `{contact, purpose}` | Fixed |
| Legacy functions inserted into tables with no migration, using an anon client | Migration added (not applied); functions now use a per-request user client |
| `lib/core/responsesClient.ts` maps usage fields wrongly | **Fixed** (snake_case usage fields mapped) |
| `_openaiClient.js` `createAgent`/`createAgentStream` call APIs that do not exist | **Fixed** (removed) |
| `.catch()` directly on Supabase query builders (about 8 places in `trigger-autopilot`, `autopilot-batch`, `process-email-queue`, `inbound-email-webhook`) | **Fixed** (`insertBestEffort` helper in `_dbUtils.js`; awaited `{error}` handling) |
| Streaming functions return a `ReadableStream` body, which a classic Lambda handler cannot stream | **Left as is**: only the opt-in SSE path; the default path is non-streaming |
| Edge payload mismatches: `useSmartAI` → `smart-*`, `personalized-messages`, and the sales-forecasting, deal-health, communication-optimization and discovery-questions edge calls | **Fixed** where the callers are live (deal health, discovery, communication optimization use the Netlify LLM functions); `useSmartAI`'s `smart-*` calls are dead code; remaining `supabase.functions.invoke` callers send the session token. Request shapes of the rule-based edge functions were not re-verified |
| Missing backends: `create-email-template` (edge), `send-contact-email`, `/api/product-intelligence`, `/api/content-generation`, `/api/crm-integration`, and the others in `KNOWN_MISSING` in `endpoint-contract.test.ts` | **Fixed** for `send-contact-email` (501 unless Resend/SendGrid is configured), `create-email-template` (direct insert), `openai-contact-analysis`, `openai-email-template`, `contact-research`, `playbooks-ai`, `product-intelligence`, `content-generation`, `crm-integration`, `execute-deal-ai`. Remaining `KNOWN_MISSING` entries are orphan panels, `gemini-image-generator`, `semantic-search`, `generate-demo-visuals`, `contact-analytics` (no live caller) |
| Three different `contacts` table definitions; camel-case columns read as `undefined` | **Fixed in code and as a migration file**: `20261212000000_reconcile_contacts_columns.sql` (tested on a throwaway Postgres, not applied to any project) and `src/utils/contactMapper.ts`. Apply the migration before deploying this build |

### Fake AI presented as real

| Item | Status |
|---|---|
| Orchestrator returned random scores when the reply was not bare JSON, or on fallback | Fixed (errors surface; fenced JSON is parsed) |
| `scoreContact` reported `0` when the model gave no score | Fixed (throws) |
| `webSearchService` asked the model to invent citations; mock sources returned on any error | Fixed (Responses API `web_search` tool with real `url_citation` annotations; errors surface). Mock data now only for explicit demo contacts or `VITE_USE_MOCK_DATA` |
| Email enrichment returned mock data on error and told the model to "use generic information" | Fixed (errors surface; unknown fields stay empty) |
| Sidebar "Enrich" hardcoded confidence 75 and wrote it to `aiScore`; "AI Auto-Enrich" spun forever for real contacts; "Email AI" did nothing | Fixed (real enrichment; opens the Email tab) |
| Bulk "AI Score All" never persisted scores and always reported 0 failures | Fixed |
| Other `aiEnrichmentService` methods (name, LinkedIn, social, bulk) still fall back to mock data on error | **Fixed** (all fallbacks removed; errors thrown) |
| `ContactAnalytics` hardcoded predictions; `CommunicationHub` sample history and discarded generated email; Journey tab fake `File` objects; Automation `sampleAutomations` | **Fixed** |
| Seeded sample contacts are all `isMockData: true`, so AI buttons take demo branches on them | **Fixed**: demo contacts are sent to the real AI |
| 12 edge functions log fake `model_id`/token counts; about 40 edge "AI" functions contain no LLM call | **Partly fixed**: fake model ids removed; rule-based functions are labelled `rule-based-no-llm`. Making them real LLM calls is not done |
| Per-card "Analyze" is unreachable and would write `Math.random()` | **Fixed** (calls the real scorer) |

### Security and conventions

| Item | Status |
|---|---|
| `run-ae-agent`, `get-autopilot-status`, `manage-sdr-thread` (service role, no auth) | Fixed (auth + ownership; cleanup scoped to caller) |
| Seven anonymous anon-key functions | Fixed (`withAuth`, per-request user client) |
| Five legacy `.cjs` duplicates (gpt-4o, no auth) | Removed |
| Raw `error.message` returned to clients in several functions | **Fixed** across the edge functions (`safeError`) |
| OpenAI key in the browser bundle | Fixed for the contact AI path; **Fixed** everywhere in `src` and `lib`: all go through `ai-proxy`; the realtime voice service uses an ephemeral token from `realtime-session` (untested live). A contract test forbids browser OpenAI keys. Gemini keys are still read in the browser (out of scope) |
| Most edge AI functions do not verify the JWT | **Fixed** for the AI edge functions via `_shared/auth.ts` (`requireUser`) |
| No backend reads models from `src/config/ai.ts`; `gpt-4o`, `gpt-4`, `gpt-4.1` and Gemini remain in other Netlify functions, edge functions and `lib/` | **Fixed** for edge AI functions (`_shared/model.ts`) and browser paths; some Netlify and `lib/` references remain |
| `.env.example` contains a real-looking Supabase URL and anon key | **Fixed** (placeholders). **Rotate the old anon key** |
| `send-sms` (Twilio) and AgentMail code contradict `CLAUDE.md` | **Fixed** (removed; SMS now opens the device messaging app) |

### Data layer

- Migration `20261210000000_create_contact_ai_result_tables.sql` adds `contact_insights`, `communication_optimizations`, `deal_health_analyses`, `discovery_questions`, `sales_forecasts` and `lead_nurturing_strategies` with RLS and separate policies. **It has not been applied anywhere and the SQL has not been run.**
- The Supabase project available to this session ("VideoRemix Product") is a shared multi-app database and has none of these tables. Nothing was applied to it.
- Still without migrations: `activities` (read by `ai-insights`, `reactivation-sdr`), and `deals.user_id`/`deals.name` assumptions in several functions.

### Tests and tooling

- Added `src/tests/netlify/` (25 tests): response parsing, JSON parsing, `ai-proxy` sanitizing, 401 on 13 functions, CORS preflight, method checks, a frontend-to-function endpoint contract, and a ban on new direct `fetch` calls to OpenAI.
- `pnpm test:functions` now runs those tests offline. The old script targeted functions that do not exist and was removed.
- Playwright pointed at port 5174 while Vite uses 5175, and used `npm`; fixed. The Playwright suite itself was not run.
- Added `.github/workflows/ci.yml` (lint, `test:functions`, build). It deliberately omits the full Vitest suite and typecheck, which fail before this work (see below).
- The full Vitest suite has many failures and timeouts that predate this work; results are in the summary of the session that produced this document.

## No mock data from AI features (demo contacts run the real AI)

Decision: demo contacts (`src/hooks/sampleContacts.ts`, `isMockData: true`) stay as seed data, but no AI feature generates mock output. A demo contact is ordinary input to the real server-side AI. Failures show an error; nothing is simulated.

| Area | Change |
|---|---|
| `aiEnrichmentService` | `generateMockData` and every mock fallback removed (email, name, LinkedIn, social, multi-modal, real-time, bulk); errors are rethrown; the stock "Pexels avatar" fallback is gone; the anon-key `Authorization` override (which replaced the user's JWT) is gone |
| `webSearchService` | mock opt-in (`useMockData`, `VITE_USE_MOCK_DATA`) removed |
| `ai-predictive-analytics.service` | the fake ML engine (random factors, random time series, invented model accuracy) is replaced by real model calls via `ai-proxy`; thin data yields empty results |
| `ai-task-queue.service` | sleep-and-random simulations replaced by real `contactAI` / `communicationAI` / predictive calls |
| `ai-orchestrator.service` | canned fallbacks for enrichment, engagement, insights, tasks, email and field suggestions now throw; social "verification" is an honest URL-format check (no `Math.random`) |
| `ai-integration.service` | dev-mode random-score fallbacks removed |
| `ContactSidebar` | "Enrich", "AI Auto-Enrich" and "Research" always call the real services |
| `ContactAnalytics` | hard-coded predictions replaced by real predictions |
| `CommunicationHub` | sample history removed (empty until real data exists); generated email is shown instead of discarded; SMS text is AI-written; no canned strategy or "generated successfully" text |
| `ContactJourneyTimeline` | no forced mock search; summaries use the real uploaded or downloaded file instead of placeholder content |
| `AutomationPanel` | suggestions come from the model (the template rules with fixed confidences are gone); sample rules no longer show invented trigger counts or success rates; analytics are not gated on demo contacts |
| `DealHealthPanel`, `DiscoveryQuestionsGenerator` | call the Netlify LLM functions through `authedFetch` (previously the heuristic edge functions with a different payload); canned fallback scores and questions removed; errors displayed |
| `CommunicationOptimizer` | optimizes the actual draft with the model; canned scores and rewritten text removed |
| `SDRModal`, `PlaybookModal` | fake "live" metrics and demo result blocks removed |
| `SDRButtonGroup`, `AutopilotControlPanel` | pre-built mock sequences and the mock autopilot status removed; fake progress delays removed; missing `gpt52EnrichmentService` import fixed |
| `useContactAI`, `ContactsModal.handleAnalyzeContact`, `CustomizableAIToolbar` | random placeholder scores and `skipIfMock` removed; analysis uses the real scorer |
| `CalendarView`, `DashboardView` | only real data (last-contact dates, contact creation counts); no invented events or trend numbers |
| `meetingSchedulerService`, `socialMediaService`, `agentCustomizationService` | random availability, fake posts and fake A/B performance removed |
| Edge functions | `ai-insights` now calls the real model and verifies the JWT; 12 heuristic functions log `rule-based-no-llm` and `tokens_used: 0` instead of a fake model id and token count; random lift, mock avatar fallback and random sentiment removed |

Guard: `src/tests/no-mock-ai.test.ts` scans `src` (excluding tests and the landing demos) for `generateMock*`, `mockAnalysis`, `useMockData`, `VITE_USE_MOCK_DATA`, `skipIfMock`, random value generation and demo-contact name sniffing. `src/tests/demo-contact-ai.test.ts` checks that a demo contact is sent to the AI proxy and that failures surface as errors. Both run in `pnpm test:functions`.

Deliberately left as-is (not AI output): `twilioService` and `videoCallService` random ids and placeholder numbers, `useEmailAI` random choice among template phrases, `TasksAndFunnel` dashboard placeholders, and the landing-page interactive demos.

Still not AI: most of the other heuristic edge functions return rule-based results (labelled honestly in logs).

## Verify with live credentials

1. `ai-proxy`: with a real session token and a saved user key (Settings -> AI), call each of `responses`, `chat` and a `web_search` request.
2. `ai-insights`, `email-composer` and the SDR functions end to end, including the database writes once the migration is applied.
3. Contact detail tabs, sidebar Enrich/Auto-Enrich, and bulk scoring in the browser.

## Follow-up fixes

- **Typecheck:** `pnpm typecheck` runs `scripts/typecheck-gate.mjs` against `tsconfig.app.json` and fails if any file's error count rises above `scripts/typecheck-baseline.json` (1554 errors in 209 files today, down from 1869). The two syntactically broken tests (`integration/performance.test.ts`, `agent-system-integration.test.ts`) are excluded and not fixed. CI runs the gate.
- **New Netlify functions** (all `withAuth`): `openai-contact-analysis`, `openai-email-template`, `contact-research`, `send-contact-email`, `playbooks-ai`, `product-intelligence`, `content-generation`, `crm-integration`, `realtime-session`; shared helpers `_aiJson.js`, `_emailProvider.js`, `_dbUtils.js`.
- **New migration files, not applied anywhere:** `20261210000000_create_contact_ai_result_tables.sql`, `20261211000000_product_intelligence_tables.sql`, `20261212000000_reconcile_contacts_columns.sql`. Only the last was run (on a throwaway local Postgres).
- **Document summaries:** only `.txt`, `.md`, `.csv`, `.json` are summarized; PDF/DOCX/images now report "not supported" instead of summarizing invented text.
- **Tests:** `intelligence-functions`, `ai-functions`, `contactMapper` added to `test:functions` (89 tests).

## Known limits

Nothing was run against live OpenAI, Supabase or the realtime API. No Deno typecheck of the edge functions was possible (syntax-checked only). The CRM setup flow is not transactional. `send-contact-email` returns 501 until `RESEND_API_KEY` or `SENDGRID_API_KEY` is set.
