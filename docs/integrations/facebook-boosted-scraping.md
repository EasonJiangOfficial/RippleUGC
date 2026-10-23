# Boosted Facebook discovery and metrics

Owner-selected provider: [Facebook Scraper3 by krasnoludkolo](https://rapidapi.com/krasnoludkolo/api/facebook-scraper3).

The enrich worker discovers public posts for Facebook Pages or public profiles attached through
`adminAttachPartnerHandle`. It selects only connected `FACEBOOK` / `PARTNER`
accounts on a currently boosted, unarchived campaign. Normal Post for Me accounts
keep their existing sync path. No login, publishing, or messaging call is added.

## Provider evidence (2026-09-07)

The official playground documents:

- `GET /page/page_id?url=<Facebook page URL>` returns a string `page_id`.
- `GET /page/posts?page_id=<id>&cursor=<opaque cursor>` returns `results` and
  `cursor`. Optional `start_date` and `end_date` are `yyyy-mm-dd`.
- Results include `post_id`, `url`, epoch-second `timestamp`, `video_view_count`,
  `reactions_count`, `comments_count`, `reshare_count`, `video_thumbnail` and media.

Three authorized read-only requests with the existing Railway `RAPIDAPI_KEY`
succeeded: the provider's sample Page resolved, and two feed pages returned three
posts each with a changed cursor and no overlapping post IDs. One result was a
reel whose permalink ID differed from `post_id`. The adapter uses the permalink
reel/video ID to match existing sheet writeback rows, and also checks source ID
and permalink. Hidden view counts stay null, never a newly observed zero.

The Page feed and public-profile feed are verified separately. The official
profile playground documents `GET /profile/profile_id?url=<Facebook URL>` and
`GET /profile/posts?profile_id=<id>&cursor=<opaque cursor>`, with optional UTC
`start_date`/`end_date`. Three additional authorized public-sample GETs verified
profile resolution, two cursor pages, matching author identity, reel IDs, and
nullable view counts. Private, deleted, restricted or unavailable posts cannot
be promised as discoverable.

Admins choose **Page** (default) or **Public profile** when attaching a Facebook
partner handle. The choice is explicit; usernames are never guessed. Normal
Post for Me accounts retain their authenticated sync and publishing path. No
new tokenless normal-account connection or publishing capability is created.
Existing accounts with tracked history cannot change resource type through
reattachment. Production account attachment and account-to-database runtime
verification remain separate from the public provider probes.

## Resume and write invariants

`ConnectedAccount.boostedFacebookSyncState` stores the resource ID, explicit resource kind, campaign/handle
identity, opaque cursor, phase, refresh date bound, completion time and revision.
A new selection starts as a v0 marker; the first successful scan writes the v1
checkpoint. Existing v1 checkpoints without a resource kind remain Page scans.
Changing the marker while a request is in flight invalidates its checkpoint CAS.
A first scan has no date limit and no lifetime page cap. Each 15-minute pass is
bounded to 20 feed pages and 30 total requests; an unfinished scan resumes in a
later pass. Only an explicit terminal cursor completes history. Completed scans
refresh every six hours within the campaign's live view-freeze window, using the
shared site fallback. The roster paginates past accounts waiting for their next
refresh, so a new handle beyond the first 100 still gets considered. A bounded pass is not described as a completed history.

The worker fetches outside a transaction, then locks and rechecks the account and
campaign before writing. Detach, owner transfer, rebind, unboost and archive reject a
stale result. Each page's posts, view snapshots and checkpoint share a transaction.
A crash or failed snapshot rolls the page back; another worker's checkpoint wins
through an exact state comparison. JSONB key order does not affect that comparison.

The unique account/post identity prevents duplicate inserts. Existing metrics are
read under a post row lock and cannot decrease. Frozen, excluded, irrelevant and
normal-rail rows are preserved. Pay fields are copied only on creation, using the
shared resolver inside the same transaction. Older discovered posts are born
frozen at the observed count, matching boosted YouTube's existing policy.

429 responses stop the pass, retain its cursor and persist Retry-After in a
provider-wide Redis cooldown. Redis gate failures stop calls. Missing keys,
401/403, timeouts, malformed pages and repeated cursors do not complete a scan.
Requests use fixed HTTPS hosts, reject redirects, and are metered per attempt;
errors never log credentials or provider response bodies.

## Delivery

Apply `20260907140000_boosted_facebook_sync`, regenerate Prisma, then deploy the
worker with the `enrich` role. Its existing `RAPIDAPI_KEY` and Redis configuration
are used; there is no new provider subscription or invented analytics endpoint.
Observe `boosted-facebook` results and the stored cursor/completion state after
an authorized account attachment. Verify post identity, stored counts and view
snapshots against a bounded provider read before calling the integration live.

## Local verification

The provider adapter and worker have focused tests for cursor continuation,
null metrics, repeated cursors, cooldowns and a ready account after 100 waiting
accounts. A separate disposable PostgreSQL database applied all 150 migrations
from empty, then passed six integration tests: eight concurrent retries produce
one post/snapshot/checkpoint; a failed snapshot rolls back and retries; unboosting
or detaching rejects stale writes; ownership transfer rejects stale writes;
existing reel counts do not decrease; a capped pass resumes through completion.
The provider boundary is mocked in these database tests; they do not publish or
read production accounts. Production migration/application health is separate.

### Public-profile verification

Eight disposable PostgreSQL tests include concurrent profile checkpoint claims,
resource-kind changes during fetch, and refusal to write onto normal Post for Me
accounts. Focused provider/admin/worker/UI tests cover profile endpoints,
mandatory matching profile authors, hidden metrics, explicit selection, and
legacy Page compatibility. Desktop/mobile screenshots use the real admin
component with synthetic API fixtures; they do not prove a production attachment.
