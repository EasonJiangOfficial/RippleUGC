# V2 DEPLOY RUNBOOK

**Latest verified snapshot — 2026-11-16 18:58 UTC, read-only:**
The production ledger has 424 distinct successful migrations and zero unresolved.
216 of the 217 candidate migration directories are applied, including
`20261114120000_user_auto_daily_rows` (finished 2026-11-14T11:05:04Z). Only
`20261116120000_data_architecture_indexes` is pending. It is seven read indexes,
additive only (§1). None of the seven exists in production yet.
No production write was performed. Repeat §6 before applying.

**Current snapshot — 2026-09-10 00:29 UTC:** V2 has launched. The
prior Swello and planner properties migrations, including the approved
Swello TikTok account-defaults consent migration, are applied. A read-only query through the
Supabase connector against RippleUGC (`tsvfsdtcvxfwqqogjtab`) compared every
current directory name with successful, non-rolled-back `_prisma_migrations`
records: **165** baseline directories, **165 applied**, **0 pending**, **0 unresolved**
at that historical read. The current local candidate has **172** directories:
the verified baseline plus Swello's five applied migrations plus **2 unapplied candidate migrations**, listed in §1.
This local inventory update is not a new production query or deployment receipt.
The applied consent migration and scope are in §1. The manual YouTube batch
adds no migration. Read back exact application/worker deployments after shipping.
No migration or account write was performed to produce this read-only snapshot.
The owner-approved two-field migration applied through PR1665 with no backfill
or deletion; Swello sending remains off. The replacement planner, its editor-handoff
migration remain excluded. The new Boosted Facebook account-default migration is
included in the local pending list; it has not been applied by this work.

The original first-deploy instructions, SHA table and migration history below
are retained as **historical context**. They do not describe current launch
status or authorize replaying old cutover steps. Preserve all destructive
migration guards; the deferred warmup teardown remains deferred. Keep the
repository's current QA safety preload when running checks.

## Current creator trial rules (September 7, 2026)

The Decide offer does **not** start the clock. Accepting a fresh offer starts a
**seven-day MAX trial** and grants **30 credits once**: the allowance covers five
video edits plus twenty platform posts. That allowance does not replace or extend
the expiration date. Unused credits do not keep MAX trial access active.

An already-running native trial keeps its existing end date and grant when the
creator selects “Continue free trial”; acceptance does not restart it or top it
up. The rollout uses `creatorTrialOfferAt`, `creatorTrialAcceptedAt`, and
`creatorTrialCompletedAt`; an explicit paid-plan choice can end the trial early.
Paid subscriptions remain billed unless separately changed through the billing
flow. This release changes password and Google signup to FREE with no trial
clock or credit grant. Verification continues through the server's Decide check;
editor applications remain free. Actual local browser checks cover verification,
Decide acceptance, one 30-credit grant despite replay, and onboarding. Confirm
this release's production deployment before claiming the signup repair is live.

Verify the acceptance/continuation route and its persisted markers, the grant's
idempotency, and expiration independently. A five-video allowance is a credit
budget, **not a second rule that ends the trial on its own**. Capacity planning
must include seven-day expirations; the historical “no clock” ruling below is
superseded. Do not replay the old migration or email steps 12–17.

Sources: `app/api/pricing/decision/trial/route.ts`,
`lib/plan/creator-trial-rollout.ts`, and `lib/trial-duration.ts`.

Historical first-deploy rule: order matters. Cutover is not part of the first deploy.

Originally verified against **production** (`SELECT` on `_prisma_migrations`, via the repo-root
`.env.local`) and against **this branch's `prisma/migrations/`** on 2026-08-15/16.
Supersedes the untracked `tmp/plans/V2-DEPLOY-RUNBOOK.md` (last verified 2026-08-10,
"16 pending migrations", stale; see "What changed since the old runbook" below).

This file is tracked (`docs/`), not gitignored (`tmp/`). It lives in the repo, not on one
laptop. A guard test (`prisma/__tests__/deploy-runbook-migration-drift.test.ts`) fails the
suite if `prisma/migrations/` changes without this document being re-verified.

**If you are reading this under pressure: do §0, then §5. Do not improvise.**
§1 to §4 are the reasoning. §0 is the first-deploy checklist. §5 is the
migration-timing checklist.

SHA snapshot 2026-08-16 (docs only; this file does not deploy):

| What | SHA | First deploy? |
|---|---|---|
| `origin/main` #1313 | `289996ea` | Already on main. Do not redo. |
| `origin/main` #1314 (tip) | `9d54f244` | Forward-merge this. Last-reported epic lacks it. |
| Epic last reported | `863cfa6a` | Base. Signup, cohort, units 2/3/5, #1313. |
| Wave-2 ready | `5650859f` | Lead is merging. Unit 4, partner-call, sheet, discord, roster, admin-queue. |
| Unit 6 ready | `edcefebe` | Lead is merging. |
| Interaction tests ready | `68fca857` | Ready. Not in last-reported epic. |
| Members tab ready | `bf6c851c` | Ready. Not in last-reported epic. |
| Jobs mobile ready | `617e07e8` | Ready. Not in last-reported epic. |
| Cutover ready | `40aa5170` | **No.** Not in the first deploy. Do not run on live users. |

Lead is now merging #1314 + wave-2 + Unit 6 onto the last-reported epic.
The original `_prisma_migrations` verification was on 2026-08-15/16;
the current verification is recorded above and in §1.
Re-run that query on deploy day. This docs branch is not the launch branch.

---

## 0. First deploy (docs + checklists only)

This section is the usable launch card. It does **not** deploy anything.
Do not run these steps against production from a laptop except the
destructive-migration hand-apply in §5, and only after the new code is
serving.

**First deploy means:** merge V2 code to `main`, let Vercel `ripple-ugc`
and the three Railway workers apply the **additive** migrations, confirm
the new build is serving.

**First deploy does not mean:** cutover. Do not mark users migrated. Do
not grant trials. Do not send V1 emails. Do not run `--apply` backfills.
Do not flip `V2_LIST_PRICING_LIVE_AT` unless the owner approves that
switch as its own change.

### 0.1 Already on `origin/main` (do not redo)

