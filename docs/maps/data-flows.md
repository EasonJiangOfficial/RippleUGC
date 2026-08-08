# Key Data Flows

ConnectedAccount (cookies/autoWarmup/profile) → accounts page, campaigns/[id] page, /api/accounts, /api/campaigns/[id], /api/accounts/[id]/cookies, /api/accounts/[id]/auto-warmup
Instagram OAuth (Instagram API with Instagram Login) → /api/oauth/instagram → instagram.com/oauth/authorize → /api/oauth/instagram/callback → token exchange (api.instagram.com → graph.instagram.com) → ConnectedAccount upsert + lib/instagram/profile.ts syncProfileForAccount + lib/sync/instagram-sync.ts
Instagram Per-Post Insights → /posts/[id] page → /api/posts/[id]/insights → lib/instagram/insights.ts (fetchMediaInsights) → graph.instagram.com
Instagram Account Insights (last 30 days) → /dashboard widget → /api/dashboard/instagram-insights → lib/instagram/insights.ts (fetchAccountInsights) → graph.instagram.com
ScheduledPost (create) → PlannerSlideout → /api/posts (POST) → postQueue
<!-- REMOVED 2026-07-12 (owner decision: VAs do warmups, not a bot): the publish
     worker no longer enqueues warmupQueue pre/post-post. worker/warmup.ts,
     Dockerfile.warmup, and scripts/trigger-warmup.ts were deleted. warmupQueue
     still exists in lib/queue.ts ONLY for cancelWarmupJobs (stale-job drain) —
     no code enqueues warmup-session jobs anymore. The engagement-session queue
     + manual engagement flow are a SEPARATE (flag-gated) surface, still present. -->
EngagementSession (recordings) → engagement page → /api/engagement/sessions
ScrapeJobData → /api/campaigns/[id]/inspiration (POST) OR worker/index.ts (daily cron) → scrapeQueue → worker/scrape.ts
UserProfile → settings page, sidebar → /api/user/profile
UserAvatar → settings page → /api/user/avatar → S3

## API Routes → Pages

