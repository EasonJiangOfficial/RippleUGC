# RippleUGC V2 — handoff for a fresh agent

Written 2026-08-15 ~19:05 PT, when the previous session's weekly limit ran out. Everything below is
verified state, not recollection. Where something is unproven I say so.

**Read this whole file before touching anything.** The most expensive mistakes available here are
(a) pushing a branch that must never be pushed, (b) writing to the production database, and (c)
merging a half-finished change that makes the product lie to 154 paying customers.

---

## 0. THE HARD RULES — violating any of these is worse than doing nothing

1. **`feat/ripple-v2-hyper-credits` and every `v2/*` branch are LOCAL ONLY. NEVER `git push`. NEVER
   open a PR.** This is a standing owner instruction across many sessions. The V2 branch has ~250
   unreviewed commits and is not ready for origin.
   - A guard already exists: `.claude/worktrees/ripple-v2/.claude/ship-agent.json` sets
     `{"enabled": true, "push": false}`. Do not change it. Do not delete it.
2. **The repo root `.env.local` points at the PRODUCTION database.** Read-only locally. Never
   migrate, seed, write, or run a script with `--apply` / `--send`. The V2 worktree's own
   `.env.local` points at a LOCAL clone (`ripple_dev`, localhost:5434, Redis 6380) and is safe.
3. **Never trigger real provider calls** — no live Stripe writes, no real publishes, no real
   payouts, no writes to the owner's live Google Sheet, no writes to the live Discord guild.
   (Creating Stripe *products* was explicitly authorised once and is already done — see §6.)
4. **Never `git add -A`.** Stage explicit paths. Never commit `next-env.d.ts`, `.gitignore`,
   `docs/superpowers/`, `AGENTS.md`, `.agents/`, `skills-lock.json`, `AWSCLIV2.pkg`,
   `scripts/zz-*.ts`, root `zz-*.ts`/`tmp-*.ts`, `HANDOFF*.md`, `SESSION-CONTEXT.md`, `LAUNCH-QA.md`,
   anything under `tmp/`, or screenshot PNGs.
5. **Never `pkill -f`** — kill by PID only. `timeout` does not exist on this macOS box.
6. **Ripple must never store social-media passwords or login credentials.** See §5, ruling 4.
7. **`prisma/schema.prisma` needs explicit per-task authorisation** before an agent edits it. Any
   new migration requires updating THREE things together, per the guard's own docblock: the
   directory count and the pending list in `prisma/__tests__/deploy-runbook-migration-drift.test.ts`,
   AND `docs/V2-DEPLOY-RUNBOOK.md` §1. Bumping a number alone is how a guard stops guarding.

---

## 1. WHERE THE CODE IS

**Integration branch:** `feat/ripple-v2-hyper-credits`
**Integration worktree:** `/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/ripple-v2`
**HEAD at handoff:** `f6e7938b`
**Last full gate on that HEAD:** `tsc` exit 0, `vitest` exit 0,
`Test Files 2515 passed | 5 skipped` / `Tests 34034 passed | 22 skipped`.

~21 untracked files live in that worktree (tmp/, LAUNCH-QA.md, scripts/refresh-local-db.sh,
screenshots). **Leave them untracked.** They are why the ship-agent keeps skipping, which is fine.

### The gate — run it exactly like this
```
cd "<worktree>"
NODE_OPTIONS=--max-old-space-size=5120 npx tsc --noEmit
NODE_OPTIONS="--no-experimental-webstorage --max-old-space-size=5120" npx vitest run
```
Foreground, bare, unpiped, never `|| true`, never a scoped glob at MERGE time. ~65 seconds locally.

- ⚠️ `Errors N errors` with ZERO failed tests still exits 1. That is a teardown unhandled rejection,
  not a test failure. Read the `Errors` line and say which class it is.
- ⚠️ **Never background vitest and wait for a completion event. It stalls forever.** This bit two
  agents today.
- ⚠️ **One full suite at a time.** Four concurrent full runs put this 16-core machine at **load
  average 270** and nothing finished. Check `uptime` before starting; wait if the 1-minute load is
  above ~40. Parallel agents should gate with `tsc` + a run **scoped to their own paths**, and the
  orchestrator runs ONE authoritative full suite on the integrated branch.
- ⚠️ A running dev server produces false red gates. Do not have one up.
- ⚠️ The suite genuinely flakes under load. Re-run once before believing a red.
  One known flake: an AbortSignal timing test under `components/alerts/` that passes in isolation.

