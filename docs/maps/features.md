# Feature Components → Pages

CompetitorComparisonTable → app/page.tsx, app/pricing/page.tsx
InteractiveDemo → app/page.tsx
PostCard → app/dashboard/page.tsx, app/campaigns/[id]/page.tsx
PostPlanner → app/posts/create/page.tsx
PlannerSlideout → app/posts/create/page.tsx
BatchDriveModal → app/posts/create/page.tsx
PerformanceGraph → app/posts/create/page.tsx
VideoUploadSection → app/posts/create/page.tsx
InspirationSection → app/campaigns/[id]/page.tsx, PlannerSlideout (internal)
InspirationCard → InspirationSection (internal)
MessagingIntegrations → app/campaigns/[id]/page.tsx
BatchLinkCookiesModal → app/accounts/page.tsx
Confetti → app/dashboard/page.tsx
VideoLinks → app/campaigns/[id]/page.tsx, app/finances/page.tsx, PostCard (internal)
DateTimePicker → app/campaigns/[id]/page.tsx, app/posts/[id]/page.tsx, app/finances/page.tsx, BatchDriveModal (internal)
PlatformIcon (TikTokIcon, InstagramIcon) → app/dashboard/page.tsx, app/campaigns/page.tsx, app/engagement/page.tsx, app/admin/page.tsx, app/posts/create/page.tsx

## Help Widget Components
HelpWidget → components/help/HelpWidget.tsx (all authenticated pages via AppLayout)
HelpChat → components/help/HelpChat.tsx (HelpWidget internal)
FeedbackForm → components/help/FeedbackForm.tsx (HelpWidget internal)
AdminFeedbackTab → app/admin/components/AdminFeedbackTab.tsx (admin page)

## Component → Component (internal dependencies)

AppLayout → Sidebar, Spinner, ToastWrapper, HelpWidget
ToastWrapper → Toast, ErrorReportModal
PlannerSlideout → SlideoutPanel, InspirationSection, Badge, Button, Input, Spinner
PostCard → Badge, VideoLinks
PostPlanner → GlassCard, Badge, Spinner
BatchDriveModal → Button, Input, Spinner, GlassCard, DateTimePicker
VideoUploadSection → GlassCard, Input
PerformanceGraph → GlassCard
InspirationSection → GlassCard, Badge, InspirationCard
InspirationCard → GlassCard, Badge
BatchLinkCookiesModal → Modal, Button, Badge

## New Components (added this session)

InteractiveDemo → app/page.tsx (landing page demo widget)

## Warmup System Components

warmup-bot.ts → lib/engagement/warmup-bot.ts (Playwright-based engagement bot)
  - Instagram: mouse.wheel scroll, force:true clicks, video duration detection
  - TikTok: ArrowDown (desktop UA), data-e2e selectors, .last() targeting
  - Stealth: playwright-extra + puppeteer-extra-plugin-stealth
  - Ad skip: detects "Sponsored"/"Ad"/"Promoted" text
  - Actions: LIKE, COMMENT, COPY_LINK, FOLLOW, RESHARE, SAVE, SCROLL

worker/warmup.ts → Railway warmup worker service (chic-endurance)
worker/scrape.ts → Railway scrape worker service (harmonious-intuition)
worker/index.ts → Railway main worker service (RippleUGC)
