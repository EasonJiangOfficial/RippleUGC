# Caching audit — RippleUGC

**Date:** 2026-08-26 · **Base:** `origin/main` @ `2d9a8c5cd` · **Status:** investigation only, nothing implemented.

This is a read-only audit. No code was changed. Every claim below is anchored to a
file and line, a build artifact, or a number read from the production database.

---

## Part 0 — Read this first: how big is the problem, really?

Before the list, the honest size of things. These are **measured**, not guessed —
read from the production Postgres catalog and a real `npm run build` on 2026-08-26.

| Thing | Measured |
|---|---|
| Total users | **198** (193 `CREATOR`, 5 `BRAND`; 172 on PRO/MAX) |
| Creators with a public portfolio slug | **132** |
| Largest org | **55** members |
| `PlatformPost` rows | **26,197** (32 MB) |
| `PublicCreatorVideo` rows | **23,785** (**239 MB** — the biggest table in the DB) |
| `TrendVideo` rows | **6,378** (132 MB) |
| `PostViewSnapshot` rows | **179,282** (46 MB) |
| Biggest single creator's `PlatformPost` rows | **2,758** |
| Popular creators / niches / published formats | **170 / 17 / 47** |
| Routes marked `ƒ Dynamic` in the build | **794** |
| Routes marked `○ Static` in the build | **1** |

**What that means in plain terms.** The user table is tiny. Nothing here is on fire.
You are not about to fall over from load. So this document is **not** "the site is
slow, cache it". It is three separate things, and they matter in this order:

1. **Two caches you already paid for are silently switched off.** `/portfolio/[slug]`
   asks for a 5-minute cache and does not get one. That is a bug, not an optimisation.
2. **A handful of duplicated work per request** — the same query run two, four, five
   times in one page load. Removing a duplicate is free: there is no staleness risk
   at all, because you were already going to use that exact data.
3. **Structural landmines that are harmless at 198 users and painful at 5,000.**
   623 `findMany` calls with no row limit. Seven full scans of the post table in one
   dashboard render. These do not need caching so much as bounding.

One more measured fact that shapes every recommendation: the database connection runs
through **pgbouncer in transaction mode** (`DATABASE_URL=…:6543/postgres?pgbouncer=true`).
That disables prepared statements — the query log shows a `DEALLOCATE ALL` before every
single statement. **Each query costs more round trips here than on a direct connection.**
So "make fewer queries" is worth more in this app than the row counts alone suggest.

---

## Part 1 — The three cache layers, in plain English

You do not need to know Next.js internals to pick between these. The question is only
ever: **who is allowed to see this answer, and how stale may it be?**

### Layer 1 — Request-level memoisation ("ask once per page load")

**What it is.** Inside one single request, if you ask the same question twice, the
second ask reuses the first answer. Nothing is stored between requests. The moment
the response is sent, it is all thrown away.

**In this codebase.** React's `cache()` from `react`, or a plain `Map` passed down
the call chain. There are currently **zero** uses of it (verified: no `cache(` import
from `react` anywhere in `app/` or `lib/`).

**When it applies.** Whenever one request runs the same query more than once. It is
the safest thing in this whole document, because there is **no staleness at all** —
you were already going to use that exact data in that exact request. It is not
really a cache; it is a de-duplicator.

**The catch.** It saves nothing across users, and nothing between page loads.

---

### Layer 2 — A shared cache with a TTL ("everyone reads one copy for N seconds")

**What it is.** The answer is written somewhere everyone can read it, with a
time-to-live. For 60 seconds, everybody gets the stored copy. After that, the next
person to ask pays for a fresh one.

**In this codebase.** Two flavours exist:

- **In-process (what you have today).** `lib/site-settings.ts:30-32` keeps the
  settings row in a module variable for 30 seconds. Eight modules do something like
  this. It works, but each serverless instance and each worker keeps its own copy, so
  a cold start is always a miss and a deploy wipes everything.
- **Redis (what you do not use yet, but already run).** Redis is live in production
  and already reachable from the app — it backs the rate limiter (`lib/rate-limit.ts`),
  cron locks (`lib/cron-lock.ts`), OAuth nonces, 2FA state and the BullMQ queues.
  **A shared cache here needs no new infrastructure.** One copy, shared by every
  serverless instance and the Railway worker.

**When it applies.** Data that is **identical for everybody** and changes slowly. The
inspiration corpus is the textbook case: it is refreshed by a worker once a day, and
every Pro user sees byte-identical bytes.

**The catch — and this is the one that bites.** The cache key must contain everything
that changes the answer. If the answer depends on *who is asking* and the key does not
say who, **you have just served one tenant's data to another.** That is a data leak,
not a performance bug. Every entry in this document states its required key.

---

### Layer 3 — A full route cache ("render the page once, serve the HTML to everyone")

**What it is.** Next.js renders the whole page once, stores the finished HTML, and
serves that to every visitor until it expires. Zero database queries on a hit. This is
what `export const revalidate = 300` asks for.

**In this codebase.** It exists on exactly **one** route, and it works:
`app/api/portfolio/brands/route.ts:12`. The build confirms it —
`○ /api/portfolio/brands  5m  1y`.

**When it applies.** Pages that are the same for every visitor, mostly logged-out
ones. Public portfolios are the natural fit.

**The catch.** It cannot vary per user. And it is fragile: if anything anywhere in
the page — including a shared layout — reads a cookie or a request header, Next.js
gives up on caching the whole route. Which is exactly what has happened here.

---

### Which layer, in one sentence each

| Layer | Use it when | Never use it when |
|---|---|---|
| Request memo | The same query runs twice in one request | (Always safe) |
| Shared TTL | The answer is the same for everybody and changes slowly | The answer depends on who is asking and the key omits them |
| Route cache | The whole page is the same for every logged-out visitor | The page shows anything personal |

---

## Part 2 — The one finding that blocks everything else

**Nothing in this app can be route-cached today. One line is why.**

`app/layout.tsx:74`:

```ts
const nonce = (await headers()).get("x-nonce") ?? undefined;
```

Reading `headers()` in the **root** layout opts every route underneath it out of
static rendering. Since the root layout wraps the entire app, that is all of it.

**Proof, from a real `npm run build`:**

