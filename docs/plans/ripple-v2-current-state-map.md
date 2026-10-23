# Ripple V2 — Current-State Map (read-only reconnaissance)

**Purpose:** an accurate picture of what exists TODAY, so the blast radius of the
scheduling/posting rebuild + "Hyper Credits" work is known before any of it starts.
Nothing here proposes a design.

**Base read:** `main` at `373053b8` (working tree), plus `git show 3764ba10:` for the
one file that differs.

> **SHA note.** The brief said "main (`3764ba10`)". `3764ba10` is **main + 1 commit** —
> PR #1184 `fix(posts): alert on SCHEDULED posts with a finished video but zero targets`,
> sitting on top of `373053b8`. `git merge-base 3764ba10 373053b8` = `373053b8`. It is
> the HEAD of the `ripple-v2` worktree (and of 6 other unmerged branches).
> The **only** files that differ across those two SHAs are
> `lib/posts/recover-scheduled.ts`, `lib/alerts/registry.ts`, and one test file.
> Everything below was read at `373053b8`; where `3764ba10` differs, both are stated
> explicitly (see Area 1 § "Recovery / sweep paths", bucket 4).

---

# AREA 1 — Every path by which a video gets scheduled or posted

## 1.1 Complete enumeration of `ScheduledPost` writers

Derived from an exhaustive grep of `scheduledPost.(create|createMany|update|updateMany|upsert|delete|deleteMany)`
across the repo, excluding `node_modules`, `.next`, tests, and docs. **43 distinct
write sites in 27 production files**, of which **7 are row CREATORS**.

### A. CREATORS (7 sites — these are the ones a new destination must intercept)

