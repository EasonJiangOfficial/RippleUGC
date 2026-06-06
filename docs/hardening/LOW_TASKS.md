## Daily post-quota gate is check-then-act with no lock — concurrent creates exceed the cap
- FILE: app/api/posts/route.ts
- REPRO: Fire two POST /api/posts concurrently when the user is at limit-1 for the UTC day; both pass canCreatePost and both create rows.
- FIX: Enforce count+create inside one serializable transaction or an advisory lock keyed on `posts-quota:<userId>:<utcDay>`; acceptable to leave given low stakes.

## PATCH target-recreate path drops youtubeCategoryId — worker silently defaults to '24'
- FILE: app/api/posts/[id]/route.ts
- REPRO: PATCH a post with postToAccountIds including a YOUTUBE account + youtubeSettings.categoryId set to something other than 24; the recreated PostTarget has youtubeCategoryId=null and the worker publishes under category 24.
- FIX: In the recreate loop add `...(youtube?.categoryId ? { youtubeCategoryId: youtube.categoryId } : {})` to mirror POST (line 294) and the settings-only branch (line 1022).

## Direct providers ignore idempotencyKey — a retried direct publish double-posts
- FILE: lib/providers/meta-direct.ts
- REPRO: As a REVIEWER, simulate a crash between a successful Instagram/TikTok platform POST and the PUBLISHED DB write, then let the job retry — the direct provider re-posts with no dedup token → duplicate live video.
- FIX: Document/assert direct providers as reviewer-only single-attempt, or thread idempotencyKey through publishToInstagram/publishToTikTok/publishToYouTube as a client idempotency token / pre-publish existence check.

## Stuck-PUBLISHING target with null providerPostId is never recovered
- FILE: worker/index.ts
- REPRO: Hard-kill the worker (OOM/SIGKILL) between the per-target PUBLISHING claim commit and PFM returning the social_post_id; the target keeps providerPostId=null and PUBLISHING forever — recovery cron ignores it and retry-target 409s it.
- FIX: Add a recovery branch: targets PUBLISHING with providerPostId=null older than N minutes → revert to FAILED (nothing was confirmed posted) so the user can retry, or surface for manual review.

## PATCH /api/targets/[id] lets the owner set arbitrary viewCount that inflates displayed revenue
- FILE: app/api/targets/[id]/route.ts
- REPRO: PATCH /api/targets/<own-target-without-synced-metrics> with viewCount=10_000_000; GET /api/posts/[id] then shows inflated revenue from computePayout until the next sync overwrites it.
- FIX: Scope the endpoint to manual-entry targets (reject when a live platformPostId/metrics exist) or document viewCount as advisory and ensure the next sync reconciles it.

## drive-watch folderId is interpolated unsanitized into the Drive list query 'q' string
- FILE: app/api/campaigns/[id]/drive-watch/route.ts; worker/index.ts
- REPRO: createSchema (line 146) and patchSchema (line 246) validate folderId only as a non-empty string — no charset restriction. The worker interpolates it raw: q: `'${folder.folderId}' in parents and trashed = false` (line 2130). A saved folderId containing a quote / Drive query operators breaks out of the parents() predicate. Unlike from-drive-folder which extracts the ID via /\/folders\/([a-zA-Z0-9_-]+)/ (from-drive-folder/route.ts:31), the watch-folder path applies no charset filter.
- FIX: Restrict folderId to /^[a-zA-Z0-9_-]+$/ in createSchema/patchSchema (and the OAuth-set value), matching extractFolderId's charset.

## from-drive-batch trusts client scheduledAt with no past/future bound → instant publish or far-future parked job
- FILE: app/api/videos/from-drive-batch/route.ts
- REPRO: scheduledAt is validated only as an ISO datetime (line 26). delayMs = Math.max(0, scheduledDate.getTime() - Date.now()) (line 325). A past scheduledAt clamps delayMs to 0 → the publish job runs on next pickup and the worker claims it (status SCHEDULED, worker line 474) → publishes immediately, bypassing the user's intended warm-up window. A far-future scheduledAt parks a BullMQ delayed job in Redis indefinitely. The worker's own slot allocator enforces a 5-min buffer (schedule-time.ts:223-224) but the batch route never calls it.
- FIX: Validate scheduledAt server-side: reject times earlier than now + the 5-min publish buffer and beyond a max horizon, mirroring the worker scheduler.

