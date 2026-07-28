# Feature Plan Gating — Free vs Pro vs Max vs Admin

**Source of truth for limits: `lib/plan-features.ts` (`PLAN_LIMITS`, lower-case
keys) — this is CANONICAL.** `lib/plan.ts` RE-EXPORTS those exact numbers under
upper-case plan keys (adding only ADMIN=unlimited); it never redefines them, so
the marketed and enforced limits can't drift. A test
(`lib/__tests__/plan-limits-agree.test.ts`) pins that the two modules agree.
The canonical numbers are exactly what's MARKETED on the landing pricing cards
(`app/page.tsx`), the post-trial decision page (`app/pricing/decide`), and the
competitor table — we deliver precisely what the pricing page promises. Display
prices: `lib/pricing-display.ts` (`PRICING`) — display only; the real charge
comes from the Stripe price IDs in `lib/stripe.ts`.

## Tier matrix
| Capability | FREE | PRO ($29/mo) | MAX ($49/mo, $39/mo yearly) | ADMIN |
|---|---|---|---|---|
| Campaigns | 1 | 3 | 10 | unlimited |
| Posts / day¹ | 3 | 10 | 40 | unlimited |
| View refreshes / day | 1 | 3 | 5 | unlimited |
| Auto-warmups / day | 0 | 10 | 25 | unlimited |
| Inspiration page | ❌ | ✅ | ✅ | ✅ |
| Research agent (Inspiration "AI Ask") | ❌ | ❌ | ✅ (MAX-only) | ✅ |
| Inspiration scraper / search / trending | ❌ | ✅ | ✅ | ✅ |
| Google Drive batch import | ❌ | ✅ | ✅ | ✅ |
| Discord/Slack auto-feedback | ❌ | ✅ | ✅ | ✅ |
| Engagement dashboard / warmup recording | ❌ | ✅ | ✅ | ✅ |

¹ A "post" = **1 across all platforms**. Cross-posting one video to
IG + TikTok + YouTube + Facebook is ONE post toward the daily limit
(counts `ScheduledPost` rows created today, not `PostTarget` rows).
Facebook (added via Post-for-Me) has no separate tier row — it inherits
the same posts/day cap as every other platform.

## Gating method by feature
| Feature | Route(s) | Gate |
|---|---|---|
| Inspiration page + scraper/search/trending/niches | `/api/inspiration/*` (except ask) | `requireProUser()` → PRO\|MAX\|ADMIN\|trial |
| **Research agent (AI Ask)** | `/api/inspiration/ask` (+ `[id]`) | **`requireMaxUser()` → MAX\|ADMIN\|trial only** |
| Campaign create | `canCreateCampaign()` | per-plan campaign cap (1/3/10), counts only **non-archived** campaigns |
| Post create | `canCreatePost()` | per-plan posts/day cap (3/10/40), counted per video |
| View refreshes | `lib/refresh-cap.ts` | per-plan refresh cap (1/3/5) |
| Auto-warmup | warmup routes/worker | per-plan warmup cap (0/10/25) |
| **Google Drive batch import** | `/api/videos/from-drive-batch`, `/api/videos/from-drive-folder`, `/api/drive/folders`, `/api/oauth/google-drive`, `POST /api/campaigns/[id]/drive-watch` | **`requireProUser()`** (hardened — these were session-only before; the UI greyed the Drive section but the API was a Free-user bypass) |
| Single Drive URL (per-post source) | `/api/videos/from-drive` | session-only — equivalent to uploading one video; NOT the Pro batch feature |
| Reference video (Inspiration picker) | `/api/posts/[id]/reference-video` (+ `/from-url`) | `requireProUser()` |
| Inspiration page (server) | `app/inspiration/page.tsx` | client-greyed preview for Free; every `/api/inspiration/*` is `requireProUser()`/`requireMaxUser()` (API is the real gate) |

## Downgrade reconcile (soft archive) — forced choose-what-to-keep
When a creator's EFFECTIVE plan drops below their ACTIVE campaign count (a
trial-end downgrade to Free/Pro, or a Stripe downgrade), they have more
campaigns than the new cap allows. Resolution (see `lib/campaign-archive.ts`):
- `getPlanStatus()` returns `needsReconcile: true` when `activeCampaigns >
  planLimit`. The client **`ReconcileGate`** (mounted inside `TrialGate` in
  `AppLayout`) reads this and force-redirects to **`/reconcile`**, blocking the
  rest of the app until resolved (mirrors the trial-decision gate).
- On `/reconcile` the creator picks which campaigns to KEEP (up to the cap);
  `POST /api/campaigns/reconcile` archives the rest (`archivedAt` set,
  `archiveReason = "DOWNGRADE"`). Server-authoritative — can't keep more than
  the cap or archive a foreign id.
- **Archived = soft + reversible**: data preserved (posts/accounts/payments),
  excluded from the active campaign count + every plan gate (`archivedAt: null`
  filter in `canCreateCampaign`/`getCampaignLimit`/`getPlanStatus` + the
  campaigns/dashboard lists), hidden from normal lists, and **cannot accept new
  posts** (the posts / posts-draft / drive-batch routes reject `archivedAt != null`).
- **Re-upgrade auto-restore**: `restoreCampaignsOnUpgrade()` (called from the
  webhook `activatePro` + the `syncPlanFromStripe` heal path, best-effort/non-fatal)
  un-archives DOWNGRADE-archived campaigns newest-first, up to the new headroom.
  MANUAL archives are left alone.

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

## Dashboard-blocks visibility — NOT a plan gate

The 2026-07-17 org/creator toggle for the Roadmap and To-dos/Weekly-goals
blocks on the creator dashboard is a per-org PRESENTATION preference, not a
plan-tier gate — it applies uniformly across FREE/PRO/MAX and does not
consume or check any plan limit. Full detail (fields, resolution order,
owner-only AuthZ): `docs/maps/onboarding-gating.md` § "Dashboard-blocks
visibility". Source of truth: `lib/creator/dashboard-block-visibility.ts`.

## Coaching (team) accounts — NOT a plan tier
Brand/community TEAM invites (`/api/brand/team`, `/api/community/team`) can
auto-provision a **coaching account** (`User.isCoachingAccount`, see
`lib/team/provision.ts`): FREE plan, **no trial** (`trialEndsAt: null`), so
`needsTrialDecision()` can never gate them and no tier is consumed. Coaching is
an org-side role authorized by the `BrandTeamMember` row — never gate team
features on the coach's own plan. An existing creator who also coaches keeps
their own plan/trial untouched.

## Inspiration Creators v2 — External Service Keys
The Inspiration feature (Pro-gated above) depends on these env vars. None are
hard requirements — each step degrades gracefully when its key is absent:

| Env var | Powers | If missing |
|---------|--------|-----------|
| `GROQ_API_KEY` | Trend-video transcription (Groq `whisper-large-v3-turbo`, URL mode) | Enrichment skips transcription — caption-only enrichment |
| `OPENAI_API_KEY` | Embeddings (`text-embedding-3-small`) + Ask RAG chat (`gpt-4o-mini` Responses API, optional `web_search` on generative tier) | Enrichment skips embeddings; `/api/inspiration/search` + `/ask` return 503 / Ask jobs fail |
| `CLAUDE_CODE_OAUTH_TOKEN` | Portfolio generation (`worker/portfolio.ts` Claude CLI) — **not** used by Inspiration Ask after 2026-07-27 | Portfolio jobs fail; Ask is unaffected |

Format classification is a pure keyword heuristic (`lib/inspiration/classify.ts`)
— no API key, no cost. `ANTHROPIC_API_KEY` is no longer used by Inspiration.