- `794` routes are `ƒ (Dynamic) — server-rendered on demand`. **`1`** is `○ (Static)`.
- `/portfolio/[slug]` declares `export const revalidate = 300`
  (`app/portfolio/[slug]/page.tsx:20`) and the build still lists it as `ƒ`.
- `/terms` and `/privacy` are pure static text — no data fetching, no cookies, no
  session, no `searchParams` (verified by grep). The build lists them as `ƒ` too.
  Nothing in those two files can explain it. The shared root layout can.

The nonce is used for exactly one thing: a `nonce` attribute on the static JSON-LD
`<script>` block at `app/layout.tsx:81`. That block's content never changes.

There is a second, quieter casualty. `lib/marketplace/profile.ts:1503` already calls
`revalidatePath('/portfolio/<slug>')` when a creator saves their profile — correct
cache-invalidation wiring that is **inert today**, because there is nothing cached to
invalidate. Fix the layout and that call starts doing its job for free.

> **This is the highest-leverage item in the document, and it is not itself a cache.**
> It is the switch that lets Tier 1 item 3 exist at all. Any plan that starts with
> "add ISR to the portfolio page" without this will produce no measurable change and
> look like the cache "did not help".

---

## Tier 1 — Do these first

Highest value, lowest risk. Items 1 and 2 carry **no staleness risk whatsoever**.

---

### T1-1 · Free the root layout from `headers()`

**Surface.** `app/layout.tsx:74` — affects all 794 routes.

**What it queries.** Nothing. It reads a request header.

**Read frequency.** Every request to the application, authenticated or not.

**Volatility.** The nonce changes per request by design. The JSON-LD it protects
never changes.

**Right layer.** None — this is an **enabler**, not a cache. It unblocks Layer 3.

**Staleness blast radius.** Zero. No data is being cached here. The only risk is to
the Content-Security-Policy posture, so whatever replaces it must keep the JSON-LD
block executable under `script-src 'strict-dynamic'` — moving the block into a route
that is genuinely dynamic, serving it as an external file, or hashing it instead of
nonce-ing it are all options. **The security property must survive; that is a design
decision, not a caching one.**

**Rough win.** By itself: nothing. It converts "route caching is impossible" into
"route caching is possible", which is what T1-3 needs.

---

### T1-2 · De-duplicate the queries that already run twice in one request

**Surfaces and evidence.**

| Duplicate | Where | Verified |
|---|---|---|
| `getServerSession()` → `prisma.user.findUnique({select:{sessionsValidFrom}})` | `lib/auth.ts:333` | Runs on **every** session validation. `requireSession` is called at 175 sites, `requireBrandSession` at 144, `requireAdmin` at 121. Routes that call both `requireSession()` and `requireProUser()` resolve the session twice — `requireProUser` calls `requireSession` internally (`lib/plan.ts:723`). |
| `buildAccountToCampaign(memberIds, scopeBrandId)` | `lib/community/dashboard/trends.ts:786` **and** `:980` | Byte-identical arguments, same render. Confirmed by reading both call sites. |
| `brandMembership.findMany({brandId, select:{joinedAt}})` | `trends.ts:705` (`buildNewMembers`) **and** `trends.ts:981` | Same rows, same request. |
| `aggregateMemberViewStats(memberIds, undefined, scopeBrandId, …)` → a **full `PlatformPost` scan** | `app/api/community/dashboard/aggregate.ts:139` **and** `lib/community/dashboard/creators-health.ts:157` | Identical `where` on the dashboard path. **Two full post-table scans where one would do.** |
| `user.findMany({id:{in: memberIds}})` | `aggregate.ts:132` and `lib/dashboard/org-dashboard.ts:281` | Same `where`, different `select`. |
| `user.findUnique({id: leader.communityId})` | `lib/community/auth.ts:86` (inside `requireCommunityLeader`) then again at `app/api/community/dashboard/route.ts:63` | Same row, same request. |

**Read frequency.** Every authenticated request pays the session duplicate. Every
brand/community dashboard render pays the other five.

**Volatility.** Irrelevant — this is the same data inside the same request.

**Right layer.** **Layer 1, request-level memoisation.** React `cache()` around
`getServerSession`, `buildAccountToCampaign`, `aggregateMemberViewStats` and the
member-row loaders.

**Staleness blast radius.** **None.** Within one request the second answer is by
definition the same as the first. This is the only item in this document with a
literally zero-risk profile.

⚠️ **One carve-out.** Do **not** memoise the impersonation validators
(`lib/admin/impersonation.ts:102`, `lib/community/impersonation.ts:151`,
`lib/org/preview-role.ts:49`) or the session-revocation read at `lib/auth.ts:333`
**across** requests. Within a single request they are safe to share. Across requests
those DB round trips *are* the revocation mechanism — see "Do NOT cache".

**Rough win.** ~4 queries removed per org-dashboard render, two of them full
`PlatformPost` scans (26,197 rows each today). 1–2 `User` reads removed per
authenticated request across ~175 route handlers.

---

### T1-3 · `/portfolio/[slug]` — the public creator portfolio

**Surface.** `app/portfolio/[slug]/page.tsx` → `lib/marketplace/profile.ts:1064`
(`getPublicCreatorProfile`).

**What it queries — measured, not estimated.** I instrumented Prisma against
production and ran one real `getPublicCreatorProfile()` call:

> **15 `SELECT`s, wrapped in 45 total statements** (the extra 30 are the
> `BEGIN` / `DEALLOCATE ALL` / `COMMIT` triples that pgbouncer transaction mode forces).

Inside that: `loadStatsRows` (`profile.ts:216`) is an **uncapped** `findMany` over
`PlatformPost` for the creator — no `take`, every post they have ever made. Plus
`loadDisplayPosts`, `loadTrendingPosts`, `loadAccounts`, three `loadCampaignAffiliations`
queries, `verifiedShowcaseBrands`, and `buildProfileUrlMap`.

**And the page calls it twice.** `generateMetadata` calls it at line 26 and the page
body calls it again at line 57. There is no `cache()` between them.

> **Measured per page view: 30 `SELECT`s / ~90 statements.** For this repo's largest
> creator (`niki-lagman`, **2,758** `PlatformPost` rows) that is **5,516 post rows
> materialised twice** to render one page.

**Read frequency.** Every anonymous visit. This is the public sales document a creator
sends to brands — it is the one page in the app designed to be shared with strangers.
132 creators have a slug, so 132 distinct cacheable pages exist.

