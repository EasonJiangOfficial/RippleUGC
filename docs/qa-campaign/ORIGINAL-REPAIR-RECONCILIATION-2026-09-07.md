# Original repair reconciliation — September 7, 2026

Source audit pinned to main `ad242f169` (PR #1628), compared with
`handoffs/2026-09-06-resumed/PREVIOUS-REPAIR-PLAN.md` and the root workspace's
September 7 07:19 PDT handoff update. This audit made no production reads or
writes and ran no full suite. “Completed” below means current source plus the
saved delivery evidence; it does not manufacture fresh production proof.

## Current verification map

The source audit and raw appendix below preserve the earlier snapshot. Current
per-record decisions are in these later reports; raw finding counts are not a
count of outstanding defects.

- Wave 1, all 49 records: [verification](WAVE1-VERIFICATION-20260907.md).
- Wave 2 publishing, 15: [verification](PUBLISHING-VERIFICATION-20260907.md).
- Wave 2 billing, 9: [verification](BILLING-VERIFICATION-20260907.md).
- Wave 2 workers, 18: [verification](WORKER-VERIFICATION-20260907.md).
- Wave 2 tenancy/security, 12: [verification](TENANCY-SECURITY-RECONCILIATION-2026-09-07.md).
- Wave 2 Discord/onboarding/journey, 34: [verification](DISCORD-ONBOARDING-JOURNEY-RECONCILIATION-2026-09-07.md).

These cover 137 historical records, including duplicates, refuted findings and
superseded product rules. Each report distinguishes behavioral tests from source
inspection and provider fixtures. Signup acceptance and unlinked editor request
recovery shipped in PR #1631. This follow-up adds approval navigation and duplicate
name recovery; its production status requires its own deployment receipt.

The later-discovered editor replay/cleanup issue is repaired in this release.
Ten real-database cases and five independent database/storage cases passed;
three independent cases use actual local object storage. The release gate and
production deployment still require their own receipts. See the
[replay proof and limits](EDITING-SUBMISSION-REPLAY-2026-09-07.md).
[Browser evidence](../QA-CREATOR-JOURNEY-20260907.md), the
[view-refresh incident](../incidents/AUTO-REFRESH-2026-09-07.md), and the
[Swello cutover blockers](../integrations/SWELLO-REMAINING-CUTOVER.md) retain the
remaining runtime and external verification limits.

## Repair-plan rows

| Original finding | Disposition | Evidence / remaining action |
|---|---|---|
| V2 not merged/launched | Disproved | PR #1612 merged; later main contains it. |
| CSP/white-screen patch absent | Completed code; broader browser verification ongoing | PR #1613 nonce/viewport repair; do not extrapolate an HTTP 200 to all authenticated devices. |
| Payments `payFormSeed` dead | Disproved | Used and incremented in `app/brand/payments/page.tsx`. |
| Enrichment registration/retained failed jobs omitted | Completed before repair plan | `keepRegistered` and recovery `fb352a510`; original plan already corrects the stale report. |
| Missing Playwright 2FA mailbox support | Disproved | Existing mailbox fixture; 2FA remains enabled. |
| C2-R1: unknown Sheet reads permit mutations | Completed | PR #1624, `app/api/posts/[id]/route.ts`; returned unknown state refuses before money/storage writes; `boosted-staff-answered-gate` and financial integration regressions. |
| cpb-01: first paid cycle not billed | Completed | PR #1624, `boosted-campaign-billing.ts`; containing funded cycle and missing/future-grant regressions. Contradictory original fixture corrected. |
| cpb-04: refunded attempt posts free | Completed | PR #1624, `scheduling/hooks.ts`; refund-aware next-attempt key with ledger replay suppression preserved. |
| C1-R1: first 500 answered rows starve new work | Completed | PR #1625, `handoff-scan-state.ts` and `handoff-writeback.ts`; bounded persisted traversal and >500 regressions. |
| C1-R2: cancelled published rows hidden | Completed | PR #1625, status-independent answered inspection; cancelled-row incident tests. |
| C1-R3: incident auto-resolves incorrectly | Completed | Same underlying reconciliation repair; prior-page/checkpoint-failure tests preserve incidents. |
| C2-R2: 7h/23h overdue slot stays frozen | Completed | PR #1625, `lib/scheduling/lead-time.ts`; individual missed slots unlock once passed, new slot still requires three-hour lead. Campaign unboost grace remains separate. |
| C2-R3: misleading time copy | Completed | Shared `BOOSTED_POST_FREEZE_MESSAGE` now says locked until slot passes; both consumers use canonical scheduling policy. |
| C1-R4: crash-reentry Activity Log | Completed | Current `handoff-writeback.ts` re-entrant settlement/log handling and dedicated crash/re-entry tests; not reopened by traversal change. |
| Raw NUL source fixtures | Disproved as current omission | Saved tracked-JS/TS scan at PR #1625 found zero raw NUL bytes. Escaped NUL values remain legitimate. |
| OTP appears in direct/fallback email keys | Completed | PR #1622; random issued challenge plus shared `twoFactorMessageKey`; both callers use the same challenge on fallback. |
| Draft default uses server-local 09:00 | Completed | PR #1622; draft and editor share `defaultPlannerScheduledAt` / `creatorPlannerTimeZone`, DST/date-rollover tests. |
| Original and revision notes untranslated | Completed | PR #1625; shared editor translation source/provider/service and original/revision consumers. |
| Translation cache/auth/limits | Completed | Entity-scoped API, authorization before text/cache access, content/version/locale keys, concurrency and provider bounds; dedicated service/source/route tests. |
| Translation surfaces, original toggle, locale races/Urdu | Completed scoped journey | Saved real editor route proof: English/Urdu, original unchanged, revision/cache authorization, desktop/mobile. Full broader journey is separately ongoing. |
| Decide full-width questionnaire | Existing active owner follow-up | Earlier patch shipped; root owns the new cohort/width release. Do not duplicate it here. |
| Independent monitor survives scheduler loss | Completed first monitor; observer extension pending known release | PR #1627 two worker monitors with automatic 14:00 OK receipts; independent observer extension is already integrated in root's next release. |
| Cron inventory/missing execution/no-work/errors | Completed source; continued operational proof owned by root | Current registration/heartbeat tests; distinguish deployed first monitor from next observer release. |
| Storage/config logical failures | Completed source; observer release verification pending | Runtime capacity/Redis fixes PR #1623; saved S3 HEAD proof both workers 14:01; next observer startup/registration retry proof already assigned. |
| Boosted IG/FB/TikTok/YT discovery and metrics | Completed scoped integration | PR #1617 history and PR #1624 Facebook profiles; PARTNER boosted identity/campaign guards, pagination/null/freeze tests; normal PostForMe rail preserved. |
| Phone seekability repair reverted | Completed | PR #1627 restored seekable assets; max-GOP guard, SSIM and real 206 random-seek proof. Production asset hashes matched. |
| Landing payload/context pressure | Completed measured scoped repair | PR #1626 Hall GPU lazy allocation/context restore; desktop/mobile contexts 6→5; PR #1627 smaller MP4. No claim that every low-end GPU was physically tested. |
| Removed terse pricing copy accidentally restored | Preserved | Old pricing stash not applied; do not restore it. |
| Phone screen smeared by world-transform UV | Completed | Recovered phone-local UV/aspect fix carried through PR #1615/1616; later phone fixes preserve starting pose. |
| Navbar jumps skip phone gate / reverse navigation | Completed scoped proof | Gate observes word stack/ribbon, saved desktop/mobile anchor/reverse proof; subsequent mobile navigation fix PR #1616. |
| Old loading sticker | Completed | Same-model still replaces old illustrated placeholder. |
| Undiscovered/skipped/hollow QA tests | Remaining verification, already active | Raw wave records below are not closed by repository full-suite totals. Complete per-record verifier mapping, classify skips and fresh browser failures. |
| Full editor upload→claim→revision→accept journey | Remaining broader verification, already active | Specific note/upload/delivery proofs exist; final full journey report must include real team membership before login and unchanged credits/earnings. |
| Signup/2FA/account/schedule/publish full Playwright | Remaining broader verification, already active | Saved full run 99 passed / 48 skipped / 16 failed; fixture repairs/re-run assigned. Do not call this complete from unit tests. |
| Production upload/upgrade presentation and config | Remaining exact end-to-end proof, already active | Provider/config/deploy receipts are narrower than a signed-in end-to-end purchase. Use approved test identity and test-mode transactions. |
| Unserviceable portfolio generation | Disproved as current live promise | `PORTFOLIO_BUILDER_ENABLED=false`; saved old UI/API 404, new profile API auth behavior. Do not reopen the retired generator. |
| Deferred warmup cleanup preparation | Completed artifact; destructive cleanup remains deferred | Commit `cc18c6fb9`, guarded SQL outside migrations, zero-count saved reads, disposable replay. Backup availability still unverified; no production drops. |
| Runbook seven-day trial rule | Confirmed omitted documentation, fixed in this branch | Runbook had no-clock/five-video claims; current rules now distinguish acceptance, continuation, 30-credit budget, and expiration. Signup remains a separate confirmed gap: password/Google registration still starts and grants a native trial before the Decide choice. |

## Historical QA inventory is not an open-bug total

Wave 1 contains 49 records. Wave 2 now contains 88, including the 14 journey
records absent from the historical 74-count snapshot. Wave 2 explicitly declares
`verified: false` and `verifierAgentsRun: 0`; its “confirmed” array name is not
independent verification. The seven C1/C2 repair-debt entries overlap these
records. Therefore neither 130 nor 137 is a valid count of distinct current bugs.

The appendix preserves every raw finding ID and its declared reproduction test.
Rows without an individual current verifier decision remain **verification
remaining**, not confirmed omitted product defects. The cluster-level dossier
and broad passing suite alone cannot close them. The active QA lane should add
fixed/disproved/duplicate decisions with current behavioral evidence per ID.
Known cpb-01/cpb-04 are explicitly closed above; do not reopen their old assertions.

This reconciliation found no additional confirmed product bug beyond the already
assigned lanes. It did find the omitted trial documentation correction. Swello
key/wire/caller blockers are separately documented in
`docs/integrations/SWELLO-REMAINING-CUTOVER.md` (delivery pending); they are not new
findings from this audit.

## Raw finding appendix

### Wave 1

| Finding ID | Current disposition | Recorded test evidence to recheck |
|---|---|---|
| boosted-rail-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-01-picker-impersonation.test.ts |
| boosted-rail-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-02-unboost-leaves-partner-handles.test.ts |
| boosted-rail-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-03-stale-boosted-post-frozen-forever.test.ts |
| boosted-rail-04 | Remaining per-record verification; not a confirmed current bug |  |
| boosted-rail-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-05-boost-detaches-own-accounts.test.ts |
| boosted-rail-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-06-refunded-boost-charge-stays-sticky.test.ts |
| boosted-rail-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-07-archived-boosted-deal-loses-admin-control.test.ts |
| boosted-rail-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts |
| boosted-rail-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-rail/br-08-sheet-identity-seconds-and-dst.test.ts |
| boosted-rail-12 | Remaining per-record verification; not a confirmed current bug |  |
| boosted-rail-13 | Remaining per-record verification; not a confirmed current bug |  |
| boosted-rail-15 | Remaining per-record verification; not a confirmed current bug |  |
| boosted-writeback-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/sheet-identity-key.test.ts |
| boosted-writeback-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/sheet-identity-key.test.ts |
| boosted-writeback-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/writeback-settlement.db.test.ts |
| boosted-writeback-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/postcard-cancelled-shows-in-progress.test.tsx |
| boosted-writeback-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/writeback-settlement.db.test.ts |
| boosted-writeback-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/freeze-and-retention.test.ts |
| boosted-writeback-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/writeback-settlement.db.test.ts |
| boosted-writeback-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/boosted-writeback/boosted-youtube-refresh-normal-campaign.db.test.ts |
| editing-intake-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-01) |
| editing-intake-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-02) |
| editing-intake-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/intake-gates.test.ts (editing-intake-03) |
| editing-intake-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/intake-admin-trial.db.test.ts |
| editing-intake-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/duplicate-submit-orphan.storage.test.ts |
| editing-intake-06 | Remaining per-record verification; not a confirmed current bug |  |
| editing-intake-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/ingredient-discard.storage.test.ts |
| editing-intake-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/revoked-holder-bundle.test.ts |
| editing-intake-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-intake/editing-board-pool-state.db.test.ts |
| editing-assignment-14 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/pool-request-publish-hold.test.ts |
| editing-assignment-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/withdraw-route-no-body.test.ts |
| editing-assignment-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/returned-to-pool-copy-and-dedupe.test.ts |
| editing-assignment-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/returned-to-pool-copy-and-dedupe.test.ts |
| editing-assignment-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/revision-bypasses-claim-cap.test.ts |
| editing-assignment-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/unacknowledged-editor-workspace.test.ts |
| editing-assignment-10 | Remaining per-record verification; not a confirmed current bug | Not supplied |
| editing-assignment-12 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/named-rail-deadlines-survive.test.ts |
| editing-assignment-13 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/named-rail-deadlines-survive.test.ts |
| editing-assignment-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/abandoned-sweep-editor-copy.test.ts |
| editing-assignment-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/editor-pages-source-guards.test.ts |
| editing-assignment-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/editor-pages-source-guards.test.ts |
| editing-assignment-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/tax-form-mismatch-passes-gate.test.ts |
| editing-assignment-11 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-assignment/withdraw-copy.test.ts |
| editing-assignment-15 | Remaining per-record verification; not a confirmed current bug | Not supplied |
| editing-assignment-16 | Remaining per-record verification; not a confirmed current bug | Not supplied |
| editing-assignment-17 | Remaining per-record verification; not a confirmed current bug | Not supplied |
| editing-delivery-and-money-out-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-delivery-and-money-out/impersonation-withdrawal-not-walled.test.ts |
| editing-delivery-and-money-out-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-delivery-and-money-out/delivered-video-placeholder-mime.test.ts |
| editing-delivery-and-money-out-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/editing-delivery-and-money-out/add-to-planner-server-timezone.test.ts |

