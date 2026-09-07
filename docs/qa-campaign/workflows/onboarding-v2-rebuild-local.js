export const meta = {
  name: 'onboarding-v2-rebuild-local',
  description: 'V2 onboarding: everyone gets the roadmap, already-onboarded creators check steps off themselves, one video per step gated in sequence on the server, only the current step expanded, sequential completion; stage 1 data + server (Opus), stage 2 card UI and admin in parallel (Opus), each adversarially verified with one fix round',
  phases: [
    { title: 'Stage 1: data and server', detail: 'schema, progress, sequence, creator video routes' },
    { title: 'Stage 2: card and admin', detail: 'accordion card with the player and manual check-off; admin adopts the course and attaches videos' },
    { title: 'Verify', detail: 'independent adversarial verifier per lane' },
    { title: 'Fix', detail: 'one fix round per lane when not clean' },
  ],
}

const CHECKOUT = '/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-lite-editing-lock'
const VIDEOS = '/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad/onboarding-videos'
const SCRATCH = '/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad'

const OWNER = `
## The owner's ruling, verbatim (2026-09-04)
"for v2 everyone should get the onboarding roadmap page, people who are already onboarded too, but those people should be able to check things off themselves instead of the system checking for them. im also making a video explaining the interface for each onboarding step so make sure videos are attachable and that it looks good. The step should be expandable and it should only expand to show the video if the person is on that step. The video should be hidden on the other steps until the person has completed the previous step. Then it should expand automatically on the next step. After that just collapse the previous step so they can't see the video anymore and it is completed. I don't want the onboarding thing to look kind of bloated. That's why I'm telling you to make it expandable versus collapsible. Check if the steps are sequential: do you need to do all the steps in order to do onboarding or can you do stuff out of order? Honestly I probably want it sequential. Just do that: make it so it's sequential. You can't move on to the next step until you've completed the steps in order. Which also means watching the videos. Make it mandatory for them to watch it. Don't make it so it tracks how much of the video is watched. If it just reaches the end then you can just complete the video. There are already courses, like the course 'Feature Build Out for Organizations'. Repurpose that for Ripple onboarding in general."
And: "The video should be gated sequentially to make sure that they can't watch ahead."
Owner, 2026-09-05, delivering the videos: "these are the videos you need to attach to the onboarding items, use the names of the files to figure out what to attach, you might need to make more steps on onboarding for some of these". And: "Before I go to sleep please show me the onboarding page. Like I'm logged into the Max account, please show the onboarding page again. With the videos attached."

## The seven videos and the step each one belongs to
Already transcoded to 1440p H.264 mp4 with faststart at ${VIDEOS}/<slug>.mp4 (the owner's 4K originals are in ~/Downloads: do not touch them). If a slug's mp4 is missing when you need it, wait for ${VIDEOS}/transcode.log to print ALL_DONE (a background ffmpeg is producing them).
- campaign-boosted-vs-normal.mp4 ("boosted vs normal posting and ugc deals", 237 s) -> step campaign (create or join a UGC deal; normal vs boosted)
- accounts-connect-to-deals.mp4 ("connect to ugc deals", 204 s) -> step accounts (connect accounts to deals)
- inspiration.mp4 ("inspiration section", 343 s) -> step inspiration
- editing.mp4 ("Editing", 162 s) -> step editing (PRO and MAX only, as today)
- credits.mp4 ("credits", 217 s) -> NEW step credits: metered plans only (PRO, MAX, trial), skipped on LITE exactly like the editing step, because LITE is outside the credit system (owner spec Q8). Live predicate for SYSTEM creators: creditsVisitedAt, a new User column stamped when /credits is opened, modelled line for line on editingVisitedAt and lib/creator/editing-visit.ts. Placed right after editing.
- finances.mp4 ("Finances", 87 s) -> NEW step finances: every plan. Live predicate: financesVisitedAt, stamped when the earnings page is opened (find the route the sidebar calls Finances or Earnings). Placed after credits (after editing on LITE).
- publish-posting-and-planning.mp4 ("posting and planning", 218 s) -> step publish. Its live predicate stays OPTIONAL and never locks anything (that ruling stands), but its VIDEO is required like every other step: publish counts as done for the roadmap when its video has been watched (SYSTEM) or checked off (MANUAL).
- discord has no video: it completes on its own predicate (or manual check-off) as today.
Order after this change: discord, campaign, accounts, inspiration, editing (PRO/MAX), credits (metered), finances, publish. Every step with a video: the video is required (videoRequired default true when a lesson is attached).
`