**Volatility.** View counts are written by the daily auto-refresh sync
(`lib/auto-refresh-schedule.ts:23-25` — "exactly one completed run per UTC day"),
plus a small manual per-user refresh quota. I read the live settings row to confirm
this is actually switched on: **`autoRefreshEnabled = true`, `autoRefreshHour = 6`,
`refreshOrchestratorHour = null`** on production today. Profile text and curation
change only when the creator saves. **So: daily, in practice.**

**Right layer.** **Layer 1 + Layer 3, in that order.**

1. Wrap `getPublicCreatorProfile` in React `cache()` — instantly halves the cost, zero
   risk. Do this even if nothing else is done.
2. Restore the route cache. This needs T1-1 **and** one more change: the page calls
   `redirectOwnerFromPortfolioIfOnboardingLocked(slug)` at line 59, which calls
   `getServerSession` (`lib/creator/require-onboarding-nav.ts:54`) and reads cookies.
   That alone would keep the route dynamic even after T1-1. The owner-redirect needs to
   move out of the cached render — client-side, middleware, or a nested dynamic
   boundary.

**Cache key: GLOBAL, keyed on `slug` only.** Verified — `getPublicCreatorProfile`
takes nothing but the slug and reads no session. There is no tenant dimension to
leak. The payload is documented public-safe (`profile.ts:1055-1062`) and contains no
money, tokens or PII beyond the deliberately-public `publicEmail`.

**Staleness blast radius at 60s–5min — be concrete.** The page shows `totalViews`,
`campaignViews`, `engagementRate`, `videoCount`, `followers`. Those are **display
metrics**, not payout figures — but they are computed from `PlatformPost.viewCount`,
which **is** the payout source of truth (`lib/pay-cycle-service.ts:622-626`). So the
concrete risk is: *a creator refreshes their views, opens their own public portfolio,
and sees the old number while their dashboard shows the new one.* Given the source
data only moves once a day, a 5-minute window makes that a rare and short-lived
cosmetic mismatch — and `revalidatePath` already fires on profile save
(`profile.ts:1503`), so edits appear immediately.

**The rule that must hold:** the cached public-portfolio numbers must **never** be
read back by any earnings, pay-cycle or finances surface. Cache the page; do not
promote the cached value into a money path.

**Rough win.** Step 1 alone: **15 SELECTs / 45 statements saved per page view.**
Step 2: all 30 SELECTs gone on a cache hit — a database-free page render.

---

### T1-4 · The inspiration read routes — global data, recomputed per request

**Surfaces.** `app/inspiration/page.tsx` is a 19-line shell; everything comes over
`/api/inspiration/*`.

| Route | Backing function | Cost |
|---|---|---|
| `/api/inspiration/popular-creators` | `lib/inspiration/popular-creators.ts:221` | `publicCreator.findMany` **no `take`** + a filtered `_count` relation + a filtered ordered `videos take:3` relation per row. 170 popular creators today. |
| `/api/inspiration/niches` | `lib/inspiration/niches.ts:110` | `niche.findMany` **no `take`** + `_count.popularCreators` + every published `TrendingFormatNiche` join row — pulled only to compute two `new Set().size` counts in JS (`:124-129`). |
| `/api/inspiration/trending-formats` | `lib/inspiration/trending-formats.ts:298` | `trendingFormat.findMany` **no `take`** + every example video, then three JS filter passes that discard rows the DB could have excluded. |
| `/api/inspiration/format-rankings` | `lib/inspiration/trends.ts:174` | `trendVideo.findMany` **no `take`**, whole 30-day niche window, scored in JS. |
| `/api/inspiration/trending` | `lib/inspiration/trending-feed.ts:157` | Three queries; ~600 rows plus an unbounded `metrics` timeseries per row, to return ≤60 items. |
| `/api/inspiration/videos` | `lib/inspiration/videos-list.ts` | 300-row candidate pool per page of 24. |

**Read frequency.** Every visit to `/inspiration` by every Pro/Max user (172 paid
accounts), and again on every niche-pill click.

**Volatility — this is the crux.** The whole corpus is worker-written on a slow clock:

| Data | Writer | Cadence |
|---|---|---|
| `PublicCreator.isPopular` / `popularNicheId` / `popularRank` | `app/api/admin/inspiration/popular/route.ts:55,117` | **Manual admin click only.** `popular-creators.ts:237-239`: "Under the admin-only model `promotedByAdmin` is the ONLY thing that sets isPopular." |
| `PublicCreatorVideo` view counts | `worker/popular-creator-daily-sync.ts:484` | **Every 24 h** |
| `PublicCreator.maxVideoViews` | `lib/inspiration/auto-popularity-reconcile.ts:132` | **Daily** |
| `TrendVideo` + metrics | `worker/trend-ingest.ts:388` | **Hourly** |
| `TrendingFormat` | `worker/format-discover.ts:269` + admin | **Daily**, ≤5 auto-published per run |
| `Niche` | admin routes only | **Weeks** |

**Right layer.** **Layer 2, shared TTL in Redis.** 5–15 minutes is generous against a
daily writer. Bust it from the admin curation routes
(`app/api/admin/inspiration/**`, `app/api/admin/niches/**`,
`app/api/admin/trending-formats/**`) so an admin's edit shows up at once.

**Cache key: GLOBAL.** Verified — six of these routes have **no user, org or campaign
term in the query at all**. `listNiches()` needs no key. The rest key on their query
params only (`nicheId`, `recencyDays`, `limit`, `cursor`, `type`).

> ⚠️ **The Pro gate is a separate concern and getting it wrong leaks paid content.**
> These routes are `requireProUser()`-gated (`app/api/inspiration/niches/route.ts:10`
> and siblings). Cache the **payload inside the handler, after the gate**. Do **not**
> put a shared `Cache-Control: public, s-maxage=…` on the HTTP response — a CDN that
> does not vary on the session would hand Pro content to free accounts.

> ⚠️ `/api/inspiration/ask` is **per-user** (`TrendAskQuery` rows keyed on `userId`).
> It is not in this group and must not share a key with it.

**Staleness blast radius at 5 minutes.** An admin promotes a creator and does not see
them on the Inspiration page for up to 5 minutes — unless the admin route busts the
key, which it should. A newly ingested trending video appears up to 5 minutes late,
against an hourly ingest clock. **Nothing here touches money.** `PublicCreatorVideo.viewCount`
is a *different column* from `PlatformPost.viewCount`; it feeds ranking only
(`popular-creators.ts:246-250`) and nobody's wallet.