/api/dashboard → dashboard
/api/campaigns/[id] → campaigns/[id]
/api/accounts → accounts, settings
/api/posts/[id]/insights → posts/[id] (Instagram Insights section)
/api/dashboard/instagram-insights → dashboard (Instagram (last 30 days) widget)
/api/oauth/instagram → accounts (Connect Instagram button)
/api/oauth/instagram/callback → accounts (popup return)
/api/oauth/facebook → accounts (Connect Facebook button; PFM-only Phase 1, no direct provider) → PFM hosted OAuth → /api/oauth/post-for-me/callback → pfm-reconcile → ConnectedAccount(FACEBOOK) upsert
/api/accounts/[id]/cookies → BatchLinkCookiesModal
/api/accounts/[id]/auto-warmup → accounts, campaigns/[id]
/api/accounts/[id]/proxy → accounts (ProxyConfigModal, PATCH encrypted save / DELETE clear)
/api/posts → PlannerSlideout (POST), posts pages (GET)
/api/posts/[id] → posts/[id]
/api/user/profile → settings, sidebar
/api/user/plan → accounts, campaigns/[id], posts/create, engagement, PlannerSlideout
/api/user/avatar → settings (upload/display/delete)
/api/stripe/checkout → pricing
/api/stripe/portal → settings
/api/engagement/sessions → engagement
/api/engagement/warmup → engagement (manual start)
/api/engagement/warmup/[sessionId]/live → engagement (SSE live screenshots)
/api/admin/meta-test → admin (temporary, for App Review)
/api/admin/inspiration → admin
/api/admin/feedback → admin (Feedback tab)
/api/help/chat → HelpWidget chat (Groq Llama 3.3 70B, streaming SSE)
/api/help/feedback → HelpWidget feedback form → Feedback table
/api/transcribe → campaign inspiration (Groq Whisper)
/api/finances → finances
/api/campaigns/[id]/messaging → MessagingIntegrations (GET resolves to brand master for brand campaigns; creator PATCH/DELETE on brand campaign → 403)
/api/brand/messaging → MessagingIntegrations on /brand/approval (OWNER GET/PATCH, MANAGER GET only, DELETE /[platform] OWNER)
/api/brand/team (+ /[id]) → brand/team page (staff list/invite/role/remove; invite auto-provisions coaching accounts via lib/team/provision.ts → lib/email/team-credentials.ts)
/api/community/team (+ /[id]) → community/team page (components/org/OrgTeamCard with orgKind="community" — the SAME staff surface /brand/team renders, same provisioning core)
/api/user/onboarding-complete → onboarding (creator first-campaign wizard: skip AND finish; finish also fires the legacy /api/tutorial/cleanup janitor) + onboarding/brand (via lib/brand-tutorial-state), settings (Replay Setup Guide PATCH {completed:false}); post-flow home picked by lib/onboarding/home.ts (creator → /dashboard, brand org → /brand/dashboard, community org → /community/dashboard); brand-tour per-step popover skip injected by lib/onboarding/popover-skip.ts
/onboarding (creator wizard) → components/onboarding/* (WizardChrome + StepCampaign/StepHashtags/StepDailyLimit/StepPay/StepAccounts/StepTour + wizard-core); writes REAL data via POST /api/campaigns, PATCH /api/campaigns/[id] (defaultHashtags, dailyVideos, paymentPerVideo, viewBonuses), /api/oauth/{instagram,tiktok}?campaignId + /api/accounts/sync-from-pfm, /api/oauth/google-drive?campaignId (+ /api/user/plan?drive=1 driveLinked); resume = existing own campaign (skip step 1) + localStorage step marker

## Auto Feedback routing

ScheduledPost notification (Discord/Slack) → lib/messaging/notifyNewPost →
  lib/messaging/resolveMessagingSourceCampaignId → prisma.campaignMessaging
  (brand campaigns: BRAND's master-campaign rows; personal campaigns: the
  creator's own rows). The creator copy of a brand campaign never holds
  messaging — every creator on a brand program routes to the same brand
  channel.

## Scraping Data Flow

Add creator (campaign page) → POST /api/campaigns/[id]/inspiration → scrapeQueue → worker/scrape.ts → refreshPublicCreator()
Daily cron (worker/index.ts) → scrapeQueue → worker/scrape.ts → refreshPublicCreator()
Instagram: scrapeInstagramViaWebApi() (free) → RapidAPI fallback → Graph API fallback
TikTok: scrapeViaYtDlp() (free) → RapidAPI fallback → profile page fallback

## Publishing Data Flow

Schedule post → BullMQ postQueue → worker/index.ts:
1. Pre-post warmup (5 min, accounts with autoWarmup + cookies)
2. Get S3 video URL
3. Publish to Instagram (Graph API v25.0) / TikTok (Content Posting API v2)
4. Post-post warmup (fire-and-forget)
5. Send failure email if needed

## Warmup Anti-Detection Stack (2026 hardening) — REMOVED 2026-07-12

> The automated warmup bot (worker/warmup.ts) was DELETED per owner decision:
> VAs perform warmups manually, not a bot. The section below is retained only as
> a historical record of the deleted implementation.

worker/warmup.ts uses layered mitigations to avoid shadowban / action blocks:

1. **Patchright** (drop-in Playwright replacement) — removes CDP `Runtime.enable`
   leak (the #1 bot signal). Falls back to stock Playwright if unavailable.
   Set `WARMUP_USE_REAL_CHROME=true` to opt into real Chrome binary (strongest
   mode — requires Chrome installed on the host).
2. **Per-account proxy** (`ConnectedAccount.proxyUrl`, AES-256-GCM encrypted)
   — one residential/mobile IP per account prevents cross-account IP cluster
   linkage. Without a proxy, all accounts share the worker's datacenter IP
   (high shadowban risk).
3. **Per-account deterministic fingerprint** (`ConnectedAccount.fingerprintSeed`,
   UUID) — seeds `lib/engagement/fingerprint.ts` to derive stable per-account
   UA / viewport / timezone / locale / WebGL renderer / canvas noise. Same
   account → same fingerprint every session. Different accounts → different
   fingerprints (no cluster signal).
4. **Humanized interactions** (`lib/engagement/humanize.ts`) — curved Bezier
   mouse paths, off-center clicks (30-70% inner region), variable scroll
   distance (±20%) with ~12% over-scroll-and-correct, variable keystroke
   timing (120-220ms per char with occasional longer pauses).
5. **Action jitter** (`ActionJitter` class) — enforces 4-7s minimum gap
   between consecutive same-type actions (e.g. LIKE → next LIKE) so the bot
   never bursts "like, like, like" faster than human tap cadence.
6. **Per-account comment voice** (`lib/engagement/comments.ts`) — 120+
   comment pool partitioned into 6 voices (hype, relatable, underrated,
   question, short-react, emoji). Account's `fingerprintSeed` biases it
   toward one primary voice (70%) + full pool (30%) so account comment
   histories look distinct.
7. **Reduced surface area** — warmup runs only 5 min pre-post + 5 min
   post-post (`WARMUP_DURATION_MS` default), not 24/7.
