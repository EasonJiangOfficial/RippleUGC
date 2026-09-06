# L-onboarding — 10 findings to fix

B2 / S6 / M2

## Files this lane OWNS (no other lane may touch them)

- `app/api/creator/onboarding-roadmap/steps/[stepId]/complete/route.ts`
- `app/dashboard/layout.ts`
- `app/editing/page.ts`
- `app/finances/layout.ts`
- `app/inspiration/layout.ts`
- `app/inspiration/page.ts`
- `components/creator/CreatorOnboardingRoadmapCard.ts`
- `components/layout/AppLayout.ts`
- `lib/community/courses.ts`
- `lib/creator/onboarding-roadmap-shared.ts`
- `lib/creator/onboarding-step-video.ts`
- `prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql`
- `scripts/attach-onboarding-videos.mts`

---

## 1. [BLOCKER] An unplayable step video walls the creator out of the whole product, permanently, with no creator-side remedy

**Symptom:** A fully set-up creator (deals, connected accounts, published posts, every page visited, Discord joined) is redirected to /roadmap from /dashboard, /finances, /inspiration, /editing, /credits, /tools, /dashboard/portfolio and /referrals on EVERY navigation, forever. The roadmap sits at 29% and will not advance. The sidebar shows no padlocks at all (nav rules read `completed`, which is true), so every link looks live and every click bounces. Trigger: an admin deletes, re-points or empties the Lesson a step's video points at — the roadmap admin tab has a lesson DELETE, and `adopt-course` moves courses.

**Cause:** lib/creator/onboarding-roadmap-shared.ts:1096-1109 `stepVideo()` — `const lessonId = overrides?.steps?.[id]?.lessonId; if (typeof lessonId !== "string" || lessonId.length === 0) return null; return { lessonId, required: !(overrides?.optionalVideoSteps ?? []).includes(id), watchedAt: stamp(progressOf(id).videoWatchedAt) };`. `required` is asserted from the stored blob alone; nothing asks whether the lesson resolves. The refusals that then fire: lib/creator/onboarding-step-video.ts:196-205 (lesson not found -> 404 video_unavailable) and app/api/creator/onboarding-roadmap/steps/[stepId]/complete/route.ts:87-93 (409). Same wall for: lesson moved out of the platform org, `videoPath` null with no other content (lib/community/courses.ts `lessonHasContent`), a path outside `lessonUploadPrefix` (play/route.ts:59-65), `platformCourseOrgId()` null (onboarding-step-video.ts:173-183), and an HEVC file the browser will not decode (`onEnded` is the only finish trigger, CreatorStepVideo.tsx:202).

**Invariant:** Broken: "Never show a step nobody can complete" — the dead-end rule stated at lib/creator/onboarding-roadmap-shared.ts (the `discordJoinConfigured` skip and the `editingAutoEnabled === false` arm exist for exactly this). Every other fail-direction in this module opens (navLockStep fails open on a missing rule or a missing step; the roadmap-user row is `.catch(() => null)`); the one gate that can wall the whole sequence fails closed.

**Repro:** Lane: QA_LANE=onboarding QA_PORT=3102 QA_STUB_PORT=4102 scripts/qa/infra/up.sh (WORKER_ROLES: none, worker not started). Stub knobs: defaults. DB ripplev2_qa_onboarding, fresh from scripts/qa/infra/reset-lane-db.sh onboarding.
1) Delete the lesson a step points at:  scripts/qa/infra/qa.sh tsx -e 'await prisma.lessonProgress.deleteMany({where:{lessonId:"qa-lesson-roadmap-accounts"}}); await prisma.lesson.delete({where:{id:"qa-lesson-roadmap-accounts"}})'  (SiteSettings.creatorRoadmapOverrides.steps.accounts.lessonId still names it — the seed wrote it.)
2) As roadmap-manual@qa.ripple.local (password qa-ripple-123) drive the four routes on step `accounts`:
   GET  /api/creator/onboarding-roadmap/steps/accounts/video/play      -> 404 {"error":"No video on this step.","code":"video_unavailable"}
   POST /api/creator/onboarding-roadmap/steps/accounts/video/progress  -> 404 same
   POST /api/creator/onboarding-roadmap/steps/accounts/video/finish    -> 404 same   <- so videoWatchedAt can NEVER be stamped
   POST /api/creator/onboarding-roadmap/steps/accounts/complete        -> 409 {"error":"Watch this step's video to the end first.","code":"video_not_finished"}