**Rough win.** On a hit, one Redis read replaces an uncapped table scan plus per-row
relation loads. Against the 239 MB `PublicCreatorVideo` table, this is the largest
single volume of data currently re-read per request in the app.

---

### T1-5 · The app shell fetches the same endpoint five times per page load

**Surface.** `components/layout/AppLayout.tsx` + `components/layout/Sidebar.tsx`.

**What it queries.** `GET /api/user/profile` is fetched from **five** independently
mounted places on a normal authenticated page load:

| Caller | Line |
|---|---|
| `AppLayout` | `AppLayout.tsx:192` |
| `Sidebar` | `Sidebar.tsx:434` |
| `JoinDiscordCard` (mounted at `Sidebar.tsx:1356`) | `JoinDiscordCard.tsx:70` |
| `PostingPausedBanner` → `useBannerDismissal` (mounted at `AppLayout.tsx:347,399`) | `lib/hooks/useBannerDismissal.ts:92` |
| `ReconnectAccountsBanner` → `useBannerDismissal` (mounted at `AppLayout.tsx:350,403`) | `lib/hooks/useBannerDismissal.ts:92` |

Each call costs **3 queries**: the session read (`lib/auth.ts:333`), a
`user.findUnique` with three `_count` sub-selects (`app/api/user/profile/route.ts:188-227`),
and `getMarketplaceAbout` → `portfolio.findMany` (`lib/marketplace/public-about.ts:51`).

> **~15 database reads of one user's own row, per page load, for one JSON payload.**

The same shape repeats elsewhere in the shell:

- `/api/community/impersonate/status` and `/api/admin/impersonate/status` are each
  mounted **twice** (`AppLayout.tsx:61,72` and `Sidebar.tsx:491,404`) and each re-fires
  on every `visibilitychange` (`lib/admin/use-admin-impersonation.ts:231-241`).
  They are **not** gated on `status === "authenticated"`, so a logged-out visitor
  still triggers **4 serverless invocations** per public page view. Zero DB queries
  (they 401/403 early) — but four cold-start-able function calls for nothing.
- `/api/notifications/count` polls on a `setInterval` from a globally mounted bell.
- `/api/user/plan` (`Sidebar.tsx:414`, refired on every tab focus) performs a **live
  Stripe `subscriptions.list` API call** on the hot path (`lib/plan.ts:517`).

**Read frequency.** Every authenticated page load and every soft navigation.

**Volatility.** The profile row changes when the user edits their settings — i.e.
rarely, and always by their own action in the same tab.

**Right layer.** **Layer 1 on the server** (React `cache()` on the session read) plus
**client-side de-duplication** — one shared hook or context feeding all five consumers
instead of five independent `useEffect` fetches. This is a fan-in problem, not really
a caching problem; the honest fix is to fetch once and share.

**Cache key: PER-USER, always.** Every one of these is the caller's own row. A shared
key here would show one user another user's name, email and settings.

**Staleness blast radius.** If the five callers share one in-flight fetch, there is
none — they were all going to receive the same bytes anyway. If instead a short
client TTL is added, the risk is a settings toggle appearing not to save for a few
seconds; keep the PATCH responses authoritative and write through.

⚠️ `/api/user/plan` is **money-adjacent** — it drives the Stripe plan sync and the
posting quota. Fixing the *duplication* (call it once, not on every focus) is safe.
Caching its *answer* is not. See "Do NOT cache".

**Rough win.** ~12 of ~15 profile-row reads removed per authenticated page load, plus
4 wasted serverless invocations per anonymous page view.

---

### T1-6 · Near-static reference data on a shared cache

**Surfaces.**

| Data | Reader | Today |
|---|---|---|
| `SiteSettings` (1 row) | `lib/site-settings.ts:191`, 37 importers | 30 s **in-process** cache |
| `ReferralProgramSettings` | `lib/referral/settings.ts:21` | 30 s in-process — **and the miss is an `upsert`, i.e. a WRITE** |
| `PortfolioSettings` | `lib/portfolio/settings.ts:24` | Same upsert-on-miss shape |
| `Niche` (17 rows) | `lib/inspiration/niches.ts:110` | **No cache** |
| `TrendingFormat` (47 published) | `lib/inspiration/trending-formats.ts:296` | **No cache** |
| `PortfolioBrand` | `app/api/portfolio/brands/route.ts` | ✅ **Already correct** — `revalidate = 300`, confirmed `○ Static` in the build |

**Two real defects here, not just missed optimisations:**

1. **`lib/referral/settings.ts:21` turns a read into a write.** Every cache miss issues
   `INSERT … ON CONFLICT DO UPDATE` inside a transaction. `lib/site-settings.ts:1-12`
   documents this exact anti-pattern as having been deliberately removed from the
   settings module ("it made a GET a writer and self-blocked at `connection_limit=1`").
   The referral module still does it, and it is read from a **server layout**
   (`app/(dashboard)/referrals/layout.tsx:16-17`), so it runs on every navigation into
   that segment. `lib/portfolio/settings.ts:24` has the same shape with a smaller blast
   radius.
2. **`PLAN_LIMITS` needs no cache at all.** It is a code constant
   (`lib/plan-features.ts:37-61`), as are `PLAN_FEATURES` and every feature flag
   (`lib/feature-flags.ts`, read from `process.env` at module load). Nothing to do.
   Worth stating so nobody "optimises" it later.

**Read frequency.** `SiteSettings` on most API routes; niches and formats on every
Inspiration page load.

**Volatility.** Weeks for niches. Manual admin edits for settings and formats.

**Right layer.** **Layer 2, Redis, keyed globally.** These are the cleanest global keys
in the repo: `listNiches()` needs no key argument at all.

⚠️ **The `SiteSettings` money carve-out must survive any change.**
`stripeConnectEnabled`, `wiseAutoBatchEnabled`, `wiseAllSendsEnabled`,
`paypalAllSendsEnabled` and `payoutLaunchAllowlist` are **payout kill switches**. Every
money seam already reads them with `{ fresh: true }` to bypass the cache
(`lib/site-settings.ts:217-223, 269-271, 304-306, 324-326` — 34 call sites repo-wide).
Moving the cache to Redis must preserve that bypass exactly, or a brake an operator
pulls takes up to a TTL to engage. The **non-money** fields (`viewFreezeDays`,
`prePostScrollMin`, `maxFreeRefreshes`, `inspirationRefreshHour`, `brandSeatPriceUsd`)
are safely cacheable.

