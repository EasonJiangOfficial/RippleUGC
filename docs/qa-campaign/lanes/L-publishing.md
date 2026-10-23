# L-publishing — 7 findings to fix

B2 / S2 / M3

## Files this lane OWNS (no other lane may touch them)

- `app/api/posts/[id]/route.ts`
- `app/api/webhooks/post-for-me/route.ts`
- `app/posts/[id]/page.ts`
- `components/ReconnectAccountsBanner.ts`
- `components/TikTokBusinessReconnectBanner.ts`
- `components/accounts/TikTokBusinessReconnectNotice.ts`
- `components/posts/composer/NewVideoComposer.ts`
- `lib/planner/batch-handoff.ts`
- `lib/posting/maintenance.ts`
- `lib/scheduling/enqueue.ts`

---

## 1. [SERIOUS] One Post-for-Me disconnect webhook marks every tenant's copy of the account and notifies only one of them

**Symptom:** social.account.updated with status=disconnected marks EVERY ConnectedAccount carrying that providerAccountId disconnected — the updateMany has no userId in its WHERE — and sends exactly one notification, to the user named in the event's external_id. ConnectedAccount's only uniqueness is @@unique([userId, platform, platformUserId]) (per user) and providerAccountId has no constraint at all, so two Ripple users who connect the same social account hold two rows with the same id. From that moment the second tenant's future targets are all CANCELLED at publish time, a path that sends no email and no bell at settle, so their posts stop going out silently.

**Cause:** app/api/webhooks/post-for-me/route.ts:154-158 (unscoped updateMany on providerAccountId) and :165-175 (the notification hard-wired to sa.external_id rather than to the rows actually touched).

**Invariant:** A provider event scoped to one tenant never writes another tenant's rows, and everyone whose row was written is told.

**Repro:** Fresh lane as above. Give a second user a ConnectedAccount with the same providerAccountId and platformUserId as qa-account-publishing-instagram-0 (qa-hunt/publishing/t2.mts does exactly this: user qa-user-creator-tenancy, account qa-account-t2-shared-ig). Then: curl -X POST http://localhost:3102/api/webhooks/post-for-me -H 'content-type: application/json' -H "post-for-me-webhook-secret: $(grep ^POST_FOR_ME_WEBHOOK_SECRET= .env.qa | cut -d= -f2-)" -d '{"event_type":"social.account.updated","data":{"id":"sa_qa_62","external_id":"qa-user-creator-publishing","platform":"instagram","status":"disconnected"}}'. Measured: 200 {"ok":true,"disconnected":2}; both rows carry disconnectedAt; ACCOUNT_DISCONNECTED notifications group as qa-user-creator-publishing 1, qa-user-creator-tenancy 0. A same-day replay adds no second notification. Evidence: qa-hunt/publishing/b5.log. PRECONDITION NOT VERIFIED: whether PFM ever mints the same sa_* id for one platform account under two external_ids is a question for the provider's docs; what is proven is that the app permits and mishandles the shape.

**Failing test:** __tests__/qa/publishing/publishing-13-pfm-disconnect-crosses-tenants.test.ts

---

## 2. [SERIOUS] A paused create is reported to the creator as 'no row was created', and offered a retry

**Symptom:** With POSTING_PAUSED=true, POST /api/posts commits the ScheduledPost, its targets and the batch-idempotency claim and then answers 503 — deliberate, and documented. The composer branches on 410 for that case, so every paused create falls through to `res.status >= 500 → fail("ROW_FAILED")`. ROW_FAILED's contract is 'no row exists', it is in RETRYABLE_HANDOFF_FAILURE_CODES, and batchHandoffSummaryLine counts it as failed. Ten paused creates therefore read 'None were created: all 10 failed' while ten SCHEDULED rows sit in the planner and publish themselves when the switch clears. The retry button also offers to re-run them; today the (batchRunId, ref) claim turns that into a 200 replay, so no duplicate is minted — the duplicate is one dropped idempotency key away and this classification is what would make it a double publish.

**Cause:** lib/posting/maintenance.ts:70 (POSTING_PAUSED_STATUS = 503) versus components/posts/composer/NewVideoComposer.tsx:2733-2734 (`if (res.status === 410) return fail("UNKNOWN_COMMIT", …)`), with lib/planner/batch-handoff.ts:420-421 making ROW_FAILED retryable. The 410 branch is dead — nothing in the app answers 410.

**Invariant:** A refusal that arrives after the row committed is never reported as a row that does not exist, and is never offered a retry.

