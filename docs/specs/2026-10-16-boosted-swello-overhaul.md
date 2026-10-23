# Boosted posting through Swello: overhaul spec (2026-10-16)

Source of truth for the build-integrate-verify run. Every unit reads this file.

## 1. Owner's words (verbatim, 2026-10-16)

> you didnt fix ripple posting

> it's still not sending swello, do you have the api docs

> I need you to fix posting

> I already approved it but it went back into this state

> even when I try to schedule ahead it gives me this problem  (toast: "This post is managed by its publishing provider. Reload before changing its schedule or media.")

> When I hit "Require Approval," it gives me this toast notification error for some reason, but "Require Approval" is not tied to Swello at all.

> then when I try to change the this happens  (toast: "Swello edit refused: GROUP_NOT_CONFIRMED")

> it's usually supposed to tell me when each post is going up on each platform

> this used to work, what happened

> I needed you to run a full team of agents to do a comprehensive review and debugging of this posting feature with boosted campaigns and boosted posting with Swello, because none of the stuff should be happening. All these cases should have been tested for, fixed, and thought about. I need you to do a comprehensive review, and then have a team of agents debug everything and make sure everything is working in the correct way. Handle all the edge cases. Do full testing: end-to-end, unit test, whatever. This should not be happening. This feature has been live for a while now.

> Even without approval, it should still schedule it with Swello, and then, obviously, if it's not approved, don't post it. That should be the gate. It should not send the thing to Swello for the time after it's been approved, because if there's a long approval thing, obviously the 3-hour window will already have passed, and then the scheduled time won't work.

> also im pretty sure it's 6 hours between each post not 3   (resolved: 6h = spacing between boosted posts on one account; 3h = owner's own lead-time rule from 2026-08-31; both stay)


## 2. The owner's rule (NEW MODEL, replaces the old one)

OLD (wrong): a held (PENDING_APPROVAL) boosted post is selected for Swello and submitted only when approval releases it. A long approval lets the 3-hour lead pass, so the post can never go out.

NEW (required):
1. SAVING a boosted post through ANY door (POST /api/posts, the planner slideout create form / blank-draft finalize, PATCH reschedule of a held or never-sent post, batch-plan rows that carry a time and accounts, Drive import, the composer) schedules it with Swello IMMEDIATELY (authorization + dispatch -> SwelloOperations, POST /v1/schedule), whether or not it needs approval.
2. APPROVAL is only the posting gate. Approving a held boosted post that is already at Swello sends NOTHING new to Swello: it moves the Ripple row PENDING_APPROVAL -> SCHEDULED (targets too) and keeps the Swello schedule. The approval paths (handleApprovalDecision in lib/messaging/index.ts for self-approve, brand /approve, review link, Discord/Slack) must accept a held row whose publishTransport is SWELLO (or SWELLO_PENDING) instead of refusing it.
3. APPROVAL DEADLINE: a held boosted post that is still not approved when Swello's lock window is about to start is CANCELLED at Swello (DELETE /v1/schedule/{content_id}), its credits refunded, and the creator notified. Deadline = (earliest remoteScheduledFor across the post's SCHEDULE operations) minus 3h (owner 2026-10-17: "if permission is not giving until 3 hours before posting time then u can cancel swello"; was 2h15m). Swello locks 2h before the JITTERED time, so the 2-minute sweep has a full hour. While Swello's time is unknown the requested time minus the full 60-minute jitter is used, so a held post saved less than about 4h ahead is already past its cutoff at save: the save answers `approvalTooLate: true` and says plainly that it cannot be approved and will be taken off the schedule within minutes, and the planner chip reads "Too late to approve · coming off the schedule", never an "approve by" time in the past. Run it inside the existing 2-minute pending sweep (lib/swello/retry-pending-drive.ts, cron 'swello-drive-pending-retry') or a sibling function it calls; no new worker/index.ts wiring for this unit.
4. Approval AFTER the deadline (post already cancelled for no approval): refuse the approval with a clear sentence and code BOOSTED_APPROVAL_TOO_LATE: "Approval came after the deadline, so this post was taken off the schedule. Pick a new time." Rescheduling it (>= 3h ahead) schedules it with Swello again (new revision) and it stays held.
5. A brand DENIAL (reject) of a held boosted post at Swello cancels it at Swello and refunds.
6. Credits: charged when it is scheduled with Swello (as today, at authorization). Refunded on cancellation for no approval, on denial, and on any terminal refusal where nothing was posted.
7. The creator always sees where a held post is: per-platform times from Swello as soon as it is scheduled, plus a chip "Waiting for approval · approve by <deadline in ET>" on the planner row and the slideout.
8. The creatorRequireApproval toggle is a Ripple setting, NOT a Swello one: it must never answer the transport-owned 409. Turning it OFF on a held boosted post at Swello releases it (same as Approve). Turning it ON on a SCHEDULED boosted post that is at Swello and not yet inside the deadline holds it (PENDING_APPROVAL) without touching Swello; inside the deadline, refuse with an honest sentence.

