Worktree confirmed at f007167. The data is comprehensive and adversarially verified. Let me synthesize the prioritized engineering report directly.

# RippleUGC Pre-Launch Hardening Report

## 1. EXECUTIVE SUMMARY

Overall risk for a ~20-user launch is **MEDIUM-HIGH, gated by a small set of must-fix items**. There is **one live CRITICAL** — the warmup browser-bot kill-switch has a hole (the legacy `/api/accounts/[id]/engagement` route runs real Chromium likes/follows/comments ungated, the single highest ban-risk surface). The remaining blockers are **money-correctness** (a paying user can be dropped to FREE when a second subscription cancels; pay-cycle pays videos the creator-facing page reports as $0; brand payments page silently flips bonus mode to overpay) and **silent data-loss / deliverability** (cross-user Drive dedup permanently blocks the second importer; mixed-case email defeats the entire bounce/suppression loop). None require holding the launch if the ~12 batched fixes below land first; most HIGH items are narrow-window or behind transactional/idempotency guards that prevent the worst outcome (e.g., the partial-unique Payment index blocks actual double-pay).

---

## 2. CRITICAL / HIGH BUGS (ranked, grouped by subsystem)

### Warmup / browser-bot kill switch
**[C1] CRITICAL — Legacy engagement route runs the bot ungated (kill-switch hole)**
- `app/api/accounts/[id]/engagement/route.ts:52-119` (POST) → `worker/index.ts:1371` (engagementWorker) → `lib/engagement/instagram-bot.ts:106` / `tiktok-bot.ts:130`
- Repro: with `WARMUP_FEATURE_ENABLED=false`, any authed creator POSTs `/api/accounts/{ownId}/engagement {sessionType:'manual'}`; enqueues to `engagement-session`, the unconditionally-built worker decrypts cookies and launches Chromium doing real likes/follows/comments. No flag check on this path; middleware doesn't cover `/api/accounts`.
- Fix: return 403 at top of POST when `!WARMUP_FEATURE_ENABLED`; also early-return in the `engagementWorker` body.
- Batch: **B1 (kill-switch closure)**

### Google Drive import
**[H1] HIGH — Drive dedup query is global (no userId scope) → permanent silent data loss for the second user**
- `worker/index.ts:2168-2173`
- Repro: `prisma.video.findMany({ where: { driveFileId: { in: driveFileIds } } })` has no `userId` filter; once user A imports fileX, user B's poll sees it in `importedSet` and skips it forever — B never gets the video, no error.
- Fix: scope to `userId: folder.userId`. `driveFileId` is a per-user import marker.
- Batch: **B3 (Drive dedup scoping)**

**[H2] HIGH — from-drive-batch has no download-integrity check → Google's large-file HTML interstitial becomes a real scheduled post**
- `app/api/videos/from-drive-batch/route.ts:93-113` (downloadFromDrive), 244 (call site)
- Repro: batch-import a Drive file >~100MB via public `uc?export=download`; Google returns 200 + HTML "can't scan for viruses" page; `downloadFromDrive` checks only empty/oversize, so the HTML is uploaded, a Video + ScheduledPost + targets + publish job are created and the daily cap is consumed; fails later at publish with a cryptic ffprobe error. (Single-link `from-drive` is already fixed — calls `assertCompleteVideoDownload`; batch was never given the guard.)
- Fix: call `assertCompleteVideoDownload` on the batch buffer before `uploadBuffer` (interim); long-term switch both public routes to the authenticated Drive API `alt=media` path the worker uses.
- Batch: **B4 (Drive integrity)**

### Posts scheduling / Post-Planner
**[H3] HIGH — PATCH target re-create is not transactional; mid-loop failure strands the post with partial targets**
- `app/api/posts/[id]/route.ts:934-966`
- Repro: with `postToAccountIds` set, route runs `deleteMany` then a sequential `create` loop with no `$transaction`. A duplicate `accountId` hits the `@@unique([scheduledPostId, connectedAccountId])` → P2002 mid-loop; `deleteMany` already committed → post left with a partial target set; `canEnqueue` gates only on `count>0`, so it enqueues a publish to **fewer accounts than intended** (silent target loss), or a 0-target SCHEDULED post.
- Fix: wrap `deleteMany` + creates in one `$transaction` (use `createMany`); enqueue only after commit.
- Batch: **B6 (planner PATCH atomicity)**

### Stripe billing
**[H4] HIGH — `customer.subscription.deleted/updated` downgrades by customer only — a still-active second subscription gets wiped to FREE**
- `app/api/stripe/webhook/route.ts:172-206` (deactivatePro), 264-290
- Repro: user has sub_A (PRO); a second checkout creates sub_B (MAX), `activatePro` sets `stripeSubscriptionId=sub_B`. sub_A later cancels → `deactivatePro` resolves by `stripeCustomerId` alone and sets `plan=FREE`, even though sub_B is the live paying sub.
- Fix: thread `subscription.id` into `deactivatePro`; only downgrade via `updateMany WHERE id=userId AND stripeSubscriptionId=event.subscription.id`; on 0 rows, log/skip. (Subsumes LOW deactivatePro-guard finding.)
- Batch: **B5 (Stripe webhook correctness)** — needs owner sign-off

