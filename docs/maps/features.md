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

## Dual-account (brand-side humans who are ALSO creators)
CreatorAccountCard → app/brand/settings/page.tsx (org OWNER only; POST/DELETE /api/user/enable-creator, then useSession().update())
- `User.isCreatorEnabled` (default false) is the single opt-in flag. It ADDS the
  creator surfaces on top of a brand owner's / team member's existing access; it
  never removes anything, and disabling only re-locks (no creator data deleted).
- JWT: claimed at all 3 lib/auth.ts set-points (sign-in, ~5-min re-check,
  `update`) + session callback; middleware.ts reads `token.isCreatorEnabled`.
- middleware.ts gates: the creator-route wall exempts a role=BRAND owner when
  the flag is set; the EDITOR/HEAD_EDITOR + VA confinement blocks exempt the
  CREATOR_ROUTE_PREFIXES (pages) when the flag is set. NOTE: creator `/api/*`
  routes are NOT part of the page-prefix exemption, so a flagged editor/VA still
  gets 403 on creator APIs from the confinement gate (owner-scoped follow-up).
- Switcher: WorkspaceSidebar (/editor + /va shell) shows a "Creator" jump link
  when `sessionCanSwitchToCreator` (brand access + flag) → /dashboard.
  AppLayout no longer auto-homes a flagged coaching account off /dashboard.
  KNOWN GAP: the creator Sidebar still renders brand/coach nav (not creator nav)
  for a flagged BRAND owner / coaching account on /dashboard — see PR notes.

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

<!-- REMOVED 2026-07-12 (owner decision: VAs do warmups, not a bot):
     Dockerfile.warmup and worker/warmup.ts (the Railway warmup worker service
     "chic-endurance") were DELETED. No warmup bot service exists anymore. -->

worker/scrape.ts → Railway scrape worker service (harmonious-intuition)
worker/index.ts → Railway main worker service (RippleUGC)