Keep: the owner's 3-hour lead door (lib/scheduling/lead-time.ts BOOSTED_MIN_LEAD_MS) and the 5-minute post-door pipeline grace; Swello spacing (6h, from capabilities, fallback 6); premium rows never publishable by a legacy rail (PFM, BullMQ publish-post, Sheets, per-target retry); editor-owned accepted cuts are valid video (lib/swello/post-video-owner.ts); the slideout 'commitOnDone' date cell; brand-gated posts still need the brand.


## 3. Swello scheduling API (the owner's docs, authoritative)

Base https://api.swello.ai. GET /v1/creators (accounts {id, username, platform, schedulable, unschedulable_reason, facebook_linked}). POST /v1/schedule: one video to 1-10 accounts. PATCH /v1/schedule/{content_id} {scheduled_for, caption}: re-jitters, re-runs lock+lead checks. DELETE /v1/schedule/{content_id} -> {object 'cancellation', changed[], unchanged[] with reason (e.g. already published), warnings incl. partially_applied}; cancelled posts stay with status cancelled. GET /v1/posts?status=scheduled|failed|all&since.
POST body: accounts (required), video_url (required, https, direct file, <=512MB, fetched once), caption (required, hashtags inline), scheduled_for (required, ISO 8601 with offset), title (YouTube only; default first caption line cut at 95 chars), facebook_crosspost (Instagram only), sound_url (TikTok), source_url, force (resend the identical body with true to pass warnings). NOT documented: platforms, client_reference, idempotency key. A duplicate POST creates a second real post: after a timeout, check GET /v1/posts?status=scheduled before retrying.
Response: data.object 'schedule', content_id, video, warnings, posts[] {id, platform, account, account_id, status 'queued', scheduled_for (jittered), requested_for, jitter_minutes, post_date (Eastern), facebook_crosspost}. Post object: id, platform, account, content_id, status, scheduled_for, posted_at, url, caption, stats, failure_reason. Statuses: queued/assigned/in progress = scheduled; posted; failed/cancelled. failure_reason: media_rejected, account_unavailable, platform_rejected, stale, device_error. Polling only (15-30 min, ~5 min cache). Rules: US Eastern; jitter up to +/-60 min per account; window 08:00-02:00 ET (warning outside, still posts); min lead 2h (scheduled_too_soon); max 120 days; two posts on one account within 6h = forceable posts_too_close warning; lock window 2h before the jittered scheduled_for (423 locked). 409 needs_confirmation warnings: posts_too_close, outside_posting_window, drive_url, facebook_not_linked, duplicate_video. Errors {error:{code,message}}: 400 no_accounts, too_many_accounts, unknown_account, account_unschedulable, missing_caption, invalid_scheduled_for, scheduled_in_past, scheduled_too_soon, scheduled_too_far, video_unreachable, video_not_a_file, video_too_large; 401 unauthorized; 404 not_found; 409 needs_confirmation; 423 locked; 429 rate_limited (Retry-After); 503 temporarily_unavailable (retry after 30s, not billed). 120 req/min, 100k/month; one request per account per scheduling call.

## 4. Verified defects (comprehensive review, 9 agents, batch-verified)

### B1 [BLOCKER] Approving a held boosted post that is under 3h from its slot (or past it) reports success. Authorization then refuses LEAD_TIME, the result is dropped, and the sweep FAILs the post within 2 minutes.

