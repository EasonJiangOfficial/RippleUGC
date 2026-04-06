# Feature Plan Gating — Free vs Pro vs Admin

## Admin Features
- Unlimited everything (campaigns, uploads, refreshes)
- Set via admin panel only (no Stripe subscription needed)
- Stripe sync is skipped for ADMIN users

## Pro-Only Features
- Auto Warmup (engagement bot)
- Engagement dashboard page
- Warmup recording
- Inspiration scraper
- Discord/Slack feedback workflow
- Google Drive auto-import
- Unlimited campaigns (free = 1)
- Unlimited daily uploads (free = 3/day, pro = 30/day)

## Free Features
- Post scheduling (during trial)
- Video upload
- Account connections (Instagram/TikTok OAuth)
- Basic dashboard
- 1 campaign
- 7-day free trial with full Pro access

## How to Gate
- Pages: wrap content in `{isPro ? <Content /> : <UpgradePrompt />}` or apply `opacity-60 pointer-events-none` with an upgrade button
- API routes: check `user.plan === "PRO" || user.plan === "ADMIN"` or use `canCreatePost()` / `canCreateCampaign()` helpers from `lib/plan.ts` (they handle ADMIN automatically)
- Always show the feature exists (greyed out) so free users know what they're missing
