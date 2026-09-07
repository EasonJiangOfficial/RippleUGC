# Boosted Instagram, TikTok and YouTube history

These workers use only active PARTNER handles attached to an unarchived BOOSTED
campaign. Normal Post for Me connections and publishing are unchanged. Account
attachment stays in the existing authorized admin flow; no account is created by
the scraper.

## Sources and read-only proof

Verified 2026-09-07 with existing project authentication, without account writes:

- Instagram Looter2: three public GETs, resolve + two feed pages, all HTTP 200.
  Each page returned 12 posts with a changed cursor. One collaboration post had a
  different primary author; the requested account was present in its explicit
  collaborator list. The parser accepts only the requested author or collaborator.
- TikTok API23: three GETs total. A wrong public sample handle returned 204; the
  corrected official handle resolve and feed returned 200. Feed returned 15 posts,
  `hasMore=true` and a string cursor. A second TikTok page was not fetched: the
  approved request budget was exhausted. The cursor request is covered locally.
- YouTube Data API: three one-unit GETs (`channels`, `playlistItems`, `videos`),
  all 200. Five upload IDs and five detail rows; playlist continuation present.
  No expensive search endpoint is used.

Provider docs/contracts: existing `looter2.ts` verified feed/reels envelopes,
existing TikTok API23 user endpoints plus the above live payload shape, and
[YouTube playlist pagination](https://developers.google.com/youtube/v3/docs/playlistItems/list).
Private raw probe payloads are not committed. No production PARTNER accounts were
attached at the last inventory; real creator-account-to-database verification is
still outstanding. Public, available history is the scope; private/deleted posts
cannot be promised.

## Checkpoint and financial boundaries

`ConnectedAccount.boostedFeedSyncState` stores platform, campaign, handle, provider
identity, opaque continuation, revision and next attempt. Old capped YouTube
`boostedScanCompletedAt` markers do not suppress the new complete repair walk.
The old marker is updated only after a real terminal page. Instagram walks the
profile feed and then the separate reels feed, because reels need not be on the
grid. Exact source IDs and canonical permalink IDs both match existing rows.

Each page is fetched before any database lock. A transaction locks and rechecks
account owner, handle, platform, provider and live campaign. The stored checkpoint
must still equal the one fetched. Posts, initial pay snapshots, metric snapshots
and next cursor commit together. A failed write rolls the page back. Existing
counts are read under a row lock and never lowered; unknown counts remain unknown
and do not stamp a successful view refresh. Frozen, irrelevant, excluded and
normal publishing rows are not refreshed. Pay rates are copied only on creation.
Older newly discovered posts are born frozen at observed lifetime counts, matching
the existing owner ruling; they are not silently excluded from history or earnings.

## Quota and fairness

Each platform tick has a 20-page cap, each account gets at most four pages, and
its provider client has a hard 60-request cap including resolves and hydration.
Existing shared daily bulk budgets remain active. Provider-wide Redis cooldowns
honor 429 Retry-After; no immediate network retry occurs. Redis cooldown failures
refuse calls. Resolvers and request errors count toward the budget too. Account
order uses last update/attempt and stable ID; successful checkpoints and failed
attempts move an account back so later handles get turns. Waiting accounts do not
hide new handles beyond a roster page.

A terminal scan waits six hours; incomplete scans resume on the next tick.
YouTube preserves the existing newest-first page-boundary view-window stop during
refresh. IG/TikTok have no confirmed date filter or strict ordering contract, so
refresh cycles walk their cursors completely while database writes refresh only
in-window posts. This costs more reads than guessing a newest-first cutoff but
avoids silently losing history. The pass and provider daily caps remain the bound.
Long cycles can take several ticks; a bounded pass is never reported as complete.

## Deployment

Apply `20260907151000_boosted_feed_sync`, regenerate Prisma, then deploy enrich
workers. Wire `runBoostedInstagramRefresh`, `runBoostedTikTokRefresh` and the
replacement `runBoostedYouTubeRefresh` to separately locked 15-minute enrich
crons. Parent owns `worker/index.ts`; this branch does not change shared cron
wiring. No production attach, scrape backfill, message or publishing operation
was executed by this implementation.

## Local verification

96 focused tests passed, including provider budgets/cooldowns, explicit terminal
cursors, nullable metrics, author/collaborator identity, old YouTube cap repair,
freeze boundaries, fair account turns, normal-rail separation and token-refresh
fixtures. Six disposable PostgreSQL tests passed with all 151 migrations applied
from empty: eight concurrent retries, snapshot rollback/retry, unboost/detach,
ownership transfer, existing-row count preservation, and cross-tick continuation.
TypeScript passed. Four extra local-only tests mapped the saved public provider
responses (two Instagram pages, TikTok feed, YouTube detail batch); no extra
provider calls were made. Those raw payloads/tests are not committed.
