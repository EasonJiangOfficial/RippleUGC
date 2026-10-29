# Convex evaluation for RippleUGC — 2026-07

**Question asked:** *"I just installed convex and have it running, can you implement it for this
project and let me know if it's more efficient / and useful"*

**Short answer: no — not for this project, at this stage.** Convex is a genuinely good product and
it is *more useful than Postgres at exactly one thing this codebase needs* (live-updating UI without
polling). But it is **not more efficient here**, and implementing it as the project's database would
be a net loss measured in engineer-years, not weeks. The measured reasons: 145 Prisma models with
275 relations, 135 unique constraints and 38 `Decimal` money columns — none of which Convex has a
declarative equivalent for; 388 raw-SQL call sites including 9 Postgres advisory locks that guard
the escrow/payout money path; a 91-file Railway worker fleet that **cannot run on Convex at all**
because it shells out to ffmpeg and drives a real Chromium; and 1,847 test files built on Prisma
mocks. Worse, the one thing Convex would genuinely buy you — realtime — **you already built and are
only using in one place**: `app/api/posts/[id]/events/route.ts` is a working Redis-pub/sub SSE
endpoint, and 30+ hand-rolled polling loops across the app ignore it. Wiring those surfaces into the
SSE channel you already run costs days and adds no new database, no second auth model, and no sync
seam. That is the efficient version of what you were reaching for when you installed Convex.

One urgent, unrelated thing surfaced while measuring this, in Part 5: **installing Convex converted
the repo to pnpm and broke `npm ci`.** `package.json` now declares `convex@^1.42.3`, but
`package-lock.json` has zero entries for it. That is a hard failure of the local test gate and a
coin-flip for Vercel builds. Fix that first, regardless of what you decide about Convex.

---

## Part 1 — What a migration would actually cost

### 1.1 The 388 raw SQL call sites

Measured: **388** `$queryRaw` / `$executeRaw` / `$queryRawUnsafe` / `$executeRawUnsafe` occurrences
across `app/` (106), `lib/` (243), `worker/` (8), `scripts/` (11), spread over 127 files.

The good news first, because it is real: this codebase's raw SQL is **not** the exotic kind.
A population-wide sweep found:

| SQL feature | Real call sites | Convex equivalent? |
| --- | --- | --- |
| Window functions (`OVER`, `ROW_NUMBER`, `PARTITION BY`) | **0** | n/a — not used |
| CTEs (`WITH`, `WITH RECURSIVE`) | **0** | n/a — not used |
| Full-text (`tsvector`/`tsquery`) | **0** | n/a — search is Prisma `contains`, portable |
| `date_trunc` / `generate_series` | **0** | n/a — not used |
| `INSERT … ON CONFLICT` | **1** | Partially — see below |
| `UNION ALL` | 2 | Yes, as two queries merged in JS (already the shape used) |
| `GROUP BY` aggregate rollups | 4 | **No** — Convex has no aggregate/`GROUP BY`; must read rows |
| pgvector `<=>` | 4 | Partially — see §1.2 |
| `FOR UPDATE` / `FOR SHARE` row locks | ~30 across 27 files | **No** — no row locks; OCC instead |
| `FOR UPDATE … SKIP LOCKED` | 1 | **No** — no equivalent |
| `pg_advisory_xact_lock` | **9** | **No** — see §1.3 |
| `pg_database_size()` introspection | 1 | **No** — no equivalent at all |

So: no window functions, no CTEs, no recursive queries. That is genuinely encouraging and it is the
strongest single argument *for* Convex in this report. The blockers are not query-language
sophistication — they are **concurrency control and constraints**.

Fifteen representative sites, characterised:

1. `app/api/posts/_group-lock.ts:31-42` — two sequential `SELECT … FOR UPDATE` inside one
   `$transaction`, re-reading group membership after the second lock to close a TOCTOU window.
   *Row locks.*
2. `app/api/finances/post-payment/route.ts:187-190` —
   `SELECT "id" … WHERE "id" = ANY($1) ORDER BY "id" FOR UPDATE`. Multi-row lock in **sorted id
   order** — the textbook deadlock-avoidance idiom. Repeated in `app/api/unified-videos/create/route.ts:195`
   and `lib/matching/match.ts:382`. *Row locks + explicit lock ordering.*
3. `app/api/posts/[id]/route.ts:2097` (and 2380, 2531, 2911) — lock-then-re-read compare-and-set on
   `ScheduledPost`. *Row locks as a CAS primitive.*
4. `app/api/posts/rebalance-sort-order/route.ts:127-133` — locks an **entire filtered section**
   (`WHERE userId = … AND creativePhase = …::"CreativePhase" AND campaignId IS NOT DISTINCT FROM …
   FOR UPDATE`) to block concurrent inserts during a sort rebalance. *Range lock + Postgres enum cast
   + null-safe equality.* Convex has no range lock; OCC would surface this as a conflict-retry storm
   rather than a wait.
5. `app/api/admin/usage/route.ts:136-160` and `app/api/admin/route.ts:243-249` —
   `SELECT DATE("createdAt"), COUNT(*)::bigint … GROUP BY DATE("createdAt")`. *Aggregate rollup.*
   Convex has **no `COUNT`, no `GROUP BY`**: you read every matching document and fold in JS, against
   a 32,000-documents-scanned transaction ceiling.
