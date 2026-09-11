# Swello correctness, V2 admin, and the product backlog — 2026-09-10

Session: `claude/charming-bardeen-k6bcei`. Branch head `1a9a7e523`, 23 commits,
127 files, **pushed**. `tsc --noEmit` exits 0.

---

## 1. WHAT IS ACTUALLY IN PRODUCTION

**One thing.** PR #1660, squash-merged as `769fbee53`:
`fix(alerts): retire obsolete VA heartbeat monitoring`.

It clears the "Va Trend Alerts — Stale" ghost card AND stops it filing a CRITICAL
`WORKER_STALLED` alert every 15 minutes that could never auto-resolve (dismissing
it re-paged within 15 min).

**Nothing else.** `origin/main` is still `769fbee53`. All 23 commits below are
UNMERGED and there is NO open PR for the branch. **Swello is not on production**,
on any of its three gates: not merged, not deployed, flags off.

### Merging #1660 taught us something about the checks
GitHub showed `Vercel: success` and `CodeRabbit: success`, but the real gate found
**12 failing tests**. They were NOT the PR's: the same two files fail on a tree
that does not contain #1660 at all.

⚠️ **TWO TEST FILES ARE ALWAYS RED IN A CLOUD CONTAINER, AND THAT IS NOT DRIFT:**
- `__tests__/lib/portfolio-clean-workdir-root.test.ts` — its "fail-closed when
  removal can't proceed" cases need a file that cannot be removed. The container
  runs as **root** (`id -u` = 0), and root can remove anything.
- `scripts/qa/guard/__tests__/qa-preflight.test.ts` — tests Playwright CLI rails
  with no browsers installed.

Do not chase these. Do confirm they still reproduce without your change.

---

## 2. THE 23 COMMITS, AND WHAT EACH ONE IS FOR

### Clean, no known defects
| Commit | What |
| --- | --- |
| `2bcbb9a06` | Autoposter remembers the tab the creator left on. `lib/posts/autoposter-tab-memory.ts` is a pure decision; explicit `?tab=` still wins so notification deep links and the OAuth return keep working. |
| `f443f1973` | Auto View Refresh says WHICH unit its errors are. |
| `2298c1c7c` | The downgrade 502 (see §4). **The only lane today whose verifier returned SOUND with no HIGHs.** |
| `1a9a7e523` | Drive import refuses a target-less row instead of charging for it; greens the typecheck. |
| `16f2c9955` | The landing page can see a signed-in creator's answers again. |
| `096a00c0d` | `--apply=false` performed a REAL cancel-and-refund (see §6). |
| `1e7ab32d3` | The boosted 3-hour freeze must precede the Swello mutation door. |

### Landed with open findings (all verified "safe to keep")
`e56dd3e84` consent/transport root fix · `4931eac8d` admin V2 · `71cdb5b45`
Decide+typeform · `18bad7ae2` double-post gate · `0a12fa8e5` receipt correctness ·
`f6876fb83` alert resolution · `9eac51057` shadow safety · `ac1fad40d` observation
lanes · `500c72e72` cron observability · `861d2aeef` stranded cancel+refund tool ·
`508bfeabc` PATCH protocol · `078cbfa4f` status pipeline.

### One revert, and why it matters
`027a82580` reverts `99e803d5b`. The first attempt at the consent/transport fix was
verified **DANGEROUS**:
1. It broke Discord approval **live, with flags off** (`messaging/index.ts:834`
   threw `ApprovalTransportRefusal`).
2. It did not un-strand the post and started **billing** it — three legacy fences
   key off the CONSENT, not the transport, so the row was still excluded.
3. It would have rolled back post creation once dispatch was enabled
   (`lib/credits/debit.ts:313` fails closed on a non-null transport).

**The lane was scoped wrong and that was the brief's fault, not the builder's.** It
was given three files and stayed in them exactly as told. `e56dd3e84` is the
replacement, with the fences in scope, and its builder proved its new tests against
the pre-fix code: **26 failures across 10 files** before, all green after.

---

## 3. OPEN DEFECTS — nothing here is in production, all of it is real

### Admin V2 (`4931eac8d`) — 3 HIGH
- Comped (sentinel) accounts can **never be set back to FREE**, and the 409's own
  remedy is impossible to follow. `app/api/admin/route.ts:995`
- The sentinel guard is enforced on a **stale read** while the helper re-reads the
  same column. `route.ts:977`
- The billing clear has **no id guard**, so it nulls whatever subscription id exists
  after two Stripe round trips — a webhook writing in that window is clobbered.
  `route.ts:1084`
- MEDIUM: the sibling branch that also writes `plan=FREE` got none of the new safety.

