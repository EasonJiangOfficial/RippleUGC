# Feature Plan Gating — Free vs Pro vs Max vs Admin

Source of truth for limits: `lib/plan-features.ts` (`PLAN_LIMITS`) enforced in
`lib/plan.ts`. Display prices: `lib/pricing-display.ts` (`PRICING`) — display
only; the real charge comes from the Stripe price IDs in `lib/stripe.ts`.

## Tier matrix
| Capability | FREE | PRO ($29/mo) | MAX ($49/mo, $39/mo yearly) | ADMIN |
|---|---|---|---|---|
| Campaigns | 1 | 3 | 7 | unlimited |
| Posts / day¹ | 3 | 10 | 25 | unlimited |
| View refreshes / day | 1 | 3 | 5 | unlimited |
| Auto-warmups / day | 0 | 10 | 25 | unlimited |
| Inspiration page | ❌ | ✅ | ✅ | ✅ |
| Research agent (Inspiration "AI Ask") | ❌ | ❌ | ✅ (MAX-only) | ✅ |
| Inspiration scraper / search / trending | ❌ | ✅ | ✅ | ✅ |
| Google Drive batch import | ❌ | ✅ | ✅ | ✅ |
| Discord/Slack auto-feedback | ❌ | ✅ | ✅ | ✅ |
| Engagement dashboard / warmup recording | ❌ | ✅ | ✅ | ✅ |

¹ A "post" = **1 across all platforms**. Cross-posting one video to
IG + TikTok + YouTube is ONE post toward the daily limit (counts
`ScheduledPost` rows created today, not `PostTarget` rows).

## Gating method by feature
| Feature | Route(s) | Gate |
|---|---|---|
| Inspiration page + scraper/search/trending/niches | `/api/inspiration/*` (except ask) | `requireProUser()` → PRO\|MAX\|ADMIN\|trial |
| **Research agent (AI Ask)** | `/api/inspiration/ask` (+ `[id]`) | **`requireMaxUser()` → MAX\|ADMIN\|trial only** |
| Campaign create | `canCreateCampaign()` | per-plan campaign cap (1/3/7) |
| Post create | `canCreatePost()` | per-plan posts/day cap (3/10/25), counted per video |
| View refreshes | `lib/refresh-cap.ts` | per-plan refresh cap (1/3/5) |
| Auto-warmup | warmup routes/worker | per-plan warmup cap (0/10/25) |
| Inspiration page (server) | `app/inspiration/page.tsx` | `redirectIfNotPro()` |

## Trial (7 days) — forced pricing decision, NO auto-downgrade
- New users are created with **`plan: "MAX"`** + `trialEndsAt: now + 7 days`
  (full Max access, no card required).
- Trial end does NOT auto-downgrade or charge. `User.trialDecisionMade`
  tracks resolution.
- Expired-trial users (`needsTrialDecision()` in `lib/trial-gate.ts`) are
  force-redirected by `TrialGate` to **`/pricing/decide`**, which offers:
  - **Keep Max** → `POST /api/pricing/decision/max` → Stripe checkout (Max).
  - **Downgrade to Pro** → `POST /api/pricing/decision/pro` → Stripe checkout (Pro).
  - **Downgrade to Free** → `POST /api/pricing/decision/free` → `plan=FREE`,
    `trialDecisionMade=true`, auto-warmup disabled.
- The webhook + `syncPlanFromStripe()` set `plan` to PRO **or** MAX based on the
  subscription's price id via `planForPriceId()` (lib/stripe.ts).

## How to Gate
- **PRO+MAX (paid):** API `requireProUser()`, page `redirectIfNotPro()`.
- **MAX-only:** API `requireMaxUser()`, page `redirectIfNotMax()`.
- **Limit-based:** read `PLAN_LIMITS[plan]` and use `lib/plan.ts` helpers.
- Frontend: fetch `/api/user/plan` (returns plan + limits); show features
  greyed with an upgrade CTA rather than hiding them.

## Inspiration Creators v2 — External Service Keys
The Inspiration feature (Pro-gated above) depends on these env vars. None are
hard requirements — each step degrades gracefully when its key is absent:

| Env var | Powers | If missing |
|---------|--------|-----------|
| `DEEPGRAM_API_KEY` | Trend-video transcription (Deepgram `nova-3`) | Enrichment skips transcription — caption-only enrichment |
| `OPENAI_API_KEY` | `text-embedding-3-small` embeddings ONLY (semantic search + RAG retrieval) | Enrichment skips embeddings; `/api/inspiration/search` + `/ask` return 503 |
| `CLAUDE_CODE_OAUTH_TOKEN` | Ask RAG chat — `worker/inspiration-ask.ts` shells out to the `claude` CLI headlessly (subscription auth, no metered spend) | Ask jobs fail; the `TrendAskQuery` row flips to `failed` and the UI shows an error |

Format classification is a pure keyword heuristic (`lib/inspiration/classify.ts`)
— no API key, no cost. `ANTHROPIC_API_KEY` is no longer used by Inspiration.