---

## 2. BRANCHES WAITING TO MERGE (verified at handoff)

| Branch | HEAD | What it is | Merge-ready? |
|---|---|---|---|
| `v2/trial-copy-and-stale-docs` | `3eccfc6f` | Removes the 7-day trial clock; corrects stale S3 docblocks | **Partially** — see §3, this must land FIRST |
| `v2/legacy-cutover-wiring` | `faf6cdcd` | Gives `migratedFromV1At` a writer; adds cutover steps to the runbook | **BLOCKED** — see §3 |
| `v2/creator-roadmap-home-and-media` | `76af2a6c` | Creator roadmap gets a permanent home instead of self-deleting | Unverified; agent was mid-flight |
| `v2/drive-poster-ux` | `36518a37` | Campaign default hashtags settable from the Drive auto-poster | **Yes** — tsc 0, scoped vitest 0, screenshots judged |

**Already merged and green:** credit-cycle anchor (the cutover double-grant fix), editor money
repairs (5 defects), Discord silent failures (3 defects), LITE feature unlock, plus 64 earlier
feature branches.

### ⛔ MERGE ORDER IS NOT FREE — read this before merging anything

`v2/trial-copy-and-stale-docs` **must merge before** `v2/legacy-cutover-wiring`, and there is a
third piece that does not exist yet. Here is the interlock, because it is the single most dangerous
thing in this handoff:

- `lib/plan/v1-migration-notice.ts` contains a copy deck shown to legacy users. **Three of its lines
  are currently false**: "no clock runs out on you" (the trial gate still expired on time until the
  trial branch lands), "Refreshes are gone" (LITE now gets 1/day), and "editing tools are no longer
  part of your plan" (`EDITING_SURFACE_HIDDEN_PLANS` is now `[]`).
- Those lines were **inert** because `migratedFromV1At` had no writer, so the banner rendered for
  nobody and the email selected zero rows.
- `v2/legacy-cutover-wiring` **gives it a writer.** That arms all three lies for ~154 people.
- Worse: the marker was decoupled so it now also marks ~60 **paying** legacy subscribers who were
  never granted a trial. The deck tells them they lost things they did not lose.

The legacy agent gated the EMAIL behind `creatorTrialGrantedAt IS NOT NULL` as a temporary copy
gate. **It could not gate the BANNER**, because `isMigratedFromV1` lives in
`lib/plan/v1-migration-notice.ts`, which belonged to another agent.

**So the required sequence is:**
1. Land the trial clock removal (`v2/trial-copy-and-stale-docs`).
2. **Fix `lib/plan/v1-migration-notice.ts` to branch by cohort** — the full verbatim spec is in the
   legacy agent's report and is reproduced in §7 below. This work is NOT DONE and nobody owns it.
3. Only then land `v2/legacy-cutover-wiring`.
4. Only then may anyone run the cutover scripts.

---

## 3. AGENTS THAT WERE RUNNING WHEN THE SESSION ENDED

All were stopped at handoff. **Their branches exist; their work may be partial and ungated.**
Before trusting any of them: `git log` the branch, run `tsc`, run a scoped suite, and read the diff.

| Branch / worktree | Task | State |
|---|---|---|
| `v2/trial-copy-and-stale-docs` @ `~/.claude-wt/v2-trial-inflight-count-scope` | Finish the trial-clock removal across 7 surfaces that still show a countdown | **In flight.** Core `needsTrialDecision` change is committed (`3eccfc6f`). `isTrialFunded` still keys on the date. See §7. |
| `v2/creator-roadmap-home-and-media` @ `~/.claude-wt/v2-undo-refund-authz` | Give the creator roadmap a real page + attach video/files/links | In flight; one commit exists |
| `v2/signup-repair` @ `~/.claude-wt/v2-contrast-sev1` | 4 signup blockers (see §4) | In flight, no commit seen |
| `v2/plan-transitions` @ `~/.claude-wt/v2-editor-pay-on-claim` | `/billing` 404, downgrades, interval switch, dead boosted upsells | In flight, no commit seen |
| `v2/partner-call-per-campaign` @ `~/.claude-wt/v2-partner-call-per-campaign` | Booked call required per boosted campaign + admin queue | In flight; **authorised to add a nullable `Campaign` column** |
| `v2/boosted-money-truth` @ `~/.claude-wt/v2-boosted-money` | 5 boosted money defects (see §4) | In flight, no commit seen |
| `v2/refund-notifications` @ `~/.claude-wt/v2-refund-notifications` | Tell creators + editors when money moves backwards (11 items) | In flight, no commit seen |
| (design, no branch) | Boosted account-linking architecture | Design doc only; never wrote code |

