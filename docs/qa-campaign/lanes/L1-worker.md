# L1-worker — the worker hairball, 38 findings

⚠️ SERIAL LANE. These 38 findings could not be split: worker/index.ts is touched by 17 of
them and 8 further files are shared across the rest. One agent owns ALL of it.

## Files this lane OWNS (no other lane may touch them)

- `app/api/admin/impersonate/exit/route.ts`
- `app/api/admin/inspiration/bulk-enrich-creators/route.ts`
- `app/api/admin/worker-status/route.ts`
- `app/api/auth/change-password/route.ts`
- `app/api/auth/clear-impersonation/route.ts`
- `app/api/auth/register/route.ts`
- `app/api/brand/messaging/discord/send-digest-now/route.ts`
- `app/api/campaigns/[id]/boost/route.ts`
- `app/api/discord/link/route.ts`
- `app/api/oauth/discord/link/callback/route.ts`
- `app/api/oauth/discord/link/route.ts`
- `app/register/page.ts`
- `components/campaigns/BoostedDealCostSummary.ts`
- `components/campaigns/wizard/StepPartnerCall.ts`
- `components/layout/TrialGate.ts`
- `lib/admin/effective-user.ts`
- `lib/admin/impersonation.ts`
- `lib/alerts/alert-routing.ts`
- `lib/alerts/auto-ping.ts`
- `lib/alerts/heartbeat-staleness.ts`
- `lib/auth.ts`
- `lib/community/discord-digest.ts`
- `lib/connected-account/campaign-bind-guard.ts`
- `lib/credits/cycle-driver.ts`
- `lib/credits/index.ts`
- `lib/credits/trial-grant.ts`
- `lib/discord/commands/handle.ts`
- `lib/editor/request-sweep.ts`
- `lib/escrow/disburse.ts`
- `lib/notification-service.ts`
- `lib/plan/boosted-campaign-billing.ts`
- `lib/plan/boosted-campaigns.ts`
- `lib/portfolio/rate-limit.ts`
- `lib/posting/batch-publish.ts`
- `lib/posting/publish-recovery.ts`
- `lib/posting/transcode-for-instagram.ts`
- `lib/posts/editor-hold.ts`
- `lib/posts/recover-scheduled.ts`
- `lib/posts/retry-publish.ts`
- `lib/providers/post-for-me.ts`
- `lib/rate-limit.ts`
- `lib/session.ts`
- `lib/sheets/handoff-writeback.ts`
- `lib/token-refresh.ts`
- `lib/trial-gate.ts`
- `lib/worker/roles.ts`
- `worker/creator-todo-reminders.ts`
- `worker/daily-discord-digest.ts`
- `worker/escrow-disburse.ts`
- `worker/format-discover.ts`
- `worker/index.ts`
- `worker/popular-creator-daily-sync.ts`
- `worker/popular-creator-enrich.ts`
- `worker/start.ts`
- `worker/trend-enrich.ts`
- `worker/trend-ingest.ts`
- `worker/weekly-goal-reminders.ts`

---

## 1. [SERIOUS] A poll-timeout post is settled PUBLISHED with no PlatformPost, so its pay-rate snapshot is taken at feed-sync time

**Symptom:** When PFM accepts a post but the 5-minute result poll times out, the worker leaves the target PUBLISHING and the stuck-recovery cron settles it. That branch writes status/platformPostId/publishedAt and never mints the PlatformPost, so the post has no views, no earnings row and no place in matching until the next feed sync. trackPublishedPost writes the campaign pay-rate snapshot on CREATE only, so the rate the row eventually locks is the campaign's rate at SYNC time — a paymentPerVideo edited in between is silently applied to a post that was already live.

**Cause:** lib/posting/publish-recovery.ts:247-281 — the result.status === "published" branch. `grep -n trackPublishedPost lib/posting/publish-recovery.ts` returns nothing, while worker/index.ts:1454, lib/posts/retry-publish.ts:634, lib/posting/batch-publish.ts:532 and lib/sheets/handoff-writeback.ts:815 all call it.

**Invariant:** Every writer of PostTarget.status = PUBLISHED mints the PlatformPost in the same breath, so the pay-rate snapshot is taken at publish time.

**Repro:** Fresh lane: reset-lane-db.sh publishing; QA_LANE=publishing QA_PORT=3102 QA_STUB_PORT=4102 QA_WORKER=1 WORKER_ROLES=publish up.sh; mint the campaign (qa-hunt/publishing/mkcampaign.mts) and log in as creator-publishing@qa.ripple.local. Publish one Instagram post (+45s) and let it settle. Then in ripplev2_qa_publishing set the target back to status PUBLISHING keeping providerPostId, null platformPostId/publishedAt, set the parent PUBLISHING, and deleteMany the creator's PlatformPost rows. Run `scripts/qa/infra/qa.sh tsx $H/sweep.mts stuck 4` (injected now +4 min, past the 3-minute quiet window). Measured: target back to PUBLISHED with the INFO line, prisma.platformPost.count(...) = 0. No stub knobs. Evidence: qa-hunt/publishing/b3.log, section F8b.

**Failing test:** __tests__/qa/publishing/publishing-09-recovery-published-mints-no-platformpost.test.ts

---

## 2. [MINOR] A batched post stores the .mp4 in PlatformPost.mediaUrl where every other path stores the thumbnail

**Symptom:** Every post that goes out through the PFM batch path — two or more PFM accounts on different platforms, i.e. the ordinary Instagram + TikTok creator — gets a PlatformPost.mediaUrl pointing at the video object. Every surface that renders that column as an image falls to its placeholder: ManualMatchPanel.tsx:1630/:1829/:2459 all feed it to <PostThumbnail src=…>, whose fallback is a grey Eye square.

**Cause:** lib/posting/batch-publish.ts:538 — `mediaUrl: videoUrl`, where worker/index.ts:1461, lib/posts/retry-publish.ts:640 and lib/sheets/handoff-writeback.ts:815 all pass the thumbnail.

**Invariant:** All five PUBLISHED writers hand trackPublishedPost the same media reference — the thumbnail when there is one, null when there is not.

**Repro:** Fresh lane as above. Publish one post to Instagram + TikTok + YouTube (+45s), wait 70s, then prisma.platformPost.findMany({where:{connectedAccount:{userId:'qa-user-creator-publishing'}},select:{mediaUrl:true}}) → 'https://ripple-qa.s3.us-east-1.amazonaws.com/videos/…/qa-pub-r2v4.mp4'. Publish a second post to Instagram alone: the same query returns the thumbnail expression (null when the Video row has no thumbnailPath). No stub knobs. Evidence: qa-hunt/publishing/b2.log, section G1.

**Failing test:** __tests__/qa/publishing/publishing-08-batch-platformpost-mediaurl-is-the-video.test.ts

---

## 3. [BLOCKER] [re-confirmed from round 1] The worker refreshes tokens on POST_FOR_ME-managed accounts and tells the creator to reconnect

**Symptom:** A PFM TikTok account with a past tokenExpiresAt and no refreshToken fails before any provider call, and a PFM FACEBOOK account with a past expiry is dispatched to the INSTAGRAM refresh flow by lib/token-refresh.ts's bare else. It fired three times unprompted in this round, silently removing the TikTok target from two otherwise-healthy batch publishes.

**Cause:** worker/index.ts:1153 gates the refresh on tokenExpiresAt < now only; refreshAccountToken has no aggregator guard while ensureFreshAccountToken (the sync path) does. lib/token-refresh.ts:353-363 sends FACEBOOK to refreshInstagramToken.

**Invariant:** A provider that manages its own credentials is never refreshed by us, and never produces a reconnect instruction.

**Repro:** Fresh lane as above; the seeded qa-account-publishing-tiktok-0 already carries a past tokenExpiresAt. Publish any post to it (+45s) and read the worker log and the PostLogs. Evidence: qa-hunt/publishing/b2.log sections F3, G1, G4.

**Failing test:** __tests__/qa/publishing/publishing-01-worker-refreshes-pfm-managed-tokens.test.ts

---

## 4. [BLOCKER] [re-confirmed from round 1] The retry engine posts a held post's RAW clips (F17 half is MINOR, corrected)

**Symptom:** retryPublishTarget runs none of the worker's gates — evaluateEditGates, editorHoldReason, assertDecodableVideo — and the transient auto-retry sweep calls it directly, so a FAILED target on a post that was since sent to an editor is republished with the raw footage while the worker path refuses the same row.

**Cause:** lib/posts/retry-publish.ts:94-460 skips the three gates the worker runs at worker/index.ts:784, :837, :1046. SEVERITY CORRECTION on the file's second claim: the diverging YouTube category default (worker :1414 ?? "24" vs retry :512 ?? "22") only reaches the wire on the DIRECT path — lib/providers/post-for-me.ts:578-582 deliberately sends only title/privacy/made_for_kids to PFM — so that half is MINOR and reviewer-only, not SERIOUS.

**Invariant:** Every path that can publish a target evaluates the same holds the worker does.