### Auth / email deliverability
**[H5] HIGH — Email suppression silently bypassed for mixed-case stored emails (one-sided normalization)**
- `lib/email/outbox.ts:265-270`; `lib/notifications.ts:54-67`; `app/api/resend/webhook/route.ts:199-235`
- Repro: register `Foo@Bar.com` (stored verbatim, `email String @unique`, not citext). Resend bounce webhook lowercases to `foo@bar.com` → `updateMany({where:{email:'foo@bar.com'}})` matches 0 rows → status never flips. `isSuppressed`/`processOutboxRow` then `findUnique` on the lowercased key → null → not suppressed → keeps emailing the bouncing address. Full suppression/bounce/complaint loop is a no-op for any mixed-case registrant. Existing tests mock Prisma and mask it.
- Fix: normalize `User.email` to `trim().toLowerCase()` at every write boundary (register, Google create, credentials lookup) + backfill, OR move column to citext.
- Batch: **B8 (email normalization)** — needs owner sign-off (migration + dedup)

### Worker topology
**[H6] HIGH — Pre-post warmup wait loop never observes completion — burns the full 6-min timeout on every warmup-enabled publish**
- `worker/index.ts:409-443` (publish) vs `worker/warmup.ts:227` (warmup)
- Repro: publish worker creates EngagementSession A (`worker/index.ts:409`), enqueues a warmup job whose `WarmupJobData` carries **no sessionId**; the warmup worker creates its **own** session B and updates only B. Session A is never transitioned; the wait loop polls A's status, never breaks, runs the full `6*60*1000`. Processor runs inline, holding a publish slot (concurrency 5) for 6 minutes.
- Fix: pass the publish-created session id in the warmup payload; warmup worker updates that row instead of creating B. Same fix collapses [H7].
- Batch: **B2 (warmup session unification)** — needs owner sign-off

**[H7] MEDIUM (paired with H6) — Per-user daily warmup cap double-counted (effective cap ~halved)**
- `worker/index.ts:404+409` vs `worker/warmup.ts:227`
- Repro: each warmup produces two `EngagementSession` rows (A pre-post + B), both counted by `canQueueWarmupForUser`; a user with `warmupsPerDay=N` hits the cap at ~N/2.
- Fix: eliminate the duplicate session row (same as H6).
- Batch: **B2**

**[H8] HIGH — Boot-time stale-session cleanup force-fails in-flight sessions owned by another service/replica**
- `worker/index.ts:2689-2701`
- Repro: the boot IIFE `updateMany({where:{status:{in:['RUNNING','PENDING']}},data:{status:'FAILED'}})` is not replica/time-scoped and not cron-locked. Any restart/rolling-deploy of a main-role service flips every RUNNING/PENDING EngagementSession DB-wide to FAILED — including session B actively executing on the separate prepost-warmup service.
- Fix: scope by ownership (`workerId`/lease column) or only fail sessions whose `updatedAt` is older than max runtime; never touch sessions newer than a few minutes.
- Batch: **B2** — schema column may be needed; owner sign-off

### Inspiration scraping
**[H9] HIGH — TikTok scraper emits empty `platformVideoId` rows that corrupt the shared `(creatorId, platformVideoId)` upsert**
- `lib/scrape/tiktok-inspiration.ts:150,404,408` + `lib/scrape/refresh-public-creator.ts:259-291`
- Repro: both TikTok mappers default `platformVideoId` to `''` on missing source ids; refresh upsert loop has no empty-id guard. `''` is a legal non-null value; the `@@unique([creatorId, platformVideoId])` collapses all empty-id items into one garbage `(creatorId,'')` row whose `postUrl` is whichever item iterated last. Surfaces in `/api/inspiration/videos`. The IG mapper already guards this (`instagram-inspiration.ts:746-747`); TikTok does not.
- Fix: skip `!video.platformVideoId` in the refresh upsert loop (mirror IG guard); also filter at the mapper source; one-time cleanup of existing `''` rows.
- Batch: **B7 (inspiration data integrity)**

### Pay-cycle / payouts (money)
**[H10] HIGH — `closePayCycle` pays videos the creator explicitly excluded (`excludeFromEarnings` ignored)**
- `lib/pay-cycle-service.ts:100-122` (select), 180-263 (loop)
- Repro: creator sets `excludeFromEarnings=true`; `/api/finances` shows `$0` for it; `closePayCycle` never selects or checks the flag, so the excluded video gets base pay and its views count toward `totalViews` (can cross a bonus tier). Verified: `excludeFromEarnings` referenced 0× in the file.
- Fix: add `excludeFromEarnings` to the select; in the per-group loop skip excluded videos entirely (no base, no override, exclude views). Subsumes the override+exclude MEDIUM.
- Batch: **B10 (pay-cycle correctness)** — changes real money owed; owner sign-off + audit of open cycles