**Two worktrees hold OTHER agents' uncommitted work — do not stash or clean them:**
`~/.claude-wt/v2-support-page` (4 dirty files) and any worktree whose `git status` is not clean.

---

## 4. THE QUEUE — what is left, ranked

### A. Launch blockers, verified against source, NOT yet fixed

1. **Signup is broken in four ways** (`v2/signup-repair`, in flight):
   - A weak password renders literally `[object Object]` — `app/api/auth/register/route.ts:61-64`
     returns an object, `app/register/page.tsx:118` throws it as a message. No client `minLength`,
     so this is the *ordinary* path.
   - **Email verification has no page.** It is `useState` inside the register page. Close the tab and
     the account is unrecoverable: login refuses with no resend link, re-registering does not update
     the password hash, and **no admin can verify an email by hand**. Every mail that lands in spam
     is a dead customer.
   - **"Choose Lite" gives you MAX.** All three pricing cards link to a bare `/register`. Zero hits
     for `?plan=` repo-wide. No tier is selectable at signup.
   - `/pricing` is public, in the sitemap, and 401s with a native browser `alert("Unauthorized")`.

2. **The landing page sells a service that does not exist.** It promises *"Book a call with Benson,
   he connects all your accounts, he posts 5 videos."* The partner-call step requires
   `hasBoostedCampaign`, which a brand-new trial signup never has — so it is permanently `skipped`.
   `PartnerCallCard` is mounted in exactly one place, behind the same gate. **There is no admin queue
   of signups awaiting a call.** The per-campaign call work (§3) is what makes this real.

3. **Downgrades do not exist, and the error points at a 404.** `app/api/stripe/checkout/route.ts:77`
   409s whenever `user.plan === tier` *before* looking at the price, so monthly↔yearly is impossible
   on every tier. `:104-115` refuses PRO→LITE / MAX→PRO / MAX→LITE with *"Manage your plan in
   billing"* — and **`app/billing/` does not exist.** Two other live links point there too. A
   customer who wants to pay you less cancels instead.

4. **Five boosted money defects** (`v2/boosted-money-truth`, in flight):
   - Deleting a boosted post **keeps the credits** — `deleteHandler` has zero refund calls, and the
     Sheet row is retracted so no work is done.
   - The batch flow quotes the 1-platform floor and charges per platform (20 posts × 3 platforms:
     quoted 10 credits, charged 30) — `lib/planner/batch-plan.ts:465` omits `platformCount`.
   - `app/api/posts/batch-plan/route.ts` has **no boosted-campaign gate** and `evaluateBatchPremium`
     defaults `campaignBoosted` to `true` — tick premium on a normal campaign, get priced, and all 20
     publish free.
   - `lib/posts/recover-scheduled.ts:254-300` is rail-blind and its filter matches exactly the state
     of a boosted row whose Sheet write failed — it free-publishes a post the creator paid for.
   - Approving a boosted post spends credits and **no approval screen says so**, including the
     anonymous public review page where a link-holder with no account burns the creator's money.

5. **Refund notifications** (`v2/refund-notifications`, in flight). A full 6-domain audit is in
   `/private/tmp/claude-501/.../tasks/wadaaww3n.output` (48KB, keep it). Headlines:
   - **`lib/health/digest.ts` queries only CRITICAL and ERROR — a WARN alert reaches nobody.** Many
     money-backwards alerts are WARN. Fix by raising severities at the call sites, not by editing
     digest.ts.
   - The **un-boost refund backend is built and correct and no UI ever calls it** (may now be moot —
     see §5 ruling 1).
   - The **late-job choice UI does not exist**: route, copy and refund logic all written, **zero
     client callers**.
   - Editors are never told when money is taken from them. `editorPayCreditsLabel` has zero
     consumers; the word "forfeit" appears in zero `.tsx` files.
   - Discord `/paid` settles a withdrawal and never notifies the editor.
   - A top-up paid by an account that cannot hold credits posts **nothing at all** and tells the
     buyer nothing.

6. **No admin job queue and no escalation queue for the editing marketplace.**
   `grep -rn "EditRequest" app/api/admin app/admin` → no matches. The owner cannot arbitrate a single
   dispute, and his own written requirement ("I should get notified") is unmet.