- Files: lib/messaging/index.ts, app/api/posts/[id]/self-approve/route.ts, app/api/posts/[id]/route.ts, lib/swello/authorization.ts, lib/swello/retry-pending-drive.ts
- Scenario: NEW_POST_REQUIRE_APPROVAL=true holds every planner-created boosted post. The creator or brand approves when the slot is past or less than 2h55m away. A past slot is moved to now+5 min (now+30 min via the review link). A future slot under 3h keeps its time. The claim commits SCHEDULED + SWELLO_PENDING. submitReadySwelloPost returns BLOCKED LEAD_TIME. Only REFUSED is even logged. self-approve returns {ok:true}. The next 2-minute sweep sets FAILED with the 'pick a later time' notice. On reschedule, the post is re-held to PENDING_APPROVAL, so the owner must approve again. This matches '2099 format': FAILED, SWELLO_PENDING, scheduledAt = approval + 5 min, 0 ops. It also fits the 2-day gap with zero SwelloOperations, since every post that did reach Swello had creatorRequireApproval=false.
- Evidence: lib/messaging/index.ts:611-616 `newScheduledAt = scheduledTimePassed ? new Date(Date.now() + APPROVAL_PUBLISH_BUFFER_MS) : null` (no boosted lead branch). :896-898 `if (swello.status === "REFUSED") console.warn(...)`: BLOCKED/DISABLED are dropped with no PostLog. self-approve/route.ts:153 `return NextResponse.json({ ok: true })`. retry-pending-drive.ts:74-82 FAILs when `scheduledAt - now < BOOSTED_PIPELINE_MIN_LEAD_MS`, and :85-86 FAILs on BLOCKED LEAD_TIME. The PATCH release guard covers only past-due: app/api/posts/[id]/route.ts:3396 `(newDate ?? post.scheduledAt).getTime() <= Date.now()`. So a 'Require approval' untick at now+1h also releases into a certain FAIL. reschedule-never-sent.ts:97-100 re-holds when creatorRequireApproval is still true.
- Fix: Add one shared boosted-release predicate (lead >= BOOSTED_PIPELINE_MIN_LEAD_MS after any buffer), used by handleApprovalDecision (all doors) and by the PATCH release (widen releasesBoostedPastDue to under now+3h). Refuse with BOOSTED_MIN_LEAD_TIME + earliestAt before the claim, and leave the post PENDING_APPROVAL. Return the Swello submit status from DecisionResult and log BLOCKED/DISABLED.
- Test: Unit test (approve-sheet-handoff style, with real authorization lead logic): a premiumRail PENDING_APPROVAL post at now-1h and another at now+1h. Expect success:false with a lead-time error, row still PENDING_APPROVAL, transport null. Today: success:true, SCHEDULED/SWELLO_PENDING, then FAILED by retryPendingDriveSwelloPosts. PATCH test: {creatorRequireApproval:false} at now+1h returns 400 BOOSTED_MIN_LEAD_TIME.

### B2 [BLOCKER] A boosted post whose Swello op was REFUSED (send-time slot refusal or NOT_RECEIVED) is a dead end. The notice says 'Choose a new time', but reschedule returns GROUP_NOT_CONFIRMED, cancel returns INVALID_GROUP, and the charge is never refunded.

- Files: lib/swello/remote-edit.ts, lib/swello/remote-cancellation.ts, lib/swello/unknown-schedule-reconciliation.ts, lib/swello/dispatcher.ts, lib/swello/reschedule-never-sent.ts, app/api/posts/[id]/route.ts
- Scenario: The dispatcher's send-time boostedSlotRefusalNow refuses, or the UNKNOWN reconciler settles NOT_RECEIVED. refuseSwelloScheduleInTx sets the op to REFUSED and the target and post to FAILED, and publishTransport stays SWELLO. The creator gets 'Choose a new time for your Boosted post'. PATCH {scheduledAt} goes to editRemoteSwelloPost, which refuses GROUP_NOT_CONFIRMED. The never-sent path needs SWELLO_PENDING and zero ops. DELETE gets INVALID_GROUP. When only some ops are refused (1 REFUSED, 2 RECEIPT_CONFIRMED), the live siblings can be neither edited nor cancelled.
- Evidence: dispatcher.ts:122-133 sends the notice 'Choose a new time for your Boosted post'. unknown-schedule-reconciliation.ts:102 `state: "REFUSED"`, and no publishTransport change. remote-edit.ts:81 `op.state !== "RECEIPT_CONFIRMED" ... refuse("GROUP_NOT_CONFIRMED")`. remote-cancellation.ts:58 allowed states exclude REFUSED, so `refuse("INVALID_GROUP")`. reschedule-never-sent.ts:90 `swelloOperation.count > 0 return false`, and :99 CAS requires SWELLO_PENDING. route.ts:1834-1838 is the never-sent branch, gated on SWELLO_PENDING.
- Fix: Give a group whose SCHEDULE ops are all REFUSED (with no remote ids) a reschedule path: refund, then re-authorize as a new revision. Let cancellation treat REFUSED siblings as already not live.
- Test: PATCH and DELETE route tests on a post with status FAILED, transport SWELLO, and one SCHEDULE op REFUSED with null remote ids. Today: 409 GROUP_NOT_CONFIRMED and INVALID_GROUP. After the fix: resubmitted, or cancelled with a refund. Also a mixed [REFUSED, RECEIPT_CONFIRMED] cancel.