### Double-post gate (`18bad7ae2`) — 3 HIGH
- A `REPLACE` journal row **bricks three sibling readers** the lane never opened
  (they read `action: { not: "SCHEDULE" }`). `lib/swello/status-sync.ts:100`
- The mint-time fingerprint **self-invalidates on the second sibling**, so a
  multi-account replacement can fail mid-mint. `operation-journal.ts:312`
- Once a replacement is minted the post's **cancel-and-refund door closes forever**
  (`INVALID_GROUP`). `remote-cancellation.ts:158`
- ⚠️ MEDIUM, **live with flags off**: `POST_PUBLISHED` is a behaviour change on two
  money paths. `remote-cancellation.ts:116`

### Observation lanes (`ac1fad40d`) — 1 HIGH
- Fair-share **permanently starves any multi-page scan at production batch size** —
  it reintroduces the starvation it was fixing. `status-sync.ts:304`

### Alert resolution (`f6876fb83`) — 1 HIGH
- The reopen guard compares the **browser clock to the server clock**, so an
  operator whose clock is ahead sees a false reopen. `AdminSystemHealthTab.tsx:262`

### Receipt correctness (`0a12fa8e5`) and shadow safety (`9eac51057`) — SOUND
Only MEDIUM/LOW remain. Notably: two integration-test cases pin the pre-fix REFUSED
behaviour and were never moved (`integration/swello-operation-journal.integration.test.ts:228,248`).
**Integration suites were never run — there is no disposable Postgres in the cloud
container.** They must run before merge.

---

## 4. OWNER RULINGS GIVEN TODAY — decided, do not re-litigate

1. **Stranded `SWELLO_PENDING` posts: CANCEL AND REFUND.** Tool built
   (`scripts/swello-stranded-cancel-refund.mts`), dry-run by default, **the owner
   runs it, not an agent** — agents hold read-only production credentials.
2. **`SWELLO_API_KEY` lives in Railway/Vercel**, not in any agent container.
3. **Swello-owned post mutations: BUILD THE PATCH/REPLACEMENT PROTOCOL** (not
   immutable-only).
4. **Boosted posts**: the creator may change anything until **T-3h**; inside three
   hours everything locks and greys out.
5. **Cancel stays available inside the lock and STILL SPENDS credits**, behind a
   confirm dialog. ⚠️ This **reverses** shipped behaviour — `lib/scheduling/lead-time.ts`
   currently documents that inside the window a post "can no longer be cancelled".
   Three test files pin the old ruling and must be MOVED, not deleted.
6. **NEW, 2026-09-10, NOT YET IMPLEMENTED — remove the Swello env flags.** Owner:
   *"It should not exist. It should just be enabled."*

### On ruling 6, for whoever picks it up
The flags are **not** this session's work: `SWELLO_SCHEDULE_DISPATCH_ENABLED` came
from PR #1634, `SWELLO_API_KEY` from PR #1628 — both merged to main before today.
Six flags gate Swello today: `SWELLO_API_KEY`, `SWELLO_SCHEDULE_DISPATCH_ENABLED`,
`SWELLO_ACCOUNT_SYNC_ENABLED`, `SWELLO_RECEIPT_RECONCILIATION_ENABLED`,
`SWELLO_STATUS_SYNC_ENABLED`, `SWELLO_METRICS_SYNC_ENABLED`.

The shape that honours the ruling without making local dev and CI call a live
partner: **collapse them to one gate — "is the API key configured".** Swello is then
on wherever it is configured (Railway/Vercel) and inert where it is not, with no
separate switch to forget. Two things to weigh before doing it:
- It removes the **kill switch**. If Swello misbehaves the only remedy becomes a
  revert and a deploy.
- **Do it after the three double-post HIGHs are closed.** Double-posting to a
  creator's real account is this integration's worst failure mode.

---

## 5. BLOCKED ON THE PARTNER — no amount of agent work fixes these

Full list sent to the owner as a partner-facing document. The two that decide
whether features can ship at all:

1. **Does a cancelled post stay in `GET /v1/posts` with `status: "cancelled"`?**
   The replacement gate confirms a cancellation ONLY by seeing that row. If
   cancelled posts are dropped, **cancel-and-recreate is unimplementable** — we will
   not treat "absent from the feed" as proof, because guessing wrong double-posts a
   creator.
2. **Do patched fields appear in the feed?** `swelloPostSchema` carries no `caption`
   and no `scheduled_for` today, so **no PATCH is confirmable at all** and every
   mutation stays UNKNOWN forever.

Also unresolved and material: **when does Swello fetch the video?** We sign media for
**one hour** against a **two-hour minimum lead**. If Swello fetches at publication
time the URL has already expired and the media strategy must change.