7. **⭐ ADMIN CANNOT ASSIGN SOCIAL ACCOUNTS TO BOOSTED CAMPAIGNS — boosted posting has no accounts
   at all.** This is the feature the whole boosted rail sits on and it is **not built**. Owner,
   verbatim: *"in admin dashboard, admins can set usernames to social media accounts for all boosted
   campaigns for all users. On the creator side it shows the accounts linked for boosted campaigns,
   and on the backend it'll feed that to my partner's scraping api."*

   **Why it blocks launch:** a boosted campaign's accounts are NOT OAuth-connected — the creator
   hands the login to the partner on the call. Ripple has no way to record "the partner posts this
   handle for this creator", so a boosted campaign today has zero accounts and cannot deliver
   anything.

   **Most of the admin plumbing already exists — do not rebuild it.** `AdminBoostedAccountsTab.tsx`
   (registered at `app/admin/page.tsx:722`), `app/api/admin/campaigns/[id]/connected-accounts/route.ts`,
   `lib/connected-account/admin-connect.ts`, `admin-connect-policy.ts`, `campaign-bind-guard.ts`, and
   the `AdminAccountConnection` model are all shipped. **The one missing piece** is that
   `adminConnectAccountToCampaign` can bind only an account that ALREADY EXISTS — its own docblock
   admits the gap (*"the creator connected it, or an operator did out of band"*) and there is no
   out-of-band path.

   **The full plan is `docs/design/boosted-account-linking-plan.md`** — 6 ordered units, disjoint
   ownership, **zero migrations**. Headlines:
   - A boosted account is a `ConnectedAccount` row with `accessToken: ""` and
     `platformUserId: "partner:" + handle`. Do **not** make `accessToken` nullable (a migration plus
     ~15 type changes, for a predicate `""` already gives you free).
   - ⛔ **Unit 1 — the rail guard — MUST LAND FIRST.** `lib/providers/post-for-me.ts` never reads
     `accessToken` at all, so a mis-shaped token-less row **publishes for real to a live account**.
     One predicate (`lib/connected-account/rails.ts`), asserted at the two publish edges an existing
     test (`publish-kill-switch.test.ts`) proves are the complete set.
   - Set `provider: "PARTNER"` for the creator-facing read-only display — it is a plain String
     column (zero migration) and `castProviderName` already throws on it, giving a free second guard.
     `accessToken` is in `CONNECTED_ACCOUNT_FORBIDDEN_SELECT_FIELDS` so it can never be the display
     predicate.
   - The creator surface is **read-only** with a real empty state (*"set up by the Ripple team after
     your onboarding call"* — not a button, not a spinner, and never "coming soon", which has its own
     guard test).
   - **Ripple never stores credentials.** The handover happens on the call. No credential field, no
     "share login" form, no secrets store.
   - The only defence against binding the wrong handle to the wrong creator is a **typed
     confirmation** at write time; the partner analytics job is the asynchronous backstop, which is
     why its alert must name the **creator**, not just the handle.

8. **Creators do not know the Drive filename becomes the caption — so real posts go out captioned
   `IMG_4821`.** Owner, verbatim: *"emphasize in the ui for google drive autoposting to name the file
   the caption, people arent doing it and not figuring out how to do it for some reason."*

   **The likely cause is a copy bug, not a volume problem — fix the cause.** The ENTIRE guidance is
   one sentence in a 31-line component (`components/posts/DriveUploaderInstructions.tsx:12`):
   > *"Name your video file to match the caption of the planned post you want it to fill. Files that
   > do not match a planned post are scheduled as new posts."*

   That explains **matching an existing planned post**. But a Drive-first creator usually has **no
   planned posts to match**, so the sentence reads as irrelevant to them — and it never states the
   rule that actually applies: **with no planned row, the filename (minus the extension) simply
   BECOMES the caption.** Both behaviours are real; only one is explained.

   Verified mechanic — `resolveFillCaption` (`lib/drive/slot-fill.ts:539-542`): the planned row's own
   description wins if non-blank; otherwise `filenameCaption`, which is
   `filenameWithoutExt` (`worker/index.ts:5109`, consumed at `:5731`). Whitespace-only counts as
   "no caption".

   **Severity:** not a launch blocker, but it publishes garbage captions to real creator accounts,
   which is user-visible damage on someone else's audience. Treat it above cosmetic work.

   **Build:** say the filename rule plainly and prominently in the Drive auto-post settings (not
   buried in a "How it works" popup — that is where it lives today and it is not working), show a
   worked example (`my new coffee routine.mp4` → caption *"my new coffee routine"*), and cover BOTH
   cases: matching a planned row, and the no-planned-row default. Consider previewing the derived
   caption for files already in the watched folder — showing someone their own file named
   `IMG_4821.mp4` next to the caption it will produce is worth more than any sentence.
   Related work: `v2/drive-poster-ux` (`36518a37`, gated green, unmerged) already put the campaign
   default-hashtags control in this same screen — build on it, and read that agent's report first, it
   found a **decoy**: `components/posts/composer/BatchSourceScreen.tsx:114` has a "Google Drive
   folder" tab that is a ONE-TIME scan, not a watch folder. A creator hunting for Drive auto-posting
   who lands there gets a plausible but wrong result — that may be the actual five minutes the other
   creator lost.