### B3 [BLOCKER] Swello's documented definitive errors (400 validation codes, 401, 404, 429, 503) are recorded as UNKNOWN on both POST and PATCH. The post is never retried and the creator is never told. Resolution depends on an undocumented client_reference filter. PATCH UNKNOWN then blocks every later edit and cancel with MUTATION_PENDING.

- Files: lib/swello/dispatcher.ts, lib/swello/remote-edit.ts, lib/swello/unknown-schedule-reconciliation.ts, lib/swello/client.ts
- Scenario: POST /v1/schedule returns 503 temporarily_unavailable (docs: retry in 30 s, not billed), 429, or 400 such as video_unreachable or account_unschedulable (no post created). The op stays UNKNOWN and the post stays SCHEDULED/SWELLO. Edit is refused GROUP_NOT_CONFIRMED. After 30 min the reconciler queries GET /v1/posts?client_reference=..., a parameter the owner's docs do not list. If Swello ignores it, the page returns more than 1 row and the op stays unresolved forever. For PATCH, a 400 or 503 leaves state UNKNOWN, and every later different edit and every cancel throws MUTATION_PENDING.
- Evidence: dispatcher.ts:170-175 `// All other errors remain uncertain` (only isConfirmationRequired is special-cased). unknown-schedule-reconciliation.ts:47 `client.posts({ client_reference: op.clientReference, status: "all", limit: 500 })`. remote-edit.ts:141 `let state = "UNKNOWN"`, and :147 maps only 423 locked. remote-edit.ts:114 and remote-cancellation.ts:68 refuse MUTATION_PENDING. The edit-cancel lens reproduced this with a scratch vitest (400 scheduled_too_soon gives UNKNOWN, then MUTATION_PENDING). __tests__/qa/swello/dispatcher.db.test.ts:72 pins 'HTTP%s remains UNKNOWN'.
- Fix: Map documented error envelopes (400 codes, 401, 404) to REFUSED with refusalCode and a notification. Treat 429/503 as retryable after a GET status=scheduled&since check. Keep UNKNOWN only for timeouts and transport loss. Match the reconciler on documented fields.
- Test: Dispatcher test: fetch returns 400 {error:{code:'video_unreachable'}}. Expect op REFUSED, target FAILED, notification sent. remote-edit-service test: patch rejects 503 temporarily_unavailable. Expect REFUSED, and a later edit is allowed.

### B4 [MAJOR] Every newly sent boosted post refuses Change Time and Cancel with raw 'Swello edit refused: GROUP_NOT_CONFIRMED' until a background receipt pass confirms it. That pass sits behind two env flags and behind a successful creators import, and it scans an unbounded feed.

- Files: lib/swello/remote-edit.ts, lib/swello/remote-cancellation.ts, lib/swello/account-sync.ts, lib/swello/receipt-reconciliation.ts, lib/swello/operation-journal.ts
- Scenario: 'No more hunting': 3 ops RECEIPT_PENDING at 19:07Z, each with content_id and post id already known. Change Time is refused. RECEIPT_CONFIRMED is written only by reconcileObservedSwelloReceipts. That runs inside runSwelloAccountSync only when SWELLO_ACCOUNT_SYNC_ENABLED and SWELLO_RECEIPT_RECONCILIATION_ENABLED are both true, and only after creators() and syncVerifiedSwelloAccounts succeed (a throw there skips receipts and the unknown pass). It pages status=all with no since bound, under a 6-request budget. Confirmation also re-checks present-tense dispatch eligibility (SCOPE_CHANGED). The status observer reads only RECEIPT_CONFIRMED, so a group that is never confirmed also never shows as posted.
- Evidence: remote-edit.ts:81 requires RECEIPT_CONFIRMED + receiptConfirmedAt. remote-cancellation.ts:67 `if (!confirmed.length && !pristineOnly) return refuse("GROUP_NOT_CONFIRMED")`. account-sync.ts:11 and :22 are the flag gates. :14-21 run creators and import before receipts. receipt-reconciliation.ts:37 `client.posts({ status: "all", limit: 500, ...cursor })`. route.ts:1871 returns the raw error.message. Production env flags were not read, so whether they are on is unverified. The strict-schema and SCOPE_CHANGED sub-claims come from the confirmation lens (a probe showed the schema rejects snapshot rows). I did not re-run that probe.
- Fix: Treat the validated POST receipt (remote ids present) as editable and cancellable, or confirm from it. Run receipt reconciliation on its own cron, isolated from the import, bounded by since, and parsing rows one at a time. Map GROUP_NOT_CONFIRMED to plain retry copy.
- Test: remote-edit-service: a group of RECEIPT_PENDING ops with remote ids, edit scheduledAt to now+5h. Today: GROUP_NOT_CONFIRMED. After the fix: PATCH issued. account-sync: creators() throws. Expect receipts still reconciled.

