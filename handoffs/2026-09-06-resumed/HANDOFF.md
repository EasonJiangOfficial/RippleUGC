# Creator rollout and resumed work — 2026-09-06 PDT

Owner explicitly resumed all app work with a team. Highest priority is Decide for every creator starting 2026-09-07T07:00:00Z (midnight Pacific), not September subscription expiry.

## Current decisions
- Ripple Creators means the platform-wide creator cohort, not a new community/group. Include existing paid legacy and Creator Catalyst creators. Preserve Stripe subscriptions; no automatic cancellation, refunds or charges for enrollment.
- Offer free MAX trial from Decide. Existing active native trials keep their original clock/credits; other enrolled creators get seven days and 30 credits once upon acceptance. New rollout markers are offer, accepted and completed timestamps; real paid plan choice completes the rollout, ordinary legacy Stripe sync/renewal must not.
- Use 10% off the first monthly invoice for Creator Catalyst. Live Stripe coupon `ripple_creator_catalyst_10_first_month_v1` verified valid, duration once, restricted to Lite/Pro/Max products. No public unrestricted promotion code. Production Vercel coupon config added on verified ripple-ugc project; app deployment pending.
- Legacy-to-new paid plan changes must use the existing subscription with proration; clear scheduled cancellation when the user chooses the new plan. No manual subscription mutation executed.
- MAX trial creators receive client/editor Discord chat. A confirmed downgrade to Lite removes that client chat; preserve support and private editor/admin rooms. This supersedes the previous keep-all-chats-on-downgrade instruction.
- Swello: owner provided scheduling and Posts API contracts and requested comparison plus a detailed partner question list. Assessment only; do not infer API-cutover implementation authorization. Both documents conflict about statuses and unknown zero metrics. Remaining blockers include idempotency, exact request lookup, account mappings, Facebook results, jitter/lead, unsupported settings, mutation semantics, incremental changes, terminal failure, and old sheet queue cutover.

## Verified completed
- Main baseline `336cf5b76`: V2 PR1612 and white-screen PR1613 already merged. Do not repeat the obsolete PRERENDER hypothesis or apply the old landing-copy stash.
- Worker build failure repaired via scoped Railway config: deleted Dockerfile.worker was still selected. Both services now use Railpack, pinned existing source main336cf5b76. Scheduler deployment `c2947a0e-4f80-4408-ace6-d7fab990efea` and Inspiration `49ac32fa-0b10-4da7-bd01-e8c4083a249a` SUCCESS. Role-specific runtime readiness observed.
- Normal editor notification tick processed 1 available job for 6 eligible editors; 6 EmailOutbox rows SENT, zero failures. No manual sends or replay. Provider acceptance, not inbox delivery.
- Current main's 148 migration names all present among 356 historical applied rows; no unresolved migration attempts at verification. New rollout migration not applied yet.

## Active code, NOT production yet
Integration: `/private/tmp/ripple-resume-rollout`, branch `fix/creator-trial-rollout` from main336cf5b76. Candidate c28e88162; current main unchanged at last fetch. Root remains the older design branch.
- Trial entitlement, atomic claim, duplicate grant protection and canonical creator routing integrated. Decide stale historical trial date fixed in d92633d1a; regression failed before, 30 Decide tests passed after.
- Billing/cohort integrated including 850537819: explicit paid-plan persistence and trial completion in one transaction; new email/Google signups receive offers without resetting returning users. Agent verification: 239 tests and TypeScript passed.
- Owner correction: PRORATION applies to ALL existing legacy creators. The 10% first-month discount remains Catalyst-only; no broad discount eligibility change was made.
- Discord integrated 8c066389b: trial chat entitlement and validated Lite client-channel removal. Agent verification: 597 tests and TypeScript passed. No live Discord cleanup yet.
- Onboarding integrated 03faa5b4d: every applicable step can be manually completed without action/video checks; boosted UGC/credits step has Book a call with Benson using the existing configured booking URL. Agent verification: 239 tests, TypeScript and opened desktop/mobile screenshots. Owner explicitly prioritized this in the SAME trial pushout.
- Independent review identified the stale trial copy and atomic paid completion gaps; both fixed. Onboarding review and disposable database race proof pending.
- Integrated TypeScript run exited 0; final migration documentation arrived afterward. Parent full test-gate running, not yet a green claim.
- Runbook snapshot refreshed in c28e88162 from production read at 2026-09-07 06:46:29 UTC: 149 local migrations, 148 applied, only creator-trial migration pending; zero unresolved attempts. Focused 9 tests passed.

## Remaining work and blockers
1. Owner priority: PUSH THE TRIAL (including onboarding booking button) FIRST, then work on remaining bugs. Finish exact candidate full test gate and review, push/PR, wait required Vercel check, merge under repository policy; verify production deployment, worker version and rollout migration.
2. Run reviewed creator enrollment dry-run then apply against verified RippleUGC production project. Fixed cutoff and effective time: 2026-09-07T07:00:00Z. Last read counted197 normal creator-enabled seats, but remeasure before applying. No enrollment performed yet.
3. Verify actual Decide/claim/paid-transition flow and Discord grant/downgrade. Do not claim live from unit tests.
4. All earlier saved work remains queued in PREVIOUS-HANDOFF.md and PREVIOUS-REPAIR-PLAN.md: landing phone local commit057ac9394 (only its Decide-width piece integrated), upload consolidation, incomplete original/revision note translation, existing-client-room Editor ACL backfill, billingcpb01/cpb04, staff-sheet uncertainty/reconciliation, OTP headers, draft timezone, monitoring and end-to-end coverage. These are resumed but NOT complete. User's urgent rollout took priority.
5. No destructive warmup migrations, retroactive money reconciliations, manual message backfills, or Swello cutover authorized by a generic handoff.

## Handoff provenance correction
Claude claimed docs/handoff-white-screen9493c0e2b contained missing incident additions. Direct blob comparison proved main and that branch HANDOFF identical (acfab3394...), and that commit deleted209lines. The prior GPT update existed as uncommitted QA HANDOFF plus untracked dated snapshot; copied here as PREVIOUS-* for durable continuity. Do not open that old docs PR expecting it to restore notes.

## Margin calculation used in conversation
Current V2 prices verified as live Stripe objects: Pro149,Max349. Full-use reserve: Pro90credits*.875+1boost*25=103.75; Max190*.875+3boosts*25=241.25. Assumed standard US Stripe2.9%+.30 plus Billing.7%=3.6%+.30. At10%firstmonth: Pro134.10-103.75-5.1276=25.22(18.8%); Max314.10-241.25-11.6076=61.24(19.5%). Excludes hosting/API/storage/support/refunds. Promised trial mix costs46.50 with full25partner month; trial+firstmonth yields Pro-21.28,Max14.74 before overhead, conservatively charging trial boost separately. Not net profitability proof; legacy subscriber prices differ and continued trial campaign supplier double-charge is not verified.
