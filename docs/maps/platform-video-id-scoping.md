# `platformVideoId` Scoping Audit — post-mortem #7

`platformVideoId` is **NOT** globally unique. Two different videos on
different platforms can share the same numeric id (e.g. an Instagram media id
and a TikTok video id that happen to be the same digit sequence). Every DB
query whose `where` clause filters by `platformVideoId` **MUST** also scope
by `platform` — either:

- directly on the same table (e.g. `TrendVideo.platform`,
  `TrendingFormatExampleVideo.platform`)
- via the parent row through a relation
  (e.g. `PublicCreatorVideo.creator.platform`,
  `PublicCreatorVideo.creatorId` — strictly stricter than platform)

## Audit results

This document tracks every `where: { platformVideoId: ... }` site discovered
in the codebase as of the post-mortem #7 sweep. Each entry records:

- **Status** — `OK` if already platform-scoped, `FIXED` if updated in
  this PR, `N/A` if the query targets the primary key (`id`) and doesn't
  filter by `platformVideoId`.
- **Scope mechanism** — how the platform is bound.

| File | Lines | Table | Status | Scope mechanism |
| ---- | ----- | ----- | ------ | --------------- |
| `lib/popular-creator-sync.ts` | 248-251 | `PublicCreatorVideo` | OK | `creatorId` (strictly stricter than `platform`; each creator has exactly one platform) |
| `lib/scrape/refresh-public-creator.ts` | 71-74 | `PublicCreatorVideo` | OK | `creatorId` (same reasoning) |
| `lib/scrape/refresh-public-creator.ts` | 238-256 | `PublicCreatorVideo` upsert | OK | `creatorId_platformVideoId` compound unique key |
| `lib/inspiration/ingest.ts` | 143-148 | `TrendVideo` | OK | `platform_platformVideoId` compound unique key |
| `lib/inspiration/transcript-cache.ts` | 96-112 | `TrendVideo` (raw SQL) | OK | `WHERE "platform" = $1 AND "platformVideoId" = $2` |
| `lib/inspiration/transcript-cache.ts` | 133-154 | `PublicCreatorVideo` joined to `PublicCreator` (raw SQL) | OK | `JOIN PublicCreator` + `WHERE pc.platform = $1 AND pcv.platformVideoId = $2` |
| `app/api/admin/inspiration/seed-trend-from-creators/route.ts` | 99-107 | `TrendVideo` upsert | OK | `platform_platformVideoId` compound unique key |
| `lib/inspiration/format-discovery.ts` | 506-549 | `TrendingFormatExampleVideo` (member-overlap dedup) | **FIXED** | Added `platform` to source-table selects + (platform, platformVideoId) tuple filter in JS |

## Sites that look like they query `platformVideoId` but don't

These touch the column in `select` or `create`/`update` data (not in a
`where` clause) and are therefore safe regardless of platform scoping:

- `lib/scrape/instagram-inspiration.ts` — scrape pipeline outputs
  `platformVideoId` into `InspirationVideoData[]`. No DB query.
- `lib/scrape/tiktok-inspiration.ts` — same.
- `lib/scrape/looter2-discovery.ts` — same.
- `lib/scrape/fetch-single-video.ts` — same.
- `lib/scrape/hashtag-discovery.ts` — same.
- `worker/example-video.ts` line 130 — `update.platformVideoId` write, not
  a `where` filter.
- `worker/popular-creator-enrich.ts` lines 106, 164 — `select` and field
  read, not a `where` filter.
- `lib/inspiration/format-discovery.ts` line 661, 690 — `select`, not a
  `where` filter.
- `lib/inspiration/trending-formats.ts` lines 193+, 449+ — admin tooling
  that queries by `id` (primary key) or `formatId`, never by
  `platformVideoId` in isolation.

## Verification

Run the audit grep before any future change to scrape / ingest / dedup code:

```bash
grep -rn "platformVideoId" --include="*.ts" lib/ app/api/ worker/ scripts/ \
  | grep -v __tests__ \
  | grep -iE "where:|findUnique|findFirst|findMany|deleteMany|updateMany"
```

Every line returned must either be in this audit table (and marked OK or
FIXED) or use the compound unique key (`platform_platformVideoId` /
`creatorId_platformVideoId`). If you add a new query that filters by
`platformVideoId` alone, either:

1. Add an explicit `platform: <value>` to the `where` clause, OR
2. Scope by a stricter key (`creatorId`, primary-key `id`).

## Why the ESLint rule was not adopted

Originally proposed as the prevention mechanism, codex review (#16) killed
the ESLint rule: TypeScript's narrow typing on the Prisma `where` argument
+ this one-time audit table is sufficient. A future hand-rolled lint rule
would have to walk the AST through aliases, dynamic property keys, and
Prisma's overloaded `findMany` types — too brittle for the marginal value.

If a regression slips in, this audit table is the canonical place to
add the new entry and the fix.