### B5 [MAJOR] The 'Require approval' toggle (and reschedule) on any post with a non-null publishTransport returns the misleading 409 'managed by its publishing provider. Reload...'. SCHEDULED + SWELLO_PENDING rows, which never sent anything, cannot be rescheduled or held at all.

- Files: app/api/posts/[id]/route.ts, lib/swello/post-mutation-policy.ts, components/posts/PlannerSlideout.tsx, app/api/posts/[id]/__tests__/reschedule-never-sent-pending.test.ts
- Scenario: The owner flips Require approval on a SWELLO or SWELLO_PENDING post. The slideout sends {creatorRequireApproval}. The route allows only remote-edit fields (for SWELLO), pending cancel, the FAILED never-sent reschedule, or planner fields, so it returns 409 with schedule/media copy. A SCHEDULED + SWELLO_PENDING row (BLOCKED or DISABLED submit) with a later scheduledAt gets the same 409 ('even when I try to schedule ahead'). The only way out is to wait for the sweep to FAIL it.
- Evidence: route.ts:1863 `if (post.publishTransport !== null) {`, and :1881 `if (!isPlannerOnlyPostMutation(parsed.data)) return postTransportConflictResponse();`. post-mutation-policy.ts:2 PLANNER_FIELDS has no creatorRequireApproval or scheduledAt. :12 holds the message. route.ts:1836 never-sent branch requires `post.status === "FAILED"`. PlannerSlideout.tsx:2023 `body: JSON.stringify({ creatorRequireApproval: next })`. The toggle is gated on canEdit only, with no transport check. reschedule-never-sent-pending.test.ts:75-77 pins the 409 for SCHEDULED pending rows.
- Fix: Let SCHEDULED SWELLO_PENDING rows with zero ops reschedule and toggle approval through the never-sent CAS. For SWELLO, hide or disable the toggle with honest copy, or refuse with an approval-specific message.
- Test: PATCH {scheduledAt: now+8h} and {creatorRequireApproval:true} on a SCHEDULED/SWELLO_PENDING row with 0 ops. Expect 2xx (today 409 POST_TRANSPORT_OWNED). Flip the pinned test. Component test: a SWELLO post renders no enabled toggle.

### B6 [MAJOR] A FAILED never-sent boosted post (SWELLO_PENDING, 0 ops) cannot be cancelled or deleted

- Files: lib/swello/cancel-pending.ts, app/api/posts/[id]/route.ts
- Scenario: '2099 format' and 'caveman format' are FAILED + SWELLO_PENDING with 0 ops. 'Cancel post' or Delete calls cancelPendingSwelloPost, which returns BLOCKED STATE_CHANGED because status is not SCHEDULED. The route turns that into the 'managed by its publishing provider' 409. The creator's only option is to reschedule.
- Evidence: cancel-pending.ts:29 `if (post.status !== "SCHEDULED") return { status: "BLOCKED", reason: "STATE_CHANGED" };`. route.ts:1877 `if (cancelled.status !== "CANCELLED") return postTransportConflictResponse();` (the DELETE path is the same per the lenses). retry-pending-drive.ts:55-56 failLeadTime sets only post status FAILED and leaves the targets SCHEDULED.
- Fix: Accept FAILED (zero ops) in cancelPendingSwelloPost with the same lock and refund path. Map BLOCKED reasons to their own messages.
- Test: Unit test: cancelPendingSwelloPost on FAILED/SWELLO_PENDING/0 ops. Expect CANCELLED (today BLOCKED STATE_CHANGED). Route DELETE returns 200.

