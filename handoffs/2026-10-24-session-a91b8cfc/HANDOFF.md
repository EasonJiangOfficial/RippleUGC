# Handoff — RippleUGC session a91b8cfc (2026-10-23 → 24 UTC)

Owner rules for this work: no secrets in chat or files; production data only through PR migrations; never `gh pr merge --auto`; never SKIP_TEST_GATE; forward-merge origin/main before every push; one full suite at a time (the pre-push gate runs it); commit by explicit filename with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; minimal UI, no helper sentences, "UGC deal" never "campaign".
Scratch dir (PR bodies, specs, logs, sealed QA env copy): `/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/a91b8cfc-5f2f-4d61-a2fa-6de9ff991e50/scratchpad/` (= `$S` below; lost on reboot).

## 1. Current task + state

**Merged + deployed today (squash on main):**
| PR | What | Verified |
|---|---|---|
| #1850 | Planner: drag rows inside their section; new row stays visible under Show less | gate 47,527/0; Vercel Ready. UI behind login, not seen live |
| #1851 | Joining a community skips the UGC deal cap; "Free" never shown ("Your trial has ended. Choose Lite, Pro or Max to add UGC deals.") | gate 47,535/0; Vercel Ready |
| #1852 | Typeform (EarningsFlow) unmounted everywhere; "Log out" on /pricing/decide in every state | gate 47,541/0; live landing checked in browser (cards shown, no questionnaire). Decide page needs an expired-trial login — owner to test |
| #1853 | Attaching a reference video updates caption/script in the open slideout (never overwrites unsaved typing) | gate 47,556/0; Vercel Ready |
| #1854 | One connect attaches one channel (fix #1849 regression in `lib/providers/pfm-reconcile.ts`; ambiguous → attach none + toast); IG/TikTok too | gate 47,571/0; Vercel Ready; Railway SP SUCCESS 7ffa541e8. Prod had 0 over-attached deals (no repair) |
| #1855 | Cover picker: worker downloads source then runs ffmpeg (static ffmpeg segfaulted on any hostname); failed jobs re-queue ≤3×; one-line no-frames state | gate 47,587/0; Vercel Ready; SP SUCCESS 33b3e7517; worker log "[filmstrip] Ready". No completed render seen yet (needs someone to open a picker) |
| #1856 | Landing: removed "VAs and schedulers vs Ripple" section | gate 47,586/0 |
| #1857 | Logs never carry presigned S3 URLs / AWS key ids / proxy passwords (`lib/log-redact.ts`, `lib/exec-file.ts`, guard test) | gate 47,617/0 (merge cf0307185) |
Earlier in this session (also live): #1844–#1848, #1551, #1552 (see memory files).

**Config switched on:** `YOUTUBE_DIRECT_ROLLOUT=quota` on Vercel production (type Config) and Railway stellar-courtesy Scheduler-Poster. Owner chose "B" (on now, before Google verification). Pre-check: Google accepted Ripple's client + `https://www.rippleugc.com/api/oauth/youtube/callback` (302 to sign-in). Production had 0 YOUTUBE_DIRECT rows before; first live direct connect not yet observed.

**In flight:**
1. **Approval link = option A** — PR #1858 LIVE (squash 98edf6ce7). Pre-push gate green: 47,669 passed, 0 failed. Vercel deploy dpl_62D46P9maL6E8ZuycoVjN6gaoGkn Ready. Migration `20261023120000_user_require_approval_by_default` applied (read-only check). The UI is behind login and was not seen live. Owner words + decision: `memory/inflight-2026-10-23-review-link-default.md`. PR body ready: `$S/pr-approval-link-body.md`. Adds migration `20261023120000_user_require_approval_by_default`.
2. **Creator page redesign + post feedback + daily target calendar** — BUILD COMPLETE, branch `feat/coach-post-feedback` at head **6d1311434**, worktree `RippleUGC-wt-coach-feedback`. It is 9 commits behind main, and the gate has not run yet.
   - wf_b4a8136e-04e covered integration, U3 (videos card + slideout), U7 (calendar), U5 (both twins + harness `app/review/harness/creator-detail-coach`, 49 captures) and a 3-lens verify. 15 findings survived; all were repaired.
   - The confirm pass left 7 minor partial fixes:
     - feedback is keyed per row when copies only share a clipKey;
     - 'videos in 7d' does not call `listDoneVideos`;
     - in View-as at 1200px the first tile sits at 333px, over the 300px target, because of the 44px banner;
     - the phone identity block is 297px against the ~232px target;
     - keying on matchVersion resets the calendar month;
     - the notes fade is not recomputed when its box resizes;
     - the slideout GET decrypts the bot token.
   - Brand twin points the owner may object to: two cards titled "Videos" (new card + matching library), and "Total Paid" is gone with the stat strip. Binding spec: `$S/creator-page-requirements.md` (owner words verbatim, layout, API contracts A–E). Adds migration `20261023150000_post_feedback`.