**[H11] HIGH — Daily generation cap (Portfolio) double-counted per retry, leaked on failure/cache-hit**
- `lib/portfolio/rate-limit.ts:109-121` + `worker/portfolio.ts:983`
- Repro: no attempt/cache guard; `zadd`-on-allowed never `zrem`s on failure; `attempts:2` → one job can consume two slots and never release on failure/cache-hit.
- Fix: per-job idempotent `reserveDailyGenerationSlot`; release on failure.
- Batch: **B9 (portfolio lifecycle)**

**[H12] HIGH — Real $50 portfolio payment ignored if a second checkout session was created**
- `app/api/stripe/webhook/route.ts:68-76`
- Repro: `checkout`/`keep` overwrite the stored `stripeCheckoutSessionId`; a payment on the superseded session fails the id match → `markPaid` skipped; no reconciliation cron → real money lost.
- Fix: relax the stored-session-id gate / reconcile by customer+amount; add a reconciliation path.
- Batch: **B5 / B9** — live payment path; owner sign-off

**[H13] HIGH — Trial 24h-reminder email re-sent every hour up to 24h (Portfolio)**
- `worker/portfolio.ts:1879-1910` + `lib/portfolio/lifecycle.ts:72-81`
- Repro: hourly cron, predicate true the whole window, no `reminderSentAt` column, no de-dup → up to 24 identical reminder emails.
- Fix: add `Portfolio.reminderSentAt` migration; gate the send.
- Batch: **B9** — additive migration; deploy before worker

### Frontend resilience (money)
**[H14] HIGH — Brand payments page defaults `viewBonusMode` to 'ADD' but schema default is 'REPLACE' — silently inflates creator pay on fetch failure**
- `app/brand/payments/page.tsx:225, 282, 349`
- Repro: schema default REPLACE (`prisma/schema.prisma:209`); page state inits `'ADD'`; `fetchPaymentSettings` failure still renders the form (gated only on `!settingsLoading`) with state `'ADD'`; `savePaymentSettings` always sends `viewBonusMode` (no dirty guard); route persists+propagates it to **all creator copies** (`BRAND_CONTROLLED_KEYS`). A brand who loads during a GET blip then saves any field flips the campaign REPLACE→ADD for all creators = overpayment.
- Fix: change defaults (225/282) to 'REPLACE'; gate the form on load-success; only send `viewBonusMode` if user-changed.
- Batch: **B11 (frontend money safety)** — owner sign-off + audit existing campaigns

---

## 3. MEDIUM / LOW BUGS (compact table)

