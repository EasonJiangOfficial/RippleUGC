### from-drive-batch has no download-integrity check — Google's large-file virus-scan HTML interstitial becomes a Video+ScheduledPost+publish job
- file: app/api/videos/from-drive-batch/route.ts
- repro: Batch-import a Drive file >~100MB via the public uc?export=download URL. Google returns 200 + an HTML 'can't scan for viruses' page (non-empty, usually <500MB). downloadFromDrive (line 93-113) checks only buffer.length===0 and >MAX_SIZE — no head-byte check. The HTML page is uploaded to Supabase (line 252), a Video row with driveFileId is created (line 258), a ScheduledPost + PostTargets + publish job + reminder are created (line 276-333), and the plan cap is consumed (incrementPostUsage is a no-op but canCreatePost was already passed). It only fails later at publish with a cryptic ffprobe/moov error.
- fix: Call assertCompleteVideoDownload (already imported/used in from-drive/route.ts line 114) on the batch buffer before uploadBuffer, passing expectedBytes from Content-Length. Best fix is to switch both public routes to the authenticated Drive API alt=media endpoint the worker uses (worker/index.ts:2278-2281), which the worker already guards with assertCompleteVideoDownload (line 2292).

### Drive dedup query is global (no userId/folder scope) — one user's import permanently blocks every other user from importing the same Drive file
- file: worker/index.ts
- repro: prisma.video.findMany({ where: { driveFileId: { in: driveFileIds } } }) has NO userId filter (confirmed line 2169). importedSet is built from ALL Video rows across ALL users. If user A and user B both watch a shared folder containing fileX (or a file is copied/shared between folders), once A imports fileX, B's poll sees it in importedSet and silently skips it forever — B never gets the video, no error surfaces. driveFileId is only @@index, not @unique (prisma/schema.prisma:331), so cross-user collisions are stored fine; the dedup read is what leaks.
- fix: Scope the dedup to the folder's user: where: { driveFileId: { in: driveFileIds }, userId: folder.userId }. driveFileId is a per-user import marker, not a global one.

### PostTarget re-create on PATCH is not transactional; mid-loop failure strands the post with partial targets
- file: app/api/posts/[id]/route.ts
- repro: With postToAccountIds set, the route runs prisma.postTarget.deleteMany (934) then a sequential for-loop of prisma.postTarget.create (937-966) with NO prisma.$transaction and no compensating logic. The preceding scheduledPost.update (808) has already committed the new scheduledAt/status/videoId. If a create throws mid-loop — reachable when postToAccountIds contains a duplicate accountId (the @@unique([scheduledPostId, connectedAccountId]) at schema.prisma:502 raises P2002 on the second create) or a DB hiccup — the deleteMany is already committed and the post is left with a PARTIAL target set. canEnqueue (1058-1063) gates only on count>0, so a partial set still enqueues a publish job that posts to FEWER accounts than the user intended (silent target loss). A full wipe (0 targets) won't enqueue but leaves a SCHEDULED post with no targets.
- fix: Wrap the deleteMany + target creation in a single prisma.$transaction (prefer createMany for the inserts) so replacement is all-or-nothing; ensure the BullMQ enqueue runs only after the transaction commits.

### customer.subscription.deleted/updated downgrades by customer only — a still-active second subscription gets wiped
- file: app/api/stripe/webhook/route.ts
- repro: User has sub_A (PRO) -> a second checkout (or pricing/decision/pro route) creates sub_B (MAX) and activatePro sets stripeSubscriptionId=sub_B. Later sub_A is canceled -> customer.subscription.deleted{customer} arrives. deactivatePro resolves the user by stripeCustomerId alone (findMany WHERE stripeCustomerId) and sets plan=FREE, stripeSubscriptionId=null even though sub_B is the live paying sub. Same hazard in customer.subscription.updated when an OLD sub transitions to canceled/unpaid (line 272-273 passes only subscription.customer).
- fix: Thread the event's subscription.id into deactivatePro and only downgrade when it equals the user's current stripeSubscriptionId (updateMany WHERE id=userId AND stripeSubscriptionId=event.subscription.id). On 0 rows, log and skip as a stale/other sub.

