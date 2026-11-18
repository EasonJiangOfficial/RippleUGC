# Data architecture audit, 2026-11-16

Owner request (2026-11-16): "analyze the architecture of how data is stored, and the database to see
if it can make it more efficient at loading in info, and data ... any inneficiencies and fix
everything".

Branch `perf/data-architecture`, base `a323c54a9`. Section 8 lists what this branch fixed.

## 1. How this was measured

- **Production, read-only.** One `READ ONLY` transaction per probe (`SHOW transaction_read_only`
  returned `on` in every run), `SELECT` and `EXPLAIN` only, through
  `railway run ... -s Inspiration-Scraper`. Taken 2026-11-16 08:28 to 09:40 UTC.
  - `pg_stat_user_tables`, `pg_stat_user_indexes`, `pg_statio_user_tables`, `pg_stats`.
  - `pg_stat_statements`: 84.1 days of statements (reset 2026-08-24). The top 120 by total time sum
    to **52,194 s**. Shares below are of that sum. A statement whose code changed inside the 84 days
    still shows its old text, so every statement cited here was matched to the code at `a323c54a9`.
  - `EXPLAIN (ANALYZE, BUFFERS)` of the hot reads with literal values. Times moved a lot between runs
    (see 2.1). Buffers did not, so buffers are the number to compare.
- **Lane, before and after.** `scripts/perf/data-architecture-bench.ts` fills the sealed lane
  database `ripplev2_qa_dbperf` (Postgres 17.10, collation `en_US.utf8`, as production) with
  synthetic rows at production's row counts and status mixes. It runs each old statement with the new
  index dropped inside a rolled-back transaction, then the new statement with the index.
- **Code.** Three read-only agents traced the request paths and the storage, Redis and pooling code.
  A line marked *(recon, not measured)* comes from that reading and was not timed.

## 2. What production looks like

### 2.1 The server

| Fact | Value |
|---|---|
| Postgres | 17.6, Supabase, behind the Supavisor pooler (transaction mode) |
| `max_connections` | 60 |
| `shared_buffers` / `effective_cache_size` | 320 MB / 960 MB |
| Database size | 1,285 MB |
| Transactions | 27.9 million in 84 days (3.8 per second) |
| Rows read by scans / by index (all time) | 22.3 billion / 6.1 billion |

The database is larger than the server's memory, and one cold block read costs about 1 ms (a cold scan
of `TrendVideoMetric` read 475 blocks in 478 ms). So a query that scans a table nobody else reads is
slow even when the table is small. The same seq scan of `PlatformPost` took 15 ms in one probe and
1,795 ms in the next.

The database is not short of capacity on average: the top 120 statements used 52,194 s in 84 days,
which is 0.7% of wall time. The cost is in three places: waste on timers, a few slow reads that a
person waits for, and many round trips per page.

### 2.2 The tables that matter

| Table | Rows | Total | Note |
|---|---:|---:|---|
| `PublicCreatorVideo` | 61,031 | 525 MB | 394 MB is TOAST (transcripts, embeddings) |
| `TrendVideo` | 16,082 | 277 MB | 128 MB is one vector index |
| `PostViewSnapshot` | 650,894 | 171 MB | grows about 5,600 rows a day; no retention |
| `PlatformPost` | 53,604 | 56 MB | 10,998 sequential scans |
| `EmailOutbox` | 20,370 | 56 MB | 101,037 sequential scans; 69 MB of sent HTML |
| `PostLog` | 55,831 | 17 MB | no retention |
| `ScheduledPost` | 11,210 | 9.5 MB | 99 users have rows; largest user 1,057 |
| `PostTarget` | 12,142 | 5.3 MB | **818,442 sequential scans, 8.2 billion rows read** |

All other tables are under 7 MB. 370 users. The largest community has 20 members.

### 2.3 Where database time goes (84 days)

| Family | Seconds | Share | Calls | Kind |
|---|---:|---:|---:|---|
| `ScheduledPost` publish sweeps | 6,822 | 13.1% | 1,253,572 | worker, every 60 s |
| Format clustering (raw SQL) | 6,007 | 11.5% | 292 | worker, daily |
| Trend freshness watchdog | 5,539 | 10.6% | 6,057 | worker, hourly |
| `PostTarget` recovery sweeps | 4,903 | 9.4% | 364,714 | worker, every 60 s |
| Email outbox drain | 3,825 | 7.3% | 100,937 | worker, every 60 s |
| Trend ingest, per video | 3,476 | 6.7% | 1,735,309 | worker, hourly |
| `GET /api/accounts` post count | 2,806 | 5.4% | 18,013 | **user request** |
| One-off backfill scripts | 2,216 | 4.2% | 3,035 | scripts, by hand |
| Clip retention sweeps | 977 | 1.9% | 17,050 | worker |
| `User` / `Campaign` row locks | 920 | 1.8% | 810,407 | both |
| Brand inspiration view signals | 854 | 1.6% | 1,789 | **user request** |
| Planner list (`GET /api/posts`) | 729 | 1.4% | 244,114 | **user request** |