| ID | Sev | Title | File:line | 1-line fix |
|----|-----|-------|-----------|-----------|
| M1 | MED | Reschedule/cancel/delete never remove queued job (wrong jobId) | `posts/[id]/route.ts:1067,1202` | `getJob(post.publishJobId)` not `getJob(\`post-${id}\`)` |
| M2 | MED | Worker precondition throws on retry of finalized post → exhausted failures + false alerts | `worker/index.ts:347` | terminal-state early-return before 347; wrap post-post warmup block 1101-1134 in try/catch |
| M3 | MED | Stalled re-delivery of finished publish job → PreconditionError, ERROR alert, 3× retry | `worker/index.ts:340-348` | short-circuit terminal states before 347 (same as M2) |
| M4 | MED | Drive-watch import non-transactional → orphaned SCHEDULED post (null publishJobId), no recovery cron | `worker/index.ts:2342-2476` | `$transaction` post+targets+publishJobId; sweeper for unqueued SCHEDULED |
| M5 | MED | driveFileId no unique + no poll lock → stalled-cycle double-import | `schema.prisma:331`; `worker/index.ts:1965-2004,2168-2315` | `@@unique([userId,driveFileId])` + catch P2002, or folder lock |
| M6 | MED | Plan cap (UTC) vs scheduler cap (folder-tz) day boundary mismatch | `worker/index.ts:2199`; `plan.ts:69-90` | make `canCreatePost` tz-aware or align on UTC |
| M7 | MED | Within-phase DnD reorder unprotected from 15s poll → snap-back | `PostPlannerTable.tsx:1203-1225` | `pendingSortOrderRef` + bump fetchSeq unconditionally |
| M8 | MED | No DB unique on sortOrder → non-deterministic order on ties | `schema.prisma:455` | id tiebreak in `groupPosts` + GET orderBy (no migration) |
| M9 | MED | Placeholder draft uses 09:00 **UTC** literal vs 09:00-LOCAL contract (UTC-9 and west) | `PostPlannerTable.tsx:1316,1577` | build local ISO (mirror `handleNewInBrand`) |
| M10 | MED | Rebalance interactive tx can exceed 5s default holding row locks | `rebalance-sort-order/route.ts:114-165` | `{timeout,maxWait}` + single bulk UPDATE |
| M11 | MED | `customer.subscription.created` has retry policy but no handler | `webhook/route.ts:213-313` vs `event-policy.ts:30` | add handler or drop from policy |
| M12 | MED | In-place upgrade not idempotency-guarded, writes plan before Stripe confirms | `checkout/route.ts:119-160` | Stripe idempotency key on `subscriptions.update` |
| M13 | MED | verificationCode/Expiry shared between email-verify and password-reset | `forgot-password`, `verify-email`, `reset-password` | dedicated reset columns or type-prefix token |
| M14 | MED | Login rate-limit failClosed + email-only key → Redis-outage auth blackout + targeted lockout | `lib/auth.ts:71-76` | failOpen login check; key on IP+email |
| M15 | MED | No email normalization → duplicate accounts + split rate-limit buckets | `register`, `auth.ts`, `forgot-password` | normalize at boundaries (pairs with H5) |
| M16 | MED | `register()` overwrites unverified account creds; doesn't reset role/plan | `register/route.ts:44-80` | gate overwrite behind verification; set role/plan on re-register |
| M17 | MED | IDOR: `scheduledPostId` not ownership-checked on engagement session create | `engagement/session/route.ts:104`; `accounts/[id]/engagement:95` | `scheduledPost.findFirst {id,userId}` or strip |
| M18 | MED | warmup worker consumes jobs while shelved (no kill-switch in consumer) | `worker/warmup.ts:153,165` | early-return when `!WARMUP_FEATURE_ENABLED` |
| M19 | MED | Warmup bundle: non-atomic cap, cancellation race, tmp leak, stat undercount | `worker/index.ts:101`; `warmup-bot.ts:238`; `warmup.ts:294`; `sessions/route.ts:38` | tx cap; abortable cancel checks; `finally` unlink; numeric count column |
| M20 | MED | `GET /api/inspiration/ask?before=garbage` → unhandled 500 | `inspiration/ask/route.ts:60` | NaN guard → 400 (mirror `videos-list.ts:109`) |
| M21 | MED | Same creator scraped concurrently → duplicate paid RapidAPI calls + racing status | `refresh-public-creator.ts:51-329`; `worker/scrape.ts:79` | stable per-creator jobId or SETNX lock |
| M22 | MED | MANAGER can trigger payouts but can't view/PATCH payments (asymmetric authz) | `payout/paypal/route.ts:37`; `payments/[id]/route.ts:38` | unify on `requireBrandOwner` / `requireBrandSession` |
| M23 | MED | `closePayCycle` not atomic across entries → partial-paid OPEN cycle | `pay-cycle-service.ts:349-437` | `$transaction` wrap loop+status flip |
| M24 | MED | Pay-cycle bonus tier table = last-iterated group (non-deterministic) | `pay-cycle-service.ts:236-274` | pick latest-`postedAt` group; `orderBy` on findMany |
| M25 | MED | REPLACE bonus compares single bonus vs SUM of base pay (multi-video) | `pay-cycle-service.ts:276-285` | per-video REPLACE math matching finances |
| M26 | MED | Wise/PayPal: Payment flipped SENT before provider confirms → orphaned SENT (Wise unrecoverable) | `wise/route.ts:115-222`; `paypal/route.ts:106-213` | persist idempotency key pre-call + reconcile job |
| M27 | MED | Wise CONFIRMED can overwrite FAILED (terminal policy gap) | `wise-webhook.ts:338-349` | add `'FAILED'` to `notIn` guard |
| M28 | MED | `GET /api/notifications?limit=abc` → NaN take/skip → 500 | `notifications/route.ts:10-11` | `Number.isFinite` clamp |
| M29 | MED | Resend webhook claims replay-protection but never checks svix-timestamp | `resend/webhook/route.ts:55-146` | reject if `|now-ts|>300s` |
| M30 | MED | Outbox drain no atomic PENDING claim → double-send on stalled re-delivery (SES unguarded) | `outbox.ts:173-208` | `FOR UPDATE SKIP LOCKED` / SENDING status |
| M31 | MED | PayCycle/PayCycleEntry Cascade-deleted while Payment survives → lost audit breakdown | `schema.prisma:1291,1314,1034` | PayCycle `SetNull` or block delete on closed cycles |
| M32 | MED | Take-down email sent even when take-down didn't apply (Portfolio race) | `worker/portfolio.ts:1851-1872` | honor `recordTakeDown` return |
| M33 | MED | Duplicate storagePath in submit → 500, burns slug-retry budget (Portfolio) | `portfolio/submit/route.ts:100-156` | dedup storagePath; distinguish P2002 cause |
| M34 | MED | Concurrent regenerate double-enqueue (Portfolio) | `regenerate/route.ts:73-140` | flip status inside tx |
| M35 | MED | Unpaid session marks ledger succeeded; `async_payment_succeeded` unhandled | `webhook/route.ts:50-55,213-233` | gate on `payment_status==='paid'`; add async case |
| M36 | MED | campaigns list `Promise.all` + eager `.json()` → one 500 blanks whole page | `campaigns/page.tsx:283-296` | `Promise.allSettled` / per-call `r.ok` |
| M37 | MED | CSV export: unquoted campaignName + no formula-injection guard | `finances/page.tsx:518-540` | quote all cells; neutralize `=+-@` |
| M38 | MED | No React ErrorBoundary / per-segment error.tsx | `app/error.tsx` | add segment error.tsx + chart boundary |
| L1 | LOW | Daily post-quota check-then-act (concurrent creates exceed cap) | `posts/route.ts:125→254` | serializable tx / advisory lock |
| L2 | LOW | PATCH recreate drops `youtubeCategoryId` → worker defaults '24' | `posts/[id]/route.ts:957-963` | add categoryId to recreate loop |
| L3 | LOW | Direct providers ignore `idempotencyKey` → retried direct publish double-posts (reviewer-only) | `meta-direct.ts:67-81` et al | thread idempotencyKey / single-attempt contract |
| L4 | LOW | Stuck-PUBLISHING target with null providerPostId never recovered | `worker/index.ts:1298-1313` | recovery branch reverts old null-providerPostId → FAILED |
| L5 | LOW | PATCH `/api/targets/[id]` arbitrary viewCount inflates displayed revenue | `targets/[id]/route.ts:37-42` | scope to manual-entry targets |
| L6 | LOW | drive-watch folderId interpolated unsanitized into Drive `q` (self-scoped) | `drive-watch/route.ts:146,246`; `worker:2130` | restrict to `/^[a-zA-Z0-9_-]+$/` |
| L7 | LOW | from-drive-batch trusts client scheduledAt (instant/far-future) | `from-drive-batch/route.ts:26,325` | reject past/far-future server-side |
| L8 | LOW | 3 Drive-token refresh sites race | `worker:2097,2535`; `drive/folders:26-57` | single locked `getValidDriveAccessToken` |
| L9 | LOW | from-drive-folder MAX_PAGES=20 silent truncation | `from-drive-folder/route.ts:23,118` | return `truncated:true` |
| L10 | LOW | from-drive single-link no rate limit / plan gate | `from-drive/route.ts:51-152` | add `checkRateLimit` |
| L11 | LOW | OAuth callback stores tokens with null refresh_token | `google-drive/callback:87-113` | error + force re-consent on first connect |
| L12 | LOW | DELETE removes post before storage object → orphan on failure | `posts/[id]/route.ts:1229-1241` | delete storage first / reconciliation job |
| L13 | LOW | Cross-campaign same-phase drop silently swallowed | `PostPlannerTable.tsx:1117-1123` | toast / disable drop target |
| L14 | LOW | Upgrade never re-enables auto-warmup a downgrade disabled | `plan.ts:377-380` | document or restore on reactivate |
| L15 | LOW | syncPlanFromStripe heal (expectedSubId=null) racy | `plan.ts:248,293-301` | version/syncedAt column |
| L16 | LOW | Churned-during-trial keeps MAX via effectivePlan | `webhook:197-206`; `plan.ts:60-63` | expire trial on downgrade (decision) |
| L17 | LOW | Webhook ledger marks succeeded on silent no-op (transient race never retried) | `webhook/route.ts:42-76,401-475` | distinguish skipped vs handled |
| L18 | LOW | IG/TikTok callbacks attach campaignId without ownership check (reviewer-only) | `instagram/callback:243-289`; `tiktok:81-211` | mirror YouTube ownership check |
| L19 | LOW | TikTok callback no validation → undefined open_id / Invalid Date tokenExpiresAt | `tiktok/callback:115,193,208` | validate fields; default expires_in |
| L20 | LOW | getClientIp 'unknown' shared rate-limit bucket | `rate-limit.ts:106-110` | 429 on missing trusted IP |
| L21 | LOW | Creator pages not auth'd by middleware (data APIs gated) | `middleware.ts:162-171` | `if(!token) redirect('/login')` |
| L22 | LOW | Meta signed_request no replay/timestamp protection | `lib/meta-signed-request.ts:27-71` | reject stale issued_at |
| L23 | LOW | OAuth nonce single per-user slot → concurrent starts clobber | `oauth-state.ts:25-51` | key by flowId |
| L24 | LOW | Google signIn callback unguarded DB ops → blocks login on blip | `lib/auth.ts:97-186` | try/catch + recordAlert |
| L25 | LOW | BullMQ lockDuration 20min < CLI timeout 40min (Portfolio) | `worker/portfolio.ts:1827` | raise lockDuration |
| L26 | LOW | Per-asset download failures swallowed → site publishes missing images | `worker/portfolio.ts:1093-1105` | threshold/fail |
| L27 | LOW | IG looter2 stamps postedAt=now when taken_at missing | `instagram-inspiration.ts:753-759` | null/sentinel not now |
| L28 | LOW | format-rankings unknown nicheId silently returns [] | `format-rankings/route.ts:10-24` | assert niche exists / 404 |
| L29 | LOW | Monthly pay-cycle rollover local-time + day overflow | `pay-cycle-service.ts:481-485` | Date.UTC + addMonths clamp |
| L30 | LOW | Overlapping open pay-cycle TOCTOU (unique only on periodStart) | `pay-cycles/route.ts:114-133` | Serializable tx |
| L31 | LOW | Campaign document upload unguarded formData() → 500 | `documents/route.ts:99` | try/catch → 400 |
| L32 | LOW | Leaderboard/export count removed-creator posts | `leaderboard/route.ts:32-67` | filter to current members |
| L33 | LOW | Feedback intake 500 on non-parseable timestamp | `feedback/route.ts:114` | Date.parse refine → 400 |
| L34 | LOW | Invite-accept email check fails open on empty session email | `invites/[token]/accept:62-64` | require non-empty email from DB |
| L35 | LOW | trackPublishedPost find-then-upsert racy (best-effort) | `track-published-post.ts:83-137` | single upsert, no pre-read |
| L36 | LOW | finances scheduledPostId attach O(n·m) scan | `finances/route.ts:461-475` | single keyed map |
| L37 | LOW | gamification POST no body-parse guard → 500 | `gamification/route.ts:26` | try/catch → 400 |
| L38 | LOW | brand-payout-info POST doesn't validate brand accepts method | `creator/brand-payout-info/route.ts:126-176` | check connected integration |
| L39 | LOW | inspiration-refresh cron getHours (local) vs auto-refresh getUTCHours | `worker/index.ts:1848` | getUTCHours + pin TZ=UTC |
| L40 | LOW | Drive-watch repeatable registration removes ALL repeatables on boot | `worker/index.ts:2516-2527` | cron-lock; remove only the specific key |
| L41 | LOW | Token-expiry cron no disconnect/provider filter → daily nag | `worker/index.ts:1573-1607` | add `disconnectedAt:null` + provider filter |
| L42 | LOW | Email-pref toggle reads stale `profile` (non-functional setState) | `settings/page.tsx:159-160` | functional update |
| L43 | LOW | dashboard views-by-campaign fetch no res.ok → silent stale chart | `dashboard/page.tsx:369-374` | check res.ok |
| L44 | LOW | Video finance detail renders money from URL params → '$NaN' | `finances/video/.../page.tsx:90-93` | Number.isFinite clamp / use server data |
| L45 | LOW | Finances 'select all' can exceed MAX_BULK_SELECTION (narrow race) | `finances/page.tsx:874-880` | cap merged set |
| L46 | LOW | Dead duplicate PostPlanner.tsx with unguarded delete-vs-poll race | `components/posts/PostPlanner.tsx` | delete the file |
| L47 | LOW | sendPaymentFailedEmail skips producer-side suppression check | `lib/notifications.ts:561-584` | add `isSuppressed` guard |
| L48 | LOW | Heartbeat-staleness alert filed under wrong source label | `lib/alerts/heartbeat-staleness.ts:46` | use INTERNAL_ALERTS source |
| L49 | LOW | autoCreatePayCycles MONTHLY local-time/overflow (no prod caller) | `pay-cycle-service.ts:481-485` | UTC/addMonths or remove dead code |

