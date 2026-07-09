# Ultra managed-tier - pilot smoke runbook (July 11)

> A step-by-step, runnable end-to-end checklist for the Ultra pilot. It walks the
> full loop: script-drop email to film to phone-upload to Drive RAW to editor pool
> accept to READY export to VA approval to grid-slot dispatch to runsheet to
> Google Calendar to publish to engage to MISSED sweep.
>
> Every step gives: the exact UI route or command, the expected observable
> result, and the table/field to check when it fails. Steps that need
> **owner-created accounts / real external services** are marked
> **[OWNER-SETUP]**; the whole system is built first, then the owner creates the
> pilot accounts and runs this. Semantics verified against `main` @ 824c1a92 /
> 01cdf9b7 (Inc 1-9 plus the Inc 5b LATE-rollover/snap-schedule work in PR #713
> and the Inc 9b `EditBreak` editor-dashboard-parity work in PR #714, both now
> merged).
>
> Canonical spec: `.claude/plan/ultra-workflow-v2.md`. VA operating SOP (Chrome
> profiles, VPN, brand contacts): `docs/sop/va-ultra-sop.md` (owner-maintained,
> untracked).

---

## 0. Preconditions and roles

| Actor | Account | How created |
|-------|---------|-------------|
| Admin | your admin login | existing |
| 3 mock creators (students) | Jake, Mia, Sam - each on `plan = ULTRA` | **[OWNER-SETUP]** admin grants plan (`PATCH /api/admin` plan enum, or approve an Ultra application, step 1b) |
| 1 VA | dedicated `AccountRole = VA` login | **[OWNER-SETUP]** provisioned via VA-invite accept or admin |
| >= 1 editor | `BrandTeamMember.role = EDITOR` (or `HEAD_EDITOR`) on the master Ultra brand org | **[OWNER-SETUP]** invited to the org |
| Brand deal(s) | one Campaign per (creator, brand), `dailyVideos > 0`, `isMaster = false`, brand org not COMMUNITY | **[OWNER-SETUP]** created on the onboarding call |
| Social accounts | one ConnectedAccount per platform per brand (IG + TikTok), existing UGC accounts | **[OWNER-SETUP]** OAuth-connected; use disposable/sandbox accounts for the smoke test |
| Google Drive | per-creator RAW + READY folders, watched by Ripple | **[OWNER-SETUP]** connected + configured, step 3 |

**Environment:** the worker (`npm run worker` locally, or the Railway Scheduler-Poster
service) MUST be running for every cron/queue step (script-drop, drive-watch poll,
pool mint, MISSED sweep, publish). The Next.js app (`npm run dev` or Vercel)
serves the UI routes.

### 0a. Admin setup ordering (STRICT - the assignment route 409s if violated)

The Inc-5 capacity guard rejects a VA assignment when the VA has no `VaProfile`
(dispatch holds+alerts on a missing profile). Do these in order:

1. **Create the VA account** (invite-accept or admin). <!-- AccountRole.VA -->
2. **Set the VA shift** - Admin panel Ultra tab shift editor, or
   `POST /api/admin/ultra/va-profile` (writes `VaProfile { timezone, workingHours: { start, end, breaks: [{start,end}] } }`). For the §2.3 example set 12:00-20:00 with a 15:00-15:30 lunch. <!-- app/api/admin/ultra/va-profile/route.ts; model VaProfile -->
3. **Assign the 3 creators to the VA** - `POST /api/admin/ultra/va-assignments` (Serializable tx; asserts VA role + creator is ULTRA + the 3-cap; optional `vpnRegion` per student). A 4th assignment or a missing profile returns 409. <!-- prisma VaAssignment; 3-cap in route tx -->
4. **Set each campaign's `dailyVideos` and `postIntervalMin`** (default 120 min) on the admin Ultra campaign editor. Capacity guard: `Σ dailyVideos × 15 min ≤ usable shift`. <!-- Campaign.postIntervalMin @default(120) -->

**Failure checks:** VA has no `VaProfile` row -> assignment 409. Assignment count
for the VA already 3 -> 409. Creator not `plan=ULTRA` -> 400/409. Capacity
exceeded -> admin error at assignment / dailyVideos edit.

### 0b. Drive folder config (fail-closed) **[OWNER-SETUP]**