Workers on timers use most of the database. A person feels the reads marked **user request** and the
number of round trips per page (section 4).

## 3. Schema findings

### 3.1 Missing indexes (measured)

| # | Table | Evidence | Verdict |
|---|---|---|---|
| S1 | `PostTarget(status)` | `lib/posting/publish-recovery.ts:229`, `:443`, `:608` filter on `status = PUBLISHING` or `SCHEDULED`. Production holds 0 `PUBLISHING` and 35 `SCHEDULED` of 12,142. Plan: `Seq Scan on "PostTarget"`, 351 buffers, three times a minute. 4,903 s. | **Fix with care** (index) |
| S2 | `ScheduledPost(status, videoId)` | The publish sweeps (`lib/posts/recover-scheduled.ts`, `lib/drive/recover-targetless-shells.ts`, the worker's dispatch reads) want `status = SCHEDULED AND videoId IS NOT NULL`. Production: 3,462 `SCHEDULED` rows, 3,447 of them planner rows with no video. Plan: `ScheduledPost_status_idx`, `Rows Removed by Filter: 3459`, 424 buffers, to keep 3. | **Fix with care** (index) |
| S3 | `UnifiedVideo(videoId)` | A foreign key (`onDelete: SetNull`, `prisma/schema.prisma:4379`) with no index. Every `Video` delete runs the `SET NULL` check over all 14,686 rows (`app/api/videos/route.ts:218`, `app/api/posts/[id]/route.ts:7071`, `lib/drive/credit-refusal-cleanup.ts:51`, `:57`, `lib/drive/recover-targetless-shells.ts:656`; 5,140 deletes so far), and the storage probe's sample read (`lib/alerts/storage-probe.ts:33`, an `EXISTS` on `unifiedVideos`) scans them too: 25,399 sequential scans, 286 million rows read. In the probe's plan the `UnifiedVideo` scan is 49 of 62 ms. *(Corrected 2026-11-18: this row first cited `worker/clip-retention-sweep.ts:222`, whose query does not touch `UnifiedVideo`.)* | **Fix with care** (index) |
| S4 | `TrendVideoMetric(capturedAt)` | `worker/trend-ingest.ts:127` and `:213` read `max(capturedAt)`. Prisma wraps the aggregate in a subquery, so Postgres scans all 47,694 rows: 478 ms and 1,092 ms cold, three times an hour. 5,539 s. | **Fix with care** (index and query) |
| S5 | `PublicCreatorVideo(createdAt, id)`, `TrendVideo(createdAt, id)` | The Inspiration "Videos" tab (`lib/inspiration/videos-list.ts:569`, `:580`) orders by `createdAt DESC, id DESC`. Plan: `Parallel Seq Scan on "PublicCreatorVideo"`, 11,621 buffers, **1,147 ms**, to return 193 rows. | **Fix with care** (index) |
| S6 | `Notification(type)` | `worker/daily-target-reminders.ts:74` reads one type from 10,540 rows. Plan: `Seq Scan`, 368 buffers, 83 ms (788 ms mean in the statement log). | **Fix with care** (index) |

The other 13 foreign keys with no leading index sit on tables of under 1,000 rows (`PublicCreator`,
`Campaign`, `EditRequest` and smaller). **Not worth it**: a scan of those is one or two pages.

### 3.2 Unused and redundant indexes

- 775 indexes, 364 MB. 146 non-unique indexes have `idx_scan = 0`. Together they are **6.2 MB**, all
  on small tables. **Not worth it**: nothing to gain, and a drop is a destructive change.
- `TrendVideo_embedding_idx` (ivfflat) is **128 MB, 10% of the database, 12 scans in its life**.
  Dropping it is a destructive change that affects Ask search. **Needs the owner** (section 9).
- No invalid index. No exact duplicate index on a table over 1 MB.

### 3.3 Column types and JSON

- `EmailOutbox.status` is free text and carries the claim (`SENDING:<ms>:<nonce>`). A prefix match on
  it cannot use the `[status, createdAt]` index under the `en_US.UTF-8` collation. That is finding W3.
  Changing the column type is a bigger change than the query fix. **Not worth it.**
- `Notification.type` is free text with 34 values in use. Fine with index S6. **Not worth it.**
- `PostViewSnapshot` and `TrendVideoMetric` use 25-character cuid primary keys on append-only rows.
  The `PostViewSnapshot` primary-key index alone is 53 MB. A narrower key means rewriting the table.
  **Not worth it** at 171 MB.
- One JSON path filter exists (`lib/alerts/heartbeat-staleness.ts:255`, on `SystemAlert.context`,
  239 rows). **Not worth it.**

### 3.4 Denormalised counters

- `PublicCreator.maxVideoViews` differs from `max(PublicCreatorVideo.viewCount)` on **8 of 964**
  creators. Not investigated: the sync may leave retired videos out on purpose. **Not worth it** until
  someone reports a wrong order on the Inspiration page.
- `ConnectedAccount.mediaCount` comes from the platform, and the app falls back to counting
  `PlatformPost` rows. That fallback is finding R1.
- Credit and earnings balances are money models. Not examined, by rule.

### 3.5 Large text on hot paths

- `ScheduledPost.transcript`: **0 bytes in all 11,210 rows**. `script` is 93 KB in total and
  `description` 221 KB. The planner list loads whole rows (`app/api/posts/route.ts:1313`), 294 bytes a
  row on average, at most 147 KB for the 500-row cap. **Not worth it** to narrow.
- `EmailOutbox.htmlBody`: 69 MB. Only the drain reads it, and only for rows it will send. Fine once W3
  stops the drain scanning every row.
- `PublicCreatorVideo.transcript` and `TrendVideo.transcript` are loaded by the Trending feed through
  `include` with no `select` (`lib/inspiration/trending-feed.ts:193`, `:226`), 300 rows a call, to
  return 60 *(recon, not measured)*. See R9.

## 4. Hot read paths

Prisma has no `relationJoins` here (`prisma/schema.prisma:1-3`), so each nested relation in a `select`
or `include` is its own statement. "SQL" below is one round trip. The counts come from reading the
code *(recon)*. The timings are measured.

Every request with a cookie first pays the session check: 1 SQL (`lib/auth.ts:347`), or 3 to 4 SQL
when the cookie's role stamp is over 5 minutes old (`lib/auth.ts:374`, `:90`). A route handler cannot
write the refreshed cookie back, so an open tab pays the larger number on every call after 5 minutes.
*(Since R7, `8e78a3f0b`: one fewer with a stale stamp. The revocation and role reads are one
statement; a non-BRAND user's membership read, 1 or 2 more, is unchanged.)*

| # | Path | What one request does | Evidence | Verdict |
|---|---|---|---|---|
| R1 | `GET /api/accounts` (`app/api/accounts/route.ts:92`), `app/api/campaigns/[id]/stats/route.ts:258`, `app/api/portfolio/connected/accounts/route.ts:40` | `_count: { select: { platformPosts: true } }`. Prisma turns it into `LEFT JOIN (SELECT ... COUNT(*) FROM "PlatformPost" GROUP BY "connectedAccountId")`: a count over **every user's** posts. | 18,013 calls, **165 ms mean**, 5.4% of statement time. Plan: `Seq Scan on "PlatformPost"`, 53,604 rows, 5,089 buffers. The same count with `connectedAccountId IN (...)`: 135 buffers, 5.0 ms against 31.7 ms in the same probe. It grows with all users' posts. | **Fix now** |
| R2 | Brand inspiration view signals (`lib/brand-inspiration.ts:992`) | `_count: { select: { videos: true } }` on `PublicCreator`: a count over all 61,031 creator videos, to learn whether 2 to 17 creators have any. The comment above it says "a single indexed count per row". It is not. | 1,789 calls, 192 to 1,016 ms mean, 11,098 to 18,085 buffers a call. Restricted count: 281 buffers, 16.8 ms. | **Fix now** |
| R3 | `GET /api/dashboard` (`app/api/dashboard/route.ts`) | About 25 SQL in 3 stages. Line 356 counts published posts and the result is never used. Line 426 is a relation `_count` over every user's `SCHEDULED` posts (3,462 rows, 427 buffers, 2.7 ms). | *(recon)* for the count of statements; plans measured. | **Fix now** for the dead count. The `_count` **stays**: the community View-as page renders it (`app/community/view/[creatorId]/ViewAsCreatorClient.tsx:168`, "N posts" per campaign), and nothing the route already loads gives a per-campaign scheduled count (`recentPosts` is `take: 10`; the scheduled count at `:311` is one user-wide total). 2.7 ms today; section 9. |
| R4 | `GET /api/dashboard/pipeline` (`lib/dashboard/pipeline.ts:63`) | 21 SQL. Each of the 6 per-phase reads selects `campaign { name }` (6 SQL) though line 82 already loads every name. | *(recon)* | **Fix now** |
| R5 | `GET /api/posts` (`app/api/posts/route.ts:1168`) | 17 SQL in 7 stages for a creator with videos. Five reads after the list (`:1381`, `:1425`, `:1440`, `:1448`, `:1454`) depend only on the list and run one after another. An open planner tab polls this every 15 s. | The list query itself: 6.5 ms for the largest user (650 rows), 2.3 ms for a median user. No N+1. | **Fix now** (run the five together) |
| R6 | Dashboard analytics bands (`app/dashboard/CreatorAnalyticsBands.tsx:163`) | Three components each call `useAnalyticsBandsData`, so one dashboard load sends **three identical** `GET /api/dashboard/analytics-bands` requests, 13 SQL each, with two full-history `PlatformPost` reads each. | *(recon)* | **Fixed** (section 8, rank 14). |
| R7 | Session check (`lib/auth.ts:347`, `:374`) | With a stale role stamp, two reads of the same `User` row, one after the other, on every request. | *(recon)*. Confirmed in the code: `jwt` callback only; `middleware.ts` only decodes the cookie and `resolveEffectiveSession` reads nothing without an act-as cookie. | **Fixed** (section 8, rank 15). |
| R8 | Community dashboard (`lib/dashboard/org-dashboard.ts:260-305`) | About 51 SQL. It reads the same all-time `PlatformPost` set for the community's members 6 times. The page then calls `/api/community/dashboard-leaderboard`, which computes the leaderboard again. | *(recon)*. The largest community has 20 members. | **Not worth it** now: the saving is real but the change spans five aggregators that share row shapes; do it when a community passes about 100 members. |
| R9 | Inspiration Trending (`lib/inspiration/trending-feed.ts:193`, `:226`) | 4 to 6 SQL. 300 + 300 full rows (transcripts included) to return 60. | *(recon)* | **Not worth it** in this pass: every reader of the row shape needs checking; 600 rows of about 1.4 KB. |
| R10 | `GET /api/finances` (`app/api/finances/route.ts`) | 9 SQL in 5 stages. `postTarget.findMany` at `:694` has no date window. Three reads could run together. | *(recon)*. Money path. | **Not worth it** in this pass: it is the earnings calculation, and the gain is two round trips. |
| R11 | `/api/community/creators` | About 20 SQL; reads the roster twice and the users three times. | *(recon)* | Not touched: another agent owns this file. Listed in section 9. |
| R12 | MCP connector (`lib/mcp/tokens.ts:103`, `lib/mcp/auth.ts:57`) | 7 to 14 SQL of sign-in work per HTTP request, before any tool: the full `User` row through `include`, the actor session built twice, and one `updateMany` on every request. Paging tools re-run a whole route handler per page. | *(recon)*. The connector is in ADMIN mode and new. | **Not worth it** now: low traffic; it is a sign-in path, so a change needs its own review. |
| R13 | Top videos, latest posts, `aggregateContent` (`lib/community/dashboard/content.ts:288`, `:987`) | Full-history `PlatformPost` reads with `caption` and `mediaUrl` to show 5 or 12 rows. | *(recon)*. Largest user: 5,178 posts, about 80 bytes of caption each. | **Not worth it** now. |

No route in this list runs a query per row (no N+1). The cost is the count of round trips and three
whole-table aggregates (R1, R2, R3).

**Caching.** None of these responses is cached. The only caches are in memory: site settings (30 s,
`lib/site-settings.ts:219`) and the platform average rate (1 h). The data that changes slowly and is
read on every request is the `User` plan row and the campaign pay settings. A shared cache for those
is a correctness risk on plan and pay changes. **Not worth it** at 370 users.

## 5. Workers

| # | Job | Evidence | Verdict |
|---|---|---|---|
| W1 | Publish-recovery sweeps, every 60 s | Finding S1. | **Fix with care** |
| W2 | Overdue and targetless sweeps, every 60 s | Finding S2. About 20 statements a tick; each read 3,462 rows to keep the 15 that have a video. The counts of video-less shells (852 s) need those rows and stay as they are. | **Fix with care** |
| W3 | Email outbox drain, every 60 s (`lib/email/outbox.ts:286`) | `status = 'PENDING' OR (status LIKE 'SENDING%' AND createdAt < ...)`. Plan: `Seq Scan on "EmailOutbox"`, 2,735 buffers, to return 0 rows. 100,937 calls, 37.9 ms mean, 3,825 s. As two reads, the `PENDING` half is an index scan of 5 buffers and the stale-claim half an index range scan. | **Fix now** |
| W4 | Trend freshness watchdog, hourly | Finding S4. | **Fix with care** |
| W5 | Trend ingest, hourly (`lib/inspiration/ingest.ts:440`) | For every video it sees, one `findUnique` and one `UPDATE`, **also when nothing changed**: 844,313 updates for 33,442 real changes of the counts. That is almost every update `TrendVideo` has had (886,293). Each one writes a new row version. | **Fix with care** (skip the write when no value changes) |
| W6 | Daily-target reminders | Finding S6. | **Fix with care** |
| W7 | Clip-retention sweeps | The `UnifiedVideo` `EXISTS` is the storage probe's (`lib/alerts/storage-probe.ts:33`), not the sweep's; finding S3 covers it. The other sweep (`T21`, 324 ms mean, 1,682 calls) reads all 5,737 `Video` rows with an `EXISTS`. | S3 fixed; the rest **Not worth it** (a few calls an hour). |
| W8 | Format clustering, daily | Three raw statements, 62 s a run. One sends about 38,500 embeddings as text (124,457 buffers, 321 MB read from disk per run), which pushes other tables out of the 320 MB cache once a day. | **Not worth it** now: a daily batch; the fix is a new way to read or compute clusters. |
| W9 | Popular-creator sync | `max(viewCount)` and `count(*)` per creator, one creator at a time: 41,351 and 37,848 calls at about 10 ms. Row-by-row upserts of `PublicCreatorVideo` (263,378 calls, 2 ms). | **Not worth it**: background, about 80 rows a creator, already indexed. |
| W10 | View snapshots (`lib/analytics/view-snapshots.ts:74`) | One read and one insert per post per sync: 576,876 and 473,495 calls at 0.3 ms. | **Not worth it**: each is a single-row index operation. |
| W11 | `resolveAlert` | `UPDATE "SystemAlert" ... WHERE fingerprint = ... AND "resolvedAt" IS NULL`: 2.78 million calls, 0.04 ms, almost all change no row. | **Not worth it**: 123 s in 84 days. |
| W12 | Row locks | `SELECT id FROM "User" WHERE id=$1 FOR UPDATE`: 396,170 calls, 2 ms mean, **2.4 s max**. `Campaign`: 414,237 calls. 51 sites take a plain `FOR UPDATE` as a lock-order step *(recon)*. A plain `FOR UPDATE` also blocks inserts of rows that reference that user. | **Not worth it** in this pass: it is the lock protocol for money and publishing; `docs/METHOD.md` applies to every site. Listed in section 9. |
| W13 | Churn on small tables | `DriveWatchFolder` 720,847 updates on 52 rows; `DiscordMemberProvision` 662,357 on 122; `SwelloCreatorMapping` 373,194 on 12. All are heartbeat stamps and all are HOT updates. | **Not worth it.** |
| W14 | Backfill scripts | `scripts/backfill-thumbnail-mirror.ts` and others page with `OFFSET` over a `NOT LIKE` scan: 3.0 s a page. | **Not worth it**: run by hand. |

Long transactions *(recon)*: `lib/discord/identity-lock.ts:29` holds a transaction open (up to 120 s)
across Discord calls, and three Discord paths hold a `User` row lock across a Discord call.
`lib/editor/requests.ts:1207` calls S3 `HeadObject` inside the credit transaction. These are
correctness-sensitive. **Needs its own change**; listed in section 9.

## 6. Storage, Redis and queues *(recon, not measured)*

| # | Finding | Evidence | Verdict |
|---|---|---|---|
| T1 | A new `S3Client` for every presign, HEAD, PUT and GET | `lib/storage.ts:129-131`, 19 call sites | **Not worth it** in this pass: presigning is local CPU; one shared client changes connection reuse on every upload path and wants its own test run. |
| T2 | `GET /api/videos/[id]/stream` downloads the whole object for every request, Range requests included | `app/api/videos/[id]/stream/route.ts:15-60`, `lib/storage.ts:985-997` | **Fixed in #1930** (2026-11-18): the route checks the session and owner, then 302s to a 6 h presigned S3 URL. |
| T3 | `/api/videos/serve` proxies a public CDN URL through the function and ignores `Range` | `app/api/videos/serve/route.ts:62-100` | **Needs its own change**: stream with `Range`, or redirect to the CDN; see section 9. |
| T4 | No `Cache-Control` on any S3 upload | no `CacheControl` in `lib/`, `worker/`, `app/` | **Needs the owner**: the CDN default decides today; see section 9. |
| T5 | Thumbnails for inspiration, posts and avatars share one flat prefix `inspiration/example-videos/` | `lib/inspiration/thumbnail-mirror.ts:301` | **Not worth it**: a key change orphans every stored thumbnail. |
| T6 | BullMQ retention | Every queue sets `removeOnComplete` and `removeOnFail`. Largest: `video-import` keeps 50,000 jobs for 24 h (`lib/queue.ts:1811`); `lib/refresh/account-retry.ts:22` keeps 7 days with no count cap. | **Not worth it.** |
| T7 | Redis keys with no TTL | `handoff-answer-scan:<hash>` (`lib/sheets/handoff-scan-state.ts:22`), one key per sheet tab, on purpose. Everything else expires. | **Not worth it.** |
| T8 | 26 queues built at import, each with its own Redis connection | `lib/queue.ts`; 45 app files import it | **Not worth it** now: a cold-start cost on Vercel, not a database cost. |
| T9 | `inspiration-ask` job carries the retrieval context twice | `lib/inspiration/ask.ts:2829-2830` | **Not worth it**: 300 jobs kept. |

## 7. Connections and the Prisma client

- One `PrismaClient` per process (`lib/prisma.ts`). One extra small client for the Discord identity
  lock (`lib/discord/identity-lock.ts:5`). No client per request. All 44 worker files share the one.
- Pool size is opt-in through `PRISMA_CONNECTION_LIMIT` (`lib/prisma-pool-bound.ts`). The production
  values were not read. At the probe, 12 of 60 backends were in use (10 idle Supavisor sessions).
- The pooler ran `DEALLOCATE ALL` 27.9 million times: the app is in pgbouncer mode, as intended. In
  that mode Postgres plans every statement with its real values, so a new index is used at once.
- No pooling fault was found. **Not worth it** to change.

## 8. What this branch fixes

Ranked by measured production time, then by what a person waits for. "Lane" is
`scripts/perf/data-architecture-bench.ts run` on the lane database at production row counts: the
old statement with the new index dropped, against the new statement with the index. Lane times are
on a warm local disk and are small; the buffers and the plan are the comparison. "Production" is a
read-only `EXPLAIN (ANALYZE, BUFFERS)` of both forms in one session, possible only where the fix
needs no new index.

| Rank | Finding (share of statement time) | Fix | Commit | Before | After |
|---:|---|---|---|---|---|
| 1 | S2 / W2 `ScheduledPost` sweeps (13.1%) | index `ScheduledPost(status, videoId)` | `081111707` | Lane: 99 buffers (with targets), 240 (no targets) | 36, 177 |
| 2 | S4 / W4 freshness watchdog (10.6%) | index `TrendVideoMetric(capturedAt)`; read the newest row, not `max()` | `081111707`, `7d168e6d3` | Lane: corpus 446 buffers; Instagram 1,340; TikTok 1,362. Production: 478 ms and 1,092 ms cold | 3; 6; 1,254 |
| 3 | S1 / W1 `PostTarget` sweeps (9.4%) | index `PostTarget(status)` | `081111707` | Lane: 174 buffers (stuck), 315 (stranded), `Seq Scan` | 2, 146, index scan |
| 4 | W3 email outbox drain (7.3%) | a range on the stale-claim arm, so both arms read the index | `fa0d3a456` | Production: `Seq Scan`, 2,765 buffers, 8.35 ms | `BitmapOr` of two index scans, 52 buffers, 0.17 ms |
| 5 | R1 `/api/accounts` and two siblings (5.4%, 165 ms mean) | `countSyncedPosts`: count only the accounts on the page | `badaf2fbb` | Production, median creator: 5,089 buffers, 31.7 ms. Largest creator: 5,116 buffers | 135 buffers, 5.0 ms. 3,942 buffers |
| 6 | W5 trend ingest updates (2.7%) | no write when no value changes | `4a0975017` | Production snapshot: 435 UPDATEs a tick | about 12 (423 of 435 rows are identical) |
| 7 | S5 Inspiration Videos tab (1,147 ms a page) | indexes `(createdAt DESC, id DESC)` on both tables | `081111707` | Lane: 11,208 buffers (creator videos), 894 (trend videos), `Seq Scan` | 196, 195, index scan |
| 8 | R2 view signals (192 to 1,016 ms mean) | count only the creators asked for | `6fe32ff8e` | Production statement log: 11,098 to 18,085 buffers a call. Lane: 196 | Production, bounded count: 281 buffers, 16.8 ms cold. Lane: 20 |
| 9 | S3 `UnifiedVideo(videoId)` | index | `081111707` | Lane: `Video` delete check 126 buffers; storage-probe sample read 90.0 ms (the bench labels it "clip retention sweep"; the statement is `lib/alerts/storage-probe.ts:33`) | 2 buffers; 8.8 ms |
| 10 | S6 `Notification(type)` | index | `081111707` | Lane: 255 buffers, `Seq Scan` | 4, index scan |
| 11 | R4 pipeline | names from the one campaign read | `93a104a7e` | Lane, real statements for one call: 12 | 10 (one fewer per phase that holds a deal row, up to 6) |
| 12 | R3 dashboard | the unread count is gone | `585eacc6d` | 5 `ScheduledPost` counts a load | 4 |
| 13 | R5 planner list | the five follow-up reads run together | `78ef10f28` | up to 5 stages after the list | 1 stage, same statements |
| 14 | R6 dashboard analytics bands | one request per window, shared by the three cards for 3 s from its start; Retry always new; Refresh forgets it | `4848bab3e`, `15c385dc3` | QA lane, `next dev`, one creator: 3 consumers, 13 SQL each, 3 requests a load by the code | 1 request a load at 1440 and at 390, 1 per range change; every card rendered, own Retry kept |
| 15 | R7 session check | revocation and role re-check from ONE `User` read when the stamp is over 5 minutes old | `8e78a3f0b` | 2 `User` reads a request (`sessionsValidFrom`, then the role fields) | 1 read; revocation still first, every call |

**R6, measured.** The first version shared only an in-flight request. In the QA lane it still sent two
on a warm load: `EngagementCard` mounts with the page and the two `next/dynamic` cards commit about
300 ms later (React throttles a Suspense reveal), after the 44 ms request had settled. A successful
result is now joinable for 3 s from the request's start. A failure is never reused, a Retry never
joins, a load more than 3 s after the start asks again, and the manual Refresh clears it
(`forgetAnalyticsBands`) before it remounts the cards.

**R7, what did not change.** The `update` trigger path still reads the row twice (the revocation
read, then its own full re-read). It runs only on an explicit `useSession().update()`, not per request,
and its re-read throws instead of failing open, so merging it would change error behaviour. Left as is.

**R3, the campaign cards' `_count.scheduledPosts` stays.** The community View-as page renders it
(`app/community/view/[creatorId]/ViewAsCreatorClient.tsx:168`), and the route loads nothing it could be
derived from (`recentPosts` is `take: 10`; the scheduled count at `route.ts:311` is one user-wide
total). Replacing it with a bounded `groupBy` is a new query, not a drop; see section 9.

The statement families that ranks 1 to 10 touch were about 52% of the 52,194 s. The video-less
shell counts inside rank 1 (852 s) are not helped and are left out of that figure. What production
gains is not measured yet: read `pg_stat_statements` again a week after the deploy.

**One case got slower, on purpose.** For a platform with no sample in the last 48 hours (the state the
watchdog alerts on), the freshness read now costs 3,358 buffers against 893: a bounded index read that
finds nothing, then the old scan for the exact time. Today both watched platforms are fresh.

All seven indexes ship in one additive migration,
`prisma/migrations/20261116120000_data_architecture_indexes`. Its twin
`prisma/manual/20261116120000_data_architecture_indexes.sql` builds the same indexes `CONCURRENTLY`
and can run before the merge (`docs/V2-DEPLOY-RUNBOOK.md` section 1). In the lane the manual
file ran in 0.24 s, the migration then applied as a no-op, and `prisma migrate diff` shows none of the
seven as drift. The seven indexes are 4.2 MB in the lane at production row counts.

**The migration's lock order (fixed `02227d7d4`).** `prisma migrate deploy` runs the file as one
transaction, so every table's SHARE lock is held until it commits, not until its own build ends. The
first version locked `PostTarget` and `ScheduledPost` first, so publish writes would have waited
through the whole migration: about 7.6 s with a cold cache on production (scan-and-sort proxy,
2026-11-18; `PublicCreatorVideo` 5.5 s, `TrendVideo` 1.7 s), past the 5 s Prisma transaction a publish
claim runs in. The order is now `PublicCreatorVideo`, `TrendVideo`, `TrendVideoMetric`,
`Notification`, `UnifiedVideo`, `ScheduledPost`, `PostTarget`: the publish tables wait milliseconds, and
the order matches the app's nested creates (`TrendVideo` before `TrendVideoMetric`, `ScheduledPost`
before `PostTarget`), which removes those lock cycles. A test pins it. With this order the manual twin
is optional. Its no-op migration still takes and releases the seven locks in milliseconds, and
`IF NOT EXISTS` skips an INVALID index by name, so the runbook's post-deploy `indisvalid` check is
mandatory.

**Also fixed in review (`b828c1b52`, `f6702fb94`).** The inspiration fan-out stress test's prisma mock
lacked the new `publicCreatorVideo.groupBy`, so 3 of its 3 tests failed (the full suite would have gone
red). The stats route's synced-post count now has a test that fails when the route counts the wrong
ids. Comment fixes in `lib/inspiration/ingest.ts` (the probe script that reads `thumbnailMirroredAt` as
an age) and `lib/inspiration/videos-list.ts` (the window is no longer free now that the order is
indexed).

## 9. Needs the owner, and what is left open

**Needs the owner (money, deletion or product):**

1. **Database size class.** The server has 1 GB of memory for a 1.3 GB database, and cold reads cost
   about 1 ms a block. The next Supabase compute size would hide most cold-read cost. It costs money
   each month. This branch removes the waste first; decide after one week of the new numbers.
2. **Retention.** `PostViewSnapshot` (650,894 rows, 171 MB, 453,301 rows older than 30 days) has no
   retention and grows about 5,600 rows a day. `EmailOutbox` keeps 69 MB of sent HTML forever.
   `PostLog` keeps everything (21,202 rows older than 90 days). Each fix deletes data.
3. **`TrendVideo_embedding_idx`.** 128 MB, 12 scans ever. A drop frees 10% of the database and makes
   embedding writes cheaper. It is what Ask search would use on a larger corpus.
4. **S3 `Cache-Control`** (T4): pick a policy for uploaded media.

**Open engineering work, not done in this branch (each needs its own change and tests):**

- R3 the dashboard campaign cards' `_count.scheduledPosts` (a count over every user's scheduled
  rows; 2.7 ms today). It is rendered (View-as page), so it can only be replaced, by a `groupBy` bounded
  to the user's campaign ids (the `countSyncedPosts` shape). Five test files tell the two campaign reads
  apart by it.