---

## 4. UNCERTAIN FINDINGS (worth a second look)

- **U1 — Unsanitized free-text brief fields into LLM static HTML (potential XSS)**, `lib/portfolio/brief.ts:124-167`. Astro auto-escapes by default; only exploitable if the LLM template uses `set:html`. Verify the portfolio template's HTML-injection points before launch since these sites go live publicly.
- **U2 — Token/trial-expiry idempotency day-bucket is UTC; a retry across UTC midnight could double-send**, `lib/notifications.ts:79-81,175,231`. Currently **unreachable** — the crons fire at 09:00/09:30 UTC (`worker/index.ts:1563,1635`), far from midnight, so no retry can straddle the boundary. Real key-design fragility; fix only if cron times change. Re-bucket on a per-run id rather than wall-clock day.

---

## 5. NEEDS OWNER SIGN-OFF (do NOT do autonomously)

These are breaking/migration/topology/auth/money changes:

**Migrations (live tables):**
1. `@@unique([userId, driveFileId])` on Video — needs dedup backfill (H1/M5).
2. Add `Portfolio.reminderSentAt` — additive; deploy before worker (H13).
3. Dedicated `passwordResetCode/Expiry` columns — coordinated with all 4 auth routes (M13).
4. `User.email` lowercase backfill / citext — unique-collision + credential-lookup risk (H5/M15).
5. `User.plan` version/syncedAt column for optimistic locking (L15).
6. `@@unique([userId,creativePhase,campaignId,sortOrder])` on ScheduledPost — backfill duplicates first (M8 has a no-migration alternative).
7. `PayCycle.campaignId` → nullable + `SetNull` (financial cascade change) (M31).
8. EngagementSession `workerId`/lease column for replica-safe cleanup (H8).
9. EmailOutbox `SENDING` status for atomic claim (M30).
10. Numeric count column on EngagementAction (M19).

