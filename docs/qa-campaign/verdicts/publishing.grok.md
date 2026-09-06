I'll try to refute each of the 15 claims by reading the named code and the guards around it. Starting with the files the findings point at.On `v2/qa`. Next I’ll pull the named functions and their callers so I can check each claim against the real guards.The first pass missed some of the named lines. I’ll open those files at the cited ranges next.First three files match the cited lines. I’ll check callers and sibling guards next so I don’t confirm a hole that’s already covered.Finding 14 still looks like a real log-flood. I’ll read the remaining delete, composer, and UI files next.Read-only check on `v2/qa` (`8c4f37518`). I tried to refute each claim. Most of them still stand.

---

## 1. Poll-timeout settle writes PUBLISHED with no PlatformPost

**CONFIRMED.** Severity **SERIOUS** — correct (pay rate can lock late). Not a blocker: the post is live.

`lib/posting/publish-recovery.ts:247-281` flips the target to `PUBLISHED` and never calls `trackPublishedPost`:

```247:281:lib/posting/publish-recovery.ts
    if (result.status === "published") {
      const claim = await prisma.postTarget.updateMany({
        where: { id: t.id, status: "PUBLISHING" },
        data: {
          status: "PUBLISHED",
          platformPostId: result.platformPostId,
          publishedAt: new Date(),
        },
      });
      // ... PostLog + clearNeedsReauth ...
      return "published";
    }
```

The worker only recomputes parent status after that (`worker/index.ts:1823-1855`). It does not mint. The other four writers do. Snapshot is CREATE-only (`lib/sync/track-published-post.ts:57-60`; same rule in `lib/sync/campaign-pay-snapshot.ts:4-8`).

Sibling that does **not** cover this: `recomputeScheduledPostStatusAfterRecovery` runs outcome mail, not the mint.

---

## 2. Retry with no video leaves PUBLISHING, then blames the worker

**CONFIRMED.** Severity **SERIOUS** — correct (false “worker crashed” line). Not a blocker.

Video check is after the claim, and it does not roll back:

```436:445:lib/posts/retry-publish.ts
  // A FAILED target implies the post already attempted publishing, so it must
  // have a video. Guard the nullable access with a clear 409.
  if (!post.video) {
    return {
      ok: false,
      status: 409,
      error:
        "This post has no video attached. Finish setting it up in the slideout before retrying.",
    };
  }
```

TikTok/YouTube config is checked **before** the claim (`:313-335`). Video is not. The HTTP route returns `202 queued` first (`app/api/posts/[id]/retry-target/route.ts:96-97`). The worker then logs the 409 as INFO and **returns without reverting** (`worker/index.ts:606-655`). Ten minutes later `recoverStuckPublishingTargetsWithoutProviderId` writes the crash line (`lib/posting/publish-recovery.ts:418-423`).

Partial nuance: `DELETE /api/videos` would cascade the post (finding 12), so this path is **detach** (`PATCH videoId: null` is persistable at `app/api/posts/[id]/route.ts:3438`). Also: this 409 does not recompute parent status. The target is `PUBLISHING`; the parent row may stay `FAILED` until something else derives it.

---

## 3. PFM disconnect webhook is unscoped and notifies one user

**CONFIRMED.** Severity **SERIOUS** — correct (cross-tenant write + silent cancel). Could be argued as blocker for tenant B; I would keep SERIOUS.

```154:183:app/api/webhooks/post-for-me/route.ts
    const updated = await prisma.connectedAccount.updateMany({
      where: { providerAccountId: sa.id, provider: "POST_FOR_ME", disconnectedAt: null },
      data: { disconnectedAt: new Date() },
    });
    // ...
    if (userId && updated.count > 0) {
      await createNotification({ userId, type: "ACCOUNT_DISCONNECTED", ... });
    }
```

No `userId` in the `WHERE`. Uniqueness is per user (`prisma/schema.prisma:1881` `@@unique([userId, platform, platformUserId])`). `providerAccountId` has no unique on `ConnectedAccount`.

Sibling that does **not** apply here: reconcile **is** scoped (`lib/providers/pfm-reconcile.ts:942-948` `where: { userId, ... }`). The webhook is not.

Worker then cancels with no bell (`worker/index.ts:1177-1183`). `runPublishOutcomeEffects` emails/notifies `FAILED` / `PARTIALLY_PUBLISHED` / `PUBLISHED` only — `CANCELLED` is a no-op (`lib/posts/publish-outcome-effects.ts:160-208`).