**Staleness blast radius at 60s.** An admin changes a niche name and sees it a minute
later. That is the whole downside.

**Rough win.** Small per call, but it removes a **write** from a read path (the
referral upsert) and turns eight per-process caches into one shared one that survives
deploys and cold starts.

---

## Tier 2 — Worth doing, with caveats

---

### T2-1 · `aggregateTopVideos` reads the entire post history to return 5 rows

**Surface.** `lib/community/dashboard/content.ts:707`, behind `/api/dashboard/top-videos`,
`/api/brand/top-videos` and the community dashboard.

**What it queries.** `platformPost.findMany` with **no `take`** and a fat 12-field
select (including `caption`, `mediaUrl`, `permalinkUrl` — `content.ts:109-122`), then
dedupes and ranks in JavaScript, then `ordered.slice(offset, offset + limit)` at
`content.ts:745` with `limit` defaulting to **5**.

**Read frequency.** Three dashboards, plus every "Show more" click.

**Volatility.** Daily (view counts).

**Right layer.** **Fix the query first, then consider a 60 s per-org TTL.** This is not
primarily a caching problem — it is an unbounded read behind a JS slice. Caching a
full-table scan just moves the cost; bounding it removes it.

**Cache key if cached: per-org** (`memberIds` + `scopeBrandId` + `sort` + `window`).

**Staleness blast radius at 60s.** A newly synced video takes a minute to reach the
top-videos strip. Money-free.

**Rough win.** Today ~26,000 rows are read to return 5. Bounding the query is the win;
caching is secondary.

---

### T2-2 · The org dashboard — cache the metrics half, never the money half

**Surface.** `/api/brand/dashboard` and `/api/community/dashboard`, both via
`lib/dashboard/org-dashboard.ts:193` (`buildOrgDashboard`).

**What it queries.** **~26 Prisma queries per render**, of which **seven are unbounded
`PlatformPost` reads** over the same org member set, differing only in projection and
date bound:

`lib/brand-view-stats.ts:73` · `app/api/community/dashboard/aggregate.ts:357` ·
`lib/community/dashboard/trends.ts:453` · `trends.ts:953` (all-time) · `trends.ts:979` ·
`lib/community/dashboard/creators-health.ts:134` · `lib/community/dashboard/content.ts:249`.

Plus `Promise.all(members.map(resolveDisplayImage))` at `aggregate.ts:193-195` — one
storage-signing round trip **per member**, every load.

**Read frequency.** Every brand/community dashboard visit. Largest org today: 55 members.

**Volatility.** Metrics move once a day. Roster membership moves on a leader action.

**Right layer.** **Layer 1 first (T1-2 removes 4 of the 26 queries for free), then a
60 s Layer 2 TTL over the money-free half only.**

**Cache key: `orgId` + `scope` ("brand" | "community") + `window`.** The `hiddenBlocks`
tail (`app/api/brand/dashboard/route.ts:99-107`) additionally depends on the **viewer's
seat role**, so it must stay outside the org-level entry or be keyed
`(orgId, viewerUserId)`. **Dropping `orgId` from this key shows one brand another
brand's roster.**

**The money/metrics split is drawable, and the codebase already proves it.**
`lib/community/dashboard/trends.ts:1067+` defines `fetchMoneyFreePosts` and the
`MoneyFree*` variants, which select **no pay column at all**. That is the pattern.

| Cacheable (money-free) | Must stay live (money) |
|---|---|
| `totalMembers`, `totalVideos`, `totalViews` + deltas | `hero.totalEarnings` (the "Spent" KPI, `org-dashboard.ts:327-331`) |
| `trends.viewsByPlatform`, `.cadence`, `.engagementRate`, `.newMembers`, `.lifetime` | `hero.deltas.earnings` (`trends.ts:1015-1018`) |
| the whole `creators` bundle (activity, engagement, momentum, avgViews) | `trends.earnings` series (`org-dashboard.ts:378`) |
| `content` (top videos, platform donut, histogram), `timeSeries` | `members[].totalEarnings` (`org-dashboard.ts:318-321`) |
| `leaderboard` view ranks and handles | `campaigns.performance[].earnings`, `campaigns.brands[].earnings` |

**Staleness blast radius at 60s.** A leader adds a creator and the roster count lags a
minute. Acceptable. **A stale accrued-spend figure is not** — that is the number a
human reads before approving a payout, an argument the codebase already makes for the
sibling disclosure at `app/api/dashboard/route.ts:220-224`.

⚠️ **A note on the community lens.** `app/community/dashboard/page.tsx:8` says the
community view is "MONEY-FREE for ported metrics", but `org-dashboard.ts:349-352`
still passes `earningsByMember` into `rankLeaderboard` for community scope, and
`hero.totalEarnings` is still computed. So the community dashboard pays for two
unbounded earnings queries either way. **Establish whether those numbers are rendered
before caching anything here** — if they are not, delete the queries; if they are,
they are money and gate that part of the payload.

**Rough win.** 4 queries free from T1-2 (two of them full scans). A further ~20 on a
TTL hit, if the money split is done first.

---

### T2-3 · The creator dashboard API

**Surface.** `app/api/dashboard/route.ts` — 971 lines, behind the client page
`app/dashboard/page.tsx`, which fires **five** concurrent API calls on mount
(`:571`, `:501`, `:636`, `:253`, plus `CreatorAnalyticsBands.tsx:191`).

**What it queries.** A 13-lane `Promise.all` (`:315-585`) plus a 14th query at `:662`.
Four of the lanes are `scheduledPost.count` with near-identical `where`. Lanes 8 and
12 are **two `campaign.findMany` over the same user** (`:424` and `:540`). Two
`platformPost.findMany` have no `take` (`:500`, `:662`).

**Read frequency.** Every creator dashboard load — the most-visited authenticated page.

**Volatility.** Daily.

**Right layer.** **Layer 1 for the duplicates** (the two campaign reads, the four
scheduled-post counts could be one `groupBy`). A shared TTL is **not** recommended
here without splitting the payload first.

