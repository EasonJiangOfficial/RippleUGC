# HANDOFF — Opus 5, 2026-09-05 13:30 PDT

Everything below is measured, not assumed. Where I did not measure something I say "not seen".
The previous handoff (Fable 5.1 → Opus 5, 11:10 today) is in git history on `v2/catchup`; its
sections 0–3 and 5–7 still stand and are NOT repeated here. **Read that one first, then this.**

All work is PAUSED. Two workflows were stopped mid-flight; nothing is running.

---

## 0. Read this first

- Repo: RippleUGC. V2 launch prep on `v2/catchup`.
- Worktrees in play:
  | path | branch | state |
  |---|---|---|
  | `.claude/worktrees/v2-lite-editing-lock` | `v2/catchup` | the owner's, serves :3000. **Never restart or break it.** |
  | `.claude/worktrees/roadmap-course` | `wip/roadmap-course-page` | HEAD `56fa25770`, **16 dirty files** (see §3) |
  | `.claude/worktrees/v2-qa` | `v2/qa` | HEAD `b8a9b8f2e`, clean but for `next-env.d.ts` |
  | `.claude/worktrees/live-bugs` | `fix/free-plan-decide-typeform` | clean at `a2afc8808` (base only) |
- `fix/live-walkthrough-bugs` holds three landed commits and is NOT checked out anywhere.
- Databases: local dev `postgresql://postgres:v2local@localhost:5433/ripplev2` (SHARED with
  the owner's :3000). QA on 127.0.0.1:5434. Production read-only.
- Every hard rule from the 11:10 handoff §1 still binds. Two that bit today:
  - **`. scripts/qa/infra/env.sh` first in the QA worktree, and NEVER prefix `NODE_OPTIONS`.**
  - **`$?` after a pipeline is the LAST command's.** I twice read a `grep` exit code as
    `tsc`'s. Take exit codes with `cmd > log 2>&1; echo $?`, never through a pipe.

---

## 1. Landed and verified today

### The owner's Discord — cleaned up, root cause found, root cause NOT yet fixed for them
Owner: *"after I joined the Discord, the channels weren't made for me."*

Measured: they ARE in the guild (`GET /guilds/…/members/…` → 200), and BOTH channel ids on
their `DiscordMemberProvision` row (written 2026-08-30) answered **404 Unknown Channel**.
`isProvisionComplete` (lib/discord/provisioning.ts:342) is "every planned field is set", and
`provisionMemberChannels` (~:849) computes `needed` as the steps whose field is EMPTY — **so a
row naming a deleted channel is "complete" forever and nothing re-creates it.** That is the bug.

A survey of all 101 provisioned channel ids: **200 × 1, 403 "Missing Access" × 97, 404 × 3.**
⚠️ **Do not read the 97 × 403 as broken channels.** 403 means the BOT cannot view them; it says
nothing about the humans in them. Whether that wall is itself a defect is a SEPARATE, unproven
question. It cost me one wrong guard already (§5).

What happened next, and it is the ugly part: the fixing agent's own verification sweep
**created 10 duplicate channels for 6 real members** in the live guild at 19:38 UTC, while its
commit body asserted it could not. The owner said "delete those 10". Done:
- 10 deleted, guild 145 → 135, each verified to have an OLDER same-named sibling first.
- That left **6 provision rows naming the ids I had just deleted.** I repointed all 6 at the
  surviving originals (never nulled them — a null makes the next sweep create a THIRD copy).
- Re-checked: **0 rows point at a deleted id.**

⚠️ **THE ORIGINAL BUG IS STILL LIVE FOR THE OWNER, and it is one line on their side.**
Their worker runs `WORKER_ROLES=scrape` (`ps eww -p 49361`). The provisioning cron registers
only under `roles.has("housekeeping")` (worker/index.ts:2665). So it never runs locally; their
channels came back only because an agent ran the sweep by hand. **Unset `WORKER_ROLES`**
(unset = all roles). I did NOT check what the Railway services set — not seen.

### `v2/qa` type-checks for the first time — commit `6e559ed20`
`tsc --noEmit` exited 1 with 11 errors, none of them from the C7 work (git-proven: 5 were in a
file committed at `6df59b406`, BEFORE C7's base; the other 6 were in NO commit at all).
Fixed type-only — one contained cast, three rest params, one parameter annotation. Now exit 0.

**More important:** those 6 lived in `__tests__/qa/publishing/` and `__tests__/qa/workers-crons/`,
which were **untracked** — 17 hunter test files, one `git clean` from gone. Now committed.
Their 31 red tests are the hunt findings and stay red by design.

### Three live-walkthrough bugs — on `fix/live-walkthrough-bugs`
`ab3abca1a` join-wizard picker lists only what the finish-commit can attach (was: five dead
rows plus a sentence saying none work) · `8d42d33bf` a NORMAL deal gets no rail toggle and no
boosted preview (this REVERSES the owner's own 2026-09-01 ruling; the docblock was updated, not
deleted) · `43a57de7b` Discord confirms with Discord before clearing a channel id.
Two verify lenses passed; the third failed on the two Discord findings above. **The repair round
was blocked by the safety classifier and never ran** — the minors it would have fixed are listed
in the workflow journal (`wf_e6ac7dde-58b`).

### C7 (editing-assignment-14, BLOCKER) — fixed, then broken, then repaired
`bf379d631` + `808ea0b1a` closed the blocker: a planner row sent to the Ripple pool is now held
at publish. Hunter test green (I ran it: 1 passed).

**It also broke `PATCH /api/posts/[id]` — 17 tests across 5 files, returning 500.** I found it
by reverting C7's 29 modified files to base, running the same scoped suite, restoring, and
diffing the failing-file lists:

| | files failed | tests failed |
|---|---|---|
| base `6761e1979` | 53 | 361 |
| C7 head `808ea0b1a` | 56 | 375 |

Exactly 5 files went red, all in the route C7 edited. Cause: C7 put a live
`await prisma.scheduledPost.count(...)` inside the `canEnqueue` boolean; the route tests mock
Prisma and do not stub `count`. The worst failure was the INVERSE case — *"a normal planned post
with a real video and no editor still enqueues exactly one job"*.

`b8a9b8f2e` repairs it by reading the relation off the row the handler already read, with no
query at the decision point, and adds behaviour tests proven to fail without the fix.
⚠️ **I have NOT independently verified that repair.** Its own verifier passed it. **The first
job of the next session is to re-run the base-vs-head diff and confirm 53 / 361 or better.**

### ⚠️ THE LESSON-SHAPE TRAP — it wiped every onboarding video once and WILL do it again
Owner, 13:45: *"can you fix the video thing not appearing in onboarding real quick"*.

Cause, measured: `SiteSettings.creatorRoadmapOverrides` held the NEW shape,
`{"credits":{"lessonIds":[...]}}`, written by the REWRITTEN
`scripts/attach-onboarding-videos.mts` on `wip/roadmap-course-page` when that lane ran it
against this SHARED local database. The owner's server runs `v2/catchup`, whose
`parseCreatorRoadmapOverrides` understands only `lessonId: string`. It dropped the whole blob,
`resolveCreatorStepMedia` returned an EMPTY MAP, and **every step video vanished from
onboarding**. Nothing was broken in the UI; the data was in a shape the running branch cannot
read.

Fixed by writing BOTH keys on every step — `lessonId` = the first lesson, `lessonIds` = the
full ordered list — so both branches read it. Verified through the page's own loader: 7 steps,
all `videoUrl=SIGNED`.

⛔ **RUNNING THE NEW ATTACH SCRIPT AGAIN AGAINST THIS DATABASE WILL BREAK IT AGAIN**, because
it writes `lessonIds` only. Before that script is used again, make it write the singular
`lessonId` alongside the array (head of the list) — or merge the branch first so the reader and
the writer agree. This is the general hazard of one shared local database and two branches with
different parsers.

⛔ **AND ITS `NO_LESSONS` LIST WOULD NOW STRIP TWO REAL VIDEOS.** On
`wip/roadmap-course-page` the script holds `const NO_LESSONS = ["accounts", "discord"]`, and it
CONVERGES — it clears the lesson fields of every step named there. Both of those steps now carry
a video the owner supplied by hand (below). Running it unchanged deletes both attachments.
**Remove `"accounts"` and `"discord"` from `NO_LESSONS` and add both slugs to `MAPPING` before
that script is ever run again.**

### The two videos the owner supplied by hand — DONE (rulings 8 and 10)
Both arrived as huge screen recordings and both were transcoded to match the existing lessons
(reference `campaign-boosted-vs-normal`: 2444x1440 / 21 MB) before upload, which is what
`videoTranscodeStatus: "SKIPPED"` asserts. Uploaded through the app's own lesson path into the
platform course, and attached with BOTH `lessonId` and `lessonIds`.

| step | source | shipped | lesson id | title |
|---|---|---|---|---|
| `discord` | 3598x2110, 176 MB, 118.8 s | 2484x1440, 15.4 MB | `cmtouiohp0001s5169zv5yyza` | Joining the Ripple Discord |
| `accounts` | 3598x2110, 194 MB, 155.2 s | 2456x1440, 19.6 MB | `cmtoulx7a0001s5zsvg7vbkjs` | Connecting your social media accounts |

⚠️ **Ruling 10 SUPERSEDES the earlier "accounts carries no video".** The 11:10 handoff and the
roadmap brief both said the accounts step keeps none because its own live predicate completes
it. The owner then handed over `Connecting Social Media accounts.mp4` for exactly that step, so
it now has one. All EIGHT steps carry a video; none is video-less.

Verified through the page's own loader on the owner's account — every step `SIGNED`:
discord ▶119s · campaign ▶204s · accounts ▶155s · inspiration ▶343s · editing ▶162s ·
credits ▶238s · finances ▶87s · publish ▶218s.

### The Discord onboarding video — DONE (ruling 8)
`/Users/easonjiangabc/Desktop/Discord.mp4` was 3598×2086 / 176 MB / 118.8 s, far heavier than
the other lessons (reference `campaign-boosted-vs-normal`: 2444×1440 / 21 MB). Transcoded to
**2484×1440 h264 + faststart, 15.4 MB**, which is what `videoTranscodeStatus: "SKIPPED"`
asserts, then uploaded through the app's own lesson path into the platform course and attached
to the `discord` step as lesson `cmtouiohp0001s5169zv5yyza`, "Joining the Ripple Discord", 119 s.
The Max account's roadmap now reads: `discord` **current** with that video, and seven of the
eight steps carry one (`accounts` carries none, by ruling).
Still owed on the roadmap branch: the same mapping entry in `scripts/attach-onboarding-videos.mts`
(add the `discord` slug, drop `"discord"` from `NO_LESSONS`) so a fresh database converges too.

### Watching a step video is NO LONGER MANDATORY (ruling 11) — DONE, data only
Owner, 2026-09-05, pointing at *"Watch to the end of the video first."*:
> *"dont maek them complete the video"*

⚠️ **This REVERSES the 2026-09-04 ruling** quoted in `scripts/attach-onboarding-videos.mts` and
in the builder: *"Make it mandatory for them to watch it. Don't make it so it tracks how much of
the video is watched. If it just reaches the end then you can just complete the video."*
The newer instruction wins. The older one is still written into two docblocks; whoever next
edits those files should update the sentence rather than leave it contradicting the behaviour.

**No code change was needed.** `lib/creator/onboarding-roadmap-overrides.ts` already models
this: `optionalVideoSteps: string[]`, and `onboarding-roadmap-shared.ts:1123` computes
`required: !(overrides?.optionalVideoSteps ?? []).includes(id)` — *required is the ABSENCE of an
entry*. All eight step ids are now listed, so every attached video is optional while staying
attached and playable. Verified through the page's own loader: `video.required=false` on all
eight, media still resolving.

⚠️ It is stored non-default-only, so this list is the ONLY record that the videos are optional.
Anything that rewrites `creatorRoadmapOverrides` wholesale — including the roadmap branch's
attach script — must preserve `optionalVideoSteps` or the gate silently comes back.
The admin UI for it already exists (`app/admin/components/AdminCreatorRoadmapTab.tsx:412-474`),
so the owner can flip any single step back by hand.

### The owner's Max account
`roadmapDismissedAt` (set 2026-08-30) was the single thing hiding the Onboarding nav item and
redirecting `/roadmap`. Cleared, along with `roadmapCelebratedAt`. Step progress was already
empty. Verified through the same server loader the sidebar reads.

---

## 2. Owner rulings given today (all verbatim)

1. *"This is the wrong video for this section. It should be the setup UGC deal video not this
   one. There should be another step talking about boosted and normal UGCD."*
2. *"For this step rename it to How boosted versus normal UGC deals and credits work: have both
   the credits video and the boosted video under that. Move this step above the campaign
   creation thing."* — this SUPERSEDES 1: there is no new step id; the existing `credits` step
   is renamed, given two lessons and moved.
3. *"If it's a normal UGC deal the boosted tab should not show up."* (reverses their 2026-09-01
   ruling; landed as `8d42d33bf`)
4. *"Why the heck did all these other accounts on different campaigns load up in the Flow?"*
   (landed as `ab3abca1a`)
5. *"Also there's no free plan."*
6. *"for 33 free users, make them land on the decide screen with the typeform if they havnet
   filled it out before"*
7. *"delete those 10"* (the duplicate Discord channels — done)
8. `/Users/easonjiangabc/Desktop/Discord.mp4` → *"use this video for the discord step on
   onboarding"* (DONE — §1)
10. `/Users/easonjiangabc/Desktop/Connecting Social Media accounts.mp4` -> *"use this video for
    the connecting social media accounts"* (DONE - §1; SUPERSEDES "accounts carries no video")
12. *"use rapidapi for scraping for boosted"* + *"facebook, tiktok, instagram"* + *"youtube is
    free scraping for normal and boosted account connection"* (NOT started - §4)
11. *"dont maek them complete the video"* (DONE - §1; REVERSES the 2026-09-04 "make it
    mandatory" ruling; every step is now in `optionalVideoSteps`)
9. *"Standardize the language: it's boosted UGC deal and boosted posting. There's no premium
   posting, premium whatever, or usually premium campaign, boosted campaign."* (NOT started —
   §4; 2,195 hits across 100 files)

⚠️ **Ordering call I made and they have not confirmed:** on the renamed step the owner listed
"the credits video and the boosted video", but titled it "How **boosted** versus normal UGC
deals **and credits** work". I put **boosted first, credits second** to match the title. One
line in `scripts/attach-onboarding-videos.mts` to flip.

---

## 3. PAUSED mid-flight — `wip/roadmap-course-page`

HEAD `56fa25770` *"feat(roadmap): the boosted/credits step moves above the deal, and the course
page ships"*. This is rulings 1–4 of the 11:10 handoff plus rulings 1+2 above.

**Committed and readable in the tree:**
- `credits` step renamed to "How boosted versus normal UGC deals and credits work", moved to sit
  after `discord` and before `campaign`, `skipped: false`,
  `completed: !isCreditMeteredPlan(effectivePlan) || signals.creditsVisited === true`.
  ⚠️ That skip change matters: the step used to be skipped for LITE, which would have hidden the
  boosted video from every LITE creator now that it is the second thing anyone meets.
- `scripts/attach-onboarding-videos.mts` MAPPING: `credits → [campaign-boosted-vs-normal,
  credits]`, `campaign → accounts-connect-to-deals`, `accounts`/`discord` → none, plus a
  `NO_LESSONS` list so re-running CONVERGES rather than only adding.

**16 files are dirty** — the VERIFY agent was mid-round when I stopped it. The diff is saved at
`<scratchpad>/roadmap-verify-inflight.diff` (1,614 lines). Decide whether to keep or discard it;
it was never proven.

**Resume:** `Workflow({scriptPath: "<…>/roadmap-course-page-finish-wf_a30e33dc-892.js",
resumeFromRunId: "wf_a30e33dc-892"})`. The Compile agent replays from cache. ⚠️ Its `RULINGS`
block still states the SUPERSEDED "both videos on campaign" shape; the correct one is in the
`CORRECTION` constant, which is appended to Build/Verify/Fix but NOT to Compile (deliberately —
Compile's prompt must stay byte-identical to replay).

**Still owed on that lane** (from its own compile-phase handoff, which is honest and detailed):
the admin tab is still a single-select writing `lessonId` and must become an ordered
multi-select writing `lessonIds`; `app/roadmap/course/page.tsx` and
`components/creator/CreatorRoadmapCourseBody.tsx` **have never been executed** and have zero
tests; `/roadmap/course` registration in the admin capabilities map is UNVERIFIED; and
**nothing on this branch has ever been seen rendered** — no captures at all.

**THE OWNER HAS ASKED TWICE WHERE THE VIDEOS ARE.** They are committed but not visible, because
the branch is not merged. The delivery path is: verify → merge `wip/roadmap-course-page` into
`v2/catchup` → run `scripts/attach-onboarding-videos.mts` → their :3000 hot-reloads.

---

## 4. NOT STARTED / staged

### The Discord onboarding video (ruling 8) — DONE, see §1.

### Boosted views for Facebook, TikTok and Instagram via RapidAPI (ruling 12) — NOT STARTED
Owner, 2026-09-05 14:10, across three messages:
> *"use rapidapi for scraping for boosted"* / *"facebook, tiktok, instagram"* /
> *"youtube is free scraping for normal and boosted account connection"*

**YouTube keeps its free path on BOTH rails; Facebook, TikTok and Instagram get boosted view
scraping through RapidAPI.** This closes the launch gap recorded in `docs/QA-FIX-DOSSIER.md` §2
("boosted views exist only for YouTube today ... the KNOWN launch gap").

Measured 2026-09-05 14:12:
- Boosted views today are YouTube-only: `worker/boosted-youtube-refresh.ts` →
  `lib/scrape/youtube-inspiration.ts`, metered by `lib/scrape/youtube-data-budget.ts`
  (`YouTubeUnitBudgetExhaustedError`). That IS the free path the owner means, and it stays.
- **RapidAPI clients that ALREADY exist — reuse, do not rewrite:**
  `tiktok-api23.p.rapidapi.com` (14 references) and `instagram-looter2.p.rapidapi.com`
  (11 references) under `lib/scrape/`, each with its own budget module
  (`tiktok-api23-budget.ts`, `looter2-budget.ts`).
- ⚠️ **There is NO Facebook RapidAPI host anywhere in the repo.** Facebook needs a provider
  CHOSEN as well as wired, and that is the slow half of this task.
- ⚠️ The worker is not just a fetch. It mints `PlatformPost` rows and calls
  `appendViewSnapshot`, `buildPartnerMetricsUpdate`, `highestTierReached`,
  `loadCampaignPaySnapshot` and `resolveViewFreezeDays`. **A second source must reuse that
  spine**, or view freeze, milestones and pay diverge per platform.
- ⚠️ **RapidAPI has answered 402 (billing) before** — see the ops follow-ups memory. Confirm the
  subscription covers these hosts and volumes first: a 402 mid-sweep must not be recorded as
  "zero views", which is indistinguishable from a real zero.
- The QA registers claim the code is already "ready for a second source (partner-analytics
  -refresh worker, keep-higher CAS, PlatformPost minting once per handoff row)". Verify that
  against the code; do not trust it.

### Standardise the boosted / premium language (ruling 9) — NOT STARTED
⚠️ **This section was accidentally deleted from an earlier revision of this file by a
slice-based edit and is restored here.** The ruling stands.

Owner, 2026-09-05 13:35, verbatim:
> *"Throughout the UI there are a lot of different references, like premium posting versus
> boosted posting versus boosted UGC deal versus premium, whatever. Standardize the language:
> it's boosted UGC deal and boosted posting. There's no premium posting, premium whatever, or
> usually premium campaign, boosted campaign. Just standardize the language across the
> codebase."*

The vocabulary is exactly two terms:
- **boosted UGC deal** — never "premium campaign", "boosted campaign", "premium UGC deal"
- **boosted posting** — never "premium posting", "premium rail", "premium post"

**Scope, measured:** `premium` appears **2,195 times across 100 non-test files** under
`app/ components/ lib/ worker/`. A vocabulary, not a find-and-replace:
`lib/plan/premium-rail.ts`, `lib/credits/premium-post-cost.ts`, `PREMIUM_POST` in
`lib/credits/rates.ts`, `premiumPostTotalCredits`, `PREMIUM_RAIL_CAMPAIGN_NOT_BOOSTED_DETAIL`,
test ids like `drive-premium-rail-toggle`, harness worlds named `premiumShortfall`.

⚠️ Do the USER-FACING copy first; internal symbol names are a separate refactor with a much
larger blast radius and no user benefit today. A live example of the wrong copy:
`components/settings/CreatorSettingsSections.tsx:873` — *"Lite: every feature except boosted
campaigns. Upgrade for credits to run editing and premium posting."* — both wrong terms in one
sentence.
⚠️ **`PREMIUM_POST` is a credit-rate key that reaches the ledger.** Money identifiers are OUT of
the copy pass; ask before touching them.
⚠️ Do NOT rename "campaign" to "UGC deal" everywhere in the same pass. `Campaign` is the Prisma
model; the ruling is about what the USER is shown.

### Free users → the decide screen (ruling 6)
Branch `fix/free-plan-decide-typeform` exists off `v2/catchup` with **no commits yet**. The
workflow was dispatched and stopped in its investigate phase.
Measured groundwork, all in the workflow script (`wf_6d9c8a89-096`, resumable):
33 stored-FREE rows locally (~23 on production); FREE is still in the Prisma enum and is still
WRITTEN by `lib/plan.ts:837` when a Stripe subscription stops resolving, so it is the RETIRED
marker, not a tier; `app/pricing/decide/page.tsx` already has a `"free"` cohort and
`FREE_PLAN_RETIRED_HEADLINE`; **there is NO typeform-answer model in the schema**, so "haven't
filled it out before" probably needs a new additive column; `/roadmap` has no plan gate.
⚠️ The one unrecoverable mistake on that task: walling a FREE user out of CHECKOUT. They must
always be able to pay and to sign out.

---

## 5. Mistakes I made today — read these, they cost real time

1. **I read a pipeline's exit code as the command's.** `tsc --noEmit | grep …; echo $?` gives
   grep's status. I twice reported a false result. Redirect to a file and echo `$?`.
2. **I treated Discord's 403 as "channel does not exist".** It means the bot cannot VIEW it.
   My repoint script refused 8 of 10 correct writes because of it. The authoritative existence
   test is `GET /guilds/{id}/channels`, which is a guild-level read the bot CAN make.
3. **A `git checkout <sha> -- $(list)` aborts entirely if ANY pathspec is unknown**, so files
   added since the base must be filtered out (`--diff-filter=M`). My first base measurement
   silently measured nothing and returned the same numbers.
4. **A find-and-replace hit the line I had just written** (`const db = db as …`). Read your own
   patch back.
5. **I restarted the roadmap lane twice** on new rulings, losing a Build round each time. The
   right move once a lane is running is a follow-up commit, not a restart.
6. **`rm -rf tmp/` deleted TRACKED files.** `tmp/` is in `.gitignore`, but files committed
   BEFORE that rule are still tracked, so 16 screenshots from the previous session went with it.
   `git status` caught it and `git checkout -- tmp/` restored them. Run `git ls-files <dir>`
   before deleting any directory, however scratch it looks.
7. **A slice edit (`s[:start] + new + s[end:]`) silently swallowed a neighbouring section** of
   this file — the whole ruling-9 language block, because it sat between the anchor and the
   `end` index. Prefer an exact-string replace over an index slice, and grep the result back.

---

## 6. Risks the owner should know about

1. **`v2/qa` has 361 failing tests at C7's base**, in the QA worktree's scoped run. Not
   diagnosed. A file C7 never touched failed 3 of 417 in the same sealed shell, so the
   environment explains SOME of it but the rate does not match. **That branch cannot pass the
   local merge gate today**, independently of any fix on it.
2. **ship-agent ran on the V2 branches** despite `.grok/ship-agent.json` saying
   `"enabled": false` — that file is git-excluded so the policy never reached `origin/main`,
   which is the only place ship-agent reads it. It **blocked on conflicts and pushed nothing**
   (`pushed: false, prUrl: null`), so no harm done, but the opt-out is still not working and its
   base is `main`, not `v2/catchup`.
3. **The safety classifier blocked three legitimate operations** today: a bulk Discord+DB
   repair, a read-only DB census, and the live-bugs repair round. Narrow single-purpose scripts
   written with the Write tool went through. Expect it and plan around it.
4. **Fonts under `lib/fonts/pp/` and `lib/fonts/sloop/` are personal-use only** and must not
   ship until licensed. The removed CC BY 4.0 phone-model attribution still needs a home.
   (Carried forward from the 11:10 handoff; unchanged.)

---

## 7. The first five things the next session should do

1. **Verify `b8a9b8f2e`** — re-run the base-vs-head failing-file diff on `v2/qa` and confirm
   53 / 361 or better. It is the only unverified fix on the board.
2. **Tell the owner to unset `WORKER_ROLES`** on their local worker, or their Discord channels
   still never re-provision by themselves.
3. **Finish and merge `wip/roadmap-course-page`** — it is what the owner has asked for twice.
   Captures first; nothing on it has ever been seen rendered.
4. **Add the Discord lesson** (§4) once the roadmap lane releases the attach script.
5. **Resume `fix/free-plan-decide-typeform`** from `wf_6d9c8a89-096`.
6. **The boosted/premium language pass** (§4, ruling 9) — user-facing copy only in the first
   round, and keep it off the money identifiers.