const MAP = `
## What exists (a read-only Opus map, 2026-09-04; verify anchors, files moved today)
- Steps are CODE, not rows: buildCreatorOnboardingRoadmap(signals, effectivePlan, overrides?) at lib/creator/onboarding-roadmap-shared.ts (~647). Ids in order: discord, campaign, accounts, inspiration, editing (new today, PRO/MAX only, skipped on LITE), publish (optional: checklist only, never a lock). Completion predicates are live queries (campaignCount > 0, accountCount > 0, inspirationVisitedAt, editingVisitedAt, publishedPostCount > 0, discordJoined). Nothing per-step is persisted for a creator. Server loader getCreatorOnboardingRoadmap(userId) in lib/creator/onboarding-roadmap.ts (~448) loads signals, applies SiteSettings.creatorRoadmapOverrides, then attachMediaToRoadmap. display (celebrated/dismissed) is destructured OUT before the build and re-attached after: progress must enter through signals, never be bolted on after.
- NAV_RULES (shared ~908) maps routes to prerequisite step ids; navLockStep / isNavUnlocked / navLockReason; stepSatisfied = completed || skipped || optional (so those flags OPEN routes: do not reuse optional for "locked"). Sidebar padlock: components/layout/Sidebar.tsx applyOnboardingLock (~200, applied ~892); steps === undefined leaves items unlocked (fail open). Server guard lib/creator/require-onboarding-nav.ts redirectIfCreatorNavLocked -> redirect(CREATOR_ROADMAP_PATH). Three redirect participants already exist and can ping-pong: creatorOnboardingBounce (client, AppLayout.tsx ~342: any creator with a non-null nextStep goes to /roadmap), redirectIfCreatorNavLocked (server), app/roadmap/page.tsx (~100: dismissed AND finished -> /dashboard). Free-order today: nothing enforces sequence anywhere; courses are free-order too ("Creators can open any item").
- "Already onboarded" today: User.onboardingCompleted is written by AppLayout on first load for EVERYONE ("we showed them the product"), so it cannot distinguish old users from new. roadmapCelebratedAt / roadmapDismissedAt are display only.
- Videos: Course -> CourseModule -> Lesson -> LessonProgress (prisma/schema.prisma ~7044-7135). Lesson has videoPath, videoRenditionPath (1080p H.264 mp4 via worker/lesson-transcode.ts), durationSec, pdfPath, resources. Playback: resolveLessonVideoPlayback, GET /api/community/courses/lessons/[id]/play returns a short-lived signed URL; plain <video>, mp4, no HLS. "Ended" exists: components/community/MemberCourseView.tsx ~906 onEnded -> reportProgress(duration, {final: true}); onTimeUpdate pings every 15 playhead seconds; server gate canFinishLesson (lib/community/courses.ts ~259): maxPositionSec >= durationSec - 2 s, growth capped at 2.5x wall clock (allowedMaxPosition ~199); POST .../finish writes LessonProgress.watchedAt once. All of those routes sit behind requireCommunityMember: a creator on /roadmap is NOT a member of the platform org, so they are unreachable to creators today.
- Attaching a video to a step ALREADY exists: CreatorRoadmapStepOverride.lessonId (lib/creator/onboarding-roadmap-overrides.ts ~107) pointing at a Lesson in the platform org's find-or-create course "Creator roadmap material" / module "Roadmap steps" (constants ~99-100; POST /api/admin/creator-roadmap/material). Admin UI: app/admin/components/AdminCreatorRoadmapTab.tsx (reusable-lessons picker via GET /api/community/courses with the x-admin-platform-scope header, upload via uploadLessonFile). Server: resolveCreatorStepMedia (onboarding-roadmap.ts ~373) signs video/PDF; render: components/creator/CreatorStepMediaBlock.tsx, a static <video controls> with NO onEnded, NO finish gate (its docblock says a creator step never completes from watching). Card: components/creator/CreatorOnboardingRoadmapCard.tsx (media only when !compact), page app/roadmap/page.tsx -> CreatorRoadmapPageBody -> the card with alwaysShow; compact copy inside CreatorWorkspaceHub.
- "Feature Build Out for Organizations": NOT in the repo and NOT in the local DB (local courses: Creator Catalyst 2.0, UGM Course, Jomar Presentations, Guest Speaker Events, Value Weekly Check Ins, Creator roadmap material). It is production data: an org's course. Repurposing it therefore needs an ADMIN ACTION in the product (adopt a course as the Ripple onboarding course), never a script against production.
- Prior art for manual check-off with lesson prerequisites: the community roadmap (Roadmap / RoadmapStep / RoadmapStepProgress with completedAt, lib/community/__tests__/roadmap-completion.test.ts, roadmap-leader-check.test.ts, harness /review/harness/leader-roadmap-checkoff). Harnesses (dev only, unauthenticated fixtures): /review/harness/onboarding-plan-step-card, onboarding-plan-step-locked-nav, creator-roadmap-home (its fixture is stale and must be updated to typecheck), creator-roadmap-material, lesson-finish-footer (the finish-gate UI to copy).
- Tests that pin today's behaviour (all must be updated to the ruling, never deleted): lib/creator/__tests__/onboarding-roadmap-shared.test.ts, onboarding-roadmap-server.test.ts, no-drive-onboarding.test.ts (derives required steps from NAV_RULES), onboarding-roadmap-admin-overrides.test.ts, nav-rule-consumers.test.ts, creator-nav-rule-gating.test.ts, require-onboarding-nav.test.ts, onboarding-gates-fail-safe.test.ts, onboarding-landing-and-gating.test.ts, roadmap-display-is-not-progress.test.ts, publish-never-gates.test.ts, creator-step-media.test.ts; components/creator/__tests__/CreatorOnboardingRoadmapCard.component.test.tsx, CreatorRoadmapPageBody.component.test.tsx, useCreatorOnboardingRoadmap.test.tsx; app/api/creator/onboarding-roadmap/__tests__/route.test.ts; components/layout/__tests__/sidebar-onboarding-lock.test.tsx, sidebar-onboarding-put-away*.test.tsx, AppLayout.onboarding-gate.test.tsx; app/__tests__/gated-creator-layouts.test.tsx; app/admin/components/__tests__/admin-creator-roadmap-*.test.tsx; app/api/admin/settings/__tests__/creator-roadmap-overrides.test.ts; app/api/admin/creator-roadmap/material/__tests__/route.test.ts; the lesson finish tests under app/api/community/courses/lessons/[id]/**.
- Traps: skipped/optional flags satisfy gates (a manual path must not become a free way to satisfy a gating step); everything fails OPEN on purpose (a slow fetch must never wall a paying creator); the tombstoned steps partner-call, drive, plan must not come back; the editing step is the only plan-keyed one.
`