**Repro:** Fresh lane, WORKER_ROLES=publish. Arm {"pfm":{"publishStatus":500}}, publish (+45s) so the target lands FAILED with autoRetryAt +10m; set creativePhase=EDITING on the post; clear the knob; run recoverCapDeferredTargets(now+12min) via `qa.sh tsx $H/sweep.mts cap 12`. The stub records a NEW create for post-target-<id> and the target goes PUBLISHED.

**Failing test:** __tests__/qa/publishing/publishing-02-retry-engine-publishes-held-post.test.ts

---

## 5. [SERIOUS] [re-confirmed from round 1, and now stronger] The overdue sweep re-enqueues an editor-held post forever, two PostLog rows a minute

**Symptom:** recover-scheduled.ts's publishableWhere has no editor-hold predicate, so a row whose creativePhase is EDITING (or that carries an unaccepted editedVideoId) is CAS-swapped and re-enqueued on every 60s tick, the worker holds it and writes a WARN PostLog, and reEnqueueScheduledPublish writes another. Three days at an editor is roughly 4,300 re-enqueues and 8,600 rows in the creator-visible Activity Log.

**Cause:** lib/posts/recover-scheduled.ts:403-437 — publishableWhere spreads NOT_HANDED_OFF_WHERE and ANDs NOT_EDIT_GATED_WHERE + NO_OPEN_PAID_EDIT_REQUEST_WHERE, none of which is lib/posts/editor-hold.ts's predicate. worker/index.ts:837-849's hold PostLog is also not .catch'ed.

**Invariant:** A row the worker will refuse is not re-enqueued by the sweep that feeds the worker.

**Repro:** Fresh lane; set a post's creativePhase to EDITING with a future-past scheduledAt and run five injected ticks of `qa.sh tsx $H/sweep.mts overdue <n>` → ten PostLog rows on one post. NOTE this finding is now STRONGER, not weaker: a 2026-09-05 review added NO_OPEN_PAID_EDIT_REQUEST_WHERE to publishableWhere for the pool-hold row class, with a comment describing this exact defect ('~2000 identical lines in that post's creator-visible Activity list'). The editor hold still has no predicate there, so the same defect survives for the sibling class the fix did not cover.

**Failing test:** __tests__/qa/publishing/publishing-06-overdue-sweep-reenqueues-editor-held-posts.test.ts

---

## 6. [SERIOUS] an editor-held post is re-enqueued every 60 s and refused every time, writing two creator-visible WARN Activity rows a minute, one of them false

**Symptom:** A post handed to the org's assigned editor whose slot has passed accumulates ~2,880 WARN rows a day in its creator-visible Activity list, and burns one BullMQ publish job a minute, for the whole length of the editor's turnaround.

**Cause:** lib/posts/recover-scheduled.ts:405-437 — publishableWhere excludes only NOT_EDIT_GATED_WHERE (matches autoEdit:true rows only) and NO_OPEN_PAID_EDIT_REQUEST_WHERE (the Ripple-pool hold, editor-hold reason 3). It does NOT exclude editor-hold reason 1, lib/posts/editor-hold.ts:90 isOutAtEditor (creativePhase === EDITING with no delivered cut), which is the ordinary state of the assigned-editor rail. The worker then refuses at worker/index.ts:843-856, which writes a WARN PostLog before returning. lib/posts/editor-hold.ts:333-336 already names this loop; the pool arm got the fix and the assigned-editor arm did not.

**Invariant:** A post the worker is guaranteed to refuse must not be re-enqueued on a 60-second cadence, and the creator's Activity must not carry a line that says publishing is happening when the same tick refused to publish. Both editing rails ship at launch (owner, 2026-09-04), so this is a launch state and not a corner.

**Repro:** Lane QA_LANE=workers_crons QA_PORT=3103 QA_STUB_PORT=4103, worker WORKER_ROLES=publish, no stub knobs. White box: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/c1-editor-hold-reenqueue-log-spam.db.test.ts — seeds a PRO creator with a SCHEDULED post an hour overdue, creativePhase=EDITING, editedVideoId=null, autoEdit unset, no open paid EditRequest; three injected-clock recoverOverdueScheduledPosts() ticks return [true,true,true]. Black box: the same shape as the seeded post wc-c1-editorhold produced 5 PostLog rows in the first ~2 min of worker uptime, and worker.log shows '[scheduled-recovery] re-enqueued 1 overdue SCHEDULED post(s): wc-c1-editorhold' followed by 'is held by the editor round trip' on every single minute tick for the whole session.

**Failing test:** __tests__/qa/workers-crons/c1-editor-hold-reenqueue-log-spam.db.test.ts

---

## 7. [SERIOUS] edit-request-timeout-sweep refunds credits with no heartbeat and no alert — a tick where every refund fails is completely silent

**Symptom:** The */5 sweep that cancels timed-out edit requests and gives the creator's 4 credits back can fail every refund in a tick and produce no alert row, no heartbeat, and no admin-visible signal. Its summary.failed reaches a console.log and nothing else.

**Cause:** worker/index.ts:6184-6242 — the safeWithCronLock("edit-request-timeout-sweep") body contains zero `await heartbeat(` calls and zero recordAlert() calls; summary.failed only reaches a console.log. lib/editor/request-sweep.ts fail-softs each row into that counter by design, so the counter is the only signal and nothing consumes it.

**Invariant:** A cron that gives money back must raise something an operator sees when it gives none back — the same rule escrow-disburse (worker/index.ts:3134-3167) already follows.

**Repro:** Any lane. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts — the assertion 'edit-request-timeout-sweep refunds credits and has NO alert on summary.failed' parses the cron body out of worker/index.ts and measures {mentionsFailed:true, alerts:false}. escrow-disburse is the green control in the same file (heartbeat + recordAlert both present).

**Failing test:** __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts

---

## 8. [SERIOUS] credit-cycle-rollover and boosted-campaign-charges write no heartbeat, so a role that never booted is ABSENT (never stale) to the alert feed and the admin panel

**Symptom:** Drop the housekeeping role from every Railway service (or lose it in a deploy) and the monthly credit grant and the boosted recurring charge simply stop. No heartbeat goes stale, no alert is filed, and app/api/admin/worker-status shows nothing at all for either cron because it lists only services that have EVER written.

**Cause:** worker/index.ts:2865-2898 (credit-cycle-rollover) and :2940-3001 (boosted-campaign-charges) contain no `await heartbeat(` call — recorded at :2860 as a deliberate decision. lib/alerts/heartbeat-staleness.ts:95 filters Object.entries(all.services), so a service with no heartbeat entry can never be flagged stale, and app/api/admin/worker-status/route.ts reads the same hash.

**Invariant:** A money cron must be observable whether or not it ran; absence must not be indistinguishable from health. lib/worker/roles.ts:41's coverage invariant assumes some signal exists when a role goes unowned, and for these two crons none does.

**Repro:** Lane QA_LANE=workers_crons QA_PORT=3103 QA_STUB_PORT=4103, worker WORKER_ROLES=publish. Source+behaviour: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts (three `writes a heartbeat` assertions RED, plus 'a cron that never wrote a heartbeat is ABSENT, not stale'). Direct measurement on the lane after a full publish-role boot: docker exec ripple-qa-redis-workers_crons redis-cli hkeys dev:worker:heartbeats returns exactly `posting-bot` and `__workerStartedAt`.

**Failing test:** __tests__/qa/workers-crons/g8-money-crons-have-no-signal.db.test.ts

---

## 9. [SERIOUS] Dockerfile.worker's CMD bypasses worker/start.ts, so an image built from it boots the FULL worker with ALL roles regardless of WORKER_ROLE

**Symptom:** Any service or local run started from Dockerfile.worker ignores WORKER_ROLE=portfolio and WORKER_ROLES entirely and registers every Worker and all 54 crons — the exact regression worker/start.ts was written to prevent (Portfolio-builder draining the shared publish/cron/email queues, which is how the post-success email loss happened).

**Cause:** Dockerfile.worker last line: CMD ["npx","tsx","worker/index.ts"], skipping worker/start.ts:21's WORKER_ROLE dispatch. Compounding: lib/posting/transcode-for-instagram.ts:42 still says 'only the warmup service uses Dockerfile.worker', and lib/worker/roles.ts records that warmup service as removed.

**Invariant:** Every path that starts the worker must go through the one WORKER_ROLE dispatcher. SEVERITY IS BY DEPLOY SHAPE: railway.toml is the only live start command today, so nothing runs this file — SERIOUS-latent now, BLOCKER the day any service is built from it. Fix is either the CMD or deleting the file.

**Repro:** Static, no lane needed: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts — the A6 case reads Dockerfile.worker and gets CMD ["npx","tsx","worker/index.ts"]; the control asserts railway.toml's startCommand IS `npx tsx worker/start.ts` and passes.

**Failing test:** __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts

---

## 10. [SERIOUS] every cron.schedule runs on the container clock while every comment beside it says UTC, and nothing in the repo asserts TZ

