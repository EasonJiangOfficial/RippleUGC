# HANDOFF — 2026-08-24, ~03:20 local (10:20 UTC)

Everything below is verified, not assumed.
Previous handoff: `HANDOFF-2026-08-17-superseded.md`.

## 🆕 TWO OWNER DECISIONS, 2026-08-24 ~03:15 — both dispatched, both in flight

**"I canceld outstand and am using postforme, for postforme view freeze apply it"**

Measured on production, read-only, at the moment of the decision:
```
ConnectedAccount:  POST_FOR_ME 537 (531 live) · OUTSTAND 4 (1 LIVE) · META_DIRECT 3 (3 live)
PlatformPost total                          25,704
posted more than 14 days ago                22,000
ALREADY view-synced past their own day 14   18,550
currently carrying viewsFrozen = true            0
```

**DECISION 1 — apply the Post-for-Me view freeze.** Ticket `f69a48e3` (P1), agent live.
⚠️ **The ruling splits in two and the split must not be collapsed:**
  1. FORWARD-LOOKING — stop `lib/providers/post-for-me.ts` destructuring the window into a discard,
     so new syncs honour it. Unambiguously authorised. Ships as a merged PR.
  2. RETROACTIVE — setting `viewsFrozen` on the **18,550** posts already synced past day 14. This
     **retroactively stops counting views on posts brands were ALREADY INVOICED FOR.**
     The owner has NOT been shown that figure and has NOT been told invoiced posts are in scope, so
     this half is being delivered as a **dry-run-only script with a measured earnings delta** for
     them to decide on. **Do not run it without an explicit yes.**
⚠️ **38 live campaigns set their own freeze override** (34 at 14, one at 30, one at 36, two at 60)
and every one is inert today. They become real the instant part 1 lands.

**DECISION 2 — Outstand is cancelled; retire it.** Ticket `ff20c2b0` (P1), agent live.
⚠️ **One account is still `disconnectedAt IS NULL` on the cancelled provider.** Outstand answers
402 `subscription_inactive` on every route, so it can never sync or post, and the system thinks it
is live. Rescue or disconnect it — that is the urgent half.
**Five open tickets are now moot and are being closed explicitly** rather than left to rot:
`3d7cf7d1`, `8d251064`, `b3ab27b0`, `f04c2a55`, `ebe482c8`.
⚠️ Do NOT delete the `OUTSTAND` enum value or any column while those 4 rows reference it.

## What this session was

The owner's earlier session died on context overload. This session picked up its in-flight
work and ran a `/loop` draining the RippleUGC Sift Q queue, dispatching executor subagents.

**Sift Q is the system of record. Not this file.** Project `RippleUGC`
(`919128e0-2629-4bb9-bbbe-a6d35d4cff54`), Objective `423acfa7-9e4a-424f-a1ef-4f51e51bf4b5`.
Project NAMES work wherever a `projectId` is wanted. Start with `q_list_structure`, then
`q_list_my_claims`. **Do not plan from this file alone** — several tickets on the board still
carry premises that were disproved tonight (see "Tickets whose premises are wrong").

## 🔵 LIVE NOW — two agents

| ticket | what |
|---|---|
| `f69a48e3` | apply the Post-for-Me view freeze (forward-looking ships; retroactive is dry-run only) |
| `ff20c2b0` | retire Outstand; rescue the one account still live on the cancelled provider |

## ⏸ PAUSED — three agents were stopped mid-flight, earlier

Stopped by the owner's "pause everything". Their tickets are **still claimed** by our shared
identity and their worktrees still exist. Resume by re-dispatching with the same briefs.

| tickets | what | worktree |
|---|---|---|
| `9775a574`, `db043820` | staff walled out of /editor and /va by an ORG-onboarding gate; one account rendering as two cards | `/private/tmp/wt-staffdup` |
| `145e15fe`, `aeefaa88` | e2e cold-compile timeout; audit the 63 skipped specs | `/private/tmp/wt-e2ehealth` |
| `ce90a1c1`, `ac171e57` | zero-post account invisible to roster freshness; phantom promotion never retries | `/private/tmp/wt-rosterblind` |

⚠️ The first agent's last words were: *"d9a92b03 says production is untouched — contradicts my
brief."* It was right that the TICKET was stale. The owner HAS since run that script; I verified
production directly (247 Outstand rows → 0). Anyone resuming should trust the measurement, not
the ticket text.

## ✅ Shipped tonight: 27 PRs, 62 commits on `main` (#1479–#1506)

All verified merged on `origin/main`, all real squash-merges (`autoMergeRequest: null`).

