# V2 LAUNCH HANDOFF — 2026-09-06 (updated after 12 fix lanes landed)

Read this top to bottom before doing anything. Everything here is measured
unless it says otherwise.

---

## 0. LIVE PRODUCTION INCIDENT — 2026-09-07, FIXED

**Symptom (owner, verbatim):** *"multiple people are having problems with
uploading"*, *"on production"*. Discord: *"uploads wont work for me for some
reason"*.

**Root cause:** Vercel production had **107 env vars and not one storage var**
— no `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` or
`S3_BUCKET_NAME`, in *any* Vercel environment. The Railway workers had all
four. So every Vercel path through `lib/storage.ts` threw
`StorageNotConfiguredError`. The two deploy targets hold SEPARATE env sets and
nothing reconciles them.

**Measured** (`get_runtime_errors`, 24h window, before the fix):

| Route | Failures | Users | First seen |
|---|---|---|---|
| `[resolve-image]` (`/api/campaigns`, community dashboards) | 1581 | 5 | 2026-07-12 |
| `/api/videos/multipart/create` | 18 | 3 | 2026-09-06 22:19 |
| `/api/user/avatar`, `/api/brand/logo` | 2 | 1 | — |
| `/api/videos/[id]/stream` | 1 | 1 | — |
| `/api/videos/from-drive` | 1 | 1 | — |

The image-signing half had been broken for ~2 months and was invisible because
those routes still answered **HTTP 200** — it showed up only in the runtime
error table, never in a status code.

**Fix applied:** copied the four vars from `.env.local` to Vercel production
(keys as `Secret`, region/bucket as `Config`) and redeployed the SAME commit
(`dpl_CiSUtvBR3sfs3ZuraN3fw3f47inZ`, Ready, aliased to `*.rippleugc.com`).
Before writing, the values were confirmed byte-identical to Railway's by
sha256 prefix, and proven live with a read-only `ListObjectsV2 MaxKeys=1`
against `auto-ugc-761095311734-us-east-1-an` (us-east-1).

⚠️ **Vercel captures env per deployment** — adding a var does nothing until a
redeploy. No code change was involved.

**Proven:** vars present on production; redeploy Ready and aliased; credentials
valid against the right bucket; zero storage errors on the new deployment.
**NOT proven:** an authenticated upload driven end to end. Nobody has uploaded
a file through the new deployment yet. **Owner: upload one video on
www.rippleugc.com to close this out.**

**Env drift audit:** every Railway var name was diffed against Vercel
production. Only 4 differ and all are correctly worker-only
(`WORKER_ROLES`, `POSTING_PAUSED`, `NON_ADMIN_PROVIDER`,
`CLAUDE_CODE_OAUTH_TOKEN`). S3 was the sole real drift.