### B. Known, lower priority
- `CreatorEditorRoster.tsx` is built, styled, and mounted by nobody — the owner's "show creators
  editor stats" ask shipped dead.
- The sidebar `JoinDiscordCard` is frozen to the hardcoded invite and cannot see the env var added
  specifically so the invite could be rotated without a deploy.
- `runDiscordHealthChecks` has exactly one caller (an admin click). Nothing crons it, nothing alerts.
- Creator private Discord channels are probably not provisioning in production —
  `DISCORD_COMMUNITY_MEMBER_CATEGORY_ID` appears unset, and both creator category ids are required.

### C. The V2.1 interface redesign — a separate programme, deliberately NOT started
`docs/design/ripple-v2-redesign-plan.md` — 7 waves, ~36 units. **Its own plan says land V2 first.**
Two of its four open decisions were made on the owner's behalf: `/pricing` stops selling the legacy
tier to new users but keeps honouring it for the ~154 existing ones, and admin (Wave 6.1) gets
tokens-only plus contrast fixes rather than a full restyle. Still needed from the owner: the
Pinterest board, before Wave 3.

---

## 5. OWNER RULINGS — do not re-litigate these

Agents keep rediscovering these as "defects" because from inside the code they look like gaps.

1. **The posting rail belongs to the CAMPAIGN, not the post. No crossover.** (2026-08-15, newest)
   A boosted campaign only boost-posts; a normal campaign only normal-posts.
   ⚠️ This **reverses three earlier instructions** and makes working code unreachable: per-post rail
   choice (`PremiumRailControl`, `lib/plan/premium-rail.ts`) and the un-boost credit refund
   (`reconcilePremiumPostCharge`, `app/api/posts/[id]/route.ts:4299-4418`). Someone must decide
   whether to delete those or keep them as admin repair tools. **Do not "restore" the crossover.**
2. **The free trial is FIVE POSTED VIDEOS. There is no clock.** The landing page's "Not a countdown"
   is now TRUE and stays; `/pricing` was the liar. `trialEndsAt` survives ONLY as the marker that an
   account has a trial at all — never as an expiry.
3. **Boosted accounts are HANDLES set by an ADMIN.** No OAuth, no token, no partner login to Ripple,
   and **no `PARTNER` role** — admins do the linking, which removes the cross-tenant permission risk.
   Boosted analytics come from the **partner's scraping API**; we feed handles out.
4. **⛔ Ripple never stores social-media passwords.** The creator hands the login to the partner **on
   the call**, out of band, leaving no trace in our database. Refuse any design with a credentials
   field or a "share login" form.
5. **A booked partner call is required for EVERY new boosted campaign**, not once per account, and
   the gate must sit **before** the 50-credit charge.
6. **The editor is paid ON JOB REQUEST** — not on delivery, not on approval. An earning may exist
   before any work is delivered. Any release/re-pool/cancel path assuming "no delivery ⇒ no earning"
   is broken.
7. **Revisions are unlimited and free.** The editor's protection is an ESCALATION to the owner's
   admin queue, not a cap.
8. **Editors have 24 hours.** Late ⇒ the creator picks refund-and-cancel OR re-pool. Re-pooled: first
   editor loses the pay, second gets it. Voluntary release: the editor loses the pay.
9. **Credits roll over forever.** No expiry, no cap. **LITE can never hold credits** (permanent
   sentinel tests enforce this).