const RULES = `
## Ground rules (read all of this before touching anything)
- Checkout: ${CHECKOUT} (branch v2/catchup, HEAD 9a40ecbbc or later). This is the OWNER'S worktree: the dev server at http://localhost:3000 serves it with hot reload and the owner opens it himself. Never restart, kill or replace that server; never run "next build"; never start a second server. KEEP EVERY SAVE COMPILABLE: a half-written module on disk once took every page down to "Something went wrong". Write schema + migration + prisma generate + the loader change as ONE tight sequence, run tsc after each file you finish, and never leave the tree broken while you think. Also being edited by other lanes right now (never touch): components/pricing/**, components/landing/**, app/LandingClient.tsx, app/pricing/page.tsx, app/register/page.tsx, components/campaigns/wizard/StepFulfilment.tsx, components/posts/PostRailChoice.tsx. A previous stage-1 builder was stopped mid-way; its work is parked at ${SCRATCH}/onboarding-stage1-wip/ (tracked.patch over docs/V2-DEPLOY-RUNBOOK.md, lib/creator/{onboarding-roadmap-overrides,onboarding-roadmap-shared,onboarding-roadmap}.ts, two tests, prisma/__tests__/deploy-runbook-migration-drift.test.ts, prisma/schema.prisma; plus moved-out files under app/api/creator/onboarding-roadmap/steps/, lib/creator/onboarding-step-video.ts, lib/creator/__tests__/onboarding-roadmap-sequence.test.ts, prisma/migrations/20260904140000_creator_roadmap_mode_and_step_progress/). Lane A re-applies it FIRST (git apply the patch; copy the files back) and continues from there. Run everything from there. Never cd to the parent repo. This is NOT your private worktree: other lanes may be editing components/pricing/**, components/landing/** and app/LandingClient.tsx at the same time. Touch only the files your lane owns. Never run "git add -A", "git add -u", "git add ." or a pathless "git commit -a"; stage by explicit filename. Never "git stash". Never push. Never rebase or amend. Before committing, run "git diff --cached --name-only" and if it lists a file you do not own, "git restore --staged <that file>" first, then commit. Re-read a shared file right before you edit it and use targeted replaces.
- The dev server already serves this checkout at http://localhost:3000 (Next 16, hot reload). Do not start another one, and never run "next build".
- DATA SAFETY. This worktree's .env.local pairs the LOCAL dev database (postgresql://postgres:v2local@localhost:5433/ripplev2) with a LIVE Stripe key, the PRODUCTION S3 media bucket, PRODUCTION Redis (namespaced dev:) and real Google Sheet credentials. The ONE allowed S3 write is uploading the seven tutorial videos under the platform course's lesson prefix through the app's own lesson upload path (lane C); never a delete. Never exercise a purchase path, never write or delete S3 objects, never enqueue worker jobs. Migrations run against the LOCAL database only (npx prisma migrate dev), and every migration must be safe to run on production later: additive, backfills written as plain SQL in the migration, no data loss, and recorded in docs/V2-DEPLOY-RUNBOOK.md (prisma/__tests__/deploy-runbook-migration-drift.test.ts checks that). Sign in ONLY as the lane account onboarding-lane@ripple.local: create or reset it with "TRIAL_EMAIL=onboarding-lane@ripple.local TRIAL_PASSWORD=ripple123 node --env-file=.env.local --import tsx scripts/seed-trial-account.mts", then set its plan to MAX and roadmapMode SYSTEM with a one-off prisma script. NEVER sign in as max@ripple.local and never change that account (ten failed logins lock an account for fifteen minutes). max@ripple.local is the OWNER'S account: the finished roadmap must be right for it (its userId, plan MAX, backfilled MANUAL), proven by calling the server loader for that userId and printing the JSON, never by signing in. Never print secret values.
- Captures: Playwright (require("playwright") from the checkout) headless Chromium with args ["--use-gl=angle","--use-angle=swiftshader","--enable-webgl","--ignore-gpu-blocklist"], 1440x900 and 390x844, signed in as the lane account onboarding-lane@ripple.local on http://localhost:3000 (if the app answers Too many requests, stop and say so), and the dev-only harnesses under /review/harness/* on that port. Read every capture you take. Save scratch files under ${SCRATCH}/<your-lane>/.
- Tests: NODE_OPTIONS="--no-experimental-webstorage" npx vitest run <scoped paths> (scoped; never the full suite). Types: NODE_OPTIONS=--max-old-space-size=8192 npx tsc --noEmit. Read the real summary lines. Never weaken, skip or delete a test; when a test pins the old behaviour, change it to the new ruling and say so in the commit body. Guards that must stay green: __tests__/design, __tests__/radius-vocabulary-guard.test.ts, __tests__/copy, lib/i18n/__tests__ (ledger bump for new keys), prisma/__tests__, and every test that names the files you touch (grep).
- Design rules (DESIGN.md and the app's language): Inter only; tokens for colour and radius (--radius-card/control/badge/pill); no em dashes; every string through lib/i18n catalogues (en plus hi, id, tl, ur); the app's existing card, button and list primitives (components/ui, components/shadcn) before anything new; motion 200-300 ms, transform and opacity only, reduced motion respected.
- Commit message voice: one-line summary in plain words, then a body that quotes the owner's words verbatim and says what was verified. End with exactly these two trailer lines:
Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01MbBfs8rhqq9SK892n5GEsq
- Do not mention or use any task tracker. Return exactly what the schema asks.
`

