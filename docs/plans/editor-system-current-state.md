# Editor system — current state map (recon for Q12, the editing marketplace)

Read-only reconnaissance, 2026-07-30, against `main` @ `373053b8`.
No code was changed. Production DB was read with `count`/`groupBy`/`findMany`/one raw
`SELECT` only.

**Headline: the owner's hypothesis is right and my caller's hypothesis is also right — there
are TWO editor subsystems living side by side.** One is assignment-based and ungated; the
other is a real org-wide first-to-claim POOL with a correct atomic CAS claim, and it is
ULTRA-gated. The pool is exactly the shape Q12 asks for. It has **never executed in
production** (0 `EditTask` rows) because there are **0 ULTRA users**.

---

## 0. Production reality (read-only, aggregate only)

| Metric | Value |
|---|---|
| `BrandTeamMember` rows by role | `MANAGER` 5, `OWNER` 1, `EDITOR` 1, `HEAD_EDITOR` 1 |
| **Editor seats (`EDITOR` + `HEAD_EDITOR`)** | **2 rows / 2 distinct users** |
| Orgs holding ≥1 editor seat | **2** (one seat each — so each org's "pool" is 1 editor) |
| `EditorAssignment` rows | **4** (2 distinct editors, 4 distinct creators) |
| **`EditTask` rows (the pool)** | **0** — every status bucket empty |
| `ScheduledPost` rows with `ultraScriptDroppedAt` set | **0** |
| `EditBreak` rows | 2 |
| Users by plan | `MAX` 139 (135 CREATOR + 4 BRAND), `FREE` 12, `ADMIN` 3, `PRO` 1, **`ULTRA` 0** |
| `ScheduledPost` total / with reference video | 4,462 / **42** (`referenceVideoId` and `referenceVideoSnapshot` agree exactly) |

Three things follow directly:

1. **The pool subsystem is dead code in production, not a live feature.** 0 tasks ever
   minted. There is no migration/backfill risk in changing its semantics, and no live
   editor workflow to break.
2. **The real editor pool is 2 people, in 2 DIFFERENT orgs.** A "crowdsourced" marketplace
   against today's data would fan a request out to exactly one editor, because the pool
   read is org-scoped (see §2). Recruiting editors is a prerequisite, not a side quest.
3. **Most `MAX` users are trial users** (registration sets `plan: "MAX"` + a 7-day trial;
   `effectivePlan` collapses an undecided expired trial to `FREE` — `lib/plan.ts:114-126`).
   "Open it to PRO and MAX" therefore needs a decision about whether it means *stored*
   plan or *effective* plan. Only 1 user is a stored `PRO`. **Uncertain — ask.** The safe
   default is `effectivePlan` (the repo-wide convention), which excludes expired trials.

---

## 1. The data model

### 1.1 `EditTask` — YES, an "a video that needs editing" entity ALREADY EXISTS
`prisma/schema.prisma:6051-6096`. This is the answer to the most important question in the
brief: **you do not need to create an edit-request entity; one exists.**

| Field | Type | Notes |
|---|---|---|
| `id` | `String @id @default(cuid())` | |
| `scheduledPostId` | `String @unique` | **1:1 with `ScheduledPost` — the idempotency key.** A re-mint is a P2002 no-op. |
| `creatorUserId` | `String` | FK → `User`, cascade |
| `campaignId` | `String?` | FK → `Campaign`, `SetNull` |
| `brandId` | `String?` | **Denormalized org id** (`Campaign.brandId`) snapshotted at mint; powers the org-wide pool read with no join. Nullable. |
| `status` | `String @default("AVAILABLE")` | Free-form String, not an enum (schema:6061-6063 says this matches the `VaWarmupTask.status` / `ScheduledPost.editorState` convention) |
| `editorUserId` | `String?` | Null until claimed. FK `onDelete: SetNull` — this is why an orphan sweep exists. |
| `claimedAt` / `submittedAt` | `DateTime?` | |
| `footageReadyAt` | `DateTime?` | Set once (null→now) when RAW footage is detected in Drive. Drives the "Footage ready" badge + pool sort. |
| `revisionNote` | `String? @db.Text` | The VA's "needs changes" note, persisted on re-open |
| `editRevisionCount` | `Int @default(0)` | Mirrors `ScheduledPost.editRevisionCount` |
| `lastNudgedAt` | `DateTime?` | Stale-nudge cooldown |
| `createdAt` / `updatedAt` | | |

Indexes: `[brandId, status]` (pool read), `[editorUserId, status]` (my-claimed),
`[status]`, `[status, claimedAt]` (stale sweep). Unique: `scheduledPostId`.
Schema comment 6048-6050 asserts the table is **MONEY-FREE** and RLS-locked deny-all to
anon/authenticated (service-role Prisma bypasses RLS).

**Lifecycle states** — `EDIT_TASK_STATUS`, `lib/editor/pool.ts:33-46`:
`AVAILABLE | CLAIMED | SUBMITTED | DONE | VOID`.
`DONE` is declared but **I found no code path that writes `DONE`** — the terminal states
actually reached are `SUBMITTED` and `VOID`. Worth confirming before relying on it.

**Every transition and who performs it:**

| Transition | Code | Trigger |
|---|---|---|
| — → `AVAILABLE` (mint) | `mintEditTask`, `lib/editor/pool.ts:172-215` | `mintPoolTasksForOpenUltraRows` (`lib/editor/pool-mint.ts:61`) from the worker cron `worker/index.ts:1918`; and `mintOpenUltraRowsForCreator` (`pool-mint.ts:140`) from the RAW-arrival signal `lib/editor/raw-footage-signal.ts:184` |
| `AVAILABLE` → `CLAIMED` | `acceptEditTask`, `lib/editor/pool.ts:247-338` | `POST /api/editor/tasks/[id]/accept` |
| `CLAIMED` → `SUBMITTED` | `submitEditTask`, `lib/editor/pool-submit.ts:65-103` | `POST /api/editor/tasks/[id]/submit` |
| `AVAILABLE`/`CLAIMED` → `SUBMITTED` (Drive) | `editTaskSubmitArgs`, `lib/drive/ready-import.ts:412`, applied at `lib/drive/ready-attach.ts:284` | the ULTRA Drive READY-folder importer (worker) — **a second, non-UI submit path** |
| `AVAILABLE`/`CLAIMED` → `VOID` | `voidPoolTaskForCancelledPost`, `lib/editor/pool.ts:349-364` | creator cancels the row — `app/api/posts/[id]/route.ts:2819` |
| `CLAIMED` → `VOID` (in-tx) | `lib/editor/pool.ts:319-326` | accept lands on a dead post; the just-won claim is voided in the same tx |
| `SUBMITTED` → `CLAIMED` or `AVAILABLE` (re-open) | `reopenEditTaskForRevision`, `lib/editor/pool.ts:383-449` | VA "needs changes" — `lib/va/brand-decision.ts:253` |
| `CLAIMED` → `AVAILABLE` (orphan recovery) | `reopenOrphanedClaimed`, `lib/editor/stale-nudge.ts:67-73` | worker sweep; recovers tasks whose claiming user was deleted (`editorUserId` nulled by the FK) |
| `CLAIMED` → `AVAILABLE` (departed editor) | `lib/editor/stale-nudge.ts:110-135` and `detachEditorFromOrg`, `lib/editor/task-detach.ts:56+` | editor loses their seat / role changes; runs inside `removeTeamMember`'s tx |
| task deleted / detached on org move | `lib/editor/pool-org-cleanup.ts:59-84` | creator changes org |

There is **no editor-initiated unclaim/release**. Searched — no such route or lib function
exists. The only paths out of `CLAIMED` are submit, void, seat loss, or user deletion.
The 6h stale nudge (`stale-nudge.ts:21`) only *notifies*; it never reclaims. **This is
exactly the "abandoned job" gap Q12.2 flags as unspecified, and it is real.**

### 1.2 `ScheduledPost` — the editing lifecycle actually lives here
`prisma/schema.prisma:1134+`. The `EditTask` is a pool wrapper; the *work state* is on the
post:
- `creativePhase` (`CreativePhase` enum, schema:1125-1132): `NOT_STARTED | FILMING |
  EDITING | FEEDBACK | ERROR | POSTED`
- `editorState` (String, schema:1286): `NOT_STARTED | IN_PROGRESS | DONE`
- `editStartedAt`, `editDoneAt`, `editedByUserId` (schema:1287-1289)
- `editRevisionCount` (:1291), `editNetMs` (:1300), `editBreakCount` (:1302)
- index `[editedByUserId, editorState]` (:1399)

The pure state machine is `planEditorTransition` in `lib/editor/workflow.ts:98-180`:
`NOT_STARTED --START--> IN_PROGRESS --FINISH--> DONE`, and `FINISH` is the **single**
place that writes `creativePhase: "FEEDBACK"` for an editor (workflow.ts:12-14, :173).

### 1.3 `EditorAssignment` — the assignment-based (non-pool) layer
`prisma/schema.prisma:6016-6031`. `id`, `brandId`, `editorUserId`, `creatorUserId`,
`createdAt`; three cascade FKs; `@@unique([editorUserId, creatorUserId])`; indexes on
`brandId`, `editorUserId`, `creatorUserId`. Many↔many *within one org* — the docblock
(6008-6015) is explicit that this binds an editor to specific students.

### 1.4 `BrandTeamMember` — the editor seat
`prisma/schema.prisma:3406-3417`. `role String @default("MANAGER")` with the comment
`OWNER | MANAGER | EDITOR | HEAD_EDITOR | VA`. **A free-form String, not an enum.**
`@@unique([brandId, userId])` — one seat per (org, user), so a user cannot be both EDITOR
and VA in the same org. `EDITOR_STAFF_ROLES = ["EDITOR","HEAD_EDITOR"]`
(`lib/editor/session.ts:15-18`).

### 1.5 `EditBreak` — pause/resume
`prisma/schema.prisma:6110-6132`. Per-post editor break rows; a partial unique index
(`endedAt IS NULL`) added in the migration (not expressible in Prisma) guarantees at most
one open break per post. Also MONEY-FREE by declaration (:6107).

### 1.6 `BrandMembership.preferredEditorUserId`
`prisma/schema.prisma:3105-3106`, FK `SetNull`. See §4.

---

## 2. Assignment vs pool — RESOLVED

**Both exist. They are deliberately layered, and the docblocks say so.**
`lib/editor/pool.ts:5` — *"The ADDITIVE Ultra layer on top of the per-creator
EditorAssignment flow — non-Ultra editing is untouched."*
`app/api/editor/queue/route.ts:6-8` — *"the queue is NOT scoped to per-creator
EditorAssignment (that's the non-Ultra path)."*

### 2.1 `/api/editor/queue` read completely
`app/api/editor/queue/route.ts` is 20 lines: `requireEditor()` → `getEditorPoolQueue(userId,
brandId)` → JSON. All logic is `lib/editor/pool-queue.ts:158-190`.

Returns `{ available: EditorPoolRow[], claimed: EditorPoolRow[] }`, each bucket capped at
`MAX_ROWS = 200` (`pool-queue.ts:19`), ordered `createdAt asc`.

Scoping:
- `available`: `{ brandId, status: "AVAILABLE", creator: { creatorMemberships: { some: {
  brandId } } } }` (`pool-queue.ts:172`) — **org-wide, NOT filtered by `editorUserId` and
  NOT filtered by `EditorAssignment`.** Any editor in the org sees every available task.
- `claimed`: the same plus `editorUserId` (`pool-queue.ts:176-181`) — only your own, and
  double-scoped by `brandId` so a multi-org editor can't see their own other-org claims.
- The `creatorMemberships.some({ brandId })` predicate is a documented defense-in-depth
  net (`pool-queue.ts:163-169`) against the denormalized `EditTask.brandId` going stale.

Row payload is a deliberate money-free whitelist (`pool-queue.ts:9-13, 65-86`): creator
id/name, campaign name + brand name, `rugcCode` (derived `RUGC-<first 6 of postId>`,
`pool.ts:85-87`), script, caption, the reference-video preview decoded from
`referenceVideoSnapshot`, `revisionNote`, `editRevisionCount`, `claimedAt`, `createdAt`,
`footageReadyAt`, and `boardHref = /editor/<creatorId>`.
`available` is sorted footage-ready-first, oldest-footage-first
(`sortFootageReadyFirst`, `pool-queue.ts:137-152`).

### 2.2 Can an editor act on work not assigned to them? — YES, in the pool
Via the pool: yes. `getEditorPoolQueue` never consults `EditorAssignment`, and
`acceptEditTask` never consults it either. Org membership as an EDITOR/HEAD_EDITOR is the
only requirement.

Via the assignment path: no. Every non-pool editor route bounds itself to
`requireEditor().creatorUserIds`:
`app/api/editor/videos/route.ts:14-17`, `app/api/editor/videos/[id]/route.ts:59,94`,
`app/api/editor/planner/route.ts:20-26`, `app/api/editor/creators/[id]/videos/route.ts:6-9`,
`app/api/editor/creators/[id]/stats/route.ts:11-14`,
`app/api/editor/creators/[id]/drive-watch/route.ts:63`,
`app/api/editor/dashboard/route.ts:78-85`, `app/api/editor/performance/route.ts:6-10`,
`lib/editor/videos.ts:63,71,145`.

So the workspace an editor sees is a hybrid: an assignment-scoped dashboard/board plus an
org-wide claim queue.

### 2.3 The CLAIM operation — it exists and it IS atomic
`acceptEditTask`, `lib/editor/pool.ts:247-338`. One `prisma.$transaction`:

```ts
const claim = await tx.editTask.updateMany({
  where: { id: editTaskId, status: "AVAILABLE", editorUserId: null, brandId },
  data:  { status: "CLAIMED", editorUserId, claimedAt: now },
});
if (claim.count === 0) { /* 409 if it exists in-org, else 404 */ }
```

This is a genuine conditional update (compare-and-set) on `(status, editorUserId)`, not a
read-then-write. **The loser of a concurrent accept matches 0 rows and gets 409.** Correct.
`brandId` is folded into the same predicate, so a cross-org id matches 0 rows and 404s
without leaking existence (`pool.ts:268-277`).

It also does more than claim: (b) it drives the linked post into `EDITING/IN_PROGRESS`
guarded on `editorState = NOT_STARTED` **and** `status NOT IN DEAD_POST_STATUSES`
(`pool.ts:289-301`, `DEAD_POST_STATUSES = CANCELLED|FAILED|PUBLISHED|PARTIALLY_PUBLISHED`
at `pool.ts:57-62`); and (c) if that matched 0 rows it *classifies* the miss — a dead post
voids the just-won claim in the same transaction and returns 409, a live-but-already-moved
post keeps the claim (`pool.ts:303-334`).

`submitEditTask` (`lib/editor/pool-submit.ts:74-82`) uses the same pattern, guarded on
`(id, status=CLAIMED, editorUserId=mine, brandId=my-org)`, with a `SubmitAbort` sentinel
that rolls the whole transaction back so a `SUBMITTED` task can never sit behind a post
that failed to advance (`pool-submit.ts:37-45, 97-102`).

**No claim race found. I looked for one specifically. There isn't one.** The pool's
concurrency work is the strongest part of this subsystem, and Q12.2's instruction to "use
a conditional update / CAS" is already satisfied by `pool.ts:255-267` — that is the
in-repo precedent to copy, not something to build.

### 2.4 The one place the pool is NOT what Q12 wants: it is ORG-scoped, not global
Every pool read and write filters `brandId`:
`pool-queue.ts:172,176`, `pool.ts:260` (accept), `pool-submit.ts:79` (submit).
`requireEditor` resolves `brandId` as the editor's **oldest** EDITOR/HEAD_EDITOR seat
(`lib/editor/auth.ts:83-95`) — a multi-org editor acts under exactly one org at a time and
cannot switch.

Q12.2 says *"The video is sent to ALL the editors"*. Today it is sent to all editors **of
that creator's org**. With 2 editors in 2 different orgs, today's behaviour is
"fan out to 1". Whether a marketplace pool should be global (Ripple-wide) or stay
org-scoped is the single largest architectural decision in this feature and it is
**not answered by the spec — ask.** My recommendation is a Ripple-platform-org pool
(`lib/platform-org.ts` / `isPlatformOrgId` already exists and
`lib/editor/assignments.ts:114-155` already special-cases the platform org), because a
global unscoped pool would break the `brandId` predicate in all three CAS statements and
delete the cross-org IDOR protections those predicates provide.

---

## 3. The plan gate

### 3.1 First: the `ln` question — it is a TOOL ARTIFACT, not an alias and not a concept
There are **zero** occurrences of the token `ln` in this repo's `.ts`/`.tsx`/`.prisma`/`.md`
sources (exhaustive `rg '\bln\b'` across all tracked text excluding `node_modules`,
`.next`, `playwright-report`, `.codegraph`, minified JS: no hits).

I reproduced the exact corruption. It is ripgrep's `--replace` flag being absorbed into a
bundled short-flag group, so the *replacement string* overwrites the matched text:

```
$ rg -rln '"ULTRA"' lib/editor/assignments.ts
      student.plan !== ln ||
$ rg -n '"ULTRA"' lib/editor/assignments.ts        # ground truth
126:      student.plan !== "ULTRA" ||
```

`rg -rln` parses as `-r ln` (`--replace ln`), not `-r -l -n`. I hit the same bug myself in
this session with `rg -rn -i 'unclaim'`, which printed `nED_STALE_MS` for
`UNCLAIMED_STALE_MS`. **So: `ln` = `"ULTRA"`. Every "plan != ln" is `plan !== "ULTRA"`;
"ln→PRO" is "ULTRA→PRO".** No redaction, no alias, nothing to reconcile.
(Practical note for whoever builds this: never pass `-r` to `rg` when you want line
numbers. Use `rg -n`.)

### 3.2 The gate is on the CREATOR's plan, never on the editor
`requireEditor` (`lib/editor/auth.ts:69-119`) checks **no plan at all** — only a
`BrandTeamMember` row with role in `EDITOR_STAFF_ROLES`. The `/editor` surface is not
plan-gated. What is ULTRA-gated is **which creators' videos are allowed to become pool
tasks**.

`ULTRA_MANAGED_PLAN = "ULTRA"` (`lib/ultra/managed.ts:29`);
`isUltraManagedPlan` (:32), `isUltraManagedCreator` (:42, resolves `effectivePlan` first).
`lib/ultra/managed.ts:13-20` documents why the DB predicate `plan: "ULTRA"` is exactly
equivalent to `effectivePlan(user) === "ULTRA"`: ULTRA is operator-granted and never
trial-resolved. **That equivalence breaks the moment you add PRO/MAX**, because a trial
user's *stored* plan is `MAX` while their *effective* plan may be `FREE`
(`lib/plan.ts:114-126`). Any widened DB-level predicate must be re-derived, not just
extended with two more strings. **This is the sharpest correctness trap in the whole
change.**

### 3.3 EVERY gate site — complete list

**A. Gates that decide whether a video enters the pool (the ones Q12.1 is asking about):**

| # | Site | Predicate | Effect if missed |
|---|---|---|---|
| A1 | `lib/editor/pool-mint.ts:50` | `user: { plan: ULTRA_MANAGED_PLAN }` inside `openUltraScriptRowWhere()` | **The primary gate.** Shared by both mint paths by design (`pool-mint.ts:29-33`) so they can't drift. Widen here and both paths widen. |
| A2 | `lib/editor/pool-mint.ts:45` | `ultraScriptDroppedAt: { not: null }` | **The hidden gate.** `ultraScriptDroppedAt` is ULTRA script-drop provenance (`schema.prisma:1192-1195`) and is **null on every manually-created row** — production has **0** rows with it set. Widening only A1 changes nothing: the sweep still matches zero PRO/MAX rows. |
| A3 | `lib/editor/pool-mint.ts:46-47` | `videoId: null` and `creativePhase: "NOT_STARTED"` | An ingredient-based edit request has no finished video yet, so `videoId: null` is fine — but `creativePhase` must be `NOT_STARTED`, which conflicts with any UI that sets a phase at request time. |
| A4 | `lib/editor/pool.ts:189` | `if (brandId === null && !isUltraManagedCreator(post.user)) return {reason:"no-brand"}` | Fail-closed. A PRO/MAX creator with a brand-null campaign is **silently refused a task** with a diagnostic-only reason. Docblock `pool.ts:160-171` explains the rationale (avoid org-less phantoms). Must be revisited: most PRO/MAX creators post own content with no brand. |
| A5 | `lib/editor/raw-footage-signal.ts:184` | calls `mintOpenUltraRowsForCreator` → A1+A2+A3 | Inherits the gate; nothing separate to change. |

**B. Downstream gates that will silently swallow a widened pool's output:**

| # | Site | Predicate | Effect |
|---|---|---|---|
| B1 | `lib/va/approval-queue.ts:119` | `user: { plan: ULTRA_MANAGED_PLAN }` | The VA approval queue is ULTRA-only. `submitEditTask` drives the post to `FEEDBACK/DONE` "so it reaches the VA queue" (`pool-submit.ts:50-52`) — for a PRO/MAX creator it will reach **nothing**. Q12.6's return path is "creator clicks Add to Post Planner", so PRO/MAX arguably should NOT go to the VA queue — but that means the submit path needs a different terminal behaviour, not just a widened filter. |
| B2 | `lib/drive/ready-import.ts:158` | `ultraScriptDroppedAt: { not: null }` in `codeCandidateQueryArgs` | The Drive READY importer — the mechanism that actually attaches the finished cut and flips status — matches rows by `id startsWith <RUGC code>` **scoped to ULTRA script rows**. A PRO/MAX edit delivered via Drive would never match. |
| B3 | `lib/drive/ready-attach.ts:284` | applies `editTaskSubmitArgs` | Second submit path; inherits B2's scope. |
| B4 | `lib/editor/pool-mint.ts:80-86` | `if (brandId)` before `notifyPoolEditors` | A brand-null task notifies **nobody** from the mint sweep. `raw-footage-signal.ts` has a platform-org fallback (`:257-259`) but the cron sweep does not. |
| B5 | `lib/editor/stale-nudge.ts:181` | `brandId: { not: null }` | Brand-null tasks are excluded from the unclaimed-pool admin alert (rationale at `:172-176`). A brand-null PRO/MAX pool would be **unmonitored**. |

**C. Org/role gates on the editor surface (not plan gates, but they bound the feature):**

| # | Site | What it enforces |
|---|---|---|
| C1 | `lib/editor/auth.ts:83-94` | Must hold a `BrandTeamMember` seat with role in `EDITOR_STAFF_ROLES`. Acting org = **oldest** such seat, deterministic, not switchable. 403 otherwise; fail-closed on DB error (`:89`). |
| C2 | `lib/editor/auth.ts:122-129` | `requireHeadEditor` — HEAD_EDITOR only, for assignment management |
| C3 | `lib/editor/pool-queue.ts:172,176` | Pool read filtered by `brandId` + creator-still-in-org |
| C4 | `lib/editor/pool.ts:260` | Accept CAS includes `brandId` |
| C5 | `lib/editor/pool-submit.ts:79` | Submit CAS includes `brandId` |
| C6 | `middleware.ts:297-360` | Editor-surface confinement: an editor anywhere else is bounced to `/editor`; a non-editor hitting `/editor` or `/api/editor` is redirected/403'd. Dual-account exemption for `isCreatorEnabled` (`:329`). |
| C7 | `app/editor/layout.tsx:57,87,92-98` | Client guard on `sessionIsEditor(user.teamMemberships)`, with an admin-impersonation admit path |
| C8 | `lib/editor/session.ts:53-57` | `sessionIsEditor` — and note `user.role === "BRAND"` is excluded outright |

**D. ULTRA gates on the ADMIN provisioning surfaces:**

| # | Site | Predicate |
|---|---|---|
| D1 | `app/api/admin/ultra/editor-assignments/route.ts:72` | assignable creator pool = `{ plan: ULTRA_MANAGED_PLAN, role: "CREATOR" }` |
| D2 | `app/api/admin/ultra/editor-assignments/route.ts:137` | rejects `creator.plan !== ULTRA_MANAGED_PLAN` |
| D3 | `lib/editor/assignments.ts:126` | `student.plan !== "ULTRA"` — blocks the platform-org auto-attach for non-ULTRA creators (only on the `!studentMembership` branch, `:114-155`) |
| D4 | `app/api/admin/campaigns/[id]/route.ts:401,405` | `user: { plan: ULTRA_MANAGED_PLAN }` capacity counting |
| D5 | `lib/ultra/schedule-context.ts:217`, `lib/ultra/script-drop.ts:800` | the ULTRA script-drop machinery that *creates* the rows A2 depends on |

**Not a gate:** the assignment-based handoff is already open to every plan.
`app/api/posts/[id]/route.ts:2844-2852` fires `notifyEditorsVideoHandedOff` /
`notifyEditorsRevisionRequested` on any `creativePhase → EDITING` transition **with no plan
check**. So a PRO/MAX creator can *already* hand a video to an assigned editor today. What
they cannot do is create a claimable pool request.

**Minimum honest gate count for "open the pool to PRO and MAX": 5 sites in group A, plus
at least B1+B2 to make the output land anywhere.** Changing only A1 (the one that greps as
`plan != ln`) produces a feature that compiles, ships, and does nothing.

---

## 4. Who is an editor

**Ordinary Ripple `User` rows holding a `BrandTeamMember` seat with `role` `"EDITOR"` or
`"HEAD_EDITOR"`.** Not a global `User.role`, not a separate account type.
`lib/editor/auth.ts:4-5` is explicit: *"An EDITOR is org-side video staff: a
`BrandTeamMember` whose `role` string is 'EDITOR' (NOT a global account role)."*

**How you become one: admin/leader-provisioned invite only. There is no self-serve path.**
- `POST /api/brand/team` (`app/api/brand/team/route.ts:54`) and `POST /api/community/team`
  (`app/api/community/team/route.ts:46`) accept `role: z.enum(["MANAGER","VA","EDITOR",
  "HEAD_EDITOR"])`. Only OWNER/MANAGER may invite, and a VA/EDITOR explicitly may not
  (`brand/team/route.ts:112-116` — the session `teamRole` collapses VA/EDITOR to MANAGER,
  so the raw role is re-read).
- `lib/team/provision.ts:85` types the role; `:106-107, 224` enforce a **cross-org
  confined-workspace guard** — a VA/EDITOR/HEAD_EDITOR may hold **only one** confined
  staff seat, so an invite granting a second one is refused. **This directly limits a
  crowdsourced marketplace: an editor cannot be seated in many orgs.** With a global or
  platform-org pool this constraint is satisfiable; with per-brand pools it is not.
- `schema.prisma:4248-4263` — a shared org invite link, roles limited to
  `"EDITOR" | "VA" | "MANAGER"` on accept.
- Editors can also be auto-provisioned as coaching accounts: FREE plan, `trialEndsAt:
  null` so the trial gate can never bounce them (`lib/team/provision.ts`,
  `docs/maps/plan-gating.md:100-107`). *"never gate team features on the coach's own
  plan"* — that convention is the right one to keep for editors.

**Are they platform staff on a Ripple-owned org?** Partly, by intent.
`lib/platform-org.ts`'s `isPlatformOrgId` is used at `lib/editor/assignments.ts:115` to
auto-attach an unattached ULTRA creator to the Ripple platform org so an editor link can be
made — *"Ultra creators belong to Ripple"* (`assignments.ts:108-113`). So the platform-org
pattern for staff editors already exists and is the natural home for a marketplace pool.

### `app/api/creator/preferred-editor` — it is a 410 tombstone
`app/api/creator/preferred-editor/route.ts` is 15 lines. The `PUT` returns
**`410 Gone`** with `"Creator editor preferences are no longer supported"`; the docblock
says *"Creators no longer choose editors; leaders assign via editor-assignments."*

The column `BrandMembership.preferredEditorUserId` still exists (`schema.prisma:3105`) and
is still **read** for display (`lib/editor/assignments.ts:54,75`,
`lib/editor/creator-roster.ts:62,168,180`, `components/editor/EditorManager.tsx:161,224,295`).
`lib/editor/creator-roster.ts:215` has a writer (`data: { preferredEditorUserId }`) that I
found **no non-test caller for** — likely dead code left behind by the 410.

**Does a preferred editor conflict with first-to-claim? No — it is already dead.** The
product decision the owner is asking for was effectively made once already, in the
opposite direction from creator choice. Nothing to reconcile; if anything the leftover
column and the dead writer should be cleaned up, and `app/api/creator/editors`
(`route.ts:1-3`, a "transparent editor roster" showing each org editor's pending queue +
avg edit time, `requireSession` + `isCreatorCapable`, money-free) is the surviving
creator-facing view.

---

## 5. Editor payment — NOTHING pays an editor today

I searched for `editorRate|editorPay|editorEarn|payEditor|payout.*editor` and reviewed the
payout models. **No rate, no payout, no invoice line, no ledger entry is ever written for
an editor.**

The absence is deliberate and asserted in five places:
- `lib/editor/analytics.ts:7` — *"returns any pay/earnings/payout field — editors are
  measured on throughput"*
- `schema.prisma:6048` (`EditTask`) — *"MONEY-FREE: only workflow state + accountability
  stamps — never any pay field."*
- `schema.prisma:6107` (`EditBreak`) — *"MONEY-FREE: pure workflow timestamps, never any
  pay/earnings field."*
- `lib/editor/pool-queue.ts:9-13` — money-free by explicit field whitelist
- `lib/editor/task-detach.ts:11-13` — the accumulators *"feed productivity analytics
  (`resolveEditDurationMs`), NEVER payouts"*
- `lib/editor/auth.ts:17-19` — *"an editor never sees another org's or another student's
  data, earnings, or pay"*

The money models that DO exist (`PayCycle` :3558, `PayCycleEntry` :3639, `PayoutTransfer`
:4025, `PayoutDispatch` :4537, `Invoice` :6362, `InvoiceLineItem` :6431) are the
brand→creator campaign-pay rails. `CampaignPayEditor` (`components/finances/`) is a UI
*editor* for pay structures — a name collision, not editor pay.

**Consequence for the epic:** paying editors is **greenfield**, and greenfield here means
it lands squarely in the escrow/payments epic. There is a standing constraint that
`PAYMENT_MODE` must NOT be flipped (verified CA escrow-licensing exposure, spec Q12
"Still unanswered" #2 / task #37). **My recommendation: ship the marketplace with editors
UNPAID-in-app (out-of-band settlement) in v1, and keep every editor surface MONEY-FREE so
the six existing assertions above stay true.** Introducing editor payouts should be a
separate, separately-reviewed unit. Also note `CREDIT_RATE_VERSION` / `EDIT = 4` from the
spec **does not exist in the repo yet** — no `CREDIT_RATE_VERSION`, `HyperCredit`, or
`hyperCredit` symbol anywhere on `main`.

---

## 6. Notifications — reuse `lib/notification-service.ts`

**One entry point.** `createNotification(params)` at `lib/notification-service.ts:164-188`:

```ts
await createNotification({
  userId, type, title, body,
  linkUrl?: string,
  dedupeKey?: string,   // @unique on Notification — a retry with the same key is a no-op
  skipEmail?: boolean,
});
```

Pipeline: `createInAppNotification` (`:87`) writes a `Notification` row → unless
`skipEmail`, `maybeEnqueueNotificationEmail` (`:116`) pushes onto the email **outbox**
(`lib/email/outbox.ts`) which the worker drains through a **Resend → SES** provider chain
with retries and per-recipient suppression. Best-effort by design: *"callers should NOT
fail their own flow on `ok === false`"* (`:60-63`). A richer `createNotification` variant
with Discord/WIN auto-ping exists via `maybePingCreatorAlert` (`:147`) +
`lib/alerts/auto-ping.ts` — the function at `:164` is documented as the "legacy wrapper:
inbox + email only".

Model: `Notification` (`schema.prisma`) — `userId, type (String), title, body, linkUrl?,
read, dedupeKey @unique, createdAt`; indexes `[userId, read]`, `[userId, createdAt]`.
`type` is free-form String, so a new type needs no migration.

**Editor-side notifications that already exist and should be reused verbatim:**

| Type | Where sent | Fan-out |
|---|---|---|
| `EDITOR_POOL_TASK_AVAILABLE` | `lib/editor/pool-mint.ts:116-123` (`notifyPoolEditors`, :97) and `lib/editor/raw-footage-signal.ts:149-151` | every `EDITOR`/`HEAD_EDITOR` of the org; `dedupeKey: editor-pool-available:<postId>:<userId>` — **this is already the "new job available" fan-out Q12.4 asks for** |
| `EDITOR_POOL_TASK_STALE` | `lib/editor/stale-nudge.ts:153-161` | claiming editor after 6h; `lastNudgedAt` cooldown |
| `EDITOR_VIDEO_HANDOFF` | `notifyEditorsVideoHandedOff`, `lib/notification-service.ts:534-566` | the creator's `EditorAssignment` editors |
| `EDITOR_REVISION_REQUESTED` | `notifyEditorsRevisionRequested`, `:568-621` | same; `revisionCount` folded into the dedupeKey so a 2nd revision isn't suppressed (`:52-58`) |
| `EDITOR_THROUGHPUT_STRONG` / `EDITOR_QUEUE_REMINDER` | `:623`, `:639` | the editor |

**The gap: there is NO creator-facing "your edit is done" notification.** I enumerated
every `type: "..."` literal in `lib/`, `app/`, `worker/` — every `EDITOR_*` type is
editor-directed, and `pool-submit.ts` sends nothing at all. Q12.4's creator-side half must
be built (one `createNotification` call from the submit path; the infrastructure is
entirely there). Also: **no push channel exists** — in-app + email only. Channel choice for
Q12.4 is therefore in-app, email, or both; there is no third option.

---

## 7. Reference video — already modelled, and a server-side check is trivial

Three columns on `ScheduledPost` (`schema.prisma:1181-1190`):
- `referenceVideoType ReferenceVideoType?` — enum `TREND_VIDEO | PUBLIC_CREATOR_VIDEO`
  (`schema.prisma:1114-1117`)
- `referenceVideoId String?` — **deliberately no FK** (schema:1112-1113: the source row in
  `TrendVideo` / `PublicCreatorVideo` can be deleted by ingestion churn)
- `referenceVideoSnapshot Json?` — display fields captured at link time:
  `{ title, thumbnailUrl, videoUrl, platform, createdAt }`

Index `@@index([referenceVideoType, referenceVideoId])` (:1390).

Write path: `PUT/DELETE /api/posts/[id]/reference-video` (gated `requireProUser()`,
`route.ts:23,55`; clears all three on unlink, `:80-82`) and
`/api/posts/[id]/reference-video/from-url`. Per `docs/maps/plan-gating.md:45` the reference
video picker is already **PRO-gated** — convenient: the Q12 audience and the reference-video
audience already coincide.

Read path (since-deleted): `components/posts/ReferenceVideoCell.tsx:56-63` (`ReferenceVideoCellPost` =
`{ id, referenceVideoType, referenceVideoId, referenceVideoSnapshot }`), and the pool queue
already decodes it defensively for the editor (`lib/editor/pool-queue.ts:89-102`,
`readReference` — returns null unless at least one of title/thumbnailUrl/videoUrl is a
non-empty string).

**Is a server-side presence check feasible? Yes, trivially.** Guard on
`referenceVideoId !== null` (production shows `referenceVideoId` and
`referenceVideoSnapshot` populated in lockstep — both 42/4462, so either works). Reuse
`readReference` for a stricter "the snapshot actually renders" check. Prefer the column
over the JSON for a DB-level predicate.

Caveat: 42 of 4,462 posts (0.9%) have one today. A hard precondition will feel like a wall
to creators; the UI must make attaching one the obvious first step.

---

## 8. Ingredient uploads

### 8.1 What exists
`lib/storage.ts` (Supabase Storage / S3-compatible) exports
`createSignedUploadUrl(path, contentType?)` (:70), `createSignedDownloadUrl` (:84),
`headObject` (:333), `objectExists` (:301), `uploadBuffer` (:198),
`deleteStorageObject(s)` (:99/:130), `copyStorageObject` (:168),
`extensionForVideoMime` (:273), `ensureVideoStoragePath` (:288),
`downloadToLocalFile`/`uploadLocalFile` (:367/:390).

Five presign routes exist: `app/api/videos/presign`, `app/api/org/resources/upload-url`,
`app/api/community/courses/lessons/[id]/upload-url`, `app/api/portfolio/upload-url`,
`app/api/admin/portfolio-builder/brands/upload-url`.

**No multi-file batch presign primitive exists.** Every route mints one URL per call. For
an ingredient drop the client will loop; that's acceptable but wants a rate limit (see
below).

**No per-user storage accounting exists.** The only `storageBytes` reference is
`lib/admin/costs-per-user.ts:400,451,463` — an admin *cost report*, not an enforced quota.
So "do ingredients count toward storage limits?" (spec Q11 open question) currently has the
answer **no, nothing counts toward anything**. Building a quota is greenfield.

### 8.2 Which pattern to copy — COPY `lib/org/resources.ts`, AVOID `app/api/videos/presign`
The caller's note was that a review found presigned-upload defects in the Resources
library. **Those defects were found AND FIXED**, in commit `1c52932c` — *"fix(org):
Resources library — presigned uploads, delete blast-radius gate, folder move, 11 defects
(#1170)"* (+1,510/−139 across 8 files, including 892 lines of new tests). That commit is on
`main`. **The current Resources code is the post-fix version and it is the good pattern.**

What makes it good (`lib/org/resources.ts:615-708`, route
`app/api/org/resources/upload-url/route.ts`):
1. **Server-derived key, never the client's** —
   `org-resources/{sessionOrgId}/{cuid()}/{sanitizeResourceFilename(name)}` (`:634`). A
   fresh cuid per upload so re-uploads can't collide or overwrite.
2. **Two-step with a re-verify.** Step 1 mints the URL and creates **no DB row**, so an
   abandoned upload leaves nothing dangling (`:609-613`).
3. **Step 2 re-derives everything authoritative from the stored object** —
   `headObject()`, then re-checks MIME allowlist and size cap against the real
   `ContentType` / `ContentLength`, *not* the client's claim (`:664-683`).
4. **Fail-closed cleanup**: an object that fails re-verification is **deleted**, not left
   behind (`:673-676, 681`), and a failed row insert also deletes the bytes (`:704-707`).
5. **Path validation** on the way back in: `isOrgResourceStoragePath` rejects `..`, a
   leading `/`, and anything not exactly `{cuid}/{filename}` (`:600-607`).
6. Typed caps: `MAX_IMAGE_PDF_BYTES = 100MB` (:17), `MAX_VIDEO_BYTES = 500MB` (:18),
   `maxBytesForKind` (:141); zod `uploadUrlSchema` (:183-186).
7. Folder-in-org assertion, cycle-bounded traversal (`MAX_FOLDER_DEPTH = 64`, :52),
   `MAX_ATTACHED_ORG_RESOURCES = 50` (:778).

**`app/api/videos/presign/route.ts` is the pattern to AVOID.** It is the *older* shape and
it has three weaknesses the Resources rewrite specifically eliminated:
- It **creates the `Video` DB row before the upload happens** (`:63-72`), so every
  abandoned upload leaves a row pointing at bytes that were never PUT.
- It **trusts the client's declared `contentType` and `sizeBytes`** (`:44-49`) with **no
  `headObject` re-verify** — the allowlist is advisory, not enforced.
- The storage key takes the extension from the client filename with
  `filename.split(".").pop() ?? "mp4"` and **no sanitization** (`:59-60`). A filename like
  `a.mp4/../../other` yields a key containing `../`. **I did not attempt to exploit this
  and have not confirmed the storage layer normalizes it, so treat it as
  suspected-not-proven — but do not copy the line.**

Its one genuinely good idea worth carrying over: a **rate limit** —
`checkRateLimit('presign:'+userId, { maxRequests: 20, windowSec: 60 })` (`:31-34`). The
Resources route has none, and a multi-file ingredient drop is exactly the flow that needs
one (a 12-file drop would consume 12 of 20 under the video route's budget — size the
window for ingredient batches deliberately).

### 8.3 What a MIME allowlist for ingredients needs
Existing allowlists are single-purpose: video-only in `videos/presign` (`mp4`, `quicktime`,
`x-msvideo`, `webm`, `:18`), image/PDF/video in `lib/org/resources.ts` (`kindFromMime`).
Q12 ingredients include **sound effects** — audio MIME types appear in **neither**. New
allowlist entries are required; `kindFromMime` / `maxBytesForKind` is the right place.

---

## 9. Worker / Next.js separation — no violation found

`worker/index.ts:232-233` imports `@/lib/editor/pool-mint` and `@/lib/editor/stale-nudge`;
`:88` imports `restampFootageReadyForCreator`; crons at `:1918` and `:1926`. These are
`lib/` modules, not Next.js app code, and both declare lib-only status
(`pool.ts:22`, `pool-mint.ts:15`, `stale-nudge.ts:14`).

I verified the transitive chain is clean: `lib/notification-service.ts`,
`lib/email/outbox.ts`, `lib/alerts/auto-ping.ts`, `lib/editor/pool-mint.ts`,
`lib/editor/raw-footage-signal.ts`, `lib/editor/stale-nudge.ts` — **zero** references to
`next/server`, `next/headers`, or `next-auth`. Nothing to report.

---

## 10. Verdicts

### 10.1 Assignment vs pool — VERDICT
**Both, layered — and the contradiction in the brief dissolves because they are two
different subsystems with two different audiences.**

- The **assignment** system (`EditorAssignment`, `/api/editor/videos`, `/api/editor/planner`,
  `/api/editor/dashboard`, `/editor/[creatorId]`) binds an editor to specific creators and
  is **open to every plan today** (`app/api/posts/[id]/route.ts:2844` has no plan check).
  4 rows in production.
- The **pool** system (`EditTask`, `/api/editor/queue`, `/api/editor/tasks/[id]/accept`,
  `/submit`) is a genuine **org-wide, first-to-claim, atomically-CAS'd** queue, added as an
  explicitly **ADDITIVE ULTRA-only layer** (`pool.ts:5`, `schema.prisma:6035`). 0 rows in
  production; 0 ULTRA users, so it has never run.

`/api/editor/queue` calling itself a "shared POOL" is accurate, not misleading. The pool's
scoping unit is the **org**, not the assignment — which is why an editor sees work never
assigned to them there and only assigned work everywhere else.

### 10.2 Extend vs build new — RECOMMENDATION: **EXTEND, with one new entity**

**Extend, and do not rebuild the claim.** Reasoning:

*What already satisfies Q12 and must be reused, not re-derived:*
- Q12.2's "first-to-claim, must be atomic, use CAS not read-then-write" is **already
  implemented correctly** at `lib/editor/pool.ts:255-267` and mirrored at
  `pool-submit.ts:74-82`. Rewriting this is pure downside risk.
- Q12.4's editor-side "new job available" fan-out already exists
  (`notifyPoolEditors`, `pool-mint.ts:97-125`, deduped per (task, editor)).
- The claim's dead-post guard, VOID semantics, orphan recovery, departed-editor detach,
  stale nudge, and lock-ordering contract (`task-detach.ts:22-27`: EditTask→ScheduledPost,
  matching pool-submit, so the two can't deadlock) are all real, tested, hard-won details
  that a rewrite would have to rediscover.
- The reference-video model, the notification service, and the presigned-upload pattern all
  exist and are adequate.
- **`EditTask` has 0 production rows**, so semantics can be changed freely with no
  migration or backfill.

*What must be genuinely new (`EditTask` is the wrong shape for these, and forcing it would
be worse than adding a table):*
- **An ingredient bundle.** Nothing models "N files belonging to one edit request."
  `EditTask` is `@unique` on `scheduledPostId` — 1:1 with an *existing planner row* — and
  Q12.5 says the request page is **not** the post planner and the `ScheduledPost` is
  created only later, by Q12.6's "Add to Post Planner". So the request cannot hang off a
  `ScheduledPost` at creation time. Recommended: a new `EditRequest` (creator, campaign?,
  reference video, caption, status, claiming editor, delivered asset) + `EditRequestAsset`
  (the ingredients), with the **claim CAS copied verbatim** from `pool.ts:255-267`.
  Then either let `EditTask` continue to serve the ULTRA Drive flow untouched, or make
  `EditRequest` the general case and `EditTask` a legacy view. **The former is lower risk.**
- The **creator-side "your edit is done"** notification (§6).
- Q12.6's return path — must go through `lib/scheduling/create.ts` per the spec.
- Q12.3's server-side reference-video precondition (trivial, §7).
- An **unclaim / timeout / reassign** rule. §1.1 shows the only exits from `CLAIMED` are
  submit, void, or the editor losing their seat. **The abandoned-job hole is real, not
  hypothetical.** The stale sweep at 6h only notifies.

*Sizing.* This is **not** "a gate change plus a claim mechanism" — the claim exists but the
request entity does not, and the gate is 5 sites deep with 2 more downstream. It is also
not a from-scratch subsystem. Call it: reuse the concurrency core and the notification
rails, add one entity pair, add the creator page, add an abandon rule, and make **one
architectural decision** (org-scoped vs platform-org-scoped pool) before any code.

### 10.3 Honest unknowns
1. **Is the pool global, org-scoped, or platform-org-scoped?** Not answered by Q12. All
   three CAS predicates and both reads filter `brandId`
   (`pool-queue.ts:172,176`; `pool.ts:260`; `pool-submit.ts:79`), and
   `lib/team/provision.ts:224`'s cross-org confined-workspace guard **forbids one editor
   from holding seats in many orgs**. So per-brand pools cannot produce a marketplace.
   My recommendation is the Ripple platform org, but this is the owner's call. **Blocking
   decision — resolve before writing code.**
2. **"PRO and MAX" = stored plan or `effectivePlan`?** 135 of 139 MAX users are trial
   users. `lib/ultra/managed.ts:13-20`'s stored≡effective equivalence **is only true for
   ULTRA** and breaks on widening. Confirm at `lib/plan.ts:114-126`.
3. **Where does a widened submit terminate?** B1 (`lib/va/approval-queue.ts:119`) and B2
   (`lib/drive/ready-import.ts:158`) are both ULTRA-scoped. Q12.6 implies PRO/MAX should go
   to the creator, not a VA — so `submitEditTask`'s "drive to FEEDBACK so it reaches the VA
   queue" (`pool-submit.ts:50-52`) needs a per-plan branch, not just a widened filter.
4. **Does `EDIT_TASK_STATUS.DONE` ever get written?** Declared at `pool.ts:37`; I found no
   writer. Confirm before treating it as a state.
5. **Is `app/api/videos/presign/route.ts:59-60`'s unsanitized extension actually
   exploitable?** `filename.split(".").pop()` lands in the storage key. I did **not** test
   it and cannot say whether the storage layer normalizes `..`. Suspected, not proven.
   Confirm at `lib/storage.ts:70` / the bucket's key handling.
6. **Ingredient caps.** No audio MIME is allowlisted anywhere; no per-user storage quota
   exists (only the admin cost report at `lib/admin/costs-per-user.ts:400`). Sizes,
   counts, types, and whether ingredients are ever deleted are all undecided.
7. **`lib/editor/creator-roster.ts:215`'s `preferredEditorUserId` writer** — I found no
   non-test caller; probably dead since the 410. Confirm before relying on or removing it.
8. **Are the 2 production editors real people or test seats?** I aggregated only and did
   not read names/emails (PII constraint). If they are test accounts, the real pool is 0.
9. **`CREDIT_RATE_VERSION` / `EDIT = 4` does not exist on `main`.** The billing half of
   Q12 has no code to extend at all.