Two users sharing one `sa_*` is schema-legal. I did not prove PFM always reuses one id.

---

## 4. Ancient publishable post alerts the operator, not the creator

**CONFIRMED.** Severity **SERIOUS** — slightly high. The post is still there; “Change Time” can still save it. It is a false “upcoming” read, so SERIOUS is defensible.

`MAX_OVERDUE_MS` defaults to 7 days (`lib/posts/recover-scheduled.ts:90-95`). The stranded branch files a `SystemAlert` only (`:604-632`). No `createNotification`, no outbox, no `PostLog` on that row. Status stays `SCHEDULED` by design (`:163-168`).

---

## 5. Paused create is reported as “no row exists”

**CONFIRMED.** Severity **SERIOUS** — correct (false “none were created” + retry). Duplicate mint is not happening today if the batch claim holds.

POST commits, then answers **503** (`app/api/posts/route.ts:955-964`; `POSTING_PAUSED_STATUS = 503` at `lib/posting/maintenance.ts:70`). Composer maps 410 → `UNKNOWN_COMMIT` and `>= 500` → `ROW_FAILED` (`components/posts/composer/NewVideoComposer.tsx:2730-2734`). `ROW_FAILED` means “no row exists” and is retryable (`lib/planner/batch-handoff.ts:376-380`, `:420-421`). The 503 body even carries `code: "POSTING_PAUSED"` (`lib/posting/maintenance.ts:106-110`); the composer never reads that code.

410 on `/api/posts/draft` is a different door (feature flag). Nothing in the paused-create path answers 410.

---

## 6. Batch path stores the video URL as `mediaUrl`

**CONFIRMED.** Severity **MINOR** — correct.

```532:538:lib/posting/batch-publish.ts
      await trackPublishedPost({
        ...
        mediaUrl: videoUrl,
```

Worker / retry / writeback pass the thumbnail. Panel path is `components/campaigns/ManualMatchPanel.tsx:1630` and `:2459` (`<Thumbnail url={post.mediaUrl} />`). An `.mp4` as `<img src>` fails. There **is** a heal rung (`PostThumbnail` + `healUrl`); if heal works the card may recover on view. The write is still wrong.

---

## 7. Post detail prints raw enums

**CONFIRMED.** Severity **MINOR** — correct.

```937:939:app/posts/[id]/page.tsx
            <Badge variant={getStatusBadgeVariant(post.status)}>
              {post.status}
            </Badge>
```

Same for the target at `:1599-1600`. No label map.

---

## 8. TikTok reconnect banner contradicts itself

**CONFIRMED.** Severity **MINOR** — correct. A kind reading is “your rows are not deleted,” but the notice’s own rule forbids that shape.

Consequence: posts keep hitting the limit (`components/accounts/TikTokBusinessReconnectNotice.tsx:44-51`). Banner then says scheduled posts are not affected (`components/TikTokBusinessReconnectBanner.tsx:70-72`). Same extra sentence on `components/ReconnectAccountsBanner.tsx:197-198`.

---

## 9. `afterEnqueue` docblock describes deleted VA-warmup

**CONFIRMED** for the live docblock. Severity **MINOR** — correct.

The **parameter** is kept on purpose (`lib/scheduling/__tests__/import-boundary.test.ts` says the seam stays). No production caller passes it. The live comment still says the production body is VA-warmup (`lib/scheduling/enqueue.ts:145-167` and `:290-294`). Worker tombstone is at `worker/index.ts:5994`.

---

## 10. Worker refreshes PFM-managed tokens

**CONFIRMED** as a missing guard. Severity **BLOCKER is too high → SERIOUS**.

Worker gate is only expiry (`worker/index.ts:1187-1207`). `refreshAccountToken` has no aggregator check; FACEBOOK falls through to Instagram (`lib/token-refresh.ts:353-363`). TikTok with no refresh token throws the exact reconnect line (`lib/token-refresh.ts:219-221`). Sync path **does** skip aggregators (`ensureFreshAccountToken` at `:383`).

Two readings:

- PFM connect/reconcile **write `tokenExpiresAt: null`** (`app/api/webhooks/post-for-me/route.ts:232-235`, `lib/providers/pfm-reconcile.ts:809-828`). On a normal PFM row the worker `if` never fires.
- A stale/migrated expiry **does** fire. That is what the QA seed used.

I would not call this a blocker for a healthy PFM row.