const BUILD_SCHEMA = {
  type: 'object',
  properties: {
    commit: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    contract: { type: 'string', description: 'the exported types and routes the next lanes build against, exact names' },
    proof: { type: 'string' },
    captures: { type: 'array', items: { type: 'string' } },
    tests: { type: 'string' },
    skipped: { type: 'string' },
    notes: { type: 'string' },
  },
  required: ['commit', 'files', 'proof', 'captures', 'tests'],
}
const VERDICT = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    serious: { type: 'array', items: { type: 'string' } },
    minor: { type: 'array', items: { type: 'string' } },
    evidence: { type: 'string' },
    captures: { type: 'array', items: { type: 'string' } },
  },
  required: ['pass', 'serious', 'minor', 'evidence'],
}

const DESIGN = `
## The design (the orchestrator's decisions; build exactly this)
Terms: a creator is in MANUAL mode when their account existed before this feature shipped, SYSTEM mode otherwise. Persist it: User.roadmapMode enum (SYSTEM | MANUAL) with a migration whose SQL backfills MANUAL for every existing User (createdAt < the migration's own timestamp) and defaults SYSTEM for new rows. Do not derive it from onboardingCompleted (it is true for everyone).

Per-user progress: new model CreatorOnboardingStepProgress { userId, stepId String, videoWatchedAt DateTime?, manualCompletedAt DateTime?, @@unique([userId, stepId]) }. It feeds INTO the builder through signals (a map stepId -> {videoWatchedAt, manualCompletedAt}), never bolted on after.

Sequence, in the builder (shared): walk the visible steps in order. A step is done when: (its video is not required OR videoWatchedAt is set) AND (SYSTEM: its live predicate is true; MANUAL: manualCompletedAt is set). The first not-done step is CURRENT; every later step is LOCKED. New per-step fields on the shared type: state: "done" | "current" | "locked"; video: { lessonId, required: boolean, watchedAt: Date | null } | null; canCheckOff: boolean (MANUAL and current and video satisfied); videoRequired is true whenever a lesson is attached unless the admin override says otherwise. publish keeps optional: true as a checklist item: it is never CURRENT for locking purposes but still shows and can be ticked (MANUAL) or completes live (SYSTEM). nextStep = the current step. pct counts done steps over countable ones as today.

Nav lock: SYSTEM creators keep NAV_RULES exactly as today (those rules already encode prerequisites; the roadmap's own sequence is the visible order). MANUAL creators are NEVER nav-locked and NEVER bounced to /roadmap: isNavUnlocked, navLockStep, redirectIfCreatorNavLocked, creatorOnboardingBounce and the Sidebar padlock all treat MANUAL as unlocked (add the mode to the roadmap payload and to the shared predicates' inputs; every consumer listed in nav-rule-consumers.test.ts must pass it). Fail open stays: unknown mode or missing progress rows behave as today.

Videos, gated on the server: creator-scoped routes under app/api/creator/onboarding-roadmap/steps/[stepId]/video/{play,progress,finish}, each resolving the acting user, loading the roadmap, and refusing (403, plain reason key) unless the step is CURRENT or DONE (a DONE step's video may be replayed; a LOCKED step's may not: "can't watch ahead"). They wrap the existing LessonProgress mechanism (allowedMaxPosition, canFinishLesson with the 2 s end tolerance, watchedAt write-once) on the lesson the step's override names, without requiring community membership. finish also stamps CreatorOnboardingStepProgress.videoWatchedAt. A manual check-off route POST app/api/creator/onboarding-roadmap/steps/[stepId]/complete accepts only MANUAL users, only the CURRENT step (or optional publish), only when the video (if required) is watched; it sets manualCompletedAt. Neither route can satisfy a NAV_RULES gate for a SYSTEM user.

Card UI (stage 2): one accordion, one open row at a time, rows 56 px tall when closed. Done rows: a check, the title, closed, no video. Current row: open; inside, in this order: the step's own sentence, the video player (16:9 or the lesson's aspect, poster, controls, the existing onTimeUpdate ping and onEnded final against the creator routes; while the video is unfinished the row shows "Watch to the end to continue", after finish a check on the video), the action link (Start / Continue as today), and for MANUAL creators a "Mark as done" button that is disabled until the video is finished (if one is attached) and posts the complete route. Locked rows: closed, a lock glyph, muted title, a one-line "Finish the step above first" on hover/focus, no video element in the DOM at all (the play URL is never even requested). On completion: the open row closes (200 ms), the next row opens (200 ms) and scrolls into view; reduced motion: instant. Progress pill and the celebration stay as today. The compact copy in CreatorWorkspaceHub shows the current step only. The page /roadmap is always reachable for every creator (sidebar item always present; put-away keeps hiding the card from the home surface only). Nothing bloated: no descriptions on closed rows, no thumbnails, one open row.

Admin (stage 2): AdminCreatorRoadmapTab gains, per step, "Video required" (default on when a lesson is attached) and a picker that can choose lessons from ANY course the admin can see (not only the platform org's), plus an "Adopt as the Ripple onboarding course" action on a course: it moves the course's brandId to the platform org, renames it "Ripple onboarding" (title editable), keeps it unpublished, and lists its lessons in the per-step picker; that is how "Feature Build Out for Organizations" gets repurposed on production by a click, not by a script. The action is admin-only (requireAdmin("page:creator-roadmap")), logged, and idempotent.
`

