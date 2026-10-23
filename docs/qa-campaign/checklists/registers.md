# Registers for the V2 QA campaign (Fable, 2026-09-04)

## By design (report as by-design with the citation, never as a bug)
- Warmup has no code: all in-app warmup was deleted 2026-08-08 (lib/posts/warmup-gate.ts tombstone); the sheet row IS the warmup instruction; PREMIUM_POST is one action at 0.5 credits per platform (lib/credits/rates.ts).
- The creator is never told a human posts for them (spec Q10); the label is "In progress"; failures surface as admin alerts, not creator copy (lib/sheets/handoff-recovery.ts).
- Un-boosting refunds nothing (BOOSTED_CAMPAIGN_REFUND_ON_UNBOOST = false); a creator cannot un-boost (admin only; owner 2026-08-26); a handed-off post never auto-publishes (worker claim, retry, overdue sweep all refuse non-null publishHandoff).
- Charge before handoff, marker before Google, no refund once marked (lib/scheduling/hooks.ts:985-994): a charged post whose append failed is owned by recovery + the stale alert.
- Trial resolves to the MAX feature set (lib/plan.ts, owner 2026-08-31); trial edits bounded only by TRIAL_FREE_EDITS = 5.
- FREE is deleted from the plan enum; cancelled users are locked out (memory no-free-plan-locked-out).
- Lite is locked out of editing by plan tier only (lib/editor/lite-editing-lock.ts); "Editing is only included in the Pro and Max plans" (owner 2026-09-04).
- DEFAULT_HANDOFF_SHEET_TAB deliberately mismatches the real tab so a dropped variable fails loud (lib/sheets/handoff-config.ts).
- autoEditStage RUNNING/COMPLETE/FAILED have no engine (lib/editor/auto-edit.ts); advisory only.
- Bulk send-to-editors charges 0 credits while single charges 4 (memory bulk-editing-is-free): KNOWN revenue hole, record once under known defects, do not re-derive.
- Editor payouts are OFF (EDITOR_PAYOUTS_ENABLED = false, lib/editor/earnings.ts:88); ALREADY_PAID_OUT branches are pre-written and unreachable.
- Unlimited free revisions (owner 2026-08-14); paid on request not on delivery, the first editor loses the payment on non-delivery (owner 2026-08-15); deadline passing is not a forfeiture.
- No Discord gate on the submit path (owner 2026-08-29); Discord + PayPal + tax form gate CLAIMING (owner 2026-08-14).
- Boosted views exist only for YouTube today (worker/boosted-youtube-refresh.ts); TikTok/Instagram/Facebook boosted posts have no view source until the partner analytics API is integrated: the KNOWN launch gap, record what the creator sees, do not file as a bug.
- Login limiter 10 per e-mail per 15 minutes (lib/auth/credentials.ts); DEV_LOGIN_RATE_LIMIT_MAX is dev-only.

## Known defects (pre-registered; confirm once with a repro, do not spend rounds rediscovering)
- The editor dashboard test components/workspace/dashboard/__tests__/EditorDashboardView.no-orphan-cards.test.tsx is red on the base ("Revisions per edit" not found); cause to be diagnosed by the Gate 0 worktree lane.
- Three load-flaky tests (memory admin-inspiration-test-is-load-flaky): pass alone, fail under load; not defects.
- Onboarding rebuild (sequential, video-gated) is parked in scratchpad/onboarding-stage1-wip; launch BLOCKS on it (owner), so it is rebuilt on v2/qa after Gate 0 and hunted after it lands.
- Speed stage 3 (UnderwaterGrid GL deferral, helix loseContext guard) not landed; landing lanes (typeform results) may still be moving on v2/catchup after the base SHA.

## Suspects handed to hunters (from the maps; each is a checklist line, not a confirmed bug)
See qa-checklists/boosted.md and qa-checklists/editing.md, and the per-stream checklists written by the theorizer agents for credits, publishing, workers, security and notifications.

## Product questions pending the owner (answers change verdicts)
1. Boosted views on TikTok/Instagram/Facebook: still open. Owner note (2026-09-04): "im going to add instagram and facebook scraping soon for boosted" and the partner's Swello Posts API is analytics-only: so the view source for non-YouTube boosted posts is coming; the hunt records today's gap and must confirm the code is ready for a second source (partner-analytics-refresh worker, keep-higher CAS, PlatformPost minting once per handoff row).
2. ANSWERED (owner, 2026-09-04): "for the 2 editing paths both should be available on launch, they coexist". Both rails are launch paths; hunt both and every seam between them (editing.md B12, A3, C2).
3. ANSWERED (owner, 2026-09-04): "onboarding at launch is block on sequential rebuild": launch BLOCKS on the sequential video-gated rebuild. The rebuild therefore runs on v2/qa (own worktree, own database, port 3100, never the owner's recording server) as soon as Gate 0 lands, from the parked WIP in scratchpad/onboarding-stage1-wip, and the onboarding stream is IN SCOPE for the hunt once it lands (a Fable theorizer writes its checklist from the rebuilt code).

## Owner rulings, 2026-09-05 morning (verbatim, apply to fixes and re-hunts)
- Un-boost: "Boost for creators should be on the admin side." Creator un-boost stays admin-only; boosted-rail A7/E lines stand as by-design.
- Frozen never-posted boosted posts (boosted-rail-03, boosted-writeback-06): "If the staff doesn't post, then unfreeze the thing and allow them to reschedule. Obviously for 3 hours ahead of the relative time, at least. That's the minimum. Any time after that works." FIX SHAPE: once the slot has passed with no staff answer (no post_link), the freeze lifts; the creator can reschedule to any time >= now + 3 h (and cancel/delete per the normal rules); the old row is retracted and a new row appended; credits move with the reschedule, never lost.
- Result link on the sheet: "It should be just one link and then three platforms would just use the same link to download." ONE post_link cell stays. Clarification asked of the owner whether that one link marks every platform posted (today) or only the matching platform; until answered, boosted-writeback-03 is held, not fixed.
- Typeform: Pro find-ideas time halves (10 -> 5 min), Max quarters (10 -> 2.5 min): IDEATION_COVERED_SHARE pro 0.5, max 0.75. Credits: "just assume included credits" (today's model stays).
- FREE plan: "There is no longer a free plan. It doesn't exist anymore." The QA seed must not mint a FREE user; the credits stream records what the 23 production FREE rows become at launch (merge-day migration to LITE?) as a launch-report line, not a bug.
- Result link, ANSWERED (owner 2026-09-05 10:20): "the post link should mark all three platforms. Yes." One post_link settles every target: BY DESIGN. boosted-writeback-03 is re-filed as by-design; the residual (only the linked platform's PlatformPost carries a platformPostId, so view tracking follows one platform until the IG/FB scrapers land) is a launch-report line, not a bug.
