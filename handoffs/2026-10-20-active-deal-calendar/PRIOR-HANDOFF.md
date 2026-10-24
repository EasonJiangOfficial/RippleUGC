# Active deal daily target count — October 20, 2026

State: active. Owner asks to fix Auto Poster's Earnings Calendar nudge, shown as "Post 54 more today", to count only active deals' daily video targets. Prior transcription/LUT work is complete and unrelated repository backlog stays paused.

Owner: primary coordinates; calendar_target_fix owns scoped source/test edits in /Users/easonjiangabc/.codex/worktrees/active-deal-calendar-targets/RippleUGC. Branch codex/active-deal-calendar-targets, pinned base 852ef695175a39a7f17464a9d41d8c80cf47463d (origin/main fetched at start). Worker requested GPT-6 Sol/low, returned metadata does not expose actual runtime settings. No other agent may edit or stage candidate files.

Evidence at triage: current finances query selects all user campaigns, with no isMaster field/filter; target payload maps them all after org-root/tenant scoping. Canonical active creator deal list excludes master templates and archived rows. Per-day loss code already handles paused daily targets and archive/creation dates. Hypothesis: administrative template targets can enter creator target totals. Need RED reproduction and narrow shared fix, preserving historical earnings, legitimate own/replica deals and org impersonation.

QA: worktree-specific CodeGraph call reported unindexed; do not call again or index automatically. Isolated npm ci completed exit 0; sealed .env.qa copied from the existing QA checkout, no production credentials/.env.local. Use qa.sh guard for execution and the mandatory existing pre-push gate for delivery. No gate/test/server is running yet.

Next: worker establishes failing regression and focused green fix; primary independent review, screenshot proof at desktop/mobile, full mandatory gate, commit/push/PR, hosted checks, normal permitted merge and exact deployment verification. No production data writes, migration or changes to paused work.


Candidate checkpoint: worker completed two-file fix. Finances selects isMaster and excludes administrative templates from dealTargets only; all campaigns remain available for money/history and existing tenant scoping. Regression uses own 2/day + replica 1/day + template 51/day, archived 4/day and paused 0/day: legitimate active total is 3, formerly 54. Template historical $10 earnings remain unchanged. Worker reports RED exit 1, focused GREEN 4 files/90 tests, sealed TypeScript exit 0. Final test-fixture-only tweak followed that TSC; final mandatory gate remains owed. Actual production account's exact 54 composition was not read.

Visual proof: /tmp/ripple-calendar-targets-20261020/desktop.png and mobile.png were opened and inspected at 1440 and 390. Existing live-container harness reads two active fixture targets and shows "Post 2 more today"; document overflow false. These captures prove rendering, while API regression proves template exclusion. Local QA lane calendar_targets used :3127/:4127; no worker started, isolated QA DB migrated successfully. App server exact owned next process 49310 was stopped after captures. Its generated next-env.d.ts change was restored; transient capture script moved to /tmp and removed from candidate. Root owner's :3000 and dirty design checkout were untouched.

Review: calendar_target_review requested GPT-6 Sol/medium; actual runtime metadata unavailable. Read-only diff review active; no overlapping file edits. Candidate and scoped requirements are frozen while review runs.


Independent review approved the two-file diff, no blocking finding. Reviewer ran sealed route + missed-earnings suites: 2 files, 89 tests, exit 0. Existing unit tests cover archive/creation/paused windows and per-deal shortfall; the new route test proves target payload exclusion and money retention. Review limitation: no signed-in production read of the reported account's exact 54; visual fixture uses two active deals.

Worker proof commands (no log files saved, exit/summaries retained in agent tool results): RED `scripts/qa/infra/qa.sh vitest app/api/finances/__tests__/route.test.ts -t 'keeps administrative master targets'`: exit 1, 1 failed/64 skipped. GREEN `scripts/qa/infra/qa.sh vitest app/api/finances/__tests__/route.test.ts app/api/finances/__tests__/impersonation-scope.test.ts lib/finances/__tests__/earnings-calendar.test.ts components/finances/__tests__/EarningsCalendar.money-lost.test.tsx`: exit 0, 4 files/90 tests, final run after final fixture tweak. TSC `scripts/qa/infra/qa.sh tsc --noEmit`: exit 0 before fixture tweak.

Mandatory final gate active: fresh origin/main fetched and forward merge says Already up to date at pinned base; `node scripts/pre-push-ripple.mjs` with full output saved to /tmp/ripple-calendar-targets-full-gate-20261020.log. Receipt/result still pending. No paid external model or production data action.


Gate proof: mandatory scripts/pre-push-ripple.mjs finished exit 0. Sealed TypeScript passed; full Vitest 3546 files passed / 9 skipped, 48020 tests passed / 41 skipped. Receipt inputsHash b0fe9c9e2e3d81773b1a457c403cc51d8fae986f87c6365bbe66737d36f49528, argv qa.sh vitest, exitCode 0. Full log /tmp/ripple-calendar-targets-full-gate-20261020.log. Reviewed two source/test files committed as 739e04ec1; normal push with intact hook active, log /tmp/ripple-calendar-targets-push-20261020.log.

Read-only production UI baseline: existing Aside authenticated owner session showed the exact reported Auto Poster calendar "Post 54 more today or lose $1,805.60" and the screenshot's figures. This proves reproduction, not the exact source-row composition. The user switched tabs during a later active-deal-list read, so no further native UI actions were taken. No plan/target/data edits or publishing actions were performed in the app.


Delivery checkpoint: exact reviewed files committed 739e04ec18645a5e37c1c2a0c8c3033e9d5a8d77 and normal push exited 0 with repository hook intact. PR1828 https://github.com/EasonJiangOfficial/RippleUGC/pull/1828 opened and attached to this task. Vercel preview and CodeRabbit pending, Preview Comments passed. No merge or production fix claimed yet. Check watcher active, log /tmp/ripple-calendar-targets-pr-checks-20261020.log. Next: wait for hosted checks, verify main unchanged, normal squash merge, verify tested tree and exact production alias.


Merge checkpoint: all hosted checks passed (Vercel preview, CodeRabbit, Preview Comments); main was refetched and unchanged at pinned base. PR1828 squash-merged as 94a6b673c5c116bc180031620482901eb9b1918c at 2026-10-20 08:17:24 UTC. gh merge returned exit 1 only during post-merge local branch cleanup because candidate was detached first; independent gh pr view confirms MERGED, merge commit and mergedAt. No merge retry or force action. Candidate remains detached at tested feature commit and untracked task notes are preserved. Production rollout is still pending verification.