const LANE_A = `
## Lane A (stage 1): data, sequence, server routes, nav exemptions
${OWNER}
${MAP}
${DESIGN}
### You build
1. prisma/schema.prisma: User.roadmapMode (enum RoadmapMode { SYSTEM MANUAL }, default SYSTEM), User.creditsVisitedAt and User.financesVisitedAt (DateTime?, like editingVisitedAt), and CreatorOnboardingStepProgress; ONE migration (the parked one, extended) with the MANUAL backfill SQL; docs/V2-DEPLOY-RUNBOOK.md entry; the drift test green. Then the two new steps credits and finances in the shared builder with their plan rules and NAV_RULES entries (mirror how the editing step was added: git log -S editingVisitedAt), the visit stamps lib/creator/credits-visit.ts and lib/creator/finances-visit.ts wired exactly where editing-visit.ts is wired (find it; you own those one-line call sites in the two app routes), and check that the plan-lock nav (components/layout/PlanUpgradePrompt.tsx, Sidebar.tsx) already greys /credits on LITE before touching anything there.
2. lib/creator/onboarding-roadmap-shared.ts: the sequence, the new step fields (state, video, canCheckOff), mode-aware predicates for nav (isNavUnlocked/navLockStep/navLockReason take the mode through the roadmap object or an explicit argument; update every consumer the nav-rule-consumers test enumerates), creatorOnboardingBounce never bounces MANUAL.
3. lib/creator/onboarding-roadmap.ts: load progress rows and the mode into signals; resolveCreatorStepMedia stays but a LOCKED step's media is not signed at all (no play URL leaves the server for a locked step).
4. The creator video routes (play, progress, finish) and the complete route, with route tests: locked step -> 403; current -> ok; done -> replay ok; finish before the end -> refused by canFinishLesson; MANUAL complete on a SYSTEM user -> 403; complete on a locked step -> 403; complete before the video is finished -> 409 with the reason key.
5. lib/creator/require-onboarding-nav.ts and components/layout/Sidebar.tsx's applyOnboardingLock input: MANUAL unlocked (Sidebar: only the predicate input, the nav lane's greyed-plan UI must stay untouched: read it first).
6. Tests: update every pinned test in the map to the ruling; add sequence tests (a done+current+locked walk, the video requirement, MANUAL vs SYSTEM completion, publish stays optional and never locks).
### Proof
Local DB: seeded creator as SYSTEM with no rows -> roadmap JSON shows the first visible step current and the rest locked; attach a lesson to that step via the overrides blob (or the admin route) -> play route 200 for it and 403 for the next step; post progress to the end and finish -> videoWatchedAt set; complete the step's live predicate (create a campaign row) -> next step current. Flip to MANUAL -> complete route works only after finish; nav routes not locked (redirectIfCreatorNavLocked returns without redirect; GET a gated page returns 200). Paste the JSON excerpts. Migration applied locally with the backfill count.
### Ownership
You own ONLY: prisma/schema.prisma, prisma/migrations/** (new), docs/V2-DEPLOY-RUNBOOK.md, lib/creator/** (except editing-visit.ts and inspiration-visit.ts), app/api/creator/onboarding-roadmap/**, lib/creator/require-onboarding-nav.ts, the predicate INPUT lines in components/layout/Sidebar.tsx and components/layout/AppLayout.tsx, their tests, and lib/i18n keys for the route reason strings (targeted, ledger bump). NOT components/creator/** (lane B), NOT app/admin/** (lane C), NOT the pricing or landing files. One commit, staged by name. Return the contract (exact exported names, fields, routes, reason keys) so lanes B and C build against it.
`