- R7 leftover: a stale cookie still runs the membership read (`loadTeamMembershipClaims`) on every
  request, because a route handler cannot write the refreshed cookie back. One more statement per
  request for a non-BRAND user after 5 minutes. And the `update` trigger's second `User` read.
- `ScheduledPost_status_idx` is now a left prefix of `ScheduledPost_status_videoId_idx`: every
  `ScheduledPost` write maintains one index (22 on the table) with no read it alone serves. A later
  `DROP INDEX CONCURRENTLY "ScheduledPost_status_idx"` is the owner's call (a drop is destructive);
  check `pg_stat_user_indexes` a week after the deploy first.
- `lib/swello/remote-cancellation.ts:684-685` writes `PostTarget` then `ScheduledPost`, the one
  app path in the opposite order to the migration; its lock-cycle window is the `ScheduledPost`
  build (about 12 ms). One migration directory per index would remove it.
- R8 community dashboard repeated reads; R11 `/api/community/creators` (another agent's file).
- R12 MCP sign-in cost; R10 finances stages; R9 and R13 narrower selects.
- T3 `/api/videos/serve`: stream with `Range`, or redirect to the CDN. (T2, the stream route, is fixed by #1930.)
- W12 `FOR UPDATE` to `FOR NO KEY UPDATE` at the 51 lock sites, and the three Discord paths that hold
  a row lock across a network call.
- W8 format clustering read.

**Could not measure:**

- The round-trip time from Vercel to the database. The probes ran from a laptop, so per-page latency
  is given as a count of statements, not as milliseconds.
- The production `PRISMA_CONNECTION_LIMIT` values.
- The statement counts in section 4 against a live request. They come from reading the code.
- `track_io_timing` is off in production, so block-read time is inferred from cold and warm runs.
