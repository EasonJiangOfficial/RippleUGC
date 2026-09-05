# HANDOFF: Fable 5.1 to Opus 5, 2026-09-05 11:10 PDT

DURABLE COPIES of every scratchpad file named below live on branch `v2/qa` under `docs/qa-campaign/` (checklists, maps, ledgers, triage JSON, workflow briefs, the Grok runner). Use those paths if the scratchpad is gone.

Read in this order: this file, `CLAUDE.md`, `docs/METHOD.md`, `.claude/handoff-session-state.md`
(the turn-by-turn log), `docs/QA-FIX-DOSSIER.md`, then the QA worktree's `docs/QA-ENV.md`.
Everything below is committed and pushed. All work is PAUSED; nothing is running.

## 0. Where you are
- Repo: RippleUGC. Owner: Eason (creator platform: UGC deals, boosted posting on partner phones,
  auto-editing by a pool of editors, credits). V2 launch is being prepared on branch `v2/catchup`.
- Worktrees: `.claude/worktrees/v2-lite-editing-lock` = the owner's working copy of `v2/catchup`,
  served by the owner's dev server at http://localhost:3000 (NEVER restart or break it; the owner
  records and tests there). `.claude/worktrees/v2-qa` = the sealed QA worktree on branch `v2/qa`
  (launch code merged in at a8a1515cb, plus the QA environment). Each worktree has its own
  `.codegraph/` index (built 2026-09-05 10:31); use `codegraph explore` there.
- Databases: local dev `postgresql://postgres:v2local@localhost:5433/ripplev2` (the owner's, used
  by :3000). QA: `ripple-qa-db` container on 127.0.0.1:5434, role `ripple_qa`, databases
  `ripplev2_qa_template`, `ripplev2_qa`, `ripplev2_qa_deploy`, per-lane clones. Production is
  READ-ONLY for agents (only `_prisma_migrations` and shape surveys were ever read).