**Symptom:** Set TZ on a Railway worker service (or inherit a non-UTC image default) and all 52 schedules shift. The grant-first invariant survives because both money crons shift together, but utcDateKey scrape dedup, shouldRunAutoRefresh's UTC-day gate and the payday roster ('periodEnd on today's UTC day', worker/index.ts:3448) read the WRONG DAY for up to five hours — so a creator's payday roster and a day's scrape budget can both be computed against the wrong calendar day.

**Cause:** 52 `cron.schedule("<expr>", cb)` calls in worker/index.ts, none passing node-cron's `{ timezone: … }` option (node-cron 4.6.0 defaults to the container's local time), and no `process.env.TZ` assertion in worker/index.ts or worker/start.ts.

**Invariant:** A comment that says UTC must be enforced by something. Either pin TZ=UTC on every Railway worker service (runbook line) or pass the timezone option; today the claim rests on an unasserted environment default.

**Repro:** Static, no lane needed: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts — the G1 case measures {schedules:true, withTz:false, assertsTz:false} over worker/index.ts and worker/start.ts.

**Failing test:** __tests__/qa/workers-crons/a6-g1-deploy-shape-and-clock.test.ts

---

## 11. [MINOR] the claim documented as the fleet-wide single-publish guarantee admits TWO concurrent claimers; the per-target claim is the real guard

**Symptom:** No user-visible harm today. Two concurrent deliveries of the same job id (the BullMQ stalled-checker shape, stalledInterval 10 m x maxStalledCount 2) both pass the post-level claim and both enter the per-target loop; only the per-target CAS stops the second set of provider calls.

**Cause:** worker/index.ts:903 — the claim's WHERE is `status: { in: ["SCHEDULED", "PUBLISHING"] }`, and PUBLISHING is deliberately inside the set so a stalled re-delivery can re-enter (C5). The real single-publish guard is the per-target claim at worker/index.ts:1245, `status: { in: ["SCHEDULED", "FAILED"] }`.

**Invariant:** The documented invariant names the wrong statement. That matters because a future edit to the per-target claim would silently remove the only real guard while the comment at :897 still reads as if the protection is there. Fix is documentation, or making the post-level claim actually exclusive.

**Repro:** Lane QA_LANE=workers_crons QA_PORT=3103 QA_STUB_PORT=4103. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/c3-double-delivery-claims.db.test.ts — runs the two verbatim CAS statements under Promise.all: the post-level claim returns count 1 + count 1 (RED, expected 1 winner), the per-target claim returns exactly one winner (GREEN), and a PUBLISHED target is never re-claimed (GREEN). Confirmed end to end by the live-worker `redeliver` harness scenario: a second delivery under a different job id still produced exactly ONE PFM create and one PlatformPost.

**Failing test:** __tests__/qa/workers-crons/c3-double-delivery-claims.db.test.ts

---

## 12. [MINOR] boosted-campaign-charges `deferred` raises no alert — a campaign that defers every night runs UNBILLED with a log line as its only trace

**Symptom:** A creator whose period grant never lands is deferred by the grant-first gate on every daily tick. Their boosted campaign keeps running on the partner rail at the owner's cost and is never charged; the only trace is the digest console line '… N deferred (grant not landed) …'.

**Cause:** lib/plan/boosted-campaign-billing.ts:1531 increments summary.deferred and returns; worker/index.ts:2975 omits it from the alert predicate. NOTE, two refutation passes: 'deferred forever' is NOT reachable via a missing CreditAccount (lib/credits/cycle-driver.ts:227 candidateWhere includes `plan in CREDIT_METERED_PLANS`, so the grant creates the account) nor via a lapsed plan (the isExternalHandoffPlan branch above the gate suspends and notifies). What survives is the case where the grant cron itself does not run — i.e. this compounds workers-crons-04.

**Invariant:** A daily money tick that decides not to bill must make the decision visible when it repeats; one deferral is normal, the same deferral every night is an unbilled partner cost.

**Repro:** Source, no lane needed: worker/index.ts:2975-2995 — the alert condition is `s.failed > 0 || s.truncated || s.suspended > 0 || s.suspendedIneligible > 0 || s.blocked > 0 || s.notifyFailed > 0`; `s.deferred` is printed at :2955 but is not a trigger. No test written.

---

## 13. [SERIOUS] five enrich boot IIFEs do remove-ALL-then-add with no lock; a replica dying mid-swap leaves the queue with ZERO repeatables and nothing alerts

**Symptom:** Enrichment silently stops until the next boot: no repeatable job remains on the queue, and the heartbeats for those lanes are written by the enrich crons themselves, so nothing is left to report the gap.

**Cause:** worker/trend-ingest.ts:382, worker/trend-enrich.ts:207, worker/popular-creator-enrich.ts:733, worker/popular-creator-daily-sync.ts:477, worker/format-discover.ts:256 — all remove every repeatable and re-add, unlocked, at module load. worker/index.ts:6001 drive-watch-register got the fix (cron lock + remove-only-stale + skip re-add when a correct one exists); these five did not.

**Invariant:** Repeatable re-registration on boot must be single-flight across replicas and must remove only STALE entries — the rule worker/index.ts:6008-6021 already states for drive-watch.

**Repro:** Lane workers_crons, real lane Redis on 63804. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/a8-unlocked-repeatable-reregistration.redis.test.ts — five source assertions plus a real-BullMQ replay: replica A boots, replica B boots 200 ms later and dies between removeRepeatableByKey and add, and the queue ends with zero repeatables. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/a8-unlocked-repeatable-reregistration.redis.test.ts

---

## 14. [SERIOUS] clip-retention-sweep writes an `error` heartbeat and files no alert, and staleness filters on `stale` only — retention can stop forever behind a FRESH heartbeat

**Symptom:** Revoke the S3 credential (or any other permanent sweep error) and the hourly retention sweep throws every tick. The heartbeat stays FRESH with status 'error', heartbeat-staleness never flags it, no SystemAlert row is ever written, and the admin worker-status panel shows a recent run while S3 retention has silently stopped and storage bills keep growing.

**Cause:** worker/index.ts:3621-3677 — the clip-retention-sweep cron body writes heartbeats but contains no recordAlert() (compare escrow-disburse at :3134-3167, which has both). lib/alerts/heartbeat-staleness.ts:95 filters on `s.stale`, so a fresh error heartbeat is invisible.

**Invariant:** A cron that reports `error` on every tick must produce an alert row; a status field nothing reads is not a signal.

**Repro:** Lane workers_crons (lane DB + lane Redis). scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/d7-clip-retention-error-heartbeat-never-alerts.db.test.ts — writes heartbeat {service:'clip-retention-sweep', status:'error', lastRunAt: now}, runs checkHeartbeatStaleness(), and measures {flaggedStale:false, newAlertRows:0}. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/d7-clip-retention-error-heartbeat-never-alerts.db.test.ts

---

## 15. [SERIOUS] an engaged escrow kill switch writes heartbeat `ok` / "Scanned 0, processed 0" — indistinguishable from a quiet night

**Symptom:** The emergency stop for all escrow payouts is invisible on the admin panel. A tick that refused to pay anyone looks exactly like a tick with nothing to pay.

**Cause:** worker/escrow-disburse.ts:48-61 returns haltedByKillSwitch:true, but the safeWithCronLock("escrow-disburse") block in worker/index.ts reads only haltedByCoherenceCheck when composing its heartbeat status and message.

**Invariant:** An engaged emergency stop must be visible in the signal the operator watches; the coherence halt already is, and the kill switch must be too.

**Repro:** Lane workers_crons (lane DB). scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/e6-escrow-kill-switch-invisible-heartbeat.db.test.ts — setEscrowKillSwitch({engaged:true}) then runEscrowDisburseTick() returns {haltedByKillSwitch:true, scanned:0}; the source assertion that the cron block reads haltedByKillSwitch is RED. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/e6-escrow-kill-switch-invisible-heartbeat.db.test.ts

---

## 16. [SERIOUS] trial-end-alerts still keys on trialEndsAt though the trial is five posts with no clock — a trial creator with posts left is emailed that the trial ended

**Symptom:** On day 6/7 every trialing creator is selected by the 30 9 cron and mailed 'your free trial has ended' / 'ends in 1 day' while they still have unused trial posts.

**Cause:** worker/index.ts:2548 (cron "30 9 * * *") selects on a trialEndsAt window, and lib/auth.ts still stamps trialEndsAt = signup + 7 days, so the column exists and is populated for every trial even though nothing enforces it.

**Invariant:** A notification must describe the state the product actually enforces. Either retire the cron with the clock it was written for, or gate it on posts used.

**Repro:** Lane workers_crons (lane DB). scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/g4-trial-end-cron-mails-a-post-trial.db.test.ts — seeds a MAX trial creator with 2 of 5 posts used and trialEndsAt yesterday; the row is selected and the trial-ended mail is composed. Reproduced 2026-09-05.

**Failing test:** __tests__/qa/workers-crons/g4-trial-end-cron-mails-a-post-trial.db.test.ts

---