## Three independent Drive-token refresh sites race and can clobber each other's access token
- FILE: worker/index.ts; app/api/drive/folders/route.ts
- REPRO: Three code paths refresh + persist the same DriveWatchFolder token with no shared coordination: the poll's inline refresh (worker:2103, no lock), the 45-min cron (worker:2550 — wrapped in safeWithCronLock('drive-token-refresh') but that lock only serializes the cron against itself), and the drive/folders GET route (drive/folders:48-54, no lock). Near expiry these can fire in the same minute; each does refreshDriveToken then driveWatchFolder.update with the new access token. Whichever lands last wins; an in-flight request holding a superseded token can 401.
- FIX: Centralize behind a single getValidDriveAccessToken(folderId) helper guarded by a Redis lock keyed on folder.id (reuse withCronLock/safeWithCronLock), so all three callers refresh-and-persist atomically.

## from-drive-folder MAX_PAGES=20 cap silently truncates pathologically large folders
- FILE: app/api/videos/from-drive-folder/route.ts
- REPRO: MAX_PAGES=20 (line 23); the loop exits when pages reaches 20 even if pageToken is still set (line 118) with no truncation indicator in the response (line 126 returns { files } only). A folder exceeding 20k files returns a partial list and the UI cannot tell the user it was incomplete.
- FIX: When the loop exits with pageToken still set, include truncated:true (or a warning) in the response so the UI can surface 'list is incomplete'.

## from-drive single-link route has neither a rate limit nor a plan gate
- FILE: app/api/videos/from-drive/route.ts
- REPRO: The handler calls requireSession (line 52) but never checkRateLimit and never canUploadVideo/canCreatePost (confirmed: no rate-limit import or call in the file). It performs an unbounded up-to-500MB server-side download + Supabase upload per request. A user can loop it to drive storage/egress cost. By contrast from-drive-batch rate-limits at 5/hour (from-drive-batch:119) and gates on canCreatePost.
- FIX: Add checkRateLimit (lib/rate-limit.ts exists and is used by the batch route) keyed on the user, and/or a storage/upload gate.

## OAuth callback stores tokens even when no refresh_token is returned, leaving a folder that can never refresh
- FILE: app/api/oauth/google-drive/callback/route.ts
- REPRO: refresh_token is typed optional (line 87); encryptedRefresh = refreshToken ? encrypt(...) : null (line 92). On the create branch (first connect) a missing refresh_token persists driveRefreshToken=null (line 104), after which the worker logs 'Missing Drive tokens — skipping' forever (worker:2088-2090) and the folder silently never polls.
- FIX: If refresh_token is absent on initial connect (create branch), surface an actionable error and force re-consent instead of creating a never-pollable folder.

## DELETE removes the ScheduledPost before its storage object; storage orphaned on partial failure
- FILE: app/api/posts/[id]/route.ts
- REPRO: DELETE runs prisma.scheduledPost.delete first (1229), THEN deleteStorageObject(post.video.storagePath) (1234) and prisma.video.delete (1238), both best-effort (catch + log only, 1235-1237/1238-1240). If the storage delete throws (Supabase down, network), the post row is already gone but the Supabase object (and possibly the Video row) is orphaned with no retry record, leaking storage over time.
- FIX: Delete the storage object first so a failure aborts before the DB delete, or enqueue a reconciliation job recording storagePath when deleteStorageObject fails.

## Cross-campaign row drop is silently swallowed when source and destination share the same phase
- FILE: components/posts/PostPlannerTable.tsx
- REPRO: Dragging a row onto a row in a DIFFERENT campaign but the SAME phase: isCrossCampaign=true (1117) and overPhase===fromPhase, so the handler hits the bare `return` at line 1123 — no PATCH, no toast. The row snaps back to its original slot with zero feedback, reading as a broken drop. No earlier guard in handleDragEnd (1043-1058) emits a toast for this case.
- FIX: Surface a toast explaining DnD does not move posts across campaigns, or visually disable cross-campaign drop targets during drag.

## Upgrade from FREE/trial to paid never re-enables auto-warmup that a prior downgrade disabled
- FILE: lib/plan.ts
- REPRO: A downgrade to FREE sets connectedAccount.autoWarmup=false (lib/plan.ts:377-380 in syncPlanFromStripe, and app/api/pricing/decision/free/route.ts:63-66). On re-subscribe, activatePro (route.ts:158-169) sets plan back to PRO/MAX but never touches autoWarmup, so the feature stays off until manually re-toggled per account.
- FIX: Either document that auto-warmup is opt-in and not auto-restored (acceptable), or restore it explicitly per-account on re-activation, and add a test pinning the intended behavior.