### Wave 2

| Finding ID | Current disposition | Recorded test evidence to recheck |
|---|---|---|
| credits-plans-billing-01 | Completed: cpb-01 repair above | __tests__/qa/credits-plans-billing/cpb-01-boosted-charge-defers-for-the-whole-first-paid-period.test.ts |
| credits-plans-billing-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/credits-plans-billing/cpb-02-topup-credits-the-metadata-never-the-money.test.ts |
| credits-plans-billing-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/credits-plans-billing/cpb-03-drained-trial-buy-credits-button-contradicts-itself.test.ts |
| credits-plans-billing-04 | Completed: cpb-04 repair above | __tests__/qa/credits-plans-billing/cpb-04-bare-create-key-ships-a-refunded-post-free.test.ts |
| credits-plans-billing-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/credits-plans-billing/cpb-06-recycled-trial-keeps-silent-spendable-credits.test.ts |
| credits-plans-billing-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/credits-plans-billing/cpb-07-cancelled-subscriber-still-passes-the-post-gate.test.ts |
| credits-plans-billing-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/credits-plans-billing/cpb-05-refund-replay-acks-any-entry-under-the-key.test.ts |
| credits-plans-billing-08 | Remaining per-record verification; not a confirmed current bug |  |
| credits-plans-billing-09 | Remaining per-record verification; not a confirmed current bug |  |
| publishing-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-09-recovery-published-mints-no-platformpost.test.ts |
| publishing-11 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-11-retry-no-video-strands-target-publishing.test.ts |
| publishing-13 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-13-pfm-disconnect-crosses-tenants.test.ts |
| publishing-12 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-12-stranded-post-tells-nobody.test.ts |
| publishing-10 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-10-posting-paused-status-mismatch.test.ts |
| publishing-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-08-batch-platformpost-mediaurl-is-the-video.test.ts |
| publishing-14 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-14-post-detail-shows-raw-enum.test.ts |
| publishing-15 | Remaining per-record verification; not a confirmed current bug | none — the defect is a judgement about copy, and an assertion on it would encode my wording rather than the rule; both file:line pairs are named instead |
| publishing-16 | Remaining per-record verification; not a confirmed current bug | none (a doc finding) |
| publishing-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-01-worker-refreshes-pfm-managed-tokens.test.ts |
| publishing-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-02-retry-engine-publishes-held-post.test.ts |
| publishing-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-04-video-delete-cascades-scheduled-post.test.ts |
| publishing-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-05-retry-success-sends-no-correction.test.ts |
| publishing-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-06-overdue-sweep-reenqueues-editor-held-posts.test.ts |
| publishing-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/publishing/publishing-07-post-delete-destroys-sibling-posts.test.ts |
| workers-crons-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/d5-escrow-disburse-head-of-line-starvation.db.test.ts |
| workers-crons-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/c1-editor-hold-reenqueue-log-spam.db.test.ts |
| workers-crons-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts |
| workers-crons-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts |
| workers-crons-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts |
| workers-crons-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts |
| workers-crons-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/c3-double-delivery-claims.db.test.ts |
| workers-crons-08 | Remaining per-record verification; not a confirmed current bug |  |
| workers-crons-09 | Remaining per-record verification; not a confirmed current bug |  |
| workers-crons-A4 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/a4-qa-guard-admits-all-roles.test.ts |
| workers-crons-A8 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/a8-unlocked-repeatable-reregistration.redis.test.ts |
| workers-crons-B5 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/b5-blackholed-redis-hangs-acquire.test.ts |
| workers-crons-D7 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/d7-clip-retention-error-heartbeat-never-alerts.db.test.ts |
| workers-crons-E6 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/e6-escrow-kill-switch-invisible-heartbeat.db.test.ts |
| workers-crons-F6 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/f6-outbox-stale-claim-double-send.db.test.ts |
| workers-crons-G4 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/g4-trial-end-cron-mails-a-post-trial.db.test.ts |
| workers-crons-H4 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/h4-scrape-dedup-eviction.redis.test.ts |
| workers-crons-I1 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/workers-crons/i1-i2-static-jobid-corpse.redis.test.ts |
| tenancy-and-security-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-01-revoked-actas-cookie-lifts-confinement.test.ts |
| tenancy-and-security-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-02-demoted-admin-cannot-clear-actas.test.ts |
| tenancy-and-security-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-03-stats-grant-reads-user-rows.test.ts |
| tenancy-and-security-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-05-settings-patch-response-leaks-unreadable-fields.test.ts |
| tenancy-and-security-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-04-instagram-debug-is-public.test.ts |
| tenancy-and-security-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-08-editor-reference-video-plan-gated.test.ts |
| tenancy-and-security-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-06-handoff-video-link-survives-cancel.test.ts |
| tenancy-and-security-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/tenancy-and-security/ts-07-concurrent-actas-starts-orphan-live-rows.test.ts |
| tenancy-and-security-09 | Remaining per-record verification; not a confirmed current bug |  |
| tenancy-and-security-10 | Remaining per-record verification; not a confirmed current bug |  |
| tenancy-and-security-11 | Remaining per-record verification; not a confirmed current bug |  |
| tenancy-and-security-12 | Remaining per-record verification; not a confirmed current bug |  |
| discord-notifications-13 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-13-act-as-admin-rewrites-the-creators-discord-link.test.ts |
| discord-notifications-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-01-outbox-stale-sending-double-send.test.ts |
| discord-notifications-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-02-weekly-goal-autoping-is-dead.test.ts |
| discord-notifications-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-03-autoping-resolves-archived-connection.test.ts |
| discord-notifications-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-04-force-digest-failure-destroys-the-cron-marker.test.ts |
| discord-notifications-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-05-unreadable-destination-notifies-nobody.test.ts |
| discord-notifications-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-06-second-delivery-is-deduped-into-silence.test.ts |
| discord-notifications-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-07-one-sweep-throwing-silences-three-others.test.ts |
| discord-notifications-08 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-08-join-gate-says-failed-while-the-sweep-retries.test.ts |
| discord-notifications-09 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-09-send-digest-now-has-no-cooldown.test.ts |
| discord-notifications-10 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-10-role-write-budget-is-not-spent-on-a-failed-member.test.ts |
| discord-notifications-11 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-11-unknown-outbox-rows-have-no-reconciliation-path.test.ts |
| discord-notifications-12 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/discord-notifications/dn-12-digest-docblocks-promise-a-fallback-channel.test.ts |
| onboarding-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-01-broken-step-video-walls-the-creator.test.ts |
| onboarding-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-02-inspiration-stamps-through-its-own-lock.test.ts |
| onboarding-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-03-upgrade-retracts-finished-steps.test.ts |
| onboarding-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-04-two-owner-videos-are-attached-to-nothing.test.ts |
| onboarding-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-05-manual-backfill-bound-is-a-hardcoded-instant.test.ts |
| onboarding-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-07-null-duration-turns-the-video-gate-off.test.ts |
| onboarding-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/onboarding/onb-06-gated-routes-without-a-server-guard.test.ts |
| journey-02 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-02-editor-trapped-in-creator-onboarding.test.ts |
| journey-03 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-03-editor-trial-clock-locks-the-workspace.test.ts |
| journey-05 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-05-partner-call-claimed-booked.test.ts |
| journey-01 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-01-sidebar-open-but-bounced.test.ts |
| journey-04 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-04-trial-boosted-inclusion-copy.test.ts |
| journey-06 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-06-trial-credits-copy.test.ts |
| journey-07 | Remaining per-record verification; not a confirmed current bug | __tests__/qa/journey/j-07-sidebar-post-price.test.ts |
| journey-14 | Remaining per-record verification; not a confirmed current bug |  |
| journey-08 | Remaining per-record verification; not a confirmed current bug |  |
| journey-09 | Remaining per-record verification; not a confirmed current bug |  |
| journey-11 | Remaining per-record verification; not a confirmed current bug |  |
| journey-12 | Remaining per-record verification; not a confirmed current bug |  |
| journey-13 | Remaining per-record verification; not a confirmed current bug |  |
| journey-15 | Remaining per-record verification; not a confirmed current bug |  |