## 17. [SERIOUS] One of four chained 14:00 sweeps throwing costs the other three a whole day of notifications

**Symptom:** runRoadmapReminderEmails, runCreatorTodoReminders, runWeeklyGoalReminders and runCreatorReminderEmails are four awaits inside ONE cron callback with one try/catch (safeWithCronLock's, at tick level). If the first rejects — one malformed roadmap row, a pool timeout, a transient Prisma error — the other three never run, and the next attempt is 24 hours later, by which time each sweep's own dueDay bucket has moved on.

**Cause:** worker/index.ts:2645-2663.

**Invariant:** One sweep's failure must not stop an unrelated sweep — the daily digest was split into its own lock for exactly this reason ('so a digest failure can't abort the roadmap/to-do reminder tick', worker/daily-discord-digest.ts:2-4), and runDailyDiscordDigest applies the same per-member isolation internally (:194-202).

**Repro:** Lane discord_notifications, WORKER_ROLES=housekeeping. worker/index.ts cannot be imported in a test — its import-time cron/BullMQ/Redis side effects are documented at worker/index.ts:301-308 — so the chain is asserted on the registration source, which is the thing that decides the behaviour: extract the safeWithCronLock('roadmap-reminder-emails') callback body and check each of the four run* calls for its own try/catch, .catch(...) or safeWithCronLock. Run: scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/discord-notifications/dn-07-one-sweep-throwing-silences-three-others.test.ts -> all four are unisolated.

**Failing test:** __tests__/qa/discord-notifications/dn-07-one-sweep-throwing-silences-three-others.test.ts

---

## 1. [SERIOUS] Retry on a post whose video was removed strands the target at 'posting…' for ten minutes and then blames the worker

**Symptom:** retryPublishTarget claims the target FAILED→PUBLISHING inside the parent's FOR UPDATE transaction and only afterwards checks that the post still has a video. The 409 it returns does not revert the claim, so the target sits PUBLISHING with a null providerPostId; derivePublishStatus's in-flight-first rule pins the parent at PUBLISHING and the planner reads 'posting…' until recoverStuckPublishingTargetsWithoutProviderId reverts it 10 minutes later.

**Cause:** lib/posts/retry-publish.ts:435-445 — the `if (!post.video)` 409 sits after the claim transaction at :356-410 committed, with no rollback. post.video was already read at the top of the handler, so this is not a race.

**Invariant:** A refusal must not leave a claim behind: either the precondition runs before the claim, or the refusal reverts it.

**Repro:** Fresh lane as above, WORKER_ROLES=publish. curl -X POST -H 'content-type: application/json' -d '{"pfm":{"publishStatus":500}}' http://localhost:4102/qa/knobs. Create a post to qa-account-publishing-instagram-0 at +45s, wait 70s (target lands FAILED with autoRetryAt +10m). Clear the knob. prisma.scheduledPost.update({where:{id},data:{videoId:null}}). POST /api/posts/<id>/retry-target {"targetId":"<t>"} → 202. Read the PostTarget: status PUBLISHING, providerPostId null. Then `qa.sh tsx $H/sweep.mts nullprov 11`. Evidence: qa-hunt/publishing/b3.log, section I4.

**Failing test:** __tests__/qa/publishing/publishing-11-retry-no-video-strands-target-publishing.test.ts

---

## 2. [SERIOUS] A finished video stranded past 7 days alerts the operator and tells the creator nothing

**Symptom:** A SCHEDULED post with a finished video and a live target that missed its slot by more than MAX_OVERDUE_MS (7 days) is never auto-published — by design, 'each needs a human decision (publish late or cancel)'. That decision is asked of an operator through a SCHEDULED_POSTS_STRANDED SystemAlert. The creator, whose video it is, gets nothing on any surface, and the post is still presented as upcoming.

**Cause:** lib/posts/recover-scheduled.ts — the skippedAncientPublishable branch files a SystemAlert (MAX_OVERDUE_MS at :90-95, the alert around :160-170) and writes no Notification, no outbox row and no PostLog on the stranded row.

**Invariant:** A post that will never publish tells the person who scheduled it, not only the operator.

**Repro:** Fresh lane as above. Take any PUBLISHED post and set status SCHEDULED, scheduledAt = now-8d, publishJobId null, creativePhase NOT_STARTED, and reset its targets to SCHEDULED (qa-hunt/publishing/j5.mts). Run `qa.sh tsx $H/sweep.mts overdue 0` → {"scanned":0,"reEnqueued":0,"skippedAncientPublishable":1}. Then prisma.systemAlert.findMany({where:{code:{contains:'STRANDED'}}}) → ERROR SCHEDULED_POSTS_STRANDED '1 publishable SCHEDULED post(s) (finished video + targets) overdue by more than 7d were NOT auto-published — each needs a human decision (publish late or cancel).' The creator's Notification count is unchanged. No stub knobs.

**Failing test:** __tests__/qa/publishing/publishing-12-stranded-post-tells-nobody.test.ts

---

## 3. [SERIOUS] [re-confirmed from round 1] A target recovered by the retry engine never tells the creator it succeeded

**Symptom:** lib/posts/retry-publish.ts recomputes the parent status itself after a successful retry and returns; it never calls runPublishOutcomeEffects, the shared idempotent helper every other settle site calls. So the last thing the creator was told about the post is the failure e-mail and the 'Post failed to publish' bell, and no correction follows.

**Cause:** lib/posts/retry-publish.ts's success path — the parent recompute is inline and runPublishOutcomeEffects is never called.

**Invariant:** Every settle writes its outcome effects through the one shared, idempotent helper.

**Repro:** Reproduced black-box this round: arm {"pfm":{"publishStatus":500}}, publish (+45s) so the target FAILS and the failure mail/bell are written; clear the knob; POST /api/posts/<id>/retry-target. The worker logs 'Retry succeeded for INSTAGRAM @qa_publishing_instagram. Post ID: pp000002_0' and the parent settles PUBLISHED, while the outbox still holds only post-failure:<id> and the Notification table only post-failed:<id>. Evidence: qa-hunt/publishing/b3.log, section I2.

**Failing test:** __tests__/qa/publishing/publishing-05-retry-success-sends-no-correction.test.ts

---

## 4. [BLOCKER] escrow-disburse head-of-line starvation: 50 permanently-OPEN reservations pin the 50-row window forever while the tick reports full coverage

**Symptom:** A brand's pay cycle is never disbursed. The reservation stays OPEN, no creator on that cycle is paid, and the tick's own summary says scanned:50 processed:50 every five minutes.

**Cause:** worker/escrow-disburse.ts:92 — prisma.escrowReservation.findMany({where:{status:'OPEN'}, take:50, orderBy:{createdAt:'asc'}}) is an unconditional oldest-first window with no backoff, no cursor and no dead-letter, while lib/escrow/disburse.ts leaves the reservation OPEN on ACCOUNT_ENVIRONMENT_MISMATCH (~:1802), DESTINATION_DRIFT (~:1828) and NO_ELIGIBLE_LEGS (~:1863). NOTE: the checklist's stated premise ('no distinct, so cycle A is disbursed 50 times') is REFUTED — prisma/schema.prisma:9733 makes payCycleId @unique.

**Invariant:** An unconditional oldest-first work window must not let rows that can never resolve permanently exclude rows that can; and a tick's coverage figure must not report rows it skipped as processed. lib/editor/request-sweep.ts:190-200 states and honours exactly this rule for its own bounded read; escrow-disburse does not.

**Repro:** Lane QA_LANE=workers_crons QA_PORT=3103 QA_STUB_PORT=4103 (DB ripplev2_qa_workers_crons, Redis 63804), no worker needed, no stub knobs. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/d5-escrow-disburse-head-of-line-starvation.db.test.ts — it seeds one brand, one EscrowAccount and 51 PayCycle+EscrowReservation pairs (50 older, 1 newest healthy), then calls runEscrowDisburseTick() three times. Measured: the newest cycle appears in NO tick's results, every tick returns scanned:50, and all 51 reservations are still OPEN afterwards.

**Failing test:** __tests__/qa/workers-crons/d5-escrow-disburse-head-of-line-starvation.db.test.ts

---

## 5. [SERIOUS] the QA guard admits WORKER_ROLES=",,," and " , ", which parseWorkerRoles resolves to ALL roles including the metered scrape/enrich crons

**Symptom:** A QA lane can boot the RapidAPI/OpenAI/Groq/YouTube crons through a WORKER_ROLES value the isolation guard accepted. This is an environment defect, not product code.

**Cause:** scripts/qa/guard/qa-preflight.cjs rule 9 checks the RAW WORKER_ROLES string for unset/blank instead of the PARSED role set from lib/worker/roles.ts:26 (whose hard rail is that empty means ALL).

**Invariant:** A value the guard admits must never resolve to a metered role in a QA lane. Fix: have the guard call parseWorkerRoles and assert scrape/enrich are absent.

**Repro:** Any lane. scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/workers-crons/a4-qa-guard-admits-all-roles.test.ts — reproduced 2026-09-05 in lane workers_crons: ",,," and " , " both pass environmentViolations() while parseWorkerRoles() returns scrape and enrich; "" is correctly refused (control green).