Configure each creator's watched folder with BOTH a RAW and a READY folder:

- UI: campaign Drive-watch settings, or `POST /api/campaigns/[id]/drive-watch`
  with `{ folderId, folderName, rawFolderId, rawFolderName, readyFolderId, readyFolderName, postToAccountIds: [...] }`. <!-- app/api/campaigns/[id]/drive-watch/route.ts createSchema -->
- **Fail-closed rule:** for an Ultra creator, if `readyFolderId` is null the
  drive-watch import is PAUSED and an admin alert fires (`processDriveWatchFolder`
  early-returns). The RAW folder is NEVER imported (metadata-only). <!-- worker/index.ts:3627 "has no READY folder configured - imports are paused (fail-closed)" -->

**Failure check:** table `DriveWatchFolder`, columns `rawFolderId` / `readyFolderId`.
If imports never happen, confirm `readyFolderId` is set and `isActive = true`.

---

## 1. Script-drop: daily scripts land in the planner + email

**Trigger:** the `ultra-script-drop` cron runs **daily at 07:00 UTC** on the
worker (`cron.schedule("0 7 * * *")` -> `runUltraScriptDrop()`), guarded by a
distributed cron lock. <!-- worker/index.ts:2528 -->

- To run the smoke test without waiting for 07:00 UTC, invoke
  `runUltraScriptDrop()` once against the pilot DB (one-off node script importing
  `lib/ultra/script-drop.ts`, or restart the worker near 07:00 UTC). **There is
  no admin "run now" button** - if you need one for the pilot, add a
  requireAdmin route that calls `runUltraScriptDrop()`. <!-- no manual trigger route found under app/api -->

**Expected result (per active Ultra campaign with `dailyVideos > 0`):**
- `deficit = dailyVideos − (ScheduledPost count today WHERE ultraScriptDroppedAt set)`
  videoless planner rows created: `status = SCHEDULED`, `videoId = null`,
  `creativePhase = NOT_STARTED`, `ultraScriptDroppedAt = now`,
  `description = reference caption`, `script = reference transcript ?? caption`,
  reference video linked. <!-- lib/ultra/script-drop.ts processCampaign -->
- ONE day-keyed email per creator+campaign (idempotency key
  `ultra-script-drop:{creatorId}:{campaignId}:{yyyyMMdd}`) carrying the script
  count; the transcript/caption/reference are on the planner row. <!-- ultraScriptDropMessageKey -->
- The row's **RUGC code** is derived (not stored): `RUGC-` + first 6 chars of the
  post id, uppercased. It is what the editor puts on the export filename. <!-- lib/editor/pool.ts rugcCode -->

**Deficit + rollover semantics:**
- Re-running the cron the same UTC day is a no-op once the deficit is met (the
  marker + day-keyed email make extra ticks idempotent).
- An unfilmed row (`videoId=null`, `status=SCHEDULED`) from a prior day is
  flipped `isLate=true` by the `runUltraLateRollover` sweep once its scheduled
  film day has ended in the assigned VA's timezone, and the deficit count
  EXCLUDES `isLate=true` rows, so the next day still drops the FULL
  `dailyVideos` of new scripts - a stale open row never steals tomorrow's quota.
  A per-creator admin backlog alert fires at 3+ unfilmed LATE rows.
  <!-- lib/ultra/late-rollover.ts runUltraLateRollover, isRowLate, LATE_BACKLOG_ALERT_THRESHOLD=3; lib/ultra/script-drop.ts:197 droppedTodayCountWhere isLate:false -->

**Failure checks:** no rows -> table `ScheduledPost` filter
`ultraScriptDroppedAt IS NOT NULL` for the creator/campaign today; if empty,
check the campaign is `isMaster=false, archivedAt=null, dailyVideos>0` and its
brand is not a COMMUNITY org. No inspiration videos (empty transcript AND caption
on every source) -> admin "script-drop skipped" email + `skippedNoInspiration`
counter; fix the campaign's `InspirationSource` / brand fallback. No email ->
`EmailOutbox` row for the message key.

---

## 2. Film + phone-upload to Drive RAW **[OWNER-SETUP]**

The creator reads the script email, films on their phone, and uploads the raw
clip straight into their Drive **RAW** folder (Drive mobile app, no Ripple login).