| # | Site | Creates targets? | Mints `publishJobId` + enqueues? | Landing status | Notes |
|---|---|---|---|---|---|
| C1 | `app/api/posts/route.ts:448` (`createScheduledPost`, data at `:376-439`) | **Yes** — nested `targets: { create: … }` in the same insert | **Yes** — `:527-537` (`post-<id>-<Date.now()>` + `postQueue.add`), **unless** held | `SCHEDULED`, or `PENDING_APPROVAL` when `postNeedsApproval()` (`:253-255`) | The canonical creator path. Requires non-null `videoId` by zod schema (`:37`). Managed ULTRA rows route through `createManagedUltraPost` (`:457`) which wraps the same `createScheduledPost` inside an advisory-locked snap tx. |
| C2 | `app/api/posts/draft/route.ts:144` | **No** (zero targets) | **No** (no job at all) | `SCHEDULED` with `videoId = null` | Deliberate: a planner "+ Add" shell. Explicitly excluded from the post quota (`:113-117`). Comment at `:150` and `prisma/schema.prisma:1138-1143` document the invariant that null-`publishJobId` never reaches publish. |
| C3 | `app/api/videos/from-drive-batch/route.ts:489` (data at `:441-485`) | **Yes** — nested `targets: { create: … }` | **Yes** — `:597-607` | `SCHEDULED` / `PENDING_APPROVAL` | Runs on **Vercel** (the app's own "import from Drive" screen), not the worker. Video row is created FIRST, non-transactionally (`:412`), then the post. |
| C4 | `worker/index.ts:4837` (inside `processDriveWatchFolder`) | **Yes** — `tx.postTarget.createMany` at `:4848`, in the SAME `$transaction` (`maxWait 5s / timeout 10s`) | Yes, but via `dispatchDriveImportedPost` (`:5308-5316`) — a SEPARATE, non-transactional step after commit | `SCHEDULED` / `PENDING_APPROVAL` | Drive watch-folder auto-post ingestion. The Video is created before the tx; the `.catch` at `:4858-4893` deletes the storage object + Video and records `DRIVE_IMPORT_TX_FAILED` so the marker doesn't strand the file. |
| C5 | `lib/ultra/script-drop.ts:636` | **No** | **No** | `SCHEDULED`, `videoId = null`, `ultraScriptDroppedAt = now` | ULTRA daily script drop (worker cron 07:00 UTC, `worker/index.ts:2507`). Row id is minted by `mintUltraScriptPostId()` (RUGC prefix) because the Drive READY importer resolves files by `id startsWith <code>`. Created **unflagged** (`vaGridManaged` false) on purpose. Compensating `delete` at `:668` if `linkReferenceVideo` fails. |
| C6 | `lib/posts/ensure-daily-rows.ts:371` (`tx.scheduledPost.createMany`) | **No** | **No** | `SCHEDULED`, `videoId = null`, `description = ""` | Planner grid slots, deficit-based + capped by `MAX_UNFILLED_AUTO_ROWS`. Two callers: `app/api/posts/ensure-daily/route.ts:52` (client, once per local day) and **`lib/community/discord-digest.ts:188`** via `prepareCreatorForDigest` — i.e. a **worker cron** (`runDailyDiscordDigest`, `worker/index.ts:2465`) also creates planner rows. |
| C7 | `integration/wise-fixtures.ts:224` | Yes (`:234`) | No | fixture | Test fixture only — listed for completeness. |

Also relevant, though not creators:
- **`lib/drive/recover-targetless-shells.ts:316`** — `tx.postTarget.createMany` with `skipDuplicates`.
  Creates **targets** for an already-existing row; can mint a job via `reEnqueueScheduledPublish` (see 1.3).
- **`lib/drive/ready-attach.ts:274`** — `tx.postTarget.createMany` forced to `PENDING_APPROVAL`; the ULTRA
  READY-file attach path. Never `SCHEDULED` ("rail B9", comment at `:264-267`).
- **`worker/index.ts:5137`** (`fillPlannedSlot`) — `tx.postTarget.createMany`, filling an existing
  videoless planner row (see 1.2).

### B. STATUS / LIFECYCLE MUTATORS (the rest)

Grouped by what they do. Every one uses either a guarded `updateMany` (compare-and-set)
or a `SELECT … FOR UPDATE` transaction; there is no unguarded status write on a live row.

**Edit / reschedule / retarget (creator-facing):**
- `app/api/posts/[id]/route.ts:1769` — managed-snap CAS parent write (`{id, status, publishJobId}` tuple).
- `:1857` / `:1874` — non-managed CAS parent write (with/without a `PostRevisionEvent` in the same tx).
- `:2178` — retarget parent write, folded INSIDE the `FOR UPDATE` tx (`:2135-2189`), together with
  `postTarget.deleteMany` + `createMany` (`:2187-2188`).
- `:2293` / `:2308` / `:2326` — settings-only per-target writes (TikTok / YouTube / Instagram).
- `:2353` — re-queue reset of `FAILED|REJECTED` targets to the parent's new status.
- `:2701-2703` — the **reschedule enqueue CAS** (`publishJobId` swap), then `postQueue.add` at `:2724`.
- `:3126` — `scheduledPost.delete` (DELETE handler). Note `docs/hardening/LOW_TASKS.md:58`:
  the row is deleted BEFORE the storage/Video cleanup, both best-effort.

**Approval hold / release / reject:**
- `lib/messaging/index.ts:563` — atomic `PENDING_APPROVAL → SCHEDULED` claim + `publishJobId`; enqueue at `:598`;
  rollback `updateMany` at `:607-610` if the enqueue throws.
- `lib/messaging/index.ts:632` — atomic `PENDING_APPROVAL → REJECTED` claim (+ `postTarget.updateMany` at `:648`).
- `app/api/posts/[id]/route.ts:2453-2460` — re-hold: demote targets + null the stale job, under `FOR UPDATE`.
- `app/api/posts/[id]/route.ts:2595-2611` — release: promote targets + flip status + mint job in ONE write,
  under `FOR UPDATE`; `postQueue.add` at `:2639`; rollback at `:2660-2662`.
- `lib/review-link/actions.ts:150` / `:184` — public-review-link provenance stamp + rollback.
- `lib/review-link/cancel.ts:81` — un-approve: `SCHEDULED → PENDING_APPROVAL`, guarded on the exact `publishJobId`.
- `lib/va/brand-decision.ts:123` / `:147` / `:208` — VA `vaSentToBrandAt` / `vaDecidedAt` stamps and the
  `requestBrandRevision` transaction (which for an ULTRA script row **clears `videoId`**, `:187-190`).
- `lib/ultra/dispatch.ts:300` — the ULTRA managed dispatch claim (see 1.2).

**Publish lifecycle (worker + retry):**
- `worker/index.ts:688` — the publish claim.
- `worker/index.ts:724` / `:763` — `→ FAILED` on missing video / corrupt video.
- `worker/index.ts:1411` — the end-of-publish roll-up.
- `worker/index.ts:1677` — `recomputeScheduledPostStatusAfterRecovery`.
- `lib/posts/retry-publish.ts:302` — parent `updatedAt` touch inside the retry claim tx (load-bearing:
  it is what puts an old post back inside the stuck-recovery window, comment at `:295-301`).
- `lib/posts/retry-publish.ts:594` — parent roll-up after a single-target retry.

**Editor / pool workflow (never touches publish state):**
- `lib/editor/pool.ts:289`, `lib/editor/pool-submit.ts:159/194/233`, `lib/editor/task-detach.ts:126`,
  `lib/editor/pool-org-cleanup.ts:68`, `app/api/editor/videos/[id]/route.ts:199/272`.
  All write only `creativePhase` / `editorState` / `edit*` accounting columns.

**Sweeps / recovery:** `lib/posts/recover-scheduled.ts:234`, `lib/drive/ready-attach.ts:239`,
`lib/ultra/late-rollover.ts:169`, `lib/posts/ensure-daily-rows.ts:249` (isMaster-shell soft-cancel).

**Content-only:** `lib/posts/reference-video.ts:215/238/253/281` (reference link + script/caption
autofill, each guarded so it never clobbers user text), `app/api/posts/[id]/transcribe/route.ts:219`,
`lib/review-link/auto-mint.ts:193`, `lib/review-link/token.ts:117/153`.

**Destructive / ops:** `app/api/tutorial/cleanup/route.ts:64`, `scripts/cleanup-orphan-drafts.ts:79`,
`scripts/cleanup-abandoned-shells.ts:123`, `scripts/backfill-publish-job-id.ts:39`,
`scripts/dedupe-public-creator-videos.ts:526`, `scripts/dedupe-trend-videos.ts:652`,
`scripts/reset-local-data.ts:158`.

### C. Sole-writer statements (what a change of destination has to intercept)

- **`ScheduledPost` has NO single writer.** 7 creators, ~36 mutators, spread across
  the Next.js app (`app/api/posts/*`, `app/api/videos/*`, `app/api/editor/*`),
  shared `lib/*`, and `worker/index.ts`. There is no repository layer, no
  `createScheduledPost()` helper shared across routes — C1 and C3 each define their
  own local `buildCreateData` / `createScheduledPost` closure with near-duplicate bodies.
- **`PostTarget` creators: exactly 5** — C1 (`app/api/posts/route.ts:398`, nested),
  C3 (`app/api/videos/from-drive-batch/route.ts:455`, nested),
  `app/api/posts/[id]/route.ts:2188` (retarget), `worker/index.ts:4848` + `:5137`,
  `lib/drive/ready-attach.ts:274`, `lib/drive/recover-targetless-shells.ts:316`.
  (Plus `integration/wise-fixtures.ts:234` and `lib/connected-account/dedupe.ts`, which only
  re-points/deletes existing rows.) Everything else mutates `status` / provider ids.
- **`PlatformPost` at publish time has ONE writer: `lib/sync/track-published-post.ts`**
  (`upsert` at `:147`, `update` at `:222`), called from `worker/index.ts` and
  `lib/posting/batch-publish.ts`. The other ~35 `platformPost.*` writers are the
  **scrape/sync** lane (`lib/sync/{instagram,tiktok,youtube}-sync.ts`,
  `lib/providers/post-for-me.ts:911`) or brand-side classification
  (`app/api/brand/posts/[id]/{exclude,irrelevant,match,override}`). Those are a
  separate concern from scheduling and should be treated as out-of-scope unless the
  refactor changes how a published post is identified.
- **The only writer of `publishJobId` to a non-null value** is one of 8 sites (1.4).

---

## 1.2 The publish execution path (`worker/`)

`worker/index.ts:473` registers the `publish-post` BullMQ Worker, wrapped in
`withWorkerAlerts` (`lib/alerts/wrappers.ts`). Registration is double-gated:

```
publishActive = roles.has("publish") && !PUBLISH_WORKER_DISABLED     // worker/index.ts:460
PUBLISH_WORKER_DISABLED = resolveNonAdminProvider() === "POST_FOR_ME"
                          && !process.env.POST_FOR_ME_API_KEY        // :453-455
```
A replica without `POST_FOR_ME_API_KEY` never registers the Worker, so the queue routes
around it (`:437-452` explains the incident this fixed).

**Job claim + preconditions, in order** (`worker/index.ts:489-708`):

1. `retryTargetId` present → route to `retryPublishTarget()` and return (`:497-533`).
   Failures are recorded as a `PostLog` ERROR (`:513-528`) — the ONLY place a failed
   retry's reason becomes visible.
2. Load post + targets + video + campaign.defaultHashtags + user (`:537-568`).
3. `!post` → return (`:570`).
4. **`!post.publishJobId` → REFUSE** (`:585-590`). This is the gate that makes C2 (draft),
   C5 (script row), and C6 (grid slot) unpublishable.
5. `job.id !== post.publishJobId` → stale job, abort (`:591-596`).
6. Terminal status (`PUBLISHED|PARTIALLY_PUBLISHED|FAILED`) → idempotent skip (`:610-620`).
7. `precondition(status ∈ {SCHEDULED, PUBLISHING, CANCELLED, REJECTED, PENDING_APPROVAL})` (`:628`)
   and `precondition(targets.length > 0)` (`:630`). A violation THROWS → alert + BullMQ retry.
8. `PENDING_APPROVAL` / `CANCELLED` / `REJECTED` → log and return (`:633-644`).
9. **Timing guard** (`:654-676`): a still-`SCHEDULED` post more than
   `EARLY_REENQUEUE_BUFFER_MS` (60 s, `lib/posts/recover-scheduled.ts:66`) in the future is
   re-enqueued via `reEnqueueScheduledPublish` and this job stops.
10. **Atomic parent claim** (`:688-696`): `updateMany where {id, publishJobId, status ∈ {SCHEDULED, PUBLISHING}}`
    → `status: PUBLISHING`. `count === 0` → abort. This is the double-post primitive.
11. Video existence check (`:711-723`) → `FAILED` + failure email if missing.
12. ffprobe / corrupt-video gate → `failCorruptVideo` (`:756-772`).
13. Storage-key extension repair (`:776-800`).

**Two publish lanes:**
- **Batched** (`lib/posting/batch-publish.ts`, gated by `isBatchEligible`,
  `lib/posting/batch-eligibility.ts:26`): ≥2 targets, ALL `POST_FOR_ME`, each platform at
  most once. One PFM `social_accounts[]` call. `PUBLISH_BATCH_ENABLED` kill switch at
  `worker/index.ts:53` (`PUBLISH_BATCH_DISABLED=true` disables).
- **Per-target loop** (`worker/index.ts:1897`+). Per target:
  disconnected-account → `CANCELLED` (`:1913`); expired token → refresh, else `FAILED` (`:1932`);
  **atomic per-target claim** in a `$transaction` (`:975-1004` / `lib/posting/batch-publish.ts:331`):
  `postTarget.updateMany where {id, status ∈ {SCHEDULED, FAILED}} → PUBLISHING`, then a
  write-touch on `ConnectedAccount` to serialize against `dissolveCampaign()`, then
  `verifyTargetCampaignIntact` → `CANCELLED` if the campaign vanished;
  direct-provider eligibility guard (`:1017-1035`); PFM request spacing
  (`PUBLISH_TARGET_SPACING_MS`, `:62`); TikTok `privacyLevel` / YouTube `privacy`+`madeForKids`
  presence guards that THROW (`:1067-1082`).

**Write-backs on success** (`worker/index.ts:1094-1099` and `:1150-1157`):
`postTarget.update` → `{providerPostId}` in the `onProviderPostCreated` callback (BEFORE the
blocking poll — this is what makes recovery possible), then
`{status: PUBLISHED, platformPostId, providerPostId, publishedAt}`.
`clearNeedsReauth(account.id)` best-effort. `PlatformPost` is minted via
`trackPublishedPost` (`lib/sync/track-published-post.ts`).

**Roll-up** (`worker/index.ts:1411-1420`): counts targets by status and writes the parent:
`published>0 && notLive>0 → PARTIALLY_PUBLISHED`; `published>0 && notLive===0 → PUBLISHED`;
`published===0 && unresolved>0 → PUBLISHING` (deliberately NOT `FAILED` — suppresses the
false failure email); else `FAILED`, else `CANCELLED`. `creativePhase` is synced via
`creativePhaseForPublishOutcome` (`lib/planner/publish-creative-phase.ts`).
`recomputeScheduledPostStatusAfterRecovery` (`:1645-1692`) is a near-duplicate of this logic —
**two copies of the roll-up state machine.**

---

## 1.3 Recovery / sweep paths and their exact predicates

All registered on the publish replica only unless noted.

| Sweep | Registration | Predicate | Action |
|---|---|---|---|
| **Overdue-SCHEDULED** `recoverOverdueScheduledPosts` | `worker/index.ts:1814` boot + `cron */1 * * * *`, lock `scheduled-overdue-recovery` | `lib/posts/recover-scheduled.ts:379-384` — `status: SCHEDULED`, `scheduledAt ∈ [now-MAX_OVERDUE_MS, now-OVERDUE_GRACE_MS]`, **`videoId: {not: null}`, `targets: {some: {}}`**, `take 100`, `orderBy scheduledAt asc` | `reEnqueueScheduledPublish` (`:212-243`): CAS `publishJobId` → `post-<id>-recover-<now>`, `postQueue.add`, re-arm reminder, WARN `PostLog`. `OVERDUE_GRACE_MS = 2 min` (`:57`), `MAX_OVERDUE_MS = 7 d` (env `SCHEDULED_RECOVERY_MAX_OVERDUE_DAYS`, `:76`) |
| **Stuck-PUBLISHING (with providerPostId)** | `worker/index.ts:1774` boot + `cron */1`, lock `publish-stuck-recovery` | `worker/index.ts:1704-1717` — `postTarget.status = PUBLISHING`, `providerPostId != null`, `scheduledPost.updatedAt ∈ [now-24h, now-3min]`, `take 50` | `recoverStuckPublishingTarget` (`lib/posting/publish-recovery.ts:60-140`): asks PFM, then `postTarget.updateMany where {id, status: PUBLISHING}` → `PUBLISHED` (+`platformPostId`,`publishedAt`) or `FAILED`; then parent recompute |
| **Stuck-PUBLISHING (no providerPostId)** | same tick | `lib/posting/publish-recovery.ts:212` | reverts to `FAILED` so the user can retry |
| **Drive targetless shells** `recoverDriveTargetlessShells` | `worker/index.ts:1821` (inside the overdue tick) + a separately-locked boot call `drive-targetless-recovery-boot` (`:1855`) | `lib/drive/recover-targetless-shells.ts:170-177` — `status ∈ {SCHEDULED, PENDING_APPROVAL}`, `videoId != null`, `targets: {none: {}}`, `createdAt <= now - TARGETLESS_GRACE_MS`, **`video.driveFileId != null`** | Re-seeds targets from the watch folder in a guarded tx (`:307-323`, guard: still same status AND still targetless); mints a job via the same CAS helper; else clears the driveFileId marker or (destructively) deletes storage+Video. Its `SCHEDULED` re-arm refuses rows older than `MAX_OVERDUE_MS` (`:339-345`) |
| **TikTok cap / transient retry** `recoverCapDeferredTargets` | `worker/index.ts:1878` boot + `cron */5`, lock `tiktok-cap-retry` | `lib/posts/cap-retry-sweep.ts:84` — `postTarget where {id, status: FAILED, autoRetryAt: {not: null, lte: dueCutoff}}` → clear `autoRetryAt` as the claim | replays through `retryPublishTarget` |
| **ULTRA LATE rollover** | `worker/index.ts:1943` `cron */5`, lock `ultra-late-backlog-sweep`, role `housekeeping` | `lib/ultra/late-rollover.ts:169-178` — `id in lateIds`, `ultraScriptDroppedAt != null`, `videoId: null`, `isLate: false`, `status = OPEN_SCRIPT_STATUS` | `isLate: true` (excludes the row from the next day's script deficit) |
| **VA warmup MISSED** | `worker/index.ts:1897` `cron */1`, role `warmup` | `lib/va/warmup-missed-sweep.ts` | `VaWarmupTask` only |
| **Editor pool mint / stale** | `worker/index.ts:1913`/`:1921` `cron */5`, role `housekeeping` | `lib/editor/pool-mint.ts`, `lib/editor/stale-nudge.ts` | `EditTask` only |

**Non-recoverable buckets — alert-only, never re-enqueued** (`lib/posts/recover-scheduled.ts`,
these are the diagnostic classification of everything the sweep skips):

1. **ancient-publishable** (`:440-445`): `SCHEDULED`, `scheduledAt < floor`, `videoId != null`,
   `targets: {some: {}}` → `SCHEDULED_POSTS_STRANDED`. Genuine content loss.
2. **ancient-awaiting-production** (`:447-457`): videoless/targetless AND carrying an
   `ACTIVE_PRODUCTION_MARKERS` signal → INFO only.
3. **abandoned** (age-unbounded, `lte: cutoff`) → `SCHEDULED_SHELLS_ABANDONED` WARN,
   throttled by `shouldSuppressUnchangedSetAlert`.
4. **⚠️ SHA-DEPENDENT — targetless-with-video.** At **`3764ba10`** (the ripple-v2 base) there
   is a FOURTH bucket, `skippedTargetlessWithVideo`
   (`git show 3764ba10:lib/posts/recover-scheduled.ts:680-686`):
   `{status: SCHEDULED, scheduledAt: {lte: cutoff}, videoId: {not: null}, targets: {none: {}}}`
   → WARN `SCHEDULED_POSTS_TARGETLESS`, alert-only. It also narrows buckets 2 and 3 to
   `videoId: null` alone. At **`373053b8`** (main) that bucket does not exist and buckets 2/3
   still use `OR [videoId null, targets none]`, so a finished-video/zero-target row is
   INFO-logged as "awaiting footage" — the miss the #1184 commit message describes
   ("no operator signal for 15 hours", 4 production rows, all direct uploads, so also
   invisible to the Drive-gated sweep).

`ACTIVE_PRODUCTION_MARKERS` (`lib/posts/recover-scheduled.ts:127-133`) is shared by four
predicates and by `scripts/cleanup-abandoned-shells.ts` (which CANCELS rows):
`campaignId != null`, `ultraScriptDroppedAt != null`, `script != null`,
`referenceVideoId != null`, `creativePhase != NOT_STARTED`.

---

## 1.4 Every `publishJobId` mint + `postQueue.add("publish-post")` site

This is the actual "post will publish" switch. **8 mint/enqueue sites:**

| # | Site | Trigger |
|---|---|---|
| 1 | `app/api/posts/route.ts:528` + `:533` | creator create (C1) |
| 2 | `app/api/videos/from-drive-batch/route.ts:598` + `:603` | Drive batch import (C3) |
| 3 | `app/api/posts/[id]/route.ts:2606-2607` + `:2639` | release-from-hold (inside `FOR UPDATE`) |
| 4 | `app/api/posts/[id]/route.ts:2701-2703` + `:2724` | reschedule / retarget re-arm |
| 5 | `lib/messaging/index.ts:567` + `:598` | brand approve (Discord/Slack/on-site/public link) |
| 6 | `lib/ultra/dispatch.ts:311` + `:435` | ULTRA VA brand-approval dispatch (job minted **inside** the tx, enqueued after commit; enqueue failure is deliberately NOT unwound — `:429-446`) |
| 7 | `worker/index.ts:5310` + `:5313` (`dispatchDriveImportedPost`) | drive-watch new-row AND slot-fill |
| 8 | `lib/posts/recover-scheduled.ts:240` + `:245` (`reEnqueueScheduledPublish`) | overdue sweep, worker early-fire guard, targetless-shell repair |

Plus `lib/queue.ts:46` (`enqueueRetryTarget`) which enqueues a **single-target retry**
job (`{scheduledPostId, retryTargetId}`, `attempts: 1`) — it does NOT mint a `publishJobId`.

`publishJobId` is set to **null** by: `app/api/posts/[id]/route.ts:2460` (re-hold), `:2610`
(non-eligible release), `:3039` (cancel), `lib/messaging/index.ts:609` (enqueue-failure
rollback), `lib/review-link/cancel.ts:89` (un-approve), `app/api/posts/[id]/route.ts:2662`
(release rollback).

Every jobId is **versioned** (`post-<id>-<Date.now()>`), which is what makes a stale
delayed job harmless: the worker's step-5 guard aborts it. `scripts/backfill-publish-job-id.ts:41`
writes `legacy-<id>` sentinels.

---

## 1.5 Where the "schedule a video" UI lives

| Entry point | File | Endpoint(s) |
|---|---|---|
| Full create form ("Post" page) | `app/posts/create/page.tsx` | reads `/api/user/plan` (`:344`), `/api/campaigns` (`:420`); the submit goes through the slideout component |
| Planner slideout (the main scheduler) | `components/posts/PlannerSlideout.tsx:1894` | `POST /api/posts` for a fresh row, **`PATCH /api/posts/[id]` when `isBlankDraftMode`** (a pre-created draft). Keys `accountIds` vs `postToAccountIds` off the verb (`:1907-1911`). Also `POST /api/videos/from-drive` at `:1383`, `:1569`, `:1826` |
| Planner table (drag-drop board) | `components/posts/PostPlannerTable.tsx:1616` | `POST /api/posts/draft` (optimistic insert), `GET /api/posts` (`:439`) |
| Planner (list) | `components/posts/PostPlanner.tsx:372` | `GET /api/posts` |
| Calendar | `components/posts/PostCalendar.tsx:204` | `GET /api/posts` |
| Inspiration → planner | `components/inspiration/AddToPlannerSlideout.tsx:290` | `POST /api/posts/draft` then a reference-video link |
| Drive batch modal | `components/posts/BatchDriveModal.tsx:418`/`:628` | `POST /api/videos/from-drive-folder` (list) then `POST /api/videos/from-drive-batch` (import+schedule) |
| Single-video upload | `components/posts/VideoUploadSection.tsx:130` | `POST /api/videos/from-drive` |
| Daily row generation | (planner, once per local day) | `POST /api/posts/ensure-daily` |
| Brand approve/reject | `app/api/posts/[id]/approve`, `/reject`, `app/api/webhooks/{discord,slack}` | → `handleApprovalDecision` |
| Public review link | `app/api/public/review/[token]/{approve,deny,feedback}` | → `lib/review-link/actions.ts` → `handleApprovalDecision` |
| VA brand decision | `app/api/va/posts/[id]/brand-decision` | → `lib/va/brand-decision.ts` + `lib/ultra/dispatch.ts` |
| Retry | `app/api/posts/[id]/retry-target`, `/retry-link` | → `enqueueRetryTarget` |

There is no server action anywhere in this flow — everything is a route handler.

---

# AREA 2 — Plans, tiers, entitlements, quotas

## 2.1 How plan tiers are represented

- **`Plan` enum** (`prisma/schema.prisma:19-30`): `FREE | PRO | MAX | ULTRA | ADMIN`.
  `ULTRA` is operator-granted, never on self-serve checkout.
- **`AccountRole`** (`:31-41`): `CREATOR | BRAND | VA` — orthogonal to `Plan`.
  **`UserRole`/`adminRole`** (`:13-17`): `USER | ADMIN | REVIEWER` — orthogonal again
  (`lib/refresh-cap.ts:48-58` documents a real bug caused by conflating the two).
- **`OrgType`** (`:42-46`): `BRAND | COMMUNITY` — community orgs are metrics-only.
- **Effective plan** is resolved by `effectivePlan(user)` (`lib/plan.ts:114-126`) from
  four columns (`EFFECTIVE_PLAN_SELECT`, `:107-112`): `plan`, `trialEndsAt`,
  `stripeSubscriptionId`, `trialDecisionMade`. Rules: `ADMIN`/`ULTRA` pass through;
  `needsTrialDecision()` → `FREE`; active trial → `MAX`; else `user.plan`.
- **Two non-Stripe grant sentinels** written into `stripeSubscriptionId`:
  `ADMIN_OVERRIDE_SUBSCRIPTION_ID = "admin-override"` (`:39`) and
  `DUAL_ACCOUNT_SUBSCRIPTION_ID = "dual-account-max"` (`:55`). Both are non-null (so the
  trial gate treats the user as subscribed) but fail `isRealStripeSubscriptionId` (`:166`),
  so `syncPlanFromStripe` skips them.
- **Membership sets:** `MAX_TIER_PLANS = [MAX, ULTRA, ADMIN]` (`:135`),
  `PRO_TIER_PLANS = [PRO, MAX, ULTRA, ADMIN]` (`:149`), with `isMaxTierPlan` /
  `isProTierPlan` as the single source of truth for sessionless gates.
- **Gates:** `requireProUser()` (`:662`), `requireMaxUser()` (`:669`),
  `redirectIfNotPro()` (`:704`), `redirectIfNotMax()` (`:708`).
- **Limits:** canonical in `lib/plan-features.ts:44-79` (lower-case keys), re-exported
  by `lib/plan.ts:79-85` as `PLAN_LIMITS` with `ADMIN_LIMIT = all Infinity` (`:72-77`).
  A test (`lib/__tests__/plan-limits-agree.test.ts`) pins agreement.

Enforced limits, verified against `lib/plan-features.ts`:

| | campaigns | postsPerDay | refreshesPerDay | warmupsPerDay |
|---|---|---|---|---|
| free | 1 | 3 | **0** | 0 |
| pro | 3 | 10 | 3 | 10 |
| max | 10 | 40 | 5 | 25 |
| ultra | 25 | 100 | 25 | **0** |
| ADMIN | ∞ | ∞ | ∞ | ∞ |

## 2.2 Where `docs/maps/plan-gating.md` has DRIFTED

Verified line-by-line against the code. Four defects:

1. **FREE view refreshes: doc says 1, code says 0.** Doc line 19 (`| View refreshes / day | 1 |`)
   and line 41 (`per-plan refresh cap (1/3/5)`). Code: `lib/plan-features.ts:52`
   `refreshesPerDay: 0`, with a comment stating both entry points hardcode 0 for FREE.
   The doc's own `PLAN_FEATURES` row renders FREE as ✗ (`lib/plan-features.ts:113`), so the
   doc contradicts itself as well as the code.
2. **ULTRA is absent from the tier matrix.** The title is "Free vs Pro vs Max vs Admin"
   and the matrix (lines 15-26) has no ULTRA column, but `Plan` has had `ULTRA` since the
   managed tier shipped and `PLAN_LIMITS.ultra` carries real enforcement numbers
   (25 / 100 / 25 / 0). Every ULTRA-specific behaviour in Area 1 (script drop, VA grid snap,
   dispatch, READY import, editor pool) is undocumented here.
3. **`warmupsPerDay` for ULTRA is 0, not "Custom".** Doc line 20 has no ULTRA cell;
   `lib/plan-features.ts:78` deliberately sets 0 because the warmup bot is disabled for
   Ultra (a human VA warms). A reader following the doc's "unlimited above Max" mental
   model would get this backwards.
4. **The refresh-cap bypass is `adminRole`, not `plan`.** Doc line 41 points at
   `lib/refresh-cap.ts` without noting that the bypass gate is
   `ctx.isAdmin` sourced from `User.adminRole === "ADMIN"` — and that the previous
   `plan === "ADMIN"` shape **silently never fired** (`lib/refresh-cap.ts:48-58`).

Not drift but worth noting: line 30's claim that a "post" counts `ScheduledPost` rows and
not `PostTarget` rows is **correct** — `countPostsCreatedToday` (`lib/plan.ts:172-181`)
counts `ScheduledPost where {userId, videoId: {not: null}, createdAt ∈ today}`.

## 2.3 Every quota / cap / budget / metered mechanism

### Plan-limit counters (derived, no counter column)
| Gate | Counter | Reset | On exhaustion |
|---|---|---|---|
| `canCreatePost` (`lib/plan.ts:196`) | `countPostsCreatedToday` — a live `COUNT(*)` over `ScheduledPost` with `videoId != null` and `createdAt` in the **UTC** day (`:172-181`) | UTC midnight (implicit — no stored row) | `{allowed:false, reason}` → route returns **403 + `upgradeRequired: true`** (`app/api/posts/route.ts:167`) |
| `canCreateCampaign` (`:228`) | live `COUNT(*)` over `Campaign where {userId, archivedAt: null, masterCampaignId: null}` | none (a stock, not a rate) | 403-style refusal |
| `canCreateWarmupSession` (`:260`) | live `COUNT(*)` over `EngagementSession` | UTC midnight | refusal; limit 0 → "available on Pro and Max" |
| `canUploadVideo` (`:326`) | **delegates to `canCreatePost`** — uploads have no separate quota | — | — |

`incrementPostUsage` (`:291`) and `incrementCampaignUsage` (`:294`) are **explicit no-ops**
kept for call-site compatibility. `app/api/posts/route.ts:495` and
`app/api/videos/from-drive-batch/route.ts:576` still call `incrementPostUsage` — those calls
do nothing. `incrementUploadCount` (`:331`) DOES write `User.dailyUploadCount` /
`dailyUploadDate` but nothing reads them as a gate.

### Stored counter columns
- **`User.dashboardRefreshCount` / `dashboardRefreshDate`** — the ONLY plan quota with a
  real stored counter. `claimDailyRefresh` (`lib/refresh-cap.ts:78`+) is an atomic
  check-and-increment implemented as **two mutually-exclusive `updateMany`s** (today-bucket
  increment vs not-today reset-to-1) specifically to close a UTC-rollover race. Reset:
  UTC day. Exhaustion: `{claimed:false}` → caller **429s**. Bypass: `adminRole === "ADMIN"`.
- **`User.dailyUploadCount` / `dailyUploadDate`** — written, never gated on.
- **`BrandMonthlyDownloads`** (`prisma/schema.prisma:3286-3303`) — `@@unique([brandId, year, month])`,
  mutable `downloads Int`. Calendar-month bucket.

### Redis rate limits (`lib/rate-limit.ts`)
Sliding-window ZSET, one atomic Lua script (`SLIDING_WINDOW_LUA`, `:44-58`).
**Fails OPEN by default**; `failClosed: true` is opt-in for auth-critical endpoints.
Scheduling-relevant instances: `posts:${userId}` 30 req/60 s (`app/api/posts/route.ts:133`),
`posts:draft:${userId}` 60 req/60 s (`app/api/posts/draft/route.ts:91`).

### Provider cost budgets (Redis, per-UTC-day, all FAIL-OPEN)
| Budget | Counter key | Limit resolution | Tiers | On exhaustion |
|---|---|---|---|---|
| `lib/scrape/looter2-budget.ts` | `usage:rapidapi:instagram-looter2:<YYYY-MM-DD>` (48 h TTL), written by `meterRapidApiRequest` → `incrUsage` (`lib/capacity/instrument.ts`, `lib/capacity/counters.ts`) | env `RAPIDAPI_INSTAGRAM_LOOTER2_DAILY_LIMIT`, else `floor(monthly/30 × 0.9)`, else hard fallback 7 500 (`:33-50` documents a real incident where a stale fallback aborted a maintenance run) | `bulk` blocked at 80 %, `interactive` at 100 % | `Looter2BudgetExhaustedError` — **and `lib/transcribe-budget.ts:19-24` records that this error gets swallowed by a caller and converted into a NEGATIVE CACHE ENTRY**, i.e. a budget denial is recorded as "permanently gone" |
| `lib/scrape/tiktok-api23-budget.ts` | `usage:rapidapi:tiktok-api23:<day>` | env `RAPIDAPI_TIKTOK_API23_DAILY_LIMIT`, else derived, else 6 000 | `interactive` 100 %, `bulk` 80 %, `warm` **45 %** | throw / refuse |
| `lib/inspiration/asr-budget.ts` | `inspiration:asr:minutes:<day>` — a **sorted set** so the burst is auditable | env `ASR_DAILY_MINUTES_LIMIT`, legacy `DEEPGRAM_DAILY_MINUTES_LIMIT`, default 500 min | reserve-then-reconcile; `NOMINAL_ASR_SEC = 60` exists because callers previously reserved 0 and the cap could never trip | `false` → caller skips the video |
| `lib/transcribe-budget.ts` | (wraps the ASR counter — deliberately NOT a second ceiling) | — | — | typed `AsrBudgetExhaustedError` + once-per-day admin alert, with an explicit **non-poisoning contract** (`:26-35`: must not write `TranscriptCache`, must not set `unEnrichable`/`asrDeferredUntil`, must not `persistTranscript`, must not fail the BullMQ job) |
| `lib/capacity/limits.ts` + `collectors.ts` + `counters.ts` | `usage:<provider>:<bucket>` | env `*_MONTHLY_LIMIT` knobs, several with placeholder defaults marked "CONFIRM real contracted value" | — | feeds `UsageSnapshot` + capacity alerts |

### Metered usage (cost accounting, not a gate)
- **`UsageMonthly`** (`prisma/schema.prisma:6573-6605`) — the per-user cost table.
  `@@unique([attributionKey, month, provider, operation, model, unit])`, `quantity BigInt`,
  `estimatedQty` flag. **Mutable accumulator, not a ledger.**
  Sole writer: `lib/usage/meter.ts:125` `meterUsage` — a single atomic
  upsert-increment, **awaited but fail-open, never throws** (`:16-19`), explicitly
  "launch-forward, best-effort metering — NOT a durable outbox"; a failed write is lost.
  Keys built by `lib/usage/attribution.ts` (`user:<id>` / `system:<reason>`).
  Coverage starts `2026-07-17` (`lib/usage/launch.ts:11`).
- **`lib/usage/cost-model.ts`** — a versioned `RATE_TABLE` (`:110`) with **exact BigInt
  rational arithmetic**, rounded to cents exactly once per category
  (`roundCategoryCents`, `:291`) so `total === Σ categories` holds exactly.
  Also `PFM_MONTHLY_FLAT_CENTS = 5000` + `allocatePfmFlatFee` (`:333`).
  **This is the cleanest money-math primitive in the repo** and is pure/dependency-free.
- **`UsageSnapshot`** (`prisma/schema.prisma:5119-5155`) — daily provider-limit capture,
  `@@unique([day, provider, metric])`.
- **`lib/alerts/budget-cap/*`** — a campaign SPEND cap (money owed to creators), computed
  read-only from existing earnings math (`computeCycleSpend`, `spend.ts:29`). No counter of
  its own; monthly key via `utcMonthKey` (`check.ts:53`).

## 2.4 Things already resembling a balance or ledger

### The one sound append-only ledger: **Escrow** (`prisma/schema.prisma:6629-7241`, `lib/escrow/*`)

- **`EscrowAccount`** (`:6689`) — one per brand, `brandId @unique`. Three cent buckets:
  `availableCents`, `pendingCents`, `reservedCents` (all `Int`), plus BigInt lifetime
  rollups `lifetimeDepositedCents` / `lifetimePaidOutCents`, plus `outstandingDebtCents`.
  **The buckets are explicitly documented as CACHES, always re-derivable** by replaying
  the ledger (`deriveEscrowBalances`, `lib/escrow/ledger.ts`).
  **`version Int` is an optimistic-concurrency guard** bumped on every bucket-mutating
  write via `WHERE id = ? AND version = ?` CAS; the loser throws `StaleEscrowVersionError`.
  `providerEnvironment` (SANDBOX|LIVE) is `NOT NULL` and immutable in practice.
  All parent FKs are `onDelete: Restrict` — financial records survive a brand delete.
- **`EscrowLedgerEntry`** (`:6767`) — **immutable, append-only, signed-cents, double-entry**.
  `idempotencyKey @unique` is the sole re-post guard (a retried webhook re-derives the same
  key and the duplicate is a no-op ack that returns the pre-existing row).
  `balanceAfterCents` is a per-bucket running checkpoint (with an explicit warning at
  `:6799-6806` that it is NOT one monotonic sequence — two bucket subsequences are
  interleaved in one column). Polymorphic provenance via `refType`/`refId`.
  `NO updatedAt, NO update/delete paths anywhere in lib/escrow` — enforced by convention,
  not a DB trigger (`:6825-6826`).
  Types: `DEPOSIT, DEPOSIT_FEE, PAYOUT, PAYOUT_FEE, PAYOUT_REVERSAL, REFUND_TO_BRAND,
  ADJUSTMENT, MATURITY_PAYOUT, MATURITY_PAYOUT_FEE, MATURITY_PAYOUT_REVERSAL`.
- **`EscrowReservation`** (`:6839`) — a **mutable** hold, deliberately a separate table from
  the ledger precisely so the ledger stays immutable (`:6836-6838`). One per pay cycle
  (`payCycleId @unique`), with `consumedCents` / `releasedCents` running totals so partial
  per-creator resolution is race-free under `EscrowAccount.version`.
- **`EscrowReservationReleaseEvent`** (`:6887`) — a release has no ledger entry by design
  (the money never left), so this table is its idempotency home: `idempotencyKey @unique`.
- Plus `EscrowMaturityReservation` + its release-event twin, `EscrowBrandDebt`
  (post-payout clawback receivable), `EscrowDeposit`, `EscrowAdjustmentProposal`
  (audited manual corrections), and **`EscrowKillSwitch`** (`:7219`) — a singleton
  `id @default("default")` row with `engaged`, `reason`, `engagedBy`, `engagedAt`.
- **Rollout state:** `User.escrowEnabled` defaults `false` (`:233`). The admin UI exists
  (`app/admin/escrow/page.tsx`, `app/admin/escrow/[brandId]/page.tsx`), the brand UI exists
  (`app/brand/balance/page.tsx`, `components/brand/PaymentIntegrationsCard.tsx`), and
  `lib/payout/creator-payout-methods.ts:97-100` reads the flag to select the
  platform-credential lane. Live crons are registered: escrow reconcile 03:00 UTC
  (`worker/index.ts:2627`), deposit release hourly (`:2700`), disbursement tick every 5 min
  (`:2748`), Wise ambiguous-payout reconcile every 30 min (`:2793`).

**Verdict: yes, a reusable ledger pattern exists, and it is a good one.** Append-only
signed-cents entries + `idempotencyKey @unique` + derivable cached balances +
`version` CAS + a separate mutable-reservation table + a kill switch. Any credit system
should follow this shape rather than invent a new one.

### Other balance-ish structures (weaker patterns, for contrast)
- **`ReferralCommission`** (`:6297`) — self-described "ledger entry", `idempotencyKey @unique`,
  but has a **mutable `status`** (`PENDING → APPROVED → PAID → REVERSED`) and a nullable
  `withdrawalId`, so it is a mutable state machine, not append-only.
  **`ReferralWithdrawal`** (`:6323`) — mutable status + `stripeTransferId @unique`.
  **There is no cached "referral balance" column** — a balance is derived by summing
  commissions by status.
- **`WiseSpendReservation`** (`:4516`) + `PayoutDispatch` (`:4537`) — a durable spend hold
  for the Wise lane, mutable state (`WiseSpendReservationState`). Used by
  `acquireManualSpendReservation` / `commitReservation` / `releaseReservation`.
- **`PayCycle` / `PayCycleEntry` / `PayCycleFunding` / `PayoutTransfer`** (`:3558`+) —
  the pay-cycle engine. Mutable status machines with idempotency keys, not a ledger.
- **`StripeEvent`** (`:5158`) / **`StripeEventLedger`** (`:5180`) — webhook idempotency logs,
  `stripeEventId @unique`. Not balances.
- **`EmailOutbox`** (`:5206`) — the one durable outbox pattern in the repo
  (`messageKey` per business event, `PENDING/SENT/FAILED/UNKNOWN`, with an explicit
  "never auto-fall-back from UNKNOWN" rule). Worth copying if credit grants ever need
  exactly-once side effects.
- **`WarmupEntitlement`** (`:5957`) — a boolean add-on entitlement, `brandId @unique`,
  webhook-written only, with `subscriptionCreatedAt` as an out-of-order freshness key.
  The closest existing thing to a purchased, per-org capability toggle.

---

# AREA 3 — Integration seams for an external destination

## 3.1 What Google integration exists today

**No `googleapis` SDK.** `package.json` dependencies contain no Google package at all —
every Google call is a hand-rolled `fetch`. Complete inventory of endpoints in use:

| Endpoint | Used by |
|---|---|
| `https://oauth2.googleapis.com/token` | `lib/drive/access-token.ts:29`, `app/api/oauth/google-drive/callback/route.ts`, `app/api/oauth/youtube/callback/route.ts`, `lib/token-refresh.ts` |
| `https://www.googleapis.com/drive/v3/files` | `app/api/drive/folders/route.ts`, `app/api/videos/from-drive-folder/route.ts`, `lib/drive/folder-metadata.ts`, `worker/index.ts` |
| `https://www.googleapis.com/youtube/v3/{channels,search,videos}` | `lib/sync/youtube-sync.ts`, `lib/posting/youtube-insights.ts` |
| `https://www.googleapis.com/upload/youtube/v3/videos` | `lib/posting/youtube.ts` |

**OAuth scopes currently requested:**
- `https://www.googleapis.com/auth/drive.readonly` — `app/api/oauth/google-drive/route.ts:65`
- `https://www.googleapis.com/auth/youtube.readonly` + `youtube.upload` — `app/api/oauth/youtube/route.ts`

**Env vars:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (shared across Drive OAuth, YouTube
OAuth, and the NextAuth Google sign-in provider in `lib/auth.ts`), plus `GOOGLE_API_KEY`
(used only at `app/api/videos/from-drive-folder/route.ts` for an unauthenticated folder list).
There is no `*DRIVE*` env var — Drive credentials are **per-folder**, stored encrypted on
`DriveWatchFolder.driveAccessToken` / `driveRefreshToken` / `driveTokenExpiry`
(`prisma/schema.prisma:3018-3021`).

**Token handling:** `lib/drive/access-token.ts` is the single source of truth
(`getValidDriveAccessToken` / `ensureDriveTokenFresh`). Single-flight per folder behind a
short Redis lock (`LOCK_TTL_MS 30 s`, `LOCK_MAX_WAIT_MS 9 s`), **fails open** to a direct
refresh, and the persist is guarded so a refresh started before a reconnect can't clobber
newer credentials. `EXPIRY_SKEW_MS = 60 s`. Throws `DriveNotConnectedError` when unusable.

**Drive watch-folder ingestion** (`DriveWatchFolder`, `prisma/schema.prisma:2956-3029`):
one row per campaign (`campaignId @unique`). Supports the ULTRA two-folder flow
(`rawFolderId` metadata-only + `readyFolderId` the importer actually reads), a
`rawCursorAt` high-water cursor, `scheduleInterval`/`scheduleStartTime`/`customTimes`/
`timezone`, `autoApprove`, `postToAccountIds String[]`, and per-platform posting defaults
(YouTube privacy/category/madeForKids, TikTok privacy + 5 interaction/disclosure flags,
Instagram `igTrialReelType`). Polled by `driveWatchQueue` (`lib/queue.ts:1115`,
`attempts: 1`) whose Worker is registered under role `scrape` (`worker/index.ts:3772`).

**Service accounts: none.** Zero references to `GOOGLE_APPLICATION_CREDENTIALS`,
`serviceAccountKey`, or any service-account JWT flow anywhere in the repo.

## 3.2 Is Sheets already available?

**No — Sheets access is entirely NEW.** Concretely, all of the following are absent:
- no `sheets.googleapis.com` reference anywhere;
- no `https://www.googleapis.com/auth/spreadsheets` (or `.readonly`) scope;
- no `googleapis` / `google-auth-library` dependency;
- no service account to fall back on.

The only "spreadsheet" hits in the repo are CSV-export prose
(`lib/finances/earnings-report.ts:71`, `:271`) and marketing copy (`app/page.tsx:2375`).

What adding it would cost, factually:
1. **A new scope on an existing OAuth client.** Adding `spreadsheets` to the Drive consent
   URL (`app/api/oauth/google-drive/route.ts:65`) **invalidates every existing Drive grant's
   sufficiency** — Google issues tokens for the scopes consented at grant time, so every
   already-connected `DriveWatchFolder` would need re-consent before a Sheets call
   succeeds. There is no scope-tracking column on `DriveWatchFolder` today, so "does this
   folder's token cover Sheets?" is currently unanswerable without a probe request.
   Alternatively a separate OAuth connection, or a service account the user shares the
   sheet with (which needs a new secret and a new credential-storage decision — note
   `CLAUDE.md`: OAuth tokens must go through `lib/encrypt.ts`).
2. **A new HTTP client.** `fetch` against `sheets.googleapis.com/v4/spreadsheets/…:append`
   would match the existing hand-rolled style; `lib/drive/access-token.ts` can be reused
   verbatim for token freshness IF the credential source is the same folder row.
3. **A new rate-limit/quota concern.** Sheets has a per-user-per-minute write quota that
   nothing in `lib/capacity/limits.ts` currently models.

## 3.3 Is there a chokepoint? — the factual answer from the call graph

**No. There is no single chokepoint, and there is not even a single chokepoint per concern.**

Counting from Area 1:
- **Row creation: 6 production sites** (C1–C6), no shared helper. C1 and C3 each define
  their own `buildCreateData` + `createScheduledPost` closure; C4 inlines the create;
  C5 and C6 build their own payloads.
- **Target creation: 5 production sites** (C1 nested, C3 nested, `posts/[id]:2188`,
  `worker/index.ts:4848` + `:5137`, `lib/drive/ready-attach.ts:274`,
  `lib/drive/recover-targetless-shells.ts:316`).
- **"This will publish" (mint `publishJobId` + `postQueue.add`): 8 sites** (§1.4).
  Three of them (`app/api/posts/route.ts`, `app/api/videos/from-drive-batch/route.ts`,
  `worker/index.ts`) hand-roll the identical five-line
  `jobId = post-<id>-<Date.now()>` → `scheduledPost.update` → `postQueue.add` → `enqueuePostReminder`
  → `scheduleVaWarmupRemindersForUltraPost` sequence.
- **Actual provider dispatch: 3 sites** — `worker/index.ts:1084` (`publishForAccount`,
  per-target lane), `lib/posting/batch-publish.ts` (`publishBatchPostForMe`),
  `lib/posts/retry-publish.ts` (single-target retry). These all route through
  `lib/providers/*` (`publishForAccount`, `resolveNonAdminProvider`).

The **narrowest existing seams**, in order of how much they already cover:

1. **`lib/providers/index.ts` → `publishForAccount`.** The single provider abstraction all
   three dispatch sites call. Narrowest true chokepoint, but it sits AFTER the target claim,
   so it can only redirect the outbound call, not the scheduling decision or the DB writes.
2. **`worker/index.ts:473` — the `publish-post` Worker processor.** Every publish (scheduled,
   recovered, re-enqueued, drive-imported, ULTRA-dispatched) arrives here; only single-target
   retries branch early (`:497`). It is the one place that sees every *execution*.
3. **`postQueue` / `lib/queue.ts:7`.** Every publish intent passes through this Queue object.
   The 8 `.add` calls are scattered but the Queue itself is one module.
4. **`reEnqueueScheduledPublish` (`lib/posts/recover-scheduled.ts:212`)** is the only
   *already-shared* mint+enqueue helper — used by 3 callers. It is the shape the other
   5 enqueue sites should have been written to.

Nothing whatsoever chokepoints **row creation**. A "write to a Google Sheet instead of/in
addition to the current path" requirement would, as the code stands, need to be applied at
6 create sites + 8 enqueue sites, or a new shared layer would have to be introduced first
and all 14 migrated onto it.

---

# Chokepoints, silent-breakage risks, and unknowns

## Chokepoints found (ranked)

| Rank | Chokepoint | Covers | Does NOT cover |
|---|---|---|---|
| 1 | `publishForAccount` (`lib/providers/index.ts`) | every outbound platform publish | scheduling, DB state, target creation, batch demux details |
| 2 | `worker/index.ts:473` publish processor | every full publish execution | single-target retries (`:497`), row creation, all sweeps |
| 3 | `postQueue` (`lib/queue.ts:7`) | every publish intent | the 8 `.add` call sites are separate; drafts/script rows/grid slots never enqueue at all |
| 4 | `worker/index.ts:688` parent claim + `:975` target claim | the double-post guarantee | — |
| 5 | `lib/plan.ts` `effectivePlan` + `PLAN_LIMITS` | every tier decision | `adminRole`, `AccountRole`, `BrandTeamMember` seats, `WarmupEntitlement`, `escrowEnabled` — five orthogonal authorization axes |
| 6 | `lib/escrow/ledger.ts` + `reservation.ts` | all escrow money movement | nothing else uses this pattern |
| 7 | `lib/posts/recover-scheduled.ts:212` `reEnqueueScheduledPublish` | 3 of the 8 enqueue paths | the other 5 |

**There is no chokepoint for `ScheduledPost` creation.** That is the single most
consequential fact in this document.

## Where a refactor will break SILENTLY

1. **A new create path that forgets `publishJobId`.** The worker refuses at `:585` and logs
   to stdout only. The row sits `SCHEDULED` forever. The overdue sweep re-enqueues it
   (it has video+targets), so at least it self-heals — but a path that also forgets targets
   is invisible: `docs/hardening/FIX_TASKS.md:260` documents exactly this class.
2. **A new create path that forgets `PostTarget` rows.** At main (`373053b8`) a
   finished-video/zero-target row is INFO-logged as "awaiting footage" and never alerted.
   Fixed only at `3764ba10` (§1.3 bucket 4). Any new writer must land on the ripple-v2 base
   to get the alert.
3. **`incrementPostUsage` is a no-op.** Two call sites (`app/api/posts/route.ts:495`,
   `app/api/videos/from-drive-batch/route.ts:576`) look like they debit a quota and do not.
   A credit system that "reuses the existing increment hook" would silently debit nothing.
4. **The post-quota gate is bypassed by 4 of the 6 create paths.** Only C1 and C3 call
   `canCreatePost`. C4 (drive-watch worker), C5 (script drop), C6 (ensure-daily) do not —
   by design (they create videoless rows, which `countPostsCreatedToday` excludes via
   `videoId: {not: null}`). But `PATCH /api/posts/[id]` **attaches a video to a videoless
   row and does not re-check the quota** (`app/api/posts/draft/route.ts:113-117` claims the
   gate "is enforced when the draft is converted … via PATCH", but I found no
   `canCreatePost` call in `app/api/posts/[id]/route.ts`). See Unknowns #1.
5. **Two independent copies of the roll-up state machine** (`worker/index.ts:1391-1420` and
   `:1665-1692`). Changing one and not the other produces divergent parent status.
6. **CAS predicates are tuple-shaped, and adding a column to the tuple breaks concurrency
   invisibly.** `{id, status, publishJobId}` appears at `posts/[id]:1770`, `:1858`, `:1875`,
   `:2702`, `:2967`; `lib/ultra/dispatch.ts:298-306` pins FIVE fields
   (`status, creativePhase, editorState, videoId`) precisely because a status-only claim let
   a concurrent revision through. A refactor that adds a `creditsCharged` column and forgets
   to pin it recreates that class of bug, and the symptom is a lost race, not an error.
7. **Fail-open budget guards.** Every provider budget (`looter2`, `tiktok-api23`, ASR) and
   the rate limiter fail OPEN on a Redis error. If credits are implemented on the same
   pattern, a Redis blip grants unlimited credits. The escrow pattern (Postgres + `version`
   CAS) fails CLOSED; the budget pattern does not. **Do not confuse the two.**
8. **`meterUsage` is fail-open and lossy by design** (`lib/usage/meter.ts:16-24`:
   "a write that fails is lost … by design"). It is not a debit primitive.
9. **`Looter2BudgetExhaustedError` poisoning** — `lib/transcribe-budget.ts:19-35` documents
   that a budget denial already gets swallowed and cached as "permanently gone" in at least
   one caller. Any new "insufficient credits" error will hit the same swallowing `catch`
   blocks unless every one is audited.
10. **Worker/Next.js boundary is ALREADY VIOLATED.** `CLAUDE.md` says worker code must never
    import Next.js app code. In fact:
    - `worker/index.ts:191` → `import { canUploadVideo } from "@/lib/plan"`, and
      `lib/plan.ts:13-14` imports `NextResponse` from `next/server` **and**
      `getServerSession` from `next-auth` (plus `@/lib/auth` and `@/lib/session`).
    - **All 11 worker entry files** import `lib/alerts/wrappers.ts`
      (`worker/index.ts:246`, `worker/scrape.ts:27`, `trend-enrich.ts:27`,
      `inspiration-ask.ts:63`, `popular-creator-enrich.ts:44`, `video-mirror.ts:86`,
      `popular-creator-metric-refresh.ts:55`, `trend-ingest.ts:34`,
      `media-url-backfill.ts:30`, `email-outbox.ts:20`, `example-video.ts:24`), which
      imports `NextResponse` at `:29`.
    - `worker/index.ts:241` → `import { runBackfillMirrorThumbnails } from "@/scripts/backfill-mirror-thumbnails"`.
    No direct `from "next/..."` or `from "@/app/..."` import exists in `worker/`, so the
    letter of the rule holds; the spirit does not. **Any plan-tier or credit check placed in
    `lib/plan.ts` will therefore be reachable from the worker only by continuing to violate
    the boundary.** A credit check the worker needs belongs in a Prisma-only module
    (the shape `lib/usage/meter.ts:4-8` explicitly documents for itself).
11. **`lib/posts/ensure-daily-rows.ts` is called from a worker cron**
    (`lib/community/discord-digest.ts:188` ← `runDailyDiscordDigest` ← `worker/index.ts:2465`).
    A "creating a row costs a credit" rule would start charging users from a Discord digest.
12. **`app/api/posts/[id]/route.ts` is 3 137 lines with 12 distinct write branches**
    (managed snap, non-managed CAS, retarget-in-tx, settings-only, re-queue reset, re-hold,
    release, enqueue, cancel, footage action, DELETE). Its PATCH handler alone is ~1 640
    lines (`:1284`–`:2920`). This file is where a scheduling refactor will hurt most, and
    `docs/hardening/FIX_TASKS.md:45` + `HIGH_BUGS_DETAIL.md:13` already record a
    non-transactional partial-target-loss bug in the retarget path.
13. **`PostStatus` is shared by `ScheduledPost` AND `PostTarget`** (`schema.prisma:1154`,
    `:1408`) and the parent/child values are kept in sync by hand at ~10 sites. Adding a
    status value means auditing every `status: { in: [...] }` predicate.
14. **`ScheduledPost` has 60+ columns spanning 8 unrelated concerns** (publishing, planner
    phase, review link, editor workflow, VA approval, ULTRA script provenance, transcript,
    Drive fill). Any splitting of this table touches every one of the 43 write sites.
15. **The partial unique index `ScheduledPost_campaignId_scheduledAt_vaGrid_active_key`
    is raw SQL, not expressible in Prisma** (`schema.prisma:1371-1382`). A schema refactor
    that regenerates migrations can silently drop it; 68 duplicate NORMAL rows in production
    are what forced it to be narrowed in the first place.

## Honest unknowns (with the file:line I'd need to confirm)

1. **Is the post quota enforced when a draft gains a video?** `app/api/posts/draft/route.ts:113-117`
   asserts it is enforced "via PATCH /api/posts/[id]", but I found no `canCreatePost` /
   `canUploadVideo` call in `app/api/posts/[id]/route.ts`. **Uncertain** — confirm by
   grepping the full 3 137-line file for `canCreatePost|canUploadVideo|planCheck` and by
   reading the `videoId` branch of `patchSchema` (`app/api/posts/[id]/route.ts:81`) and its
   handler around `:1284`-`:1700`.
2. **Does `worker/index.ts` re-check the plan before a Drive auto-import?** It imports
   `canUploadVideo` at `:191`, but I did not trace the call site. Confirm at
   `worker/index.ts` around `:4255`-`:4770` (`processDriveWatchFolder`) and
   `lib/drive/plan-gate.ts`.
3. **How many of the 8 enqueue sites also call `enqueuePostReminder` +
   `scheduleVaWarmupRemindersForUltraPost`?** I confirmed 4 (C1, C3, drive dispatch,
   release). Uncertain for `lib/messaging/index.ts:598` and `lib/ultra/dispatch.ts:435`.
   Confirm at `lib/messaging/index.ts:620-700` and `lib/ultra/dispatch.ts:446-471`.
4. **Whether any ULTRA/managed path bypasses `postNeedsApproval`.** `lib/ultra/snap-schedule.ts`
   and `lib/drive/publishability-gate.ts` both appear in the approval-import list; I read
   neither. Confirm at `lib/ultra/snap-schedule.ts` (`createManagedUltraPost`,
   `rescheduleManagedUltraPost`, `isVaGridManaged`) and `lib/drive/publishability-gate.ts`.
5. **Production row counts per bucket.** I ran **zero** DB queries (`.env.local` is
   production; the brief allowed read-only queries but nothing here required one). So the
   real size of the stranded / abandoned / targetless sets is unknown beyond what commit
   messages assert (#1184: "4 rows, all direct uploads"; `recover-scheduled.ts:107-119`:
   "2026-07-26, 5 of 7 rows in FILMING/FEEDBACK"; `looter2-budget.ts:44`: "3,988 calls on
   2026-07-27"). Confirm with `count`/`groupBy` against the predicates in §1.3.
6. **Whether `escrowEnabled` is true for any brand today.** `prisma/schema.prisma:6609` and
   `:6744` both assert "no brand has one today", but those comments date from the U1 unit
   and four subsequent escrow units have shipped since (deposits, disburse, maturity,
   Wise reconcile) with live crons registered. **Uncertain and material** to whether the
   ledger is battle-tested or still inert. Confirm with
   `prisma.user.count({ where: { escrowEnabled: true } })` and
   `prisma.escrowLedgerEntry.count()`.
7. **Whether `EscrowLedgerEntry` immutability is actually enforced.** `schema.prisma:6825`
   says "enforced by convention, not a DB trigger". I grepped no
   `escrowLedgerEntry.(update|delete)` call. Confirm with a targeted grep over `lib/escrow/`
   and `scripts/`.
8. **The full `PATCH /api/posts/[id]` transition matrix.** `lib/posts/status-transitions.ts`
   defines it and is imported by the route; I did not read it. It is the authority on which
   status changes a creator may request (the route comment at `:2393-2397` says
   `PENDING_APPROVAL → SCHEDULED` is blocked for creators). Confirm at
   `lib/posts/status-transitions.ts`.
9. **Whether `PLATFORM`-specific settings validation is duplicated a 4th time.** The
   TikTok/YouTube required-settings check appears in `app/api/posts/route.ts:317-369`,
   `app/api/posts/[id]/route.ts:2287-2335`, `worker/index.ts:1067-1082`, and
   `lib/posting/batch-publish.ts:394-420`. Whether `lib/drive/target-seeds.ts` is a fifth
   copy is unconfirmed — read `lib/drive/target-seeds.ts`.
10. **Whether the `Vercel`-side and `worker`-side Drive schedule-time computation agree.**
    `worker/index.ts:4084` (`resolveDriveNextScheduleTime`) and
    `lib/drive/schedule-time.ts` / `lib/drive/custom-times.ts` are involved; I read only
    the worker call sites. Confirm at `lib/drive/schedule-time.ts`.
11. **CodeGraph reliability for this repo.** My first `codegraph_explore` call for
    "POST /api/posts route.ts createPost buildCreateData publishJobId postQueue.add"
    returned `app/api/brand/payments/[id]/payout/wise/route.ts` — a completely unrelated
    file — and a blast radius listing React components. Everything in this map therefore
    comes from `rg` + `Read` + `git show`, not CodeGraph. Whether the index is stale or the
    query was poorly formed is unknown; worth a second probe before relying on it for the
    refactor.
