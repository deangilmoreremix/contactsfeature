# Edge functions: retired and kept

Supabase edge functions are deployed per project, so **nothing was deleted or deployed from this PR's work.** This list says what to do on the project you choose.
The shared "VideoRemix Product" project has 230 functions from several apps; same-named functions there may serve other apps, so check before deleting.

## Retired in this PR (23): code removed from the repo; delete from the target project only if nothing else uses it
Replaced by the Netlify `ai-task` gateway and dual-mode functions (see `docs/STREAMING.md`).

| Function | Exists in the shared project |
|---|---|
| `ai-enrichment` | yes |
| `ai-reasoning` | no |
| `automation-ai` | yes |
| `contact-card-ai` | yes |
| `contact-detail-ai` | yes |
| `conversation-analysis` | yes |
| `deal-analysis` | yes |
| `deal-health-analysis` | yes |
| `feature-analysis` | yes |
| `gemini-image-generator` | yes |
| `instant-response` | yes |
| `lead-nurturing` | yes |
| `meeting-optimizer` | yes |
| `personalized-messages` | yes |
| `predictive-analytics` | yes |
| `relationship-insights` | yes |
| `sales-forecasting` | yes |
| `smart-bulk` | no |
| `smart-categorize` | yes |
| `smart-qualify` | yes |
| `smart-score` | yes |
| `streaming-chat` | yes |
| `timeline-generator` | yes |

```bash
# one at a time, after confirming nothing else calls it
supabase functions delete <name> --project-ref <ref>
```

## Kept (28): deploy to the target project

| Function | Already in the shared project |
|---|---|
| `adaptive-playbook` | yes |
| `admin-user-management` | yes |
| `ai-ae` | no |
| `ai-insights` | yes |
| `analytics-manager` | yes |
| `automation-manager` | no |
| `communication-manager` | no |
| `communication-optimization` | yes |
| `contacts` | yes |
| `cross-sell-analysis` | yes |
| `discovery-questions` | yes |
| `document-summarizer` | yes |
| `duplicate-detection` | yes |
| `email-analyzer` | yes |
| `email-composer` | yes |
| `email-manager` | yes |
| `email-templates` | yes |
| `execute-deal-ai` | yes |
| `insights-manager` | yes |
| `journey-manager` | yes |
| `proposal-generation` | yes |
| `roadmap-prioritization` | yes |
| `sales-training` | no |
| `sdr-autopilot` | no |
| `semantic-search` | yes |
| `send-email` | yes |
| `smart-enrichment` | yes |
| `value-propositions` | yes |

```bash
supabase functions deploy <name> --project-ref <ref>
```
