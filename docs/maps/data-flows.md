# Key Data Flows

ConnectedAccount (cookies/autoWarmup) → accounts page, campaigns/[id] page, /api/accounts, /api/campaigns/[id], /api/accounts/[id]/cookies, /api/accounts/[id]/auto-warmup
ScheduledPost (create) → PlannerSlideout → /api/posts (POST) → warmupQueue + postQueue
EngagementSession (recordings) → posts/[id] page → /api/posts/[id] (GET)
WarmupJobData → /api/posts (POST) → warmupQueue → worker/warmup.ts
UserProfile → settings page, sidebar → /api/user/profile

## API Routes → Pages

/api/dashboard → dashboard
/api/campaigns/[id] → campaigns/[id]
/api/accounts → accounts, settings
/api/accounts/[id]/cookies → BatchLinkCookiesModal
/api/accounts/[id]/auto-warmup → accounts, campaigns/[id]
/api/posts → PlannerSlideout (POST), posts pages (GET)
/api/posts/[id] → posts/[id]
/api/user/profile → settings, sidebar
/api/user/plan → campaigns/[id], posts/create, engagement
/api/stripe/checkout → pricing
/api/stripe/portal → settings
/api/engagement/sessions → engagement
/api/finances → finances