6. `lib/alerts/record.ts:220-264` — the only real `ON CONFLICT` in the codebase, and it is a
   sophisticated one: `ON CONFLICT ("fingerprint") DO UPDATE` that escalates severity via a
   `CASE`-encoded rank comparison against `EXCLUDED.*` **and** increments `occurrenceCount` in the
   same atomic statement. *Upsert + JSONB casts.* Convex can express the logic as a
   read-check-write inside a mutation (serializable OCC makes that race-free — see §1.3), but it
   stops being a single atomic statement and stops being enforced by the database.
7. `lib/escrow/tx.ts:88` — `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, the canonical
   escrow-account mutex. *Advisory lock.* **No Convex equivalent.**
8. `lib/escrow/disburse-lock.ts:65` — same idiom, disbursement namespace. *Advisory lock.*
9. `lib/payout/wise-brand-lock.ts:58` — serialises Wise payout spend per brand. *Advisory lock.*
10. `lib/pay-cycle-boundary-lock.ts:63,126` — two namespaces (boundary + funding) serialising
    pay-cycle rollover against Stripe webhook funding. *Advisory lock.*
11. `lib/creator-lifecycle-lock.ts:77`, `lib/campaign/join-creator-lock.ts:56`,
    `lib/campaign-archive.ts:513`, `lib/ultra/schedule-context.ts:196` — four more namespaces.
    *Advisory locks.* That is **9 independent lock namespaces**, every one of them written because a
    specific production race was observed.
12. `lib/community/opportunities/lock-order.ts:74-78,138-144` — a documented three-step lock order
    (community `FOR SHARE` → membership `FOR UPDATE` → opportunity `FOR UPDATE`) centralised in one
    module so no route can lock out of order, with a `COUNT(*) … JOIN` gate run *inside* the lock.
    *Shared row locks + explicit global lock ordering + aggregate.*
13. `worker/popular-creator-enrich.ts:487-501` — `… FOR UPDATE OF pcv SKIP LOCKED` with a correlated
    `EXISTS` over two joined tables. The only `SKIP LOCKED` in the codebase; it is what lets N worker
    replicas claim disjoint batches. *Work-queue claim.* **No Convex equivalent** — you would rebuild
    it as a claim-by-mutation with OCC retries, which behaves differently under contention.
14. `lib/inspiration/niche-affinity.ts:98-111` — `UNION ALL` merging `TrendVideo` and
    `PublicCreatorVideo`-joined-through-`PublicCreator`, pulling `embedding::text` for JS-side
    averaging. *Set operation + join.* Portable (Convex: two queries, merge in the function).
15. `lib/capacity/collectors.ts:64-66` — `SELECT pg_database_size(current_database())`.
    *Server introspection.* **No equivalent**; you would replace it with Convex's own usage API.

**Plainly, which have no Convex equivalent:** the 9 advisory locks, the ~30 `FOR UPDATE`/`FOR SHARE`
row locks (including the section-range lock in #4 and the lock-ordering scheme in #12), the one
`SKIP LOCKED` work-queue claim, the 4 `GROUP BY` aggregate rollups, and `pg_database_size`. Convex
offers a *different* correctness mechanism for the lock cases (§1.3) — not a port.

One thing that is **cheaper** than it looks: the RLS apparatus. `prisma/__tests__/rls-new-table-guard.test.ts`
is a permanent sentinel that fails the suite if any post-baseline migration creates a table without
`ENABLE ROW LEVEL SECURITY`. But `grep CREATE POLICY` across all 49 migrations returns **zero** — RLS
is enabled with no permissive policies purely to silence Supabase's `rls_disabled_in_public` advisor
against a PostgREST surface this app never uses, and Prisma connects as a `BYPASSRLS` superuser.
`set_config`/`current_setting` appear **zero** times. So RLS has no effect on application behaviour,
all authorization already lives in TypeScript, and this whole apparatus costs ~nothing to migrate.
Credit where due.

### 1.2 pgvector vs Convex vector search

Four `Unsupported("vector(1536)")` columns (`prisma/schema.prisma` lines 1944, 2153, 2156, 2342):
`TrendVideo.embedding`, `TrendingFormat.clusterEmbedding`, `TrendingFormat.descriptionEmbedding`,
`PublicCreatorVideo.embedding`. Indexed with `ivfflat … vector_cosine_ops WITH (lists = 100)`.

Four real `<=>` queries, in two files. All 1536-dim, all cosine, none joined.

Convex's limits ([docs.convex.dev/search/vector-search](https://docs.convex.dev/search/vector-search),
[production/state/limits](https://docs.convex.dev/production/state/limits)):

| | Convex | RippleUGC needs |
| --- | --- | --- |
| Dimensions | 2–4096 (the `TableDefinition` API doc says 2–2048) | 1536 ✅ |
| Vector indexes per table | 4 max (32 indexes total per table) | `TrendingFormat` needs 2 ✅ |
| Filter fields per index | 16 | ≤3 ✅ |
| Filter expressions per search | 64 | ≤3 ✅ |
| Results per search | 1–256, default 10 | `LIMIT` ≤ a few dozen ✅ |
| Callable from | **actions only** | ❌ **problem** |
| Filter semantics | **equality only** (`q.eq`, `q.or`) | ❌ **problem** |

Two real incompatibilities, both in `lib/inspiration/search.ts:124-134`:

- **Range filters are not expressible.** That query filters `"postedAt" >= ${since}` alongside the
  vector distance. Convex vector-search filters are equality-only on declared `filterFields`. You
  would have to over-fetch (up to the 256 cap) and filter by date in JS — which silently changes
  results whenever more than 256 candidates beat the date cutoff. `"thumbnailDeadAt" IS NULL` has
  the same problem (an `IS NULL` predicate, not an equality on an indexed literal) unless you
  denormalise it into a boolean filter field.
- **Vector search is action-only.** Per the docs, *"Vector search is only available in actions,
  meaning results cannot be immediately used in transactional queries or mutations."* So a vector
  read can never be part of a transaction, and — importantly for Part 2 — **a vector-backed surface
  can never be a reactive `useQuery` subscription**. Any semantic-search UI stays request/response.

Verdict on vectors: workable, mildly worse, and specifically *not* eligible for the reactivity that
is Convex's whole selling point.

### 1.3 Transactions and advisory locks — the money path

This is the section that matters most, so let me be precise rather than reassuring.

**What Convex actually guarantees.** Mutations are *serializable* transactions executed under
optimistic concurrency control. All reads in a mutation see one consistent snapshot; all writes
commit together; if any document in the transaction's read set was modified before commit, the
whole mutation is rolled back and **automatically retried**
([docs.convex.dev/database/advanced/occ](https://docs.convex.dev/database/advanced/occ)). Mutations
must be deterministic and **cannot call third-party APIs** — that requires an action, and
*"actions don't execute as a single database transaction and can have side effects"*.

**The honest steelman first.** Convex's isolation level is *stronger* than what this app runs today.
Postgres defaults to READ COMMITTED, which permits exactly the read-modify-write races that all 9
advisory locks were written to prevent. Under Convex's serializable OCC, most of those locks would
be **unnecessary** — the conflict is detected and the loser retries. The `escrowAccountCreationLock`
in `lib/escrow/tx.ts:117-141` is a good example: its entire purpose is to stop two
`getOrCreateEscrowAccount` calls from both passing a `findUnique` and racing to `.create()`. Under
OCC, the loser's read set includes the index range the winner wrote into, so it conflicts, retries,
and finds the winner's row. Convex would delete that lock and its 25-line explanatory comment. That
is a real, non-trivial win and I am not going to bury it.

**Now the four things that break.**

1. **No lock means no wait — it means retry.** `ESCROW_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 }`
   (`lib/escrow/tx.ts:32`) exists because a writer *queues* behind another writer on the same
   account. OCC does not queue; it aborts and re-runs. On a hot document — one brand's
   `EscrowAccount` during a pay-cycle rollover — that is a retry storm, and Convex's own guidance
   is to *shard the hot document* and explicitly says **"do not introduce artificial locks or
   queues."** Sharding an escrow balance across counter shards is a design you would have to accept
   for money.
2. **You cannot hold a transaction across an external API call — and now you cannot fake it either.**
   The Wise/PayPal/Stripe payout paths take an advisory lock, read state, call the provider, and
   write the outcome. In Convex that must split into mutation → action → mutation, with no
   transaction spanning the provider call and **no lock held across it**. The window that
   `wise-brand-lock.ts` closes (two concurrent payouts double-spending a brand's balance) reopens,
   and you must close it again with an explicit reservation/state-machine row. That is a real
   redesign of `lib/payout/` and `lib/escrow/`, not a port.
3. **Scheduled actions are at-most-once and are never retried.** Convex's own docs:
   *"Scheduled mutations are guaranteed to execute exactly once and are automatically retried on
   transient errors. Scheduled actions execute at most once and are not retried, so they may fail
   due to transient errors."* Every payout in this app is an action-shaped operation. `lib/queue.ts`
   configures `attempts: 5` with exponential backoff for exactly this reason.
4. **No unique constraints, at all.** The schema declares **135** `@unique`/`@@unique` constraints.
   Convex has no declarative uniqueness. Each one becomes a hand-written read-check-insert guard.
   As the pilot proved (Part 3), that guard *is* race-free under OCC — but it is enforced by
   convention across every call site instead of by the database, and the P2002-catch paths this
   codebase relies on (`isUniqueConstraintError` in `lib/escrow/tx.ts:18`,
   `isSlotConflictError` in `lib/ultra/dispatch.ts:245`) have no analogue.

Add to that: **no foreign keys and no `onDelete: Cascade`** across **275** `@relation`s (so
`lib/user-delete.ts` and `lib/remove-creator.ts` get hand-rolled), and **38 `Decimal` columns**
against a database whose only numeric type is IEEE-754 `float64` — every one of those must be
converted to integer minor units or strings, and audited, because money in a float is a bug.

### 1.4 Migrations

Today: 49 timestamped SQL migrations, reviewable in a PR, applied transactionally, with
`prisma/__tests__/rls-new-table-guard.test.ts` as a static CI sentinel over new tables.

Convex: the schema is a TypeScript file, pushed on deploy. Adding an optional field or a new table
is genuinely nicer — no migration file, no `prisma migrate`. But there is no ordered migration
history and no down-migration; any breaking change (a required field, a type change, a rename) is a
manual **widen → backfill → narrow** dance run through `@convex-dev/migrations` as batched,
self-scheduling mutations, bounded by the 16,000-documents-written / 16 MiB / 1-second-of-user-code
transaction budget. For 145 tables and 38 money-column type changes, that is a lot of bespoke
backfill code where today there is one `ALTER TABLE`. Net: easier for additive change, materially
harder for the reshaping this migration would itself require.

### 1.5 Auth

Today: Auth.js v4 (`next-auth@^4.24.15`, `@auth/prisma-adapter`), `session: { strategy: "jwt" }`,
encrypted JWE cookie (`lib/auth.ts:140`), Google + Credentials providers, a 5-minute role-refresh
cadence, plus a 26 KB `middleware.ts` and a community impersonation path.

Convex authenticates by validating an **OIDC JWT** via `ctx.auth.getUserIdentity()`. An Auth.js JWE
session cookie is not an OIDC token and Convex cannot validate it. Your options are:

- **Bridge:** mint a second RS256 JWT in the Auth.js `jwt`/`session` callback and publish a JWKS
  endpoint from the Next.js app, making the app its own identity provider — and making you the owner
  of key rotation for a token that guards money data.
- **Replace:** swap Auth.js for Clerk / Auth0 / WorkOS / Convex Auth, which means re-doing every
  session, role, and impersonation path.

Neither is small, and the bridge is the *only* option that keeps a side-by-side adoption honest.
The pilot deliberately does not implement it — see `convex/auth.config.ts` for the full note.

### 1.6 The worker fleet — a hard blocker, not a tradeoff

Could Convex scheduled functions and crons replace BullMQ on Railway? **No, and not for scheduling
reasons.**

`package.json` pulls `@ffmpeg-installer/ffmpeg`, `@ffprobe-installer/ffprobe`, `fluent-ffmpeg`,
`playwright`, `playwright-extra`, `puppeteer-extra-plugin-stealth`, `@playwright/browser-chromium`,
and `sharp`. `worker/scrape.ts`, `worker/example-video.ts`, `worker/portfolio.ts`,
`worker/inspiration-ask.ts` and `worker/index.ts` spawn subprocesses and write scratch directories
(`lib/portfolio/seed-workdir.ts`, `lib/portfolio/clean-workdir-root.ts`,
`lib/portfolio/validate-out-dir.ts`). Convex actions run in a managed V8 or Node runtime with **no
subprocess spawning, no arbitrary native binaries, and no persistent filesystem**. A Chromium-driving
scraper and an ffmpeg transcode pipeline cannot run there at any price.

Even setting the binaries aside, the scheduling limits don't fit:

| | Convex | RippleUGC today |
| --- | --- | --- |
| Action execution time | **10 min** | Portfolio builds and video work exceed this |
| Query/mutation user-code time | **1 s** | — |
| Scheduled from one mutation | 1,000 | — |
| Outstanding scheduled functions | 1,000,000 / project | — |
| Concurrent IO ops per function | 1,000 | — |
| Concurrent executions | **plan-tiered**, not documented as a number | Railway = your box, your call |
| Retries | mutations exactly-once + auto-retry; **actions at-most-once, no retry** | `lib/queue.ts`: `attempts` 1/2/3/5 with fixed + exponential backoff |
| Work claiming | none | `FOR UPDATE SKIP LOCKED` (`worker/popular-creator-enrich.ts:487`) |

The realistic end state of a "full" migration is therefore **not** one system — it is Convex for the
app plus a Railway worker fleet that still exists, still runs BullMQ, and now talks to Convex over
HTTP instead of to Postgres over a connection pool. You would not have removed a moving part; you
would have added one.

### 1.7 Order-of-magnitude estimate

Measured inputs: 145 models · 275 relations · 64 enums · 135 unique constraints · 38 `Decimal`
columns · 4 vector columns · 388 raw-SQL sites · 928 files importing Prisma · 534 API route files ·
91 worker files · 1,847 test files (~22,259 tests) · 49 migrations.

**Method A — bottom-up.** (Rates assume a founder who knows this codebase cold; they are
deliberately not padded.)

| Work | Arithmetic | Hours |
| --- | --- | --- |
| Model/field/index translation (Convex needs an explicit index per query pattern; there is no planner) | 145 × 1.5 h | 218 |
| Relations → manual join helpers + hand-rolled cascade | 275 × 0.75 h | 206 |
| Unique constraints → guarded mutations + tests | 135 × 1 h | 135 |
| `Decimal` → integer minor units, with money audit | 38 × 2 h | 76 |
| Prisma call-site rewrite (60% trivial @ 0.75 h, 40% non-trivial @ 3 h) | 557×0.75 + 371×3 | 1,531 |
| Row-lock redesign under OCC | 27 files × 4 h | 108 |
| Advisory-lock money-path redesign + adversarial tests | 9 × 12 h | 108 |
| Vector search → action + filter-semantics rework | 4 × 6 h | 24 |
| Remaining raw-SQL sites | ~340 × 0.5 h | 170 |
| API route rework | 534 × 1 h | 534 |
| Auth bridge / provider swap + middleware + impersonation | — | 160 |
| Worker fleet re-plumbed to Convex (stays on Railway) | 91 × 3 h | 273 |
| Test migration to `convex-test` | 1,847 × 1.5 h | 2,771 |
| Dual-run, data migration, cutover for a live payments app | — | 400 |
| **Total** | | **≈ 6,714 h** |

At ~35 productive engineering hours/week: **≈ 192 engineer-weeks ≈ 3.7 engineer-years.**

**Method B — sanity check.** A datastore replacement on a mature app typically costs 30–50% of the
original build. This app is roughly 3–4 engineer-years of work; 40% ⇒ ~1.5 engineer-years ⇒
**~80 engineer-weeks.**

The two methods bracket the answer. Even if Method A is 2× pessimistic, you land at ~96 weeks.

> **Estimate: 100–200 engineer-weeks. For a solo founder, 2–4 calendar years of full-time work,
> during which no customer-facing feature ships.** The largest single line item is the test suite
> (2,771 h, 41%), which is the one everybody forgets.

---

## Part 2 — Where Convex would genuinely help (the steelman)

This part is real. The app has **no** `useSWR`, **no** react-query, and **no** `useOptimistic` —
every data path is hand-rolled `fetch` + `useState`/`useEffect` + `setInterval`. There is exactly
one realtime primitive (`app/api/posts/[id]/events/route.ts`, Redis pub/sub SSE with a 30 s
heartbeat) and it is used in exactly one component. Everything else polls.

Ranked by benefit:

### #1 — Campaign content planner (highest value)

- `components/posts/PostPlannerTable.tsx:512` — `setInterval(fetchData, 15_000)`
- `components/posts/PostPlanner.tsx:448-453` — the **same** 15 s poll, duplicated in a second view
- `components/posts/PlannerSlideout.tsx:1060-1096` — uses the SSE endpoint, but only as a
  "something changed" ping: on message it refetches, then dispatches a `ripple:planner-refresh`
  window event so the two polling views refetch too; on SSE error it falls back to a 5 s `setTimeout`
- `app/posts/[id]/page.tsx:224-226,511-548` — the standalone detail page **ignores the SSE endpoint
  entirely** and hand-rolls its own 2.5 s (`PUBLISHING`) / 15 s (`SCHEDULED`) self-scheduling poll
- `components/posts/PostPlannerTable.tsx:314-335,453-494,871-946` — `pendingSortOrderRef`,
  `fetchSeq`, `pendingDraftRef`: bookkeeping that exists *purely* so the 15 s poll cannot snap back
  a drag-reorder mid-flight. Same race was noted in the since-deleted `components/posts/ReferenceVideoCell.tsx` (lines 90, 235) and
  `components/posts/ReferenceFromUrlInput.tsx:40`.

Three different half-working realtime strategies for one dataset, plus a pile of defensive code
whose only job is to survive the polling. Slack/Discord approvals take up to 15 s to appear.
This is the surface where a reactive subscription genuinely deletes code rather than moving it.

### #2 — Collaborative approval queues (highest value-per-effort)

- `components/brand/approvals/ApprovalQueue.tsx:37-96` — fetch **once** on mount; optimistic remove
  on decide; on `409` ("another team member already decided") show a toast and refetch
- `components/va/VaApprovalQueue.tsx` — same shape
- `components/marketplace/InboxClient.tsx:56-68` — optimistic remove, rollback via full reload

These are genuinely multi-user and have **no polling at all** — a teammate's decision is invisible
until your own next mutation 409s. Pure upside: nothing to rip out, and the 409 path already proves
the race is real in production.

### #3 — Notifications / unread badges

- `components/notifications/NotificationInbox.tsx:19,146` — 30 s poll of `/api/notifications/count`
- `components/alerts/useUnreadAlerts.ts:18,75` — a **second, independent** unread system, 5 min poll
- `components/layout/GlobalNotificationBell.tsx` — gated on a session claim refreshed every 5 min

Two parallel implementations of "unread count". Easiest, lowest-risk win, and the one I piloted.

Also worth naming, lower value: job/scan status polling (`components/sapient/VideoFeedback.tsx:150`
3–4 s; `components/posts/useReferenceTranscript.ts:49` 5 s; `lib/hooks/useExampleVideoPolling.ts`
— ~280 lines that are effectively a hand-built reactive-query client; `components/portfolio/LiveLogStream.tsx:7`
2 s; `components/portfolio/StatusView.tsx:24` 8 s); payment status
(`app/pricing/decide/page.tsx:34-64` polls 15× after Stripe checkout;
`components/brand/PayNowModal.tsx:261-274` waits a **fixed 2.2 s** and then *assumes* the payout
succeeded — a correctness gap, not just a UX one); and the connect-account flow, which duplicates
the same popup+poll harness **five times** (`app/accounts/page.tsx:548`,
`app/campaigns/[id]/page.tsx:767`, `components/campaigns/wizard/JoinStepConnect.tsx:57`,
`components/onboarding/StepAccounts.tsx:48`, `components/onboarding/StepTour.tsx:72`).

**The load-bearing observation:** every one of these is solvable with the Redis-pub/sub SSE endpoint
you already wrote and already run. Convex is not the only way to get this, and it is by far the most
expensive way.

---

## Part 3 — The pilot, built and measured

**Surface chosen:** the notification bell (#3). Not #1 or #2, deliberately — it is the smallest
surface that exercises the *entire* stack (schema, indexed query, aggregate, mutation, subscription,
idempotency, auth) and therefore the one where a negative result is most trustworthy. The planner is
higher value but its write path is entangled with 6+ components; the pilot would have measured my
refactoring stamina, not Convex.

**Code:** `convex/schema.ts`, `convex/notifications.ts`, `convex/auth.config.ts`,
`convex/pilot/NotificationInboxConvex.tsx`. Nothing imports it; no existing file was modified.

**It actually runs.** Deployed to an anonymous local Convex backend (`CONVEX_AGENT_MODE=anonymous
npx convex dev`, Convex 1.42.3 — the same version now in your `package.json`). Verified:

```
✔ Added table indexes: notifications.by_dedupe_key / by_user / by_user_and_read
✔ Convex functions ready! (1.03s)
$ npx tsc --noEmit -p convex/tsconfig.json   →  exit 0
seedFixtures → 3      unreadCount → 3       list → 3 rows, newest first
create {dedupeKey:"cycle:42"} → {deduped:false, id:j57ep26…}
create {dedupeKey:"cycle:42"} → {deduped:true,  id:j57ep26…}   ← same id
markAllRead → 4       unreadCount → 0
```

**Reactivity, measured.** A Node client subscribed to `unreadCount`; a *separate process* then wrote
rows via the CLI (the way a route handler or a Railway worker would). Nothing told the client to
refetch:

```
[push] unreadCount = 2   write #1: external write → client push in 636ms
[push] unreadCount = 3   write #2: external write → client push in 506ms
[push] unreadCount = 4   write #3: external write → client push in 528ms
total pushes received: 4        polls issued by the client: 0
```

(The ~500 ms is dominated by `npx` process startup; the push itself is sub-100 ms.) Against a 30 s
poll, that is the real thing, and it works exactly as advertised.

### LOC comparison

Non-blank, non-comment source lines. The component comparison counts **only the data-plumbing
region** of each file — the JSX in the pilot is a near-verbatim copy of the original precisely so
Convex is not flattered by a smaller UI.

| Existing (Prisma + routes + poll) | Lines |
| --- | --- |
| `prisma/schema.prisma` → `model Notification` | 14 |
| `app/api/notifications/route.ts` | 26 |
| `app/api/notifications/count/route.ts` | 11 |
| `app/api/notifications/read/route.ts` | 23 |
| `NotificationInbox.tsx` data layer (poll const, fetch state, 2 fetch callbacks, poll effect, open effect, 2 mark-read handlers) | 74 |
| **Total** | **148** |

| Convex pilot | Lines |
| --- | --- |
| `convex/schema.ts` | 16 |
| `convex/notifications.ts` (excl. fixture seeder) | 78 |
| `NotificationInboxConvex.tsx` data layer | 5 |
| **Total** | **99** |

**Net −49 lines (−33%).** But the aggregate hides the actual result, which is a *redistribution*:

- **Client data layer: 74 → 5 lines (−93%).** This is the headline and it is legitimate. Gone: the
  poll interval, the `loading` state machine, both `fetch` callbacks, the interval effect, the
  open-effect, the manual `setState` splices after every write, and the whole class of
  poll-races-optimistic-update bugs.
- **Server: 60 → 78 lines (+30%).** Convex functions are *more* verbose than the Prisma routes,
  because things Postgres did declaratively became procedural code.

Anyone quoting "Convex halves your code" is measuring the client and ignoring the server.

### What genuinely got simpler

- Zero polling, zero refetch-after-write, zero cross-tab staleness. The badge and the list stay
  correct because the server pushes, not because the client remembered to ask.
- `useQuery(..., "skip")` gives conditional fetching for free — the existing `open`-effect
  (`NotificationInbox.tsx:151-155`) disappears.
- End-to-end types from schema to component with no codegen step of your own.
- The DX is genuinely excellent. `convex dev` had a local backend, a schema, three indexes, and a
  typechecked deployment running in about a second.

### What got harder or more awkward

- **`COUNT(*)` does not exist.** `prisma.notification.count()` (one index scan) becomes reading every
  matching document and taking `.length`, bounded with `.take(100)` so a pathological account cannot
  approach the 32,000-document transaction ceiling. Fine for a bell badge; not fine as a general
  pattern, and there are 4 real `GROUP BY` rollups in `app/api/admin/` that hit this harder.
- **Set-based `UPDATE` does not exist.** `UPDATE "Notification" SET read = true WHERE userId = $1
  AND read = false` — one statement, any number of rows — becomes read-all-matching + patch each in
  a loop, capped at 16,000 documents written per transaction. See `markAllRead` in
  `convex/notifications.ts`.
- **Ownership checks stop being part of the write.** `updateMany({ where: { id, userId } })` is
  declaratively safe. The Convex version is `get` → `if (row.userId !== args.userId) return` — a
  hand-written check that a future edit can omit.

### What broke or could not be expressed

1. **Auth.** Every pilot function takes `userId` as an *argument*. That is a security hole and the
   pilot is safe only because nothing calls it. `ctx.auth.getUserIdentity()` needs the OIDC bridge
   from §1.5, which does not exist. The existing routes get this free from `requireSession()`.
2. **The `@unique` constraint.** `Notification.dedupeKey String? @unique` is a *database* invariant
   backing idempotent notification delivery. Convex has no unique index, so it became a
   read-check-insert in the `create` mutation. Credit where due: **that is genuinely race-free**
   under serializable OCC (the duplicate's write lands in the index range this transaction read, so
   the loser conflicts, retries, and finds the winner's row) — and the pilot confirms it returns
   `{deduped: true}` with the same id. But it is now an invariant only as long as all 81 writers
   remember to route through that one function. Multiply by 135 constraints.
3. **The foreign key.** `user User @relation(..., onDelete: Cascade)` has no equivalent; `userId` is
   an unvalidated string. Deleting a user would orphan notifications unless `lib/user-delete.ts`
   hand-rolls the cascade. Multiply by 275 relations.
4. **The write seam — the finding that actually decides this.** **81 files** across `app/`, `lib/`
   and `worker/` create notifications (`app/api/posts/[id]/approve/route.ts`,
   `lib/payout/wise-webhook.ts`, `lib/community/opportunities/notifications.ts`, …). And
   `lib/notification-service.ts` doesn't just insert a row — it also enqueues an email into the
   **Postgres** outbox (`lib/email/outbox.ts`) and pings creator alerts, in the same logical unit.
   So making the bell reactive requires either dual-writing every notification to two databases, or
   moving all 81 writers *and* the email outbox they transact with. **The read path took an
   afternoon. The write path is the entire product.**

### Verdict on the pilot

Convex did exactly what it promises: the reactive read path is real, fast, and 93% less client code.
And it still **disproved** the case for adopting it here — not on capability, but on seam cost. The
cheapest surface in the app still leads straight into an 81-writer dual-write problem, and the two
higher-value surfaces (planner, approval queues) have write paths entangled with money and
multi-user state. A negative result, from a working pilot.

---

## Part 4 — Recommendation

### **(c) Don't adopt Convex** — and solve the realtime problem with the SSE channel you already run.

Convex is a well-built product with excellent DX, and the pilot proves its core claim. But "is it
more efficient and useful *for this project*" is a question about fit, and the fit is bad in three
independent ways, any one of which would be sufficient. **First**, the cost is 100–200 engineer-weeks
for a solo founder — 2–4 years during which nothing ships. **Second**, the money path is built on
primitives Convex does not have: 9 advisory locks, ~30 row locks, 135 unique constraints, 38
`Decimal` columns, and P2002-catch semantics, all of it guarding escrow, Stripe, Wise and PayPal
with `PAYMENT_MODE` about to go live. Convex's serializable OCC is a *stronger* isolation level and
would legitimately delete some of those locks — but "stronger isolation" is not a migration plan for
code that has to hold state across a Wise API call, and swapping the concurrency substrate under a
payments system the week it goes live is the single riskiest thing available to you. **Third**, the
worker fleet cannot move at all: ffmpeg and Chromium do not run in a Convex action, so the "one
unified backend" story — the actual reason to want Convex — is unavailable at any budget. You would
end up with Convex *plus* Postgres *plus* Railway/BullMQ, having added a system rather than removed
one. And the capability you actually wanted is 90% built: `app/api/posts/[id]/events/route.ts` is a
working Redis-pub/sub SSE endpoint used by exactly one component while 30+ polling loops ignore it.
Extending it to the planner, the approval queues, and the notification bell is days of work, no new
database, no second auth model, no sync seam — and it is strictly the more efficient answer to the
question you asked.

### The honest cost of option (b), stated plainly

Option (b) — "keep Postgres, add Convex just for the realtime surfaces" — sounds moderate, which is
exactly why it needs the harshest accounting. It is not free, and it is not even cheap.

- **Two sources of truth.** The pilot measured this concretely: 81 files write notifications, and
  `lib/notification-service.ts` writes the notification row *and* the Postgres email outbox in one
  logical unit. Making the bell reactive means every one of those 81 sites dual-writes. A dual write
  is two writes with no transaction around them — Postgres commits, the Convex mutation fails, and
  now the email went out for a notification the bell will never show.
- **Who reconciles them?** You. There is no framework for this. You would write and maintain a
  reconciler — a periodic job diffing Postgres against Convex and repairing drift — plus decide, for
  every field, which database wins. That reconciler is new production code on the money-adjacent
  path, and nobody else on the team can review it.
- **What happens when they disagree?** Today, when the UI is wrong, it is stale — it refreshes in
  30 seconds and is right again. After (b), when the UI is wrong it can be *authoritatively wrong*:
  Convex confidently pushes a value Postgres does not agree with, forever, with no poll to
  self-heal. You will have traded a bounded staleness bug class for an unbounded divergence bug
  class, and divergence bugs on approval queues and payout status are the expensive kind.
- **Two auth models.** Auth.js issues an encrypted JWE cookie; Convex validates OIDC JWTs. You must
  stand up a JWKS endpoint and mint a second token, then own its key rotation — a second credential
  guarding the same data, with its own expiry and revocation semantics that must be kept in lockstep
  with the Auth.js session (including the 5-minute role refresh and the impersonation path).
- **Two consistency stories.** Postgres READ COMMITTED + explicit locks on one side; serializable
  OCC with automatic retry on the other. Any flow spanning both has *neither* guarantee end to end,
  and the failure modes are subtle enough that they will surface in production rather than in tests.
- **Two of everything else.** Two dashboards, two billing relationships, two outage surfaces, two
  local-dev setups, two backup/restore stories, two schema-change workflows, and a test suite that
  must fixture both.

If you ever do want (b), the only defensible entry point is a surface that is **write-isolated** —
where Convex owns the data outright and Postgres never needs to know. Ephemeral presence ("who else
is viewing this campaign") is the classic example: no dual write, no reconciler, nothing to diverge,
and if Convex is down you lose a nicety rather than a payout. That is a genuinely reasonable future
experiment. The notification bell, the planner, and the approval queues are all the opposite:
Postgres-owned data with dozens of existing writers.

### What to do instead, concretely

1. Fix the packaging breakage in Part 5 — today, before anything else.
2. Extend `app/api/posts/[id]/events/route.ts`'s Redis-pub/sub SSE pattern to the approval queues
   (Part 2 #2 — no existing poll to remove, pure upside) and then the planner (#1).
3. While doing #2, delete `app/posts/[id]/page.tsx`'s bespoke 2.5 s/15 s poll and point it at the
   SSE endpoint that already exists — that inconsistency is a bug, not a design.
4. Collapse the two independent unread-count systems (`NotificationInbox.tsx` and
   `useUnreadAlerts.ts`) into one before making either of them realtime.
5. Keep the Convex spike in `convex/` as a reference. Revisit only for a write-isolated surface like
   presence, and only after `PAYMENT_MODE` has been live and stable for a while.

---

## Part 5 — The pnpm conversion (urgent, and separate from Convex)

**It is not safe, and it is already broken.** Installing Convex is what triggered it.

Measured in the main checkout:

| Fact | Evidence |
| --- | --- |
| `package.json` declares `convex@^1.42.3` | line 78 |
| `package-lock.json` contains **zero** convex entries | `grep -c '"node_modules/convex"'` → **0** |
| `pnpm-lock.yaml` contains convex | `grep -c "convex@"` → 2 |
| Both lockfiles exist | `package-lock.json` (677 KB, 03:22), `pnpm-lock.yaml` (474 KB, 21:01) |
| No `packageManager` field pins the choice | absent from `package.json` |

**Consequence 1 — `npm ci` is broken right now.** `npm ci` hard-fails when `package.json` and
`package-lock.json` disagree, and they now disagree by an entire top-level dependency. Anyone
running the mandatory local gate from `CLAUDE.md` (`npx tsc --noEmit`, `npx vitest run`) after a
clean `npm ci` will not get that far.

**Consequence 2 — `pnpm-workspace.yaml` was never finished.** Every entry is a literal placeholder:

```yaml
allowBuilds:
  '@prisma/client': set this to true or false
  prisma: set this to true or false
  sharp: set this to true or false
  esbuild: set this to true or false
  ...