## syncPlanFromStripe optimistic lock can't protect a FREE-with-customerId heal (expectedSubId=null) against a concurrent webhook
- FILE: lib/plan.ts
- REPRO: A FREE user with stripeCustomerId but stripeSubscriptionId=null (dropped checkout webhook) hits GET /api/user/plan; expectedSubId=null and the active-sub write is gated on WHERE stripeSubscriptionId=null. Two concurrent /api/user/plan syncs can both match the null guard and both write; harmless when identical, but if the active sub differs between the two stripe.list calls they can write different plans (last-writer-wins). The WHERE-guard comment claims a lock that, for the null case, does not exclude a duplicate concurrent sync.
- FIX: For the heal path, additionally guard on the columns being written (include plan/version in WHERE or use SELECT ... FOR UPDATE). Add a concurrency test. A syncedAt/version column is the real fix.

## deactivatePro / portal cancellation does not clear trialDecisionMade, so a churned user keeps MAX-level effective access if trial still in future
- FILE: app/api/stripe/webhook/route.ts
- REPRO: effectivePlan (plan.ts:60-63) returns MAX whenever isTrialActive(trialEndsAt). A user who subscribes during their 7-day trial (trialEndsAt still future) then cancels -> deactivatePro sets plan=FREE but leaves trialEndsAt untouched, so effectivePlan returns MAX for the remainder of the original trial window despite cancellation.
- FIX: Likely intended (trial wasn't consumed). If not, on downgrade also expire trialEndsAt, or make effectivePlan ignore the trial once a paid sub existed / trialDecisionMade is true. Document and pin with a test.

## Webhook ledger marks event succeeded even when the handler took a silent no-op early-return (missing portfolioId, session mismatch, unmapped price, portfolio not found)
- FILE: app/api/stripe/webhook/route.ts
- REPRO: handlePortfolioPayment / activatePro return void on several 'cannot act' conditions (no portfolioId 42-45, portfolio not found 64-67, session id mismatch 68-76, unmapped price 142-152). dispatchStripeEvent returns normally, the ledger is marked succeeded=true (460-475), and a redelivery fast-paths to 200 (401-403). A genuinely actionable event that no-op'd due to a transient lookup race (e.g. portfolio row not yet committed) is never retried by Stripe.
- FIX: Distinguish 'handled' from 'deliberately skipped/unactionable'. For potentially transient conditions (portfolio not found, customer not found) throw so retry-on-failure redelivers, or don't mark succeeded. For truly permanent no-ops (unmapped price) succeeded=true is fine.

## deactivatePro on customer.subscription.deleted does not guard that the user's sub matches before downgrading
- FILE: app/api/stripe/webhook/route.ts
- REPRO: deactivatePro nulls plan/sub/price/planExpiresAt via the customer match only, with no check that the user currently believes they are PRO/MAX or that stripeSubscriptionId equals the deleted sub id. A subscription.deleted for an already-FREE user issues a redundant write; combined with the HIGH bug it also masks the multi-sub problem.
- FIX: updateMany WHERE plan IN (PRO,MAX) AND stripeSubscriptionId=<deleted sub id>; if count=0, log and skip — making the downgrade targeted and idempotent.

## Instagram & TikTok callbacks attach campaignId without verifying campaign ownership
- FILE: app/api/oauth/instagram/callback/route.ts
- REPRO: campaignId is parsed from the nonce-signed state (IG line 243-245, TikTok line 81) and written straight into ConnectedAccount.campaignId via upsert (IG lines 280/288, TikTok lines 195/211) with NO prisma.campaign.findFirst ownership check, unlike youtube/callback/route.ts:89-105 which rejects a non-owned campaignId. The campaignId originates from an unchecked ?campaignId query param at OAuth start (app/api/oauth/instagram/route.ts:35, baked into state by lib/providers/meta-direct.ts:52).
- FIX: Mirror the YouTube callback: const owned = await prisma.campaign.findFirst({where:{id:campaignId,userId}}); reject with error=invalid_campaign if campaignId set and !owned; only attach owned.id. Apply in both instagram/callback and tiktok/callback.

## TikTok callback destructures token/profile response with no validation — undefined open_id and expires_in reach the DB
- FILE: app/api/oauth/tiktok/callback/route.ts
- REPRO: Line 115: const { access_token, refresh_token, expires_in, open_id } = tokenRes.data; with zero guards. TikTok returns HTTP 200 with an {error:{...}} body on several failure modes, so axios does not throw. open_id undefined -> upsert where platformUserId: undefined (Prisma error / wrong-row match, lines 176-177); expires_in undefined -> addSeconds(new Date(), undefined) -> Invalid Date written to tokenExpiresAt (lines 193/208), breaking later token-refresh scheduling. Only access_token undefined is incidentally caught (encrypt() throws via requireNonEmptyString at line 168).
- FIX: After the token POST: if tokenRes.data.error or !open_id or typeof access_token!=='string' -> redirect error=tiktok_failed; default expires_in: const exp = Number.isFinite(expires_in) ? expires_in : 24*60*60. Mirror the IG callback's explicit field validation.

## getClientIp collapses all proxy-less requests into one shared 'unknown' rate-limit bucket
- FILE: lib/rate-limit.ts
- REPRO: When x-real-ip is absent getClientIp returns the literal 'unknown' (line 109). register/forgot/reset/verify all key on `<route>:${getClientIp(req)}`, so any path where x-real-ip isn't set funnels every client into one bucket (e.g. rl:register:unknown), where 5 global req/min locks out all such clients.
- FIX: Reject (429) requests with no trusted IP header on these endpoints rather than bucketing them together, or document the hard dependency on the proxy setting x-real-ip.

## Creator pages are not authenticated by middleware (only BRAND users are redirected)
- FILE: middleware.ts
- REPRO: For CREATOR_ROUTE_PREFIXES the isCreatorPage branch (162-171) only redirects when token.role==='BRAND'; there is NO `if (!token) redirect('/login')`. An anonymous request to /dashboard is not redirected by middleware. app/dashboard/layout.tsx has no auth guard (just metadata + passthrough), and app/dashboard/page.tsx is a 'use client' component using useSession() with no status==='unauthenticated' redirect (grep found none). So the page shell renders for anonymous users.
- FIX: In the isCreatorPage branch, add `if (!token) return NextResponse.redirect('/login?callbackUrl=...')` for page requests, mirroring the brand/admin branches.

## Meta signed_request verification has no timestamp/replay protection
- FILE: lib/meta-signed-request.ts
- REPRO: verifyMetaSignedRequest checks HMAC + algorithm only; issued_at/expires are declared in the payload interface (lines 16-17) but never read. A captured valid signed_request for instagram-deauth/instagram-delete can be POSTed repeatedly. deauth (instagram-deauth/route.ts:57-60) zeroes accessToken + marks disconnected for all rows with that platformUserId; delete (instagram-delete/route.ts:72) hard-deletes those rows (cascades).
- FIX: If payload.issued_at/expires are present, reject stale requests (e.g. issued_at older than a few minutes); apply leniently since Meta's data-deletion signed_request may omit them, and log.

## OAuth nonce store is a single per-user slot — concurrent OAuth starts clobber each other
- FILE: lib/oauth-state.ts
- REPRO: nonceKey(userId)=`oauth_nonce:${userId}` and pkceKey(userId)=`oauth_pkce:${userId}` are single-valued per user. storeOAuthNonce/storePkceVerifier (lines 36-39, 48-51) SET the same key, so a second concurrent OAuth start overwrites the first's nonce/verifier; the first callback's verifyOAuthNonce then fails -> invalid_state, silently breaking a legit flow.
- FIX: Key by a per-flow id (include platform or a random flow token echoed in state): `oauth_nonce:${userId}:${flowId}`.

## Google OAuth signIn callback runs unguarded DB ops — any DB blip blocks login with no alert
- FILE: lib/auth.ts
- REPRO: The signIn callback (97-186) runs prisma.user.findUnique / account.create / user.update / user.create with no try/catch. Any thrown DB error propagates out of signIn; NextAuth treats a thrown signIn as access-denied, so a transient DB error during Google login sends the user to an error page despite valid Google creds. No recordAlert/withRouteAlerts wrapper here, unlike the OAuth callbacks.
- FIX: Wrap the Google-linking logic in try/catch; surface a retryable error rather than a hard deny on transient failure, and recordAlert for observability.

## BullMQ lockDuration 20min < default CLI timeout 40min
- FILE: worker/portfolio.ts:1827 vs lib/portfolio/cli-runtime.ts:27
- REPRO: null
- FIX: null

## Per-asset download failures swallowed; site can publish missing images
- FILE: worker/portfolio.ts:1093-1105
- REPRO: null
- FIX: null

## IG looter2 mapper stamps postedAt = now when taken_at is missing, defeating the 30d incremental cutoff for that post
- FILE: lib/scrape/instagram-inspiration.ts:753-759
- REPRO: When an IG payload lacks both taken_at and taken_at_timestamp (or they're 0/garbage), line 754 defaults postedAt = new Date() (now). shouldStopAtPost (incremental-sync.ts:114-127) then computes isOlder = now < cutoff = false and returns false, so the post is always re-upserted even when known and genuinely old, defeating the cutoff for that post. On first ingest the synthetic 'now' is persisted (refresh-public-creator.ts:279 writes postedAt in the create branch; the update branch at 281-288 does NOT overwrite postedAt, so it's a first-ingest-only corruption). The bad value feeds recency/trending ranking — verified postedAt drives viral-velocity recency (viral-velocity.ts:17,191), trendScore/recencyDecay/engagementVelocity (trends.ts:54-82), and the postedAt:{gte:since} window filter (trends.ts:178) — so the old post scores as fresh/viral. This is the safe direction (over-scrape, not data loss).
- FIX: Distinguish 'unknown timestamp' from 'now': default postedAt to null/sentinel and either skip the row or store a clearly-old fallback; never write a synthetic 'now' that feeds recency ranking and the cutoff. shouldStopAtPost already guards NaN (incremental-sync.ts:123) — feed it the real unknown rather than now.

## format-rankings route does not validate nicheId exists; unknown id silently returns empty rankings
- FILE: app/api/inspiration/format-rankings/route.ts:10-24
- REPRO: GET /api/inspiration/format-rankings?nicheId=does-not-exist returns 200 { rankings: [] } rather than 404. The route (10-24) validates nicheId is present (400 if blank, line 15-20) but never asserts it exists; rankFormatsForNiche (trends.ts:165-181) runs prisma.trendVideo.findMany({ where: { nicheId, ... } }) which returns [] for any unknown id. A typo'd/stale nicheId is indistinguishable from 'this niche genuinely has no ranked formats', hiding client bugs and making support harder. No crash, Pro-gated — an integrity/observability gap, not a defect.
- FIX: Optionally assert the niche exists (reuse trending-formats.ts assertNicheIdsExist) and 404 on unknown id, or document that empty = unknown. Not launch-blocking.

## Feedback intake returns an unhandled 500 on a non-parseable timestamp
- FILE: app/api/feedback/route.ts
- REPRO: feedbackSchema validates timestamp as z.string().min(1) only (line 36). A non-date string yields `new Date(timestamp)` = Invalid Date at line 114. occurredAt is a non-null DateTime column (prisma/schema.prisma:1139, confirmed). Prisma 6.x rejects an Invalid Date for a DateTime field with a validation error; the debugRequest.create (lines 98-116) has NO surrounding try/catch (only req.json() at 60-64 is guarded), so the rejection bubbles to Next.js as a 500 instead of a clean 400.
- FIX: Validate the boundary with a Date.parse refine / datetime check, or guard occurredAt with isNaN and return 400 (or fall back to new Date() since feedback is lossy-tolerant).

## Invite-accept email-ownership check fails open when the session email is empty
- FILE: app/api/invites/[token]/accept/route.ts
- REPRO: Line 64 rejects only when `userEmail && userEmail !== inviteEmail`. If session email is falsy the guard short-circuits and a non-matching authenticated non-brand user proceeds to accept the invite, joining the brand and getting the replicated campaign. The session callback (lib/auth.ts:297-321) never re-asserts session.user.email.
- FIX: Fail closed: require a non-empty email that exactly matches; read the email from the DB user by id rather than trusting the session claim.

## Monthly pay-cycle rollover uses local-time constructor and overflows on long months
- FILE: lib/pay-cycle-service.ts
- REPRO: periodEnd for MONTHLY uses `new Date(getFullYear(), getMonth()+1, getDate())` — a LOCAL-time constructor with LOCAL getters — while periodStart is UTC-derived and WEEKLY/BIWEEKLY use date-fns addWeeks (UTC-safe). Verified with TZ=America/New_York: periodStart 2026-01-31T12:00Z → periodEnd 2026-03-03T05:00Z. Two confirmed defects: (1) the boundary is UTC-shifted by the server offset; (2) Jan 31 + 1 month overflows to Mar 3, skipping February entirely (a ~5-week cycle, no Feb boundary).
- FIX: Use Date.UTC with month-length clamping, or date-fns addMonths (handles end-of-month), mirroring the addWeeks already used in this file.

## Overlapping open pay-cycle check is a TOCTOU race; the unique index only catches identical periodStart
- FILE: app/api/brand/pay-cycles/route.ts
- REPRO: The overlap findFirst (line 114) and createPayCycle (line 127) run with no transaction or lock. Two concurrent requests with overlapping-but-different periods both pass the check and both create. The DB constraint is UNIQUE(campaignId, periodStart) only (migration 20260521_pay_cycle_money_safety), so differing periodStart values do not collide — two overlapping OPEN cycles can coexist and a post in the overlap is counted in both on close.
- FIX: Run overlap-check + create inside a Serializable transaction (as the brand invite-create route does), or add a DB range-exclusion constraint.

## Campaign document upload does not guard malformed multipart bodies
- FILE: app/api/brand/campaigns/[id]/documents/route.ts
- REPRO: `const formData = await req.formData()` at line 99 is not wrapped in try/catch. A malformed/truncated multipart body makes formData() throw, producing an unhandled 500 with a stack instead of a 400. Confirmed this is the ONLY formData call site in the API not guarded: logo (route.ts:52-54), user/avatar (28-29), videos/[id]/thumb (57-75), instagram-delete (30-34), instagram-deauth all wrap formData() in try/catch.
- FIX: Wrap formData() in try/catch and return 400 'Invalid form data' on failure.

## Leaderboard and performance export count posts from creators removed from the program
- FILE: app/api/brand/leaderboard/route.ts
- REPRO: leaderboard (line 32-42) and export performance (export/route.ts:96-103) query scheduledPost by campaignId + status PUBLISHED grouped by userId with NO membership filter. Creator brand-program posts live on the brand's central campaign (per-creator GET queries scheduledPost where campaignId = getOrCreateBrandCampaign(brandId).id). DELETE creator (creators/[id]/route.ts:351-353) only nulls brandId on the creator's OWN campaigns and deletes the membership — it does NOT remove their posts from the brand central campaign. So removed creators still appear in rankings/CSV. The creators route (creators/route.ts:59,75) already scopes to `userId: { in: creatorIds }` from current BrandMembership, proving the intended member-scoping.
- FIX: Filter both queries to current brand-member creator ids (the creators route already builds them).

## Heartbeat-staleness alert filed under the wrong source label (cron/alert-cleanup)
- FILE: lib/alerts/heartbeat-staleness.ts
- REPRO: checkHeartbeatStaleness records every stale-worker CRITICAL with source: ALERT_SOURCES.CRON_ALERT_CLEANUP (= 'cron/alert-cleanup', registry.ts:44) — a copy-paste; the alert is about a dead worker, not cleanup. Admins filtering the System Health tab by source='cron/alert-cleanup' see unrelated dead-worker alerts; dead-worker alerts don't appear under a sensible heartbeat source. Dedup is still fine (fingerprint includes entityType/entityId='ServiceHeartbeat'/serviceName, lines 56-57).
- FIX: Use ALERT_SOURCES.INTERNAL_ALERTS (registry.ts:63, ='internal/alerts') or add a HEARTBEAT_MONITOR source.

## sendPaymentFailedEmail skips the producer-side suppression check
- FILE: lib/notifications.ts
- REPRO: Unlike sendTokenExpiryEmail (:174), sendTrialExpiryEmail (:229), sendPostSuccessEmail (:416), sendFailureEmail (:553), sendWarmupReminderEmail (:490), sendPaymentFailedEmail never calls isSuppressed(to) before enqueueEmail. Reachable: app/api/stripe/webhook/route.ts:308 calls sendPaymentFailedEmail(user.email, invoice.id) on invoice.payment_failed, passing user.email verbatim. A bounced/complained user still gets a payment-failed row enqueued; only the outbox drain's suppression check (defeated for mixed-case users by bug 1) backstops it.
- FIX: Add `if (await isSuppressed(to)) return;` at the top of sendPaymentFailedEmail for parity / defense-in-depth.

## inspiration-refresh cron gates on LOCAL hour while auto-refresh-views gates on UTC hour — same admin setting interpreted in two timezones
- FILE: worker/index.ts
- REPRO: Set TZ to a non-UTC zone on the worker and observe inspiration-refresh fires at a different wall-clock hour than auto-refresh-views for the same admin-configured hour.
- FIX: Change line 1848 to getUTCHours() for parity, and/or set TZ=UTC explicitly in the worker deploy env to make all date math deterministic.

## Drive-watch repeatable registration removes ALL repeatables on every replica boot with no lock — deploy-time flap / transient zero-poll window
- FILE: worker/index.ts
- REPRO: Boot two main replicas concurrently (or overlap a rolling deploy) and observe the repeatable poll job is removed-and-re-added, with a transient window of no scheduled poll.
- FIX: Wrap in withCronLock (or designate one replica) and remove only the specific stale 'drive-watch-poll' key rather than all repeatable jobs on the queue.

## Token-expiry-alert cron has no disconnect/provider filter — emails users about disconnected or provider-managed accounts daily
- FILE: worker/index.ts
- REPRO: Soft-disconnect an account with a past tokenExpiresAt; the daily 09:00 cron still includes it and emails the owner a reconnect nudge.
- FIX: Add disconnectedAt: null to the where clause and exclude providers whose tokens are not user-reconnectable.

## finances GET attaches scheduledPostId with an O(earnings*targets*posts) scan
- FILE: app/api/finances/route.ts
- REPRO: For each earning, for each target, code does allPosts.find (463-465) matching p.platformPostId===target.platformPostId && p.connectedAccount.platform===target.platform. This is O(earnings * targets-per-earning * allPosts). On accounts with thousands of synced PlatformPosts (allPosts), this nested scan runs on every /api/finances page load. The data needed is already in allPosts and the targetToScheduledPost map (453-458) keyed by connectedAccountId:platformPostId.
- FIX: Build a single map keyed by connectedAccountId:platformPostId (or platform:platformPostId) from allPosts once, and resolve scheduledPostId by direct map lookup instead of the nested allPosts.find scan.

## gamification POST has no body-parse guard, returning 500 on malformed body
- FILE: app/api/gamification/route.ts
- REPRO: POST does `const body = await req.json()` (line 26) with no try/catch. An empty or malformed JSON body throws inside req.json(), producing an uncaught 500 with a stack rather than a clean 400. Every other route in this subsystem wraps req.json in try/catch returning 400 (brand-payout-info/route.ts:130-135). Confirmed: no try/catch around line 26.
- FIX: Wrap req.json() in try/catch returning 400 on parse failure, matching the other routes.

## creator brand-payout-info POST does not validate the brand accepts the chosen method
- FILE: app/api/creator/brand-payout-info/route.ts
- REPRO: The GET-by-brandId route (creator/brand-payout-info/[brandId]/route.ts:48-55) computes acceptedMethods from the brand's CONNECTED PaymentIntegration rows and returns defaultMethod. But POST (route.ts:126-176) only checks BrandMembership (148-157); it never checks whether the brand has a CONNECTED integration for the chosen method before upserting (162-174). A creator can save method=WISE for a brand that only connected PAYPAL; the payout route then 400s at pay-time (wise/route.ts:85-90 / paypal/route.ts:77-82 'Creator's preferred payout method is X, not Y'), stranding the payout with no creator-side signal.
- FIX: In POST, look up the brand's CONNECTED PaymentIntegration providers and reject (or warn) when method is not accepted, mirroring the [brandId] GET route's acceptedMethods logic.

