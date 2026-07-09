# Plan: ULTRA managed creator tier (multi-model synthesis)

> **STATUS (2026-07-08): BUILT through Increment 10 and merged to `main`**
> (Inc 5b / PR #713 and the `EditBreak` editor-dashboard-parity work / PR #714
> both merged after the Inc-9 base and are reflected below). This
> original synthesis doc is kept for historical/architecture context. The
> **canonical, current spec** for the managed pipeline is
> `.claude/plan/ultra-workflow-v2.md` (post-meeting refinement — it supersedes
> the workflow/automation sections below). The end-to-end pilot runbook is
> `docs/plans/ultra-pilot-smoke.md`. See the **Shipped reality** section
> immediately below for what actually landed and where the semantics changed.
>
> Originally synthesized from two parallel drafts: **Codex** (backend: data model, cron, auth, edge cases, tests) + **Gemini** (frontend/UX: dashboards, admin, nav, design tokens), each grounded in the real codebase. Backend follows Codex; frontend follows Gemini; synthesis decisions + owner-facing forks are called out inline.

## Shipped reality (Ultra Inc 1-10, verified against `main` @ 824c1a92 / 01cdf9b7, PRs #713/#714)

The pilot was rebuilt from the v2 plan as ten dependency-ordered increments
(plus two mid-sequence follow-ups, 5b and 9b). Merged PRs and final semantics
(each claim verified against the code path, not the plan):