```

Those are pnpm's unanswered build-approval prompts. `set this to true or false` is not a boolean.
If `prisma`/`@prisma/client` postinstall does not run, **Prisma Client is never generated** — and
928 files import it, so `tsc --noEmit` fails everywhere and the entire vitest suite fails. The same
applies to `sharp`, `esbuild`, `unrs-resolver`, and the ffmpeg/ffprobe installers the worker fleet
depends on.

**Consequence 3 — Vercel becomes a coin flip.** With both lockfiles present, the build's package
manager is decided by Vercel's detection order, not by you. It may not match your machine, and
`ripple-ugc` is the check the merge policy waits on.

**Consequence 4 — worktrees get more fragile.** This worktree has no `node_modules` and resolves up
to the parent repo's. Under npm's flat layout that mostly worked; pnpm's symlinked, strictly-isolated
layout makes parent-directory resolution from a worktree far less reliable — and per the project's
own history, a masked/broken worktree install can turn `tsc` green while hiding real errors.

**Recommendation — pick one, today, and do it completely.**

- *Revert (lowest risk):* delete `pnpm-lock.yaml` and `pnpm-workspace.yaml`, then either
  `npm install convex` to sync the lockfile properly or remove `convex` from `package.json` if you
  are taking this report's recommendation. Verify with a clean `npm ci` + the full local gate.
- *Or commit to pnpm (deliberate):* resolve every `allowBuilds` placeholder to a real boolean
  (`prisma`, `@prisma/client`, `sharp`, `esbuild`, `unrs-resolver`, the ffmpeg/ffprobe installers →
  `true`), **delete `package-lock.json`**, add `"packageManager": "pnpm@<version>"` to
  `package.json`, update the `CLAUDE.md` gate commands, and confirm Vercel and Railway both build.

Whichever you choose, **do not leave both lockfiles in the repo.**

---

## Appendix — how to run the pilot

```bash
# from the repo root, on branch spike/convex-evaluation
CONVEX_AGENT_MODE=anonymous npx convex dev            # anonymous LOCAL backend, no account
npx convex run notifications:seedFixtures '{"userId":"fixture_user"}'
npx convex run notifications:unreadCount  '{"userId":"fixture_user"}'
```

Fixtures only — the pilot was never pointed at `.env.local` or any production data, and nothing was
deployed to a shared Convex instance.

**Note:** the repo's root `tsconfig.json` globs `**/*.ts` and `**/*.tsx` with `target: ES2017`, so it
will type-check `convex/` with Next.js settings, while Convex ships its own `convex/tsconfig.json`
requiring `target: ESNext`. If you keep this spike around, add `"convex"` to the root tsconfig's
`exclude` array. I did not make that change — the brief was to modify no existing file.