### B7 [MAJOR] A post BLOCKED for a lasting reason (credits, plan, mapping, video, empty caption) shows SCHEDULED and is retried silently every 2 min. It is then FAILED with a false 'needs 3 hours of lead time' notice, while the PostLog says 'Ripple retries it automatically'.

- Files: lib/swello/retry-pending-drive.ts, app/api/posts/[id]/route.ts, lib/swello/reschedule-never-sent.ts, lib/scheduling/create.ts
- Scenario: Creation selects Swello before the credit charge, so no 402 is shown. Authorization then refuses CREDIT_REFUSED, PLAN_INELIGIBLE, TARGET_NOT_READY, VIDEO_NOT_READY or INVALID_INPUT (empty caption). The sweep only bumps updatedAt. Once the lead falls under 2h55m, failLeadTime sends lead-time copy. A new time re-blocks on the real cause. For LEAD_TIME, the log's 'retries automatically' is also false.
- Evidence: retry-pending-drive.ts:89-94 rotates BLOCKED/DISABLED with `updatedAt: new Date()` only. :74 and :59-68 always use lead-time copy. route.ts:1855-1856 and reschedule-never-sent BLOCKED log 'Ripple retries it automatically' for every reason. create.ts:77 returns before recordScheduledPostsCreated (per lens; not re-read).
- Fix: Persist the block reason and notify once with copy specific to that reason. Fail with reason-specific copy. Never say 'retries automatically' for LEAD_TIME.
- Test: retryPendingDriveSwelloPosts with submit mocked to BLOCKED CREDIT_REFUSED, then lead under 2h55m. Expect the notification to name credits, not lead time.

### B8 [MAJOR] No client reads scheduleWarning or held, so held, blocked, refused and unconfirmed outcomes all toast success ('Locked in', 'Post rescheduled!', 'Rescheduled')

- Files: components/posts/PlannerSlideout.tsx, components/posts/NewVideoComposer.tsx, components/posts/PostPlannerTable.tsx, lib/swello/edit-response.ts
- Scenario: A boosted save that is held by default, BLOCKED or REFUSED shows 'Locked in. Your post is ready to go live.' A never-sent reschedule that re-holds returns {held:true} and toasts 'Post rescheduled!'. A 202 BLOCKED says 'Provider confirmation is still pending' although nothing was sent. The planner date cell toasts 'Rescheduled' on any res.ok, including an unconfirmed 202 remote edit.
- Evidence: `grep -rl scheduleWarning components app` matches only app/api/posts/route.ts and app/api/posts/[id]/route.ts, never a component. route.ts:1844-1846 HELD returns `{ success: true, rescheduled: true, held: true }`. Line numbers for the component toasts come from the lenses and were not re-read.
- Fix: Branch on held, swello status and scheduleWarning in the composer, slideout and planner cell, and show warning or held copy.
- Test: Component test: POST/PATCH mocks return {held:true} and {scheduleWarning}. Expect no success toast.

### B9 [MAJOR] An INTENT op the dispatcher skips (LEAD_TIME after a sequential dispatch, NOT_AUTHORIZED, or media expired) is never settled. The post shows SCHEDULED past its slot with no message or refund.

- Files: lib/swello/dispatcher.ts, lib/swello/recover-intents.ts
- Scenario: Authorization passes at lead 2h55m+e. Ops dispatch one after another, so a later sibling returns SKIPPED LEAD_TIME and stays INTENT. A crash before the claim has the same effect. Recovery re-dispatches every tick, gets SKIPPED forever, and nothing FAILs, notifies or refunds. Edit is refused GROUP_NOT_CONFIRMED.
- Evidence: dispatcher.ts:88 `if (!Number.isFinite(lead) || lead < MIN_LEAD_MS ...) return { status: "SKIPPED", reason: "LEAD_TIME" }` with no journal write. :95 NOT_AUTHORIZED. recover-intents.ts:32-41 pushes results and never acts on them.
- Fix: Settle a permanently skipped INTENT (refund the pristine group, or REFUSE + FAIL with a notice).
- Test: recoverSwelloIntents with an INTENT op whose body scheduled_for is now+1h. Expect post FAILED/refunded + notification (today SKIPPED, stays INTENT).

### B10 [MAJOR] Status sync depends on the undocumented client_reference filter and marks the whole read invalid on any foreign row or missing account_id. It is also default-off, so posted status, URLs and 'post is live' notices may never arrive.