**Expected result:** the file appears in the RAW folder. Ripple NEVER imports it
(metadata-only poll). This is the only creator action in the whole loop; after
this the creator does nothing.

**Failure check:** if the editor never sees a task, confirm the clip is in the
RAW folder (not READY), and that the RAW folder id matches
`DriveWatchFolder.rawFolderId`.

---

## 3. RAW arrival mints a claimable EditTask + alerts the pool

**Trigger (pilot):** the `editor-pool-mint` cron runs **every 5 min**
(`mintPoolTasksForOpenUltraRows`). The canonical trigger is a metadata-only Drive
`files.list` poll of the RAW folder; at pilot scope the sweep opens ONE
`EditTask` per open Ultra script row (`ultraScriptDroppedAt` set, `videoId` null,
`creativePhase = NOT_STARTED`, no existing task) whose campaign has a
non-COMMUNITY brand. <!-- lib/editor/pool-mint.ts; worker/index.ts:2018 editor-pool-mint every 5m -->

**Expected result:**
- One `EditTask` row per open script row: `status = AVAILABLE`, `editorUserId = null`,
  `scheduledPostId` unique (P2002 no-op on re-sweep), `brandId` denormalized from
  the campaign. <!-- prisma EditTask -->
- Every pool editor of that org (`BrandTeamMember` role EDITOR/HEAD_EDITOR) gets
  an in-app notification `EDITOR_POOL_TASK_AVAILABLE` linking to `/editor/queue`
  (dedupe-keyed `editor-pool-available:{postId}:{userId}`). <!-- notifyPoolEditors -->