**Failing test:** __tests__/qa/workers-crons/a4-qa-guard-admits-all-roles.test.ts

---

## 6. [BLOCKER] A revoked-but-signed admin_impersonation cookie lifts the edge editor/VA/brand confinement for up to 2 hours

**Symptom:** An account that is confined to /editor (or /va, or walled off the creator surfaces as a role=BRAND owner) walks straight past that confinement and uses the creator product — campaigns, posts, dashboard, the finances/earnings surface, the composer page — for as long as an old admin_impersonation cookie remains unexpired, even though its audit row is closed and the holder is no longer an admin.

**Cause:** middleware.ts:583-586 — `const adminActingAs = (await verifyAdminImpersonationToken(req.cookies.get(ADMIN_IMPERSONATION_COOKIE)?.value)) !== null;`. That is signature + audience ONLY. The boolean then exempts the editor confinement (middleware.ts:680), the VA confinement (:788) and the role=BRAND creator wall (:891). Nothing at the edge asks whether the AdminImpersonationSession row is still LIVE or whether the claim's adminId is still adminRole ADMIN; those four conjuncts live server-side in lib/admin/impersonation.ts:102-136 and only decide WHOSE data is served, never whether the request may reach the surface. The 2026-08-02 fix (__tests__/middleware-admin-impersonation-forgery.test.ts) closed the FORGERY hole; the REVOCATION hole is map hole 3 and had no test.