**Auth / access-control behavior changes:**
11. `deactivatePro` subscription-id matching (H4) — verify against real Stripe event sequences.
12. Add `customer.subscription.created` handler (M11).
13. Login rate-limit failOpen + IP+email keying (M14).
14. Unify brand authz / owner gate on money movement (M22) — who can move money.
15. Server-side auth on creator pages in middleware (L21) — redirect-loop risk.

**Worker / queue topology:**
16. Gate legacy engagement route + both bot workers on flag; decide retire vs flag-gate; scale prepost-warmup to zero (C1/M18).
17. Unify warmup EngagementSession lifecycle / replica-aware boot cleanup (H6/H7/H8).
18. Per-creator scrape lock / stable jobId scheme (M21).
19. Drive-watch transactional import + recovery sweeper (M4) — sweeper double-post risk.
20. Atomic outbox row-claiming (M30).

**Money math / financial behavior:**
21. `closePayCycle` excludeFromEarnings-aware (H10) — changes amounts owed; audit open cycles.
22. Serializable pay-cycle transaction + single-winner close (M23).
23. `(provider, providerPayoutId)` unique + PROCESSING state + reconcile job (M26).
24. Brand payments page `viewBonusMode` default flip (H14) — audit existing campaigns.
25. Relax/drop portfolio webhook stored-session-id gate (H12) — live payment path.