**Cache key if ever cached: `userId` + `scopeOrgId` + `impersonating` + the date
window.** Under View-as, `:227-296` builds a **completely different query shape**.
Omitting the impersonation dimension from the key would serve an impersonated
creator's data to the real user or vice versa.

**Money on this surface — do not cache:**
- `totalEarnings` (`:662-712`, `calcSnapshotDashboardEarnings`)
- `retainerPerCycle` (`:649-656`)
- `hiddenCampaignCount` (`:220-224`) — explicitly documented as a disclosure that
  protects a money number
- `dashboardRefreshCount` / `dashboardRefreshDate` (`:316`) — **quota state with a
  POST writer in the same file.** Cache it and the refresh limit becomes bypassable.

Everything else (post counts, views, likes, comments, per-platform views, unique
videos, campaign cards, recent activity) is metrics.

**Rough win.** 2–5 queries per load from de-duplication alone.

---

### T2-4 · The onboarding nav-lock gate in five server layouts

**Surface.** `lib/creator/require-onboarding-nav.ts:13-46`, called from
`app/dashboard/portfolio/layout.tsx`, `app/finances/layout.tsx`,
`app/inspiration/layout.tsx`, `app/tools/layout.tsx`,
`app/(dashboard)/referrals/layout.tsx`.

**What it queries.** ~8 queries per navigation: `getServerSession`,
`resolveActingUserId`, then `getCreatorOnboardingRoadmap` →
`getPlanStatus` (a `user.findUnique` + `countPostsCreatedToday`) plus a `Promise.all`
of **six counts** (`lib/creator/onboarding-roadmap.ts:21-49`) — including two
`connectedAccount.count` on the same user with different `where`.

**Read frequency.** Every navigation into any of those five segments.

**Volatility.** Onboarding milestones are **monotonic** — they only ever advance, and
only on a real user action (connect an account, create a campaign, publish a post).

**Right layer.** **Layer 2, short per-user TTL (30–60 s)**, or better: collapse the six
counts into one query.

**Cache key: `actingUserId`** — the *post*-impersonation-resolution id, not the session
id. Getting that wrong shows a leader the impersonated creator's onboarding state or
vice versa.

> ⚠️ **`getPlanStatus` is not a pure read.** `lib/plan.ts:836-840` dynamically imports
> and calls `healMisarchivedJoinedCampaigns` — a **write** on the read path. Any cache
> wrapper must either preserve that heal or move it out first. Wrapping it blind will
> silently stop the heal from running.

**Staleness blast radius at 60s.** A creator connects their first account and the nav
stays locked for up to a minute. Mildly annoying, easy to fix by busting the key on
the actions that advance a step. Money-free.

---

### T2-5 · Two real N+1s in the VA roster

**Surface.** `lib/va/leader-overview.ts` → `/api/brand/team/vas/overview` and
`/api/community/team/vas/overview` (the VAs tab of `/brand/team` and `/community/team`).

**What it queries.**
- `:59-77` — `vaMembers.map(async member => getVaSelfPerformance(...))`, and
  `getVaSelfPerformance` (`lib/va/analytics.ts:30-45`) is **2 queries**. So
  **2 × (number of VAs) queries per render**, plus one signed-URL call each.
- `:160-162` — `Promise.all(creators.map(creator => getVaCreatorStats(vaUserId, creator.id)))`
  in `getVaLeaderDetail`: one query set per assigned creator.

**Read frequency.** Every VA-tab load.

**Volatility.** **High.** Warmup task completions change many times per day; the warmup
cron ticks every minute (`worker/index.ts:1843`).

**Right layer.** **Batch the queries — do not cache.** This is the least cacheable
non-money surface in the app; a 30–60 s TTL is the absolute ceiling and buys little.
`lib/editor/leader-overview.ts:49` already shows the right shape: a single
`scheduledPost.groupBy` instead of per-editor queries.

**Money.** None. VA/editor pay is out of scope for these surfaces.

---

### T2-6 · Signed avatar URLs re-signed on every render

**Surface.** `resolveDisplayImage` called inside `.map()` at
`app/api/community/dashboard/aggregate.ts:194`, `app/api/brand/creators/route.ts:230`,
`app/api/va/creators/route.ts:103`, `lib/campaigns/creator-leaderboard/aggregate.ts:175`,
`lib/campaigns/creator-analytics/aggregate.ts:89`.

**What it queries.** Not the database — **one storage-signing round trip per person,
per page load.** `app/api/brand/approval/route.ts:59-64` does the same thing for up to
200 posts in one response.

**Volatility.** The signed URL already carries a **3600 s** expiry
(`lib/resolve-image.ts:12`). It is valid for an hour and is regenerated every few seconds.

**Right layer.** **Layer 2, ~50-minute TTL** keyed on the storage path.

**Cache key: the storage path.** A signed URL grants read access to one object, so
the key must be the object path and nothing else. Do not key it on a user id, and do
not share one user's signed URL under another user's key.

**Staleness blast radius.** An avatar changed within the TTL shows the old picture for
up to 50 minutes. Bust the key on avatar upload.

**Rough win.** N signing calls → 0 on a hit, on every roster and dashboard render.

---

### T2-7 · Worker loops — hoist and batch, no cache needed

Same class of win, different lever. These are not caching opportunities; they are
loops re-reading rows they already have.

| Where | What |
|---|---|
| `worker/index.ts:4431` | Re-runs the **identical** `connectedAccount.findMany` from `:4293` **once per file** inside the per-file loop at `:4328`. One read before the loop with the wider `select` serves both. Runs on the 2-minute drive-watch poll. |
| `worker/index.ts:4331` | `canUploadVideo(folder.userId)` inside the per-file loop → `lib/plan.ts:247` `user.findUnique` + `countPostsCreatedToday`. The folder query at `:3781-3787` already loaded exactly those plan fields. ⚠️ **Hoist the plan row only — the `countPostsCreatedToday` half is a live quota gate and the loop creates posts.** |
| `lib/inspiration/ingest.ts:290` | `loadPopularCreatorKeys()` — a **global, identical, unfiltered** query (`lib/inspiration/trending-creator-filter.ts:83`) re-run once per niche, every hour. ⚠️ `ingest.ts:285-287` documents a deliberate live-popularity contract; any memo must be short or scoped to a single fan-out tick. |
| `lib/inspiration/auto-popularity-reconcile.ts:132` | One `UPDATE` per changed row inside a loop over the full `PublicCreator` table. Group into `updateMany`. |
| `lib/inspiration/ingest.ts:405` | `trendVideo.findUnique` per discovered video (≤40 per niche × N niches, hourly) purely to decide create-vs-update. One `findMany` before the loop collapses it. |
| `worker/format-discover.ts:95,132` | `trendingFormat.findFirst` and `niche.findUnique` per candidate in a ≤20-item loop; `:132` fetches a niche **only to read its name** — and there are 17 niches total. |