Same hole in the batch helper: `lib/posting/batch-publish.ts:307-331`.

---

## 11. Retry engine skips the worker’s holds

**CONFIRMED.** Severity **BLOCKER** — correct if retry runs after a hand-off. Raw clips can go out.

`job.data.retryTargetId` returns **before** the worker gates (`worker/index.ts:606-656` vs `evaluateEditGates` `:790`, `editorHoldReason` `:843`, `assertDecodableVideo` `:1081`). `retryPublishTarget` has none of those three (grep is empty). The auto-retry sweep calls it directly (`lib/posts/cap-retry-sweep.ts:11-13, 28-31`). `HAND_OFF` does not check `PostStatus` (`app/api/posts/[id]/route.ts:1901-1928`).

YouTube `?? "22"` vs worker `?? "24"` only matters on DIRECT (`lib/providers/post-for-me.ts:578-582`). That half is **MINOR**, as claimed.

---

## 12. Deleting a video cascades SCHEDULED posts

**CONFIRMED.** Severity **BLOCKER** — correct.

`ScheduledPost.video` is `onDelete: Cascade` (`prisma/schema.prisma:2568`). `DELETE /api/videos` only refuses published parents/targets (`app/api/videos/route.ts:99-118`; `TRIAL_COUNTED_POST_STATUSES` is published/partial only). A `SCHEDULED` post with a live job is deleted with `{success:true}`.

---

## 13. Retry success never runs outcome effects

**CONFIRMED.** Severity **SERIOUS** — correct (failure mail/bell is the last word).

Success recomputes the parent inline and returns (`lib/posts/retry-publish.ts:660-706`). No `runPublishOutcomeEffects`. The worker retry branch returns right after (`worker/index.ts:608-655`). Recovery **does** call the helper (`lib/posts/recompute-status.ts:173-174`). Retry does not.

---

## 14. Overdue sweep re-enqueues editor-held posts

**CONFIRMED** for hold reasons 1 and 2. Severity **SERIOUS is too high → MINOR**. “Forever” is wrong.

`publishableWhere` still has no `creativePhase` / `editedVideoId` predicate (`lib/posts/recover-scheduled.ts:403-437`). Re-enqueue of a held row is **intentional** so it publishes when the hold clears (`lib/posts/editor-hold.ts:46-51`; worker comment `:837-840`). The bug is the log flood: each tick writes WARN “Re-enqueued…” (`:278-287`) and the worker writes the hold line (`worker/index.ts:845-851`, **no `.catch`**).

Partial refute: reason 3 (open paid edit) **is** excluded now (`NO_OPEN_PAID_EDIT_REQUEST_WHERE` at `:436`). Auto-edit is excluded too. The sweep also **stops at 7 days** (`MAX_OVERDUE_MS`), then finding 4 takes over. Not forever.

---

## 15. DELETE post deletes the video and sibling posts

**CONFIRMED.** Severity **BLOCKER** — correct **if** two posts share one `videoId`. Schema allows that (no unique on `ScheduledPost.videoId`).

```6214:6222:app/api/posts/[id]/route.ts
  await prisma.scheduledPost.delete({ where: { id } });

  if (post.video) {
    await prisma.video.delete({ where: { id: post.video.id } }).catch(() => {
      // Video may already be gone if cascade fired
    });
  }
```

No sibling count. Video delete cascades remaining `ScheduledPost` rows (`schema.prisma:2568`).

---

# Extra defects in these files (not in the 15)

1. **Recovery PostLog can skip parent recompute after a live settle.** Published and confirmed-failed branches `await prisma.postLog.create` with no `.catch` (`lib/posting/publish-recovery.ts:262-268` and `:293-299`). The 6h give-up path **does** catch (`:229-241`). If create throws, the outer catch returns `"error"` (`:318-323`) **after** the target is already `PUBLISHED`/`FAILED`. The worker only recomputes on `"published" | "failed"` (`worker/index.ts:1823-1825`). Parent can sit `PUBLISHING` with a settled target.

2. **Post delete removes the file before it checks siblings.** `deleteVideoObject(post.video.storagePath)` runs first (`app/api/posts/[id]/route.ts:6181-6184`). Even if `video.delete` is swallowed, every other post on that file has a dead object.

3. **Composer ignores `code: "POSTING_PAUSED"`.** The 503 body already names the pause (`lib/posting/maintenance.ts:106-110`). Classification is status-only (`NewVideoComposer.tsx:2733-2734`). Related to 5, not listed there.