- Files: lib/swello/status-sync.ts, worker/swello-status-sync.ts
- Scenario: If Swello ignores ?client_reference=, the page holds other posts. Line 202 sets invalid for any row that is not the candidate, so no target ever becomes PUBLISHED. With SWELLO_STATUS_SYNC_ENABLED unset, nothing runs at all. This explains 'it's usually supposed to tell me when each post is going up'. The integration fake implements the filter, so tests pass either way. Low confidence on live behaviour: Folk (2026-10-05) reportedly worked.
- Evidence: status-sync.ts:198 `client.posts({ client_reference: candidate.clientReference, ...})`. :202 `if (row.id !== candidate.remotePostId || row.account_id !== candidate.remoteAccountId ...) invalid = true`. Compare receipt-reconciliation.ts:40, which tolerates a missing account_id.
- Fix: Match the candidate by remotePostId and content_id in a since-bounded feed, skip foreign rows, and make account_id optional. Confirm the production flag.
- Test: status-sync test: the feed ignores client_reference and returns [foreign, matching posted]. Expect the candidate applied as posted (today invalid).

### B11 [MINOR] CONFIRMATION_REQUIRED (409 needs_confirmation) sends no notification and has no expiry. Confirm works only on /posts/[id], and fails for good once the signed media is about 59 min old.

- Files: lib/swello/dispatcher.ts, lib/swello/authorized-claim.ts, components/posts/PlannerSlideout.tsx
- Scenario: Swello warns (duplicate_video, facebook_not_linked, posts_too_close). The op sits at CONFIRMATION_REQUIRED, and the slideout shows SCHEDULED. No notice is sent. A confirm made more than 59 min later is refused MEDIA_EXPIRED every time.
- Evidence: dispatcher.ts:171-173 sets outcome CONFIRMATION_REQUIRED, and the only createNotification is the refusal at :124. authorized-claim.ts:107 MEDIA_EXPIRED check (per lens, not re-read).
- Fix: Notify once per op, re-sign media at confirm time, and settle and refund when the slot can no longer be confirmed.
- Test: Dispatcher test with a 409 needs_confirmation envelope. Expect one createNotification call.

### B12 [MINOR] Swello edit and cancel refusals reach the creator as raw codes ('Swello edit refused: GROUP_NOT_CONFIRMED', 'Partner cancellation could not finish (INVALID_GROUP)')

- Files: lib/swello/remote-edit.ts, app/api/posts/[id]/route.ts
- Scenario: Every SwelloEditRefusal reason is shown verbatim. Only LOCKED has human copy.
- Evidence: route.ts:1871 `return NextResponse.json({ error: error.message, code: error.reason }, ...)`. remote-edit.ts:25 builds 'Swello edit refused: ${reason}'.
- Fix: Add one reason-to-copy map at the route, used for PATCH and DELETE.
- Test: Route test: SwelloEditRefusal('GROUP_NOT_CONFIRMED') returns body.error with no upper-case code token.

### B13 [MINOR] Retry on a FAILED target of a Swello post toasts 'Posting…', but the worker refuses it as another transport

- Files: components/posts/PlannerSlideout.tsx, app/api/posts/[id]/retry-target/route.ts, lib/posts/retry-publish.ts
- Scenario: After a send-time refusal, Retry is offered. It is enqueued, then the worker returns a 409 that is logged as INFO, and nothing happens.
- Evidence: retry-target/route.ts has no isLegacyPublishTransport check (grep returned nothing). retry-publish.ts:153 refuses non-legacy (per lens).
- Fix: Hide Retry for non-null transports, and 409 in retry-target with human copy.
- Test: Route test: retry-target on a SWELLO post returns a 4xx and does not enqueue.

### B14 [MINOR] A Drive slot-fill keeps a planned boosted row's time when it is under 3h away, so the filled post fails

- Files: lib/drive/slot-fill.ts
- Scenario: resolveFillSchedule keeps any future time. The boosted guard has no lead rule, so the submit is BLOCKED LEAD_TIME, the sweep FAILs it, or B1 applies.
- Evidence: slot-fill.ts:571 `return rowScheduledAt.getTime() > now.getTime() ? "keep" : "move";` (per lens; not re-read).
- Fix: For boosted folders, treat a kept time under 3h as 'move'.
- Test: resolveFillSchedule with a boosted row at now+1h. Expect the time moved to at least now+3h.

### Refuted (do not build)