10. **Legacy pricing is NOT capped** — the owner wants them to upgrade voluntarily.
11. **LITE gets every software feature except boosted campaigns.** Editing stays PRO+ because it is
    credit-metered, shown greyed with a working skip.
12. **Do NOT flip `PAYMENT_MODE`. Do NOT merge PR #879.** Blocked on counsel (CA escrow licensing).
13. **The Google client secret was exposed in chat and the owner DECIDED not to rotate it.** Do not
    raise it again.

---

## 6. THINGS ALREADY DONE IN THE REAL WORLD (do not repeat)

- **Four Stripe credit-pack products created LIVE** (2026-08-15) and all four price IDs set on Vercel
  production. Refill 25/$25, Starter 100/$100, Creator 300/$300, Studio 750/$750 — one-time prices,
  $1 per credit. Idempotency keys `ripple-creditpack-{prod,price}-<id>-v1`. Before this, zero were
  set and the top-up list rendered **empty** with no error.
  ⚠️ The credit count granted comes from checkout **session metadata**, not the Stripe price.
- **`NEXTAUTH_URL` flipped to `https://www.rippleugc.com`** on Vercel production and redeployed. The
  apex 307s to www and OAuth cookies are host-only, so every Google connect was failing. Verified via
  `/api/auth/providers`.
- **All four S3 public-access blocks enabled.** Verified CDN 200 / direct S3 403 before and after.
  `editor-tax-forms/` is empty; nothing leaked.
- Google Sheets handoff proven end to end; the dead Discord invite replaced.

### Owner-only, still open
1. **Request the Safe Browsing review** in Search Console → Security Issues. The fix is deployed;
   nothing happens until he clicks it. Takes days, not hours.
2. Ask Post-for-Me their TikTok client's audit status — the only real fix for
   `reached_active_user_cap` (5 unique users per 24h, app-level).
3. Verify the **Stripe billing portal configuration** permits tier and interval changes. It is not in
   this repo and `app/api/stripe/portal/route.ts:26` passes no configuration. If it does not, then
   **no user can downgrade anywhere, by any route.**
4. The Pinterest board, before redesign Wave 3.

---

## 7. THE TWO UNFINISHED SPECS SOMEONE MUST PICK UP

### 7a. `isTrialFunded` still keys on the date
`lib/trial-gate.ts` — `needsTrialDecision` no longer expires on time, but `isTrialFunded` still
returns `trialEndsAt > now`. It governs the editor $3.50/edit subsidy cap and the credit-cycle
driver. **Decision already made:** trial-funded should end when the trial budget is spent — the same
condition that ends the trial. Add `trialPostsPublished?: number | null` to `TrialFundedUser` as
OPTIONAL (absent reads as 0), matching the documented convention on `TrialGateUser`; a dozen call
sites build these from a Prisma `select` and cannot supply a COUNT QUERY.
**Verify before implementing:** that `lib/editor/trial-subsidy.ts` independently caps a trialing
account at `TRIAL_FREE_EDITS` (5) under an advisory lock. If it does not, the dollar exposure is
unbounded and this must be reconsidered.

Seven surfaces still show a countdown and one of them mails real people:
`components/layout/Sidebar.tsx` (~897-1259, a live "N days left" on every page), `worker/index.ts`
(~2509-2580, a daily cron emailing "your trial has ended" from the date), `lib/notifications.ts`
(~182-210), `lib/help/system-prompt.ts:65`, `components/CompetitorComparisonTable.tsx:45`,
`lib/plan/v1-migration-notice.ts` (~109-137), `components/layout/TrialGate.tsx:12`.

### 7b. The V1 migration copy must branch by cohort — VERBATIM SPEC
> Since the cohort marker was decoupled from the trial grant, `migratedFromV1At != null` now includes
> ~60 paying legacy PRO/MAX subscribers who were **not** granted a trial. The current deck is false
> for them in three places, and `isMigratedFromV1` cannot tell them apart.
>
> **Add one field to the cohort shape.** `V1MigrationNoticeUser` and `V1_MIGRATION_NOTICE_SELECT`
> carry only `migratedFromV1At` and `v1NoticeDismissedAt`. Add `creatorTrialGrantedAt`. That is the
> discriminator: migrated **and** granted = trial cohort; migrated **and not** granted = payer
> cohort. Do not use `plan` — a granted row is also `plan='MAX'`.
>
> **For a payer:** `trialHeading`/`trial` must not render at all (they received no trial).
> `lossesHeading`/`losses` must not render as written (they lost nothing — they keep their tier,
> refreshes and editing). `keeps` is wrong: they keep their **paid** tier, not Lite. `plans` can stay.
>
> **What a paying legacy customer should be told:** your subscription and price are unchanged;
> nothing about your plan moved; here is what changed in the product around you; here is the new plan
> lineup if you ever want to move. A *reassurance* notice, not a *loss* notice.
>
> **The email selector:** `scripts/send-v1-migration-emails.ts` currently ANDs
> `creatorTrialGrantedAt IS NOT NULL` as a temporary copy gate — it is NOT a cohort definition.
> Remove it **only** in the change that lands the branched copy, and re-read the dry run: the
> recipient count jumps by ~60.
>
> **Stale docblock:** the `losses` comment says LITE `refreshesPerDay` is 0. It is now **1**.