const LANE_B = (a) => `
## Lane B (stage 2): the roadmap card as a sequential accordion with the video
${OWNER}
${DESIGN}
### The contract lane A shipped (commit ${a.commit}); read the code, it wins over this summary
${a.contract || '(no contract text returned: read lib/creator/onboarding-roadmap-shared.ts and app/api/creator/onboarding-roadmap/** at HEAD)'}
### You build
components/creator/CreatorOnboardingRoadmapCard.tsx (the accordion), a new components/creator/CreatorStepVideo.tsx (the player against the creator routes: signed play URL fetched only for current/done steps, onTimeUpdate ping every 15 playhead seconds, onEnded final, then finish; the "Watch to the end to continue" state; copy the finish-gate UI shape from components/community/MemberCourseView.tsx and the harness lesson-finish-footer), the "Mark as done" control for MANUAL creators, CreatorStepMediaBlock.tsx retired or reduced to PDF/notes/links under the player, useCreatorOnboardingRoadmap.ts (re-fetch after finish/complete; optimistic open/close), CreatorRoadmapPageBody.tsx and app/roadmap/page.tsx (reachable for everyone; the dismissed-and-finished redirect stays), CreatorWorkspaceHub's compact copy (current step only), the sidebar "Roadmap" item always present (the nav lane's plan-lock UI untouched), the stale harness fixture at app/review/harness/creator-roadmap-home updated, plus a new harness case set (?case=system-current|system-locked|manual-current|done) so the states can be captured without a database. i18n keys in en plus four locales, ledger bump. Component tests for: one open row, locked rows have no video element, the next row opens after finish+complete, MANUAL button disabled until finished, reduced motion.
### Proof
Captures at 1440 and 390 of: a SYSTEM creator on step 1 with the video open; the same after finishing the video (check on the video, action link live); after completing the step (row closed, step 2 open, scrolled into view); a MANUAL creator with "Mark as done" disabled then enabled; a locked row's hover line; the compact hub copy. Network log: no play URL requested for locked steps. Judge the captures as a design director: it must read lean, one open row, no bloat.
### Ownership
You own ONLY: components/creator/** and their tests, app/roadmap/**, app/review/harness/creator-roadmap-home/** and the harness fixtures under e2e/visual/harness-components/ that the roadmap card uses, the "Roadmap" sidebar ITEM line in components/layout/Sidebar.tsx (nothing else in that file), and the roadmap keys in lib/i18n/** (targeted, ledger bump). NOT lib/creator/** (lane A), NOT app/admin/** (lane C). One commit, staged by name.
`