Owner rulings still needed: which provider outcomes are a "confirmed total refusal"
(gates the one-time refund, currently unbuilt on purpose); whether the consent toggle
should be visible while dispatch is off.

---

## 6. THINGS THAT WOULD HAVE COST MONEY

- **`--apply=false` performed a REAL cancel-and-refund.** `Boolean(flag("apply"))`
  matched `--apply=` prefixes, and the returned STRING is truthy. The
  safest-looking spelling an operator could type wrote to production. Fixed and the
  parser extracted so it is testable — it lived inline in the entrypoint, which is
  why it shipped.
- **A Drive import could be charged for a post that can never publish.** The "no
  publishable targets" guard runs OUTSIDE the transaction on unlocked accounts; the
  row is built INSIDE it from seeds rebuilt under a lock. `isChargeableScheduleIntent`
  reads origin/hasVideo/willPublish and **never `hasTargets`**.
- **`plan=FREE` cleared the DB unconditionally after a best-effort Stripe cancel** —
  Stripe keeps billing and the id needed to cancel or refund is destroyed. The
  sentinel path listed and cancelled **every active subscription on the customer**.
- **Sue's downgrade**: `persistCreatorTrialPlanChoice` runs AFTER Stripe commits the
  swap, so the buyer is told the change failed when it succeeded — repeatably,
  because the no-op short-circuit carries `&& !isCreatorTrialPlanChoice(user)`.

---

## 7. PROCESS LESSONS — these cost real time today

1. **Two agent fleets on one worktree contaminate each other.** One lane committed
   six files it did not own, capturing another lane's mid-edit work
   (`078cbfa4f`). Fleets must be **strictly file-disjoint**, and every builder must
   stage by explicit name and read `git diff --cached --name-only` before committing.
2. **vitest does not typecheck.** Builders were told not to run `tsc` (it needs
   10GB), so every lane reported green while `tsc --noEmit` exited 2 with four
   errors in their own test files. **The orchestrator must run tsc after every
   fleet**, not at the end of the day.
3. **Narrow lane scoping produces dangerous fixes.** See §2's revert.
4. **A verifier's verdict is evidence, not a verdict.** The Decide lane was marked
   "do not keep"; reverting it would have restored a privacy leak to fix a
   personalisation regression. It was fixed forward instead. Check the claim.
5. **`tail`/`grep` swallow exit codes.** An `npm ci` reported success while it had
   actually failed. Capture `$?` from the command itself — the same trap
   `CLAUDE.md` records in the pre-push gate.

---

## 8. ENVIRONMENT NOTES FOR THE NEXT CLOUD SESSION

- `npm ci` **fails** without `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` (Chromium download
  breaks it and rolls back `node_modules`).
- Clone arrives **shallow** (50 commits). `git fetch --unshallow` before any history
  analysis.
- `git branch --merged` is **useless here** — the repo squash-merges, so branch
  commits never become ancestors of main. GitHub's PR *list* API also omits
  `merged` (it returned `merged: false` for #1668, which is on main). Use patch-id
  matching against full history, or `merged_at`.
- No disposable Postgres: `integration/**` and `__tests__/qa/**` cannot run.
- 4 CPUs → the workflow concurrency cap is 2 agents per fleet.

---

## 9. STALE BRANCH CLEANUP — done, but blocked on execution

**75 of 131 remote branches are provably in production** (51 with zero commits ahead
of their merge-base, 24 matched by patch-id to a squash commit on main). None overlap
the 27 open PRs. The list was delivered to the owner as
`stale-branches-to-delete.txt`.

**The delete is blocked by the permission classifier** and no GitHub MCP tool deletes
branches. The owner runs:
```
xargs -a stale-branches-to-delete.txt git push origin --delete
```
The 56 unmatched branches are untouched and include live WIP
(`design/v2-visual-language`, `wip/landing-pricing-plain-english`,
`wip/typeform-ideation`).

---

## 10. WHAT I WOULD DO NEXT, IN ORDER

1. Close the **three double-post HIGHs** — worst failure mode, and a prerequisite
   for ruling 6.
2. Close the **admin V2 HIGHs** (comped accounts can't reach FREE; the stale-read
   guard; the unguarded billing clear).
3. Run the **integration + QA suites** somewhere with a disposable Postgres. They
   have never run against any of this.
4. Implement rulings **4, 5 and 6** (the boosted lock UI, the cancel-costs-credits
   confirm, the flag removal).
5. Open a **PR** so the whole change set is reviewable in one diff before anything
   merges.
6. Get answers to §5 from the partner. Two of them gate features entirely.

⛔ Do not merge to main on the strength of this document. `tsc` is green and the
scoped suites pass, but **the full suite has not run on the merged head**, the
integration suites have never run, and §3 lists eight open HIGHs.