**Also answered for the Discord reply:** Snapchat is NOT supported — the
`Platform` enum on `main` is `INSTAGRAM | TIKTOK | YOUTUBE | FACEBOOK` (the
same four the trial's "5 boosted posts across 4 platforms" ruling prices).
"Where is the option to upgrade?" — `components/layout/Sidebar.tsx:1264`
renders "Upgrade to Pro" **only for genuine FREE creators**, so a paying user
sees no upgrade entry point and must reach `/pricing` directly. V2's
lite→pro→max upgrade prompts fix this; on today's production it is a real gap.

---

## 1. WHERE THE CODE IS

- Launch branch: **`v2/catchup`**, head **`5736b4364`**, pushed.
- **~1846 commits ahead of `main`.** Production runs `main`; NOTHING here is live.
- Working checkout: `.claude/worktrees/v2-lite-editing-lock`.
- Sealed QA worktree: `.claude/worktrees/v2-qa` — keep in sync with
  `git -C <v2-qa> merge --ff-only v2/catchup`. Never commit there.

### The gate is green and it is real
```
tsc --noEmit    exit 0   (at --max-old-space-size=10240; 5120 OOMs, exit 134)
npx vitest run  exit 0   42,954 passed | 0 failed
```
`test-gate` decides on the child's REAL exit code, so a run with 0 failures can
still exit 1 (the `#745` teardown class) and refuse a push. Five worker modules
caused that today and were fixed; if it returns, look for a module-level
floating promise that `console.log`s after a test finishes.

## 1b. WHAT LANDED TODAY — 12 lanes, all merged and pushed

Real defects, each measured before and after:
- **A delete took 18 posts down to 1.** `?? 1` was a FAIL-OPEN default on a
  delete branch: count missing -> "only this post" -> delete the Video ->
  cascade took every sibling. Now counted fresh and fail-CLOSED.
- **The editor onboarding page 403'd its own cards** — five endpoints. An
  approved editor could not onboard at all.
- **A deleted lesson walled a creator out of the product, permanently**, with
  no creator-side remedy. Lessons that do not resolve are now pruned before
  the roadmap is built.
- **`/api/oauth/instagram/debug` answered any stranger** with NEXTAUTH_URL, the
  redirect_uri and the full Meta authorize URL. Admin-gated.
- **A demoted admin was trapped impersonating somebody forever** — the audit
  row could never be closed. Exempted that one path.
- **A credit top-up credited `metadata.credits` and never read what was PAID**
  ($750 of value for $300). Now refused below the redemption floor, which also
  gave `lib/credits/pack-floor.ts` its first production call site.
- **The editor claim cap could be raced past**, and a refusal blamed "another
  editor" for a job the CREATOR had withdrawn.
- **UNKNOWN email-outbox rows had no reconciliation path** despite a docblock
  promising one.
- **A retained failed job permanently bricked filmstrip/transcribe re-enqueues.**
- **Creator Catalyst wind-down** — effective-plan override (no plan write, no
  Stripe change, no migration), reaching the credit engine AND editing.
- **Trial boundary** — leftover posts PAUSE at trial end (derived, nothing
  written or deleted; resume by subscribing), and scheduling beyond the trial
  is refused at the server with both exits named.
- **Onboarding** — a finished step is never re-locked. PRO went from 14% with
  `finances` LOCKED to 71% with it done.

## 2. AGENTS STILL RUNNING

Two, both `isolation: worktree`, both commit on their own branch and do NOT push.
Integration is: merge ONE branch, run the full gate, then the next. Never merge
two and gate once — a red one hides behind a green one.

| Lane | Job |
|---|---|
| trial grant 4 platforms | `TRIAL_GRANT_PLATFORMS_PER_VIDEO` 3 -> 4, so the grant derives to **30** credits (was 27.5). ~37 files mention the old figure; the sweep is the work. |
| Catalyst tail | remaining wind-down surfaces |

Find them with `git branch --list 'fix/*'`.

## 3. OWNER DECISIONS — ALL ANSWERED TODAY

Recorded so they are not re-litigated:

- **Creator Catalyst** -> *"Force LITE anyway — I want the cost off my books"*.
  Shipped as an effective-plan override, NOT a plan write (LITE is not in
  production's `Plan` enum until the migrations land, and `syncPlanFromStripe`
  would rewrite the column on every page load).
- **Onboarding** -> *"they shuold only have to complete the new steps"* and, on
  the follow-up, "never re-lock finished work". Shipped; the deliberate
  "out-of-order progress does NOT unlock" rule was retired as the stated cost,
  with its three tests MOVED (not deleted) and the trade written in place.
- **Trial** -> *"trial is 7 days and 5 posts worth of credits"*,
  *"5 boosted posts across 4 platforms"*. **7 DAYS ends it — the clock alone.**
  `isTrialOver` reads `trialEndsAt` and no post count; `TRIAL_FREE_POSTS = 5`
  is a DESCRIPTION of the grant's size and its own docblock says
  "⛔ FIVE POSTS ENDS NOTHING".
  ⚠️ The 2026-08-15 ruling "5 posts, no clock" is SUPERSEDED. It still appears
  in `docs/V2-DEPLOY-RUNBOOK.md` (~:1377) — correct it before quoting it. It
  cost a subagent a full round today.
- **Trial end** -> leftover posts pause, and scheduling beyond the trial is
  prevented. Both shipped.

### Still owed by the owner
- **Merge `v2/catchup` -> `main`.** See §10.
- **Admin -> Portfolio builder -> Settings -> "generation enabled" OFF.**
  `/portfolio-maker` is public and 200s but its worker was deleted; a
  submission emails "we're building it" and nothing builds. Measured against
  production Redis: `waiting 0, active 0, consumers 0`, last completed job
  2026-06-21. Dormant, not stranded.
- **Attach the IG/FB scrapers to the boosted campaign** before launch.

## 4. MIGRATIONS — PROVEN, NOT APPLIED

**57 pending.** They apply **automatically** on the V2 merge; there is no
command to run:
- Vercel `package.json:11` — `prisma migrate deploy && next build` when `VERCEL_ENV=production`
- Railway `railway.toml:51` — `releaseCommand = "npx prisma migrate deploy"`

Both build from a fresh git checkout of the pushed commit, not from a laptop.

**Proof it is safe** (`integration/migration-chain-replay.integration.test.ts`):
builds a scratch Postgres from `origin/main`'s own migration contents, replays
this branch's pending set on top, checks `migrate diff`. **exit 0, zero drift**,
re-run is a no-op. Run it with the local lane credentials, not `postgres:postgres`.

### The trap that was defused — do not undo this
`20260808170000_delete_in_app_warmup_product` and
`20260826120000_drop_in_app_warmup_product` are now permanent `SELECT 1;`
no-ops. They used to drop 4 tables, an enum and 3 columns —
`ConnectedAccount.autoWarmup`, `ScheduledPost.recordWarmup`,
`ScheduledPost.warmupScheduled`. `origin/main`'s Prisma client still declares
all three (`schema.prisma` 1244, 1425, 1426), so its generated client names them
in the SELECT list of **every** `ScheduledPost` read, **including the publish
worker's queue query**. `migrate deploy` runs BEFORE `next build` on Vercel and
before the worker boots on Railway — so on the launch push those drops would
have landed while `main` was still serving. **Publishing would have stopped for
the length of the build.**

The real teardown is **owed as a follow-up PR** once V2 is live and verified.
Procedure: `docs/deferred/README.md`. SQL preserved: `docs/deferred/drop-warmup-tables.sql`.
Pinned by a test so it cannot be quietly re-armed.

**Optional de-risking (my recommendation):** apply them ahead of the merge so
launch night is code-only. Everything left is additive, so production keeps
running `main` happily with unused extra columns.
```bash
DATABASE_URL="<production URL>" npx prisma migrate status   # expect 57 pending
DATABASE_URL="<production URL>" npx prisma migrate deploy
```
I never ran this — production is read-only for agents.

---

## 5. PRORATION — ALREADY CORRECT, NO WORK NEEDED

Owner asked: old MAX/PRO users upgrading to the new plans must be prorated, not
charged a lot more. **This is already built**, in `lib/stripe/live-plan-change.ts`
via `applyLivePlanChange`, called from `app/api/stripe/checkout/route.ts:~190`.

- A **live** subscription is changed **in place** with
  `proration_behavior: "create_prorations"` — Stripe credits the unused part of
  the old price. It never falls through to a second Checkout, which would
  double-bill the overlap.
- A tier **step down** at the same interval is allowed in place (owner ruling
  2026-08-31), specifically so a MAX subscriber can choose Lite on merge day.
  A **shorter interval** is still refused — that throws away months already paid.
- The credit is a **credit, not a refund** (Stripe does not refund a negative
  proration). Owner: *"On the downgrade credit thing, yeah that's fine."*
- The update clears **both** `cancel_at_period_end: false` **and**
  `cancel_at: null` — two independent fields. Without the second, a Creator
  Catalyst member who buys a V2 plan on 1 September would swap onto the new
  price and still have Stripe delete it on the 15th.

I verified this by reading the source; I did **not** run a live Stripe
transaction, and must not.

---

## 6. WHAT IS LEFT

⚠️ **`__tests__/qa/**` is EXCLUDED from the main `npx vitest run`.** A green full
suite says nothing about it. Re-measure rather than trusting any number here:
```bash
cd .claude/worktrees/v2-qa
git merge --ff-only v2/catchup
bash scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa
```
Was 30 red at the start of the day. Twelve lanes have landed since and I have
NOT re-measured — do not quote a number that was not just observed.

### Known open, with the reason
- **`cpb-01`** — the boosted-charge gate demands a GRANT under the *containing*
  cycle key, which by construction never exists, so it **defers forever**. The
  patch is one `where` clause (`cycleKey: { gte: cycleKey }`) in
  `lib/plan/boosted-campaign-billing.ts:1556-1573`. Its first assertion is ALSO
  self-contradictory — lines 71 and 74 demand the same array equal
  `["2026-10-15"]` and contain `"2026-09-15"` — so that case must move to the
  ruling regardless.
- **`cpb-04`** — the test pins the fix in the wrong layer. Making it green as
  written would let any at-least-once webhook redelivery **double-charge on
  every money path**. The real one-line fix is at
  `lib/scheduling/hooks.ts:861` (use `premiumPostChargeState`'s key, not the
  bare one); the test still needs re-pointing at `recordScheduledPostsCreated`.
- **`app/api/posts/draft/route.ts:97`** has the same `setHours(9)` server-zone
  bug that was fixed on the editor rail today. Now out of sync.
- **Nothing watches the watcher.** `checkHeartbeatStaleness()` has one call
  site, inside the process it monitors. If Scheduler-Poster dies, publishing,
  payouts, escrow, every digest AND the staleness alarm stop together.
- **The plaintext 2FA code is in an outbound HTTP header** —
  `lib/email/two-factor.ts:60` sets `messageKey: \`2fa-code-${to}-${code}\``,
  which becomes the `Idempotency-Key` to Resend, while the route's docblock
  claims the code is never logged or returned.
- **`STRIPE_PRICE_LEGACY_LITE` is empty and that is CORRECT** — it lists
  RETIRED price ids and Lite has never been sold. It only matters the day a
  Lite price is rotated. (An audit ranked this HIGH; that was overstated.)

### Production Stripe config — set today, unverifiable by me
All are `Secret`/Hidden, so I set values I cannot read back. The write
succeeded; the stored value is unproven until the V2 build resolves a price.
| Variable | Now points at |
|---|---|
| `STRIPE_CREDIT_PACK_CREATOR/STUDIO/AGENCY_PRICE_ID` | today's $282 / $698 / $1,656 (were the 09-02 prices) |
| `STRIPE_V2_LOYALTY_COUPON_ID` | `v2-loyalty-30-first-month` (was UNSET — the 30% offer was silently off) |
| `STRIPE_LITE_PRICE_MONTHLY` / `_YEARLY` | $49 / $528 |

⚠️ **These are STAGING for the V2 merge build, not a hotfix.** Vercel reads env
at BUILD time and none of this code is on `main`. I earlier called the pack
mispricing a "live money loss" — **that was wrong**: `/credits` 404s on
production, there is no purchase path, nobody could buy a pack. Every money
finding today is gated behind the merge.

## 7. PLAYWRIGHT — BLOCKED, AND THE UNBLOCK IS ONE ENV VAR

```
3 failed · 160 did not run
[setup] · [setup-brand] · [setup-creator]
```
Login requires a 6-digit email 2FA code; `e2e/helpers.ts:150` still does
email+password and waits for `**/dashboard`, so it times out on the "Enter your
code" screen. **The suite has been dead since 2FA landed — it was never green
on 17 August, it simply last RAN then.**

`lib/feature-flags.ts:139` has a master kill switch:
```bash
cd .claude/worktrees/v2-qa
echo 'TWO_FACTOR_ENABLED=false' >> .env.qa
bash scripts/qa/infra/down.sh && bash scripts/qa/infra/up.sh   # the app reads it at BOOT
bash scripts/qa/infra/qa.sh playwright test --reporter=line
```
Trade: unblocks all 160, but the 2FA path is then not exercised. Lane-only —
production has never set it, and unset/`true` keeps 2FA on.

The alternative (keeps 2FA under test, ~40 lines): capture full emails in
`scripts/qa/stubs/server.mjs` and add `GET /qa/emails`, then parse the code.
`/qa/recorded` will NOT do — it truncates bodies at 800 chars and the code sits
past the inlined CSS. **Do not read the code from the `Idempotency-Key`
header** even though it is there today; see §8.

⚠️ **NO FLOW HAS BEEN VERIFIED END TO END.** The green gate proves no
regressions. It does NOT prove a creator can sign up, connect an account,
schedule a post and see it publish. The **editor side has zero e2e coverage**
and no editor-journey spec exists.

## 8. FINDINGS RAISED BUT NOT FIXED

1. **The plaintext 2FA code is in an outbound HTTP header.**
   `lib/email/two-factor.ts:60` sets `messageKey: \`2fa-code-${to}-${code}\``,
   which becomes the `Idempotency-Key` sent to Resend. The route's own docblock
   says *"The code is never logged or returned"* — that claim is false. Resend
   already receives the code in the body, so the marginal exposure is to
   anything that logs outbound headers. Worth hashing.
2. **Nothing watches the watcher.** `checkHeartbeatStaleness()` has exactly one
   call site, inside `worker/index.ts` — the very process it monitors. If
   Scheduler-Poster dies, publishing, payouts, escrow, every alert digest AND
   the staleness alarm stop together, and nothing pages.
3. **21 of 52 crons write no heartbeat**, so their silence is undetectable.
   Agent 1 is on the money-cron half of this.
4. **The five enrich boot registrations run once at module load with no retry**,
   and `withCronLock` fails CLOSED on a Redis error (warns, returns
   `{ran:false}`, does not throw). A Redis blip at boot leaves the repeatables
   unregistered until the next deploy, with only a WARN and no stale heartbeat.

---

## 9. HOUSE RULES THAT COST ME TIME TODAY

- `__tests__/qa/**` is excluded from the main suite. Run it separately.
- The sealed QA lane is up on **:3100**; stubs on **:4100**; lane Redis on
  **:63801**; lane DB `ripplev2_qa`. Never touch **:3000** (owner's dev server).
- **Never** prefix `NODE_OPTIONS` inside the `v2-qa` worktree — a caller's
  prefix REPLACES the variable the egress guard lives in. Use `qa.sh`.
- `test-gate` decides on the child's real exit code, by design. A suite with
  **0 failed tests** can still exit 1 (the `#745` teardown class) and refuse a
  push. I fixed five worker modules that caused it; if it returns, look for a
  module-level floating promise that `console.log`s after a test finishes.
- Two agents in one worktree collide through the **git index**, not just files.
  One worktree each.
- Agents branched from `main` (~1800 behind) in 5 of 7 earlier dispatches. Every
  brief must carry a pinned base SHA **and** a self-check.

---

## 10. IF YOU DO ONE THING

Merge `v2/catchup` into `main`. Boosted campaigns are not being charged and
credit cycles are not rolling over, because the crons that do it exist only on
this branch. Everything else in this file is smaller than that.