| PR | SHA | What shipped |
|---|---|---|
| [#1313](https://github.com/EasonJiangOfficial/RippleUGC/pull/1313) | `289996ea` | Admin costs: full community roster (quiet students included) and the in-app calendar month picker. |
| [#1314](https://github.com/EasonJiangOfficial/RippleUGC/pull/1314) | `9d54f244` | Drive Auto Poster caption mode: file name (default) or one custom caption for the watch folder. Adds `captionMode` + `customCaption` on `DriveWatchFolder`. |

#1313 is **already in the last-reported epic** (`863cfa6a`).
`git merge-base --is-ancestor 289996ea 863cfa6a` is true.

#1314 is **not in the last-reported epic** (`863cfa6a`). It is the only
`origin/main` commit that SHA is missing. Lead is now merging it with
wave-2 and Unit 6. It also adds a migration the last-reported epic
does not have:

```
prisma/migrations/20260816010000_drive_watch_caption_settings
```

That folder is on `origin/main` only. Vercel production runs
`prisma migrate deploy` on every production build, so this migration
should already be applied in production. The first V2 PR **must**
forward-merge `origin/main` so the folder is in the tree. If the folder
is missing, Prisma status is dirty (an applied name with no matching
directory).

### 0.2 Still on the epic and must land first

The deploy PR is cut from `feat/ripple-v2-hyper-credits` after a
forward-merge of `origin/main`. These must be in that PR (or already
on `main`):

1. **Forward-merge `origin/main`.** Brings in #1314 (`9d54f244`) and
   `20260816010000_drive_watch_caption_settings`. After that merge,
   `prisma/migrations/` directory count and the pending set in §1
   both move. **The current local candidate carries 218 migration
   directories and 2 pending** against the 2026-11-16 18:58 UTC read-only
   production ledger check: `20261116120000_data_architecture_indexes`, plus
   `20261122120000_shutdown_mode_on` (added 2026-11-22; the ledger was NOT
   re-read for it).
   §1 and the constants `EXPECTED_TOTAL_MIGRATION_DIRS` / `EXPECTED_PENDING`
   in `prisma/__tests__/deploy-runbook-migration-drift.test.ts` pin these figures.
   ⚠️ **These numbers move again before deploy day.** Migration
   repair work is in flight on `v2/migration-repair`, and every
   forward-merge of `origin/main` can add more. Re-derive them from
   §6's live `_prisma_migrations` query on the day, and update §1's
   prose and the drift-test constants in the same commit as the
   merge. Do not bump the number alone.
2. **The current pending migration in §1** (1 as of 2026-11-14 10:54 UTC):
   `20261114120000_user_auto_daily_rows` adds `User.autoDailyRowsEnabled BOOLEAN
   NOT NULL DEFAULT true` (Settings -> My planner, auto template rows switch).
   Apply it before shipping any Prisma readers.
   `20261113220000_mcp_connector` is applied (finished 2026-11-14T04:44:15Z).
   `20261109160000_discord_coaching_leaderboard` is applied (finished 2026-11-09T22:07:07Z).
   `20261029100000_higgs_consolidation` is applied (read-only `_prisma_migrations` read on 2026-11-05: finished 2026-10-29T04:28:01Z, not rolled back; 418 applied rows). The three credits migrations (`20261029000100_monthly_edit_limits`,
   `20261029000200_plan_credits_expiry`, `20261029000300_lite_legacy_limits`) are applied (#1867, 2026-10-29).
   `20261025000000_platform_post_video_mirror` and `20261024000000_post_feedback` are applied. `20261023180000_enable_deal_account_sets` is applied
   (#1859's production build); see [the staged account-set rollout](DEAL-ACCOUNT-SETS-ROLLOUT.md).
   The following load-bearing Boosted prerequisites are already applied:
   `20260730000000_hyper_credits` (adds `Plan.LITE`),
   `20260809120000_v2_pricing_ladder` (adds `Campaign.fulfilment` and
   `ScheduledPost.premiumRail`),
   `20260810120000_campaign_boosted_at`.
   `Campaign.fulfilment` does not exist in production today. Deploy
   this branch without those migrations and campaign-scoped post
   create 500s (`app/api/posts/route.ts` selects `fulfilment: true`
   with no try/catch). Deploy order is not optional.
3. **BOTH warmup-drop migrations are permanent no-ops. Keep them that
   way through the launch push.** Neither folder is removed any more
   (changed 2026-09-06 — see §5 step 3); each contains `SELECT 1;` and
   the teardown is a post-launch PR (`docs/deferred/README.md`):

   ```
   20260808170000_delete_in_app_warmup_product
   20260826120000_drop_in_app_warmup_product
   ```

   A local `mv` does nothing. Vercel and Railway clone git. See §2.
   ⚠️ Holding back only the first one is a trap that was live in this
   runbook until 2026-09-03: the two drop the SAME four tables, so
   leaving the second in the tree lets `prisma migrate deploy` drop
   them on the step-5 push, while the previous deployment and all
   three Railway workers are still serving and still querying them.
   §5 step 7's "are the warmup tables still empty" count then errors
   with `relation does not exist`.
4. **Pre-flight the guild-unique migration**
   (`20260816110000_campaign_messaging_guild_unique`) against live
   production. Query is in §1. Zero duplicate `guildId` rows, or stop.
5. **Do not add cutover.** Cutover is ready at `40aa5170`
   (`v2/legacy-cutover`) but it is **not** in the first deploy. It
   writes `migratedFromV1At`. That arms the V1 banner. Do not run
   cutover scripts on live users. Cutover is a later, separately
   approved step.

Already in the last-reported epic (`863cfa6a`), so they ride along
unless you strip them:

- Signup, cohort, units 2/3/5, and #1313 (`289996ea`)
- `v2/trial-copy-and-stale-docs` (`931bbc26`)
- `v2/v1-migration-cohort-copy` (`694226e1`)
- `v2/drive-poster-ux` (`36518a37`)
- `v2/signup-repair` tip (`c7913e4e`). Treat signup as still risky.
  HANDOFF-V2 still listed four signup blockers. Do not call signup
  done from this runbook.

Ready, not in the last-reported epic. Lead is merging #1314 +
wave-2 + Unit 6 into the launch branch:

- #1314 (`9d54f244`) and `20260816010000_drive_watch_caption_settings`
- Wave-2 `5650859f` (Unit 4, partner-call, sheet, discord, roster,
  admin-queue)
- Unit 6 `edcefebe`
- Interaction tests `68fca857`
- Members tab `bf6c851c`
- Jobs mobile `617e07e8`

Ready and **blocked from first deploy**:

- Cutover `40aa5170`. Do not merge. Do not run on live users.

Not needed. Production already has the substitute:

- `v2/drive-filename-caption` (`f242dc94`). Production already has
  #1314 instead.

### 0.3 Local gate (mandatory, on your machine)

GitHub Actions `test` does **not** run on PRs. It is
`workflow_dispatch` only (2026-07-25). Do not wait for a `test`
check. There is no branch protection on `main`.

The gate is local. It is only equivalent to the old CI if you
forward-merge `origin/main` first.

```bash
git fetch origin main
git merge origin/main
# 0 commits in: git log --oneline HEAD..origin/main

NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit

NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```

Rules:

- Full `npx vitest run`. Never a scoped glob at merge time.
- Foreground. Bare. Not piped. Not `|| true`.
- Do not background vitest and wait for a completion event. It stalls.
- One full suite at a time. Check `uptime`. Wait if 1-minute load is
  above about 40.
- No local dev server while the suite runs.
- `Errors N errors` with zero failed tests still exits 1. That is a
  teardown rejection. Read the `Errors` line.
- After any merge that touches `prisma/schema.prisma`, run
  `npx prisma generate` in **this** worktree before `tsc`.
- If `main` moved after the gate, merge `origin/main` forward again
  and re-run both commands. Never rebase a published branch. Never
  force-push.

### 0.4 PR to `main` (Vercel `ripple-ugc` only)

Canonical Vercel project: **`ripple-ugc`**. `rugc-main` is deleted.

Preview URLs cannot show boosted. Handoff env vars are Production
scoped. `railAvailable` is false on preview and the UI hides itself.
Do not QA boosted on a preview URL.

```bash
# 1. Open the PR from the forward-merged epic (or a launch branch
#    cut from it). This docs branch is not the product PR.

# 2. Wait until every GitHub check that actually reports has
#    concluded. The one that matters is Vercel / ripple-ugc.
gh pr checks <n> --watch --fail-fast

# 3. If the branch is checked out in a worktree, remove that
#    worktree first. Otherwise --delete-branch half-fails.
git worktree remove <path>

# 4. Squash-merge. Never --auto.
gh pr merge <n> --squash --delete-branch
```

**Never `gh pr merge --auto`.** This repo does not have
repository-level auto-merge. `--auto` merges at once. That is how
#749 landed while `test` was still running. `gh pr view <n> --json
autoMergeRequest` is `null` even after an "auto-merge" because the
PR was simply merged.

Ignore failed checks from other integrations unless they block
merge in GitHub branch protection (today: none do).

If `main` moved after the Vercel check ran, merge `origin/main`
forward into the branch and let Vercel re-run. Then squash-merge.

### 0.5 Prisma migrate and Railway `prisma generate`

Two platforms, one database. Both apply migrations before new code
serves. The command is idempotent.

| Platform | When | Command |
|---|---|---|
| Vercel production build | `package.json` `build`, only when `VERCEL_ENV=production` | `prisma generate`, then `prisma migrate deploy`, then `next build` |
| Vercel preview / local `npm run build` | same script, not production | `prisma generate` + `next build`. **No** migrate. |
| Railway workers (all three) | `railway.toml` `[build]` | `npx prisma generate` |
| Railway workers (all three) | `railway.toml` `[deploy]` `releaseCommand` | `npx prisma migrate deploy` |
| Railway workers (all three) | `startCommand` | `npx tsx worker/start.ts` |

Railway services: **Scheduler-Poster**, **Inspiration-Scraper**,
**Portfolio-builder**, plus Redis. There is no fourth worker.
`prepost-warmup` is a stale name in `docs/DEPLOYMENT.md`.

Do **not** run `npm run build` on a Railway worker. Workers never
serve the Next app. A full Next build is how Portfolio-builder OOM'd
for 25 deploys while the service still read Online.

Do **not** run `prisma migrate deploy` by hand for the additive
batch. Vercel and Railway both do it from the pushed commit.

Do **not** run `prisma migrate dev` against production.

Hand-apply only the held-back destructive migration, after the new
code is serving. Commands are in §5 steps 8 to 10.

`npm run build` pins `NODE_OPTIONS=--max-old-space-size=6144`. A
Vercel build sitting on `Running TypeScript` past about 5 minutes
is a heap OOM, not a slow queue. Vercel logs show no heap error.
Read the Railway log for the same commit if a worker still ran a
Next build. `Duration 45m` + `Error` is the timeout signature.

### 0.6 Cutover is out of scope

Do not run any of these on first deploy, even dry-run against
production, unless the owner approves cutover as a separate change:

```
scripts/migrate-pre-v2-users-to-trial.ts
scripts/send-v1-migration-emails.ts
scripts/backfill-credit-cycle-cutover.ts          # audit only is still a prod read
scripts/backfill-credit-cycle-cutover.ts --apply  # writes. Never on first deploy.
```

Do not merge cutover `40aa5170` (`v2/legacy-cutover`).
Do not write `migratedFromV1At`.
Do not send the V1 migration email.
Do not flip `V2_LIST_PRICING_LIVE_AT` in `lib/pricing-legacy.ts`
unless that code change is its own approved PR. It is hardcoded,
not an env var.

The usable cutover card is **§8**. Do not run it on first deploy.
It exists so launch day is not improvised from §5 steps 12–17.

Why this is hard: the banner in `lib/plan/v1-migration-notice.ts`
is not gated the way the email is. The moment a writer sets
`migratedFromV1At` on paying legacy rows, those users see the
notice on next login. First deploy must leave that writer unshipped
and unrun.

### 0.7 Rollback

| What failed | What to do | What you cannot undo |
|---|---|---|
| Vercel build red, migrate did not apply | Old deployment stays live. Fix the branch, forward-merge, re-gate, re-PR. | Nothing applied. Safe. |
| Vercel build red after migrate applied | New schema, old code still serving. Fix forward. Do not `migrate reset`. | Additive migrations already on the database. |
| New build is serving and is wrong | Vercel rollback to the prior production deployment. Railway: redeploy the prior SHA on each worker. Safe only while the destructive warmup migration has **not** run. | Additive schema stays. Old code must tolerate the new columns (it does not select them). **Not the plan credits expiry:** `20261029000200_plan_credits_expiry` is a data change with no reverse migration. It zeroed about 117 balances (17,171 credits). The old code still meters every edit with credits, so after a rollback those Pro/Max creators are refused edits, and the old worker writes monthly GRANTs again. Fix forward. If a rollback is unavoidable, restore each balance from its `EXPIRY` ledger row (`cycleKey` `plan-credits-retired-2026-10-23`) with a reviewed follow-up script. |
| `prisma migrate deploy` stops mid-batch | Read the Vercel or Railway **Release** log. Fix forward or `prisma migrate resolve --rolled-back <name>` / `--applied <name>` per `docs/RUNBOOK.md`. | A half-applied migration. Never edit an applied folder. Write a follow-up. |
| Destructive warmup already ran | No rollback. SQL is `DROP ... IF EXISTS`. Restore from backup only if you dropped non-empty tables (you were supposed to stop at the empty-table check). | Tables and columns are gone. |
| Cutover scripts were run by mistake | Stop. Do not send email. Do not run `--apply` again. Treat as an incident. This runbook does not contain a cutover undo. | User markers and mail. |

Never `prisma migrate reset` on production.
Never force-push `main`.
Never `gh pr merge --auto`.

### 0.8 First-deploy checklist (print this)

Pre-flight:

- [ ] Read this whole file. Do not skip §2 (the local `mv` plan is wrong).
- [ ] `git fetch origin main` and epic. Confirm #1313 (`289996ea`)
      is on `origin/main` and in the last-reported epic (`863cfa6a`).
- [ ] Confirm last-reported epic (`863cfa6a`) still lacks #1314
      (`9d54f244`) until the lead merge lands. After that merge,
      `git log --oneline HEAD..origin/main` must be 0.
- [ ] Confirm wave-2 `5650859f` and Unit 6 `edcefebe` are in the
      launch branch before the PR.
- [ ] Forward-merge `origin/main` into the launch branch.
- [ ] Re-derive the §1 directory count and pending list from §6's
      live query (164 dirs / 1 pending at 2026-09-08 09:06 UTC;
      recheck after deployment), and update §1's prose plus the drift-test
      constants in the same commit.
- [ ] **BOTH** warmup-drop folders still carry NO DDL (they are
      `SELECT 1;` no-ops — do NOT remove them, changed 2026-09-06):
      `prisma/migrations/20260808170000_delete_in_app_warmup_product`
      `prisma/migrations/20260826120000_drop_in_app_warmup_product`
      `grep -ihE '^[[:space:]]*(DROP|ALTER)' prisma/migrations/2026080817*/migration.sql prisma/migrations/2026082612*/migration.sql`
      must print nothing. The SQL lives in `docs/deferred/`.
- [ ] Live `SELECT` on production `_prisma_migrations`. Diff against
      `prisma/migrations/`. Pending set must still match §1.
- [ ] Guild-unique pre-flight query in §1 returns 0 rows.
- [ ] Warmup tables still 0/0/0/0 (query in §6).
- [ ] `npx prisma generate` if schema changed, then local gate:
      `tsc --noEmit` exit 0, full `vitest run` exit 0.
- [ ] Cutover `40aa5170` / `v2/legacy-cutover` is **not** in the PR.
      Do not run cutover on live users.
- [ ] Cutover scripts will **not** run.
- [ ] `V2_LIST_PRICING_LIVE_AT` stays `null` unless separately approved.
- [ ] Stripe legacy price ids are set **before** any new price ids
      are flipped (see §4). Skip the flip if first deploy is code-only.

PR and promote:

- [ ] PR against `main`. Canonical Vercel project is `ripple-ugc`.
- [ ] `gh pr checks <n> --watch --fail-fast` is green for Vercel
      `ripple-ugc`. Do not wait for GitHub Actions `test`.
- [ ] `gh pr view <n> --json autoMergeRequest` is not being used
      as a gate. You will squash-merge by hand.
- [ ] Worktree removed if the branch is checked out.
- [ ] `gh pr merge <n> --squash --delete-branch`
- [ ] Vercel production log shows `Applying migration` or
      `No pending migrations to apply`.
- [ ] Railway **Release** step on all three workers shows the same.
- [ ] Railway **Build** is `npx prisma generate`, not `next build`.
- [ ] New production URL is serving. Hit a page that only works
      under the new schema.
- [ ] Do **not** QA boosted on a preview URL.

After (still not cutover):

- [ ] Re-check warmup tables are empty. They should still exist —
      nothing dropped them, by design.
- [ ] Do **NOT** hand-apply anything. No `prisma db execute`, no
      `migrate resolve`: both migrations are no-ops and step 5's
      deploy already recorded them.
- [ ] The warmup teardown is OWED as a follow-up PR once V2 has been
      live and verified — `docs/deferred/README.md` (§5 step 10).
- [ ] Watch `STRIPE_UNMAPPED_PRICE_ID` and
      `SHEET_HANDOFF_SWEEP_BLOCKED` if you also flipped Stripe
      or handoff env (§7).
- [ ] Stop. Cutover is a later approval.

---


## 1. The exact ordered migration list

### Current production snapshot — 2026-11-16 18:58 UTC read-only refresh

`prisma/migrations/` has **218** migration directories in this branch. The
production ledger has 424 distinct successful migrations and zero unresolved.
All 216 prior local names were applied at that read. **2 are pending** in the
local candidate (the second was added 2026-11-22, after that read; re-run §6):

```text
20261116120000_data_architecture_indexes
20261122120000_shutdown_mode_on
```

`20261122120000_shutdown_mode_on` is DATA ONLY: one upsert of the `SiteSettings`
singleton that sets `maintenanceMode = true`. That column now means "Ripple is
shut down; only full admins can sign in" (`lib/shutdown.ts`). Applying it signs
out every non-admin within ~30 s of the new code being live. Undo it from
admin -> Settings -> "Shut down Ripple", not by rolling the migration back.

`20261116120000_data_architecture_indexes` is ADDITIVE ONLY: seven `CREATE INDEX IF NOT EXISTS`
statements from the 2026-11-16 data-architecture audit
(`docs/perf/DATA-ARCHITECTURE-AUDIT-2026-11-16.md`). No table, no column, no data change, nothing
dropped. The indexes are `PostTarget_status_idx`, `ScheduledPost_status_videoId_idx`,
`UnifiedVideo_videoId_idx`, `Notification_type_idx`, `TrendVideoMetric_capturedAt_idx`,
`TrendVideo_createdAt_id_idx` and `PublicCreatorVideo_createdAt_id_idx`. The code that ships with it
works without them (it is only slower), so the app and the workers can deploy in any order.

**Before the merge (recommended, no write lock).** Build the same seven indexes `CONCURRENTLY`:

```sh
psql "$DIRECT_URL" -v ON_ERROR_STOP=1 \
  -f prisma/manual/20261116120000_data_architecture_indexes.sql
```

It ends with a guard that fails when an index is missing or INVALID. The migration then finds every
index and builds nothing; it still takes and releases each table's SHARE lock in milliseconds.

If this step is skipped, the Vercel production build creates the indexes with a plain `CREATE INDEX`.
`prisma migrate deploy` runs the seven statements as ONE transaction, so each table's writes wait from
its build until the whole migration commits (reads continue). Measured on production 2026-11-18 with a
scan-and-sort proxy: about 7.6 s in all with a cold cache (`"PublicCreatorVideo"` 5.5 s, `"TrendVideo"`
1.7 s), about 0.15 s warm. The migration builds those two first and the publish tables
(`"ScheduledPost"`, `"PostTarget"`) last, so a publish claim waits milliseconds, not seconds. The lock
ends at the migration's COMMIT, before `next build` starts.

`IF NOT EXISTS` matches by name only: an INVALID index from an interrupted manual run is skipped and the
ledger still records success. The `indisvalid` check below is mandatory, not optional.

**After the deploy (read-only).** Both must hold:

```sql
-- 1. The ledger: expect one row with finished_at set and rolled_back_at NULL.
SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations
 WHERE migration_name = '20261116120000_data_architecture_indexes';

-- 2. The indexes: expect seven rows, each with indisvalid = true.
SELECT c.relname, i.indisvalid FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
 WHERE c.relname IN ('PostTarget_status_idx', 'ScheduledPost_status_videoId_idx',
   'UnifiedVideo_videoId_idx', 'Notification_type_idx', 'TrendVideoMetric_capturedAt_idx',
   'TrendVideo_createdAt_id_idx', 'PublicCreatorVideo_createdAt_id_idx') ORDER BY 1;
```

An index that reads `indisvalid = false` is a concurrent build that was interrupted:
`DROP INDEX CONCURRENTLY IF EXISTS "<name>";` and run the manual file again. Rollback is
`DROP INDEX CONCURRENTLY` for each name; no code depends on an index being present.

(Applied, kept for history; the read-only check above found it applied at 2026-11-14T11:05:04Z.)
`20261114120000_user_auto_daily_rows` is ADDITIVE ONLY: `User.autoDailyRowsEnabled
BOOLEAN NOT NULL DEFAULT true`, `IF NOT EXISTS`, no backfill, no index. Default true
is today's behaviour. The Vercel production build applies it; a Railway worker that
runs before it reads the column through `loadAutoDailyRowsEnabled`, which treats a
missing column (P2022) as ON.

(Applied, kept for history.) `20261113220000_mcp_connector` adds the `McpTokenKind`
enum, the `McpGrant` and `McpToken` tables and `SiteSettings.mcpConnectorMode`. The
read-only check above found it applied at 2026-11-14T04:44:15Z.

(Applied, kept for history.) `20261109160000_discord_coaching_leaderboard` adds
eight nullable channel configuration and delivery columns on
`CampaignMessaging`. The read-only check above confirmed it is applied.

(Applied, kept for history.) `20261107120000_weekly_goal_milestone_pings`
adds three nullable timestamps on `WeeklyGoal`. The read-only check above
confirmed it is applied.

(Applied, kept for history.) `20261105140000_ugm_enable_todos_weekly_goals` is DATA ONLY: enable
`User.todosAndWeeklyGoalsEnabled` for UGM community `cmqed5js40000jw04xaeaglus`.
One idempotent UPDATE, no schema change; a missing or non-COMMUNITY row is skipped.

(Applied, kept for history.) `20261105120000_connected_account_sync_health` is ADDITIVE ONLY: `syncOkAt`, `syncErrorAt`, `syncErrorKind`, `syncFailingSince` (nullable) and
`syncFailCount INTEGER NOT NULL DEFAULT 0` on `ConnectedAccount`. No index, no data rewrite. The Vercel
production build applies it; a Railway worker that boots on the new client before it is applied fails its
full-row `ConnectedAccount` reads, so merge at a quiet minute and watch the worker logs.

(Applied, kept for history.) `20261029100000_higgs_consolidation` is DATA ONLY and can never fail a deploy. It moves the Higgsfield
duplicate deal JAY (`cmqy7kjmz0001ju04ecb9m0oh`) into the owner's Higgsfield member deal VO
(`cmqy72l7k0004la04wcakrcz4`): 26 posts, 3 accounts and 1 Drive folder, then archives JAY with reason
`MANUAL`. It is one `DO` block that takes the writer's row locks (User -> Campaign -> Folder -> Post ->
Target -> Account, `lock_timeout` 10s; plus every other post holding a target on a JAY account and a SHARE
lock on `AdminAccountConnection`, because guards read them), checks every guard against today's pins
(exact ids for owner, master, accounts, folders and routes; for the rows that grow every day, every
pinned post, target and pay row by id, so a lost one skips even when new rows grew meanwhile), and on ANY failure (a guard, a held lock, a deadlock, an unexpected error) rolls back to its savepoint, writes
nothing and RAISEs `WARNING 'HIGGS_CONSOLIDATION_SKIPPED <code>'`. The migration is still recorded as
applied, so a skip is silent at deploy time and permanent: run the read-only verifier after the deploy,

```sh
railway run --service Scheduler-Poster --environment production -- \
  sh -c 'exec node_modules/.bin/tsx scripts/verify-higgs-consolidation.ts' < /dev/null
```

It prints `HIGGS_CONSOLIDATION_VERDICT=MOVED` (exit 0), `SKIPPED` (exit 2: nothing moved, author a new
migration directory with fresh pins) or `PARTIAL` (exit 3: stop and look). Run it right after the
deploy and right before the merge: the verdict is only meaningful then, because ordinary edits later
recreate pinned target ids or delete pinned rows (a real MOVED can read PARTIAL days later), and an edit
before the deploy makes the migration skip (SKIPPED, nothing moved). Ship it only after the
multi-folder daily-row fix (`lib/posts/ensure-daily-rows.ts`, branch `fix/multi-folder-daily-rows`) is
live: after the move VO is a two-folder deal. Never roll the app back past deal account sets
(#1849/#1859) once it has moved.

`20261025000000_platform_post_video_mirror` is additive only: three nullable columns on `"PlatformPost"`
(`mirroredVideoKey TEXT`, `mirroredVideoAt TIMESTAMP(3)`, `videoMirrorAttemptedAt TIMESTAMP(3)`), `ADD COLUMN IF
NOT EXISTS`, no default, no backfill, no index, no existing row changed. It cannot fail on apply and needs no
pre-flight query. It backs the coach slideout's video mirror (owner 2026-10-25, "Yes, fetch and save
(Recommended)"): the app selects the columns on the coach play route, and the Railway mirror worker writes them
(source `PLATFORM_POST`). Apply it with the app, and deploy the Railway worker in the same release as, or before,
the app. That order is a requirement, not a preference: an older worker given a `PLATFORM_POST` job writes the
outcome to the wrong table (it fails quietly) and records nothing on `PlatformPost`, so every Instagram open in a
new 10-minute window pays Looter2 again and every TikTok poll after a finished job starts another paid tiktok-api23
job (the deterministic jobId merges duplicates only while a job is waiting or active). Railway's release step runs
`prisma migrate deploy` before the worker starts, so deploying the worker first also applies this migration.

`20261023120000_user_require_approval_by_default` is additive only: `User.requireApprovalByDefault
BOOLEAN NOT NULL DEFAULT false` (Settings -> "Require approval by default", owner 2026-10-23), `ADD COLUMN IF NOT
EXISTS`, no backfill, no index. `false` is today's behaviour, so it cannot change any existing user and cannot fail on
apply; it needs no pre-flight query. Every post-creation path reads the column (the app and the worker's Drive
poller), so apply it before (or with) the app and worker deploy.

The already-applied phase 1 migration retains the legacy campaignId unique index.
The pending phase 2 migration removes it only after old clients are fenced and drained. See [the staged rollout](DEAL-ACCOUNT-SETS-ROLLOUT.md).

`20261029000100_monthly_edit_limits` is additive only (owner 2026-10-23: "Just offer editing services for Pro and
Max. Don't offer any credits."): `SiteSettings.proMonthlyEditLimit INTEGER DEFAULT 7` and
`SiteSettings.maxMonthlyEditLimit INTEGER DEFAULT 11`, both `ADD COLUMN IF NOT EXISTS`, nullable (NULL = unlimited).
The DEFAULT fills the one existing row, so Pro includes 7 edits and Max 11 per billing period from the moment it
applies. It cannot fail on apply. Each edit over the limit debits 4 purchased credits.

`20261029000200_plan_credits_expiry` is data only (owner 2026-10-23, asked what happens to granted plan credits:
"expire"). One `DO` block: every ACTIVE `CreditAccount` with `balanceCredits > 0`, no `TOPUP` ledger entry and no
`CreditCycleEvent` (`cycleKey` `plan-credits-retired-2026-10-23`, `EXPIRY`) gets the credit-account advisory lock
(same key and order as `lib/credits/tx.ts`), a row lock, one `EXPIRY` ledger entry for the whole balance, one
`CreditCycleEvent`, and balance + plan pile set to 0 with `version + 1`. An account that ever bought a pack loses
only its plan pile (`planBalanceCredits`) and keeps its purchased credits. FROZEN accounts are left alone. A second
run changes 0 rows. **It cannot be undone** (see §0.7).

**Plan credits expiry pre-flight (read-only, before the deploy).** Expected production figures are from the
2026-10-23 read-only read.

```sql
-- 1. Accounts the file expires, and the credits: expect 117 accounts, 17,171 credits, 3,717 in the plan pile.
SELECT count(*), sum("balanceCredits"), sum("planBalanceCredits") FROM "CreditAccount" a
 WHERE a."balanceCredits" > 0 AND a."status" = 'ACTIVE'
   AND (a."planBalanceCredits" > 0
        OR NOT EXISTS (SELECT 1 FROM "CreditLedgerEntry" e WHERE e."creditAccountId" = a."id" AND e."type" = 'TOPUP'));
-- 2. Purchased packs: expect 0.
SELECT count(*) FROM "CreditLedgerEntry" WHERE "type" = 'TOPUP';
-- 3. FROZEN accounts: expect 0.
SELECT count(*) FROM "CreditAccount" WHERE "status" = 'FROZEN';
-- 4. Open charged edit requests (a later refund would hand back expired credits): expect 0.
--    Run it again right before `migrate deploy`: the old code charges until the cut-over.
SELECT count(*) FROM "EditRequest" WHERE "status" IN ('AVAILABLE', 'CLAIMED') AND "creditsCharged" > 0 AND "refundedAt" IS NULL;
-- 4b. Charged "[Tutorial] " posts (the tutorial cleanup refunds them): expect 0.
SELECT count(*) FROM "ScheduledPost" p
 WHERE p."description" LIKE '[Tutorial] %'
   AND (SELECT COALESCE(sum(e."amountCredits"), 0) FROM "CreditLedgerEntry" e
         WHERE e."refType" = 'SCHEDULED_POST' AND e."refId" = p."id" AND e."type" IN ('DEBIT', 'REFUND')) < 0;
-- 5. SiteSettings rows (the limit DEFAULT fills each one): expect 1.
SELECT count(*) FROM "SiteSettings";
-- 6. Accounts whose cached balance does not match the ledger (the EXPIRY keeps any gap): expect 0.
SELECT count(*) FROM "CreditAccount" a
 WHERE a."balanceCredits" <> COALESCE((SELECT sum(e."amountCredits") FROM "CreditLedgerEntry" e WHERE e."creditAccountId" = a."id"), 0);
```

A non-zero answer to 2, 3, 4 or 6 is resolved by hand before the deploy. **Post-deploy re-check:** the OLD Railway
worker can still grant plan credits until it redeploys, so once all three Railway services run the new commit, run:

```sql
-- Expect 0. A GRANT the old worker wrote after the expiry is plan credit the file did not see.
SELECT count(*) FROM "CreditLedgerEntry" e
 WHERE e."type" = 'GRANT'
   AND e."createdAt" > (SELECT min(c."createdAt") FROM "CreditCycleEvent" c WHERE c."cycleKey" = 'plan-credits-retired-2026-10-23');
-- Expect 0. A REFUND after the expiry, for a DEBIT from before it, on an account the file expired, hands
-- expired credits back. Re-run this one a week after the deploy too (edit timeouts refund late).
SELECT count(*) FROM "CreditLedgerEntry" r
  JOIN "CreditCycleEvent" c ON c."creditAccountId" = r."creditAccountId"
                           AND c."cycleKey" = 'plan-credits-retired-2026-10-23' AND c."kind" = 'EXPIRY'
 WHERE r."type" = 'REFUND' AND r."createdAt" > c."createdAt"
   AND EXISTS (SELECT 1 FROM "CreditLedgerEntry" d
                WHERE d."creditAccountId" = r."creditAccountId" AND d."type" = 'DEBIT'
                  AND d."refType" = r."refType" AND d."refId" = r."refId" AND d."createdAt" < c."createdAt");
```

If any appear, the fix is `expireCycleCredits` (lib/credits/cycle.ts) for each of those users with a NEW
`cycleKey` (e.g. `plan-credits-retired-2026-10-23-late`). Never re-run this file: `migrate deploy` will not run an
applied migration again, and the `cycleKey` guard already marks those accounts as done.

`20261029000300_lite_legacy_limits` is additive plus one flag write (owner 2026-10-23: the new Lite is $29 with
1 UGC deal and 5 posts a day; asked about the existing Lite subscribers, "1. A": they keep their price and old
limits). It adds `User.liteLegacyLimits BOOLEAN NOT NULL DEFAULT false` (`ADD COLUMN IF NOT EXISTS`; the DEFAULT
fills every row with false) and sets it to true for every user with `plan = 'LITE'` and a
`stripeSubscriptionId`: the real `sub_` subscribers and the admin-comped `admin-override` rows (the owner's "1. A"
covered "the 22 existing Lite subscribers", a count that included the comps). Only rows still false are written, so a second run changes 0 rows. `planLimitsFor`
(lib/plan.ts) gives a flagged user 3 UGC deals and 40 posts a day while they stay on LITE. After the file, the flag
follows the price (`liteLegacyLimitsWrite`, lib/stripe/lite-legacy.ts): the webhook, the Stripe sync and the in-place
plan change set it true on an old Lite id, set it false when the price moves to anything else (the new $29 / $288
Lite included) and when the subscription ends. A Lite subscriber who joins on the new price gets 1 and 5. /billing
does not offer a flagged subscriber "Switch to yearly billing" (yearly is the new $288 price). Pre-flight, read-only:

```sql
-- Users the file flags. Read-only counts: 22 on 2026-10-23; 19 on 2026-10-28 (3 real `sub_` + 16 admin-override).
SELECT count(*) FROM "User" WHERE "plan" = 'LITE' AND "stripeSubscriptionId" IS NOT NULL;
-- Lite users with no subscription id, who get the new 1 / 5 caps: read the number, then decide before the deploy.
SELECT count(*) FROM "User" WHERE "plan" = 'LITE' AND "stripeSubscriptionId" IS NULL;
```

The same deploy needs the Lite Stripe env change in §4, **in this order** (the env is read at build time, so any
deploy of main built after a var changes runs with it, whichever code it carries):

1. **Before merge, any time:** put the two OLD Lite ids ($49 / $528, what `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` hold
   today) in `STRIPE_PRICE_LEGACY_LITE` (CSV) AND in `STRIPE_PRICE_LEGACY_LITE_MONTHLY` / `_YEARLY`. The CSV name is the
   one the code on main before this change reads, so a deploy of either code maps the old ids to LITE from now on.
2. **Immediately before merging this change, and nothing else:** repoint `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` to the
   NEW $29 / $288 ids, then merge this change. Merge no other PR to main between the repoint and this change's
   production deploy reaching Ready. A deploy of the OLD code with the repointed vars sells $29 Lite under the old
   3 / 40 caps, and the flag migration would then grandfather those buyers.
3. **After the deploy is Ready on Vercel and on all three Railway services,** reconcile the flag against the real price
   (the old app kept selling $49 Lite while the new build ran `migrate deploy`, and those buyers are not flagged).
   Substitute the ids from Stripe; read the counts first, then run the writes:

```sql
-- Expect 0 each. Old-price Lite rows without the flag, and new-price rows with it.
SELECT count(*) FROM "User" WHERE "plan" = 'LITE' AND "stripePriceId" IN ('<old $49 id>', '<old $528 id>') AND "liteLegacyLimits" = false;
SELECT count(*) FROM "User" WHERE "plan" = 'LITE' AND "stripePriceId" IN ('<new $29 id>', '<new $288 id>') AND "liteLegacyLimits" = true;
-- Only if a count is not 0:
UPDATE "User" SET "liteLegacyLimits" = true  WHERE "plan" = 'LITE' AND "stripePriceId" IN ('<old $49 id>', '<old $528 id>') AND "liteLegacyLimits" = false;
UPDATE "User" SET "liteLegacyLimits" = false WHERE "plan" = 'LITE' AND "stripePriceId" IN ('<new $29 id>', '<new $288 id>') AND "liteLegacyLimits" = true;
```

`20261024000000_post_feedback` is additive only: one new table, `"PostFeedback"` (a coach's feedback on a
member's post, append-only), with one index, one unique index on `("authorUserId", "clientKey")`, four
cascading FKs (`User` x3, `PlatformPost`) and the role-guarded RLS block. No backfill, no existing row
touched. The unique index is on an empty table, so it cannot fail on apply and needs no pre-flight query.
Until it is applied, the coach post-feedback routes
(`app/api/org/members/[creatorId]/posts/[postId]/**`) error, so deploy the migration with the app.

`20261022120000_discord_trending_feed_one_per_org` is additive (community Inspo channel,
handoffs/2026-10-22-community-discord-inspo-channel.md): it adds the nullable
`DiscordTrendingFeedConfig."blockedCode"` and a UNIQUE index on `DiscordTrendingFeedConfig."brandId"` (NULLs stay
distinct, so Ripple's own `brandId IS NULL` feed is unaffected; the plain `brandId` index is kept). The unique index
fails on apply if one org already has two feeds, so run this first and expect 0 rows:

```sql
SELECT "brandId", count(*) FROM "DiscordTrendingFeedConfig"
 WHERE "brandId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
```

A non-zero answer is resolved by hand before the deploy: keep the org's live feed, delete the other.

`20261022180000_user_daily_target_reminders` is additive only: `User.emailOnDailyTarget BOOLEAN NOT NULL DEFAULT
true` (the daily video target reminder opt-out) and a nullable `User.timezone TEXT` (the creator's IANA zone), both
`ADD COLUMN IF NOT EXISTS`, no backfill, no index. It cannot fail on apply and needs no pre-flight query. Until it is
applied, the worker's hourly `daily-target-reminders` sweep reads columns that do not exist, so deploy the migration
before (or with) the worker.

`20261022100000_boosted_retirement_data` is data only (owner 2026-10-21: "revert all boosted camapigns to normal";
answers: boosted deals = "Convert + in-app prompt", credits = "Editing only, no refund"). No DDL, no enum change, no
new column. It must sort after `20261019120000_campaign_boost_unpaid_at`, because it sets `boostUnpaidAt`. Every
statement is guarded, so a second run changes 0 rows. In file order it:

1. moves every open boosted-shaped post: clears its `publishJobId`, cancels its `SCHEDULED` / `PENDING_APPROVAL` /
   `PUBLISHING` / `REJECTED` targets and writes one `INFO` post log, `Boosted posting has ended`. A post that
   published nothing ends `CANCELLED`. A post with a `PUBLISHED` target is NEVER marked `CANCELLED`: it settles as
   `derivePublishStatus` settles a mixed outcome, `PARTIALLY_PUBLISHED` (or `PUBLISHED` when every target is
   published), with the `creativePhase` that transition writes (`ERROR` / `POSTED`). OPEN is `SCHEDULED`,
   `PENDING_APPROVAL`, `REJECTED` (a creator can resubmit it) or `PUBLISHING`. Any open post that is AT SWELLO stays as
   it is: a Swello operation saw it post, or a schedule Swello may still publish (a `SCHEDULE` / `PATCH`, not refused,
   whose remote status is non-terminal, or never observed with a future time, and with no confirmed `CANCEL` for the
   same account mapping made after it). A `PUBLISHING` post also stays when a target published or carries a remote
   id. Query 1c lists every post step 1 keeps. BOOSTED-SHAPED is `premiumRail`, a
   `SWELLO` / `SWELLO_PENDING` transport, or a target only the boosted rail could send: explicit Swello intent
   (`swelloUseAccountDefaults = true` or `igFacebookCrosspost` set), a `PARTNER` account, or a tokenless account on a
   BOOSTED deal. Clearing that intent instead would make the post sendable, and its partner target would fail at
   publish and email the creator. A deauthorised own account on a NORMAL deal is not boosted and stays;
2. clears the leftover Swello columns (`igFacebookCrosspost`, `swelloUseAccountDefaults`, `swelloTrialReel`,
   `tiktokSoundUrl`) on unsent targets of posts still open after step 1 (`igTrialReelType` stays);
3. empties `postToAccountIds` on every Drive folder that posted on the boosted rail (a BOOSTED deal whose folder
   `premiumRail` is not `false`), so a converted deal's import never posts to the creator's own accounts without
   a fresh choice; the import skips until the creator re-saves the Drive settings;
4. clears the same intent columns and `premiumRail` on every Drive watch folder;
5. detaches `PARTNER` and tokenless accounts from BOOSTED deals (`campaignId = NULL`, no `disconnectedAt`);
6. converts every BOOSTED deal to NORMAL, archived ones included, clears `boostUnpaidAt`, and keeps `boostedAt`
   (filled from `updatedAt` where null) as the converted-deal marker for the in-app prompt;
7. revokes every unrevoked `SwelloCreatorMapping` (rows kept).

It does not touch PUBLISHED, PARTIALLY_PUBLISHED, FAILED or CANCELLED posts, or any PUBLISHED target, views, `SwelloOperation`, credit
balances or ledgers, `User.plan`, or subscriptions. Ship it in the same PR as the code that refuses BOOSTED.

⚠️ **ORDER, AND THE WINDOW IT LEAVES.** `prisma migrate deploy` runs INSIDE the Vercel production build
(`package.json` `build`) and as every Railway worker's `releaseCommand`, so this file lands while the OLD app and
the OLD workers are still serving. Rows the old code writes in that window (a Boosted post saved, a Swello send
selected) are not closed out, and `migrate deploy` never reruns an applied migration. So:

1. Before merging, run the pre-flight below, including query 1d (editor and Sheet work on step-1 posts) and query 7
   (live Swello schedules).
2. Merge. Wait until the new commit is live on Vercel production AND on all three Railway services (read each
   service's deployment commit, not just its status).
3. Then rerun EVERY query below, 1 through 7, with three exceptions. 1c is a record. Query 2 and query 3 count
   `swelloUseAccountDefaults IS NOT NULL`, and the new code itself writes `false` there for native TikTok and
   YouTube settings (`lib/swello/tiktok-settings.ts`, `youtube-settings.ts`, `drive-settings.ts`), so both go
   non-zero on ordinary use: skip query 2 (query 1 already catches a target with REAL intent, which makes its post
   boosted-shaped) and run 3r in place of query 3. Each query run must return 0, and query 4 must
   return no rows. Any row is one the old code wrote in the window, and the new code cannot undo it by itself
   (`/boost` is 410 and the boost/unboost paths are gone): ship a follow-up migration that repeats the matching
   steps of this file (every step is idempotent). A post (queries 1, 1b): steps 1-2. A Drive folder (3r, 3a):
   steps 3-4. A BOOSTED deal, a deal-bound partner account or an unrevoked mapping (4, 5, 6): steps 1 and 5-7, in
   that order, because step 1 keys on the deal still being BOOSTED. Never fix it with a hand write. The new code
   refuses every such row meanwhile (enqueue, reschedule, retry, the overdue sweep and the worker's publish claim
   all refuse `premiumRail`, and create/update refuse BOOSTED), so nothing is sent while you do.

**Boosted retirement pre-flight (read-only, before the deploy).** Expected production figures are from the
2026-10-22 02:33 UTC read-only read; a figure marked "record" was not read, so write it down before the deploy.
After the deploy, every query below must return 0 (1c is a record, query 2 is skipped, 3r replaces 3, query 4
returns no rows, and the post log query returns the step-1 total instead).

```sql
-- STEP1 is step 1's own predicate, copied VERBATIM from the migration (the
-- static test prisma/__tests__/boosted-retirement-data-migration.test.ts fails
-- when the two drift). `next` is the status step 1 writes: CANCELLED, or
-- PUBLISHED / PARTIALLY_PUBLISHED for a post with a PUBLISHED target, which is
-- never cancelled. Queries 1, 1b, 1c, 1d and 2 start with it: paste the three
-- CTEs in front of each.
WITH shaped AS (
  SELECT p."id", p."status",
    EXISTS (SELECT 1 FROM "PostTarget" s
            WHERE s."scheduledPostId" = p."id" AND s."status" = 'PUBLISHED') AS published,
    NOT EXISTS (SELECT 1 FROM "PostTarget" s
                WHERE s."scheduledPostId" = p."id" AND s."status" <> 'PUBLISHED') AS all_published,
    EXISTS (SELECT 1 FROM "PostTarget" s
            WHERE s."scheduledPostId" = p."id"
              AND (s."status" = 'PUBLISHED' OR s."providerPostId" IS NOT NULL
                OR s."platformPostId" IS NOT NULL OR s."publishedAt" IS NOT NULL)) AS went_out,
    EXISTS (SELECT 1 FROM "SwelloOperation" o
            WHERE o."scheduledPostId" = p."id"
              AND (o."remotePostedAt" IS NOT NULL OR o."remoteStatus" = 'posted'
                OR (o."action" IN ('SCHEDULE', 'PATCH')
                  AND o."state" NOT IN ('REFUSED', 'CANCEL_CONFIRMED')
                  AND (o."remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress')
                    OR (o."remoteStatus" IS NULL AND o."remoteScheduledFor" > now()))
                  AND NOT EXISTS (SELECT 1 FROM "SwelloOperation" c
                                  WHERE c."scheduledPostId" = o."scheduledPostId"
                                    AND c."accountMappingId" = o."accountMappingId"
                                    AND c."action" = 'CANCEL' AND c."state" = 'CANCEL_CONFIRMED'
                                    AND c."createdAt" >= o."createdAt")))) AS at_swello
  FROM "ScheduledPost" p
  WHERE p."status" IN ('SCHEDULED', 'PENDING_APPROVAL', 'REJECTED', 'PUBLISHING')
    AND (p."premiumRail" = true
      OR p."publishTransport" IN ('SWELLO', 'SWELLO_PENDING')
      OR EXISTS (SELECT 1 FROM "PostTarget" s JOIN "ConnectedAccount" a ON a."id" = s."connectedAccountId"
                 WHERE s."scheduledPostId" = p."id"
                   AND (s."swelloUseAccountDefaults" = true
                     OR s."igFacebookCrosspost" IS NOT NULL
                     OR a."provider" = 'PARTNER'
                     OR (btrim(a."accessToken", E' \t\r\n') = ''
                       AND a."campaignId" IN (SELECT "id" FROM "Campaign" WHERE "fulfilment" = 'BOOSTED')))))
), moved AS (
  SELECT "id",
    CASE WHEN NOT published THEN 'CANCELLED' WHEN all_published THEN 'PUBLISHED' ELSE 'PARTIALLY_PUBLISHED' END AS next
  FROM shaped
  WHERE NOT at_swello AND ("status" <> 'PUBLISHING' OR NOT went_out)
), step1 AS (
  SELECT "id", next FROM moved
)
-- 1. Open boosted-shaped posts step 1 moves, by the status it writes. The
--    2026-10-22 read (on the narrower first predicate) found 65 SCHEDULED + 8
--    PENDING_APPROVAL = 73, 0 with a job, 0 in the future, 71 with no target.
--    Record the REJECTED, PUBLISHING and the target-only rows this predicate
--    adds, and every row whose next is PUBLISHED or PARTIALLY_PUBLISHED (a post
--    that published a target; expect 0).
SELECT p.status, s1.next, count(*) AS posts,
       count(*) FILTER (WHERE p."publishJobId" IS NOT NULL) AS with_job,
       count(*) FILTER (WHERE p."scheduledAt" > now()) AS future,
       count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM "PostTarget" t WHERE t."scheduledPostId" = p.id)) AS no_target,
       count(*) FILTER (WHERE p."premiumRail" IS NOT TRUE
                          AND p."publishTransport" IS DISTINCT FROM 'SWELLO'
                          AND p."publishTransport" IS DISTINCT FROM 'SWELLO_PENDING') AS target_only
FROM "ScheduledPost" p JOIN step1 s1 ON s1."id" = p.id
GROUP BY p.status, s1.next;
-- 1b. Their targets that step 1 cancels (record).
SELECT count(*) FROM "PostTarget" t
WHERE t."scheduledPostId" IN (SELECT id FROM step1)
  AND t.status IN ('SCHEDULED', 'PENDING_APPROVAL', 'PUBLISHING', 'REJECTED');
-- 1c. Boosted-shaped open posts step 1 KEEPS (record; expect 0): any row AT SWELLO
--     (a Swello operation saw it post, or Swello may still publish it), and a
--     PUBLISHING row whose target published or carries a remote id (went_out).
--     Built from step 1's own `shaped`, so it holds every row step 1 leaves alone,
--     the target-only shapes included. Nothing finishes them any more: look each
--     one up at Swello by remotePostId and report it. Not part of the post-deploy
--     re-check.
SELECT s.id, s.status, s.went_out, s.at_swello, p."publishTransport", p."premiumRail"
FROM shaped s JOIN "ScheduledPost" p ON p.id = s.id
WHERE s.id NOT IN (SELECT id FROM step1);
-- 1d. Step-1 posts with work still out (expect 0). An open paid edit (planned or
--     batch EditRequest AVAILABLE / CLAIMED): the runtime cancel refuses these
--     (EDITOR_ACTIVE), so let the editor finish or settle the request first. A
--     Sheet handoff (SHEET_PENDING / SHEET_WRITTEN): staff may still post it by
--     hand, and the write-back sweep alerts on a CANCELLED SHEET_WRITTEN row, so
--     have staff strike the Sheet row first.
SELECT p.id, p."publishHandoff",
       EXISTS (SELECT 1 FROM "EditRequest" e WHERE e."scheduledPostId" = p.id
                 AND e.status IN ('AVAILABLE', 'CLAIMED')) AS planned_edit_open,
       EXISTS (SELECT 1 FROM "EditRequest" e WHERE e.id = p."batchEditRequestId"
                 AND e.status IN ('AVAILABLE', 'CLAIMED')) AS batch_edit_open
FROM "ScheduledPost" p
WHERE p.id IN (SELECT id FROM step1)
  AND (p."publishHandoff" IN ('SHEET_PENDING', 'SHEET_WRITTEN')
    OR EXISTS (SELECT 1 FROM "EditRequest" e WHERE e."scheduledPostId" = p.id AND e.status IN ('AVAILABLE', 'CLAIMED'))
    OR EXISTS (SELECT 1 FROM "EditRequest" e WHERE e.id = p."batchEditRequestId" AND e.status IN ('AVAILABLE', 'CLAIMED')));
-- 2. Targets whose leftover Swello columns step 2 clears (record), with step 1's
--    posts excluded, as the migration does.
SELECT count(*) FROM "PostTarget" t JOIN "ScheduledPost" p ON p.id = t."scheduledPostId"
WHERE t.status NOT IN ('PUBLISHED', 'FAILED', 'CANCELLED')
  AND p.status NOT IN ('PUBLISHED', 'PARTIALLY_PUBLISHED', 'FAILED', 'CANCELLED')
  AND p.id NOT IN (SELECT id FROM step1)
  AND (t."igFacebookCrosspost" IS NOT NULL OR t."swelloUseAccountDefaults" IS NOT NULL
       OR t."swelloTrialReel" IS NOT NULL OR t."tiktokSoundUrl" IS NOT NULL);
-- 3a. Boosted-rail Drive folders whose posting accounts step 3 empties (record). Run
--     it BEFORE query 3's step: it keys on premiumRail and fulfilment, which steps 4
--     and 6 clear.
SELECT count(*) FROM "DriveWatchFolder" f JOIN "Campaign" c ON c.id = f."campaignId"
WHERE c.fulfilment = 'BOOSTED' AND f."premiumRail" IS DISTINCT FROM false
  AND cardinality(f."postToAccountIds") > 0;
-- 3. Drive folders with Swello intent (record).
SELECT count(*) FROM "DriveWatchFolder"
WHERE "premiumRail" IS NOT NULL OR "igFacebookCrosspost" IS NOT NULL OR "swelloUseAccountDefaults" IS NOT NULL
   OR "swelloTrialReel" IS NOT NULL OR "tiktokSoundUrl" IS NOT NULL;
-- 3r. After the deploy only, IN PLACE OF query 3: Drive folders with REAL Swello
--     intent (expect 0). The new code itself writes "swelloUseAccountDefaults" =
--     false on every native TikTok save (lib/swello/drive-settings.ts), so query 3
--     goes non-zero on ordinary use and is not a re-check.
SELECT count(*) FROM "DriveWatchFolder"
WHERE "premiumRail" IS NOT NULL OR "igFacebookCrosspost" IS NOT NULL OR "swelloUseAccountDefaults" = true
   OR "swelloTrialReel" IS NOT NULL OR "tiktokSoundUrl" IS NOT NULL;
-- 4. Accounts step 4 detaches (record), and the token-bearing ones it keeps bound.
SELECT ("provider" = 'PARTNER' OR btrim("accessToken", E' \t\r\n') = '') AS detached, count(*)
FROM "ConnectedAccount"
WHERE "campaignId" IN (SELECT id FROM "Campaign" WHERE fulfilment = 'BOOSTED')
GROUP BY 1;
-- 5. BOOSTED deals. Expect 11: 6 active, 5 archived.
SELECT count(*) AS boosted, count(*) FILTER (WHERE "archivedAt" IS NULL) AS active,
       count(*) FILTER (WHERE "boostedAt" IS NULL) AS no_boosted_at
FROM "Campaign" WHERE fulfilment = 'BOOSTED';
-- 6. Unrevoked Swello creator mappings. Expect 12.
SELECT count(*) FROM "SwelloCreatorMapping" WHERE "revokedAt" IS NULL;
-- 7. Swello schedules still live at Swello. Step 1 leaves such a post as it is,
--    and the runtime close-out refuses it (lib/swello/cancel-pending.ts, the same
--    rule), so a schedule Swello accepted never hides under a local CANCELLED. But
--    nothing cancels it at Swello either. Expect 0 (the 2026-10-22 read, on the
--    narrower future-time-only rule, found the 2 future schedules already
--    cancelled at Swello; record what this one finds). Any row: cancel it at
--    Swello first, then rerun this query.
--    LIVE is a non-terminal remote status ('scheduled', 'queued', 'assigned',
--    'in progress') whatever remoteScheduledFor says, or a never-observed schedule
--    still in the future. A terminal status ('posted', 'failed', 'cancelled') is
--    not live, so once the old status sync (still running until the deploy)
--    observes your Swello-side cancel, the row drops out. A schedule counts as
--    cancelled by Ripple only when a CANCEL for the SAME account mapping, made
--    after it, reached CANCEL_CONFIRMED: operations are per account, so one
--    account's cancel never hides another's live schedule.
SELECT o."scheduledPostId", p.status, o."accountMappingId", o.state, o."remoteStatus", o."remotePostId", o."remoteScheduledFor"
FROM "SwelloOperation" o JOIN "ScheduledPost" p ON p.id = o."scheduledPostId"
WHERE o.action IN ('SCHEDULE', 'PATCH')
  AND o."remotePostedAt" IS NULL
  AND o.state NOT IN ('REFUSED', 'CANCEL_CONFIRMED')
  AND (o."remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress')
    OR (o."remoteStatus" IS NULL AND o."remoteScheduledFor" > now()))
  AND NOT EXISTS (SELECT 1 FROM "SwelloOperation" c
                  WHERE c."scheduledPostId" = o."scheduledPostId"
                    AND c."accountMappingId" = o."accountMappingId"
                    AND c.action = 'CANCEL' AND c.state = 'CANCEL_CONFIRMED'
                    AND c."createdAt" >= o."createdAt");
-- After the deploy only: the post log rows step 1 wrote (expect the step-1 total).
SELECT count(*) FROM "PostLog" WHERE message = 'Boosted posting has ended';
```

Stop if step 1 shows a post with a job or in the future and nobody has looked at it, if step 1 shows a post whose
`next` is PUBLISHED or PARTIALLY_PUBLISHED and nobody has checked its live target, if step 5 is not 11, if
query 1c returns a row nobody has looked up at Swello, if query 1d returns a row whose edit or Sheet row is still
out, or if query 7 returns a row nobody has cancelled at Swello.

`20261019120000_campaign_boost_unpaid_at` adds one nullable column, `Campaign.boostUnpaidAt TIMESTAMP(3)`, with
`ADD COLUMN IF NOT EXISTS`, no default and no backfill. The daily boosted charge sweep stamps it instead of switching an
unpaid deal to normal posting, and Boosted posting on the deal is blocked while it is set.

The now-applied `20261019100000_attach_kent_snapchat_krea` came with #1817 (data only: Kent's @kenthustles Snapchat on
the Krea deal; applied 2026-10-19 12:59:18 UTC).

The now-applied `20261018050000_platform_snapchat` (one `ALTER TYPE "Platform" ADD VALUE 'SNAPCHAT'`) and
`20261018050100_swello_trial_reel` (three nullable booleans) came with #1814 (applied 2026-10-19 07:02:35 UTC).

The now-applied `20261018040000_turn_on_invo_drive_tiktok_defaults` came with #1811 (data only: one Drive folder got
its TikTok account with account defaults; applied 2026-10-18 03:42:44 UTC).

The now-applied `20261017180000_swello_operation_facebook_skip` came with #1807 (one nullable TEXT column,
`SwelloOperation.facebookSkip`, no default and no backfill; applied 2026-10-17 09:54:55 UTC).

The now-applied `20261017120000_backfill_swello_published_posted_phase` came with #1803 (data only: Swello-published
posts the creator never touched moved to `creativePhase = 'POSTED'`; 11 posts, finished 2026-10-17 06:10:27 UTC).

The now-applied `20261017000000_user_youtube_direct_banner_dismissed` came with #1788 (one additive boolean,
`User.youtubeDirectBannerDismissed`, default false, no backfill).

The now-applied `20261013000000_user_discord_rejoin_banner_dismissed` came with #1776 (one additive boolean,
`User.discordRejoinBannerDismissed`, default false, no backfill).

The now-applied `20261012230000_repair_boosted_drive_youtube_consent` came with #1774. It matched zero rows: the 16 posts it
targeted were cancelled through the per-post API at 23:49 UTC, before it ran.

`20261012210000_boosted_facebook_crosspost_default_on` is data only: it turns Facebook cross-posting ON for every existing
BOOSTED deal (owner 2026-10-12: "it should be enabled be defulat and be opt
out"), reversing the OFF backfill of `20261012180000_campaign_boosted_facebook_crosspost`. Creators opt out on the deal page.
NORMAL rows and existing post targets are untouched.

`20261012200000_scheduled_post_editor_handoff_note` adds one nullable TEXT column, `ScheduledPost.editorHandOffNote`: the
creator's optional note to a named editor on a hand-off. Additive, no default,
no backfill.

The now-applied `20261012180000_campaign_boosted_facebook_crosspost` adds `Campaign.boostedFacebookCrosspost` (BOOLEAN NOT NULL DEFAULT true),
the deal-level default for cross-posting boosted Instagram posts to the linked
Facebook Page. In the same migration, every existing BOOSTED deal is set to false
unless an admin had already turned cross-posting on for its live partner
Instagram account. So existing deals keep today's behaviour (and price), and new
deals start ON. No other row changes.

The now-applied `20261012140000_user_discord_link_deadline_banner_dismissed` adds one boolean column, `User.discordLinkDeadlineBannerDismissed`
(NOT NULL DEFAULT false), for the dismissable "connect your Discord by
October 15" banner. Additive, no backfill, no existing row changes behaviour.

The now-applied `20261006060000_swello_creator_shared` drops the UNIQUE index on
`SwelloCreatorMapping.remoteCreatorId` and adds a plain index, so one Swello
creator can back several boosted deals. It touches no rows. `DROP INDEX` and
`CREATE INDEX` (not `CONCURRENTLY`) take a brief lock on `SwelloCreatorMapping`,
a table of about 10 rows, so the apply can queue behind a long transaction on
that table.

The now-applied `20261006000000_creator_expenses` adds one table, `Expense` (a creator's own bookkeeping
for the Finances profit view: amount in cents, a calendar day, a category, an
optional note, an optional deal link, and an optional monthly repeat), two
indexes and FKs to `User` (cascade) and `Campaign` (set null). RLS enabled,
`anon` and `authenticated` revoked, no policy. No backfill, no existing row
touched, so it cannot fail on apply. Display only: it feeds no payout.

The now-applied `20260927150000_discord_format_digest` adds one table,
`DiscordFormatDigest`, with RLS and no backfill.

The now-applied `20260924120000_multi_video_edit_requests` adds immutable `EditRequest.videoCount` (default 1),
`deliveredVideoCount` (default 0), indexed delivery slots, and nullable prior
cut snapshots on revisions. It sets the finished count to 1 and backfills a
first slot for the 21 requests with a delivered path. It does not reprice their
credits or editor earnings. The new `EditRequestDelivery` table enables RLS and
revokes `PUBLIC`, `anon`, and `authenticated` access, with no client policy;
the Prisma table owner retains server access. Review the 21-row backfill and
repeat §6 before any application. Application and live verification are pending.

The following paragraphs are historical descriptions, not the current pending list.

The now-applied `20260917000000_user_welcome_video_seen_at` adds one nullable
`"User"."welcomeVideoSeenAt" TIMESTAMP(3)` for the first-visit welcome video
popup. No default, no backfill, cannot fail on apply.

The now-applied `20260913180000_analytics_account_link` migration adds only the backend-owned `AnalyticsAccountLink` audit
table, its indexes and restrictive foreign keys. It enables RLS in the same
migration and adds no client policy, backfill, deletion, payment mutation or
provider call. The prior referral cash-only defaults migration and earlier
Facebook analytics migrations are applied. The paragraphs below are historical
descriptions, not a current pending list.

The already-applied `20260913000000_boosted_facebook_crosspost_default` migration added only
`ConnectedAccount.boostedFacebookCrosspost BOOLEAN`, nullable and without a default
or backfill. NULL is unknown, false is explicit off, and true is opt-in for new
Boosted Instagram targets. It does not change provider-observed Facebook linkage
or existing posts. Its successful production application was verified in the
2026-09-13 12:43 UTC inventory; do not apply it again.

These add nullable/defaultless TikTok sound columns to `PostTarget` and
`DriveWatchFolder`, nullable warning evidence to `SwelloOperation`, the
backend-only `SwelloConfirmationAttempt` journal with unique attempt/operation/
idempotency keys and an operation FK, and nullable Facebook capability/consent
columns on `SwelloAccountMapping`, `PostTarget`, and `DriveWatchFolder`.
The journal enables RLS and revokes client-role grants without adding client
policies; backend owner/bypassrls access follows the existing Swello journal.
There is no backfill or destructive DDL. The manual YouTube batch adds no migration.
No database was queried or migrated for this candidate inventory update.
Before deployment, verify the live pending set and checksums, apply through the
approved migration process, verify client-role denial and backend journal access,
and regenerate the application/worker clients before claiming the rollout live.

The applied `20260909200000_swello_tiktok_account_defaults` migration added one nullable, defaultless BOOLEAN named
`swelloUseAccountDefaults` to each of `PostTarget` and `DriveWatchFolder`.
It has no backfill, deletion, grant or policy change. Existing NULL values are
not consent. It changes no existing post, schedule, credits, media or provider
dispatch flags. The Drive field is preparatory; Drive UI/worker wiring is not
part of this batch. The existing production Prisma migration step applied it
at 2026-09-10 00:16:27 UTC; do not manually replay it.
Migration SHA256: `89608fb7bbea33513029fa02751099a0cc25c6d4f5fea36921d2555dce783d93`.

The read-only comparison at 2026-09-10 00:29 UTC found all 165 baseline names
in the successful, non-rolled-back history and zero unresolved failures. The
production ledger has 373 successful rows; that is not the number of directories
in this checkout. Both consent columns were read back as nullable BOOLEAN with
no default and the migration checksum matches. The paused
`20260908193000_editor_handoff_marker` and separate Facebook migration are not applied. Historical
verification identified five older migration file checksums that differ
from their recorded history: `20260809140000_discord_user_link`,
`20260820180000_editor_workflow_and_identity`, `20260822120000_batch_operation`,
`20260822130000_discord_member_provisioning`, and
`20260902120000_public_creator_yt_channel_id`. These predate this change; do not
rewrite their history or replay them. Pin and verify the new checksum
and exact pending set before deployment, then read back completion.

### Historical migration repairs and pre-launch snapshots

Everything below until §2 records the earlier V2 migration history. Its old
counts and pending lists are superseded by the current snapshot above. The
repair notes and destructive guards are preserved for audit and recovery.

⚠️ **UPDATED BY THE `v2/catchup` MERGE (2026-08-26) — RE-RUN §6's PRE-FLIGHT BEFORE
DEPLOYING.** Merging `origin/main` brought ELEVEN production migration directories onto
this branch (`20260818120000_course_kind_recorded_calls`,
`20260818200000_org_editors_exclusive`,
`20260818210000_auto_editing_toggle_and_editor_delivery`,
`20260819174054_post_edit_assets`, `20260820030443_remove_ultra_plan_and_editor_pool`,
`20260820180000_editor_workflow_and_identity`, `20260822120000_batch_operation`,
`20260822130000_discord_member_provisioning`,
`20260823120000_community_opportunity_image_url`,
`20260823180000_banner_dismissal_per_user`, `20260824200000_user_marketplace_profile`).
They shipped on `main`, so they are ALREADY APPLIED in production and are **not** added to
the pending list below — which is why the total moved and the pending set did not.

⛔ **AND THREE OF THEM COLLIDE WITH PENDING V2 MIGRATIONS.** `editor_workflow_and_identity`,
`batch_operation` and `discord_member_provisioning` unconditionally `CREATE TABLE` /
`CREATE INDEX` / `ADD COLUMN` for objects that EARLIER-timestamped, still-pending V2
migrations also create (`20260730010000_editor_marketplace`,
`20260815100000_editor_org_applications`,
`20260814120000_editor_self_signup_and_batch_operation`,
`20260803090000_discord_member_provisioning`). `prisma migrate deploy` applies unapplied
migrations in lexicographic order, so the pending V2 ones run AFTER production already has
those objects and will fail with "already exists". This MUST be resolved (idempotent DDL,
or a squash/baseline) before this branch is deployed. Pinned by
`prisma/__tests__/migration-apply-order.adversarial.test.ts`.

⚠️ **AND THE `IF NOT EXISTS` GUARDS THAT "RESOLVED" IT ARE WHAT BROKE THE DEPLOY.**
`IF NOT EXISTS` guards an object's NAME and never its SHAPE. Production applied MAIN's
authoring of `EditorProfile` and `BatchOperation`, so the earlier-sorting V2 `CREATE TABLE
IF NOT EXISTS` for each one silently no-ops — and the statements after it in the SAME file
then reference columns that were never created. A loud collision became a silent
divergence, and the chain stopped deploying at all:

| where | code | what |
|---|---|---|
| `20260730010000_editor_marketplace:74` | `42703` | `column "globalScope" does not exist` |
| `20260731140000_delete_ultra_plan_tier:48` | `22P02` | `invalid input value for enum "Plan": "ULTRA"` — main's `20260820030443` rebuilt the enum without the label, and Postgres coerces the literal at PARSE time, so it raises with zero matching rows |
| `20260902120000_public_creator_yt_channel_id` | `42701` | the column was applied to production BY HAND on 2026-09-03 with no `_prisma_migrations` row, so a plain `ADD COLUMN` re-runs against a database that has it |

⚠️ **THE LEDGER HALF OF THAT ROW IS NOW FIXED, THE CODE HALF STILL MATTERS.** Later on
2026-09-03 the owner ran `prisma migrate resolve --applied` for BOTH hand-applied names
(`20260902120000_public_creator_yt_channel_id`, `20260903120000_connected_account_boosted_scan`),
so production carries 0 failed or blocking rows and now reports **47 pending**, first
`20260730000000_hyper_credits`. This document's list says 51 because it is derived from
`origin/main` rather than from the ledger, and the gap is exactly four: those two resolved
names, plus the two repair migrations this branch adds. `ADD COLUMN IF NOT EXISTS` stays on
20260902120000 regardless — the resolve fixed one instance, not the class, and out-of-band
DDL has happened on this database more than once.
| `BatchOperation.flow` | `23514` | deploy-time GREEN, runtime broken — two CHECKs on one column INTERSECT to production's narrow two-value list, so `batch-post` and `draft-create` cannot be written |
| `BatchOperation.editRequestId` | `P2022` | deploy-time GREEN, runtime broken — `schema.prisma` declares the column, the client names it in every `RETURNING`, and nothing on the production path creates it |

**`prisma/__tests__/migration-apply-order.adversarial.test.ts` passes all five**, because it
is a regex parse that models an EMPTY database, and every one of these needs production's
ACTUAL applied state to appear. That gap is now closed by
`integration/migration-chain-replay.integration.test.ts`, which builds a scratch Postgres
from `origin/main`'s migration set (with main's OWN file contents — several already-applied
files were later edited on this branch, and `migrate deploy` never re-runs them), replays
this branch's pending set on top, and asserts a clean `migrate diff` plus a behavioural
probe of the `flow` CHECKs. It asserts the empty-database case too, so a repair aimed at
production cannot break a fresh install. Run it with:

```bash
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ripple_integration_test?schema=public \
  npx vitest run --config vitest.integration.config.ts integration/migration-chain-replay.integration.test.ts
```

**The two new entries in the pending list below are that repair:**

- **`20260730005000_repair_editor_profile_and_batch_operation_shape`** — adds the four
  `EditorProfile` columns (`globalScope`, `active`, `grantedByUserId`, `grantedAt`) and
  `BatchOperation.editRequestId` with `ADD COLUMN IF NOT EXISTS`, sorting BEFORE
  `20260730010000_editor_marketplace` so its index has the columns it needs. Every `ALTER`
  sits inside an `information_schema` table-existence guard: on a FRESH database neither
  table exists yet at this point in the chain, and `ADD COLUMN IF NOT EXISTS` still raises
  `42P01` on a missing TABLE. No-op from empty, repair against production.
- **`20260903130000_batch_operation_flow_check_widen`** — `DROP CONSTRAINT IF EXISTS` +
  re-add `BatchOperation_flow_check` with all four flows. Sorts LAST because both CHECKs
  must exist before they can be reconciled. ⚠️ The widening written into
  `20260822120000_batch_operation` on 2026-08-26 does NOTHING on production: that migration
  is already applied, and `migrate deploy` does no checksum validation, so the edit is dead
  text there. Only a new, unapplied migration can move an applied constraint.

⚠️ **ONE APPLIED MIGRATION WAS EDITED, AND IT COULD NOT BE AVOIDED.** The `22P02` above
fires INSIDE `20260731140000_delete_ultra_plan_tier`, so no earlier migration can reach it.
Both of its `UPDATE`s now run through `EXECUTE` inside a `DO $$` block that first tests
`'ULTRA' = ANY (enum_range(NULL::"Plan"))` — dynamic SQL is not parsed unless it is
executed, so the literal is never coerced on a database that no longer has the label. This
changes the file's checksum: anyone who applied it locally gets `P3006` on their next
`prisma migrate dev` and recovers with
`npx prisma migrate resolve --applied 20260731140000_delete_ultra_plan_tier`. Production is
unaffected by the edit itself, because `migrate deploy` does not validate checksums.

The historical pre-rollout branch had **148** migration directories (98 at this doc's
original 2026-08-15/16 verification; `20260816100000_creator_roadmap_overrides`,
`20260816110000_campaign_messaging_guild_unique`, `20260817090000_editor_application_answers`,
`20260817120000_edit_request_issue`, `20260818090000_drive_watch_folder_premium_rail`,
`20260815120000_membership_personal_brand`, `20260818120000_editor_earning_forfeit`,
`20260817090000_user_v1_migration_marker` and
`20260819120000_campaign_partner_call_booked_at` and
`20260820120000_user_editors_may_work_outside`
landed after, from ten separate branches merged
independently — all additive to the DATA (⚠️ `editor_earning_forfeit` is the one that is
NOT additive in DDL — see its note below), see each migration's own header — and all unapplied
like the rest of this list, so they are added below rather than re-triggering a full
re-verification). `membership_personal_brand`'s timestamp lexically precedes several
already-listed entries, so despite landing LAST it sorts into the MIDDLE of the pending
list below — that list is disk/lexical order (what `prisma migrate deploy` actually uses),
not landing order.

⚠️ **2026-08-31 — 132 → 133: `20260831120000_video_cover_image`, from the
`origin/main` forward-merge. NOT pending for the V2 cutover.** It arrived with
main #1579 ("let creators choose a video cover image") and therefore ships to
production on **main's own deploy**, ahead of and independently of this cutover —
so it is deliberately absent from §1's pending list below. By the time the V2
deploy runs, production already has it. It adds two nullable columns to `Video`
(`coverImagePath` TEXT, `coverFrameMs` INTEGER), no default and no backfill, so
it is additive and cannot fail on apply in either order.

⚠️ **2026-08-27, later still — a seventeenth directory (126 → 127):
`20260827160000_editor_country_and_locale`. This one IS pending.** The editor's country and
UI language, behind the language selector on the editor side (owner: *"add a language
selector in settings, hindi, tagalog, indonesian, and pakastani that trnaslates everythign
to their lagnguage on editing side"* and *"when theyre creating their eidtor account they
should choose where theyre from"*). TWO statements, both
`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS` — `"editorCountry" TEXT` and
`"editorLocale" TEXT`.

⚠️ **2026-08-28 — an eighteenth directory (127 → 128):
`20260828120000_creator_roadmap_display_stamps`. This one IS pending.** The creator
onboarding page's celebrate-once stamp and its dismissal (owner: *"When onboarding
finishes, the page should Throw up confetti or something when you go back to it and then
there should be a button to basically dismiss onboarding or something That gets rid of the
page"*). TWO statements, both `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS` —
`"roadmapCelebratedAt" TIMESTAMP(3)` and `"roadmapDismissedAt" TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Both nullable, no default, no index, no constraint and no FK, so
they cannot reject a pre-existing row. NULL is the correct state for every row that exists
today ("never celebrated" / "not dismissed"), which is why there is no backfill. Neither
column is a completion flag: the roadmap's steps stay live predicates and these two are
read after the roadmap is built.

⚠️ **2026-08-29 — a nineteenth directory (128 → 129):
`20260829120000_editor_onboarding_dismissed`. This one IS pending.** The EDITOR mirror of
the stamp directly above (owner: *"all this stuff for the onboarding for editors should be
on a separate onboarding page ... After the editor completes the onboarding they should be
able to dismiss the page and it should disappear"* and *"it should be in the nav bar"*).
ONE statement: `ALTER TABLE "EditorProfile" ADD COLUMN IF NOT EXISTS
"onboardingDismissedAt" TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint and no FK, so it
cannot reject a pre-existing row. NULL ("not dismissed") is correct for every row that
exists today, which is why there is no backfill. It is NOT a completion flag —
`"onboardingCompletedAt"` stays the truth for the acknowledged brief and the roadmap's
Discord / PayPal / tax steps stay live predicates. The column is read in exactly one place,
`GET /api/editor/onboarding`, AFTER the roadmap is built, so it cannot reach the claim gate
or the payout gate.

⚠️ **2026-08-31 — a twenty-first directory (130 → 131):
`20260831130000_video_clips_deleted_at`. This one IS pending.** Clip retention (owner:
*"video clips should not stay in S3 forever after posting ... delete them after the video has
already been posted"*). ONE statement: `ALTER TABLE "Video" ADD COLUMN "clipsDeletedAt"
TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint and no FK, so it
cannot reject a pre-existing row. NULL means "the object is still in S3", which is the honest
value for every existing row and is also what makes `worker/clip-retention-sweep.ts` start
from a clean slate rather than believing a decade of history was already swept.

⚠️ **2026-09-01 — a twenty-third directory (133 → 134):
`20260901090000_v2_loyalty_claimed_at`. This one IS pending.** The pre-V2 loyalty discount
(owner: *"give them discount on the plans like 30% off ... for the first month since they were
with us before v2"*). ONE statement:
`ALTER TABLE "User" ADD COLUMN "v2LoyaltyClaimedAt" TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint, no FK and no
backfill. NULL means "never claimed the 30%", which is the correct value for every existing
row — including the merge-day cohort this discount exists for. Nothing reads the column until
`STRIPE_V2_LOYALTY_COUPON_ID` is set, so applying it early changes no behaviour.

⚠️ **2026-09-02 — a twenty-fifth directory (137 → 138):
`20260902120000_public_creator_yt_channel_id`. This one IS pending. So is
`20260903120000_connected_account_boosted_scan` (2026-09-03): one nullable, defaultless
`TIMESTAMP(3)` on `ConnectedAccount`, `boostedScanCompletedAt` — the marker that a boosted
YouTube handle's FULL uploads history has been walked once, after which
`worker/boosted-youtube-refresh.ts` bounds every scan by the deal's view-freeze window.
ADD COLUMN IF NOT EXISTS, no index, no constraint, no FK and NO BACKFILL: NULL ("the full
walk has not happened yet") is correct for every existing row, so it cannot fail on apply.
The cost of NULL everywhere is one extra full channel walk per boosted YouTube handle,
once.** The permanent YouTube
`UC…` channel id for a `PublicCreator` row, written by the new YouTube Data API v3 source
(`lib/scrape/youtube-inspiration.ts`). ONE statement:
`ALTER TABLE "PublicCreator" ADD COLUMN "ytChannelId" TEXT`.

Why it exists: a YouTube `PublicCreator.username` holds the channel TITLE, not a handle (the
OAuth callback stores `snippet.title`), and production measured one canonical title worn by
up to FIVE distinct real channels. Without a real id column every YouTube path had to skip
the row or risk attaching one channel's videos to another's. The channel id is that identity
— it is exactly the `platformUserId`-shaped column `lib/scrape/pfm-preferred.ts:49-52`
flagged as the correct fix.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint, no FK and no
backfill. NULL means "identity not yet resolved", which is the correct value for every
existing row, and the code treats NULL as "resolve it from a live lookup, or skip" — so this
migration is SAFE TO APPLY AHEAD OF THE CODE: nothing reads a null and no existing row
changes behaviour.

⚠️ **2026-09-03 — a twenty-sixth directory (139 → 140):
`20260903150000_edit_request_creator_set_null`. This one IS pending, and it is the only
one in this batch that changes an existing CONSTRAINT rather than adding a column.**
It makes `"EditRequest"."creatorUserId"` nullable and re-adds
`EditRequest_creatorUserId_fkey` with `ON DELETE SET NULL` instead of `ON DELETE CASCADE`,
so an editing request DETACHES from a creator who deletes their account rather than
cascading with them. Owner, 2026-09-03: *"creators should be able to delete their account
if they have no outstanding jobs pending, they can have editing jobs completed, fix the
relations"*.

Why it exists: the old pair could never complete. `EditorEarning.request` is
`ON DELETE RESTRICT` on purpose (an accrual is the record that an editor was paid), so
cascading a creator's requests ran straight into it and the whole DELETE failed with a
P2003 — after the account-delete route had already cancelled that user's Stripe
subscription. They lost the subscription and kept an account they could not delete.

⛳ **NO PRE-FLIGHT QUERY, BUT DO CHECK THE ORDER.** No backfill and no data change: every
existing row keeps the creator it has, and both statements are catalog-only (no table
rewrite). It MUST sort after `20260730010000_editor_marketplace`, which is what creates
`"EditRequest"` — the table does not exist on production yet, so an earlier timestamp
would fail on apply. The `1500` slot also leaves room ahead of it for the repair
migrations being authored on `v2/migration-repair`, which use earlier timestamps. Both
statements are guarded, so it is replayable.

⚠️ **2026-09-01 — a twenty-fourth directory (134 → 135):
`20260901120000_video_cover_crop`. This one IS pending.** How the creator framed their
chosen cover (owner: *"Yeah for The image covers allow zoom in"*, answering a creator who
could not adjust the still Instagram shows). ONE statement:
`ALTER TABLE "Video" ADD COLUMN "coverCrop" JSONB`.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint, no FK and no
backfill. NULL means "no crop", which is what every existing row means and is exactly the
framing those covers already publish with, so no live scheduled post changes behaviour.

⚠️ **2026-08-31 — a twenty-second directory (131 → 132):
`20260831140000_edit_request_asset_clips_deleted_at`. This one IS pending.** The second half
of the same ruling: the finished cut is ONE file, but the raw clips a creator hands an editor
are many and large, and they were being kept forever. ONE statement:
`ALTER TABLE "EditRequestAsset" ADD COLUMN IF NOT EXISTS "clipsDeletedAt" TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Same shape as the entry above — nullable, no default, no index,
no constraint, no FK, no backfill — and `IF NOT EXISTS`, so it is safe to replay. NULL means
"the object is still in S3", which is the honest value for every existing row.

⚠️ **2026-08-31 — a twentieth directory (129 → 130):
`20260831120000_drive_watch_folder_post_window`. This one IS pending.** The daily posting
window for a Drive watch folder (owner: *"the user should be able to select ... the hour time
frames every day"*). TWO statements, both `ALTER TABLE "DriveWatchFolder" ADD COLUMN`:
`"postWindowStartHour" INTEGER` and `"postWindowEndHour" INTEGER`.

⛳ **NO PRE-FLIGHT QUERY.** Both nullable, no default, no index, no constraint and no FK, so
neither can reject a pre-existing row. NULL on both is the SAFE direction and the historic
one: it means the 09:00-21:00 seed behaviour every existing folder already schedules, so no
folder changes what it posts on apply. The hours are wall-clock and are read in the folder's
EXISTING `timezone` column, so this adds no second source of truth about time.

⛳ **NO PRE-FLIGHT QUERY.** Both nullable, no default, no index, no constraint, no FK and no
backfill, so neither can fail on apply and neither changes an existing row's behaviour. NULL
is also the SAFE direction on both: a NULL language resolves to English, which is exactly
what every editor page renders today, and a NULL country reads as "never asked" rather than
as "United States". The columns are on `User` and not on `EditorProfile` because the existing
editor roster has no `EditorProfile` row at all.

⚠️ **2026-08-27, later still — a sixteenth directory (125 → 126):
`20260827140000_user_inspiration_visited_at`. This one IS pending.** The only signal
behind the new "Use the inspiration library" onboarding step (owner: *"use inspiration
library should be a step just checking out the inspriatoin library"*). ONE statement:
`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "inspirationVisitedAt" TIMESTAMP(3)`.

⛳ **NO PRE-FLIGHT QUERY.** Nullable, no default, no index, no constraint, no FK and no
backfill, so it cannot fail on apply and it cannot change a single existing row's
behaviour. NULL is also the SAFE direction: an un-stamped row reads as "has not opened
the library", leaving the step incomplete, rather than ticking a step nobody did. The
column is stamped first-wins on the first load of `/inspiration`
(`lib/creator/inspiration-visit.ts`), and the roadmap loader's read fails OPEN to null —
so the app deployed AHEAD of this migration shows every creator an incomplete step
instead of throwing P2022.

⚠️ **2026-08-27, later — a fifteenth directory (124 → 125):
`20260827120000_campaign_boost_requested_at`. This one IS pending.** The PENDING-BOOST
marker (owner: a UGC Deal created through the Boosted path must read as Boosted straight
away, instead of silently reverting to NORMAL because the partner-call gate refused the
charge). ONE statement: `ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS
"boostRequestedAt" TIMESTAMP(3)`.

⛔ **IT IS NOT MONEY, AND THAT IS THE PRE-FLIGHT ANSWER.** `BOOSTED_CAMPAIGN_WHERE` still
selects on `fulfilment` alone, so a boost-requested row is invisible to the plan-entitlement
count, the recurring charge sweep and the admin usage roll-up. Only `boostCampaign` flips
`fulfilment`, and it clears this column in the same statement. Nullable, no default, no
backfill — every existing row legitimately never requested a boost — so it cannot fail on
apply and carries no pre-flight query. Replayed from an empty database on 2026-08-27:
`migrate deploy` exit 0, a second `migrate deploy` exit 0, and `migrate diff --exit-code`
clean beyond the one known-permanent 64-character FK-name truncation.

⚠️ **2026-08-27 — a fourteenth directory (123 → 124):
`20260827090000_user_admin_capabilities`. This one IS pending.** Scoped admin privileges
(owner: *"allow me to create admin accounts with different priveledges"*, first consumer a
PARTNER admin). ONE statement: `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS
"adminCapabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`.

Strictly additive, and the EMPTY default is the part that matters: a full admin is still
`adminRole = 'ADMIN'`, the full-admin code path never reads this column, and there is no
backfill, so nothing an operator has to remember to run stands between the deploy and an
existing admin keeping their access. It cannot fail on apply and carries no pre-flight
query. Replayed from an empty database on 2026-08-27: `migrate deploy` exit 0, a second
`migrate deploy` exit 0, and `migrate diff --exit-code` clean beyond the one
known-permanent 64-character FK-name truncation.

⚠️ **2026-08-26, later still — a thirteenth directory (122 → 123):
`20260826230000_restore_edit_task_and_lite_plan`. This one IS pending.** It restores the
`EditTask` table and adds the `LITE` label to `enum Plan`, both of which
`20260820030443_remove_ultra_plan_and_editor_pool` removed on the main side while
`prisma/schema.prisma` kept declaring them. That earlier migration is already applied on
production and Prisma runs each migration exactly once, so it can never be un-run — a new,
later-sorting migration is the only way to reach the schema. `EditTask` is load-bearing for
`lib/editor/**` (the editor marketplace) and LITE is a live plan tier, so both belong.
Strictly additive: one enum label, one `CREATE TABLE IF NOT EXISTS`, five
`CREATE INDEX IF NOT EXISTS`, four `pg_constraint`-guarded FKs and RLS. Every statement is
a no-op on a database that already has the objects, so it cannot fail on apply and needs no
pre-flight query.

⚠️ **2026-08-26, later — the in-app bot-warmup product was DELETED on the owner's
ruling, adding a twelfth directory (121 → 122):
`20260826120000_drop_in_app_warmup_product`. This one IS pending.** It is four
`DROP TABLE IF EXISTS` (`WarmupTask`, `VaWarmupTask`, `WarmupEntitlement`, `VaTrendAlert`)
plus `DROP TYPE IF EXISTS "WarmupTaskStatus"`. All four tables measured ZERO rows on
production on 2026-08-08, so there is no data loss and no backfill. `IF EXISTS`
throughout, so it replays whether or not the earlier deletion landed.

Owner, 2026-08-26: auto-warmup means **Swello's phone farms on boosted campaigns** — that
product is untouched. What is deleted is the older Ripple-driven bot warmup, which the
owner says does not work. Do not confuse the two when reading the diff: `partnerManaged`
accounts, boosted campaigns and the Swello rail all survive.

⚠️ **2026-08-26 — `origin/main` was forward-merged into this branch and brought ELEVEN
more migration directories (110 → 121). NONE of them is pending.** They came from
production's own branch, so production has already applied every one, and the pending list
below is unchanged at 37. For the record, the eleven are:
`20260818120000_course_kind_recorded_calls`, `20260818200000_org_editors_exclusive`,
`20260818210000_auto_editing_toggle_and_editor_delivery`, `20260819174054_post_edit_assets`,
`20260820030443_remove_ultra_plan_and_editor_pool`,
`20260820180000_editor_workflow_and_identity`, `20260822120000_batch_operation`,
`20260822130000_discord_member_provisioning`,
`20260823120000_community_opportunity_image_url`,
`20260823180000_banner_dismissal_per_user`, `20260824200000_user_marketplace_profile`.

✅ **THREE OF THOSE ELEVEN USED TO MAKE AN EMPTY-DATABASE REPLAY FAIL. FIXED 2026-08-26
in `50d31d660`, and re-verified by an empty-database `prisma migrate deploy` (exit 0) after
this section's own migration landed.** For the record, what was wrong:
`20260820180000_editor_workflow_and_identity`, `20260822120000_batch_operation` and
`20260822130000_discord_member_provisioning` each unconditionally `CREATE TABLE` /
`CREATE INDEX` / `ADD COLUMN` objects that four EARLIER-timestamped migrations on this
branch already create, so on a fresh database the later one aborted with `already exists`.
Each of the three is now idempotent (`IF NOT EXISTS` / `pg_constraint` guards), which
changes no applied schema on production.
Production is unaffected (it applied main's copies first and will simply skip them), but
`prisma migrate reset`, a preview branch and CI seeding all work again. See
`prisma/__tests__/migration-apply-order.adversarial.test.ts`, which guards exactly this.

The historical pre-launch query of `_prisma_migrations` (287 rows, 281 distinct
`migration_name`s recorded `applied`) and diffing against those directory names:

**57 were pending at that historical snapshot**, in apply order (this is also filesystem/lexical order, which is what
`prisma migrate deploy` uses — Prisma does NOT reorder by dependency):

```
20260730000000_hyper_credits
20260730005000_repair_editor_profile_and_batch_operation_shape   ← ⚠️ UNBRICKS THE DEPLOY — see below
20260730010000_editor_marketplace
20260731130000_publish_handoff_and_editor_payout
20260731140000_delete_ultra_plan_tier
20260803090000_discord_member_provisioning
20260803090000_user_stripe_price_amount
20260803120000_edit_request_auto_edit_and_planner_link
20260803140000_publish_handoff_sheet_published
20260808120000_editor_job_digest_optout
20260808120000_partner_call_onboarding_gate
20260808150000_edit_request_trial_subsidy
20260808170000_delete_in_app_warmup_product   ← THE DESTRUCTIVE ONE — see §2
20260809120000_v2_pricing_ladder
20260810120000_campaign_boosted_at
20260811120000_editor_payout_destination_and_withdrawal_requests
20260812120000_editor_tax_forms
20260813120000_admin_account_connection
20260814120000_editor_self_signup_and_batch_operation
20260814130000_credit_amounts_decimal
20260815090000_credit_cycle_event_decimal
20260815100000_editor_org_applications
20260815110000_edit_request_batch_group
20260815120000_roadmap_step_progress_completed_by
20260815130000_discord_trending_drops_spine
20260816090000_edit_request_revision
20260816100000_creator_roadmap_overrides
20260816110000_campaign_messaging_guild_unique   ← ⚠️ PRE-FLIGHT QUERY REQUIRED — see below
20260817090000_editor_application_answers
20260817090000_user_v1_migration_marker
20260817120000_edit_request_issue
20260818090000_drive_watch_folder_premium_rail
20260818120000_editor_earning_forfeit   ← ⚠️ NOT PURELY ADDITIVE IN DDL — see below
20260819120000_campaign_partner_call_booked_at
20260820120000_user_editors_may_work_outside
20260826120000_drop_in_app_warmup_product     ← THE DESTRUCTIVE ONE, TOO — see §2
20260826230000_restore_edit_task_and_lite_plan
20260827090000_user_admin_capabilities
20260827120000_campaign_boost_requested_at
20260827140000_user_inspiration_visited_at
20260827160000_editor_country_and_locale
20260828120000_creator_roadmap_display_stamps
20260829120000_editor_onboarding_dismissed
20260831120000_drive_watch_folder_post_window
20260831130000_video_clips_deleted_at
20260831140000_edit_request_asset_clips_deleted_at
20260901090000_v2_loyalty_claimed_at
20260901120000_video_cover_crop
20260902120000_public_creator_yt_channel_id
20260903120000_connected_account_boosted_scan
20260903130000_batch_operation_flow_check_widen   ← ⚠️ UNBRICKS BATCH WRITES — see below
20260903150000_edit_request_creator_set_null
20260903170000_referral_reward_lite_cents
20260904120000_user_editing_visited_at
20260904140000_creator_roadmap_mode_and_step_progress
20260905000000_user_credits_finances_visited_at
20260905180000_creator_step_watched_lesson_ids
```

`20260820120000_user_editors_may_work_outside` is additive only: ONE NOT NULL
BOOLEAN on `User` (`editorsMayWorkOutside`) with DEFAULT true. Existing orgs stay
permissive — the default cannot reject a pre-existing row. No index, no constraint,
no FK and no backfill, so it cannot fail on apply and carries no pre-flight query.
It is the org switch that blocks NEW outside marketplace claims for seated editors;
in-flight jobs still finish.

`20260904140000_creator_roadmap_mode_and_step_progress` is additive, and it is the ONE
pending migration that WRITES TO EXISTING ROWS. It adds the `RoadmapMode` enum, the NOT NULL
`User.roadmapMode` column (DEFAULT 'SYSTEM'), and the `CreatorOnboardingStepProgress` table
with its unique index and its cascading FK — then runs ONE backfill,
`UPDATE "User" SET "roadmapMode" = 'MANUAL' WHERE "createdAt" < TIMESTAMP '2026-09-04 14:00:00'`,
which touches every account that existed at the cutover instant. Measured locally: the table
holds 224 `User` rows and the UPDATE set 222 of them to MANUAL; the 2 rows left on SYSTEM were
both created AFTER the cutover timestamp (the lane test account and one other), which is the
column's default and the correct answer for them. The counter-query
`count(*) WHERE "createdAt" < TIMESTAMP '2026-09-04 14:00:00' AND "roadmapMode" = 'SYSTEM'`
returns 0, which is the assertion worth re-running on production: not "how many rows moved",
but "did any pre-cutover account stay on SYSTEM".

⚠️ THE BACKFILL DIRECTION IS THE SAFETY ARGUMENT, not a detail. MANUAL is the LOOSER state:
those creators tick their own steps, are never nav-locked and are never bounced to /roadmap.
Getting it wrong the other way — leaving an existing paying creator on SYSTEM — would wall
them behind steps they finished months ago and behind videos that do not exist yet. It cannot
fail on apply (one enum, one defaulted column, one new table, one bounded UPDATE), and every
statement is guarded so an empty-database replay in either order succeeds.

`20260905000000_user_credits_finances_visited_at` is additive only: TWO nullable, defaultless
`TIMESTAMP(3)` columns on `User` (`creditsVisitedAt`, `financesVisitedAt`). No index, no
constraint, no FK and NO BACKFILL, so it cannot fail on apply and carries no pre-flight query.
They are the "did they go and look" signals behind the two onboarding steps the owner's videos
needed (2026-09-05: *"you might need to make more steps on onboarding for some of these"* —
`credits.mp4` and `finances.mp4`), stamped first-wins from each route's server layout. NULL
means "not yet", which is why there is no backfill: stamping existing rows would tick a step
for every creator who has never opened the page.

⚠️ IT IS A SEPARATE DIRECTORY FROM `20260904140000` DESPITE BEING THE SAME RULING. That
migration was already applied to local databases when these two columns were asked for, and
Prisma records a checksum: editing an applied migration is the `P3006` injury §5 of this
document already describes. Applied locally with `migrate deploy` (exit 0) rather than
`migrate dev`, which wanted to reset the whole dev database over unrelated pre-existing drift.

`20260905180000_creator_step_watched_lesson_ids` is additive only: ONE column on
`CreatorOnboardingStepProgress`, `watchedLessonIds TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`.
No index, no constraint, no FK and NO BACKFILL, so it cannot fail on apply and carries no
pre-flight query. It records WHICH of a step's lessons the creator has reached the end of,
which a step could not need until a step could carry more than one — owner, 2026-09-05, on the
"Set up your UGC deal" row: *"this is boosted vs normal posting video theres another video on
how to set up ugc deals thats what I was thinking to have, but you can have both videos
here"*.

⚠️ THE ABSENT BACKFILL IS THE COMPATIBILITY RULE, NOT AN OMISSION. A row written before this
column exists has `videoWatchedAt` set and the array EMPTY, and the builder reads that pair as
*"every lesson on this step is watched"* (`stepVideos`, lib/creator/onboarding-roadmap-shared.ts).
Backfilling would have to invent which lesson id an old row meant; not backfilling is exactly
what stops every creator who already finished a step's video from being asked to watch it
again on deploy day.

`20260819120000_campaign_partner_call_booked_at` is additive only: ONE nullable, defaultless
`TIMESTAMP(3)` on `Campaign` (`partnerCallBookedAt`). No index, no constraint, no FK and no
backfill — so it cannot fail on apply and carries no pre-flight query. It re-keys the partner
onboarding call from the USER to the CAMPAIGN (owner: *"book a call each time to connect
accounts on boosted campaigns"*). `User.partnerCallBookedAt` is deliberately **left in place
and left un-copied**: dropping it would destroy the record of who attested under the old rule,
and backfilling it forward onto campaigns would re-create the bug being fixed (one old booking
silently covering campaigns nobody ever discussed). Either way it is a no-op for existing
data — all 195 production campaigns are `NORMAL`, so not one is in scope for this gate.

⚠️ **`20260818120000_editor_earning_forfeit` is the only migration in this batch that DROPS
an existing constraint.** It replaces the plain `UNIQUE` on `EditorEarning."editRequestId"`
with a PARTIAL unique (`WHERE "forfeitedAt" IS NULL`), because editor pay now mints at CLAIM
and one request can legitimately accrue one row per editor over its life — at most one of
them LIVE. It is additive to the DATA (three nullable columns, no backfill, no row touched,
no column dropped), and every existing row has `forfeitedAt IS NULL`, so each one is its
request's live accrual and the new index admits all of them unchanged.

**It cannot fail on apply for a data reason**: the new index is created BEFORE the old one is
dropped, and it is strictly weaker than the constraint the data already satisfies. No
pre-flight query is required. The CHECK on `status` is widened by exactly one value
(`FORFEITED`) and two new CHECKs are added that no existing row can violate (both are
vacuous while `forfeitedAt IS NULL`).

⚠️ **It must not be re-ordered before `20260817120000_edit_request_issue`** — not for a
schema reason, but because the runbook's list is apply order and this one is the newest.

⚠️ **`20260816110000_campaign_messaging_guild_unique` is the one migration in this batch
that can FAIL ON APPLY against real data.** It creates a UNIQUE index on
`CampaignMessaging.guildId`, which was previously non-unique, so it aborts if production
holds two rows naming the same Discord guild. That failure is the SAFE direction (the
alternative is software silently choosing which of two orgs owns a server), but it stops
`prisma migrate deploy` mid-batch, so check BEFORE deploy day, not at 3am:

```sql
SELECT "guildId", count(*) FROM "CampaignMessaging"
 WHERE "guildId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
```

Zero rows ⇒ apply normally. Non-zero ⇒ decide by hand which org legitimately owns each
guild (the OAuth grant / the guild's Discord `owner_id` is the evidence) and disconnect
the other from its Ripple settings first. Do NOT delete rows blindly — the losing row also
carries that org's per-creator channel mappings.

**Local status at authoring time (2026-08-15):** run against the production clone
`ripple_dev` (docker `ripple-local-pg17`) — **0 duplicate rows**; 2 guild-bearing rows
total, 2 distinct guilds, 2 distinct orgs. That clone is a `pg_dump` of production, so
production was duplicate-free as of the clone's refresh — but the clone's age is not
pinned here, so the query above is still mandatory against live production before deploy.

Note `20260810120000_campaign_boosted_at` sits lexically *before* migrations production
already has applied (e.g. `20260810180000_weekly_goal_completed_by`) — parallel branches on
this repo interleave timestamps, so "pending" is a genuine set difference against
`_prisma_migrations`, not just "everything after some cutoff date." Re-verify with the
query in §6, don't eyeball dates.

I scanned every one of the 25 for destructive SQL (`DROP TABLE|COLUMN|TYPE|CONSTRAINT`,
`TRUNCATE`, `RENAME`). Two other findings, neither of which changes the hold-back plan.
(The 26th, `20260816100000_creator_roadmap_overrides`, added after this scan: one

`ADD COLUMN IF NOT EXISTS` on `SiteSettings`, no DROP/TRUNCATE/RENAME — also safe.
The 27th, `20260816110000_campaign_messaging_guild_unique`, added after this scan: one
`DROP INDEX IF EXISTS` + one `CREATE UNIQUE INDEX IF NOT EXISTS` on
`CampaignMessaging."guildId"`. It touches no rows and drops no table, column, type or
constraint — but the new UNIQUE index can REJECT existing data, which is a different
hazard from destructiveness and is why it has its own pre-flight query above.
The 28th, `20260817090000_editor_application_answers`, added after this scan: three
`ADD COLUMN IF NOT EXISTS` on `EditorProfile`, all nullable, no default, no
DROP/TRUNCATE/RENAME — also safe.
The 29th, `20260817120000_edit_request_issue`, added after this scan: one
`CREATE TABLE IF NOT EXISTS "EditRequestIssue"` plus three indexes, a `kind` CHECK, one
FK to `EditRequest` and the mandatory RLS enable. No backfill, no existing row touched,
no DROP/TRUNCATE/RENAME — also safe, and unlike the 27th its only new constraint is on a
table that starts empty, so it cannot reject existing data.
The 30th, `20260818090000_drive_watch_folder_premium_rail`, added after this scan: one
`ADD COLUMN IF NOT EXISTS "premiumRail" BOOLEAN` on `DriveWatchFolder` — nullable, NO
DEFAULT, no DROP/TRUNCATE/RENAME. It adds no index and no constraint, so unlike the 27th
it cannot reject existing data either — also safe.
The 31st, `20260815120000_membership_personal_brand`, added after this scan (landed last
despite an earlier timestamp — see §1's note above on why it sorts into the middle of the
pending list): one `ADD COLUMN "personalBrand" TEXT` on `BrandMembership` — nullable, NO
DEFAULT, no index, no DROP/TRUNCATE/RENAME — also safe.
The 32nd, `20260817090000_user_v1_migration_marker`, added after this scan: two
`ADD COLUMN IF NOT EXISTS` on `"User"` (`migratedFromV1At`, `v1NoticeDismissedAt`), both
nullable TIMESTAMP(3), NO DEFAULT, no index, no DROP/TRUNCATE/RENAME — also safe.)

- `20260731130000_publish_handoff_and_editor_payout` does one
  `DROP CONSTRAINT "EditorEarning_status_recorded_only"` — removes a CHECK constraint,
  no data loss.
- `20260814130000_credit_amounts_decimal` and `20260815090000_credit_cycle_event_decimal`
  widen `Int`/`BigInt` columns on `CreditAccount`/`CreditLedgerEntry`/`CreditCycleEvent` to
  `DECIMAL`. The migration's own header states both tables have **zero rows in every
  environment** (verified 2026-08-12 in the file, **re-verified live 2026-08-15/16**:
  `VaTrendAlert`/`WarmupTask`/`VaWarmupTask`/`WarmupEntitlement` all still 0 — see §6 for
  the query; `CreditAccount`/`CreditLedgerEntry` don't exist in production yet, they're
  created earlier in this same pending batch by `hyper_credits`). Pure type widening on an
  empty table takes a brief ACCESS EXCLUSIVE lock but converts nothing, so it's safe with
  the build — no hold-back needed.

## 2. The destructive ones — neutered, and deferred past launch

⚠️ **SUPERSEDED 2026-09-06, KEPT FOR THE REASONING.** Everything below about
WHY these are dangerous is still exactly right, and it is why the mechanism
changed. What changed is the mechanism only: both migrations are now permanent
`SELECT 1;` no-ops in the chain, and the teardown is a **post-launch follow-up
PR** (`docs/deferred/README.md`). Nothing is removed from the tree, nothing is
hand-applied against production, and nothing is `migrate resolve`d. §5 step 3
and steps 8-10 carry the current procedure; the plan described from "THE
CORRECT SEQUENCE" onward in this section is the OLD one and should not be run.

⚠️ **THERE ARE TWO, NOT ONE.** They drop the SAME four tables, so neutering
only the first achieves nothing:

| migration | drops |
|---|---|
| `20260808170000_delete_in_app_warmup_product` | 4 tables (`VaWarmupTask`, `WarmupTask`, `WarmupEntitlement`, `VaTrendAlert`), 1 enum (`WarmupTaskStatus`), 3 columns (`ConnectedAccount.autoWarmup`, `ScheduledPost.recordWarmup`, `ScheduledPost.warmupScheduled`) |
| `20260826120000_drop_in_app_warmup_product` | the same 4 tables and the same enum, `IF EXISTS` throughout so it is replayable whether or not the 2026-08-08 deletion landed |

The second one was authored on 2026-08-26 and this runbook was not re-read when
it landed, so §5 removed the first from the tree and then applied the second
automatically on the very next push. That is the whole defect: on Vercel
`prisma migrate deploy` runs BEFORE `next build`, so the tables go while the
PREVIOUS deployment (and all three Railway workers, whose `releaseCommand` runs
first too) are still serving and still querying them.

Everything below about the first migration applies to BOTH. Wherever a step
names one folder, do it for both, oldest first.

**Verified today, not assumed:**
- `origin/main` (what's currently serving production) still has live routes selecting/
  writing these columns: `app/api/accounts/[id]/auto-warmup/route.ts`,
  `app/api/accounts/route.ts`, `app/api/campaigns/[id]/route.ts`. The hazard is real today.
- **This branch** has already removed every real read/write of those columns — every
  remaining reference is a `TOMBSTONE (2026-08-08)` comment or one dead frontend TS
  interface field (`app/campaigns/[id]/page.tsx:179`, never populated since the API no
  longer selects it). "Code first, then this migration" (the migration's own header) is
  already satisfied on this branch.
- The four target tables are still empty in production (§6 query), so the drop itself is
  data-safe whenever it runs — the risk is purely the **timing** relative to which code is
  live, not the data.

### ⚠️ CORRECTION vs. the old runbook — this is the one that matters

The old runbook's plan was: `mv prisma/migrations/20260808170000_.../ /tmp/` on your local
machine, deploy, then `mv` it back. **This does not work, and would have shipped exactly
the outage it was trying to prevent.**

Verified in `railway.toml` and `docs/RUNBOOK.md` "Migration deploy procedure": **both**
Vercel (`package.json`'s `build` script: `prisma migrate deploy && next build` when
`VERCEL_ENV=production`) **and every Railway service** (`railway.toml`:
`releaseCommand = "npx prisma migrate deploy"`, runs before the worker boots) build from a
**fresh git checkout of the pushed commit** — not from your local filesystem. Both are
GitHub-integration deploys (`docs/DEPLOYMENT.md` §1/§2: "Deploy from GitHub Repo"), not
`vercel --prod` from a local checkout. A local `mv` changes nothing about what either
platform clones and builds.

**The correct sequence:**

1. The commit that ships V2 to `main` must **not contain**
   `prisma/migrations/20260808170000_delete_in_app_warmup_product/` in its tree — `git rm -r`
   it from the launch PR/branch (or from a follow-up commit) before merging to `main`, and
   keep a copy of `migration.sql` somewhere outside git (or just `git show <sha>:path` later
   — it's in this branch's history) for the manual apply step. With the folder absent from
   the pushed tree, `prisma migrate deploy` on **both** Vercel and Railway simply never sees
   them and applies the rest of the pending set cleanly.
2. Push to `main`. Confirm both deploys succeed and promote (§5 steps 3–4).
3. Apply the destructive migration **by hand**, once, against production, using
   `npx prisma db execute` (see §5 step 6 for the exact command — needs `migration.sql`,
   which does not need to be back in git yet, just on your local disk).
4. Mark it applied with **`npx prisma migrate resolve --applied
   20260808170000_delete_in_app_warmup_product`** — this is Prisma's own supported
   command for exactly this (`docs/RUNBOOK.md` §"What to do when a migration fails on
   deploy" names it too) and computes/stores the correct checksum. **Do not hand-write an
   INSERT into `_prisma_migrations`** — a checksum mismatch on a future `migrate deploy`
   makes Prisma refuse to proceed at all.
   `migrate resolve` needs the migration folder present **locally** (to compute the
   checksum) — restore it to your working tree first (it's never left git history even
   though it left the pushed branch), just don't commit it yet.
5. **Then** commit the folder back into `main` and push. Subsequent `migrate deploy` runs
   (on any later, unrelated deploy) will see it on disk, check `_prisma_migrations`, find a
   matching name+checksum already recorded, and skip it — no double-apply, no error.

If you skip step 1 (leave the folder in the pushed tree) and instead rely on a local `mv`:
the **next unrelated PR anyone merges to `main`** before you've manually applied and
resolved the migration will trigger a fresh Vercel + Railway deploy from git, which WILL
see the destructive migration on disk, WILL run it automatically inside `migrate deploy`,
and will do so with **no coordination with your manual timing** — the exact split-brain
window the old runbook was trying to prevent, just moved to whenever the next PR merges
instead of to your launch deploy.

## 3. Forward-merge requirement

**This docs branch is not the launch branch.** Last-reported epic
`863cfa6a` does **not** contain all of `origin/main`. It is missing
#1314 (`9d54f244`). Lead is now merging that plus wave-2 and Unit 6.
Re-check immediately before deploying, not just once:

```bash
git fetch origin main
git log --oneline HEAD..origin/main | wc -l   # must print 0
```

A non-zero count means `origin/main` has commits (and possibly migrations) this branch
doesn't — merge `origin/main` into the branch and re-run every check in this document
before proceeding. Never rebase a published branch; never force-push.

## 4. Environment variables that must change on launch day

Verified by name against Vercel (`vercel env ls production --project ripple-ugc`) and
three Railway services (`railway variables --service <name> --kv`, names only — **values
were never printed to any log this document is derived from**). Per repo convention,
values are never included below; get them from Stripe/Vercel/Railway dashboards directly.

### Stripe — subscription tiers (the 2026-10-21 restore)

⛔ **SUPERSEDED.** This table used to point the sold vars at the V2 prices ($149 / $1,428 / $349 / $3,108).
Owner, 2026-10-21: plans are *"Old plans exactly"* and existing subscribers are *"Lower at next renewal"*.
The sold vars go BACK to the pre-V2 prices, and the retired V2 ids become legacy ids. Do all of the vars below
in ONE change, on Vercel production AND on every Railway service that runs `housekeeping` (they call
`planForPriceId` too), then redeploy. Price ids come from Stripe, never from this file.

| Var | Must hold | Why it must change in the same step |
|---|---|---|
| `STRIPE_PRICE_MONTHLY` (Pro, unprefixed, historical name, see `lib/stripe.ts`) | the restored **$69.00/mo** Pro id | Checkout charges whatever this id is. `lib/pricing-display.ts` shows $69, and checkout has no amount check, so a stale $149 id here charges $149 under a $69 label. |
| `STRIPE_PRICE_YEARLY` (Pro) | the restored **$588.00/yr** Pro id | Same. |
| `STRIPE_PRICE_MAX_MONTHLY` | the restored **$99.00/mo** Max id | Same. |
| `STRIPE_PRICE_MAX_YEARLY` | the restored **$948.00/yr** Max id | Same. |
| `STRIPE_PRICE_LEGACY_PRO` | keep every id it holds, and **add the retired $149/mo and $1,428/yr Pro ids** | The 5 live $149 subscribers must keep resolving to PRO until the restore job moves them. Without this, `planForPriceId` returns null for them and every webhook raises `STRIPE_UNMAPPED_PRICE_ID` (§7). |
| `STRIPE_PRICE_LEGACY_MAX` | keep every id it holds, and **add the retired $349/mo and $3,108/yr Max ids** | Same, for the $3,108/yr Max subscriber. |
| `STRIPE_LITE_PRICE_MONTHLY` / `STRIPE_LITE_PRICE_YEARLY` | the NEW Lite **$29.00/mo** and **$288.00/yr** ids (2026-10-23) | Lite is sold again at the new price; checkout charges whatever these ids are. |
| `STRIPE_PRICE_LEGACY_LITE` (CSV) AND `STRIPE_PRICE_LEGACY_LITE_MONTHLY` / `STRIPE_PRICE_LEGACY_LITE_YEARLY` | the OLD Lite **$49.00/mo** and **$528.00/yr** ids (what the two vars above held before). Set these FIRST, before the two vars above are repointed (§1, the lite_legacy_limits order) | The 22 pre-2026-10-23 Lite subscribers keep paying the old prices (owner, "1. A"), so their renewals must still resolve to LITE, and the CSV name is the one the code before this change reads. REQUIRED: unset, `planForPriceId` returns null for them, and the webhook raises `STRIPE_UNMAPPED_PRICE_ID` and returns before ANY write. The plan and the legacy flag stay (nobody is demoted), but a cancellation scheduled in the portal is not recorded (`planExpiresAt`) until the subscription is deleted, the billed amount and interval go stale, and a referral reward falls back to the generic amount. The price restore job skips LITE prices either way. |
| `SUBSCRIPTION_PRICE_RESTORE_ENABLED` | **unset** at first; `true` only after the dry run below | The restore job (`/api/cron/subscription-price-restore`, `vercel.json`, hourly at :00 UTC so a swap always lands before a renewal; idempotent, already-restored subscriptions are skipped) is a DRY RUN unless this is exactly `true`. |

**Then, in this order:**

1. Deploy with the vars above and `SUBSCRIPTION_PRICE_RESTORE_ENABLED` unset.
2. Let the cron tick once (or call the route with the cron secret). Read the Vercel log lines that start with
   `[subscription-price-restore]`: one `DRY-RUN would swap …` line per retired subscriber, and one `skip …` line
   for each subscription left alone (Lite, legacy, unknown, multi-item, a subscription schedule). An `ABORTED`
   line means a restored id is wrong: fix the var, do not enable. A `NEEDS MANUAL` line (and the
   `STRIPE_PRICE_RESTORE_NEEDS_MANUAL` alert; the route body counts them as `needsManual`) is a subscription on a
   RETIRED price that the job never touches, on any run. The line names one of two causes, and each has its own
   fix in the Stripe Dashboard, always to the restored price of the same tier and interval, with no proration:
   - `has a subscription schedule`: the schedule owns the next phase's price. Change the schedule's next phase.
   - `has N items`: the subscription carries the retired price beside other items, a shape the job does not swap.
     Change only the retired item's price on the subscription, and leave the other items as they are.
3. Check the list against the expected set (5 x Pro $149/mo, 1 x Max $3,108/yr as of 2026-10-22).
4. Set `SUBSCRIPTION_PRICE_RESTORE_ENABLED=true`. The next tick swaps each one with
   `proration_behavior: "none"`: no refund, no credit, the new price from the next renewal. A rerun is a no-op.
5. Until a subscriber is swapped, an in-place plan change from a retired price also uses no proration
   (`lib/stripe/live-plan-change.ts`), so no credit lands on their balance from a button click.
6. **The Customer Portal catalog (Stripe Dashboard, before the deploy).** `/billing` "Change plan" opens the
   Stripe Customer Portal (`/api/stripe/portal`, `flow: "update"`), and the code passes no `configuration`, so the
   portal offers whatever the DEFAULT portal configuration lists. Stripe Dashboard → Settings → Billing → Customer
   portal → Subscriptions → "Customers can switch plans": list the Lite, Pro and Max products with only the six
   sold prices (Lite $29/mo and $288/yr since 2026-10-23, Pro $69/mo and $588/yr, Max $99/mo and $948/yr).
   Remove the old Lite prices ($49/mo, $528/yr) and the four retired V2 prices ($149/mo, $1,428/yr, $349/mo,
   $3,108/yr). Otherwise any subscriber can move onto a retired price from the portal, and the webhook accepts it
   (`planForPriceId` still maps it).

**Gap found, not in the old runbook:** `worker/referral-withdrawal-reconcile.ts` and
`worker/escrow-reconcile.ts` import `lib/stripe.ts` (`planForPriceId`), and Scheduler-Poster
runs the `housekeeping` role that owns those reconcile jobs. `STRIPE_LITE_PRICE_MONTHLY`/
`_YEARLY` being absent on Railway means any Lite-tier subscription event those reconcile
jobs touch will resolve to `planForPriceId(...) === null` → `STRIPE_UNMAPPED_PRICE_ID`
alert (§7) on Railway even though the same lookup succeeds on Vercel. Set the Lite price
vars on every Railway service that has `housekeeping` in `WORKER_ROLES`, not just Vercel.

### Stripe — credit packs (`/credits`)

**DONE (2026-08-15) — nothing left here. Do NOT create these again.**

| Var | Price id | Pack | Amount |
|---|---|---|---|
| `STRIPE_CREDIT_PACK_REFILL_PRICE_ID` | `price_1U4rviFDeEerKtlL6P2LDurk` | Refill, 25 credits | $25 |
| `STRIPE_CREDIT_TOPUP_PRICE_ID` | `price_1U4rvjFDeEerKtlLpdhH82lr` | Starter, 100 credits | $100 |
| `STRIPE_CREDIT_PACK_CREATOR_PRICE_ID` | `price_1U4rvjFDeEerKtlLQa7CTbjH` | Creator, 300 credits | $300 |
| `STRIPE_CREDIT_PACK_STUDIO_PRICE_ID` | `price_1U4rvkFDeEerKtlLyC45eivr` | Studio, 750 credits | $750 |

All four Products and Prices were created in **live** Stripe on 2026-08-15 and all four env
vars are set on **Vercel production**. Read back from the Stripe API and confirmed: correct
amounts, USD, `active: true`, **one-time** (no `recurring` object — `mode: "payment"` in
`app/api/credits/topup/route.ts` requires this), and each carries
`metadata.ripple_pack_id` / `metadata.ripple_credits`.

Created with idempotency keys `ripple-creditpack-{prod,price}-<id>-v1`, so re-running the
same call returns the same objects instead of duplicating. If you ever need a fifth pack,
use a NEW key — reusing one of these returns the old object silently.

**Why this was a launch blocker, not a nice-to-have:** `sellablePacks()` in
`lib/credits/packs.ts` filters `CREDIT_PACKS` to those whose `priceEnvVar` is set. With zero
set it returned an EMPTY list — no crash, no error, just nothing to buy. Credits are the
whole V2 revenue model, so top-ups were silently dead. A partially-configured launch is safe
(it sells fewer packs); a zero-configured one sells none and says nothing.

⚠️ **The price amount does NOT determine how many credits a buyer receives.**
`creditTopupFromCheckoutSession` (`app/api/stripe/webhook/route.ts`) reads the credit count
from the checkout **session metadata**, which the top-up route sets from
`lib/credits/packs.ts`. Changing a Stripe price without changing the pack makes the two
disagree silently. `CREDIT_CENTS = 100` in `lib/credits/cash-value.ts` fixes one credit at
exactly $1.00, and `lib/credits/__tests__/cash-value.test.ts` fails on purpose if a pack's
price stops equalling `credits × $1.00`.

**Not verified:** no live checkout was run against these prices — creating them moves no
money, and running a real purchase would. The Price objects are confirmed correct; the
end-to-end buy is not.

### Handoff sheet (staff scheduling handoff, spec Q9)

| Var | Today | Must become |
|---|---|---|
| `HANDOFF_SHEET_REFRESH_TOKEN` | **DONE (2026-08-15).** Minted, scoped to `https://www.googleapis.com/auth/spreadsheets` (verified via a live token refresh returning HTTP 200 with that scope). Set on Vercel **production**, Railway **Scheduler-Poster**, and the `ripple-v2` worktree's local `.env.local`. | Done — nothing left here. |
| `HANDOFF_SHEET_ID` | Set on both (see above). | Done. |
| `HANDOFF_SHEET_TAB` (optional) | **DONE.** Live-verified: the spreadsheet ("RippleUGC x Swello — Posting Queue") has exactly ONE tab, titled literally "Untitled" (gid `523328449`, matching the owner's sheet link). Set to `Untitled` on Vercel, Railway Scheduler-Poster, and locally. The code default remains `"Scheduled"` on purpose (see `lib/sheets/handoff-config.ts`'s doc comment) — it does not match the live tab, so a deployment that forgets to set this var fails loudly (`NOT_FOUND`) instead of silently. | Done — confirmed set explicitly everywhere it matters. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Already set everywhere (reused from the existing Drive integration) | No change needed — deliberately the same pair, not a new OAuth client. |

**Also now done, recorded so nobody re-diagnoses them:**
- The **Google Sheets API** had to be enabled on Google Cloud project `634455409010` before any `spreadsheets.get`/append call would work — it is now enabled.
- The OAuth client's **Authorized redirect URIs** now include `https://developers.google.com/oauthplayground`, added in order to mint `HANDOFF_SHEET_REFRESH_TOKEN`. Fine to leave in place.
- The 17-column header row (A1:Q1) on the live "Untitled" tab was verified to match `HANDOFF_SHEET_HEADER_ROW` in `lib/sheets/handoff-writer.ts` exactly, same order — no remapping needed.

**Remaining before launch:** none known for this unit. Re-verify token validity if launch day is far enough out that the refresh token could have been revoked in the Cloud console.

### Code constant (not an env var)

`V2_LIST_PRICING_LIVE_AT` (`lib/pricing-legacy.ts:174`) is currently `export const
V2_LIST_PRICING_LIVE_AT: Date | null = null;` — **hardcoded in source**, not
configuration. It gates which price-matching logic `lib/pricing-revenue.ts` uses. On
launch day this requires a **code change and redeploy**, not a dashboard edit — there is no
env var to flip.

### Discord trending-drops kill switch (found while verifying "the trending kill switch"
mentioned in this unit's brief — not an env var either)

`SiteSettings.trendingDropsEnabled` (DB column, default `false`) —
`lib/site-settings.ts:getTrendingDropsEnabled()`. Platform-wide, fail-closed. Confirm it
reads `false` before launch unless intentionally turned on; there's no admin UI for it yet
(direct SQL / `prisma studio` only, same pattern as the Wise switches in
`docs/DEPLOYMENT.md` §10.3).

### RESOLVED (2026-08-15): there is no fourth service

`docs/DEPLOYMENT.md` names a `prepost-warmup` service. **It does not exist.** A full service
enumeration of the Railway project `stellar-courtesy` returns exactly four entries, and one
of them is the datastore:

| Service | Kind |
|---|---|
| Scheduler-Poster | worker |
| Inspiration-Scraper | worker |
| ~~Portfolio-builder~~ | **DELETED 2026-09-06** (owner's call — superseded by the in-app creator portfolio at `/dashboard/portfolio`, which shares none of its code) |
| Redis | datastore |

So the worker fleet is now **two workers plus the datastore**. ⚠️ Deleting Portfolio-builder
left the `generate-portfolio` BullMQ queue with **no consumer** — it was the only service
setting `WORKER_ROLE=portfolio`. All five `WORKER_ROLES` roles are still covered
(Scheduler-Poster: `publish,housekeeping,warmup`; Inspiration-Scraper: `scrape,enrich`), so
nothing in the main worker lost a host. What DID lose its host is the OLD portfolio-maker
product: `/portfolio-maker` is still public and 200s, and its form still enqueues. Measured
2026-09-06 against production Redis (`bull` prefix): `waiting 0, active 0, consumers 0`,
last completed job **2026-06-21**, last failure 2026-07-06 — dormant for over two months, so
nothing is stranded today. Close the intake with the existing admin switch (**Admin →
Portfolio builder → Settings → generation enabled → off**, checked at
`app/api/portfolio/submit/route.ts:80`) rather than shipping code, or a launch-day visitor
gets the "we're building it" email and no portfolio.
The earlier "Service not found" was not a naming mismatch — the service is genuinely absent.
`prepost-warmup` is almost certainly a leftover reference to the OLD bot-driven warmup
feature, which V2 deleted; "warmup" in V2 means the partner phone farm, which is hand-run and
has no Railway service of its own. **Fix `docs/DEPLOYMENT.md` rather than going looking for
this service on launch night.**

⚠️ This enumeration is the whole answer only because it was not truncated. An earlier session
reached the opposite conclusion — that a worker role was missing entirely — purely because a
service listing had been piped through `head`. When the question is "is anything missing",
never truncate the list.

## 5. Order of operations (the 3am checklist)

**No-rollback steps are marked ⛔ explicitly. Read the whole step before running it.**

1. **Pre-flight** — run every check in §6. Do not proceed on a red pre-flight.
2. **Forward-merge check** (§3). `git log HEAD..origin/main` must be 0. If not, merge
   `origin/main` in and re-run §6 before continuing. *Rollback: `git reset` the merge commit
   if not yet pushed — trivial before push, impossible after (never force-push a published
   branch).*
3. **Confirm the destructive migrations are still no-ops. THERE ARE TWO OF THEM.**

   ⚠️ **CHANGED 2026-09-06 — this step no longer removes anything.** The old plan
   `git rm`'d both folders before the launch push and hand-applied them after
   (steps 8-10, now struck out). That worked, but it put `prisma db execute`
   against production and a `migrate resolve` on the 3am path, and it turned the
   test suite red on purpose in the middle of a launch. Both migrations are now
   permanently `SELECT 1;` no-ops in the chain, and the teardown they used to
   perform is a **post-launch follow-up PR** (`docs/deferred/README.md`).

   HELD-BACK MIGRATIONS — every folder in this block must contain NO DDL:

   ```
   prisma/migrations/20260808170000_delete_in_app_warmup_product
   prisma/migrations/20260826120000_drop_in_app_warmup_product
   ```

   ⚠️ Both dropped the SAME four warmup tables, and the 2026-08-08 one also
   dropped three columns, so neutering only one achieves nothing. `origin/main` —
   the code serving production right now — still declares all three columns in
   `prisma/schema.prisma` (lines 1244, 1425, 1426), so its generated client names
   them in the SELECT list of every `ScheduledPost` and `ConnectedAccount` read,
   **the publish worker's queue query included**. `prisma migrate deploy` runs
   BEFORE `next build` on Vercel and before the worker boots on every Railway
   service, so a drop on the launch push stops publishing for the length of the
   build. The four tables are empty in production: this is a timing problem, not
   a data one.

   Verify, and do not take the folder names for it — read the SQL:

   ```bash
   grep -ihE '^[[:space:]]*(DROP|ALTER)' \
     prisma/migrations/20260808170000_*/migration.sql \
     prisma/migrations/20260826120000_*/migration.sql
   # must print NOTHING
   ```

   Pinned by `prisma/__tests__/deploy-runbook-migration-drift.test.ts` ("the
   deferred warmup teardown is still a no-op in the chain"), so the gate stays
   GREEN through the launch — nothing about this step needs a temporary red or a
   test edit.
4. **Add the four Stripe env vars** (Vercel + Scheduler-Poster, at minimum) for the new
   Pro/Max prices, **plus the legacy-price ids for the OLD $69/$99 prices** (§4) — do this
   in the same change as step 5, not after, or existing subscribers' renewals will fire
   `STRIPE_UNMAPPED_PRICE_ID` (§7) the moment the new build is live. *No rollback once a
   renewal has already tried to sync against the wrong mapping — get this right before
   push, not after.*
5. **Push to `main`.** This triggers both the Vercel production build and every Railway
   service's release phase. ⚠️ **No rollback for the remaining additive migrations once applied**
   — they're additive, so "rollback" means a new forward migration, not `migrate
   reset`. Watch both platforms' deploy logs for `Applying migration` / `No pending
   migrations to apply` (`docs/RUNBOOK.md` §"Verifying both paths after a deploy").
6. **Confirm the new build is actually promoted and serving**, not just built — hit a page
   or endpoint that only works under the new schema/code. *Rollback: standard Vercel/Railway
   rollback to the prior deployment SHA — safe, the schema is still additive-only at this
   point (the destructive migration hasn't run yet).*
7. **Re-confirm the four warmup tables are still empty** — §6's query. If any is non-zero,
   **stop, do not proceed to step 8** — investigate before dropping anything with rows in
   it. *No rollback for a drop that already ran against non-empty tables — this is why the
   check comes before, not after.*
   ⚠️ If this query errors with `relation "WarmupTask" does not exist` instead of
   returning a count, **step 3 missed a hold-back and the tables are already
   gone** — dropped by step 5's deploy while the old code was still serving.
   That is a live incident, not a passing check: go to §7, confirm what the
   previous deployment and the three Railway workers were doing when it landed,
   and do not treat the missing relation as "already done".
8. ~~Apply the destructive migrations by hand.~~ **NOT ON LAUNCH NIGHT (2026-09-06).**
   Nothing to apply: both migrations are no-ops, so step 5's deploy already ran
   and recorded them. No `prisma db execute` against production, no
   `SET lock_timeout`, no restored files.
9. ~~Mark both resolved.~~ **Not needed.** `migrate deploy` recorded both itself at
   step 5, with the correct checksums. `migrate resolve` is only for a migration
   that ran outside the chain, and none did.
10. **The teardown is owed as a follow-up PR — land it once V2 has been live and
    verified.** A day is plenty; there is no cost to waiting, and by then no
    deployed code references any of it.
    ```bash
    npx prisma migrate dev --name drop_warmup_tables_after_v2_live --create-only
    ```
    Prisma writes the migration for you, because the deferral is exactly the drift
    between the live database and `schema.prisma`. Check the generated SQL against
    `docs/deferred/drop-warmup-tables.sql` (the same four `DROP TABLE`, one
    `DROP TYPE` and three `DROP COLUMN`, plus the FK drops), then follow
    `docs/deferred/README.md` for the two test changes that must land in the SAME
    PR — they are what stops the exception outliving the thing it covers.
    ⛔ **No rollback for the drop itself.** Re-confirm the four tables are empty
    (§6) in that PR's own pre-flight, not on the strength of the count you ran on
    launch night.
11. **Set the credit-pack Stripe products/prices** (§4 — these don't exist in Stripe yet,
    this is more than an env var change) and their four env vars, and the two handoff-sheet
    vars, on Vercel and Scheduler-Poster.
12. **Historical only — superseded legacy-user cutover. Do not execute steps 12–17.**
    The commands and observations below record the earlier rollout; current trial
    behavior is defined in “Current creator trial rules” above.
    **Historical dry-run** (this flag wrote nothing):
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts
    ```
    Read the whole plan before continuing. There is **no clock**: a stored-MAX row whose
    `trialEndsAt` already passed still has its five videos, so `would-grant` should be
    **near zero**. Expect:
    - one `skip … cohort=trial` line per non-paying legacy PRO/MAX row (~94),
    - one `skip … cohort=payer` line per paying legacy subscriber (~60),
    - `would-flag=` ≈ the trial lines, `would-mark=` = `candidates`.
    If `would-grant` is the whole table, STOP — the population is wrong and step 13 is
    not reversible. *Rollback: none needed, nothing was written.*
13. ⛔ **Apply the legacy-user cutover.**
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts --apply
    ```
    Makes up to **three independent compare-and-set writes** per candidate:
    - **the grant** (`trialEndsAt`, `creatorTrialGrantedAt`) — only rows
      `decideCreatorTrialGrant` approved (rare now that the clock is gone). Guarded on
      `creatorTrialGrantedAt: null`.
    - **the trial flag** (`creatorTrialGrantedAt` only) — every non-paying candidate
      who was not just granted. Does **not** rewrite `trialEndsAt`. This is what makes
      `v1MigrationCohort` return `"trial"` so `v1MigrationCopyFor` picks the
      loss-and-trial deck.
    - **the cohort marker** (`migratedFromV1At`) — **every** pre-V2 candidate, including
      the ~60 paying legacy PRO/MAX subscribers. Guarded on `migratedFromV1At: null`.

    It never touches `plan` or `trialDecisionMade`. Confirm `flagged=` matches
    `would-flag=`, and `marked=` matches `candidates=`, from step 12. A large `raced=`
    means something else is writing the same rows — stop and investigate.
    ⛔ **No rollback.** `creatorTrialGrantedAt` is a ONE-SHOT marker: re-running is a safe
    no-op, but a flagged row can never be un-flagged by this script.
    ℹ️ If the run dies partway, re-run it. The flag is written *before* the marker
    precisely so a crash leaves rows flagged-but-unmarked — silent and repairable —
    rather than marked-but-unflagged, which would mail a trial user the payer deck.
14. **Verify on real accounts before anyone is mailed.** Sign in as a **trial** legacy
    user (a `cohort=trial` id from step 13) and confirm:
    - the V1 → V2 notice banner renders the **trial** deck (`data-cohort="trial"` —
      "A trial of 5 videos", "What you lost" names credits only),
    - the account is **not** force-redirected to `/pricing/decide` (the clock is gone;
      they still have their five videos unless they already posted them).

    Then sign in as a **paying** legacy account (a `cohort=payer` id from step 13).
    Confirm the banner renders the **payer** deck (`data-cohort="payer"` — "Your
    subscription and your price are unchanged", no "What you lost", no 5-video trial).
    ⛔ **If a payer sees the trial/loss deck, or a trial user sees the paid-plan
    reassurance, stop and do not proceed to step 15 or 17.** The two decks are
    `v1MigrationCopyFor`; the discriminator is `creatorTrialGrantedAt`. *Rollback:
    none, read-only.*
15. **Edit `V2_LIST_PRICING_LIVE_AT` in `lib/pricing-legacy.ts`** to the launch timestamp,
    commit, push, confirm deploy. *No rollback other than another code change — it's a
    normal deploy, not a migration.*
16. **Dry-run the V1 migration email sweep** (read-only — writes NOTHING without `--send`):
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/send-v1-migration-emails.ts
    ```
    Its query is `V1_MIGRATION_EMAIL_SWEEP_WHERE` (`migratedFromV1At IS NOT NULL` and
    nothing else). `candidates` here **must equal step 13's `marked`**. If it is 0,
    step 13 did not stamp the marker — stop, do not pass `--send`.
    Each line prints `cohort=trial|payer` and the subject of the notice that row
    will get, via `v1MigrationCohort` / `v1MigrationCopyFor`. Confirm:
    - `trial notice` ≈ step 13's `flagged` (plus any rare grants),
    - `payer notice` ≈ the paying skips,
    - `trial notice + payer notice + missing email` = `candidates`.
    Check `missing email` too: those rows get the banner but no mail.
17. ⛔ **Send the V1 migration emails.**
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/send-v1-migration-emails.ts --send
    ```
    This enqueues into `EmailOutbox` as PENDING; the worker's `drainOutbox`
    (`lib/email/outbox.ts`) is what actually delivers. Re-running is safe — each message is
    keyed `v1-migration:{userId}` with no date, so a second run reports `deduped` and mails
    nobody twice.
    ⛔ **No rollback once the worker drains the outbox.** Mail that has left cannot be
    recalled. If you need to abort between enqueue and delivery, stop the worker's outbox
    drain first — deleting PENDING rows afterwards is a race you will lose.

### Why steps 12–17 sit exactly there, and not earlier

Four ordering constraints, all of them load-bearing:

1. **The cutover comes after step 10, not after step 6.** Steps 6–9 are the window where a
   Vercel/Railway rollback is still the correct response to a problem. `creatorTrialGrantedAt`
   is one-shot, so flagging inside that window risks burning it for 154 people in a rollback
   that "should" have been free. Step 10 is the first point where the deploy is committed.
2. **The cutover comes before the pricing flip (15).** Step 15 is what makes V2 list pricing
   live. Every legacy user who meets the new paywall must already be holding their trial
   (or their paid plan) and their notice when it appears.
3. **The marker is stamped (13) before anything selects on it (14, 16, 17).** The banner and
   the email sweep both read `migratedFromV1At`. Run either one first and it silently
   matches zero rows and reports success.
4. **The email goes out last.** It must land after both banners are proven to render the
   right deck (14), and after pricing is live (15), so it does not describe prices
   `/pricing` is not yet showing.

The historical claim that there was no day-6–7 trial-end burst is **superseded**.
Current fresh trials end seven days after acceptance. Include expiration-related
work in capacity planning; a remaining five-video allowance does not extend access.

## 6. Pre-flight checklist (read-only)

Run all of these before touching anything in §5:

```bash
# 1. Forward-merge status (§3)
git fetch origin main && git log --oneline HEAD..origin/main | wc -l   # expect 0

# 2. Pending migration count/list still matches §1 (production _prisma_migrations,
#    SELECT only — see prisma/__tests__/deploy-runbook-migration-drift.test.ts for the
#    offline half of this check; production drift can only be checked live)
#    Compare readdirSync('prisma/migrations') against a fresh SELECT migration_name,
#    finished_at FROM "_prisma_migrations" — do not trust this document's §1 list past
#    a few days without re-running the comparison.

# 3. The four warmup tables are still empty (data-safety precondition for §2/§5 step 8)
#    SELECT (SELECT count(*) FROM "VaTrendAlert") a, (SELECT count(*) FROM "WarmupTask") b,
#           (SELECT count(*) FROM "VaWarmupTask") c,
#           (SELECT count(*) FROM "WarmupEntitlement") d;
#    Verified 0/0/0/0 on 2026-08-15/16. Must still be 0/0/0/0 immediately before §5 step 8.

# 4. tsc + full vitest clean on this branch, forward-merged (per CLAUDE.md ## CI)
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```

## 7. What to watch after, and what means stop

- **`SHEET_HANDOFF_SWEEP_BLOCKED`** (`lib/alerts/registry.ts` /
  `lib/sheets/handoff-recovery.ts`) — CRITICAL if the failure is `NOT_CONFIGURED` or `AUTH`
  (neither clears on its own; every tick that passes is a creator's post not going out).
  Fires if the handoff-sheet env vars (§4) are missing or wrong.
- **`SHEET_HANDOFF_PENDING_STALE`** — WARN, aggregated, means N scheduled posts are stuck
  `SHEET_PENDING` (handed to the sheet, never confirmed written, will NOT auto-publish).
  Healthy is a *resolved* alert (0 pending); this fires the moment the count leaves 0 and
  clears automatically when it returns to 0 — it does not need a manual resolve.
- **`STRIPE_UNMAPPED_PRICE_ID`** (`lib/plan.ts`) — fires the instant a subscription's Stripe
  price id doesn't resolve through `planForPriceId`. This is the direct, immediate signal
  that the legacy-price env vars (§4) are missing or wrong: every existing subscriber
  renewing on the OLD $69/$99 price after the new prices go live in the env vars, without
  the legacy ids also being set, fires this. Watch it closely in the first hour after §5
  step 4/5.
- **Discord provisioning sweep `roleWrites`** (`lib/discord/provisioning.ts`, cron every 10
  min in `worker/index.ts`, gated on the `housekeeping` role) — ⚠️ **correction to this
  unit's brief**: the sweep's own code comment claims `DISCORD_COMMUNITY_GUILD_ID` /
  `DISCORD_COMMUNITY_STAFF_ROLE_IDS` are "unset in every environment" and the sweep is a
  no-op — **verified false today**: both vars, plus
  `DISCORD_COMMUNITY_MEMBER_CATEGORY_ID`, are set on Vercel and on Scheduler-Poster (set
  within the last ~5 hours of this verification). The sweep is live. `roleWrites` is **not**
  "0 forever" — it's legitimately non-zero on any tick where a new member joins or a role
  needs granting. The actual signal: after the initial backfill settles, `roleWrites` should
  trend to 0 and stay near 0 across ticks with no new joins; a **sustained** non-zero value
  tick after tick (not a one-off) means something is repeatedly re-writing roles it should
  only write once — check `worker/index.ts`'s `[cron] discord provisioning:` log line for a
  `failed` count alongside it.
- **Stripe price/amount agreement** — `syncPlanFromStripe` (`lib/plan.ts`) records
  `stripePriceAmountCents`/`stripePriceInterval` from what Stripe actually billed, not just
  which price id matched. `lib/pricing-revenue.ts` uses this to detect grandfathered
  subscribers. Spot-check a handful of fresh post-launch subscriptions: their
  `stripePriceAmountCents` should read $14900/$34900 (new Pro/Max monthly) unless they're a
  legacy renewal, in which case $6900/$9900 is correct and expected — a fresh signup landing
  on the old amount, or a legacy renewal landing on the new amount, means the price-id
  mapping in §4 is wrong.

---

## What changed since the old runbook (`tmp/plans/V2-DEPLOY-RUNBOOK.md`, 2026-08-10)

- Pending count: 16 → **25** (5–6 more days of merges).
- The hold-back mechanism was **wrong** — see the correction in §2. `mv`-ing the migration
  folder locally does nothing to what Vercel/Railway build from git. This is the most
  important fix in this revision.
- Added: forward-merge re-verification is now a named, repeatable step (§3), not a one-time
  fact.
- Added: full environment-variable diff (§4) — the old runbook only listed Stripe prices and
  two other vars in one paragraph; this revision checked every variable named in this unit's
  brief by name against Vercel and three Railway services, and found the credit-pack Stripe
  **products don't exist yet at all** (not just the env vars), and a Vercel/Railway parity
  gap on the Lite prices.
- Dropped: the old runbook's media-bucket `PublicAccessBlockConfiguration` note — out of
  scope for this revision's brief; not re-verified, not carried forward as fact.
- Added: §5 steps 12–17, the legacy-user cutover. The writer of `migratedFromV1At` and
  the trial-cohort flag (`creatorTrialGrantedAt` on non-payers). Both cohorts are mailed;
  `v1MigrationCopyFor` picks the deck. The trial clock is gone, so `would-grant` is near
  zero and there is no synchronized day-6 trial-end burst.

## What I could not verify (marked explicitly, not silently assumed)

- ~~`HANDOFF_SHEET_TAB`'s real value~~ — **resolved 2026-08-15.** `HANDOFF_SHEET_REFRESH_TOKEN`
  is now minted and working; a live `spreadsheets.get` confirmed the sheet has one tab,
  titled "Untitled" (gid `523328449`), with a 17/17 exact header match. See §4.
- ~~**The fourth Railway service's exact name and variable list**~~ — **resolved 2026-08-15.**
  There is no fourth service. A full (untruncated) enumeration of the Railway project returned
  Scheduler-Poster, Inspiration-Scraper, Portfolio-builder and Redis — three workers plus the
  datastore. **Re-enumerated 2026-09-06 after Portfolio-builder was deleted: Scheduler-Poster,
  Inspiration-Scraper, Redis.** `prepost-warmup` is a stale reference in `docs/DEPLOYMENT.md` to the deleted
  bot-warmup feature. See §4.
- **Whether the new $149/$349 Stripe prices are correctly attached to the live product/
  webhook configuration end-to-end** (checkout flow, webhook mapping) — I verified the
  Price *objects* exist with the right amounts and are ACTIVE; I did not run a live checkout.

---

## 8. Legacy customer cutover card (docs only — do not run)

Use this under pressure. Commands live in §5 steps 12–17. This card is the
order and the stop rules. **Do not run any step until the owner says go.**

About **154** pre-V2 users: ~94 non-paying (trial deck) and ~60 paying
(payer deck). The writer of `migratedFromV1At` is what makes the in-app
notice appear. Mail is last.

### 8.0 Hard stop — before any marker write

1. **Ship the count-based trial cron to Railway first.** `origin/main`'s
   09:30 job still selects on a `trialEndsAt` date window and mails
   "Your 7-day free trial has ended". Stamping a shared `trialEndsAt`
   across the cohort, then leaving that cron live, false-blasts the
   whole group on days 7 and 8. The post-count fix lives on the V2
   branch only. If Railway is still on the date-window cron, **stop**.
2. Merge `v2/legacy-cutover` (`40aa5170`) **whole, or not at all**.
   It carries `isV1MigrationPayer`. Merging the marker writer without
   that fix tells a paying PRO they cannot hold or spend credits.
3. Never run `prisma/manual/20260814120000_v2_all_users_to_lite.sql`.
   That file downgrades every PRO/MAX row to LITE.
4. Never write prod from the repo-root `.env.local`.

### 8.1 Order (only after the owner says go)

1. Dry-run `scripts/migrate-pre-v2-users-to-trial.ts` (§5 step 12).
   If `would-grant` is the whole table, **stop**.
2. Apply with `--apply` (§5 step 13). Confirm `flagged=` and `marked=`
   match the dry-run.
3. ⛔ **Sign in as a paying legacy account** (`cohort=payer`).
   Banner must be the payer deck: subscription and price unchanged,
   no "What you lost", no 5-video trial. `data-cohort="payer"`.
4. ⛔ **Sign in as a trial legacy account** (`cohort=trial`).
   Banner must be the trial deck. They must not be forced to
   `/pricing/decide`.
5. ⛔ **If a payer sees the loss deck, or a trial user sees the paid
   reassurance, stop.** Do not flip pricing. Do not send mail.
6. Flip `V2_LIST_PRICING_LIVE_AT` only as its own approved change
   (§5 step 15).
7. Dry-run then `--send` the V1 email sweep (§5 steps 16–17).
   `candidates` must equal step 13's `marked`.

### 8.2 If you already wrote markers by mistake

Stop. Do not send email. Do not run `--apply` again. Treat as an
incident. This card has no undo for `creatorTrialGrantedAt` or
`migratedFromV1At`.