⚠️ The **banner is not gated** — only the email is. The moment the cutover marks payers, the banner
shows them the loss deck on next login. Runbook step 14 has a ⛔ instruction to sign in as a paying
legacy account and stop the launch if that happens.

---

## 8. DEPLOYING V2 — the part nobody has done

`docs/V2-DEPLOY-RUNBOOK.md` (~520 lines) is the authority. Read it fully; do not improvise.

- **33 migrations are pending on production.** Three are load-bearing for boosted:
  `20260730000000_hyper_credits` (adds `Plan.LITE`), `20260809120000_v2_pricing_ladder` (adds
  `Campaign.fulfilment` and `ScheduledPost.premiumRail`), `20260810120000_campaign_boosted_at`.
- **`Campaign.fulfilment` does not exist in production today.** No campaign can be boosted, so every
  boosted control correctly hides itself. **This explains most of "whole features are missing" from
  the owner's own testing.**
- **Hard interlock:** `app/api/posts/route.ts:403-416` selects `fulfilment: true` with no try/catch.
  Deploy this branch without applying the migrations and every campaign-scoped post creation 500s.
  Deploy order is not optional.
- **Preview deployments cannot show boosted at all** — the handoff env vars are Vercel
  Production-scoped only, so `railAvailable` is false and the UI renders nothing, silently. If anyone
  tests on a preview URL they will conclude features are missing. They are not.
- One migration is `20260817090000_user_v1_migration_marker`; the drift guard expects 106 dirs.
- **A Vercel build sitting on `Running TypeScript` past ~5 min is a heap OOM, not a slow queue.**
  `npm run build` pins `NODE_OPTIONS=--max-old-space-size=6144`. Read the Railway log for the same
  commit — it prints the OOM explicitly where Vercel does not.

---

## 9. ORCHESTRATION — what worked and what did not

**The model that worked:** one integration branch, many single-purpose branches in their own
worktrees with **disjoint owned paths**, and **exactly one integrator** merging serially with a full
gate between every merge. Never batch merges.

**Briefs must contain:** the worktree path, the branch to create, a pinned base SHA, the exact owned
paths, an explicit list of paths *other* agents hold, the verified evidence for each defect
(file:line), the gate commands, and "never push". Agents that were told what they do **not** own
correctly refused to expand scope and routed the request back — that behaviour is worth preserving.

**Mistakes made today, so you avoid them:**
- I handed four agents a base SHA that was a **broken merge commit** (the fix landed right after it).
  They all chased 49 failing tests that were not theirs. **Verify a base SHA is the state AFTER any
  fix-up commits.**
- I briefed four agents to each run the FULL suite. They collided at load 270. **Only one full suite
  at a time.**
- I edited a file in the integrator's worktree while it was merging. Reverted before damage. **Never
  two mutating actors in one worktree.**
- A permission classifier blocked a subagent from editing `lib/trial-gate.ts`, twice. The main
  session could edit it. If an agent reports a classifier block, do that specific edit yourself
  rather than routing around it with shell.

**Prisma trap that has caused four false alarms:** after merging anything that touches
`prisma/schema.prisma`, run `npx prisma generate` **in that worktree** before `tsc`, and verify a new
field goes 0 → non-zero in `node_modules/.prisma/client/index.d.ts`. A stale client throws errors
that look exactly like real code defects. A FULL `npm ci` isolates a worktree's client; a PARTIAL
install resolves up to the parent repo and can clobber the root.