- Review-link 30-minute undo never available for boosted posts: cancel.ts refuses non-legacy transports on purpose (fail-closed once Swello owns the post). For boosted posts this is overshadowed by B1, because the 30-min floor is already under the 3h lead. Not a separate defect.

- Rescheduling a never-sent FAILED post re-holds an approval already given: reschedule-never-sent.ts:97 mirrors the normal FAILED re-queue hold rule, so it is by design. The real harm is B1 (the approval was doomed), so it is merged there as a symptom.

- Spacing guard compares requested times, but Swello jitters +/-60 min: Unverifiable: the docs do not say whether posts_too_close uses requested or jittered times. Even if it fires, the result is a forceable warning (B11). Not confirmed from code.

- Receipt check requires requested_for to equal scheduled_for to the millisecond: Speculative. Production 03:00:00Z matched, and no evidence shows Swello truncating. Cannot confirm without a real response.

- Posts-page schema needs undocumented envelope fields (total, has_more, next_cursor): Folk on 2026-10-05 and production receipts decoding imply the real feed has these fields. Kept only as a sub-point of B4 and B10, not as a standalone defect.

- Posted row with posted_at_source 'scheduled' never applied: Pinned by an integration test on purpose (f24792e64), so it is by design. A product decision, not a defect.

- Remote 'cancelled' status ignored and failure_reason dropped: Real gap, but only reachable after status sync works (B10). Minor and unverified against live rows. Folded under B10's scope.

- Server skips the 3h change freeze for SWELLO posts: Swello's own 2h lock on the jittered time is the remote rule. The lens rated it low confidence and possibly intentional. Not confirmed as a defect.

- Planner row shows no publish-status chip; /posts/[id] says 'Scheduling not confirmed' for SWELLO_PENDING: A UX gap, not a wrong-behaviour defect. The visible symptoms are covered by B7 and B8 (reason copy and toasts). Downgraded rather than kept separately.

- QA-db harness cannot run a boosted lifecycle end to end: A test-infrastructure gap, not a product defect. It belongs in the test plan for B1 to B6.


## 5. Production facts (read-only, 2026-10-16)
- 11 boosted posts published through Swello in 30 days; all had creatorRequireApproval=false. NEW_POST_REQUIRE_APPROVAL=true since 2026-08-23 makes planner posts self-held.
- 'No more hunting' (held, editor-owned accepted cut) reached Swello 19:07Z after reschedule+approve; ops now RECEIPT_CONFIRMED.
- '2099 format' and 'caveman format': FAILED, SWELLO_PENDING, 0 ops. 'TESTING RANDOM SIDE': PENDING_APPROVAL, null transport. After this ships the owner reschedules them; no data migration.
- Railway worker Scheduler-Poster: WORKER_ROLES publish,housekeeping,warmup; SWELLO_ACCOUNT_SYNC_ENABLED, SWELLO_RECEIPT_RECONCILIATION_ENABLED, SWELLO_SCHEDULE_DISPATCH_ENABLED, SWELLO_STATUS_SYNC_ENABLED all present (values not read).

## 6. Test requirements
- Unit tests for every changed function, each mutation-checked (fails with the fix reverted).
- QA-database end-to-end lifecycle tests (__tests__/qa/swello/boosted-lifecycle*.db.test.ts) with the real route handlers and the Swello HTTP mocked per section 3, covering: save held boosted post -> Swello ops created + held; approve before deadline -> SCHEDULED, no new POST; approve after deadline -> BOOSTED_APPROVAL_TOO_LATE; deadline sweep -> DELETE called, refund, notification, no post; denial -> DELETE + refund; reschedule held/never-sent/refused -> new schedule; toggle approval on/off in every transport state -> no transport-owned 409; Change Time right after send (receipt pending) works or says a human sentence; Swello 400/429/503/409-warning/423 responses -> the right state + human message + no double POST; cancel FAILED never-sent; status sync posted/failed -> targets updated and the creator told.
- QA-db tests run ONLY through `scripts/qa/infra/qa.sh vitest <files>` with a sealed `.env.qa` copied into the worktree (source: the owner's sealed copy the integrator provides) and the ripple-qa docker containers running. MOVE `.env.qa` aside (rename to `.env.qa.aside`) after running them: a sealed tree makes the bare vitest gate refuse.

## 7. Environment rules
- Never touch production; never run railway/vercel writes; no secrets in output.
- The full vitest suite only under /private/tmp/ripple-fullsuite.lock, one at a time.
- Commit by explicit filename; trailer "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>". No push (the orchestrator pushes).
