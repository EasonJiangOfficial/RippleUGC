# V2 DEPLOY RUNBOOK — order matters, and one migration must be held back

Verified against **production** (`SELECT` on `_prisma_migrations`, via the repo-root
`.env.local`) and against **this branch's `prisma/migrations/`** on 2026-08-15/16.
Supersedes the untracked `tmp/plans/V2-DEPLOY-RUNBOOK.md` (last verified 2026-08-10,
"16 pending migrations" — stale; see "What changed since the old runbook" below).

This file is tracked (`docs/`), not gitignored (`tmp/`) — it lives in the repo, not on one
laptop. A guard test (`prisma/__tests__/deploy-runbook-migration-drift.test.ts`) fails the
suite if `prisma/migrations/` changes without this document being re-verified.

**⚠️ If you are reading this under pressure at 3am: read "Order of operations" (§5)
directly. Sections 1–4 are the reasoning; §5 is the checklist.**

---

## 1. The exact ordered migration list

`prisma/migrations/` on this branch has **106** migration directories (98 at this doc's
original 2026-08-15/16 verification; `20260816100000_creator_roadmap_overrides`,
`20260816110000_campaign_messaging_guild_unique`, `20260817090000_editor_application_answers`,
`20260817120000_edit_request_issue`, `20260818090000_drive_watch_folder_premium_rail`,
`20260815120000_membership_personal_brand`, `20260818120000_editor_earning_forfeit` and
`20260817090000_user_v1_migration_marker`
landed after, from eight separate branches merged
independently — all additive to the DATA (⚠️ `editor_earning_forfeit` is the one that is
NOT additive in DDL — see its note below), see each migration's own header — and all unapplied
like the rest of this list, so they are added below rather than re-triggering a full
re-verification). `membership_personal_brand`'s timestamp lexically precedes several
already-listed entries, so despite landing LAST it sorts into the MIDDLE of the pending
list below — that list is disk/lexical order (what `prisma migrate deploy` actually uses),
not landing order.
Querying production's `_prisma_migrations` directly (287 rows, 281 distinct
`migration_name`s recorded `applied`) and diffing against those directory names:

**33 are pending**, in apply order (this is also filesystem/lexical order, which is what
`prisma migrate deploy` uses — Prisma does NOT reorder by dependency):

```
20260730000000_hyper_credits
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
20260815120000_membership_personal_brand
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
```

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

## 2. The destructive one — held out of `prisma migrate deploy`

`20260808170000_delete_in_app_warmup_product` drops **4 tables** (`VaWarmupTask`,
`WarmupTask`, `WarmupEntitlement`, `VaTrendAlert`), **1 enum** (`WarmupTaskStatus`), and
**3 columns** (`ConnectedAccount.autoWarmup`, `ScheduledPost.recordWarmup`,
`ScheduledPost.warmupScheduled`). Confirmed still the only one of its kind among the 25.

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
   it and applies the other 24 cleanly.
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

**Verified as of 2026-08-15/16: this branch (HEAD `f3eabc65`) already contains all of
`origin/main`** — `git log HEAD..origin/main` returns 0 commits, `git merge-base HEAD
origin/main` equals `origin/main`'s tip. The branch is currently forward-merged. This can
change the moment anyone merges another PR to `main`, so **re-check immediately before
deploying**, not just once:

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

### Stripe — subscription tiers