---

## 6. TEST PLAN (grouped into batches, risk-prioritized)

**TB-1 — Kill-switch & bot safety (highest risk; pairs with B1/B2)**
- Integration: with `WARMUP_FEATURE_ENABLED=false`, every entry point is dead — `engagement/warmup` 403, `auto-warmup` 403, **`accounts/[id]/engagement` POST 403** (currently ungated), and both worker bodies (`worker/index.ts:1371`, `worker/warmup.ts:165`) early-return.
- Integration: `scheduledPostId` IDOR — both session routes reject a foreign-owned post id.
- Integration: warmup wait loop breaks promptly on completion (catches H6 duplicate-session); N warmups consume exactly N of the cap (H7); CANCELLED stops the bot within a bounded time.
- Integration: worker restart does not FAIL in-flight sessions newer than the cutoff (H8).

**TB-2 — Money correctness (pay-cycle/payouts/finances)**
- Unit: `closePayCycle` honors `excludeFromEarnings` (base + bonus aggregate) (H10); override+exclude → both surfaces $0; deterministic bonus across differing snapshots regardless of order (M24); REPLACE per-video math matches finances (M25); cross-platform de-dup pays base once on best platform.
- Integration: concurrent `closePayCycle` → one Payment/creator, `totalAmount`==sum, re-close idempotent (M23); mid-loop failure recoverable.
- Integration: payout double-click → one provider call + 409; crashed SENT reconcilable via idempotency key (M26).
- Unit: Wise out-of-order FAILED→CONFIRMED stays FAILED (M27).
- Unit: `app/brand/payments` `viewBonusMode` not pre-seeded to a guess on GET failure; REPLACE round-trips (H14).

**TB-3 — Drive import**
- Integration: HTML interstitial body rejected before any side effects (H2).
- Integration: two users / two campaigns import the same fileId independently (H1 dedup scoping).
- Integration: overlapping/stalled poll cycles import a file exactly once (M5).
- Unit: folderId injection rejected (L6); scheduledAt past/far-future clamped (L7); tz day-boundary cap agreement (M6).

**TB-4 — Posts / planner**
- Integration: PATCH with duplicate accountId leaves no zero/partial target set, no partial enqueue (H3); queue cancellation actually `remove()`s the prior job (M1); worker re-run on PUBLISHED/FAILED/PARTIALLY_PUBLISHED no-ops without throwing (M2/M3).
- Integration: within-phase reorder survives a stale-poll race (M7); rebalance concurrency/501-row/timeout (M10).
- Unit: placeholder/draft ISO construction in `America/Anchorage`/`Pacific/Honolulu`/`UTC+13` (M9); `groupPosts` stable on full ties (M8).

**TB-5 — Stripe billing**
- Unit: `subscription.deleted` for a non-current sub does NOT downgrade (H4); `subscription.created` activates-or-documented-noop (M11); double-submit upgrade → one prorated update (M12).
- Integration: concurrent `/api/user/plan` heal no flip-flop (L15); trial-active+cancel effective plan pinned (L16).
- E2E: trial-decision → checkout → webhook → gate clears.

**TB-6 — Auth / email**
- Integration (real/seeded DB, not mocked Prisma): mixed-case stored email IS suppressed + bounce recorded (H5).
- Integration: register→forgot→reset / register→re-register interleavings (M13); register `Foo@x.com` then `foo@x.com` → single account (M15).
- Unit: rate-limit failClosed denies on Redis throw; no entry added on denied request (M14); notifications NaN params → 200 clamp not 500 (M28); Resend stale-timestamp replay rejected (M29).