const LANE_C = (a) => `
## Lane C (stage 2): admin attaches the videos and adopts the course
${OWNER}
${DESIGN}
### The contract lane A shipped (commit ${a.commit}); read the code, it wins over this summary
${a.contract || '(no contract text returned: read lib/creator/onboarding-roadmap-overrides.ts and lib/creator/onboarding-roadmap.ts at HEAD)'}
### You build
app/admin/components/AdminCreatorRoadmapTab.tsx: per step, the lesson picker now lists lessons from every course the admin can see (extend GET /api/community/courses admin scope or add a query), a "Video required" toggle stored in the override (videoRequired?: false, since true is the default when a lesson is attached: follow the overrides module's "can only add" convention and say how you modelled it), and a course-level "Adopt as the Ripple onboarding course" action: new route POST app/api/admin/creator-roadmap/adopt-course { courseId } behind requireAdmin("page:creator-roadmap"): sets Course.brandId to the platform org id, renames it "Ripple onboarding" unless a title is passed, keeps published false, idempotent, audited (the admin audit helper the codebase uses; find it). The overrides parser (lib/creator/onboarding-roadmap-overrides.ts is lane A's file: if the new override field needs the parser changed, coordinate by reading lane A's commit; if lane A did not add videoRequired, add it yourself in a minimal targeted edit and say so). Tests: route tests (non-admin 403, idempotent adopt, title kept), tab tests (picker lists foreign-course lessons, toggle writes the override, adopt calls the route), write-safety tests still green.
Then THE ATTACH SCRIPT, scripts/attach-onboarding-videos.mts: idempotent, LOCAL-ONLY guard like scripts/seed-trial-account.mts (refuses a non-localhost DATABASE_URL; the owner's go-live run against production is documented in the script header as an owner action, not automated), takes a directory (default ${VIDEOS}) and the mapping in the owner section (slug -> stepId, a title per step in the creator's words), and for each: uploads the mp4 through the SAME storage helper and key layout the admin lesson upload uses (find uploadLessonFile's server side and reuse its key builder; never a new prefix), creates or updates the Lesson in the platform org's find-or-create course "Creator roadmap material" / module "Roadmap steps" (the existing constants), sets videoPath to the uploaded key and durationSec from ffprobe (/opt/homebrew/bin/ffprobe) and, because these files are already web-ready H.264 mp4, prevents the transcode worker from re-encoding them if the schema has such a flag, else sets videoRenditionPath = videoPath and says so; then writes the step override lessonId (+ videoRequired true) through the overrides module's own writer so the roadmap picks it up. Prints a table: step, lesson id, key, duration, bytes. RUN IT locally against the seven files (the one allowed S3 write). Then prove playback: the creator play route for the lane account's current step returns a signed URL whose HEAD is 200 with Content-Type video/mp4. Finally make sure the OWNER can see it: read max@ripple.local's roadmapDismissedAt and roadmapCelebratedAt in the local DB and, if the page would redirect to /dashboard (dismissed AND finished), clear roadmapDismissedAt for that one user in the LOCAL database only (say so); then call getCreatorOnboardingRoadmap(maxUserId) and paste the JSON: eight steps in order, seven with a lesson id, mode MANUAL (backfilled), the first step current.
### Proof
Local DB: create a course under a non-platform org (a fixture row), adopt it through the UI, capture the tab before/after (course now under the platform org, titled "Ripple onboarding"), attach one of its lessons to step 1 and toggle "Video required", capture; GET the creator roadmap for the seeded creator and show step 1 carries video.required true and the lesson id.
### Ownership
You own ONLY: scripts/attach-onboarding-videos.mts (new) and its test, app/admin/components/AdminCreatorRoadmapTab.tsx and its tests, app/api/admin/creator-roadmap/** and app/api/admin/settings/** tests touching overrides, app/api/community/courses/route.ts (admin scope only), and if strictly needed the videoRequired field in lib/creator/onboarding-roadmap-overrides.ts (targeted). NOT components/creator/**, NOT lib/creator/onboarding-roadmap-shared.ts or onboarding-roadmap.ts. One commit, staged by name.
`

