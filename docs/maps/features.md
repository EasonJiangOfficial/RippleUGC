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
MessagingIntegrations → app/campaigns/[id]/page.tsx, app/brand/approval/page.tsx
  - `brandId`/`viewerIsBrand` props drive read-only vs. full editor. Creators
    viewing a brand campaign see the brand's channel as read-only. Brand
    owners on /brand/approval get the full editor targeting the brand's
    master campaign (which every creator copy routes to via
    lib/messaging/resolveMessagingSourceCampaignId).
BatchLinkCookiesModal → app/accounts/page.tsx
Confetti → app/dashboard/page.tsx
VideoLinks → app/campaigns/[id]/page.tsx, app/finances/page.tsx, PostCard (internal)
DateTimePicker → app/campaigns/[id]/page.tsx, app/posts/[id]/page.tsx, app/finances/page.tsx, BatchDriveModal (internal)
PlatformIcon (TikTokIcon, InstagramIcon) → app/dashboard/page.tsx, app/campaigns/page.tsx, app/engagement/page.tsx, app/admin/page.tsx, app/posts/create/page.tsx
BrandThemeInjector → app/brand/layout.tsx, app/community/layout.tsx (session-driven portal theming; logo swap is separate, in Sidebar)
BrandThemeStyle → app/campaigns/[id]/page.tsx (brand-sponsored only), app/community-view/[communityId]/MemberLeaderboardClient.tsx, BrandThemeInjector (internal) — prop-driven theme-only mount, Ripple logo kept; CSS generation in lib/brand-theme.ts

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

warmup-bot.ts → lib/engagement/warmup-bot.ts (Patchright-based engagement bot)
  - Instagram: humanScrollWheel (curved, variable), force:true clicks, video duration detection
  - TikTok: humanScrollKey (ArrowDown + occasional double-tap), data-e2e selectors, .last() targeting
  - Stealth: Patchright (removes CDP Runtime.enable leak) — NOT playwright-extra anymore
  - Humanize: humanClick (off-center Bezier), humanType (variable keystrokes), ActionJitter (4-7s gap between same-type actions)
  - Comment voice: pickCommentForAccount (per-seed voice bias across 120+ pool)
  - Per-account: proxy URL (encrypted), fingerprintSeed (deterministic FP)
  - Ad skip: detects "Sponsored"/"Ad"/"Promoted" text
  - Actions: LIKE, COMMENT, COPY_LINK, FOLLOW, RESHARE, SAVE, SCROLL

lib/engagement/fingerprint.ts → seededRng + getFingerprint + buildFingerprintInitScript
  - Deterministic per-seed: UA, viewport, timezone, locale, hw concurrency, deviceMemory, WebGL vendor/renderer, canvas noise
  - Patches: navigator.hardwareConcurrency/deviceMemory, WebGL getParameter (UNMASKED_VENDOR/RENDERER), Canvas toDataURL (per-account noise byte)

lib/engagement/humanize.ts → pointInBox, humanMouseMove, humanClick, humanType, humanScrollWheel, humanScrollKey, ActionJitter

lib/engagement/comments.ts → 120+ entries split into 6 voices; pickCommentForAccount (70% primary voice + 30% full pool per seed)

components/engagement/ProxyConfigModal.tsx → accounts page (per-account proxy setup)
  - PATCH /api/accounts/[id]/proxy — encrypt & save
  - DELETE /api/accounts/[id]/proxy — clear
  - hasProxy boolean surfaced in GET /api/accounts (plaintext never returned)

Dockerfile.warmup → Railway warmup service build
  - Installs both stock Chromium (Playwright default) AND Google Chrome stable
  - Set WARMUP_USE_REAL_CHROME=true to opt into Patchright's strongest mode (uses real Chrome)

worker/warmup.ts → Railway warmup worker service (chic-endurance)
worker/scrape.ts → Railway scrape worker service (harmonious-intuition)
worker/index.ts → Railway main worker service (RippleUGC)
