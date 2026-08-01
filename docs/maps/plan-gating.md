# Feature Plan Gating — Lite vs Pro vs Max (+ the Free / Ultra / Admin non-products)

> **Tiers SOLD (owner, 2026-07-31): LITE / PRO / MAX. There is no $0 tier on
> sale.** FREE still appears throughout this document because it is a real
> INTERNAL state — spec Q17: a "computed terminal state (lapsed trial /
> coaching / Stripe lapse), **NOT a purchasable tier**" — and every limit lookup
> must still resolve for it. It must never appear on a pricing surface.
> `SOLD_TIERS` / `SoldTier` (lib/pricing-display.ts) make that a compile error.
> ADMIN is operator-granted and ULTRA is a DB tombstone; neither is sold either.
>
> Prices: **Lite $49/mo ($490/yr) · Pro $129/mo ($1,290/yr) · Max $349/mo
> ($3,490/yr)**. Annual is **2 months free** (pay 10, get 12) — a RULE, applied
> uniformly by `annualise()` in lib/pricing-display.ts, not three literals.
> No existing user is migrated or re-billed; retired Stripe price ids keep
> resolving to their original tier via `STRIPE_PRICE_LEGACY_*`.

**Source of truth for limits: `lib/plan-features.ts` (`PLAN_LIMITS`, lower-case
keys) — this is CANONICAL.** `lib/plan.ts` RE-EXPORTS those exact numbers under
upper-case plan keys (adding only ADMIN=unlimited); it never redefines them, so
the marketed and enforced limits can't drift. A test
(`lib/__tests__/plan-limits-agree.test.ts`) pins that the two modules agree.

**The `Plan` union is written down ONCE, in `lib/plan-tiers.ts`.** `lib/plan.ts`,
`lib/plan-features.ts`, `lib/creator/onboarding-roadmap-shared.ts` and
`lib/stripe.ts` all alias it. It asserts equivalence with Prisma's generated
`Plan` in BOTH directions at compile time, so adding a value to `enum Plan` in
`schema.prisma` fails the build in one file that names the missing tier. Before
this, four hand-maintained copies existed and one (`lib/stripe.ts`) had already
silently drifted — it was missing `LITE`.
The canonical numbers are exactly what's MARKETED on the landing pricing cards
(`app/page.tsx`), the post-trial decision page (`app/pricing/decide`), and the
competitor table — we deliver precisely what the pricing page promises. Display
prices: `lib/pricing-display.ts` (`PRICING`) — display only; the real charge
comes from the Stripe price IDs in `lib/stripe.ts`.

## Tier matrix
Verified line-by-line against `lib/plan-features.ts` on 2026-07-30. The previous
version of this table was wrong in four places (FREE refreshes, no ULTRA column,
ULTRA warmups, the refresh bypass) — all four are corrected here.

| Capability | FREE (internal) | LITE ⚠️ ($49/mo) | PRO ($129/mo) | MAX ($349/mo) | ULTRA | ADMIN |
|---|---|---|---|---|---|---|
| Campaigns | 1 | 1 | 3 | 10 | 25 | unlimited |
| Posts / day¹ | 3 | 3 | 10 | 40 | 100 | unlimited |
| View refreshes / day | **0** | **0** | 3 | 5 | 25 | unlimited |
| Auto-warmups / day | 0 | 0 | 10 | 25 | **0**² | unlimited |
| Inspiration page | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ |
| Research agent (Inspiration "AI Ask") | ❌ | ❌ | ❌ | ✅ | ✅ | ✅ |
| Inspiration scraper / search / trending | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ |
| Google Drive batch import | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ |
| Discord/Slack auto-feedback | ❌ | ❌ | ❌³ | ✅ | ✅ | ✅ |
| Engagement dashboard / warmup recording | ❌ | ❌ | ✅ | ✅ | ✅ | ✅ |
| AI Video Feedback (Sapient) | ❌ | ❌ | ❌ | ✅ | ✅ | ✅ |
| Editing marketplace (`EditRequest`) | ❌ | ❌ | ✅ | ✅ | ✅ | ❌ |
| Credit-metered (Hyper Credits) | ❌ | **❌**⁴ | ✅ 100/mo | ✅ 500/mo | ❌⁵ | ❌ |
| Scheduled posts auto-publish? | auto | **auto**⁶ | handoff | handoff | handoff | auto |

⚠️ **LITE's four numeric caps are STILL PROVISIONAL** — a fail-closed floor, not
an owner decision. See `LITE_LIMITS_ARE_PROVISIONAL` in `lib/plan-features.ts`.
The owner set LITE's **price** on 2026-07-31 but not its **caps**, and spec Q8
only says LITE "keeps posting via Post-for-Me under the existing plan limits" —
i.e. it points at this table rather than supplying numbers.
**Consequence, and it is a live product question:** LITE's marketed capability
row below is identical to FREE's, and it now costs $49/mo. Raising it is an
owner decision, not a cleanup.

Also: **`LITE` is not yet in the production database's `Plan` enum** (verified
read-only against `pg_enum`, 2026-07-30) — it exists in `schema.prisma` and in
`prisma/migrations/20260730000000_hyper_credits/migration.sql`
(`ALTER TYPE "Plan" ADD VALUE IF NOT EXISTS 'LITE' BEFORE 'PRO'`) on the
unmerged V2 branch only. **Nothing can be assigned to LITE until that migration
deploys** — including a Stripe webhook resolving a LITE price id, which would
throw at the database. Ship the migration before creating the LITE prices in
Stripe.