### Daily generation cap double-counted per retry, leaked on failure/cache-hit
- file: lib/portfolio/rate-limit.ts:109-121 + worker/portfolio.ts:983
- repro: null
- fix: null

### Real USD 50 payment ignored if a second checkout session was created
- file: app/api/stripe/webhook/route.ts:68-76
- repro: null
- fix: null

### Trial 24h-reminder email re-sent every hour up to 24h
- file: worker/portfolio.ts:1879-1910 + lib/portfolio/lifecycle.ts:72-81
- repro: null
- fix: null

### TikTok scraper emits empty platformVideoId rows that corrupt the shared (creatorId, platformVideoId) upsert
- file: lib/scrape/tiktok-inspiration.ts:150,404,408 + lib/scrape/refresh-public-creator.ts:259-291
- repro: Both TikTok mappers produce empty ids when source fields are missing: scrapeViaYtDlp at line 150 uses String(item.id ?? '') and mapTikTokItem at line 404 uses String(item.id ?? item.video?.id ?? ''). Neither guards empty ids, and scrapeTikTokInspiration (line 60) does not filter them. The TIKTOK branch in refreshPublicCreator (refresh-public-creator.ts:220-222) calls scrapeTikTokInspiration directly with NO post-filter, and the upsert loop at 259-291 upserts every video with no !video.platformVideoId guard. PublicCreatorVideo.platformVideoId is a non-nullable String (prisma/schema.prisma:709) and the unique constraint is @@unique([creatorId, platformVideoId]) (line 749), so '' is a legal value and every empty-id item collides on (creatorId, '') — N videos collapse into one garbage row whose postUrl is whichever item was last (https://www.tiktok.com/@user/video/undefined or /video/). No read-path filter excludes empty platformVideoId, so the broken row surfaces in /api/inspiration/videos and campaign inspiration lists. The IG looter2 mapper explicitly guards this exact case at instagram-inspiration.ts:746-747 (if (!platformVideoId) continue) — the TikTok path does not.
- fix: In refreshPublicCreator's upsert loop (refresh-public-creator.ts:259) skip any video where !video.platformVideoId before upserting, mirroring the IG guard at instagram-inspiration.ts:747. Ideally also filter at the mapTikTokItem / yt-dlp mapper source so empty-id items never enter the array. Consider a one-time cleanup of any existing '' rows.

### Pay-cycle bonus tier table is non-deterministic when bonus tiers change mid-cycle
- file: lib/pay-cycle-service.ts
- repro: In the per-creator group loop, bonusTiers/bonusMode (lines 249-250) are last-write-wins over Map `groups`, whose iteration order = insertion order = the unordered scheduledPost.findMany at line 58 (no orderBy, confirmed). The single bonus computation (267-274) then runs on totalViews using whichever group iterated last. viewBonusesSnapshot IS taken per-post at sync CREATE time from the campaign's then-current rate (lib/sync/campaign-pay-snapshot.ts:69-77), so two videos in one cycle carry DIFFERENT snapshots whenever a brand edits bonus tiers mid-cycle. Two recomputes of identical data can pick different last groups and pay different totalPay.
- fix: Pick the bonus table deterministically (e.g. chronologically-latest group by best-row postedAt) instead of last-write-wins; stopgap: add `orderBy: { createdAt: 'asc' }` to scheduledPost.findMany.

### Email suppression silently bypassed for mixed-case stored emails (one-sided normalization)
- file: lib/email/outbox.ts
- repro: Register via app/api/auth/register/route.ts with 'Foo@Bar.com'. registerSchema uses z.string().email() (route.ts:11) which does NOT lowercase; prisma.user.create stores email verbatim (route.ts:64). Schema is `email String @unique` plain text (prisma/schema.prisma:34), no citext. A Resend email.bounced webhook for that address: extractRecipient lowercases to 'foo@bar.com' (route.ts:98-104), handleBounce calls user.updateMany({where:{email:'foo@bar.com'}}) → 0 rows matched → emailDeliveryStatus never flips. Later, isSuppressed and processOutboxRow both findUnique({where:{email:'foo@bar.com'}}) → null → not suppressed → outbox keeps emailing the bouncing address.
- fix: Normalize User.email at every write boundary (register route, lib/auth.ts Google create + credentials lookup) to email.trim().toLowerCase(), backfill existing rows, OR move column to citext / LOWER(email) unique index with mode:'insensitive' lookups.

### Pre-post warmup wait loop never observes completion — always burns the full 6-minute timeout, delaying every warmup-enabled publish
- file: worker/index.ts
- repro: Schedule a warmup-enabled post; observe the publish processor blocks ~6 min in the wait loop regardless of when the warmup worker finishes session B.
- fix: Pass the publish-created session id in the warmup job payload and have warmup.ts update that row instead of creating session B (or poll on (connectedAccountId, scheduledPostId, sessionType) rather than a pre-created id). Same fix collapses the duplicate-session bug below.

### Boot-time stale-session cleanup force-fails in-flight sessions owned by another Railway service/replica
- file: worker/index.ts
- repro: Seed a RUNNING EngagementSession (simulating one in-flight on the warmup service), restart a main-role worker, observe the session flips to FAILED with error 'Worker restarted — session was stale'.
- fix: Scope the sweep by ownership (workerId/lease column) or only fail sessions whose updatedAt is older than the max session runtime; never touch sessions newer than a few minutes.

### closePayCycle pays videos the creator explicitly excluded (excludeFromEarnings ignored)
- file: lib/pay-cycle-service.ts
- repro: Creator sets excludeFromEarnings=true on a PlatformPost. /api/finances/route.ts shows totalEarned=0 for it (lines 309, 331, 337, 401, 407). closePayCycle -> calculatePayCycleEntries selects PUBLISHED/PARTIALLY_PUBLISHED ScheduledPosts in window and pulls PlatformPost snapshot rows; the select at lines 109-122 never requests excludeFromEarnings, and the per-target loop (lines 188-203) plus per-group loop (241-263) never check it. The excluded video gets base pay and its bestViews count toward totalViews, which can cross a bonus tier. Confirmed: rg shows excludeFromEarnings is referenced 0 times in lib/pay-cycle-service.ts and the field exists at schema.prisma:633.
- fix: Add excludeFromEarnings to the PlatformPost select (lines 109-122). In the per-group loop, when the video group's best/only row is excluded, skip it entirely (no base pay, no override, exclude its views from totalViews) to mirror finances semantics.

### Brand payments page defaults viewBonusMode to 'ADD' but schema/live default is 'REPLACE' — silently inflates creator pay on fetch failure
- file: app/brand/payments/page.tsx
- repro: Full chain verified. (1) Schema default is REPLACE: prisma/schema.prisma:209 `viewBonusMode String @default("REPLACE")`. (2) New brand campaigns omit the field: lib/brand-campaign.ts prisma.campaign.create data block sets userId/brandId/name/description/color/inviteCode only — no viewBonusMode, so DB applies REPLACE. (3) Page state initializes viewBonusMode:'ADD' (line 225). (4) fetchPaymentSettings throws on !res.ok (line 276) → catch at 285 only toasts; finally at 287-288 sets settingsLoading=false. (5) The settings form renders on `{!settingsLoading && (...)}` at line 594, so it renders even after a failed load, with state still 'ADD'. (6) savePaymentSettings ALWAYS includes `viewBonusMode: paymentSettings.viewBonusMode` in the PATCH body (line 349) — no dirty/changed guard. (7) Route persists it unconditionally when present: app/api/brand/campaign/route.ts:144-145 `if (data.viewBonusMode !== undefined) updateData.viewBonusMode = data.viewBonusMode`. (8) It propagates to every creator-side copy: route.ts:193-208 BRAND_CONTROLLED_KEYS includes 'viewBonusMode' and propagateData is written to all creator rows. Net: a brand who loads the page during a GET /api/brand/campaign blip, then saves any unrelated field, flips the campaign REPLACE→ADD for all creators = real overpayment.
- fix: Change defaults at line 225 and 282 from 'ADD' to 'REPLACE' to match the DB default. Better: gate the form on a loaded-success flag (don't render an editable form seeded with a guessed default when the load failed; show error+retry instead), and only send viewBonusMode in the PATCH if the user actually changed it (add a dirty check) — the route persists+propagates it unconditionally when present.