**Repro:** Restart the lane app with POSTING_PAUSED=true in its environment (it is not in .env.qa, so a prefix survives env.sh's set -a): QA_LANE=publishing QA_PORT=3102 QA_STUB_PORT=4102 POSTING_PAUSED=true scripts/qa/infra/up.sh. Create a post from the composer; the network tab answers 503 {"code":"POSTING_PAUSED"}; then open the planner — the row is there, SCHEDULED, with targets and publishJobId null. NOT DRIVEN END-TO-END in this round: the switch was never armed on the lane app because arming it disables every other line in the batch. The two constants and the dead branch are asserted in the test.

**Failing test:** __tests__/qa/publishing/publishing-10-posting-paused-status-mismatch.test.ts

---

## 3. [MINOR] The post detail page shows the creator the raw PostStatus enum

**Symptom:** app/posts/[id]/page.tsx renders the status badge as {post.status} and the per-target badge as {target.status}, so the creator reads PARTIALLY_PUBLISHED, PENDING_APPROVAL, PUBLISHING. This is the page the failure e-mail links to ('Post partially published … Open it to retry'), so it is the first thing they read after being told something went wrong; everywhere else the same state is spelled in words.

**Cause:** app/posts/[id]/page.tsx:937-939 and :1599 — no label lookup between the enum and the Badge.

**Invariant:** A creator-facing surface never prints a schema identifier.

**Repro:** Fresh lane as above. Arm {"pfm":{"publishThenFail":true}} on the lane stub for a post to three accounts (or simply publish to Instagram + TikTok + YouTube and let publishing-01 remove the TikTok target), wait for settle, open /posts/<id> at 1440.

**Failing test:** __tests__/qa/publishing/publishing-14-post-detail-shows-raw-enum.test.ts

---

## 4. [MINOR] The TikTok reconnect banner tells the creator their scheduled posts are not affected, in the sentence after telling them posts keep failing

**Symptom:** The banner on every creator page reads, in one paragraph: '…but TikTok posts will keep hitting that limit until you reconnect. It only takes a minute. Your UGC deals, drafts, scheduled posts, published videos and earnings are not affected.' The two sentences contradict each other, and with publishing-01's shape every scheduled TikTok target hard-FAILS before any provider call. The notice file's own docblock states the copy rule it breaks: 'It does NOT say posts keep working on the old connection until you get round to it, because that is not true.'

**Cause:** components/TikTokBusinessReconnectBanner.tsx:71-72 (the same sentence also in components/ReconnectAccountsBanner.tsx:197), against components/accounts/TikTokBusinessReconnectNotice.tsx:44-51.

**Invariant:** Two sentences in one banner do not contradict each other about whether posting still works.

**Repro:** Fresh lane as above, with a creator holding a needsTikTokBusinessReconnect account (the seed's qa-account-publishing-tiktok-0 qualifies). Open /posts at 1440 px. Capture: qa-hunt/publishing/shots2/detail-1440.png, banner row.

**Failing test:** none — the defect is a judgement about copy, and an assertion on it would encode my wording rather than the rule; both file:line pairs are named instead

---

## 5. [MINOR] `afterEnqueue` is a dead parameter whose live docblock describes the deleted VA-warmup product

**Symptom:** lib/scheduling/enqueue.ts documents afterEnqueue at length as existing 'for a hard architectural reason' and says 'its production body is the VA-warmup tail'. No caller anywhere passes it — grep returns only the definition, two internal invocations and one worker tombstone — and the VA-warmup tail it names was deleted on 2026-08-08. This is exactly the comment/code disagreement the no-warmup rule exists to catch; the next person to edit the enqueue seam will trust the docblock.

**Cause:** lib/scheduling/enqueue.ts:145-167 and :290 — the parameter and its docblock.

**Invariant:** No live docblock describes a deleted product.

**Repro:** grep -rn afterEnqueue lib app worker --include='*.ts' | grep -v __tests__ → lib/scheduling/enqueue.ts:167,181,229,259,290,304,306,336; lib/scheduling/hooks.ts:893,970 (comments); worker/index.ts:5994 (tombstone). No call site. The rest of the no-warmup audit passed: after a full round the lane's Redis holds no *warmup* or *engagement* keys.

**Failing test:** none (a doc finding)

---

## 6. [BLOCKER] [re-confirmed from round 1] Deleting a video silently deletes the SCHEDULED posts that use it

**Symptom:** ScheduledPost.video is onDelete: Cascade and DELETE /api/videos?id= refuses only when a post is PUBLISHED/PARTIALLY_PUBLISHED or a target is PUBLISHED. A video referenced by a SCHEDULED post with a live BullMQ job is deleted with {success:true}; the post row, its targets and its PostLogs vanish and the delayed job fires into 'Post … not found (deleted?) — skipping'.

**Cause:** prisma/schema.prisma ScheduledPost.video onDelete: Cascade, with app/api/videos DELETE guarding only on TRIAL_COUNTED_POST_STATUSES.

**Invariant:** A destructive delete refuses while any scheduled work depends on the row.

**Repro:** Fresh lane as above. Create a post at +60s, then DELETE /api/videos?id=<videoId> → {success:true}; read the worker log for '[worker] Post <id> not found (deleted?) — skipping' and query scheduledPost.count({where:{id}}) → 0.

**Failing test:** __tests__/qa/publishing/publishing-04-video-delete-cascades-scheduled-post.test.ts

---

## 7. [BLOCKER] [re-confirmed from round 1] DELETE /api/posts/[id] deletes the post's video, and the cascade destroys every sibling post using it

**Symptom:** The delete handler ends with deleteVideoObject → scheduledPost.delete → prisma.video.delete(...).catch(() => {}) with no check that another ScheduledPost references the same video. ScheduledPost.video is onDelete: Cascade, so the sibling rows, their targets and their PostLogs vanish; their delayed jobs stay in Redis and later log 'Post … not found (deleted?) — skipping'.

**Cause:** app/api/posts/[id]/route.ts deleteHandler (around :5968-6050) plus the Cascade in prisma/schema.prisma.

**Invariant:** Deleting one post never deletes another.

**Repro:** Fresh lane. Create 18 SCHEDULED posts sharing one video, DELETE one of them → {"success":true}; the Video row is gone and scheduledPost.count({where:{videoId}}) is 0 — 17 scheduled posts destroyed.

**Failing test:** __tests__/qa/publishing/publishing-07-post-delete-destroys-sibling-posts.test.ts

---