3. **Credits / Lite / pricing** — branch `feat/remove-credits`, worktree `RippleUGC-wt-remove-credits`. BUILD COMPLETE at head **57586e086**. Earlier work: integration plus 14 review fixes (wf_9277be00-a37). Pricing delta: wf_34c54dec-a29. Its 13 review findings got 10 fixes and 3 rejections with reasons, including M1: the legacy flag only applies while the user stays on the OLD Lite price ids (`lib/stripe/lite-legacy.ts`). Scoped run: 368 files, 6,254 tests passed. NOT yet forward-merged with main #1853–#1858. Scope: Lite $29/mo, $288/yr, 1 UGC deal, 5 posts/day; Pro 20 posts/day; the 22 existing Lite subscribers keep old limits (3 deals/40 posts) via a User flag + migration; `STRIPE_PRICE_LEGACY_LITE_MONTHLY/YEARLY` map the old ids to LITE; credit packs stay for Pro/Max only; no credits on any plan. Requirements: `$S/credits-requirements.md` (the delta in the workflow prompt wins on Lite numbers).

## 2. Next steps (in order)
1. Approval link #1858 is done and live. Gate tip for the next pushes: a docker error means OrbStack is down. Run `orb start`, then `docker start ripple-qa-boundary-20260913 ripple-qa-db ripple-qa-minio ripple-qa-redis`.
2. Creator page (head 6d1311434). Steps:
   - Optional: fix the 7 confirm leftovers listed in §1.2. The full result is in the workflow journal `~/.claude/projects/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/a91b8cfc-5f2f-4d61-a2fa-6de9ff991e50/subagents/workflows/wf_b4a8136e-04e/journal.jsonl`.
   - The shared QA DB `ripplev2_qa` is behind on migrations (missing `emailOnDailyTarget`), so e2e global setup fails there. A lane DB `ripplev2_qa_coachfb` exists.
   - Then forward-merge origin/main (expect conflicts in `prisma/__tests__/deploy-runbook-migration-drift.test.ts` + `docs/V2-DEPLOY-RUNBOOK.md` §1 migration counts — list every migration dir), `prisma generate`, copy `$S/.env.qa.keep` to the worktree as `.env.qa`, `git push`, PR, Vercel, merge. Live check: `/community/creators/<id>` for Francis Cedro (no Discord channel mapped → NO_CHANNEL path).