- Models (owner rulings): orchestrator = whatever the session runs; dispatched agents `model:
  "opus"`; hunt hunters were Fable; NO second Fable agent to verify (use Grok read-only, Codex is
  out of quota until 2026-09-07 18:23); fixes = Opus 5 (owner: "I will probably use Opus 5 to fix
  them").

## 1. Hard rules (verbatim intent; every one has bitten)
- Never restart, kill or break the dev server on :3000. Never sign in as `max@ripple.local` or
  change that account (10 failed logins lock an account 15 minutes; `DEV_LOGIN_RATE_LIMIT_MAX=1000`
  is in `.env.local` but do not lean on it). Lane accounts: `onboarding-lane@ripple.local`,
  `onboarding-manual@ripple.local`, `wizard-lane@ripple.local`, password `ripple123`; recreate with
  `TRIAL_EMAIL=<email> TRIAL_PASSWORD=ripple123 node --env-file=.env.local --import tsx scripts/seed-trial-account.mts`.
- `.env.local` pairs the LOCAL database with a LIVE Stripe key, the PRODUCTION S3 bucket,
  PRODUCTION Redis (namespaced `dev:`), real Sheets/Discord/Resend/RapidAPI keys. Never a purchase
  or checkout path, never delete S3 objects, never write the staff sheet, never enqueue publish
  jobs on purpose, never copy `.env.local` into the QA env, never print secrets.
- Git: stage by explicit filename, never `git add -A`/`-u`/`.`, never bare `git stash`, never
  rebase or force-push a published branch, never `gh pr merge --auto`, never amend. Keep every save
  compilable in the owner's worktree (hot reload). Never weaken, skip or delete a test.
- Never `pkill -f` (it killed the owner's server once). Never edit `.claude/hooks/enforce-tests.sh`.
- In the QA worktree: ALWAYS `. scripts/qa/infra/env.sh` first, NEVER prefix your own
  `NODE_OPTIONS` (the guard lives there), run everything through `scripts/qa/infra/qa.sh`.
- Do not mention Sift Q (unreachable; owner asked to stop raising it).
- Fonts under `lib/fonts/pp/` and `lib/fonts/sloop/` are personal-use only: must not ship until
  licensed. The removed CC BY 4.0 phone-model attribution must exist somewhere reachable before
  production.

## 2. What landed (on `v2/catchup`, pushed, verified by an independent agent each)
- Landing: all design rulings (hero, ribbon water depth + light, testimonials, phone logo,
  interludes with the owner's GIFs: editing = the old still, flame = auto warmup + posting), speed
  stages 1 to 3 (pre-sized tiles, warm-ahead, grid WebGL deferred, helix teardown guard).
- Typeform (pricing): credit-aware Pro vs Max model, Facebook as 4th platform, no defaults, cards
  as their own step, Monthly/Yearly toggle that travels to /register and /pricing, credits (i)
  list, story pass (figures not chips, recommended card never shows a cross, boosted diagram only
  when asked for), round 3 (duplicate volume question deleted = the owner's "10 vs 5" bug, one
  boosted question, deals story, Pro/Max split by deals cap + boosted slots + credits + uplift,
  every "why Max" line true, edit coverage drawn). NOT DONE: `wip/typeform-ideation` (section 4).
- Onboarding roadmap rebuilt: sequential, video gated on the server (can't watch ahead), eight
  steps (discord, campaign, accounts, inspiration, editing PRO/MAX, credits metered plans, finances,
  publish), MANUAL mode (check-off) for pre-existing accounts, SYSTEM for new; the owner's seven
  videos attached locally (`scripts/attach-onboarding-videos.mts`, uploaded to the media bucket
  under the platform course); admin adopt-course + video-required toggle; Discord panel inside the
  Discord row (ca1639cb0). NOT DONE: `wip/roadmap-course-page` (section 4).
- Deal wizard Step 1: Lite creators no longer see credit copy (the "No credits, ever" chip was
  already there; my earlier claim that the wizard said nothing was wrong).
- Boosted cost chips credits-only. Login limiter dev override. Ripple agent works locally
  (`OPENAI_BASE_URL`, `OPENAI_CHAT_MODEL=openai.gpt-oss-120b`; ask worker:
  `npx tsx --env-file=.env.local scripts/qa-demo-ask-worker.ts`; scrape worker:
  `WORKER_ROLES=scrape TREND_INGEST_ENABLED=false npx tsx --env-file=.env.local worker/start.ts`).
- Docs: `CLAUDE.md` (82 lines, the method), `docs/METHOD.md`, `docs/QA-FIX-DOSSIER.md`.

## 3. The QA campaign (branch `v2/qa`, worktree `.claude/worktrees/v2-qa`, pushed)
- Environment: five Gate 0 rounds sealed it (socket-layer egress deny, child allow-list,
  Playwright railed at module and CLI level, :3000 a denied destination, docker scoped to
  `ripple-qa-*`, QA databases on their own container, per-lane Redis containers, vitest refuses an
  unsealed shell, `vitest.qa.config.ts` for the hunters' red tests). Ceilings (deliberate-only
  escapes) are listed in `docs/QA-ENV.md` section 14/15. How to run a lane: `docs/QA-ENV.md`
  section 16. A lane = `QA_LANE=<name> QA_PORT=31xx QA_STUB_PORT=41xx [QA_WORKER=1 WORKER_ROLES=..] scripts/qa/infra/up.sh`;
  `down.sh <lane> --containers`. Stubs on the lane's stub port: `/qa/knobs`, `/qa/recorded`,
  `/qa/reset`, `/qa/staff/fill`. Reconciler: `scripts/qa/infra/qa.sh tsx scripts/qa/seed/reconcile.mts`.
- Hunt status: 5 of 12 streams DONE and verified (boosted-rail, boosted-writeback, editing-intake,
  editing-assignment, editing-delivery-and-money-out): 49 confirmed findings (7 BLOCKER, 25
  SERIOUS, 17 MINOR), 0 refuted. Records: `scratchpad/qa-triage-wave1.json`, ledgers under
  `scratchpad/qa-ledger/`, failing tests under `__tests__/qa/<stream>/` on `v2/qa`.
  7 streams NOT DONE: credits-plans-billing, tenancy-and-security (the owner wants Fable on these
  two, Opus on the rest), publishing, workers-crons, discord-notifications, onboarding, journey.
  Two hunters left partial untracked tests in the QA worktree (`__tests__/qa/publishing/`,
  `__tests__/qa/workers-crons/`): read them, keep what is useful.
  To run the remaining hunt: `Workflow({scriptPath: "<scratchpad>/v2-hunt.js", args: {only: [..7 streams..], fableStreams: [...]}})`
  (scratchpad = `/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/56ee4dfb-0d9f-4525-a850-67629ae463f7/scratchpad`;
  copy the scripts you need out of it, it is session-scoped). Note: the workflow's cache replay is
  order-dependent with the slot pool, so never resume a partial run; launch fresh with `only`.
- Verification without Fable: `node <scratchpad>/xverify/run.mjs <triage.json> <stream> grok`
  (Grok 4.6, read-only, in the QA worktree). Copy `xverify/` out of the scratchpad too.
- Checklists and maps (the hunters' inputs): `scratchpad/qa-checklists/*.md` (incl. `registers.md`
  = by-design rulings, known defects, severity rubric), `scratchpad/qa-maps/*.md`,
  `scratchpad/v2-qa-methodology.md`.

## 4. Paused work, exactly where it stopped
- `wip/roadmap-course-page` (branch from v2/catchup, NOT compilable): the Opus lane was mid-refactor
  (`video` -> `videos[]` on the step, routes moved; card, harness, two tests, the course page at
  `app/roadmap/course`, the attach mapping campaign -> [accounts-connect-to-deals,
  campaign-boosted-vs-normal], accounts -> none, still to do). Brief: `scratchpad/roadmap-course-page.js`.
  Owner rulings it implements: Discord row carries a button in every state (Connect / Join /
  Reconnect + Open your Discord channel); NO automatic done in MANUAL mode (revert ca1639cb0's
  rule: "dont mark it as done on the max account I need to reconnect to the discord"); the
  Onboarding nav item ALWAYS shows for creators (Sidebar hides it when put away; owner: "wheres
  onboarding in the nav bar"); steps carry an ordered list of videos; clicking a video opens the
  "How to use Ripple" course page. Resume: `git switch wip/roadmap-course-page`, finish the
  consumers until tsc is clean, then the rest of the brief, verify with captures, merge into
  v2/catchup by a normal merge commit.
- `wip/typeform-ideation`: one file. Brief: `scratchpad/typeform-ideation.js`. Owner numbers:
  find-ideas time Pro halves (10 -> 5 min), Max quarters (10 -> 2.5 min) =>
  `IDEATION_COVERED_SHARE` pro 0.5, max 0.75 in `lib/landing/earnings-flow.ts`; credits = included
  only; label the dashed "ask" line on the edit bar.

## 5. The fixes (the main job now)
Follow `docs/QA-FIX-DOSSIER.md`: nine clusters, fix order C7, C2, C1 (blockers), then C4, C3,
then C5, C6, then C8, C9. One lane per cluster, disjoint paths, on `v2/qa`, in a sealed lane.
A fix is done when the hunter's test under `__tests__/qa/<stream>/` is green, a regression test
lives beside the code, the scoped main-suite files are green, the reconciler is green after money
scenarios, Grok's cross-check says closed, and the commit is by explicit filename. Then: re-hunt the
four delicate streams, ONE full `npx vitest run` from a sealed shell holding
`/private/tmp/ripple-fullsuite.lock`, golden-path Playwright suites, launch report with a rollback
line per delicate flow, merge `v2/qa` into `v2/catchup` when the owner is not recording (decide
whether the tree-keyed QA rails in next.config.ts / vitest.setup.ts / playwright.config.ts ride
along; they are inert outside the QA worktree).
Owner rulings that bound the fixes (2026-09-05): never-posted boosted posts unfreeze once the slot
passes with no staff answer, reschedule allowed to any time >= now + 3 h; ONE result link per sheet
row marks every platform posted (by design; boosted-writeback-03 closed); creator un-boost stays
admin-only; no FREE plan exists (the seed must not mint one; the credits stream records what the
23 production FREE rows become at launch); both editing rails coexist; boosted views are
YouTube-only until the owner attaches IG/FB scrapers.

## 6. Open questions for the owner (ask once, then decide)
- None blocking. Recorded reminders for go-live: attach the IG/FB scrapers to boosted (owner);
  the "Ripple V2 is now live... contact support in your private Discord channel" banner with a
  Discord link; font licences; CC BY attribution surface; an empty duplicate "Ripple onboarding"
  course in the LOCAL database to delete when the owner allows; the sidebar trial widget on a
  trial account reads "30 days left of 7 days" and "0 credits in your trial" (filed to the
  credits checklist, unproven on a real LITE account).

## 7. Memory and state files
- Memory dir: `~/.claude/projects/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/memory/`
  (index `MEMORY.md`; most recent: `boosted-unfreeze-and-typeform-rulings.md`,
  `boosted-scrapers-attach-reminder.md`, `v2-launch-announcement-banner.md`).
- `.claude/handoff-session-state.md` in the owner's worktree: the turn-by-turn log of the last two
  days; gitignored, keep appending to it.
- `scratchpad/morning-brief.md`: what was found and done overnight, in the owner's words.