**Invariant:** middleware.ts:556-582 — the act-as flag "EXEMPTS the editor/VA confinement gates below AND the role=BRAND creator wall, so it is an AUTHORIZATION input, not a hint." An authorization input must honour revocation; lib/admin/impersonation.ts:12-24 makes the LIVE audit row one of the five conjuncts, and closing that row is documented as server-side revocation ("every copy of the cookie stops validating on the next request"). At the edge it does not.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh (db ripplev2_qa_tenancy_and_security, stub :4104, WORKER_ROLES none — no worker needed). Accounts from scripts/qa/seed + scratchpad/qa-hunt/tenancy-and-security/fixtures.mts. Helpers: login.sh, c.sh in that directory.
1. login.sh admin2@qa.ripple.local b7   (qa-ts-admin2 is a FULL admin)
2. c.sh b7.jar POST /api/admin/impersonate '{"userId":"qa-ts-plain"}'  -> 200. Save the admin_impersonation cookie line out of b7.jar.
3. As the other full admin: c.sh admin.jar PATCH /api/admin '{"userId":"qa-ts-admin2","adminRole":"USER"}'  -> 200.
4. Give the demoted account a staff seat and take away the dual-account flag (tsx against the lane db): brandTeamMember.upsert {brandId:"qa-user-brand", userId:"qa-ts-admin2", role:"EDITOR"}; user.update {id:"qa-ts-admin2", data:{isCreatorEnabled:false}}.
5. login.sh admin2@qa.ripple.local b8editor2  (a fresh JWT == the state after the 5-minute ROLE_REFRESH_INTERVAL_MS). cp that jar to b8clean.jar; cp again to b8stale.jar and append the cookie line saved at step 2.
6. curl -b b8clean.jar  http://localhost:3104{/api/campaigns,/api/posts,/api/dashboard,/api/finances,/dashboard}
   -> 403, 403, 403, 403, 307 -> /editor
   curl -b b8stale.jar  the same five URLs
   -> 200, 200, 200, 200, 200 (and /api/campaigns/joinable, /api/creator/editors, /posts/create also fli

**Failing test:** __tests__/qa/tenancy-and-security/ts-01-revoked-actas-cookie-lifts-confinement.test.ts

---

## 7. [SERIOUS] A demoted admin can never clear their act-as cookie, and the audit row stays LIVE forever

**Symptom:** An admin who is demoted while a "Log in as" session is open is left holding a signed act-as cookie with no way to get rid of it. Every route that could close it 403s or clears the wrong cookie, so the cookie sits in the browser for the rest of its 2 h life (which is what makes tenancy-and-security-02 reachable) and the AdminImpersonationSession row stays endedAt NULL permanently — the admin panel's "who is currently acting as whom" is wrong from then on.

**Cause:** app/api/admin/impersonate/exit/route.ts:13-15 vs middleware.ts:925-933. The route's docblock says it is "Deliberately NOT requireAdmin: an admin demoted mid-session must still be able to clear the cookie", but the coarse admin wall 403s any token whose adminRole !== "ADMIN" and which holds no grant, so the handler is unreachable once the JWT refreshes (lib/auth.ts:376-402, :450-451 zero both fields). app/api/auth/clear-impersonation/route.ts:38-46 deletes only IMPERSONATION_COOKIE (rc_impersonate), never ADMIN_IMPERSONATION_COOKIE. lib/admin/impersonation.ts:289-292 (endAdminImpersonation) is the only writer of endedAt bound to that session, and it lives behind the wall.

**Invariant:** app/api/admin/impersonate/exit/route.ts:13-15 — the exit route is exempt from requireAdmin precisely so a demoted admin can still clear the cookie; and lib/admin/impersonation.ts:222-226 — an act-as audit row is closed when the session ends, never orphaned as permanently LIVE.

**Repro:** Same lane and steps 1-3 as tenancy-and-security-02 (QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security).
4. cp the fresh post-demotion jar to b7demoted.jar and append the admin_impersonation cookie line saved at step 2.
5. curl -b b7demoted.jar -X POST http://localhost:3104/api/admin/impersonate/exit   -> 403 {"error":"Forbidden"}
   curl -b b7demoted.jar        http://localhost:3104/api/admin/impersonate/status -> 403 {"error":"Forbidden"}
   curl -b b7demoted.jar -X POST http://localhost:3104/api/auth/clear-impersonation -> 200 {"ok":true}
   curl -b b7demoted.jar        http://localhost:3104/api/user/profile              -> 200 as qa-ts-admin2 itself
6. SELECT id,"adminId","targetUserId","endedAt" FROM "AdminImpersonationSession" WHERE "adminId"='qa-ts-admin2';
   -> one row, endedAt NULL, and no reachable code path can ever stamp it.

**Failing test:** __tests__/qa/tenancy-and-security/ts-02-demoted-admin-cannot-clear-actas.test.ts

---

## 8. [SERIOUS] Concurrent act-as starts leave N live audit rows, and Exit revokes only the cookie presented

**Symptom:** An admin double-clicking "Log in as" (or a client retrying a timed-out start) opens several act-as sessions at once. The audit table then reports N overlapping live sessions for one admin, and pressing Exit closes only the one whose id is in the cookie the browser kept — the other cookies, which were transmitted in the other responses, keep validating all four server-side conjuncts until some LATER start happens to sweep them. Separately, an Exit whose request carries no valid claim answers 200 {"ok":true} while closing nothing.

**Cause:** lib/admin/impersonation.ts:226-235 — `prisma.$transaction(async (tx) => { await tx.adminImpersonationSession.updateMany({ where: { adminId, endedAt: null }, data: { endedAt: new Date() } }); return tx.adminImpersonationSession.create({...}); })`. Under Read Committed each concurrent transaction's updateMany sees only the pre-existing set and none sees the others' uncommitted inserts, so all N inserts land live. There is no unique partial index on (adminId) WHERE endedAt IS NULL and no advisory lock. The 200-with-no-close is lib/admin/impersonation.ts:284-286, which returns the clear-cookie response when verifyAdminImpersonationToken yields null.

**Invariant:** lib/admin/impersonation.ts:222-226 — "ONE live act-as session per admin ... without this, replacing/clearing the cookie orphans the previous row — still 'live' in the audit table, revocable only via the old JWT until it expires." And lib/admin/impersonation.ts:34 — closing the row IS the server-side revocation: "every copy of the cookie stops validating on the next request."

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none, db ripplev2_qa_tenancy_and_security.
1. login.sh admin@qa.ripple.local admin ; cp admin.jar /tmp/j1.jar
   (make sure no act-as is live: curl -b /tmp/j1.jar -X POST http://localhost:3104/api/admin/impersonate/exit)
2. for i in 1 2 3; do curl -sS -b /tmp/j1.jar -c /dev/null -X POST -H 'content-type: application/json' \
     -d '{"userId":"qa-ts-plain"}' -o /dev/null -w '%{http_code} ' \
     http://localhost:3104/api/admin/impersonate & done; wait
   -> 200 200 200
3. SELECT "adminId", count(*) FILTER (WHERE "endedAt" IS NULL) AS live FROM "AdminImpersonationSession" GROUP BY 1;
   -> qa-user-admin | 3        (the invariant says 1)
4. curl -sS -b /tmp/j1.jar -X POST http://localhost:3104/api/admin/impersonate/exit -> 200 {"ok":true}; re-run step 3 -> live = 2.
5. Second defect, same jar (it never received a cookie because of -c /dev/null): the Exit at step 4 returned 200 having closed no row at all.
Note: the white-box test ts-07 currently cannot run while several hunt lanes share ripple-qa-db — 93 of 100 connection slots were in use and the Prisma engine answers "PANIC: called Option::unwrap() on a None value" instead of queueing. Run it with your lane alone; the black-box repro above needs no spare slots.

**Failing test:** __tests__/qa/tenancy-and-security/ts-07-concurrent-actas-starts-orphan-live-rows.test.ts

---

## 9. [SERIOUS] The admin fan-out limiter fails OPEN, so a Redis blip removes the ceiling on externally-metered vendor spend

**Symptom:** The six admin inspiration fan-out routes are limited to one call per minute per admin. When Redis is unavailable the limiter disappears entirely: every call is admitted, so an admin holding the refresh button (or a client retrying) drives unbounded RapidAPI / scraper / enrichment work that is metered and billed externally. Nothing tells anyone the ceiling is gone.

**Cause:** lib/rate-limit.ts:128-135 — checkRateLimit fails OPEN unless `failClosed: true` is passed. None of the six fan-out routes passes it: app/api/admin/inspiration/bulk-enrich-creators/route.ts:30, sync-popular-creators/route.ts:43, backfill-mediaurls/route.ts:40, discover-formats/route.ts:26, seed-trend-from-creators/route.ts:33, sync-group-inspiration/route.ts:25.

**Invariant:** lib/portfolio/rate-limit.ts:9-11 states the project's own rule — endpoints that spend real money or infrastructure on each call use failClosed — and applies it. The admin routes that spend the same externally-metered money do not, while the auth routes that spend nothing do.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none. Account qa-ts-scoped-insp (adminCapabilities ["page:inspiration-content"]) from fixtures.mts. Arm the RapidAPI stub off its deliberate 402 default first so a real fan-out would call out:
  curl -X POST -H 'content-type: application/json' -d '{"rapidapi":{"status":200}}' http://localhost:4104/qa/knobs
1. login.sh scoped-insp@qa.ripple.local scoped-insp
2. Redis UP: for i in 1 2 3; do curl -sS -b scoped-insp.jar -X POST -H 'content-type: application/json' -d '{}' -o /tmp/o -w '%{http_code} ' http://localhost:3104/api/admin/inspiration/bulk-enrich-creators; cat /tmp/o; echo; done
   -> 200 {"queued":0} / 429 {"error":"Too many requests. Wait a minute and try again."} / 429
3. docker stop ripple-qa-redis-tenancy_and_security      # THIS lane's own Redis only
4. Repeat the loop eight times -> 200 {"queued":0} eight times out of eight. No 429 at any point.
5. Contrast in the same outage (failClosed limiters): curl -X POST -H 'content-type: application/json' -H 'x-real-ip: 10.4.4.4' -d '{"email":"a19@qa.example.test","password":"Passw0rd!234","name":"a19"}' http://localhost:3104/api/auth/register -> 429; and /api/auth/2fa/start -> 429.
6. docker start ripple-qa-redis-tenancy_and_security
(queued:0 only because the lane has no creators to enrich; the limiter is what is under tes

---

## 10. [MINOR] adminCapabilities and isCreatorEnabled survive the act-as identity swap

**Symptom:** While an admin is acting as a creator, the swapped server session carries the REAL admin's adminCapabilities array and isCreatorEnabled flag under adminRole "USER". No server route reads either field off that object today, so nothing is currently reachable — but the code and its own comment disagree, and the next route that reads session.user.adminCapabilities on a creator path inherits a live privilege leak.

**Cause:** lib/admin/effective-user.ts:119-135 — `const swappedUser: SessionUserShape = { ...(realUser as SessionUserShape), id: target.id, ..., adminRole: "USER", teamMemberships: targetTeamMemberships ?? [] };`. The spread is the leak; SessionUserShape (:34-45) does not declare adminCapabilities or isCreatorEnabled, so TypeScript cannot flag the omission and the fields survive at runtime because lib/auth.ts:583 puts sanitizeGrants(token.adminCapabilities) on session.user.

**Invariant:** lib/admin/effective-user.ts:131-133, in its own words: "The target is never an admin (start + validation both enforce it) and the admin's own privileges must not leak into the acted-as identity." Code and comment disagree for exactly two fields. Map coverage hole 2: no test asserts the grant array is cleared, and the code does not clear it.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104, WORKER_ROLES none. Account qa-ts-admin-grants (adminRole ADMIN AND adminCapabilities ["page:escrow","escrow.adjust","page:manage"]) from fixtures.mts — the column is written independently of adminRole by app/api/admin/admins/route.ts:146-152, so this shape is real.
1. login.sh admin-grants@qa.ripple.local admin-grants
2. curl -b admin-grants.jar -X POST -H 'content-type: application/json' -d '{"userId":"qa-ts-plain"}' http://localhost:3104/api/admin/impersonate -> 200
3. curl -b admin-grants.jar http://localhost:3104/api/user/profile -> the TARGET's row (the swap is live).
4. Read the code, since no route exposes the field: lib/admin/effective-user.ts:119-135 builds swappedUser by spreading ...(realUser as SessionUserShape) and overriding id, name, email, image, role, orgType, onboardingCompleted, isCoachingAccount, adminRole and teamMemberships — adminCapabilities and isCreatorEnabled are not in that list and are not in SessionUserShape (:34-45), so they ride through untouched.
5. Refutation performed (this is why the severity is MINOR): grep -rn "adminCapabilities" app/ lib/ components/ middleware.ts — every reader is either the CLIENT session (app/admin/page.tsx:80, components/layout/Sidebar.tsx:1296, components/layout/AppLayout.tsx:67 — /api/auth/session is NOT swapped) or a fresh DB row read (lib/admin-auth

---

## 11. [MINOR] With no x-real-ip every caller shares one rate-limit bucket, so five registers a minute lock out all signup and password reset

**Symptom:** On any deployment path that does not set x-real-ip, one caller exhausting the register limiter (5 per 60 s) or the forgot-password limiter (3 per 60 s) denies those routes to everybody else, because all of them bucket into the single key "unknown" and those four auth routes are failClosed. Vercel sets the header, so production is correct today; the exposure is one proxy or origin change away.

**Cause:** lib/rate-limit.ts:207-211 getClientIp and middleware.ts:66-74 getIp trust only x-real-ip and fall back to the literal string "unknown". The four failClosed callers key on it: app/api/auth/register/route.ts:67, forgot-password/route.ts:16, reset-password/route.ts:43, verify-email/route.ts:46,:60.

**Invariant:** lib/rate-limit.ts:197-206 — only x-real-ip is trusted, because the leftmost x-forwarded-for entry is client-supplied and rotatable. That choice is safe against spoofing (proven in step 5) and unsafe against a shared-bucket denial; the docblock presents "unknown" as the safe answer and does not name the second half. Map coverage hole 5: nothing covers the x-real-ip-absent case on the failClosed auth routes.

**Repro:** Lane: QA_LANE=tenancy_and_security QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, WORKER_ROLES none. The Next dev server sets no x-real-ip, which is exactly the condition under test — send NO header.
1. for i in 1 2 3 4 5 6 7; do curl -sS -X POST -H 'content-type: application/json' -d "{\"email\":\"e3-c1-$i@qa.example.test\",\"password\":\"Passw0rd!234\",\"name\":\"e3\"}" -o /tmp/o -w '%{http_code} ' http://localhost:3104/api/auth/register; cat /tmp/o; echo; done
   -> 200 x5, then 429 "Too many requests. Try again in 59 seconds." x2
2. A DIFFERENT client, also with no header:
   curl -sS -X POST -H 'content-type: application/json' -d '{"email":"e3-victim@qa.example.test","password":"Passw0rd!234","name":"victim"}' http://localhost:3104/api/auth/register
   -> 429  (the victim is locked out by somebody else's traffic)
3. Same victim WITH its own header: add -H 'x-real-ip: 10.9.9.9' -> 200. Independent bucket.
4. forgot-password: four POSTs with no header -> 200, 200, 200, 429.
5. Spoofing control (this half is CORRECT): rotate -H 'x-forwarded-for: 10.0.0.$i' with no x-real-ip -> all 429 from the same "unknown" bucket.

---

## 12. [BLOCKER] An act-as admin can clear, or re-point, a creator's Discord identity

**Symptom:** An admin in a View-as session destroys the creator's Discord link. Their auto-editing gate, /paid channel resolution and claim/withdrawal eligibility all key off discordUserId, so clearing it silently revokes them; the OAuth start route under the same session mints a link state in the creator's name, so the ADMIN's own Discord snowflake can be claimed onto the creator's row.

**Cause:** app/api/discord/link/route.ts:309 (DELETE), app/api/oauth/discord/link/route.ts:82 (start), app/api/oauth/discord/link/callback/route.ts:210 (callback) all take their user id from requireSession(), which serves the IMPERSONATED user's id (lib/session.ts:15-24), and none of the three calls guardAdminImpersonation(). 106 route files under app/api do, including app/api/auth/change-password/route.ts:43-46.

**Invariant:** An act-as session may READ as the target and must never WRITE the target's identity (lib/admin/impersonation.ts).

**Repro:** Lane discord_notifications (QA_PORT=3101 QA_STUB_PORT=4101), db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs, no worker. EXECUTED: (1) qa.sh tsx scratchpad/qa-hunt/discord-notifications/setlink.ts qa-user-creator-journey 900000000000013001. (2) The lane has 2FA on, so trust a device first: qa.sh tsx .../trustdevice.ts admin@qa.ripple.local -> prints rc_device=<jwt>; then POST /api/auth/callback/credentials with admin@qa.ripple.local / qa-ripple-123 and that cookie -> 302 /dashboard. (3) POST /api/admin/impersonate {"userId":"qa-user-creator-journey"} -> 200 {"ok":true,...}. (4) GET /api/discord/link -> 200 {"linked":true,"linkedAt":"2026-09-06T00:17:49.259Z"} (the CREATOR's state; the admin has none). (5) DELETE /api/discord/link {"confirm":"DISCONNECT"} -> 200. (6) .../setlink.ts qa-user-creator-journey READ -> {"discordUserId":null,"discordLinkedAt":null}.

**Failing test:** __tests__/qa/discord-notifications/dn-13-act-as-admin-rewrites-the-creators-discord-link.test.ts

---

## 13. [SERIOUS] The weekly-goal Discord auto-ping toggle can never fire

**Symptom:** A community leader turns on 'ping weekly goals' on the Alerts page and no member is ever pinged. Every sibling alert type (roadmap, to-do, campaign changes) works.

**Cause:** lib/notification-service.ts:496-505 — notifyWeeklyGoalReminder takes no orgId and calls maybePingCreatorAlert without one; lib/alerts/auto-ping.ts:263-265 returns 0 immediately on a missing orgId ('FAIL SAFE'). WeeklyGoal.brandId exists and worker/weekly-goal-reminders.ts:31-39 already filters on it but never selects or threads it at :66 / :79; the to-do sweep passes orgId at worker/creator-todo-reminders.ts:169.

**Invariant:** A routable alert type whose auto-ping toggle the UI offers must be able to fire (WEEKLY_GOAL_DUE / WEEKLY_GOAL_OVERDUE are in lib/alerts/alert-routing.ts:161-162 and therefore in buildRoutingMatrix).

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping (sweeps invoked directly with an injected now, no worker), no stub knobs. Seed one COMMUNITY org with a DISCORD CampaignMessaging whose alertRouting enables autoPing target 'creators' for BOTH weekly-goal-due and todo-due, a CreatorApprovalChannel mapping for the member, a BrandMembership, one CreatorTodo and one WeeklyGoal both due 2026-09-10. Run runCreatorTodoReminders(NOW) then runWeeklyGoalReminders(NOW) and count POSTs to /discord/api/v10/channels/<id>/messages at http://localhost:4101/qa/recorded. Result: the to-do sweep posts 1 embed, the weekly-goal sweep posts 0, and BOTH wrote their in-app rows (TODO_DUE and WEEKLY_GOAL_DUE) — so the difference is the ping alone.

**Failing test:** __tests__/qa/discord-notifications/dn-02-weekly-goal-autoping-is-dead.test.ts

---

## 14. [SERIOUS] Auto-ping resolves the org's ARCHIVED Discord connection, so every creator alert ping stops silently

**Symptom:** An org whose original master campaign was archived and re-created has two DISCORD rows. The nightly digest keeps arriving through the live one while every to-do / roadmap / campaign-change Discord ping stops. Because archiving is how a connection is rotated, the archived row commonly holds a token the current ENCRYPTION_KEY no longer decrypts, and the failure is swallowed.

**Cause:** lib/alerts/auto-ping.ts:51-65 — orgDiscordConnection uses findFirst with NO archivedAt filter and NO orderBy, while lib/community/discord-digest.ts:594-603 filters campaign.archivedAt null and orders campaign.createdAt asc, calling that 'the deterministic oldest-live-master pick'. The decrypt failure is swallowed at auto-ping.ts:83-84 (catch { return false; }).

**Invariant:** One question, one answer — both resolvers must name the same Discord connection for an org.

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Seed a COMMUNITY org with TWO master campaigns (brandId===userId===org): first, created 2026-01-01 and archivedAt 2026-06-01, with a DISCORD CampaignMessaging whose botAccessToken is 'not-a-valid-ciphertext' and a channel mapping; second, created 2026-06-01, live, with an encrypt()ed token and its own mapping. Then: resolveOrgDiscordConnection(org) returns the LIVE guild (800000000000000031) — control — while notifyTodoReminder({orgId: org, ...}) returns ok and posts ZERO embeds to the stub.

**Failing test:** __tests__/qa/discord-notifications/dn-03-autoping-resolves-archived-connection.test.ts

---

## 15. [SERIOUS] A failed 'Send digest now' deletes the cron's per-day marker, so the member gets today's digest twice

**Symptom:** The 08:00 cron delivers a member's digest and stamps the day. A leader clicks 'Send digest now', Discord 500s, and the catch nulls discordDigestSentDay unconditionally — destroying a marker the cron owned. Any later tick that day delivers the same digest again.

**Cause:** worker/daily-discord-digest.ts:186-192 — the claim release updateMany matches on discordDigestSentDay === todayDay regardless of WHO stamped it, and :165-172 makes the force claim unconditional so a manual re-send re-stamps a day the cron already owned.

**Invariant:** One member, one digest, one day — the marker is the only per-day guard once the Redis cron lock is released (:157-158 calls it 'defense in depth').

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping (runDailyDiscordDigest called directly with an injected now = 2026-09-10T08:00:00Z), stub knob armed on THIS lane only: curl -X POST -d '{"discord":{"status":500}}' http://localhost:4101/qa/knobs. Seed a COMMUNITY org with a DISCORD connection, one member with discordDigestEnabled and a channel mapping, and one open WeeklyGoal (one of the five sections that make hasContent true). Then: (1) runDailyDiscordDigest(NOW) -> sent 1, one embed, discordDigestSentDay === dayIndex(NOW). (2) arm discord 500; runDailyDiscordDigest(NOW, {force:true, brandId}) -> errors 1, sent 0. (3) clear the knob; runDailyDiscordDigest(NOW) -> sent 1 AGAIN and a second embed at the stub.

**Failing test:** __tests__/qa/discord-notifications/dn-04-force-digest-failure-destroys-the-cron-marker.test.ts

---

## 16. [SERIOUS] 'Send digest now' has no rate limit, cooldown or idempotency: a double-click doubles the roster's digests

**Symptom:** POST /api/brand/messaging/discord/send-digest-now runs the whole sweep for the org inline with force:true, which is exactly what removes the per-day marker guard. Two POSTs — a double-click, a browser retry on a slow inline response, or two leaders of the same org — deliver every member's digest twice within a second, up to DIGEST_SENDS_PER_RUN_CAP = 1000.

**Cause:** app/api/brand/messaging/discord/send-digest-now/route.ts:18-28, with worker/daily-discord-digest.ts:165-172 dropping the once-a-day precondition under force.

**Invariant:** One member, one digest, one day — and the rule this subsystem otherwise follows, that a fan-out trigger a human can repeat is bounded by something other than the human (/trending takes a 300 s Redis NX cooldown, lib/discord/commands/handle.ts:656-666; POST /api/editor/withdrawals is 5/hour).

**Repro:** Lane discord_notifications, db ripplev2_qa_discord_notifications, WORKER_ROLES=housekeeping, no stub knobs. Seed a COMMUNITY org with a DISCORD connection and THREE members, each with discordDigestEnabled, a channel mapping and an open WeeklyGoal. Fire the route body twice at once: await Promise.all([runDailyDiscordDigest(NOW,{force:true,brandId}), runDailyDiscordDigest(NOW,{force:true,brandId})]). Measured: 6 embeds for a 3-member roster. The route source (comments stripped) contains no rateLimit / cooldown / withCronLock / setNX / acquireLock.

**Failing test:** __tests__/qa/discord-notifications/dn-09-send-digest-now-has-no-cooldown.test.ts

---

## 17. [MINOR] Two docblocks promise a digest fallback channel the code deliberately does not have

**Symptom:** resolveDigestChannelId returns mapping?.channelId ?? null with no fallback, and says why: 'Deliberately does NOT fall back to the org's shared channelId/feedbackChannelId — a personal digest must never land in a channel other members can read (Codex HIGH: shared-fallback IDOR/privacy)'. Two other comments describe the shape that review removed, and worker/daily-discord-digest.ts disagrees with itself 130 lines apart.

**Cause:** worker/daily-discord-digest.ts:14-16 and lib/community/discord-digest.ts:473-474, against lib/community/discord-digest.ts:628-649. The worker's own inline comment at :148 is correct.

**Invariant:** The digest's destination is the per-creator mapping and nothing else — stated once, in code, and not contradicted in prose.

**Repro:** Lane discord_notifications (no database or stub needed for the source half; the behavioural half uses the lane DB). Behaviour: resolveDigestChannelId({messagingId:'qa-dn12-no-such-messaging', ...}, 'qa-dn12-unmapped-creator') -> null, and no CreatorApprovalChannel row is written. Source: strip comment markers from worker/daily-discord-digest.ts and lib/community/discord-digest.ts, flatten the newlines (BOTH stale sentences wrap across lines) and match /\b(else|or) the org's (shared )?fallback\s+channel/i -> worker/daily-discord-digest.ts ~line 15 and lib/community/discord-digest.ts ~line 474.

**Failing test:** __tests__/qa/discord-notifications/dn-12-digest-docblocks-promise-a-fallback-channel.test.ts

---

## 18. [BLOCKER] Seven days after signing up, every editor route redirects to the creator pricing wall — an editor must buy a creator plan to deliver claimed work or reach their earnings

**Symptom:** An approved editor whose ONLY change is the clock — trialEndsAt one minute in the past, nothing else touched — is force-redirected from all six /editor/** routes to /pricing/decide, on every navigation. An editor holding claimed jobs cannot deliver them (so they forfeit), cannot open /editor/earnings, and cannot request a withdrawal, until they purchase a creator subscription they never asked for. The trial itself was minted silently at signup (see journey-14).

**Cause:** components/layout/TrialGate.tsx:59-66 redirects every authenticated non-BRAND account whose GET /api/user/plan payload carries needsDecision to /pricing/decide; lib/trial-gate.ts:407 needsTrialDecision keys on trialDecisionMade, stripeSubscriptionId, plan===ADMIN and the clock alone — TrialGateUser carries no editor signal, and EditorProfile is never consulted. The trial itself is minted for every account by app/api/auth/register/route.ts.

**Invariant:** An approved editor's ability to deliver work they have already claimed, and to reach money they have already earned, never depends on a creator subscription. Money owed to somebody is not a paywall lever.

**Repro:** Same lane and same approved editor as journey-02, no stub knobs. Then move the clock — an injected value rather than a wall-clock wait: prisma.user.update({ where:{ id: <editor id> }, data:{ trialEndsAt: new Date(Date.now() - 60_000) } }). Re-request the same six routes: /editor/onboarding, /editor/dashboard, /editor/jobs, /editor/assignments, /editor/earnings, /editor/settings. All six land on http://localhost:3104/pricing/decide. Driver: <scratch>/qa-hunt/journey/pE2-editor-workspace.mts (phase "I"); transcript e2-workspace.log.md lines 623-935; capture shots/e2-workspace-I-jobs-1440.png.

**Failing test:** __tests__/qa/journey/j-03-editor-trial-clock-locks-the-workspace.test.ts

---

## 19. [BLOCKER] The boosted wizard tells every creator their partner call is already booked, and the booking link can never render

**Symptom:** On step 6 of the boosted UGC-deal wizard, a brand-new creator who has never spoken to anybody is told their partner call is marked as booked. Because the honest copy and the "Open the booking calendar" link live in the other branch of the same ternary, the creator is never given a way to book the call — and the call is what attaches their accounts and starts boosting (creator self-connect on a boosted deal is refused by lib/connected-account/campaign-bind-guard.ts). The deal is created, the creator believes the call is done, and the boosted rail never starts.

**Cause:** components/campaigns/wizard/StepPartnerCall.tsx:117-118 — `const callRequired = preview?.blockedReason === "PARTNER_CALL_REQUIRED"; const attested = preview !== null && !callRequired;`. PARTNER_CALL_REQUIRED was removed from BoostRefusalReason on 2026-08-31 (lib/plan/boosted-campaign-billing.ts:311, and its status entry at app/api/campaigns/[id]/boost/route.ts:80), so no code path can emit it: callRequired is permanently false and attested permanently true. The response carries the fact on a different field, `partnerCallRequired`, which this component never reads.

**Invariant:** The product never asserts that a human interaction happened when its own data says it has not, and the way to book that interaction stays reachable while it has not happened.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. As any creator (journey-creator@qa.ripple.local / journey-pass-123, or any seeded one), go to http://localhost:3104/campaigns/new, choose the BOOSTED radio (input[type=radio][value="BOOSTED"]), then Continue through 2/7 name, 3/7 hashtags, 4/7 daily limit, 5/7 pay. Step 6/7 renders the claim above on an account whose User.partnerCallBookedAt is NULL. Confirm the endpoint the step just called disagrees: fetch(`/api/campaigns/${id}/boost`) returns {"blockedReason":null,"partnerCallRequired":true,"partnerCallBookingUrl":"https://calendar.app.google/…"}. Driver: <scratch>/qa-hunt/journey/p4b-wizard.mts with J_KIND=boosted; transcript c4b-wizard-boosted.log.md screen 66-w6; the API bodies are in c5-boost.log.md.

**Failing test:** __tests__/qa/journey/j-05-partner-call-claimed-booked.test.ts

---

## 20. [SERIOUS] The boosted wizard sells a trialing creator three included deals; the server caps a trial at one

**Symptom:** A trialing creator is shown "3 left of 3 included" on step 1 of the boosted wizard and again on the step 7 review, so they walk all seven steps for a second and third boosted deal. The server refuses the second with 403. They have set up a deal they cannot boost, and the number that led them there was on a purchase surface.

**Cause:** components/campaigns/BoostedDealCostSummary.tsx:88 `const included = planKnown ? includedBoostedCampaigns(plan) : 0` reads the plan TABLE (lib/plan/boosted-campaigns.ts:324, MAX: 3) with the trial's EFFECTIVE plan, while the enforced entitlement is TRIAL_BOOSTED_CAMPAIGN_CAP = 1 applied in boostedCampaignAllowance (lib/plan/boosted-campaigns.ts:495) and refused as TRIAL_BOOST_CAP (lib/plan/boosted-campaign-billing.ts:538). TRIAL_INCLUDED_BOOSTED_CAMPAIGNS (lib/credits/trial-grant.ts:80), the constant recording the owner's "one included with their trial", has no reader anywhere in the tree — it is exported from lib/credits/index.ts:165 and consumed by nothing.

**Invariant:** The number a purchase surface shows is the number the charge path enforces.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. As a TRIALING creator (journey-creator@qa.ripple.local / journey-pass-123 — stored plan MAX, trialEndsAt +7d, no stripeSubscriptionId): open http://localhost:3104/campaigns/new, pick BOOSTED — step 1 shows "3 left of 3 included". Create two deals. Then, in the browser session: fetch(`/api/campaigns/${first}/boost`) -> 200 {"entitledCount":1,"remainingIncluded":1,"ceilingCount":1}; fetch(`/api/campaigns/${first}/boost`,{method:"POST",body:"{}"}) -> 200 {"chargedCredits":0,"withinInclusion":true}; fetch(`/api/campaigns/${second}/boost`,{method:"POST",body:"{}"}) -> 403 {"error":"Your trial includes 1 boosted campaign. Upgrade to Pro or Max to boost more.","reason":"TRIAL_BOOST_CAP","upgradeRequired":true}. Driver: <scratch>/qa-hunt/journey/p5-boost.mts; transcript c5-boost.log.md.

**Failing test:** __tests__/qa/journey/j-04-trial-boosted-inclusion-copy.test.ts

---

## 21. [SERIOUS] Every editor signup silently mints a 7-day MAX creator trial and grants 27.5 credits

**Symptom:** A person who arrives at /editors to take editing work and registers through the editor-framed signup is given a creator trial they never asked for: User.trialEndsAt +7 days, plan MAX, and a CreditLedgerEntry GRANT of 27.5 credits (refType TRIAL, memo "7-day MAX trial: 5 edits + 15 boosted platform-posts"). Nothing on any editor screen mentions it. It is spendable creator value handed to every editor application, and its expiry is what arms journey-03.

**Cause:** app/api/auth/register/route.ts mints the trial for every account it creates, with no branch on the arrival path — the editor arrival is recognised in the UI only (app/register/page.tsx reads callbackUrl === "/become-editor" to change the eyebrow and the sign-in link) and is never sent to the server. lib/credits/trial-grant.ts funds it through the real grant path.

**Invariant:** A trial is granted to somebody who asked for the product it trials. An editor application is not a creator subscription request, and nothing spendable is created on an account without telling its owner.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. Register through the editor path only: open http://localhost:3104/editors, follow "Apply" to /become-editor, which redirects to /register?callbackUrl=%2Fbecome-editor (eyebrow "EDITOR SIGN-UP"). Register journey-editor@qa.ripple.local / journey-pass-123 and verify with the code from User.verificationCode. Then read the lane DB: prisma.user.findUnique -> {plan:"MAX", trialEndsAt:"+7d", trialDecisionMade:false}; prisma.creditLedgerEntry.findMany({where:{userId}}) -> one GRANT, amountCredits 27.5, refType TRIAL, idempotencyKey credit-trial-grant:<accountId>. Driver: <scratch>/qa-hunt/journey/pE1-editor-signup.mts and q3.mts; transcript e1-signup.log.md.

---