## autoCreatePayCycles MONTHLY uses local-time Date constructor + day-overflow — wrong period boundaries (but function has NO production caller)
- FILE: lib/pay-cycle-service.ts
- REPRO: For MONTHLY it builds periodEnd via new Date(periodStart.getFullYear(), getMonth()+1, getDate()) — the local-time Date constructor, not UTC. On a non-UTC server the month boundary shifts by the TZ offset vs the UTC publishedAt comparison (gte/lt) in calculatePayCycleEntries. Day-overflow also bites: periodStart Jan 31 -> new Date(y,1,31) rolls forward to early March, silently lengthening the 'monthly' cycle and shifting every subsequent periodStart (which feeds @@unique(campaignId,periodStart)).
- FIX: Use Date.UTC / date-fns addMonths with an end-of-month clamp so pay-cycle boundaries are UTC and match the UTC publishedAt comparisons.

## trackPublishedPost find-then-upsert is racy — concurrent feed-sync create can throw P2002 on the hot publish path
- FILE: lib/sync/track-published-post.ts
- REPRO: trackPublishedPost does findUnique(existing) at line 83 to decide snapshot backfill, then upsert at 104. If a feed sync inserts the same (connectedAccountId, platformPostId) row between the findUnique and the upsert's create branch, the upsert create can hit P2002 and throw.
- FIX: Collapse to a single upsert without the pre-read: compute snapshotFields unconditionally and only set them in the update branch when the existing snapshot is null (e.g. raw ON CONFLICT ... DO UPDATE ... WHERE paymentPerVideoSnapshot IS NULL).

