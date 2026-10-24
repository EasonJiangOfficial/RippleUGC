# Combined handoff — RippleUGC, 2026-10-24 (supersedes the a91b8cfc session file as the entry point)

Owner, 2026-10-24: "handle this too after and the other work too" + "make a new handoff with the work left and the handoff im giving you".
Work order: A, then B, then C, then D.
**2026-10-24 ~19:25Z the owner said "pause all work" + "except for rotating railway stuff".** B, C and D are PAUSED. Only A (Railway rotation) continues.
Sources, still valid for detail:
- `handoffs/2026-10-24-session-a91b8cfc/HANDOFF.md` (A–C detail)
- `handoffs/2026-10-23-railway-key-rotation/HANDOFF.md` (A)
- `handoffs/2026-10-24-inspiration-final/HANDOFF.md` (D, the full receipt chain)

Standing rules:
- Secrets: never put a secret in chat, argv, logs or files. Work values-blind: file to stdin, compare by hash.
- Production data changes only through PR migrations. D is the one owner-approved exception path, see D0.
- Merging:
  - never `gh pr merge --auto`;
  - never `SKIP_TEST_GATE`;
  - forward-merge origin/main before every push;
  - one full suite at a time (the pre-push gate runs it).
- Commits: by explicit filename, ending `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- UI: minimal, no helper sentences; "UGC deal" never "campaign".
- Git: never `git stash` in shared worktrees.

Scratch dir: `$S` = `/private/tmp/claude-501/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/a91b8cfc-5f2f-4d61-a2fa-6de9ff991e50/scratchpad/`. It holds the runbook, PR bodies, specs and `.env.qa.keep`. It is lost on reboot.

## Live today (done; detail in the a91b8cfc file)
- **Merged:** #1850 planner reorder · #1851 community join skips deal cap, no "Free" · #1852 typeform removed, Log out on decide · #1853 caption refresh · #1854 one YouTube/IG/TikTok channel per connect · #1855 cover picker frames · #1856 landing compare removed · #1857 log redaction · #1858 review link only with approval on, plus the approval default in Settings.
- **Config:** `YOUTUBE_DIRECT_ROLLOUT=quota` on Vercel prod + Railway Scheduler-Poster.
- **Rotated:** the stellar-courtesy Redis password, 2026-10-24 ~19:05Z. Old password refused; workers and site healthy.
- **Another session:** #1859 (Higgsfield/deal-account-sets enable, 47c0e1516) is live.
- **Not seen live:** UI behind login was not checked. The owner should test the cover picker, the trial-ended Log out, a YouTube connect from a deal, and the UGM join.

## A. Railway key rotation (owner: "rotate all keys on all projects for railway")
- **What works:** the session is still in Auto mode with the owner's 8 allow rules in `~/.claude/settings.json`:
  - `redis-cli`, `railway variable set`, `railway redeploy`
  - `npx vercel env update`, `npx vercel env add`, `npx vercel redeploy`
  - `aws iam`, `resend api-keys`
  Allow-listed commands run. Anything else, e.g. `railway variable delete`, is refused.
- **Next, in order** (runbook `$S/rotation-runbook.md` §4–§9; always stage, then redeploy, then verify by hash and logs, then revoke the old value):
  1. ~~china-dragon-data Redis~~ DONE 2026-10-24 ~19:40Z (site 200, old password refused).
  2. **AWS IAM user `auto-ugc` — KEY ROTATED 2026-10-24 ~19:20Z, one step left.**
     - **Done:**
       - Deleted the idle key ...7QFK (last used 2026-04-02).
       - Created key ...RSPK and smoke-tested `head-bucket` OK.
       - Staged it on SP, IS and Vercel production (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, Secret rows). Both workers hash-verified SAME.
       - Redeployed SP + IS (SUCCESS 19:17Z) and Vercel prod (dpl aiHLrBcPGdxbpVm6j7dqydUDVQ4x, aliased).
       - 0 S3 auth errors in the worker logs after the redeploy.
     - **Left:** the old key ...HOYK is still Active. AWS last-used lags up to 4 h, so wait until `aws iam get-access-key-last-used` shows HOYK not moving for at least 4 h. Then run `aws iam update-access-key --user-name auto-ugc --access-key-id <HOYK id> --status Inactive`, and delete it after 24 h with no errors. Presigned URLs signed by HOYK die at deactivation.
     - **Not done:** the scoped-policy hardening below, and swapping the local .env files.
     - **Note for D:** every Vercel redeploy here created a new production deployment UID. The latest is AzVVfFuRFc5hZ87ZYRS9NbaSiuDA, at the same commit as #1859 (47c0e1516). D's receipts must pin the current final UID.
     - Original hardening plan, still open: create a scoped policy `ripple-app-s3` (bucket `auto-ugc-761095311734-us-east-1-an`; List/Get/Put/Delete/multipart), attach it, detach AmazonS3FullAccess, and smoke-test Put, Get, presign and Delete at once. Roll back by re-attaching.
     - Delete the idle key#1 and create key#3 into a 0600 file.
     - Set it on SP, IS and Vercel prod, then redeploy.
     - Deactivate key#2 once its last-used stops moving; delete it after 24 h.
  3. **ENCRYPTION_KEY — steps A–C DONE ~19:55Z.**
     - Done: new key live everywhere; 807 values re-encrypted; verifyFailed 0.
     - LEFT: D, a `--verify-only` run at least 1 h later; then E, removing the OLD key from `ENCRYPTION_KEY_PREVIOUS`. The exact commands are in the rotation handoff.
  4. **One off-peak window with merges frozen:** DB password (needs a Supabase PAT in `~/.ripple-rotate.env`) + NEXTAUTH_SECRET. About 5 min of downtime, and every user is signed out once. Then the Supabase new key and legacy keys off.
  5. **Vendor keys:** the owner clicks each dashboard, using the click list in the rotation handoff (PayPal, Wise, PFM, Google secret + API key, Discord, TikTok, Swello, OpenAI, Groq, RapidAPI, Sapient, Resend). Then I set, verify and tell the owner which old key to delete.
- **Owner owes:**
  - delete the stray `POST_FOR_ME_API_KEY` on the Railway Redis service (dashboard);
  - the Supabase PAT;
  - the vendor key clicks.
- Local `.env.local` files still hold the OLD Redis URL, so local dev no longer reaches prod Redis. That is intentional; swap them only if the owner asks.

## B. Credits / Lite / pricing — PAUSED. Branch `feat/remove-credits` @ **7af74a48a** (worktree `RippleUGC-wt-remove-credits`)
- **Prep done (wf_eb36395b-8f3):**
  - Migrations renamed to `20261024000100_monthly_edit_limits`, `20261024000200_plan_credits_expiry`, `20261024000300_lite_legacy_limits`.
  - Main #1853–#1859 merged.
  - tsc 0; 426 scoped files / 6,241 tests pass.
  - NOT pushed. Steps 1–2 below are DONE.
- **Still open:**
  - Stripe step 3.
  - The 6 DB-backed QA tests (they need OrbStack + a disposable QA DB).
  - Gate, PR, merge.
- The renamed migrations sort after main's `20261023180000_enable_deal_account_sets`. The inspiration handoff says that migration is already applied; confirm in `_prisma_migrations` before deploy.
- **Built + reviewed:**
  - Lite $29/mo or $288/yr, 1 UGC deal, 5 posts/day; Pro 20 posts/day.
  - No plan credits. Packs only for Pro/Max over-limit edits; monthly included edits 7/11, editable in Admin.
  - The 22 current Lite subscribers keep 3 deals/40 posts while on the old prices (`User.liteLegacyLimits`, `lib/stripe/lite-legacy.ts`).
  - Old free balances expire via migration.
- **To ship:**
  1. Rename its 3 migrations to sort AFTER main's applied `20261023120000_user_require_approval_by_default`, e.g. `20261024000100_monthly_edit_limits`, `…0200_plan_credits_expiry`, `…0300_lite_legacy_limits`. Fix every test and runbook line naming them.
  2. Forward-merge origin/main (#1853–#1859). Keep #1852's Log out and #1856's removal; list every migration dir in the drift test and runbook.
  3. Stripe:
     - create live prices Lite $29/mo and $288/yr;
     - set `STRIPE_PRICE_LEGACY_LITE_MONTHLY/YEARLY` = the current `STRIPE_LITE_PRICE_*` values (Vercel prod + Railway housekeeping);
     - repoint `STRIPE_LITE_PRICE_*` to the new prices;
     - update the Customer Portal plan list.
     If the classifier refuses any of this, give the owner the dashboard clicks.
  4. Before deploy, check the legacy-flag predicate does not catch comp sentinels ('admin-override', 'dual-account-max').
  5. Gate, PR, Vercel, merge. Then check landing, /pricing and /pricing/decide live, and the migrations applied.

## C. Creator page redesign + post feedback + target calendar — PAUSED. Branch `feat/coach-post-feedback` @ **e66c266ed** (worktree `RippleUGC-wt-coach-feedback`)
- **Prep done:** main #1850–#1859 merged (drift test 205 dirs), tsc 0, 161 scoped files / 2,618 tests pass. NOT pushed.
- **Left:** gate, PR, merge.
- **Built + reviewed on both twins:**
  - videos first, in one sortable list;
  - post slideout with metrics and feedback; feedback goes to the creator's mapped Discord channel + in-app notification, never a shared-channel fallback;
  - daily target calendar;
  - compact identity block;
  - notes side by side.
  Spec: `$S/creator-page-requirements.md`.
- **To ship:**
  - Optionally fix the 7 minor leftovers (list in the a91b8cfc file §1.2).
  - Forward-merge main (9+ behind; migration `20261023150000_post_feedback` drift counts), gate, PR, merge.
  - Live check: `/community/creators/<Francis Cedro>`. He has no Discord channel mapped, so feedback should show NO_CHANNEL.
- **Owner may object:** the brand twin has two cards titled "Videos"; "Total Paid" left with the stat strip.

## D. PAUSED — Higgsfield final consolidation + final inspiration audit (from `handoffs/2026-10-24-inspiration-final/HANDOFF.md`; read it in full first)
- **D0 — decision needed before any write.** The move runs a reviewed guarded writer (`higgs-consolidate.ts`, SHA 85f64eff…) directly against production with a private `production.env`. That is NOT a PR migration, against the standing rule. Ask the owner one yes/no: run the reviewed writer as that session planned? If no, convert it to a reviewed one-off migration in a PR.
- **State:**
  - Owner decisions done: niches, 57 masters, logos, Launchpoint/Everygen merges (do NOT reapply), daily targets (Liquid 3, Teamily 5, OpenArt 4, Higgsfield 5).
  - #1859 live at 47c0e1516.
  - Runtime fence active: hash b2a767…, complete at 2026-10-24T18:42:30.038Z.
  - Data move NOT run: `higgs-live-support.json`, `higgs-final-web-fence.json` and `higgs-consolidation-receipt.json` do not exist.
- **Scope:**
  - source JAY `cmqy7kjmz0001ju04ecb9m0oh` → destination VO `cmqy72l7k0004la04wcakrcz4`, under master Higgsfield `cmr5u1wxi0126l704uncr3a1u`;
  - last dry run: 26 + 30 posts, 6 accounts, 2 folders, 78 PostTargets, 87 PlatformPosts/pay records;
  - each folder keeps its own 3 account ids.
- **Steps:**
  1. Refresh the dry run, routing/browser proof and native platform reads. Every observation must be ≤60 s old (Vercel ≤45 s).
  2. Build the fence and live-support receipts from REAL evidence (never fabricate booleans), then combine (`combine-higgs-preapply.cjs`).
  3. Run the writer `--apply` with a new operation id and nonce.
  4. Independently verify: source archived/empty; destination has 6 accounts, 2 folders, 56 post ids, 78 targets, 87 pay records; no stale source daily rows.
  5. Sync the Higgsfield inspiration group if needed.
  6. Final audit with a NEW read-only audit copy that recognises the Higgs archive. Its `allCandidatesHaveNiche=false` is expected; do not restore content labels.
  7. Shred `/private/tmp/ripple-admin-task/production.env`.
  All helpers, SHAs and pins are in that file. Private artifacts live in `/private/tmp/ripple-admin-task/` (0700) and are lost on reboot.
- **Browser proof:** the old authenticated browser proof is too old, and the owner changed browser. A fresh browser proof may need the owner signed in.
- **Its checkout:** `/Users/easonjiangabc/.codex/worktrees/ugc-deal-account-sets/RippleUGC` (`codex/ugc-deal-account-sets-enable`, clean). Do not disturb the other main checkout.

## Owner owes (all work)
1. Google consent screen: add `youtube.readonly`, delete the 6 unused Drive/Docs scopes, paste the 2 justifications, record the demo video.
2. D0 yes/no.
3. Railway: the stray key deletion, a Supabase PAT and the vendor key clicks.
4. Live tests that need a login (listed under "Live today").

## Follow-ups (not started)
- Swello schedule body stores a presigned `video_url` in a DB column; store the path and sign at dispatch.
- Brand program joins still run the deal cap.
- The cover picker pending state has 2 helper sentences.
- `TSC-ERRORS.txt` is stale.
- The shared QA DB `ripplev2_qa` is missing migrations (`emailOnDailyTarget`).

## Git + gate
- The main checkout `RippleUGC` is on `design/v2-visual-language` with others' uncommitted files. Do not work there.
- `test-gate status`: stale. Branches gate at push via `.git/hooks/pre-push`, which needs `.env.qa` (from `$S/.env.qa.keep`) and the 4 ripple-qa containers. If Docker is down: `orb start`, then `docker start ripple-qa-boundary-20260913 ripple-qa-db ripple-qa-minio ripple-qa-redis`.
- origin/main = 47c0e1516 (#1859, from another session) at the time of the rotation redeploys.
