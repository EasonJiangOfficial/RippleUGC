# Key Data Flows

ConnectedAccount (cookies/autoWarmup) → accounts page, campaigns/[id] page, /api/accounts, /api/campaigns/[id], /api/accounts/[id]/cookies, /api/accounts/[id]/auto-warmup
ScheduledPost (create) → PlannerSlideout → /api/posts (POST) → warmupQueue (pre-post) + postQueue → warmupQueue (post-post)
EngagementSession (recordings) → engagement page → /api/engagement/sessions
WarmupJobData → /api/engagement/warmup (manual) OR worker/index.ts (pre/post) → warmupQueue → worker/warmup.ts
ScrapeJobData → /api/campaigns/[id]/inspiration (POST) OR worker/index.ts (daily cron) → scrapeQueue → worker/scrape.ts
UserProfile → settings page, sidebar → /api/user/profile
UserAvatar → settings page → /api/user/avatar → S3

## API Routes → Pages

/api/dashboard → dashboard
/api/campaigns/[id] → campaigns/[id]
/api/accounts → accounts, settings
/api/accounts/[id]/cookies → BatchLinkCookiesModal
/api/accounts/[id]/auto-warmup → accounts, campaigns/[id]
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