## Email-preference toggle reads stale `profile` (non-functional setState) — concurrent toggles can clobber each other
- FILE: app/settings/page.tsx
- REPRO: Verified. handleToggleEmailPref (151-180): line 159 `const prev = profile[key]`, line 160 `setProfile({ ...profile, [key]: next })` — non-functional, closes over `profile`. setSavingPref(key) disables ONLY the same row: the three toggles use `disabled={savingPref === '<their own key>'}` (lines 480, 502, 524), so a user can flip 'Post failure' while 'Post success' is mid-PATCH. The second handler captures the pre-first-toggle `profile` snapshot and its setProfile overwrites the first toggle's optimistic change. Rollback paths at 171 and 176 correctly use functional updates (`setProfile((p) => ...)`), but the optimistic apply at 160 does not.
- FIX: Use a functional update for the optimistic apply: `setProfile((p) => p ? { ...p, [key]: next } : p)` — same pattern the rollbacks already use.

## dashboard views-by-campaign fetch has no res.ok check — silent stale chart on 500
- FILE: app/dashboard/page.tsx
- REPRO: Verified at lines 369-374: `fetch('/api/dashboard/views-by-campaign?range=...').then(res=>res.json()).then(setCampaignViewData).catch(console.error)`. No res.ok check. On a 500 returning an HTML/error body, res.json() throws → caught by console.error → setCampaignViewData never runs → the campaign-views chart silently shows stale/empty data with no user-facing signal. Inconsistent with sibling fetches in the same area which check res.ok (e.g. the video-detail fetch at finances/.../page.tsx:98 throws on !res.ok).
- FIX: Add `if (!res.ok) throw ...` (or `res.ok ? res.json() : Promise.reject(res.status)`) and surface a small inline 'couldn't load chart' state instead of swallowing.