3) The SYSTEM half (the lockout), measured with scratchpad/qa-hunt/onboarding/system-lock.mts: buildCreatorOnboardingRoadmap({roadmapMode:"SYSTEM", campaignCount:3, accountCount:2, publishedPostCount:4, inspirationVisited:true, 

**Failing test:** __tests__/qa/onboarding/onb-01-broken-step-video-walls-the-creator.test.ts

---

## 2. [SERIOUS] A creator bounced off /inspiration is credited with the "Use the inspiration library" step anyway

**Symptom:** A creator who is nav-locked out of /inspiration types the URL, is redirected to /roadmap, and the sequential step "Use the inspiration library" ticks itself. Since the 2026-09-04 rebuild that step is a rung the creator may not skip, so they walk past the step the page exists to teach — and in SYSTEM mode `completed` is exactly what decides a step is done.

**Cause:** app/inspiration/page.tsx:58 calls `markInspirationVisited(userId)` inside the PAGE, while the guard `redirectIfCreatorNavLocked("/inspiration")` is in the sibling app/inspiration/layout.tsx:14. In the App Router a layout and its page render in parallel, so the layout's `redirect()` (which works — the creator does land on /roadmap) does not stop the page body executing. app/finances/layout.tsx:17 then :40 has both in one module in guard-then-stamp order and is correct. Secondary: app/editing/page.tsx:46-51 states "/inspiration stamps first because it has no guard to wait for" — false at HEAD.

**Invariant:** Broken: "NO ROUTE IN THIS SUBSYSTEM PERFORMS A SIDE EFFECT BEFORE ITS CHECK" (the map's own permissions section), and app/editing/page.tsx's stated rule that a step's only signal must be stamped strictly after every guard that can refuse the page, because a redirect throws.

**Repro:** Lane: QA_LANE=onboarding QA_PORT=3102 QA_STUB_PORT=4102 (WORKER_ROLES: none). Stub knobs: defaults. `scripts/qa/infra/reset-lane-db.sh onboarding` first — the finding needs a clean User row.
As roadmap-pro@qa.ripple.local (SYSTEM mode, 0 campaigns, 0 connected accounts, so navLockStep("/inspiration", steps, navRules) returns the `accounts` step — verified with scratchpad/qa-hunt/onboarding/locks.mts), one GET each:
  curl -H "Cookie: next-auth.session-token=<minted>" http://localhost:3102/inspiration
  curl -H "Cookie: next-auth.session-token=<minted>" http://localhost:3102/finances
Then read the row (scratchpad/qa-hunt/onboarding/stamps.mts):
  inspirationVisitedAt = 2026-09-06T00:04:35.802Z   <- credited
  financesVisitedAt    = null                        <- correctly refused
Same creator, same lock, same step. /finances is the control.

**Failing test:** __tests__/qa/onboarding/onb-02-inspiration-stamps-through-its-own-lock.test.ts

---

## 3. [SERIOUS] A LITE-to-PRO upgrade retracts finished steps, drives the percentage backwards, and throws the freshly-paying creator back into onboarding

**Symptom:** A LITE creator who has finished onboarding (100%, no bounce) upgrades to PRO. The `editing` and `credits` steps appear in the MIDDLE of the sequence, above `finances`. The roadmap drops from 100% to 57%, the `finances` step they genuinely completed flips from a green check to a padlock, and `nextStep` goes from null back to `editing` — so `creatorOnboardingUnfinished` re-arms and the creator is redirected to /roadmap from /dashboard, /finances, /inspiration, /editing, /credits, /tools, /dashboard/portfolio and /referrals on every navigation, starting the moment their payment lands.

**Cause:** lib/creator/onboarding-roadmap-shared.ts:1113-1128 — the walk's `blocked` latch: `const state = blocked ? "locked" : finished ? "done" : "current"; if (state === "current" && draft.optional !== true) blocked = true;`. `blocked` outranks `finished`, which is correct for a step never done but retracts one the creator has genuinely finished. The two plan-keyed steps that appear mid-sequence are `editing` (:1023, `skipped: isLiteEditingLocked(effectivePlan) || signals.editingAutoEnabled === false`) and `credits` (:1043, `skipped: !isCreditMeteredPlan(effectivePlan)`). `done`/`pct`/`trail`/`nextStep` are then all derived from `state` (:1142-1160).

**Invariant:** Broken: monotonicity of a completion. A step whose signal is stored and true (financesVisitedAt) must not become un-done, and gaining a paid feature must not reduce `done`/`pct` or re-open `nextStep`. This is the same dead end the 2026-08-31 `isUgcDealDetailPathname` exemption was written for ("a FULLY ONBOARDED creator pressed Boost and was thrown out of the deal they had just paid for, back into onboarding"), arriving through the plan change instead of the boost.

**Repro:** Pure logic, no database needed — scratchpad/qa-hunt/onboarding/planchange.mts against the lane (QA_LANE=onboarding QA_PORT=3102 QA_STUB_PORT=4102, WORKER_ROLES: none, stub defaults):
  const signals = { roadmapMode:"SYSTEM", campaignCount:1, accountCount:1, plannedPostCount:0, publishedPostCount:0, inspirationVisited:true, editingVisited:false, creditsVisited:false, financesVisited:true, discordJoinConfigured:true, discordJoined:true, editingAutoEnabled:true, stepProgress:{} };
  buildCreatorOnboardingRoadmap(signals, "LITE") -> pct=100 5/5 next=null  finances=done
  buildCreatorOnboardingRoadmap(signals, "PRO")  -> pct=57  4/7 next=editing finances=LOCKED
Only the plan changed. Then creatorOnboardingBounce("/dashboard", proRoadmap) === "/roadmap".

**Failing test:** __tests__/qa/onboarding/onb-03-upgrade-retracts-finished-steps.test.ts

---

## 4. [SERIOUS] Two of the nine videos the owner handed over are attached to no onboarding step, and the script reports success

**Symptom:** `discord.mp4` and `accounts-social-media.mp4` are never attached to anything. `discord` is the FIRST step of the sequence — the row every new creator meets before they can do anything else — and it is the only step in the checklist with no material at all: GET /api/creator/onboarding-roadmap/steps/discord/video/play answers 404 `no_video`. The owner recorded a video for it.

**Cause:** scripts/attach-onboarding-videos.mts:71-79 — the `MAPPING` table has seven entries and no row for `discord.mp4` or `accounts-social-media.mp4`. Nothing reads the directory to check for leftovers, and the final line (:234) prints `${rows.length}/${MAPPING.length} videos attached`, which is 7/7 by construction and can never report a dropped file.

**Invariant:** Broken: the owner's instruction of 2026-09-05, verbatim — "these are the videos you need to attach to the onboarding items, use the names of the files to figure out what to attach, you might need to make more steps on onboarding for some of these". Two of the nine were dropped, and the second accounts recording is exactly the "you might need to make more steps" case named in the same sentence.

**Repro:** Lane: any (this is the script's mapping vs the owner's folder; no app needed).
  ls /private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad/onboarding-videos/*.mp4
  -> accounts-connect-to-deals, accounts-social-media, campaign-boosted-vs-normal, credits, discord, editing, finances, inspiration, publish-posting-and-planning  (9 files)
  grep -o 'slug: "[^"]*"' scripts/attach-onboarding-videos.mts
  -> 7 slugs; no `discord`, no `accounts-social-media`
Then on lane ripplev2_qa_onboarding (QA_PORT=3102, WORKER_ROLES: none), as roadmap-max@qa.ripple.local:
  GET /api/creator/onboarding-roadmap/steps/discord/video/play -> 404 {"error":"No video on this step.","code":"no_video"}

**Failing test:** __tests__/qa/onboarding/onb-04-two-owner-videos-are-attached-to-nothing.test.ts

---

## 5. [SERIOUS] A step lesson with no measured duration turns the "watch it to the end" gate off entirely, and the attach script produces that state silently

**Symptom:** If a step's Lesson has `durationSec` NULL, one HTTP request at playhead 1 finishes the step's mandatory video — however long the video actually is. The owner's "make it mandatory for them to watch it" gate is off for that step and nothing shows it. The producer of NULL durations is the attach script itself: `probeDurationSec` returns null when ffprobe is missing or throws, and the script writes that null unconditionally on every run, including OVER a previously good value on a re-run.

**Cause:** lib/community/courses.ts:269-272 `canFinishLesson` — `if (lesson.durationSec && lesson.durationSec > 0) { return progress.maxPositionSec >= lesson.durationSec - VIDEO_END_TOLERANCE_SEC; } return progress.maxPositionSec > 0;`. That fallback's own docblock claims it is "currently DEAD CODE in production ... of 36 lessons, 11 carry a video and ZERO of them have a null durationSec" — a 2026-07-26 measurement that predates the roadmap step videos entirely. The producer is scripts/attach-onboarding-videos.mts:186-197: `const durationSec = probeDurationSec(file);` (returns null when /opt/homebrew/bin/ffprobe and `ffprobe` both fail, :91-107) then `db.lesson.update({ data: { ..., durationSec, ... } })` with no guard. `stepVideo()` (lib/creator/onboarding-roadmap-shared.ts:1099) still marks such a step `required: true`.

**Invariant:** Broken: the owner's rule of 2026-09-04 — "Make it mandatory for them to watch it ... If it just reaches the end then you can just complete the video." A step whose lesson carries no duration cannot answer "did it reach the end", so it must not be asserted `required: true`; the writer must refuse to attach a video it could not measure, or must never overwrite a good duration with null.

**Repro:** Lane: QA_LANE=onboarding QA_PORT=3102 QA_STUB_PORT=4102 (WORKER_ROLES: none), stub defaults, fresh from scripts/qa/infra/reset-lane-db.sh onboarding.
1) Reproduce what an ffprobe miss writes:  UPDATE "Lesson" SET "durationSec" = NULL WHERE id = 'qa-lesson-roadmap-campaign';  (scratchpad/qa-hunt/onboarding/nullduration.mts)
2) As roadmap-manual@qa.ripple.local (campaign is their current step):
   GET  .../steps/campaign/video/play     -> {"durationSec":null,...,"required":true}
   POST .../steps/campaign/video/progress {"positionSec":1}  -> {"lastPositionSec":1,"maxPositionSec":1,"canFinish":true}
   POST .../steps/campaign/video/finish   -> 200 {"finished":true,"alreadyFinished":false,"stepId":"campaign"}
One request at playhead 1, no playback. Related measurement on the same lane: with a real durationSec of 10 s, one POST progress {"positionSec":86400} banks maxPositionSec 10 (the flat INITIAL_MAX_POSITION_SEC allowance) and finish returns 200 — so any lesson of 12 s or less (INITIAL_MAX_POSITION_SEC + VIDEO_END_TOLERANCE_SEC) is also finishable in two requests with zero playback.

**Failing test:** __tests__/qa/onboarding/onb-07-null-duration-turns-the-video-gate-off.test.ts

---

## 6. [MINOR] /editing and /dashboard are gated in NAV_RULES with no server guard, and /editing's onboarding step ticks itself through the lock

**Symptom:** A PRO creator with zero UGC deals is locked out of /editing by NAV_RULES (`"/editing": "campaign"`) and shows a padlock in the sidebar, but typing the URL renders the page — and stamps `editingVisitedAt`, so the sequential step "Check out the editing page" completes for a creator the rule table says may not open it. /dashboard is the same shape (gated on `accounts`, no guard); its only enforcement is the client `focusMode` header, which is keyed off `accounts.completed` in code and not off `navRules`, so an admin who re-gates /dashboard changes the sidebar padlock and nothing else.

**Cause:** app/editing/page.tsx:39-40 runs only `redirectIfLiteEditingLocked()` and `requireEditingAccess()` — no `redirectIfCreatorNavLocked("/editing")` — while lib/creator/onboarding-roadmap-shared.ts:1016 gates it on `campaign`. app/dashboard/layout.tsx is metadata only while :1053 gates /dashboard on `accounts`. The stamp at app/editing/page.tsx:63 is correctly ordered behind the two guards that DO exist; those two admitted the creator because `isPoolEligiblePlan` is `["PRO","MAX","ADMIN"]`.

**Invariant:** Broken: lib/creator/onboarding-roadmap-shared.ts:1586-1588 — "Every gated page keeps its own server-side `redirectIfCreatorNavLocked` check, which a direct URL cannot bypass", restated beside "⚠️ THIS IS CHROME, NOT A SECURITY BOUNDARY" on the client bounce. The pre-rebuild map recorded this as its coverage hole #1 ("NO test asserts that every NAV_RULES key has a server guard"); it is still open at HEAD and the rebuild gave it a new consequence — a sequence step that completes itself.

**Repro:** Lane: QA_LANE=onboarding QA_PORT=3102 QA_STUB_PORT=4102 (WORKER_ROLES: none), stub defaults, fresh from scripts/qa/infra/reset-lane-db.sh onboarding.
As roadmap-pro@qa.ripple.local (SYSTEM, 0 campaigns, 0 accounts; scratchpad/qa-hunt/onboarding/locks.mts prints `/editing LOCKED by campaign` and `/dashboard LOCKED by accounts`):
  GET /editing   -> 200, and User.editingVisitedAt = 2026-09-06T00:11:44.160Z
  GET /dashboard -> 200
Enumerate the guards:  grep -rn 'redirectIfCreatorNavLocked(' app --include='*.tsx' --include='*.ts' | grep -v __tests__
  -> /tools, /dashboard/portfolio, /inspiration, /finances, /referrals  (5 of 11 NAV_RULES keys; /video-feedback's call is commented out; the three /posts/create?... surfaces are client-locked by design because the doorway is ungateable).

**Failing test:** __tests__/qa/onboarding/onb-06-gated-routes-without-a-server-guard.test.ts

---

## 7. [BLOCKER] An approved editor cannot reach any part of the editor workspace — all six routes bounce into creator onboarding

**Symptom:** A person who applied at /editors, was approved to edit, and signs in, cannot open /editor/onboarding, /editor/dashboard, /editor/jobs, /editor/assignments, /editor/earnings or /editor/settings. All six land on /roadmap. There is no link from that page to anything about editing, and no message explaining the redirect. They cannot see the queue, cannot claim, cannot deliver, cannot see what they have earned.

**Cause:** lib/creator/onboarding-roadmap-shared.ts:1964 creatorOnboardingBounce — an editor account is role "CREATOR" with isCreatorEnabled false and an untouched creator roadmap, so nextStep is non-null and every pathname that is not CREATOR_ROADMAP_PATH, the next step's own pathname, a member of CREATOR_ONBOARDING_BOUNCE_EXEMPT (lib/creator/onboarding-roadmap-shared.ts:1910) or a UGC-deal detail path is redirected to /roadmap. /editor/** is in none of those sets. Mounted in components/layout/AppLayout.tsx:46.

**Invariant:** An approved editor's own workspace is never gated on CREATOR onboarding. A person who applied to edit has no UGC deal to make, no social account to connect and no first video to publish, so those steps can never be satisfied and the gate can never clear.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 QA_WORKER=1 WORKER_ROLES=publish scripts/qa/infra/up.sh (db ripplev2_qa_journey, redis :63805). No stub knobs armed (defaults). 1) Open http://localhost:3104/editors, click through to /become-editor -> it redirects to /register?callbackUrl=%2Fbecome-editor. 2) Register journey-editor@qa.ripple.local / journey-pass-123, read User.verificationCode from the lane DB, enter it, verify. 3) Approve the application the way the admin surface does: prisma.editorProfile.upsert({ where:{userId}, update/create: { active:true, status:"APPROVED", approvedAt:new Date(), weeklyVideoCapacity:5, globalScope:true } }). 4) With that session, GET each of /editor/onboarding, /editor/dashboard, /editor/jobs, /editor/assignments, /editor/earnings, /editor/settings. Every one lands on http://localhost:3104/roadmap. Driver: <scratch>/qa-hunt/journey/pE2-editor-workspace.mts (phase "H"); transcript <scratch>/qa-hunt/journey/e2-workspace.log.md lines 5-520; captures shots/e2-workspace-H-*-{1440,390}.png.

**Failing test:** __tests__/qa/journey/j-02-editor-trapped-in-creator-onboarding.test.ts

---

## 8. [SERIOUS] Five sidebar rows render as unlocked and silently bounce back to the roadmap

**Symptom:** A creator who has joined Discord, created three UGC deals and connected an account sees Inspiration, Editing, Analytics, Portfolio and Finances in the sidebar with no padlock, no "Locked:" caption and aria-disabled=null. Clicking any of them returns them to /roadmap with no message, no toast and no highlighted step. The roadmap also reads "Getting started 14%" while six of its seven steps have completed:true — the work is done and the product does not acknowledge it. The only actual remedy (sit through seven 10-second videos) is never named as the reason for the bounce.

**Cause:** Two predicates that no longer mean the same thing. The padlock reads lib/creator/onboarding-roadmap-shared.ts:1686 stepSatisfied = `completed || skipped || optional` — the live product predicate, true here. The bounce reads roadmap.nextStep, derived from `state`, and lines 1115-1121 make `finished` require the step's required video to be watched, so state stays "current". The step-video gate (2026-09-04) changed what finished means for the sequence; stepSatisfied was not moved with it. The server guard redirectIfCreatorNavLocked uses isNavUnlocked and would ALLOW the page, so the two halves of the product disagree in both directions.

**Invariant:** A route the creator's own sidebar renders as unlocked is reachable. Whatever the roadmap decides, the padlock and the bounce decide it together.

**Repro:** Lane: QA_LANE=journey QA_PORT=3104 QA_STUB_PORT=4104 scripts/qa/infra/up.sh, no stub knobs. As journey-creator@qa.ripple.local / journey-pass-123: (1) set User.discordUserId to any snowflake so the Discord step ticks (the stub answers guild membership 200); (2) create a UGC deal through /campaigns/new; (3) connect one account (or bind one: prisma.connectedAccount.update campaignId). Do NOT watch the step videos. Open /roadmap and read the sidebar: none of the five rows carries "Locked:". Click each one — Inspiration (/inspiration), Editing (/editing), Analytics (/dashboard), Portfolio (/dashboard/portfolio), Finances (/finances) — every click lands on http://localhost:3104/roadmap. Driver: <scratch>/qa-hunt/journey/p7-silent-bounce.mts; transcript c7-bounce.log.md lines 64,180,283,386,489.

**Failing test:** __tests__/qa/journey/j-01-sidebar-open-but-bounced.test.ts

---

## 9. [MINOR] The finished roadmap says "Every step is done" above a step that still shows a video gate

**Symptom:** At 100% the roadmap declares completion and, in the same card, the "Publish your first video" row still shows an unwatched-video gate and a Start link. A stranger cannot tell whether they are finished.

**Cause:** lib/creator/onboarding-roadmap-shared.ts:1160-1170 — `countable` excludes optional steps from done/total/pct, so pct reaches 100 while the optional `publish` step is still state "current" with an unwatched required video. components/creator/CreatorOnboardingRoadmapCard.tsx renders the completion banner from pct and the row from state, with no reconciliation.

**Invariant:** A completion claim and the rows under it describe the same state.

**Repro:** Lane journey as above. As journey-creator@qa.ripple.local, finish all seven required steps (watch each 10s video via POST /api/creator/onboarding-roadmap/steps/<id>/video/progress {positionSec} then .../finish) and open http://localhost:3104/roadmap. The publish step is `optional`, so it is excluded from done/total but still rendered with its gate. Driver: <scratch>/qa-hunt/journey/p8b-watch-real.mts; transcript c8b-watch.log.md screen 93-roadmap-complete; capture shots/c8b-watch-93-roadmap-complete-1440.png.

---

## 10. [SERIOUS] The "every existing account is MANUAL" backfill is bounded by a hand-written instant, so every account created between it and the real deploy is left in SYSTEM mode

**Symptom:** Every production creator who signs up in the window [2026-09-04T14:00Z, launch-day deploy) is an existing, already-onboarded, paying account that the backfill leaves in SYSTEM mode. SYSTEM creators get the full NAV_RULES table and the /roadmap bounce: they are redirected to /roadmap from every gated page until they have visited /inspiration, /editing, /credits and /finances and watched every attached video to the end. The window is open now and widens by a day for every day launch slips.

**Cause:** prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql, the backfill statement. Its own header asserts the premise the literal breaks: "Every User row that exists when this runs predates the feature, so all of them are MANUAL", and "Backfilling SYSTEM instead would have walled every existing paying creator behind steps they finished months ago and videos that do not exist yet. There is no 'wrong but harmless' in that direction." The literal was chosen to make the statement a CLOSED SET so a replay cannot demote a post-cutover account; both properties are wanted, and the bound must be the instant the migration first ran (recorded), not a date typed a day or more earlier.

**Invariant:** Broken: "every account that already existed when the feature shipped is MANUAL". The migration states it as its premise and states that getting it wrong in this direction has no harmless reading.

**Repro:** Read prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/migration.sql:
  UPDATE "User" SET "roadmapMode" = 'MANUAL'
   WHERE "createdAt" < TIMESTAMP '2026-09-04 14:00:00' AND "roadmapMode" = 'SYSTEM';
The column default is `'SYSTEM'`. Apply the migration to a database at any time T > 2026-09-04T14:00Z with a User row created at T-1h and read it back: roadmapMode = 'SYSTEM'. Production is 53 migrations behind (docs/V2-DEPLOY-RUNBOOK.md 0.2) and this migration reaches it on launch day, i.e. T is at least two days after the literal. Effect measured on the lane by reading the SYSTEM population (roadmap-{free,lite,pro,max}@qa.ripple.local): navRuleKeys=11, nextStep=discord, every other row locked — versus the MANUAL population (roadmap-manual@qa.ripple.local): navRuleKeys=0, never bounced.

**Failing test:** __tests__/qa/onboarding/onb-05-manual-backfill-bound-is-a-hardcoded-instant.test.ts

---