**TB-7 — Inspiration**
- Unit+Integration: TikTok mappers + yt-dlp mapper with missing ids → refresh upsert skips empty-id rows (H9); ask `?before=garbage` → 400 (M20); concurrent same-creator scrape runs one provider chain (M21).

**TB-8 — Portfolio**
- Unit: daily cap — two attempts one slot, none on cache-hit (H11); reminder de-dup two sweeps one reminder (H13).
- Integration: superseded-session payment still marks PAID (H12).

**TB-9 — Frontend resilience**
- Integration: one parallel fetch 500 still renders partial (M36).
- Unit: CSV with commas/quotes/`=+-@` is well-formed and injection-safe (M37); money-from-URL params never `$NaN` (L44).
- E2E: per-segment error boundary catches a render throw without losing nav (M38); optimistic delete survives a lagging poll (L46 race regression).

---

## 7. SUGGESTED FIX BATCHES (ordered, PR-sized)

| # | Batch | Fixes | Blast radius |
|---|-------|-------|--------------|
| **B1** | **Kill-switch closure** | C1 (403 engagement route), M18 (warmup consumer guard), M17 (IDOR) | **LOW** — additive guards on a shelved feature; ship first |
| **B2** | **Warmup session unification + boot cleanup** | H6, H7, H8, M19 | **HIGH** — worker topology + possible EngagementSession column; owner sign-off |
| **B3** | **Drive dedup scoping** | H1 (userId scope), L8 (token refresh consolidation) | **MED** — hot worker read path |
| **B4** | **Drive integrity + bounds** | H2 (assertCompleteVideoDownload), L7 (scheduledAt bounds), L6 (folderId charset), L9/L10/L11 | **LOW-MED** — input validation on import routes |
| **B5** | **Stripe webhook correctness** | H4 (sub-id match), H12 (portfolio session), M11 (created handler), M35 (unpaid/async), L17 (no-op retry) | **HIGH** — live billing/payment; owner sign-off |
| **B6** | **Planner PATCH atomicity + queue cancel** | H3 ($transaction targets), M1 (publishJobId lookup), L2 (categoryId), L3 (direct idempotency) | **MED** — touches publish enqueue |
| **B7** | **Inspiration data integrity** | H9 (empty platformVideoId + cleanup), M20 (ask 400), M21 (scrape lock) | **MED** — shared scrape table; one-time cleanup |
| **B8** | **Email normalization + suppression** | H5 (normalize+backfill), M15, L47 (sendPaymentFailed suppress), M29 (svix timestamp), M30 (atomic drain) | **HIGH** — migration + auth lookups; owner sign-off |
| **B9** | **Portfolio lifecycle** | H11 (cap idempotency), H13 (reminderSentAt), M32/M33/M34, L25/L26 | **MED-HIGH** — migration + cron; sign-off |
| **B10** | **Pay-cycle correctness** | H10 (excludeFromEarnings), M23 (atomic close), M24/M25 (bonus determinism), M27 (Wise terminal), M26 (payout reconcile) | **HIGH** — real money owed; owner sign-off + audit |
| **B11** | **Frontend money safety** | H14 (viewBonusMode default), M36 (allSettled), M37 (CSV), M38 (error boundaries), L44 | **MED** — bonus-mode flip needs campaign audit |
| **B12** | **Worker reliability tail** | M2/M3 (terminal-state idempotency), M4 (drive-watch tx + sweeper), M5 (driveFileId unique), L4 (null-providerPostId recovery), L40/L41/L39 | **MED-HIGH** — retry semantics + migration |
| **B13** | **Auth hardening** | M13 (reset columns), M14 (login rl), M16 (register overwrite), L18/L19 (callback validation), L21 (middleware), L20/L22/L23/L24 | **MED-HIGH** — migration + auth posture |
| **B14** | **Planner ordering & DnD UX** | M7 (sort-order ref), M8 (id tiebreak), M9 (local ISO), M10 (rebalance tx), L13, L46 (delete dead file) | **LOW-MED** — client + one route |
| **B15** | **Brand authz + low-risk cleanups** | M22 (unify authz), M31 (PayCycle cascade), L1/L5/L12/L14/L16/L28/L29/L30/L31/L32/L33/L34/L35/L36/L37/L38/L42/L43/L45/L48/L49 | **LOW** (mostly) + M22/M31 owner sign-off |

**Recommended pre-launch gate:** ship **B1, B3, B4, B6, B7, B11** (low/med blast radius, high value) immediately; land **B5, B8, B10, B2, B9** with owner sign-off before onboarding paying brand+creator pairs. B12-B15 can follow in the first post-launch week.

Worktree analyzed: `/tmp/wt-hardening` @ `f007167` (origin/main HEAD). All file:line citations are from that checkout.
