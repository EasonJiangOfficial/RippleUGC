# Component & Route Dependency Map

## Pages → Components

app/layout.tsx → AuthProvider, AppLayout
app/page.tsx (landing) → GlassCard, CompetitorComparisonTable
app/pricing/page.tsx → GlassCard, Spinner, CompetitorComparisonTable
app/dashboard/page.tsx → GlassCard, Button, Spinner, Confetti, Modal, PostCard
app/calendar/page.tsx → GlassCard, Spinner, Badge
app/campaigns/page.tsx → GlassCard, Button, Input, Spinner
app/campaigns/[id]/page.tsx → GlassCard, Badge, Spinner, DateTimePicker, VideoLinks, PostCard, InspirationSection, MessagingIntegrations, BatchLinkCookiesModal
app/campaigns/[id]/videos/[videoId]/page.tsx → GlassCard, Badge, Spinner
app/posts/create/page.tsx → GlassCard, Button, Spinner, PostPlanner, PlannerSlideout, BatchDriveModal, PerformanceGraph, VideoUploadSection
app/posts/[id]/page.tsx → GlassCard, Badge, Button, Spinner, DateTimePicker
app/posts/page.tsx → (redirect only)
app/engagement/page.tsx → GlassCard, Spinner, Badge, Button
app/finances/page.tsx → GlassCard, Spinner, Button, VideoLinks, DateTimePicker
app/finances/video/[campaignId]/[videoId]/page.tsx → GlassCard, Spinner
app/accounts/page.tsx → GlassCard, Button, Spinner, Badge, BatchLinkCookiesModal
app/settings/page.tsx → GlassCard, Button, Input, Badge, Spinner
app/admin/page.tsx → GlassCard, Spinner
app/onboarding/page.tsx → GlassCard, Button, Spinner
app/login/page.tsx → GlassCard, Button, Input
app/register/page.tsx → GlassCard, Button, Input
app/forgot-password/page.tsx → GlassCard, Button, Input
app/brand/dashboard/page.tsx → GlassCard, Badge, Button, Spinner
app/brand/campaigns/page.tsx → GlassCard, Button, Badge, Input, Spinner
app/brand/payments/page.tsx → GlassCard, Badge, Button, Spinner
app/brand/settings/page.tsx → GlassCard, Button, Input, Spinner
app/onboarding/brand/page.tsx → GlassCard, Button, Input
app/login/brand/page.tsx → GlassCard, Button, Input
app/register/brand/page.tsx → GlassCard, Button, Input
app/privacy/page.tsx → (no components)
app/terms/page.tsx → (no components)

### Preview Pages (UI showcase)
app/preview/page.tsx → GlassCard
app/preview/schedule-form → GlassCard, Button
app/preview/earnings-detail → GlassCard, Button
app/preview/dashboard-stats → GlassCard, Badge, Button
app/preview/hero-dashboard → GlassCard, Badge, Button
app/preview/content-calendar → GlassCard, Badge
app/preview/inspiration-scraper → GlassCard
app/preview/video-library → GlassCard, Button
app/preview/batch-upload → GlassCard, Button
app/preview/discord-feedback → GlassCard
app/preview/stripe-payments → GlassCard, Button

## Components → Pages (who uses each)

CompetitorComparisonTable → app/page.tsx, app/pricing/page.tsx
PostCard → app/dashboard/page.tsx, app/campaigns/[id]/page.tsx
PostPlanner → app/posts/create/page.tsx
PlannerSlideout → app/posts/create/page.tsx
BatchDriveModal → app/posts/create/page.tsx
PerformanceGraph → app/posts/create/page.tsx
VideoUploadSection → app/posts/create/page.tsx
InspirationSection → app/campaigns/[id]/page.tsx (also used inside PlannerSlideout)
MessagingIntegrations → app/campaigns/[id]/page.tsx
BatchLinkCookiesModal → app/campaigns/[id]/page.tsx, app/accounts/page.tsx
Confetti → app/dashboard/page.tsx
VideoLinks → app/campaigns/[id]/page.tsx, app/finances/page.tsx (also inside PostCard)
DateTimePicker → app/campaigns/[id]/page.tsx, app/posts/[id]/page.tsx, app/finances/page.tsx (also inside BatchDriveModal)
AuthProvider → app/layout.tsx
AppLayout → app/layout.tsx

## Component → Component (internal dependencies)

AppLayout → Sidebar, Spinner, ToastWrapper
ToastWrapper → Toast, ErrorReportModal
PlannerSlideout → SlideoutPanel, InspirationSection, Badge, Button, Input, Spinner
PostCard → Badge, VideoLinks
PostPlanner → GlassCard, Badge, Spinner
BatchDriveModal → Button, Input, Spinner, GlassCard, DateTimePicker
VideoUploadSection → GlassCard, Input
PerformanceGraph → GlassCard
InspirationSection → GlassCard, Badge, InspirationCard
InspirationCard → (leaf component)
LinkCookiesModal → Modal, Button
BatchLinkCookiesModal → Modal, Button, Badge
Sidebar → (leaf, uses lucide icons only)

## Key Data Flows

ConnectedAccount (cookies/autoWarmup) → accounts page, campaigns/[id] page, /api/accounts, /api/campaigns/[id], /api/accounts/[id]/cookies, /api/accounts/[id]/auto-warmup
ScheduledPost (create) → PlannerSlideout → /api/posts (POST) → warmupQueue + postQueue
EngagementSession (recordings) → posts/[id] page → /api/posts/[id] (GET)
WarmupJobData → /api/posts (POST) → warmupQueue → worker/warmup.ts
UserProfile → settings page, sidebar → /api/user/profile

## Potentially Unused Components

UnifiedVideoCard → no importers found
BrandSidebar → may be in app/brand/layout.tsx (not scanned)
TutorialBanner → may be in a layout file
TutorialOverlay → may be in a layout file