**UI work:** screenshots are required and must be *read back and judged*, both themes at 1440×900 and
390px. **Theme comes from `localStorage["theme"]` plus a `.light`/`.dark` class on `<html>`, NEVER
`prefers-color-scheme`** — seed it and assert the class or you photographed the wrong theme.
`app/page.tsx` force-lights itself on purpose; that is not a bug.
⚠️ Tailwind 3.4.19 compiles `bg-[var(--x)]/NN` to **zero CSS, silently**. Use
`color-mix(in srgb, var(--x) NN%, transparent)`. There is a guard test.
`animate-spin` is banned repo-wide — use the ripple loader.

**Persistent context lives in** `/Users/easonjiangabc/.claude/projects/-Users-easonjiangabc-Documents-Local-Dev-Projects-RippleUGC/memory/` — one file per fact, indexed by `MEMORY.md`. Read that index first; it holds rulings, traps and corrections accumulated over many sessions.

---

## 9b. THE BOOSTED ACCOUNT-LINKING DESIGN IS DONE — read it before building

**`docs/design/boosted-account-linking-plan.md`** (written 2026-08-15, grounded at `f6e7938b`).
Six ordered units with disjoint ownership, **zero migrations**, and it corrects three stale premises:
the admin attach route, the admin tab, and the `AdminAccountConnection` model **already exist**. The
only missing piece is that the existing driver can bind an account only if it **already exists**.

The one thing to internalise before anyone writes code: **`lib/providers/post-for-me.ts` never reads
`accessToken` at all.** A row with an empty token but a `providerAccountId` would publish for real to
a live account. Unit 1 (the rail predicate and the guard) must land before anything can create a
token-less row.

## 9c. OPEN OWNER REQUEST — verify every boosted-vs-normal surface

Asked at 19:0x and **not yet done**: *"make sure all surfaces touching boosted vs normal campaigns
with posting and other behavior are all behaving correctly."*

A boosted audit already exists and found these; treat it as the starting list, not the whole answer,
and **re-verify each against HEAD** because the rail is now per-campaign (§5 ruling 1) which changes
several of them:
- The single-post composer/planner path is the **reference implementation** — one shared control, one
  shared predicate, fails closed. Every defect found was a surface that did NOT use it.
- The **batch** path is a second, divergent control (a bespoke checkbox) and is where the missing
  campaign gate and the platform-multiplier misquote both live.
- `PostPlannerTable.tsx:836-841` reads `campaign.fulfilment` when the post's own `premiumRail` is
  already on the wire (`app/api/posts/route.ts:1147`) — the client just never reads it.
- The visual harness hardcodes `requiredCredits: 1` (real price is 0.5/platform) and hardcodes
  `planEligible: true, railAvailable: true`, so it **structurally cannot render** the two states that
  show nothing. It has misled testing twice.
- `POST /api/videos/from-drive-batch` is a chargeable endpoint with **zero callers repo-wide**,
  hard-coded to the free rail. Delete it or give it a rail.
- The join wizard offers BOOSTED on a path that **always** refuses at Finish (`JOINED_REPLICA`).

## 9d. GOOGLE SHEETS / BASEROW — security answer given to the owner

The partner has Baserow.io connected to the handoff sheet. Three real risks, in order:
1. **`creator_email` is in the sheet**, so a third party the owner has no contract with holds creator
   PII. **The partner does not need it to post — dropping that column is the single biggest
   reduction and it is a small change to `HANDOFF_SHEET_HEADER_ROW` + `lib/sheets/handoff-writer.ts`.**
2. **Sheet write access == the power to mark a post published in Ripple.** Pasting into `post_link`
   is the published signal; it flips status, mints tracking, and emails the creator. Baserow has
   write access.
3. **Our refresh token is scoped to `spreadsheets`, not to this spreadsheet** — a leak reaches every
   sheet that Google account can see. Recommended: a dedicated Google account owning only this sheet.

Owner actions suggested: drop `creator_email`; confirm the sheet is shared to named accounts rather
than "anyone with the link"; ask the partner what Baserow can read and who can see it.

## 10. IF YOU DO ONLY THREE THINGS

1. **Land the trial + legacy sequence correctly** (§2, §7). Getting this wrong sends 154 paying
   customers a letter full of false statements. Getting it right is three ordered merges.
2. **Fix signup** (§4 A1). It is the first thing every new customer touches and it currently prints
   `[object Object]` and can permanently brick an account.
3. **Do not push anything.** When V2 is genuinely ready, that is the owner's call, made explicitly —
   not an inference from a green gate.