const verifyA = (a) => `
## Verify lane A (adversarial, independent)
${OWNER}
${DESIGN}
Builder committed ${a.commit}; read "git show ${a.commit}" and re-check against the LOCAL database (builder's claims only so you know what to re-check): ${JSON.stringify(a.proof).slice(0, 3000)}
Check: (1) migration is additive, backfill SQL marks every pre-existing user MANUAL and new users default SYSTEM (apply it locally, count); runbook updated, drift test green; (2) sequence: with rows cleared, exactly one CURRENT step and all later steps LOCKED; a done step is done only when its video (if required) is watched AND its predicate/manual flag holds; publish stays optional and never locks; (3) video routes: 403 for a locked step's play/progress/finish, 200 for current, replay for done, finish refused before the end (post a progress below duration minus 2 s then finish -> refused; then to the end -> watchedAt set); no signed URL for a locked step in the roadmap JSON; (4) MANUAL: complete route refused for SYSTEM users, for locked steps, and before the video; accepted otherwise; MANUAL users never nav-locked or bounced (run the sidebar lock, require-onboarding-nav, AppLayout gate and gated-layouts tests; and a live GET on a gated page as a MANUAL creator returns 200); SYSTEM users unchanged; (5) neither new route can satisfy a NAV_RULES gate for a SYSTEM user (read the code path); (6) every pinned test updated to the ruling rather than deleted or skipped (diff the test files); (7) tsc and the scoped tests clean (paste summaries; other lanes' dirty files may be the only red, say so); (8) only lane A files in the commit. You edit nothing and commit nothing.
`
const verifyB = (b) => `
## Verify lane B (adversarial, independent)
${OWNER}
${DESIGN}
Builder committed ${b.commit}; read "git show ${b.commit}" and take your OWN captures signed in as the seeded creator and on the harness cases (builder's claims only so you know what to re-check): ${JSON.stringify(b.proof).slice(0, 3000)}
Check: one open row at a time; locked rows have no <video> and no play request (network log); the current row shows the video, the "watch to the end" state, the action link; after the ended event plus finish the check appears; after completion the row closes and the next opens and scrolls into view (consecutive captures), reduced motion instant; MANUAL "Mark as done" disabled until finished, then works; /roadmap reachable for a finished, dismissed creator too (the existing redirect only when dismissed AND finished: confirm which); compact hub shows the current step only; mobile 390 clean; copy through catalogues, no em dashes, radius tokens; design read: lean, not bloated (judge the capture); tests + tsc clean; only lane B files in the commit. You edit nothing and commit nothing.
`
const verifyC = (c) => `
## Verify lane C (adversarial, independent)
${OWNER}
${DESIGN}
Builder committed ${c.commit}; read "git show ${c.commit}" and re-check on the LOCAL database and the admin UI (builder's claims only so you know what to re-check): ${JSON.stringify(c.proof).slice(0, 3000)}
Check: adopt route admin-only (non-admin 403), idempotent, moves brandId to the platform org, title "Ripple onboarding" unless given, published stays false, audited; the picker lists lessons from a foreign course after adoption (and before, if the brief's "any course the admin can see" was built: say which); "Video required" round-trips through the overrides blob and the roadmap JSON shows video.required accordingly; write-safety and direct-upload tests green; tests + tsc clean; only lane C files in the commit. You edit nothing and commit nothing.
`

const fixPrompt = (label, brief, r) => `
## Fix round for ${label}
Your commit ${r.built.commit} was verified independently. pass=${r.verdict ? r.verdict.pass : 'no verdict'}.
SERIOUS findings (fix each, or refute with evidence): ${JSON.stringify(r.verdict ? r.verdict.serious : ['verifier returned nothing: re-prove everything yourself'])}
Minor (fix if cheap): ${JSON.stringify(r.verdict ? r.verdict.minor : [])}
Verifier evidence: ${JSON.stringify(r.verdict ? r.verdict.evidence : '').slice(0, 2500)}
Same brief, same ownership, same rules. Follow-up commit (no amend), re-run the proof and tests, return the schema.
${brief}
`

const runLane = async (key, brief, verify, phaseBuild) => {
  const built = await agent(RULES + brief, { label: `build:${key}`, phase: phaseBuild, model: 'opus', effort: 'high', schema: BUILD_SCHEMA })
  if (!built || !built.commit || built.commit === 'none') return { lane: key, built, verdict: null, skipped: 'no commit' }
  const verdict = await agent(RULES + verify(built), { label: `verify:${key}`, phase: 'Verify', model: 'opus', effort: 'medium', schema: VERDICT })
  const clean = verdict && verdict.pass && (verdict.serious || []).length === 0
  if (clean) return { lane: key, built, verdict }
  const fixed = await agent(RULES + fixPrompt(key, brief, { built, verdict }), { label: `fix:${key}`, phase: 'Fix', model: 'opus', effort: 'high', schema: BUILD_SCHEMA })
  return { lane: key, built, verdict, fixed }
}

phase('Stage 1: data and server')
const a = await runLane('onboarding-data', LANE_A, verifyA, 'Stage 1: data and server')
if (!a.built || a.skipped) return { a, note: 'stage 1 produced no commit; stage 2 not started' }
const aHead = a.fixed && a.fixed.commit ? { ...a.built, commit: a.fixed.commit, contract: a.fixed.contract || a.built.contract } : a.built

log('Stage 1 landed at ' + aHead.commit + '; starting the card and admin lanes')
phase('Stage 2: card and admin')
const [b, c] = await parallel([
  () => runLane('onboarding-card', LANE_B(aHead), verifyB, 'Stage 2: card and admin'),
  () => runLane('onboarding-admin', LANE_C(aHead), verifyC, 'Stage 2: card and admin'),
])
return { a, b, c }