| Var | Today | Must become |
|---|---|---|
| `STRIPE_PRICE_MONTHLY` (Pro, unprefixed — historical, do not rename, see `lib/stripe.ts`) | **Verified live**: $69.00/mo, ACTIVE | New Pro price. **Verified exists in Stripe**, created 2026-08-15, product "Ripple Pro": $149.00/mo |
| `STRIPE_PRICE_YEARLY` (Pro) | **Verified live**: $588.00/yr | New Pro yearly. **Verified exists**: $1,428.00/yr |
| `STRIPE_PRICE_MAX_MONTHLY` | **Verified live**: $99.00/mo | New Max price. **Verified exists**, product "Ripple Max": $349.00/mo |
| `STRIPE_PRICE_MAX_YEARLY` | **Verified live**: $948.00/yr | New Max yearly. **Verified exists**: $3,108.00/yr |
| `STRIPE_PRICE_LEGACY_PRO` | Set on Vercel + Scheduler-Poster (comma-separated) | **Add the current $69/$588 ids** to this list before flipping `STRIPE_PRICE_MONTHLY`/`_YEARLY` — existing Pro subscribers renewing on the old price must keep resolving to PRO (`lib/stripe.ts` — owner decision: no forced migration of existing subscribers). |
| `STRIPE_PRICE_LEGACY_MAX` | Set on Vercel + Scheduler-Poster | Same pattern: add the current $99/$948 ids before flipping. |
| `STRIPE_LITE_PRICE_MONTHLY` / `STRIPE_LITE_PRICE_YEARLY` | **Already set on Vercel** (added ~6h before this verification). **Verified exists in Stripe**: $49.00/mo, product "Ripple Lite". **NOT SET on any of the 3 Railway services checked** (Scheduler-Poster, Inspiration-Scraper, Portfolio-builder). | Set on Vercel already; **add to Railway too** — see gap below. |
| `STRIPE_PRICE_LEGACY_LITE` | Absent everywhere | Correctly absent — Lite is new in V2, there is no prior Lite subscriber to grandfather. Not a gap. |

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
| Portfolio-builder | worker |
| Redis | datastore |