- Stale nudges (`editor-pool-stale-sweep`, every 5 min): AVAILABLE for **>2h**
  unclaimed -> ONE admin alert (`recordAlert` dedupes by source+code);
  CLAIMED for **>6h** unfinished -> editor reminder notification, re-nudged at
  most once per **6h cooldown** (`lastNudgedAt`, atomic per-task guard so two
  concurrent ticks can't double-notify). <!-- lib/editor/stale-nudge.ts:20-22 CLAIMED_STALE_MS=6h, NUDGE_COOLDOWN_MS=6h, UNCLAIMED_STALE_MS=2h; worker/index.ts:2027 -->

**Failure checks:** no task -> table `EditTask` by `scheduledPostId`; if absent,
re-check the row is `NOT_STARTED` + `videoId null` + campaign has a non-COMMUNITY
`brandId`. No editor alert -> `Notification` rows of type
`EDITOR_POOL_TASK_AVAILABLE`; confirm the editors are `BrandTeamMember`
EDITOR/HEAD_EDITOR of the campaign's `brandId`.

---

## 4. An editor accepts (Uber-style) and edits

**Route:** editor opens **`/editor/queue`**, sees the AVAILABLE row (creator,
brand label, the `RUGC-xxxxxx` code, the script + reference video for eyeballing
the clip), and clicks Accept -> `POST /api/editor/tasks/[id]/accept`.
<!-- app/api/editor/tasks/[id]/accept/route.ts; components/editor/EditorQueueView.tsx:158 rugcCode -->

**Expected result:**
- Atomic compare-and-set claim (`status AVAILABLE + editorUserId null -> CLAIMED`):
  the first editor wins; a concurrent second accept gets **409**; a cross-org task
  gets **404** (scoped by the acting editor's `brandId`). <!-- acceptEditTask -->
- The task moves to the editor's active board; `claimedAt` stamped;
  edit-time clock starts (accept -> done).

**Editor exports:** the editor edits, then names the export file starting with
the row's **`RUGC-<code>`** (the code carrier) and uploads it to the creator's
Drive **READY** folder (the ONLY file-delivery channel). The editor then clicks
**"Done - uploaded to READY"** on the task (manual completion, no inference from
Drive). <!-- SOP: filename starts with the code; ready-import matches code-first -->

**Failure checks:** loser sees 409 -> expected (single-winner). Editor cannot see
the task -> confirm org-wide editor scope (`lib/editor/auth.ts` + the pool query
filters `brandId`). Wrong filename (no `RUGC-` prefix) -> the import will HOLD in
step 5 (see failure table there).

---

## 5. READY import: RUGC match-first, attach, PENDING_APPROVAL

**Trigger:** the `drive-watch` repeatable poll runs **every 2 min**
(`processDriveWatchFolder` over the READY folder). For an Ultra folder it matches
the READY file to a script row by RUGC code FIRST. <!-- worker/index.ts:4629 DRIVE_WATCH_POLL_INTERVAL_MS = 2*60*1000; :3945 RUGC match FIRST -->

**Match rule:** filename must start with `RUGC[-_ ]?<6 alphanumerics>` followed
by a non-alphanumeric boundary; that code = first 6 chars of a `ScheduledPost`
cuid, uppercased. <!-- lib/drive/ready-import.ts RUGC_FILENAME_RE -->

**Expected result on a clean match:** ONE guarded transaction attaches the video
to the code-matched videoless row and sets `videoId`, `status = PENDING_APPROVAL`,
`creativePhase = FEEDBACK`, `editorState = DONE`, `editDoneAt`, `filledFromDriveAt`.
The attach uses a videoId-keyed OR-form CAS over the attachable (status, phase)
whitelist, so benign accept/submit races do not false-hold. <!-- lib/drive/ready-attach.ts; ATTACHABLE_PHASE_STATES; status forced PENDING_APPROVAL -->

**Fail-closed holds (never dispatch with filename-as-caption):** the import HOLDS
(admin-flagged, video not attached) when:
- `no-code` - filename has no parsable RUGC prefix.
- `no-candidate` - the code matches no script row of this creator.
- `ambiguous` - the code matches more than one row.
- row already filled / CAS conflict. <!-- lib/drive/ready-import-hold.ts HOLD_REASON -->

**Double-import safety:** `Video @@unique([userId, driveFileId])`; a duplicate
re-import is a P2002 already-imported no-op (storage cleaned, skipped). <!-- Inc 8 -->

**Failure checks:** video not attached -> `SystemAlert` "unmatched import" +
`ready-import-hold` reason; fix the READY filename to start with the exact
`RUGC-<code>` and re-drop. Import never runs -> step 0b `readyFolderId` fail-closed.

---

## 6. VA brand-approval queue: send to brand, then Approve (async)

**Route:** VA opens **`/va/approvals`** at shift start. Each `PENDING_APPROVAL`
card (`VaBrandApprovalCard`) for the VA's assigned creators shows the video
preview + signed download, brand + student, the brand-contact note, a
**"Send to brand"** affordance (copies shareable signed links + a one-liner), and
**Approve** / **Needs changes**. <!-- app/va/approvals; lib/va/approval-queue.ts -->

All writes go through `POST /api/va/posts/[id]/brand-decision`
(`action: SENT | APPROVED | NEEDS_CHANGES`), IDOR-scoped to the VA's assigned
creators (`userId ∈ creatorIds`; out-of-scope -> 404, wrong status -> 409).
<!-- app/api/va/posts/[id]/brand-decision/route.ts -->

**6a. Batch-send:** VA clicks "Send to brand", pastes the links into the brand's
Discord/Slack (off Ripple), and the card records `action=SENT`.
- Expected: `ScheduledPost.vaSentToBrandAt` stamped (accountability; no state
  change). Guarded on `PENDING_APPROVAL` + a brand-ready cut
  (`creativePhase=FEEDBACK` AND `editorState=DONE`). <!-- stampSentToBrand; readiness gate -->

**6b. Approve (whenever the brand answers - minutes or hours):** VA clicks
Approve -> `action=APPROVED` -> `handleApprovalDecision(APPROVED)` ->
`dispatchUltraPost` (step 7). Then `vaDecidedAt` stamped; the response returns the
assigned `scheduledAt`. <!-- route APPROVED branch; stampBrandApproved -->

**6c. Needs changes:** VA clicks Needs changes -> `action=NEEDS_CHANGES` ->
`REQUEST_REVISION` back to the SAME editor. For an Ultra script row this CLEARS
the video (`videoId=null`, `filledFromDriveAt=null`) so the editor's re-exported
READY file (same RUGC code) can re-fill it; bumps `editRevisionCount`, re-opens
the `EditTask` with the VA's note, cancels the warmup/creator reminder jobs.
<!-- requestBrandRevision; reopenEditTaskForRevision; clear scoped to ultraScriptDroppedAt != null -->

**Failure checks:** Approve returns 409 "Post is already ..." -> already
dispatched (idempotent). Approve returns 400 -> dispatch `!ok` (post stays
`PENDING_APPROVAL`, retryable); read `SystemAlert` for the dispatch-failed reason
(no slot / tx failure). SENT/APPROVE 409 "not ready for brand approval" -> the
cut was sent back to editing; wait for the editor to re-finish
(`creativePhase=FEEDBACK, editorState=DONE`).

---

## 7. Dispatch: onBrandApproval fills the next free grid slot

`dispatchUltraPost` is the single choke point. In ONE transaction it atomically
claims `PENDING_APPROVAL -> SCHEDULED`, stamps `scheduledAt` + `publishJobId` +
`vaDecidedAt`, promotes the `PostTarget` rows, and mints the two `VaWarmupTask`
rows (PRE/POST). After commit it enqueues the publish job (self-heals via
`recoverOverdueScheduledPosts` if enqueue fails) and fires creator + VA reminders
(immediate "warm up now" if the pre-window already opened). It NEVER throws.
<!-- lib/ultra/dispatch.ts runUltraDispatch -->

**VA reminder lead + deep link:** the VA pre-reminder is threaded the RESOLVED
`warmupPreMin` from the dispatched slot's `VaShiftProfile` (default 10 min,
`WARMUP_PRE`) so it fires at exactly the PRE warmup task's `windowStart`
(`slot − warmupPreMin`), not the unrelated `SiteSettings.prePostScrollMin`
default a bare call to `scheduleVaWarmupRemindersForUltraPost` would otherwise
use. Both the in-app notification and the reminder email deep-link to
`/va/today#task-{postId}` (the runsheet task row anchor). <!-- lib/ultra/dispatch-effects.ts refireReminders passing {preLeadMin: warmupPreMin, postLeadMin: warmupPostMin}; lib/va/warmup-reminder.ts:126 preRunAt = scheduledAt − preMin, :250 url = `${appUrl()}/va/today#task-${postId}`, :306 linkUrl same shape -->

**Slot algorithm (`onBrandApproval`, pure):** drop the video into its campaign's
next free grid slot where (1) warmup is still doable
(`slot − warmupPreMin ≥ now + 5 min`), (2) VA stagger `≥ VA_MIN_GAP` (15 min)
across ALL the VA's placed times, (3) same-account gap `≥ 120 min`. If none today,
roll forward day-by-day at the same local wall-time (DST-correct) and take the
first slot that clears the SAME predicate; jitter (±3 min, seeded on post id)
applied last. Horizon exhausted -> `NoQualifyingSlotError` -> admin
"no slot available" alert (never an occupied slot). <!-- on-brand-approval.ts -->

### 7a. Verify §2.3 spacing across 3 mock creators

With the VA shift 12:00-20:00 (lunch 15:00-15:30), interval 2h, offsets
0/+15/+30/+45/+60 per campaign, approving videos should fill the grid so that
every brand keeps its own 2h cadence AND no two warmups sit within 15 min. Worked
grid (jitter omitted):

| Student-Brand | dailyVideos | offset | slots |
|---------------|-------------|--------|-------|
| Jake-NutriCo | 3 | 0 | 12:00, 14:00, 16:00 |
| Jake-GymShark | 2 | +15 | 12:15, 14:15 |
| Mia-GlowSkin | 3 | +30 | 12:30, 14:30, 16:30 |
| Mia-FitFuel | 2 | +45 | 12:45, 14:45 |
| Sam-VoltEnergy | 3 | +60 | 13:00, 15:00 -> skipped into 15:30 (lunch), 17:00 |

- Approve NutriCo video 1 at (say) 12:40 -> it should take **14:00** (12:00 is
  past and un-fillable). <!-- earliestFill = now + 5min; warmup-doable -->
- **Next-day rollover:** approve a video at 19:50 (no warmable slot left today)
  -> it should take **tomorrow 12:00** for that campaign. <!-- MAX_OVERFLOW_DAYS loop -->

**Expected observable:** `ScheduledPost.scheduledAt` matches the expected slot
(±3 min jitter); two `VaWarmupTask` rows exist keyed `(postId, PRE)` and
`(postId, POST)` with windows `[T−10,T]` and `[T,T+5]`. <!-- prisma VaWarmupTask @@unique([scheduledPostId,kind]) -->

**Failure checks:** two warmups < 15 min apart -> re-check campaign
`postIntervalMin` and the per-campaign offsets (pilot must stay ≤ ~8 campaigns/VA
or the phase-offset invariant cannot hold - see the build-log owner design flag).
Wrong slot -> table `ScheduledPost.scheduledAt`; verify against the grid above.
No warmup tasks -> the dispatch tx rolled back (post stayed `PENDING_APPROVAL`);
read `SystemAlert` for the dispatch failure.

---

## 8. VA runsheet: List + Agenda, exact Chrome profile

**Route:** VA home is **`/va/today`** with a **List (default) <-> Agenda** toggle.
<!-- app/va/today/page.tsx:5 "List (default) <-> Agenda toggle"; VaRunsheetAgenda -->

- **List:** chronological warmup tasks across assigned creators; per post
  `WARMUP T−10` (actionable) / `POST T` (informational, auto) / `ENGAGE [T,T+5]`
  (actionable); a "next task up" hero card with countdown and the one-line
  instruction naming the exact **Chrome profile** `{Student}-{Brand}` +
  `vpnRegion` + the IG/TikTok @handles to scroll. Lunch divider; red "tight
  spacing" badge if two tasks < 15 min apart. <!-- lib/va/runsheet.ts; lib/va/profile-name.ts -->
- **Agenda:** the SAME tasks as `[T−10,T+5]` blocks on a day/7-day grid,
  color per creator, lunch shaded, tap -> the List task (`#task-{postId}`). <!-- VaRunsheetAgenda.tsx -->

**Profile name derivation:** `{firstName/handle}-{brandName}` -> e.g.
`Jake-NutriCo`. Verify the runsheet row and hero card render this exact string.
<!-- lib/va/profile-name.ts -->

**Money-free rail:** the VA task exposes platform + @handle (needed to warm the
account) but NEVER tokens, hashtags, or pay fields. <!-- lib/planner/viewer-post.ts whitelist -->

**Claim/complete:** VA claims a task -> `POST /api/va/warmup-task/[id]/claim`
(stamps `claimedAt`), completes -> `POST /api/va/warmup-task/[id]/complete`
(stamps `completedAt`), atomic guards. <!-- lib/va/warmup-task-actions.ts -->

**Failure checks:** task missing from the runsheet -> `VaWarmupTask` by
`scheduledPostId`/`vaUserId`, and confirm `windowStart` is within the rendered
day. Wrong profile name -> `VaAssignment.vpnRegion` + creator firstName/handle +
`campaign.brandName`.

---

## 9. Google Calendar: subscribable ICS feed

**Route:** on `/va/today` the **"Add to Google Calendar"** card
(`VaCalendarSubscribeCard`) surfaces the personal feed URL (fetched from
`GET /api/va/calendar-url`); the VA subscribes once in Google Calendar
("Other calendars -> From URL"). <!-- components/va/VaCalendarSubscribeCard.tsx:110; app/api/va/calendar-url/route.ts -->

**Feed:** `GET /api/va/calendar/[token]` returns a `VCALENDAR` of the VA's
upcoming warmup+post events. The token is an **HMAC over `NEXTAUTH_SECRET`**
(not a stored column), verified in-route -> `vaUserId`, then scoped identically to
the runsheet. This is the ONLY `/api/va/*` path exempt from the VA-session
middleware (Google fetches it unauthenticated); a bad/forged/stale token or a
since-demoted VA both return **404** (no enumeration). <!-- app/api/va/calendar/[token]/route.ts; middleware.ts isVaCalendarFeed GET-only regex -->

**Expected observable:** one event per post spanning `[T−10, T+5]`, title leads
with the profile name (`[WARM-UP + POST] Jake-NutriCo - 12:00`), description
carries the Chrome profile + VPN + @handles + runsheet deep link. After subscribe,
newly-dispatched posts appear on the next Google poll (minutes to hours). The
in-app runsheet + email reminders remain the real-time source. <!-- lib/va/calendar.ts -->

**Failure checks:** feed 404 -> the token is stale/forged OR the account is no
longer `AccountRole=VA`. Events missing -> confirm the posts are `SCHEDULED` with
`VaWarmupTask` windows in the next ~30 days.

---

## 10. Publish at grid time, then engage

**Trigger:** the delayed publish job fires at `scheduledAt`; the publish worker
posts to every promoted `PostTarget`. **[OWNER-SETUP]** For the smoke test use
disposable/sandbox social accounts - **there is no code-level dry-run publish
flag** (the `dryRun` in `lib/queue.ts` is for scrape backfills, not publish), so
"test mode" means test accounts + inspecting the result rows rather than a flag.
<!-- lib/queue.ts:576 dryRun is scrape-only; no publish dry-run found -->

**Expected observable:** at `scheduledAt`, `ScheduledPost.status -> PUBLISHING ->
PUBLISHED` (or per-target), `PostTarget.status` transitions, `PostLog` rows record
the publish, external URLs stored. <!-- worker publish path -->

**Engage (POST warmup):** the `POST` window `[T, T+5]` warmup task is now
actionable on the runsheet; the VA engages right after go-live while still logged
into the profile, then completes the task. <!-- VaWarmupTask kind=POST -->

**Failure checks:** post did not publish at grid time -> `scheduled-overdue-recovery`
cron (every 5 min) re-enqueues via `publishJobId` CAS; read `SystemAlert` for a
dispatch/enqueue failure and check `ScheduledPost.publishJobId`. Publish error ->
`PostLog` + per-target error, and the transient-retry path (auto-retry on 502/network).

---

## 11. MISSED sweep: a skipped warmup becomes visible

**Trigger:** the `va-warmup-missed-sweep` cron runs **every 5 min**
(`markMissedWarmupTasks`). <!-- worker/index.ts:1998 -->

**Expected observable:** any `VaWarmupTask` with `status = PENDING`,
`claimedAt = null`, `windowEnd < now` flips to `MISSED` (one atomic `updateMany`).
A CLAIMED-but-unfinished task is deliberately LEFT PENDING (the VA picked it up,
so it is not a silent miss). The MISSED count surfaces on the runsheet + VA
accountability + the admin ops panel. <!-- lib/va/warmup-missed-sweep.ts -->

**To exercise it:** let a PRE window close without claiming it, wait one sweep
tick, and confirm the task is `MISSED`.

**Failure checks:** task not marked -> confirm it was truly unclaimed
(`claimedAt IS NULL`) and `windowEnd < now`; a claimed task stays PENDING by
design.

---

## 12. Admin "Today's operations" panel (cross-check)

**Route:** admin Ultra tab -> `GET /api/admin/ultra/operations`. Per creator:
next post time, assigned VA, today's warmup task state, all-time missed count, and
config warnings (no VA / VA without shift profile / READY folder not configured /
post interval unset). Use it as the single-pane cross-check for every step above.
<!-- app/api/admin/ultra/operations/route.ts; lib/ultra/ops-panel.ts -->

> Note: the panel's "today" window is the UTC day, not the VA's shift timezone
> (documented post-pilot refinement). <!-- ops-panel route TODO -->

---

## Appendix A - one-line cron reference (worker)

| Cron | Interval | Does |
|------|----------|------|
| `ultra-script-drop` | daily 07:00 UTC | drops scripts (step 1) |
| `drive-watch` poll | every 2 min | READY import / RUGC match (step 5) |
| `editor-pool-mint` | every 5 min | mint EditTask + alert pool (step 3) |
| `editor-pool-stale-sweep` | every 5 min | stale nudges (step 3) |
| `va-warmup-missed-sweep` | every 5 min | mark MISSED (step 11) |
| `scheduled-overdue-recovery` | every 5 min | re-enqueue missed publish jobs (step 10) |
| `ultra-late-backlog-sweep` | every 5 min | mark unfilmed rows `isLate` + admin backlog alert (step 1) |
| `drive-token-refresh` | every 45 min | keep Google tokens fresh |

## Appendix B - the full happy path in one line

script-drop email -> film -> phone-upload to Drive RAW -> pool-mint EditTask +
editor alert -> `/editor/queue` accept -> edit + export `RUGC-xxxxxx...` to Drive
READY -> drive-watch import attaches video, row -> PENDING_APPROVAL -> `/va/approvals`
batch-send to brand, then Approve -> `dispatchUltraPost` fills the next free grid
slot -> `/va/today` runsheet (List + Agenda) shows the warmup task with the exact
Chrome profile -> subscribed Google Calendar feed shows the event -> publish at
grid time -> engage (POST warmup) -> MISSED sweep catches any skipped warmup.