3. Credits (head 57586e086).
   - **Migration order:** the branch's 3 migrations (`20261023100000_monthly_edit_limits`, `20261023110000_plan_credits_expiry`, `20261023120000_lite_legacy_limits`) sort BEFORE main's already-applied `20261023120000_user_require_approval_by_default` (from #1858). `prisma migrate deploy` applies in directory-name order, so rename them to sort after it, keeping their relative order. Example names: `20261024000100_*`, `20261024000200_*`, `20261024000300_*`. Then update every test and runbook line that names them (`prisma/__tests__/deploy-runbook-migration-drift.test.ts`, the plan-credits-expiry and lite-legacy migration tests, `docs/V2-DEPLOY-RUNBOOK.md` §0/§1/§4).
   - **Before merging:** (a) create live Stripe prices "Ripple Lite" $29/month and $288/year; (b) on Vercel production (and any Railway service that reads them) set `STRIPE_PRICE_LEGACY_LITE_MONTHLY/YEARLY` = the CURRENT `STRIPE_LITE_PRICE_MONTHLY/YEARLY` values, then repoint `STRIPE_LITE_PRICE_*` to the new prices — values-blind (never print). Then forward-merge main (KEEP #1852's Log out and no-typeform; #1856 removed CompetitorCompare from `app/LandingClient.tsx`), drift-test/runbook counts, gate, PR, Vercel, merge. Migrations apply on the Vercel build: monthly edit limits, plan credits EXPIRY (zeroes free balances; owner approved), legacy-Lite flag. Live check landing/pricing/decide: 3 cards Lite $29 / Pro / Max, no credits lines.
4. Owner-facing live checks to request: cover picker on video `ihve3kwn41nac1sm6wnu67zo` (then grep Railway SP logs for `[filmstrip] Job ... completed`); trial-ended page Log out; one YouTube connect from a deal page (first YOUTUBE_DIRECT row; watch SP logs).
5. Clean up merged worktrees after each merge (`git worktree remove`); disk hit 537 MiB free once today and crashed a gate.

## 3. Open concerns / blockers
- **Railway key rotation (owner: "rotate all keys on all projects for railway")** — PARTLY DONE. stellar-courtesy Redis was rotated on 2026-10-24: old password refused, workers and site healthy. Details and what's left are in `handoffs/2026-10-23-railway-key-rotation/HANDOFF.md`; runbook in `$S/rotation-runbook.md`. With the owner's 8 allow rules, allow-listed commands now pass; others (e.g. `railway variable delete`) are still refused in Auto mode. Next waves: china-dragon Redis, AWS key, ENCRYPTION_KEY, then the DB password + NEXTAUTH_SECRET window (about 5 min of downtime and every user is signed out once), vendor keys (owner).
- **Google verification (owner owes):** on the consent screen add `youtube.readonly`; delete the 6 unused scopes (`drive.file`, `drive.install`, `docs`, `drive`, `drive.metadata.readonly`, `drive.activity`); keep `youtube.upload` + `drive.readonly`; paste the two justification texts given in chat; record the demo video. Until verified, direct YouTube connects show Google's "unverified app" warning (and an unverified-app user cap — believed ~100, unconfirmed).
- **Stripe price creation** (step 3) may be refused by the classifier; if so, give the owner the exact dashboard clicks.
- **Follow-ups not started:** Swello schedule body stores a presigned `video_url` in a DB column (store path, sign at dispatch); brand (non-community) program joins still run the deal cap although replicas never count; cover picker pending-state copy has 2 helper sentences; `TSC-ERRORS.txt` is stale; Lite yearly price $288 was my default (owner may change).
- **Credits branch review leftovers (accepted, owner may revisit):**
  - A flagged legacy Lite user is any LITE user with a subscription id. That includes comp sentinels such as 'admin-override'; check those rows before deploy.
  - The plan cards show the new Lite limits to everyone; only /billing shows a legacy user their own limits.
  - /pricing's Lite card still lists "Auto-feedback via Discord & Slack" and "Creator portfolio website", which may be switched off.
  - `PlanEarningsBadge` has no importers but still ships.
  - Also update the Stripe Customer Portal plan list (runbook §4 step 6).
- **Shared git stash:** an agent's failed `git stash push` popped another session's stash ("doors-only", fix/boosted-plan-lapse-rule) into the credits worktree. It was reverted there and the stash list is unchanged. Never use `git stash` in shared-repo worktrees.
- **UGM items** belong in a UGM session (CONTRACT_GENERATOR_SECRET, UGM Discord bot). Telling users about the Railway leak is the owner's legal/comms call.

## 4. Key paths
- Planner: `components/posts/PostPlannerTable.tsx`, `lib/planner/sort-order.ts`, `components/posts/deal-group-dnd.tsx`
- YouTube: `lib/providers/pfm-reconcile.ts`, `app/api/accounts/sync-from-pfm/route.ts`, `lib/providers/youtube-rollout.ts`
- Cover: `lib/posts/filmstrip.ts`, `worker/filmstrip.ts`, `app/api/videos/[id]/filmstrip/route.ts`, `components/posts/VideoCoverPicker.tsx`
- Logs: `lib/log-redact.ts`, `lib/exec-file.ts`, `__tests__/log-redact-guard.test.ts`
- Approval: `lib/review-link/gate.ts`, `lib/review-link/auto-mint.ts`, `lib/review-link/approval-toggle.ts`
- Pricing: `lib/plan-features.ts`, `lib/pricing-display.ts`, `lib/stripe.ts` (`planForPriceId`), `app/pricing/decide/page.tsx`, `app/LandingClient.tsx`
- Creator page: `app/community/creators/[id]/page.tsx`, `app/brand/creators/[id]/page.tsx`, `components/org/Creator*.tsx`, `lib/org/post-feedback.ts`, `lib/org/daily-target-calendar.ts`
- Memory (load-bearing notes): `~/.claude/projects/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/memory/` — `remove-credits-2026-10-23.md`, `inflight-2026-10-23-coach-post-feedback.md`, `inflight-2026-10-23-review-link-default.md`, `inflight-2026-10-23-bugs-youtube-cover.md`, `youtube-quota-is-pfm-shared.md`, `inflight-2026-10-23-decide-logout.md`

## 5. Git + gate state
- Main checkout `RippleUGC` is on `design/v2-visual-language` (NOT main) with others' uncommitted files (` M HANDOFF.md`, `?? .codex/`, `?? .github/hooks/`, `?? components/posts/composer/__tests__/batch-post-settings.test.ts`, `?? handoffs/`). Do not work there; use the worktrees above.
- `test-gate status` on the main checkout: `stale`. Every branch above is gated at push time by `.git/hooks/pre-push` (tsc + full suite; needs `.env.qa` from `$S/.env.qa.keep` + the 4 ripple-qa containers).
- origin/main at handoff: cf0307185 (#1857).