| Inc | What shipped | Merged | Key code |
|-----|--------------|--------|----------|
| 1 | Pure grid+fill scheduler (buildDayGrids + onBrandApproval + stagger/gap/lunch/jitter/capacity) | PR #697 | `lib/va/schedule/` |
| 2 | Foundation migration: `VaProfile`, `Campaign.postIntervalMin`, `VaAssignment.vpnRegion`, `VaWarmupTask`, `ScheduledPost.{vaSentToBrandAt,vaDecidedAt,isLate}` | PR #698 | `prisma/migrations/20260708120000_ultra_inc2_foundation` |
| 3 | Dispatch choke point `dispatchUltraPost` (atomic claim → schedule → publish job → mint PRE/POST tasks → reminders) | PR #699 | `lib/ultra/dispatch.ts`, `schedule-context.ts`, `dispatch-effects.ts` |
| 4 | VA brand-approval queue: `POST /api/va/posts/[id]/brand-decision` (SENT/APPROVED/NEEDS_CHANGES) + `VaBrandApprovalCard` + `/va/approvals` | PR #700 | `lib/va/brand-decision.ts`, `lib/va/approval-queue.ts` |
| 5 | Admin VA-profile shift editor + capacity/phase guard + read-only VA hours card | PR #701 | `app/api/admin/ultra/va-profile`, `lib/ultra/va-capacity.ts` |
| 5b | Scheduler cap-starvation split (VA-global stagger pool vs per-campaign grid occupancy) + CREATE-time snap-to-grid for Ultra posts (409 on exhausted horizon, else fall back to requested time) + LATE rollover (`isLate` EXCLUDED from the next day's deficit) + admin backlog alert (≥3 unfilmed LATE rows/creator) | PR #713 | `lib/ultra/snap-schedule.ts`, `lib/ultra/late-rollover.ts`, `lib/ultra/schedule-context.ts`, `lib/ultra/script-drop.ts` |
| 6 | VA posting runsheet `/va/today` (List↔Agenda) + atomic claim/complete + worker MISSED sweep | PR #702 | `lib/va/runsheet.ts`, `lib/va/warmup-missed-sweep.ts` |
| 6b | Editor pool queue: `EditTask` + Uber-accept + stale nudges + revision note | PR #704 | `lib/editor/pool.ts`, `pool-mint.ts`, `pool-queue.ts` |
| 7 | Token-guarded ICS feed `GET /api/va/calendar/[token]` (HMAC over `NEXTAUTH_SECRET`) + Add-to-Google-Calendar card | PR #703 | `lib/va/calendar.ts`, `lib/va/calendar-token.ts` |
| 8 | Drive READY import linkage: RUGC code match-first, unmatched-hold (fail-closed), `readyFolderId` write path, `@@unique([userId,driveFileId])` + P2002 | PR #711 | `lib/drive/ready-import.ts`, `ready-attach.ts`, `ready-import-hold.ts` |
| 9 | Admin "Today's operations" panel + Stripe legacy-sub cancel-on-approve + VA-invite hardening (hashed tokens, relocated accept surface) + Drive folder config | PR #712 | `app/api/admin/ultra/operations`, `lib/ultra/cancel-legacy-subscription.ts`, `lib/va/invite-token.ts` |
| 9b | Editor pause/resume breaks (`EditBreak`, at-most-one-open-per-post) + per-post net edit time (`ScheduledPost.editNetMs`/`editBreakCount`), editor-dashboard parity | PR #714 | `lib/editor/breaks.ts`, `app/api/editor/videos/[id]/route.ts`, `prisma/schema.prisma` model `EditBreak` |
| 10 | Docs sweep + pilot smoke runbook (this pass) | (this branch) | `docs/plans/ultra-pilot-smoke.md` |

**Late design changes since the original synthesis (all verified in code):**
- **Warmup granularity = PER POST** (resolves the ⚠ on the "VA warmup granularity" line below). One contiguous block per post: PRE `[T−10, T]` + POST `[T, T+5]`, minted as two `VaWarmupTask` rows keyed `@@unique([scheduledPostId, kind])`. <!-- prisma VaWarmupTask kind PRE|POST; lib/ultra/dispatch.ts mintWarmupTasks -->
- **VA brand approval is the ONE gate** (creator QC cut): all Ultra content is brand-campaign content, so the VA approves on the brand's behalf. Approval routes through `handleApprovalDecision(APPROVED)` → `dispatchUltraPost`. <!-- app/api/va/posts/[id]/brand-decision/route.ts -->
- **RUGC linkage code is DERIVED, not stored**: `RUGC-` + first 6 chars of the `ScheduledPost` cuid, uppercased (`lib/editor/pool.ts` `rugcCode`); the editor names the READY export file with it; import matches code-first, fail-closed on no/ambiguous match. <!-- lib/drive/ready-import.ts RUGC_FILENAME_RE = /^RUGC[-_ ]?([A-Za-z0-9]{6})(?![A-Za-z0-9])/i -->
- **videoId-keyed attach whitelist + OR-form CAS** (Inc 8): the READY import attaches only to a videoless row whose (status, phase) is in the attachable set, as ONE `updateMany` OR-guard, so benign accept/submit races don't false-hold. <!-- lib/drive/ready-attach.ts ATTACHABLE_PHASE_STATES -->
- **WAITLISTED applications are decidable** (Inc 9): approve/reject claim from BOTH `PENDING` and `WAITLISTED` (qualified applicants are created directly at `WAITLISTED`); waitlist claims from `PENDING` only. Approve cancels the legacy PRO/MAX Stripe sub outside the DB tx (fail-open: approval stands, admin alert on cancel failure). <!-- app/api/admin/ultra/applications/[id]/route.ts claimableStatuses -->
- **Token-hash invites** (Inc 9): raw invite tokens are never stored; `VaInvite.tokenHash` = SHA-256 of the emailed token, and the accept surface moved OFF the `/api/va/*` blanket to `/va-invite/[token]` + `/api/ultra/va-invites/*` (middleware-exempted). <!-- middleware.ts isVaInviteAcceptSurface -->

**Shipped since the Inc-9 base (verified against the merged code, PRs #713/#714):**
- **LATE rollover + deficit exclusion (Inc 5b):** an unfilmed Ultra script row (`videoId=null`, `status=SCHEDULED`) whose scheduled film day has ended in the assigned VA's timezone is batch-flipped `isLate=true` by `runUltraLateRollover`; the script-drop deficit count then EXCLUDES `isLate=true` rows so a stale row never steals a slot from the next day's `dailyVideos`. A per-creator admin backlog alert fires at `LATE_BACKLOG_ALERT_THRESHOLD = 3` unfilmed LATE rows. <!-- lib/ultra/late-rollover.ts:35 LATE_BACKLOG_ALERT_THRESHOLD; lib/ultra/script-drop.ts:197 droppedTodayCountWhere isLate:false -->
- **Cap-starvation split (Inc 5b):** `loadUltraScheduleContext`/`loadUltraSnapContext` build the grid from two DISTINCT pools: `campaigns: CampaignSlot[]` (the VA-global roster of active brand campaigns, used to build each campaign's own day grid) vs `placedTimesUtc` (the VA-global set of already-placed post times across ALL the VA's creators, used only for the 15-min stagger check). One campaign's occupancy no longer starves another campaign sharing the same VA. <!-- lib/ultra/schedule-context.ts:269 "campaignOccupied vs vaGlobalScheduled split is Inc 5b" -->
- **CREATE-time snap-to-grid (Inc 5b):** when an ULTRA creator (or admin) creates a post directly into a VA-managed brand campaign (`isVaGridManaged`), the requested time is snapped FORWARD to the first free qualifying VA-grid slot at/after `max(now, requestedAt)`. A `NoQualifyingSlotError` (grid horizon exhausted) surfaces as a 409; any other failure (missing VA/profile) falls back to the raw requested time so post creation is never blocked. Wired into `POST /api/posts` and the Drive batch-import route. <!-- lib/ultra/snap-schedule.ts:46 isVaGridManaged, :88 snapUltraScheduledAt, :111 409-on-NoQualifyingSlotError; app/api/posts/route.ts:275-276; app/api/videos/from-drive-batch/route.ts:331-332 -->
- **Editor pause/resume breaks + net edit time (`EditBreak`, Inc 9b):** a durable `EditBreak` row (at most one OPEN break per post, DB-enforced by a partial unique index) tracks Pause/Resume while a task is `IN_PROGRESS`; net editing time for a session = `(finish − start) − Σ closed breaks in that session`, accumulated into `ScheduledPost.editNetMs`/`editBreakCount` at FINISH. A break does NOT add an `editorState` value and never touches the footage state machine; a paused post stays in the `EDITING` creative phase. `POST /api/editor/videos/[id]` handles `{action:"PAUSE"|"RESUME"}` via `planBreakTransition` (double-Pause/double-Resume are idempotent no-ops; PAUSE/RESUME off an `IN_PROGRESS` row is a 409). <!-- lib/editor/breaks.ts (whole file); prisma/schema.prisma:4000 model EditBreak; app/api/editor/videos/[id]/route.ts:96-112 planBreakTransition guard -->

---

## Context

A new **ULTRA** tier above MAX — a *managed, done-for-you* service. The creator mostly just reads the daily scripts they need to film; Ripple runs the rest: it drops daily scripts (real transcript + caption of a top brand-inspiration video, attached as reference) into the planner + emails them, external editors edit via Google Drive, Ripple posts on the assigned **VA**'s timezone-aware schedule, and a human **VA** (own Ripple account) warms the account before/after each post (the automated warmup bot is disabled for Ultra). Admin groups creators under brands and assigns creators↔VAs. Ultra is **apply → admin-approved** (capacity-constrained), never on public self-serve checkout. Do **not** change FREE/PRO/MAX.

## Locked owner decisions
1. Warmup = **human VA only**; automated bot disabled for Ultra.
2. Scripts = **real transcript/caption** of the brand's top inspiration videos + that video as reference (no AI).
3. Posts spread **evenly across the VA's timezone-aware working hours**.
4. **Two Drive folders** — Ripple watches the "ready" one; editors never touch Ripple.
5. Creator **email-invites the VA** (magic link) **+ admin can assign**.
6. **Hard cap of 3 creators per VA.**
7. Reuse existing **Brand accounts + `BrandMembership`**; auto-suggest grouping by campaign-name match + manual.
8. Ultra availability = **apply/waitlist**.

## Cross-cutting design decisions (⚠ = needs your sign-off)
- **⚠ VA = a dedicated account.** `AccountRole` is single-valued, so a VA account cannot also be a creator/brand (Codex risk #5). Recommended: VA is its own login (simplest; avoids middleware/JWT ambiguity). Confirm.
- **⚠ Apply flow: in-app vs Calendly.** The landing + `/pricing/decide` "Apply for Ultra" bands currently bounce to `NEXT_PUBLIC_CALENDLY_URL`. Gemini recommends an **in-app apply page** for authenticated creators (`/dashboard/ultra`) writing `UltraApplication`; keep Calendly for anonymous landing visitors. Recommended: in-app for authed, Calendly fallback for anon.
- **⚠ Script-drop provenance (fixes the top risk).** `ScheduledPost` has no Ultra marker today, so "count rows created today" would collide with manually-created rows (Codex risk #1; Gemini independently proposed a marker). **Synthesis: add `ScheduledPost.ultraScriptDroppedAt DateTime?`** — the deficit counts only rows with this stamp, and the planner shows a "Script to film" chip on them. This is the single most important correctness fix.
- **✅ VA warmup granularity, DECIDED: per post** (was ⚠; owner-decided 2026-07-07, shipped Inc 2/3). One contiguous block per post: PRE `[T−10, T]` (VPN + Chrome-profile login + ~5-min scroll) + POST `[T, T+5]` (engage right after go-live), minted as two `VaWarmupTask` rows. The `docs/plans/warmup-va-economics.md` ~5× cost delta is accepted for the pilot; capacity is priced as `Σ dailyVideos × 15 min ≤ usable shift`.
- **⚠ Ultra limits/price.** `PLAN_LIMITS.ULTRA` (postsPerDay/campaigns — a number or unlimited?) and the Stripe price amount are yours to set; only the price-ID env wiring is in scope.

## Data model — one additive migration (Codex)
```prisma
enum Plan { FREE PRO MAX ULTRA ADMIN }            // + ULTRA
enum AccountRole { CREATOR BRAND VA }             // + VA
enum UltraApplicationStatus { PENDING APPROVED REJECTED WAITLISTED }

model User { brandId String? ... }                // creator → assigned brand (SetNull); mirrors BrandMembership grouping

model VaAssignment {                              // VA↔creator; creator has ≤1 VA, VA has ≤3 creators
  id, vaUserId, creatorUserId @unique, assignedAt, assignedByAdminId?
  vaTimezone String @default("America/Los_Angeles")
  vaWorkingHours Json?                            // { days:[1..5], start:"09:00", end:"17:00", prePostScrollMin:15 }
  @@index([vaUserId])
}
model VaInvite { id, token @unique, vaEmail, creatorUserId, expiresAt, acceptedAt? }
model UltraApplication { id, userId @unique, status, appliedAt, reviewedAt?, reviewedByAdminId?, notes? }

model ScheduledPost { ultraScriptDroppedAt DateTime? ... }   // SYNTHESIS: provenance marker
model DriveWatchFolder { rawFolderId? rawFolderName? readyFolderId? readyFolderName? ... } // two-folder; ULTRA watches readyFolderId ?? folderId
```

## Phase 0 — tier + roles + migration (foundation)
**Backend (Codex):** add `ULTRA` to `enum Plan` + `AccountRole.VA` + the models above (one migration). Wire every enumeration/gate site the `satisfies Record<Plan>` will force: `lib/plan.ts` (`PLAN_LIMITS.ULTRA` = MAX limits but `warmupsPerDay: 0`, postsPerDay/campaigns owner-set; `effectivePlan` returns ULTRA as-is; `requireProUser`/`requireMaxUser` allowlists include ULTRA), `lib/plan-features.ts`, `lib/pricing-display.ts`, `lib/stripe.ts` (`STRIPE_ULTRA_PRICE_ID` in `planForPriceId` for webhook/reconcile **only** — `app/api/stripe/checkout` keeps rejecting self-serve ULTRA), `lib/stripe/reconcile.ts`, `app/api/stripe/webhook`, `app/api/admin/route.ts`, `lib/campaign-archive.ts`, `lib/sapient/access.ts`, `app/api/accounts/[id]/auto-warmup`, `worker/index.ts`. Update the plan/gate tests. **Frontend (Gemini):** add ULTRA to `Sidebar.tsx` `hasProAccess` so Ultra creators keep every Pro/Max nav item.

## Phase 1 — admin brand management + creator↔VA assignment
**Backend (Codex):** admin routes (`requireAdmin`): `POST/DELETE /api/admin/ultra/va-assignments` (Serializable tx, assert VA role + creator is ULTRA, enforce the **3-cap** before upsert on `creatorUserId @unique`); `PATCH /api/admin/ultra/creators/[id]/brand` (set `User.brandId` + upsert `BrandMembership` in one tx); `GET /api/admin/ultra/brand-suggestions?creatorId` (rank BRAND orgs by campaign-name↔brandName token overlap — **no auto-write**, admin confirms). **Frontend (Gemini):** new admin tab — add slug to `lib/admin/admin-tabs.ts` `ADMIN_TABS`, an `AdminNavItem` in `AdminNav.tsx` (`Building2` icon), and `AdminManagedTab.tsx` wired into `app/admin/page.tsx`'s switch. Three panels (reuse `AdminSectionHeader` + `AdminPrimitives` + the `AdminManageTab` grid pattern): Brands + rosters, assign-brand-to-inspiration-creator, assign creators↔VAs (two-column, "2 of 3 slots used"). Campaign-name auto-suggest = dismissible chips (`surface-secondary` strip) above the manual selector.

## Phase 2 — VA auth + invite + dashboard
**Backend (Codex):** `lib/va-auth.ts` `requireVaSession()` (re-read DB user, require `role=VA`, load `VaAssignment` → `{vaUserId, creatorIds, assignments}`); load VA role in `lib/auth.ts` JWT/session callback; `middleware.ts` protects `/va` + `/api/va`. Invite: `POST /api/va/invites` (creator, assert ULTRA, `VaInvite` + magic-link `enqueueEmail` keyed `va-invite:${id}`); accept `POST /api/va/invites/[token]/accept` (Serializable: token valid + unexpired + `session.email === invite.vaEmail` + creator still ULTRA + **3-cap**; create `VaAssignment`; guarded `updateMany({acceptedAt:null})`). `GET /api/va/dashboard` + `/api/va/settings` (timezone + hours), scoped to `creatorIds`. **Frontend (Gemini):** `app/va/layout.tsx` (clone `app/brand/layout.tsx` guard, admit `role==='VA'`), `app/va/dashboard/page.tsx` (clone the brand dashboard header/refresh/`DashboardSkeleton`), `components/va/{VaCreatorSection,VaBrandGroup,VaScheduleRow,VaSettingsCard}.tsx`. Each schedule row shows **WARMUP** (`scheduledAt − prePostScrollMin`) + **POSTING** (`scheduledAt`) times, grouped creator→brand, status via the existing creative-phase / `PENDING_APPROVAL` pills. Invite UX clones `app/brand/team/page.tsx` + reuses `lib/team/provision.ts` (auto-provisions the VA account, sets `AccountRole=VA`) + the `app/invites/[token]/page.tsx` accept shell (add a VA branch).

## Phase 3 — automation engine
**(a) Daily script-drop cron (Codex):** `worker/ultra-script-drop.ts` under `safeWithCronLock("ultra-script-drop", …)` (clone the `trial-end-alerts`/`roadmap-reminder` registration in `worker/index.ts`). For each active ULTRA campaign (`dailyVideos>0`): `deficit = dailyVideos − (ScheduledPost count today WHERE ultraScriptDroppedAt set)`; `rankBrandInspirationVideos` (campaign `InspirationSource` → `PublicCreator.videos`, ranked by `trendScore` from `lib/inspiration/trends.ts`, excluding today's already-used + empty-transcript-and-caption); create videoless `ScheduledPost` rows (`description=caption`, `script=transcript ?? caption`, `ultraScriptDroppedAt=now`, `creativePhase="NOT_STARTED"`) + attach reference via `linkReferenceVideo` (note: it only links metadata — the transcript/caption is copied into the row explicitly); one day-keyed email `ultra-script-drop:${creatorId}:${campaignId}:${yyyyMMdd}`. Fallback chain: campaign sources → admin-configured brand source → no-op + admin notification (there is **no `Campaign.nicheId`** — "niche fallback" means brand/default source). **(b) Bot-warmup disable + VA notify (Codex):** `isBotWarmupAllowed(user) = effectivePlanForWarmups(user) !== "ULTRA"` enforced in `app/api/posts/route.ts`, `lib/posts/warmup-gate.ts`, `worker/index.ts`, and `PATCH /api/accounts/[id]/auto-warmup` (403 on enable for ULTRA — even if `ConnectedAccount.autoWarmup=true`). VA reminder = a **delayed BullMQ job** (`lib/queue.ts` `enqueueVaWarmupReminder(postId, scheduledAt−leadMin)`, jobId `ultra-va-warmup-pre:${postId}`) → `createNotification` to the assigned VA + `enqueueEmail`; plus a post-publish `ultra-va-warmup-post:${postId}`. **(c) Drive VA-schedule (Codex):** for ULTRA, `processDriveWatchFolder` watches `readyFolderId` (raw folder is metadata only, never imported) and schedules via a new `getNextScheduleTimeForVA({workingHours, timezone, dailyVideos})` in `lib/drive/schedule-time.ts` (real TZ math: `wallTimeToUtc` per working day, even interval spacing, skip past/conflicting slots) — non-ULTRA keeps the existing `getNextScheduleTime`. **Frontend (Gemini):** planner "Script to film" provenance chip on `ultraScriptDroppedAt` rows (clone the "Filled from Drive" marker in `PostPlannerTable.tsx`), the Ultra-accent (`#4f46e5`) left border, and a one-time fade-in highlight (existing spring tokens) — same grid template, no layout shift.

## Phase 4 — apply/waitlist
**Backend (Codex):** `POST /api/ultra/apply` (auth required; upsert `UltraApplication` per `userId @unique`; "received" email); admin `GET/PATCH /api/admin/ultra/applications[/id]` (approve → tx sets `status=APPROVED` + `User.plan=ULTRA` + `trialDecisionMade=true` + status email; reject/waitlist → status + email). Capacity = Σ over VAs of `3 − VaAssignment.count`; waitlist ordered by `appliedAt ASC`; no auto-promotion initially (admin sees a "capacity available" count). Reject application if user is BRAND/VA (Ultra is creator-only). **Frontend (Gemini):** `app/dashboard/ultra/page.tsx` apply + status hub (clone the `app/invites/[token]/page.tsx` state-branch cards: NONE→apply CTA, PENDING→amber `Clock`, APPROVED→green `CheckCircle2` transitions into VA-management, REJECTED→mailto), `components/ultra/{UltraApplyCard,UltraStatusCard,VaInviteCard,AssignedVaCard}.tsx`, plus the sidebar "Apply for Ultra" promo card (clone the Sidebar upgrade-CTA blocks).

## Cross-cutting UI + routing (Gemini)
- **Sidebar** (`components/layout/Sidebar.tsx`): add `vaNavigation` + a `role==='VA'` branch in `navSections`; Ultra creators keep `creatorNavigation` (with ULTRA in `hasProAccess`) + the Ultra promo/status card. (`BrandSidebar.tsx` is legacy/unused — don't touch; `AppLayout` renders `Sidebar` for all authed users.)
- **Middleware** (`middleware.ts`): a VA route branch (protect `/va` + `/api/va`, bounce non-VA), and reciprocal redirects (VA hitting creator/brand routes → `/va/dashboard`); keep impersonation exemptions.
- **Design tokens:** every new surface uses `GlassCard`, `text-themed*`, `glass-input`, `Button`, shared spring transitions, and the creative-phase/pending-approval pills so VA status language matches the creator's planner. Ultra accent = indigo `#4f46e5` / `--color-primary` (matches the shipped Ultra bands).

## Consolidated edge cases
No VA assigned → planner rows still drop, but no VA warmup + "awaiting VA" state. No brand inspiration sources → brand/default fallback, else no-op + admin notice. Reference video with no transcript → caption only; skip if both empty. Deficit already met → no-op. VA removed mid-stream → future posts revert to creator schedule, warmup job exits without notifying. Ready-folder file with no matching planned row → new scheduled post on VA schedule; raw-folder files never imported. VA at cap / invite expired/accepted/wrong-email → 409/410/403. One-account-per-user claim unchanged (VA never connects socials). Bot-warmup disable is **ULTRA-only** (gate on `effectivePlan==="ULTRA"`).

## Risk ranking (Codex) + mitigations
1. **Script-drop provenance/idempotency** → mitigated by the new `ultraScriptDroppedAt` marker (deficit counts only dropped rows) + `withCronLock` + day-keyed email.
2. **VA timezone scheduling** (even spacing, DST, one VA × 3 creators) → dedicated unit tests for `getNextScheduleTimeForVA`.
3. **Drive two-folder** (never import from raw) → explicit `readyFolderId` watch + tests.
4. **Brand inspiration semantics** (admin-selected, don't change FREE/PRO/MAX) → scope brand-source selection to ULTRA paths only.
5. **Single `AccountRole`** → VA = dedicated account (the ⚠ decision above).

## Verification / test strategy
- **Phase 0:** `tsc` (the `satisfies Record<Plan>` forces every site); plan/gate tests; a test user set to ULTRA gets ULTRA limits; ULTRA Stripe price resolves in webhook/reconcile but public checkout rejects.
- **Phase 1:** admin approve/reject/waitlist transitions; VA 3-cap under concurrent assignment; brand grouping writes both `User.brandId` + `BrandMembership`; suggestion scoring (exact/partial/no-match).
- **Phase 2:** `requireVaSession` scoping; one invite email; accept rejects expired/accepted/wrong-email/non-ULTRA/at-cap; dashboard never returns unassigned creators' posts.
- **Phase 3:** `rankBrandInspirationVideos` + transcript/caption fallback; `getNextScheduleTimeForVA` timezone/DST/even-spacing; cron lock + outbox key prevent duplicate drops/emails; ULTRA never queues bot warmup even with `autoWarmup=true`; ULTRA drive imports the ready folder only; FREE/PRO/MAX scheduling unchanged.
- **Phase 4:** apply upsert (no duplicates); approve sets `plan=ULTRA`; reject/waitlist preserve plan; status emails once.
- Env constraints to plan around: local Prisma client is stale (Vercel build is the real typecheck); vitest is unreliable locally → correct-by-construction + Vercel + Codex review.

## Source drafts
- Codex backend plan — session `019f1ed6-9e78-7253-87a0-d1eab98d581b`.
- Gemini frontend/UX plan — grounded in `Sidebar.tsx`, `app/brand/{layout,dashboard,team}`, `app/invites/[token]`, `AdminNav`/`admin-tabs`, `PostPlannerTable`.

---

## Audit corrections + Phase-0 exit gate (added 2026-07-01, adversarially verified)

Phase-0 is ~20% done (only the `Plan.ULTRA` + `AccountRole.VA` enum values +
lib/plan wiring exist, uncommitted). The following are CONFIRMED gaps the
original doc under-specified — treat as the Phase-0 checklist:

1. **Schema + migration entirely missing**: `VaAssignment`, `VaInvite`,
   `UltraApplication` (+ status enum), `User.brandId` (SetNull),
   `ScheduledPost.ultraScriptDroppedAt`, DriveWatchFolder raw/ready columns —
   AND no migration exists even for the enum values (a `plan='ULTRA'` write
   would fail at the DB today).
2. **Stripe webhook clobber (CRITICAL)**: app/api/stripe/webhook/route.ts
   unconditionally writes `plan: planForPriceId(priceId)` on subscription
   events — an Ultra user with a legacy MAX/PRO sub gets downgraded on the
   next renewal. Fix: (a) checkout treats ULTRA like ADMIN (reject self-serve),
   (b) webhook preserves ULTRA when the price doesn't map to ULTRA, (c) the
   approve flow cancels/parks the legacy sub or uses ADMIN_OVERRIDE sentinel.
3. **Sidebar allowlist**: Sidebar.tsx `hasProAccess` (PRO||MAX||ADMIN||trial)
   omits ULTRA → nav hides /inspiration + /tools while server gates admit
   (the exact documented MAX regression, again).
4. **Warmup trial-ordering**: `effectivePlanForWarmups` (worker) and the
   auto-warmup route check `trialEndsAt > now` BEFORE plan — an in-trial Ultra
   user resolves to MAX (25 warmups/day) and the bot warms an account a human
   VA is also warming. Check `plan === "ULTRA" || "ADMIN"` BEFORE the trial
   branch in both places.
5. **Admin grant + Sapient**: admin PATCH plan zod enum lacks "ULTRA" (can't
   even create a test Ultra user); lib/sapient/access.ts `plan !== "MAX"`
   403s Ultra out of Video Feedback.
6. **Stripe price wiring 0%**: STRIPE_ULTRA_PRICE_ID env + PLANS entry +
   planForPriceId branch + lib/stripe.ts's own duplicate `Plan` type (line
   ~52 still lacks ULTRA). Needs env on Vercel AND Railway worker. If Ultra
   bills outside Stripe, record that and use the ADMIN_OVERRIDE sentinel.
7. **Verification claim is FALSE**: `satisfies Record<Plan>` only guards
   lib/plan.ts. The real Phase-0 exit gate is a line-by-line grep audit of
   `"MAX"` across lib/app/worker/components + unit tests pinning each gate
   (requireMaxUser admits ULTRA; sapient allows ULTRA; checkout rejects ULTRA;
   webhook preserves ULTRA; effectivePlan ULTRA passthrough incl. the
   expired-trial + needsTrialDecision branch ordering).
8. **Auto-load-trending-formats toggle (owner ask)**: `User.autoLoadTrendingFormats
   Boolean @default(true)` beside the existing preference booleans; surfaced on
   /settings via the existing email-toggle GlassCard pattern + PATCH
   /api/user/profile. Default ON, no backfill needed.
---

## Staff org parity (Cluster D — shipped 2026-07-03)

**Editor and VA are org team roles, not creator-plan gates.**

- **EDITOR** and **VA** are `BrandTeamMember.role` values on **Brand** and **Community** orgs.
  Access is enforced by `lib/editor/auth.ts` (`requireEditor`) and `lib/va/auth.ts`
  (`requireVa`) via team membership + assignment scoping — **never** by
  `User.plan === "ULTRA"`.
- Coaching accounts provisioned for staff (`User.isCoachingAccount`) stay on **FREE**
  with no trial gate; their org role grants `/editor` and `/va` workspace access
  independently of the creator's self-serve tier.
- **Pricing copy must not conflate the two models:**
  - *Ultra managed* = done-for-you service for **creators** (human VA warm-up,
    Ripple-run editing, daily niche scripts).
  - *Org staff seats* = Brand/Community managers invite Editors and VAs to help
    creators inside an org — available regardless of whether a creator is on Free,
    Pro, Max, or Ultra.
- `/pricing/decide` Pro/Max cards call out Ultra-managed services separately and
  note that Editor/VA seats are org features, not creator-plan upsells.
- Do **not** add `requireMaxUser` / `requireProUser` / ULTRA checks to
  `/api/editor/*` or `/api/va/*` routes; middleware already gates by team role.