² ULTRA's `warmupsPerDay` is **0 on purpose**, not "unlimited": the automated
warmup bot is DISABLED for ULTRA because a human VA warms manually
(`isBotWarmupAllowed`, `lib/posts/warmup-gate.ts`). This is an ULTRA
RESTRICTION, not an entitlement — do not "fold" it into MAX.

³ Discord/Slack auto-feedback is `isMaxTierPlan` (MAX+), not Pro.

⁴ LITE is **outside** the credit system entirely (spec Q8) — its 0 is not a
zero balance. `isCreditMeteredPlan("LITE")` is false and
`monthlyCreditAllotment("LITE")` returns `null`, never `0`.

⁵ ULTRA is deliberately unmetered pending an owner decision — see
`lib/credits/plans.ts`.

⁶ Spec Q4: the Sheet replaces auto-posting for PRO/MAX; LITE keeps
Post-for-Me. The tier predicate is `publishRoutingForPlan`
(`lib/plan/publish-routing.ts`) — **currently INERT**, nothing consumes it yet.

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
| Campaign create | `canCreateCampaign()` | per-plan campaign cap (free/lite 1, pro 3, max 10, ultra 25), counts only **non-archived** campaigns |
| Post create | `canCreatePost()` | per-plan posts/day cap (free/lite 3, pro 10, max 40, ultra 100), counted per video |
| View refreshes | `app/api/dashboard`, `app/api/campaigns/[id]/refresh-views`, `lib/refresh-cap.ts` | per-plan refresh cap (free/lite **0**, pro 3, max 5). **The bypass is `User.adminRole === "ADMIN"`, NOT `plan === "ADMIN"`** — the old plan-shaped check silently never fired (`lib/refresh-cap.ts:48-58`). Both refresh entry points hardcode a `MAX\|ULTRA / PRO / else-0` ladder, so **every tier outside that ladder — including LITE — lands on 0.** |
| Auto-warmup | warmup routes/worker | per-plan warmup cap (free/lite 0, pro 10, max 25, **ultra 0**) |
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
  force-redirected by `TrialGate` to **`/pricing/decide`**, which offers THREE
  cards (the three sold tiers) plus a text DECLINE link:
  - **Keep Max** → `POST /api/pricing/decision/max` → Stripe checkout (Max).
  - **Continue with Pro** → `POST /api/pricing/decision/pro` → checkout (Pro).
  - **Continue with Lite** → `POST /api/pricing/decision/lite` → checkout (Lite).
  - **Decline** ("No thanks — I don't want a plan right now") →
    `POST /api/pricing/decision/free` → `plan=FREE`, `trialDecisionMade=true`,
    auto-warmup disabled, any Stripe sub cancelled.
    ⚠️ The `/free` route is **not** a product any more, it is the DECLINE path.
    It stays because FREE is the internal no-subscription state and because
    `TrialGate` blocks the entire app until a decision is recorded — deleting it
    would trap a user who does not want to pay. It must never be re-pointed at
    LITE ("auto-enrol the decliner"): the owner's decision is that nobody is
    auto-charged.
- The webhook + `syncPlanFromStripe()` set `plan` to LITE, PRO **or** MAX based
  on the subscription's price id via `planForPriceId()` (lib/stripe.ts), which
  returns `SellablePlan | null`. **PRO and MAX are matched BEFORE LITE** so a
  duplicated/mis-pasted price id resolves to the higher tier rather than
  silently demoting a paying subscriber.

## How to Gate
- **PRO+MAX (paid):** API `requireProUser()`, page `redirectIfNotPro()`.
  Tier set: `PRO_TIER_PLANS` = **PRO, MAX, ADMIN** (ULTRA was removed with the
  tier — the doc previously still listed it). **LITE and FREE are NOT in it** —
  LITE is denied every Pro feature.
  ⚠️ **This is why every Pro-gated row is `lite: false` in `PLAN_FEATURES`.**
  LITE is a PAID tier that `requireProUser()` refuses, which is unusual and
  deliberate (spec Q8 keeps LITE on the old Post-for-Me quota path). If LITE is
  ever meant to get Drive batch import or the inspiration scraper, the change is
  **add LITE to `PRO_TIER_PLANS`** — an entitlement decision — and only then
  flip the marketing columns. Flipping the columns alone advertises routes the
  server 403s.
- **MAX-only:** API `requireMaxUser()`, page `redirectIfNotMax()`.
  Tier set: `MAX_TIER_PLANS` = **MAX, ADMIN**.
- **Limit-based:** read `PLAN_LIMITS[plan]` and use `lib/plan.ts` helpers.
- ⚠️ **Never hand-roll the tier list.** Use `isProTierPlan` / `isMaxTierPlan`.
  Two client components still hand-roll it and therefore classify LITE by
  accident — `components/layout/Sidebar.tsx:409` (`hasProAccess`) and
  `components/settings/CreatorSettingsSections.tsx:665,691`. Both currently
  fail CLOSED for LITE (no Pro nav, no Manage-billing button), which matches
  the server gate for nav but is a **billing-access defect** for a paid tier.
  Not fixed here — needs the owner's answer on whether LITE is Stripe-billed.
- ⚠️ **Always pass the EFFECTIVE plan**, never `User.plan`. 135 of production's
  139 MAX rows are trial-created: a lapsed trial still STORES `MAX` while
  resolving to `FREE`. A raw-column plan filter is only safe for ULTRA/ADMIN.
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