**Already correct — leave alone.** `worker/refresh-orchestrator-tick.ts:664,859` hoists
`getSiteSettings` once per tick. `lib/inspiration/popular-creators.ts:328-365` uses a
deliberate `ROW_NUMBER() OVER (PARTITION BY …)` window to avoid a per-creator N+1.
`lib/inspiration/niche-affinity.ts:64-88` already caches niche centroids for 30 minutes —
and it is worth keeping, because a miss `UNION ALL`s **every embedded row in both the
`TrendVideo` and `PublicCreatorVideo` corpora** with no `LIMIT`, serialises each 1536-dimension
vector to text, and parses all of them in JS (`niche-affinity.ts:98-111, 158-173`).

---

## Do NOT cache

Named explicitly so nobody optimises them later.

### Money — never, at any TTL

`lib/pay-cycle-service.ts:622-626` establishes the rule: **`PlatformPost.viewCount` is
the source of truth for paid views.**

| Surface | Evidence |
|---|---|
| **Escrow kill switch** | `lib/escrow/kill-switch.ts:149-152` — the code says "**NO CACHE, deliberately**". A TTL is exactly the delay the feature exists to prevent. |
| **`SiteSettings` payout switches** | `getStripeConnectEnabled`, `getWiseAutoBatchEnabled`, `getWiseAllSendsEnabled`, `getPayPalAllSendsEnabled`, `getPayoutLaunchAllowlist` — every money seam already passes `{ fresh: true }` (`lib/site-settings.ts:217-223, 269-271, 304-306, 324-326`). **That bypass must survive any change to the settings cache.** |
| **Escrow ledger / accounts / reservations / debt** | `prisma/schema.prisma:7250, 7328`; `lib/escrow/{ledger,account,reservation,debt,disburse,treasury}.ts` |
| **Pay cycles, entries, funding, transfers, dispatch** | `schema:4145, 4225, 4573, 4606, 5125`; `lib/pay-cycle-service.ts` |
| **Payments, transactions, invoices, payout info** | `schema:3086, 5033, 6915, 5009` |
| **Creator earnings / CPM / overrides** | `lib/campaign-earnings.ts`, `lib/dashboard-earnings.ts`, `lib/video-earnings.ts`, `lib/pay-cpm.ts`, `schema:4663` |
| **Referral commissions, withdrawals, balance** | `schema:6850, 6876`; `lib/referral/{balance,withdraw}.ts`. *(The referral **settings** row is cacheable — the balance is not.)* |
| **`payment.groupBy` roster totals** | `app/api/brand/creators/route.ts:139` — a real ledger sum of `SENT`/`CONFIRMED` payments, surfaced as `totalPaid` |
| **Brand overview payments / pay cycles** | `lib/brand/overview.ts:215, 261, 300` |
| **Every money cron** | `worker/index.ts`: `stripe-reconciliation:2487` · `escrow-reconcile:2548` · `escrow-deposit-release:2624` · `escrow-disburse:2670` · `escrow-wise-reconcile:2714` · `referral-withdrawal-reconcile:2761` · `stripe-connect-payouts:2794` · `wise-batch-payouts:2874` · `auto-pay-cycles:2926` · `maturity-settlement-sweep:2977` · `payday-view-refresh:3019` |
| **The view-refresh that feeds payday** | `worker/index.ts:3011-3015` says it exists "so payouts close on fresh numbers instead of the last cached sync". Caching here defeats its stated purpose. |
| **`/api/user/plan`** | `lib/plan.ts:517` — a live Stripe `subscriptions.list` call. Cache it and a just-paid user sees the free tier, or a downgraded user keeps their old one. **De-duplicate the calls; do not cache the answer.** |
| **Refresh quota state** | `app/api/dashboard/route.ts:316` `dashboardRefreshCount` / `dashboardRefreshDate` — same file contains the POST writer. Caching makes the limit bypassable. |

**Mixed surfaces — the split, restated.** The accrued-earnings figures on the
dashboards are arithmetic over the *same* daily-refreshed rows the metrics use, so
they are not more *volatile* than the metrics. They are excluded on **correctness
posture**, not volatility: a stale accrued-spend number is what a human reads before
approving a payout. `lib/community/dashboard/trends.ts:1067+` (`fetchMoneyFreePosts`)
already demonstrates the split is mechanically achievable — it selects no pay column
at all. `lib/campaigns/creator-analytics/aggregate.ts:246` is the cleanest example in
the codebase: exactly one money read, isolated and commented as such.

**The rule for tonight's class of bug.** Two surfaces showing the same number must not
be on different cache clocks. If a figure appears on both a cached page and a live
one, either both are live or neither is.

---

### Auth and permissions — never cache across users

| Surface | Why |
|---|---|
| **Session revocation read** | `lib/auth.ts:333` `user.findUnique({select:{sessionsValidFrom}})`. That DB round trip **is** the password-reset revocation mechanism. Caching it lengthens the window in which a reset provably does nothing. Request-scoped memo is fine; a cross-request TTL is not. |
| **Admin impersonation validator** | `lib/admin/impersonation.ts:102-119`. The audit row's `endedAt` is the revoke switch. |
| **Community "view as" validator** | `lib/community/impersonation.ts:151-169` |
| **Preview-role cap** | `lib/org/preview-role.ts:49` |
| **Approval queue** | `app/api/brand/approval` — highly volatile and it gates publishing. |

### Anything whose cache key would need a user or org id

Getting one of these keys wrong is a **cross-tenant data leak**, not a slow page.