| PR | what |
|----|------|
| #1479 | payments roster stops inventing a views-sync time before a payout |
| #1480 | landing page's dead `/calendar` link; calendar arrows named |
| #1481 | batch-composer leftovers (the six owner corrections were already shipped) |
| #1483 | a never-measured view count renders as an em dash, never `0` |
| #1484 | **impersonation P0** — six routes hand-wrote a tenant filter that denied every campaignless row |
| #1485 | three sync functions wrote a view count and stamped no timestamp |
| #1486 | settings column gaps (the owner's FOURTH report) |
| #1487 | four write doors accepted campaigns the picker never offers |
| #1488 | the hidden-campaign disclosure was FALSE under a brand scope |
| #1489 | editing job cards: stepper replaces "4/4 done", cards open, editor row actions |
| #1490 | profile pictures: dual-format `User.image`, plus a shared avatar fallback |
| #1491 | no query actually asked the "no reading" question; a false docstring corrected |
| #1492 | clips hand-off proven reachable-but-unused; the write route had zero tests |
| #1493 | view-as toast no longer covers Exit; "Community community" fixed at the composition |
| #1494 | **e2e: 39 failed → 0**, 22.1 min → 4.1 min |
| #1495 | 30 dead Tailwind classes; found a dark-mode header at **1.6:1 contrast** |
| #1496 | duplicate provider rows inflating counts; dedupe wired into the PFM webhook |
| #1497 | V2 branch forward-merged (0 conflicts, 42 radius escapes → 0); dead sapient deleted |
| #1498 | native date/time pickers retired; the helper had FOUR copies, not three |
| #1499 | toast provider "landmine" was not reachable; the toast was deleted instead |
| #1500 | **post-merge canary** + a load-safe Stop hook |
| #1501 | dashboard empty states; settings copy now says "My planner" |
| #1502 | five P3 cleanups; three orphaned refresh functions proven genuinely dead |
| #1503 | view-freeze window: three modules shadowed the shared 14 with a local 30 |
| #1504 | Facebook/TikTok phantom ids; `scripts/reconcile-phantom-duplicate-posts.ts` |
| #1505 | Discord bot filter; `classifyDiscordError` stopped swallowing Discord's own message |
| #1506 | focus ring instant; sticky bars opaque; disclosure says "UGC Deal" |

## ✅ Production changes the owner ran, and I verified

1. **`viewsSyncedAt` backfill.** 6,526 rows held a real reading with no timestamp because the
   column shipped 2026-07-11 with no backfill. Verified after: `should_be_zero: 0`,
   `genuinely_unread: 2598`, `stamped: 23350`.
2. **Outstand fill-then-remove.** 247 rows filled from their Post-for-Me twins and retired in ONE
   transaction. Verified after: **provider OUTSTAND no longer appears** — 25,701 rows, all
   POST_FOR_ME. Filling without deleting would have created **$8,085 of duplicate base pay**.
   Backups: `~/ripple-backups/outstand-rows-*.json` (moved out of the repo root, where they were
   untracked and would have been lost).

## 🔴 WAITING ON THE OWNER

**1. Run the phantom-duplicate reconcile. Command verified working just now:**
```
node --env-file=.env.local --import tsx scripts/reconcile-phantom-duplicate-posts.ts
```
Dry run output: `plan: retire 519 (TIKTOK 121, FACEBOOK 398), skip 19` · `money: $0.00`.
Add `--apply` to execute the 519. Add `--include-paying` as well for the 19 skipped TikTok pairs
worth **$430** — those carry `basePayMinViewsSnapshot = 0`, so both twins pay the same rate at
zero views. It is duplicate pay, but **it may already have been paid out**, so that half is a
conversation not a script.
⚠️ `scripts/reconcile-phantom-duplicate-posts.ts` is UNTRACKED in the working tree — I copied it
from `origin/main` because this checkout is on `design/v2-visual-language`, which predates it.
⚠️ `npx dotenv -e .env.local` does NOT work — `dotenv-cli` is not installed. Use the command above.

**2. ~~Outstand's subscription is lapsed.~~ DECIDED 2026-08-24: the owner cancelled Outstand and is
staying on Post-for-Me.** Retirement is in flight under `ff20c2b0`. The five P1s that collapsed into
this billing question are being closed as part of it. See the decisions block at the top.

**3. Discord categories are full.** Three guild members have no channels — Discord's
50-channels-per-category cap, not a bug. One is on a 403 (bot role likely below theirs). **No code
fixes this**; someone with guild admin must add categories. Ticket `b25704e9`.

**4. Post-for-Me never applies the view-freeze window** (`f69a48e3`, P1). It destructures it into a
discard. `viewsFrozen` is true on **0 of 25,701** rows; **18,550** posts synced past day 14, 2,115
past day 30; 38 campaigns set overrides that are all inert. **Views count toward pay forever.**
Deliberately not fixed: switching it on freezes many currently-counting posts at once, and a
backfill would retroactively stop counting on posts brands were **already invoiced for**.