## Video finance detail renders money from untrusted URL query params; malformed base/bonus → '$NaN'
- FILE: app/finances/video/[campaignId]/[videoId]/page.tsx
- REPRO: Partially as reported. basePay/bonus/totalEarned come from `parseFloat(searchParams.get('base'|'bonus'|'total') ?? '0')` (lines 90-92). fmtMoney (42-44) does `$${n.toFixed(2)}` → fmtMoney(NaN) = '$NaN'. IMPORTANT CORRECTION: the reporter's exact example `?total=abc → $NaN` is REFUTED — the entire earnings block is gated by `{totalEarned > 0 && (...)}` at line 231, and `NaN > 0` is false, so when `total` is malformed the block (including totalEarned's fmtMoney at line 252) does not render at all. HOWEVER the bug IS reachable: with a valid positive `total` but a malformed `base` or `bonus` (e.g. `?total=5&base=abc`), basePay=NaN renders '$NaN' via fmtMoney at line 240 (and bonus at 244). Values are also user-spoofable for display, decoupled from server-computed payment.
- FIX: Validate with Number.isFinite and clamp NaN→0; better, render money from the authoritative /api/campaigns/[id]/videos/[videoId] response (already fetched at line 96) rather than trusting query params.

## Finances 'select all' can exceed MAX_BULK_SELECTION when prior out-of-view selections exist, making every bulk action fail (narrow race)
- FILE: app/finances/page.tsx
- REPRO: Verified. Master checkbox onChange (lines 873-880): `const cap = visibleIds.slice(0, MAX_BULK_SELECTION)` then `setSelectedIds((prev) => selectAll(prev, cap))`. selectAll (lib/finances/selection.ts) is `const next = new Set(current); for (id of visibleIds) next.add(id); return next` — it ADDS cap to prev without capping the merged size (preserves out-of-view selections by design). MAX_BULK_SELECTION=200 (line 70). If prev already holds ids not in the current 200-cap, the merged set can exceed 200, and runBulkAction (line 353) then rejects the whole batch with 'Can only update 200 posts at a time'. Largely mitigated by the prune effect (471-488) that drops hidden ids when visibleIdSet changes, so prev is usually a subset of visible — but a select-all in the render window immediately after a filter change (before the prune useEffect commits) can still overflow.
- FIX: Cap the merged result, not just the slice: e.g. `setSelectedIds(prev => { const merged = selectAll(prev, cap); return merged.size > MAX_BULK_SELECTION ? new Set([...merged].slice(0, MAX_BULK_SELECTION)) : merged; })`.

## Dead duplicate planner component with unguarded optimistic-vs-poll race (not bundled; trap/maintenance risk)
- FILE: components/posts/PostPlanner.tsx
- REPRO: Verified dead: no source file imports components/posts/PostPlanner.tsx (`rg "import.*from .*posts/PostPlanner"` → exit 1; the only PostPlanner references are doc comments in lib/hooks/usePlannerDraft.ts, an e2e comment, a test that re-implements pure logic without importing the component, and an unrelated local DemoPostPlanner() in components/landing/InteractiveDemo.tsx). No dynamic import. The race itself is real in the dead code: deleteRejectedPost (389-405) does optimistic `setPosts(filter)` then DELETE with NO pendingDeleteRef guard, while a 15s poll (444-450) calls fetchData() which overwrites posts — if the poll resolves between the optimistic remove and DELETE completion, the deleted row reappears. The live PostPlannerTable guards this via pendingDeleteRef.
- FIX: Delete components/posts/PostPlanner.tsx (no dynamic import found). If retained, port PostPlannerTable's pendingDeleteRef reconciliation.