**GLOBAL — safe to share one copy across every user:**
`SiteSettings` non-money fields · `ReferralProgramSettings` · `PortfolioSettings` ·
`Niche` (`listNiches`) · `TrendingFormat` (`listPublishedTrendingFormats`) ·
`listPopularCreators(nicheId)` · `getTrendingFeed` · `rankFormatsForNiche` ·
`listInspirationVideos` · `loadPopularCreatorKeys` · niche centroids ·
`getPublicCreatorProfile(slug)` · `PortfolioBrand`.
(`PLAN_LIMITS` and the feature flags are code/env constants — nothing to cache.)

**PER-USER — the key must carry the user id:**
Everything behind `getServerSession` · `EFFECTIVE_PLAN_SELECT` reads ·
`/api/user/profile` · `/api/user/plan` · `/api/notifications/count` ·
`/api/inspiration/ask` · `LessonProgress` · `RoadmapStepProgress` ·
the onboarding roadmap (**keyed on `actingUserId`, not the session id**).

**PER-ORG — the key must carry the org id:**
`buildOrgDashboard` · `BrandTeamMember` membership resolution ·
`MemberStatusDefinition` · `TrackerPhase` · `Roadmap`/`RoadmapWeek`/`RoadmapStep` ·
`Course`/`CourseModule`/`Lesson` · `OrgResource`/`OrgResourceFolder` ·
community leader org row · the VA/editor rosters.

**PER-USER-AND-SCOPE:** the creator dashboard under View-as needs
`userId` + `scopeOrgId` + `impersonating` — `app/api/dashboard/route.ts:227-296`
builds a different query shape when impersonating.

### One HTTP-layer trap worth stating on its own

The inspiration routes serve **globally identical data behind a Pro paywall**
(`requireProUser()`). Caching the payload in Redis after the gate is correct. Putting
`Cache-Control: public, s-maxage=…` on the response is **not** — a shared CDN entry
that does not vary on the session would serve Pro content to free accounts. Cache
inside the handler, never at the edge, for anything gated.

---

## Correction to the brief: the marketplace is dead code

The audit brief named `/marketplace`, `/creators/[slug]` and `lib/marketplace/*` as the
classic public cache win. Checked, and it is not:

- `app/marketplace/page.tsx:12` calls `notFound()`. The entire implementation is
  commented out below it (owner directive 2026-07-17).
- `app/api/marketplace/creators/route.ts` — the handler body is commented out.
- `app/api/marketplace/saved/route.ts` and `/saved/slugs` — same.
- `app/creators/[slug]/page.tsx:13` is a 14-line `permanentRedirect` to
  `/portfolio/[slug]`.
- Therefore `lib/marketplace/directory.ts` — including `getMarketplaceDirectory`, which
  scans up to 2,000 creators and pulls **every matching `PlatformPost` row** with no
  `take`, and calls `getOrCreateMarketplaceSlug` (**a database write**) inside a `for`
  loop at `directory.ts:310` — is **unreachable on production.** No live caller exists.

`lib/marketplace/profile.ts` **is** reachable and is Tier 1 item 3. But
`directory.ts` should be treated as dead code to delete or as a landmine to defuse
before `/marketplace` is ever re-enabled — **not** as a caching target.

Also already correct, no action needed: `app/api/portfolio/live/[publicId]/route.ts:37`
sets `public, max-age=300, s-maxage=600, stale-while-revalidate=600` and serves a
deliberately money-free payload to deployed static portfolio sites. That is the
pattern the rest of the public surface should copy.

---

## What I could not measure

Stated plainly so nothing here reads as measured when it was reasoned.

**Measured — real numbers, taken on 2026-08-26:**
- Every table row count and size in Part 0 — read from the production `pg_class`
  catalog and `COUNT(*)`.
- The 15 SELECTs / 45 statements for one `getPublicCreatorProfile()` — captured from
  Prisma's query log against production.
- The 2,758-post figure for the largest creator — a real `GROUP BY`.
- The 794 dynamic / 1 static route split, and `/portfolio/[slug]` rendering as `ƒ` —
  from a real `npm run build` (exit 0).
- Every query count stated as "N queries in this handler" — counted by reading the
  handler, not sampled at runtime.
- The live `SiteSettings` row (`autoRefreshEnabled = true`, `autoRefreshHour = 6`),
  which is what makes "view counts move once a day" a measured claim rather than an
  assumption about a default.

**NOT measured — no data exists for these, and none of it was estimated:**
- **Traffic.** There is no analytics or request-log access here. "Every page load" and
  "every anonymous visit" describe **code paths**, not observed volume. I do not know
  whether `/portfolio/[slug]` gets 10 views a day or 10,000. **The ranking assumes the
  public portfolio and the dashboards are the busiest surfaces; if the real traffic is
  concentrated somewhere else, the order changes.**
- **Query latency.** There is no APM, no `pg_stat_statements` reading, no slow-query
  log. I never claimed a millisecond figure for a query. The one wall-clock number I
  did capture — 2,811 ms for a `getPublicCreatorProfile()` call — was measured **from a
  laptop over home internet to Supabase in `us-east-1`**, and is dominated by ~60 ms of
  round-trip latency per statement. **From Vercel in the same region it will be
  dramatically lower.** It is quoted nowhere in the recommendations for that reason.
  The *statement count* (45) is portable; the milliseconds are not.
- **Cache hit rates.** Nothing to base a projection on. Every "rough win" above is
  stated as **queries or round trips removed on a hit**, never as a percentage
  improvement or a latency delta.
- **Real production execution plans.** I read the `PlatformPost` indexes
  (`PlatformPost_connectedAccountId_platform_postedAt_idx` and three others) but ran no
  `EXPLAIN ANALYZE`. Some of the unbounded scans flagged above may already be
  index-served and cheaper than they look; some of the JS-side reductions may be worse.
- **Cold-start frequency.** How often a Vercel lambda starts cold determines how much
  the eight per-process caches actually help today. Unknown.
- **Memory pressure.** Whether pulling 2,758 post rows twice per portfolio render
  causes real memory pressure in a Vercel function was not tested.

**The honest summary.** The structural findings — the dead ISR, the duplicated queries,
the unbounded reads, the money/metrics boundaries — are **verified from code, the build
output, and the production schema**, and stand regardless of traffic. The **ranking**
between them is a judgement call about which surfaces are busiest, and that judgement
has no traffic data behind it. If you can get even a week of Vercel request counts per
route, that would re-order Tier 1 and Tier 2 far better than any further code reading.

<!-- ship-agent acceptance smoke: throwaway, delete this branch. -->