**5. Landing page redesign** (`54abc2aa`) — the owner does this one WITH us. It shipped alone once
and had to be reverted (#1446). One-line href fixes are fine; anything else is not.

**6. Supavisor pool spend** (`d4807230`) and **logo round two** (`07fb01bf`).

## Tickets whose premises are wrong — read before acting on any of them

Tonight, **six** tickets turned out to assert something false. Agents checked instead of building
on the claim, which is the only reason this went well. Expect more.

- `53968f84` / `31ab689c` — "Facebook has no refresh path." **False.**
  `worker/refresh-orchestrator-tick.ts:324` has no platform filter. Titles corrected in place.
- `4a420b7f` — "the 553-vs-679-day window is an identity bug." **False.** `displayDays` read
  `fittedWeeks * 7`, a ResizeObserver measurement of PIXEL WIDTH. Two viewports, not two windows.
- `72a3e946` — "the no-reading predicate over-counts across the codebase." **No query anywhere
  asks that question**; every site is a write or a freshness read.
- `14b5dffe` — "the editor route group has no toast provider, so a date field crashes it."
  **False.** `app/layout.tsx` is the only root layout and both `AppLayout` branches return inside
  the provider. A stale comment said otherwise; it was corrected.
- `962e3f81` — "2,591 rows are unrecoverable, no code change can recover them." **Mostly false.**
- `ce054a52` — "`components/sapient` is dead." **Half false.** `ScanResults` is LIVE
  (`VideoFeedback` imports it, mounted on two pages). Only `BrainViz`/`TimelineChart` were dead.

## The readability finding — the most valuable measurement of the night

Post for Me answered **200 on every request, all four platforms, with live view counts.** Of the
~2,273 genuinely stuck rows, four different causes:

| platform | stuck | cause |
|---|---|---|
| Facebook | 602 | publish stores a bare Reel id; the feed returns a Page-post composite. **426 have a twin holding real views.** |
| TikTok | 358 | **315** store a PFM publish handle (`v_pub_file~…`) not a video id. All 7,897 numeric-id rows are fine. |
| Instagram | 397 | genuine provider limit — metrics stop at Dec 2025; **365 predate their account connecting**. |
| YouTube | 689 | the provider answers honestly with **0**. True zeros on low-view channels. |

## Machine gotchas that cost real time

- **One full vitest suite at a time.** Mutex `mkdir /private/tmp/ripple-fullsuite.lock`. Wait on it
  with the `Monitor` tool, never a foreground `sleep`; always `rmdir`. Load hit **181** once tonight.
  When an agent keeps losing the race, the orchestrator can take the lock and hand it over —
  that worked twice.
- **Foreground `sleep` is blocked.** Five agents ended their task by "waiting". Stopping a turn does
  not wait, it ENDS the task. Use `Monitor` with an until-condition or `Bash run_in_background`.
- **Orphan dev servers are a recurring load source.** Two had been running 10h43m in
  `/private/tmp/wt-redesign` serving stale code on port 3477 — killed. Always start your own server
  on a free port and check `lsof -ti :<port>` first.
- **The main checkout sits on `design/v2-visual-language`, not `main`.** Branch worktrees off
  `origin/main` and run a FULL `npm ci` — a partial install resolves to the parent repo's
  `node_modules` and turns `tsc` green while hiding real errors.
- **A stale Prisma client looks like 21 TypeScript errors.** After the V2 forward-merge, `npx prisma
  generate` cleared them all. Verified `tsc --noEmit` exit 0 afterwards.
- **Dark mode must be set BEFORE page boot**, or the "dark" screenshot is really light.
- **There is no local Postgres.** Every UI agent tonight verified via `app/review/harness/*` against
  fixtures and said so. **Signed-in pages, brand-org editor/VA workspaces and HEAD_EDITOR seats are
  still unphotographed.** A seeded local database is the unlock.
- **Production is READ-ONLY for agents.** Reads work fine (proven repeatedly). Writes are refused by
  the Claude Code permission classifier, not by the database.

## Delivery policy (do not ask permission)

Commit, push, PR base `main`, `gh pr checks <n> --watch --fail-fast`, `git worktree remove` FIRST,
then `gh pr merge <n> --squash --delete-branch`.
⛔ **Never `gh pr merge --auto`** — this repo has no auto-merge, so `--auto` merges IMMEDIATELY.
GitHub Actions `test` does NOT run on PRs. Do NOT wait for it. **Do** wait for `Vercel`/`ripple-ugc`.
Forward-merge `origin/main` BEFORE gating — a stale branch can be green while `main` added a guard
it breaks. That rule caught a real failure on the V2 merge tonight.

## The queue

46 open: **P0 1 · P1 13 · P2 16 · P3 16**. Six held (the paused agents above). Seven need the owner,
and five of those thirteen P1s are the single Outstand billing decision.

The board is 4 top-level batches: *Product defects*, *Platform health/debt/blocked decisions*,
*Ask retrieval scope*, *Analytics empty states*. It was 38 loose items at the start of the session.

⚠️ The count has stayed near 46 all night because agents file what they find. That is deliberate —
it caught the $8,085 trap, the $430 duplicate pay, and the 1.6:1 contrast bug, none of which anyone
asked about. The owner has noticed the number not falling and was offered a choice on raising the
filing bar; **that choice is still unanswered.**

## Uncommitted in the working tree

- `components/inspiration/AddToPlannerSlideout.tsx` — the owner's button-width fix. Survived the V2
  forward-merge intact, still uncommitted, exists ONLY here. **Commit it.**
- `scripts/reconcile-phantom-duplicate-posts.ts` — untracked copy from `origin/main` (see above).
- `HANDOFF.md`, plus scratch files (`connchk-tmp.mjs`, `tmp/`, `.agents/`, `skills-lock.json`).