So the worker fleet is **three services, not four**, and the three tables above are complete.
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
3. **Remove the destructive migration from the tree.** `git rm -r
   prisma/migrations/20260808170000_delete_in_app_warmup_product`, commit. Keep the deleted
   `migration.sql` available locally (it's in git history — `git show
   <pre-removal-sha>:prisma/migrations/20260808170000_delete_in_app_warmup_product/migration.sql`
   works even after the `git rm` lands on `main`). *Rollback: `git revert` the removal commit
   if caught before the next deploy — but see step 5's warning about doing this quickly.*
4. **Add the four Stripe env vars** (Vercel + Scheduler-Poster, at minimum) for the new
   Pro/Max prices, **plus the legacy-price ids for the OLD $69/$99 prices** (§4) — do this
   in the same change as step 5, not after, or existing subscribers' renewals will fire
   `STRIPE_UNMAPPED_PRICE_ID` (§7) the moment the new build is live. *No rollback once a
   renewal has already tried to sync against the wrong mapping — get this right before
   push, not after.*
5. **Push to `main`.** This triggers both the Vercel production build and every Railway
   service's release phase. ⚠️ **No rollback for the 24 additive migrations once applied**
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
8. **Apply the destructive migration by hand:**
   ```bash
   export DATABASE_URL="<pooler URL>"   # or DIRECT_URL per docs/RUNBOOK.md — this
   export DIRECT_URL="<direct URL>"     # migration has no prepared-statement-heavy SQL,
                                         # but db execute conventionally uses DIRECT_URL
   SET lock_timeout = '3s';   -- run this as the first statement in the same session,
                              -- or pass it via a wrapper; do not let the DROP COLUMNs
                              -- queue indefinitely behind a long-running query on
                              -- ConnectedAccount/ScheduledPost
   npx prisma db execute --schema prisma/schema.prisma \
     --file <path-to-restored-migration.sql-from-step-3>
   ```
   ⛔ **No rollback** — this drops tables and columns. If it fails partway, the manual SQL in
   the migration file is written to be safe to re-run (`DROP ... IF EXISTS` throughout) —
   confirm that's still true by reading the file before re-running, don't assume.
9. **Mark it resolved:**
   ```bash
   npx prisma migrate resolve --applied 20260808170000_delete_in_app_warmup_product
   ```
   (Needs the migration folder present locally — restore it to your working tree, don't
   commit yet.) *Rollback: `prisma migrate resolve --rolled-back <name>` if you resolved by
   mistake before actually running the SQL — but if the SQL already ran, resolving is
   correct and required, not optional; skipping it makes the NEXT `migrate deploy` try to
   re-run already-dropped DDL and fail.*
10. **Commit the migration folder back to `main`, push.** Now every future `migrate deploy`
    on any platform sees it on disk, matches the checksum against the resolved record, and
    skips it cleanly. *No rollback needed here — this step is purely additive to the repo.*
11. **Set the credit-pack Stripe products/prices** (§4 — these don't exist in Stripe yet,
    this is more than an env var change) and their four env vars, and the two handoff-sheet
    vars, on Vercel and Scheduler-Poster.
12. **Dry-run the legacy-user trial migration** (read-only — this flag writes NOTHING):
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts
    ```
    Read the whole plan before continuing. Expect one `GRANT` line per legacy `PRO`/`MAX`
    row whose trial has lapsed with no decision, and a `skip reason=effective-plan-…` line
    per paying subscriber / ADMIN / already-granted row. **Sanity-check the counts against
    the cohort you expect (~154 legacy rows, ~94 of them grants).** The summary also prints
    `would-mark=`, which equals `candidates` — every pre-V2 row gets the cohort marker,
    grant or no grant. If `would-grant` is 0, or is the whole table, STOP — the population
    is wrong and step 13 is not reversible. *Rollback: none needed, nothing was written.*
13. ⛔ **Apply the legacy-user trial migration.**
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/migrate-pre-v2-users-to-trial.ts --apply
    ```
    Makes **two independent compare-and-set writes** per candidate, covering *different*
    populations:
    - **the grant** (`trialEndsAt`, `creatorTrialGrantedAt`) — only rows the helper
      approved, guarded on `creatorTrialGrantedAt: null`. **This is what stops ~94 legacy
      users being force-redirected to `/pricing/decide` on their first login.**
    - **the cohort marker** (`migratedFromV1At`) — **every** pre-V2 candidate, including
      the ~60 paying legacy PRO/MAX subscribers who are deliberately *not* granted a trial.
      Guarded on `migratedFromV1At: null`, so a re-run can never overwrite the original
      migration date.

    It never touches `plan` or `trialDecisionMade`. Confirm `written=` matches
    `would-grant=`, and `marked=` matches `candidates=`, from step 12. A large `raced=`
    means something else is writing the same rows — stop and investigate.
    ⛔ **No rollback.** `creatorTrialGrantedAt` is a ONE-SHOT marker: re-running is a safe
    no-op, but that also means a granted row can never be re-granted. If you roll the deploy
    back after this step, the grant is burned for everyone it touched and re-running will
    not restore it.
    ℹ️ If the run dies partway, re-run it. The grant is written *before* the marker
    precisely so a crash leaves rows granted-but-unmarked — silent and repairable — rather
    than marked-but-ungranted, which would mail someone about a trial they never received.
    ⚠️ Eligibility is evaluated against the **wall clock**, not a fixed timestamp
    (`effectivePlan` takes no injected `now`). If a long gap opens between step 12 and step
    13, a trial that lapses in between turns a `skip` into a `GRANT`. Keep the two close
    together, and treat step 12's output as fresh for minutes, not hours.
14. **Verify on real accounts before anyone is mailed.** Sign in as a migrated user (pick an
    id from step 13's `GRANT` lines) and confirm all three:
    - the V1 → V2 notice banner renders (`components/plan/V1MigrationNotice.tsx` — it is
      gated on `migratedFromV1At != null`, so this is the live proof step 13 stamped it),
    - the account is **not** force-redirected to `/pricing/decide`,
    - the account resolves to MAX for the trial window.

    ⛔ **Then check one PAYING legacy account** (a `skip reason=effective-plan-PRO` /
    `-MAX` id from step 13). It is now marked, so it will render the banner — and the
    banner's copy describes LOSSES and a 5-video trial that a paying customer did not
    receive. **If it shows that deck, stop and do not proceed to step 15 or 17.** The payer
    notice must be gated or branched before launch; see the notice-copy spec. Marked but
    silent is the intended state for payers until then. *Rollback: none, read-only.*
15. **Edit `V2_LIST_PRICING_LIVE_AT` in `lib/pricing-legacy.ts`** to the launch timestamp,
    commit, push, confirm deploy. *No rollback other than another code change — it's a
    normal deploy, not a migration.*
16. **Dry-run the V1 migration email sweep** (read-only — writes NOTHING without `--send`):
    ```bash
    npx dotenv -e .env.local -- npx tsx scripts/send-v1-migration-emails.ts
    ```
    Its query is `migratedFromV1At IS NOT NULL AND creatorTrialGrantedAt IS NOT NULL`. The
    second clause is a **deliberate copy gate**: it narrows the migrated cohort to the rows
    the current deck is actually true for. So `candidates` here **must equal step 13's
    `written`** (the granted cohort), NOT step 13's `marked` (everyone). If it is 0, step 13
    did not stamp the marker — stop, do not pass `--send`, and re-read step 13's output.
    Check `missing email` too: those rows get the banner but no mail.

    ⚠️ **The ~60 paying legacy subscribers are deliberately NOT in this list.** They are
    marked in the database but stay silent until payer copy ships, because the current deck
    tells them they lost refreshes and editing tools they did not lose. Removing that clause
    is what ships their mail — do it only in the change that lands branched payer copy, and
    re-read this dry run afterwards, because the recipient count will jump.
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

1. **The grant comes after step 10, not after step 6.** Steps 6–9 are the window where a
   Vercel/Railway rollback is still the correct response to a problem. `creatorTrialGrantedAt`
   is one-shot, so granting inside that window risks burning it for 154 people in a rollback
   that "should" have been free. Step 10 is the first point where the deploy is committed.
2. **The grant comes before the pricing flip (15).** Step 15 is what makes V2 list pricing
   live. Every legacy user who meets the new paywall must already be holding their trial when
   it appears — that ordering is the entire point of the migration.
3. **The marker is stamped (13) before anything selects on it (14, 16, 17).** The banner and
   the email sweep both read `migratedFromV1At`, and the sweep's cohort query is *only* that
   predicate. Run either one first and it silently matches zero rows and reports success.
4. **The email goes out last.** It must land after the banner is proven to render (14), so
   the in-app notice it refers to actually exists, and after pricing is live (15), so it does
   not describe prices `/pricing` is not yet showing.

⚠️ **Day 6–7 after step 13: the whole migrated cohort's trial ends on the same day.** The
daily 09:30 `trial-end-alerts` cron (`worker/index.ts:2523`) selects `plan:"MAX",
stripeSubscriptionId:null, trialDecisionMade:false` **within a ±24h `trialEndsAt` window**
(`worker/index.ts:2543-2546`). A migrated legacy row keeps `plan='MAX'` and has neither a
Stripe subscription nor a recorded decision, so it matches that selector — correctly, and
**not** on migration night: its `trialEndsAt` is 7 days out, far outside the window.

The consequence is a *burst*, not a false alarm. Because step 13 stamps one `trialEndsAt`
for everybody, every migrated user gets "trial ending soon" and then "trial has ended" on
the same two days, ~6–7 days after launch. Expect a synchronized spike in that cron's email
volume and in `/pricing/decide` traffic; make sure support is staffed for it and that the
outbox drain can carry the batch. Nothing needs to be changed before step 13 — this is a
capacity and comms note, not a blocker.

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

## What I could not verify (marked explicitly, not silently assumed)

- ~~`HANDOFF_SHEET_TAB`'s real value~~ — **resolved 2026-08-15.** `HANDOFF_SHEET_REFRESH_TOKEN`
  is now minted and working; a live `spreadsheets.get` confirmed the sheet has one tab,
  titled "Untitled" (gid `523328449`), with a 17/17 exact header match. See §4.
- ~~**The fourth Railway service's exact name and variable list**~~ — **resolved 2026-08-15.**
  There is no fourth service. A full (untruncated) enumeration of the Railway project returns
  Scheduler-Poster, Inspiration-Scraper, Portfolio-builder and Redis — three workers plus the
  datastore. `prepost-warmup` is a stale reference in `docs/DEPLOYMENT.md` to the deleted
  bot-warmup feature. See §4.
- **Whether the new $149/$349 Stripe prices are correctly attached to the live product/
  webhook configuration end-to-end** (checkout flow, webhook mapping) — I verified the
  Price *objects* exist with the right amounts and are ACTIVE; I did not run a live checkout.
