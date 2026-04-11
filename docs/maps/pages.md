# Pages → Components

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
app/engagement/page.tsx → GlassCard, Spinner, Badge, Button
app/finances/page.tsx → GlassCard, Spinner, Button, VideoLinks, DateTimePicker
app/finances/video/[campaignId]/[videoId]/page.tsx → GlassCard, Spinner
app/accounts/page.tsx → GlassCard, Button, Spinner, Badge, BatchLinkCookiesModal
app/settings/page.tsx → GlassCard, Button, Input, Badge, Spinner
app/admin/page.tsx → GlassCard, Spinner, AdminFeedbackTab
app/onboarding/page.tsx → GlassCard, Button, Spinner
app/login/page.tsx → GlassCard, Button, Input
app/register/page.tsx → GlassCard, Button, Input
app/forgot-password/page.tsx → GlassCard, Button, Input

## Brand Pages
app/brand/dashboard/page.tsx → GlassCard, Badge, Button, Spinner
app/brand/campaigns/page.tsx → GlassCard, Button, Badge, Input, Spinner
app/brand/payments/page.tsx → GlassCard, Badge, Button, Spinner
app/brand/settings/page.tsx → GlassCard, Button, Input, Spinner
app/onboarding/brand/page.tsx → GlassCard, Button, Input
app/login/brand/page.tsx → GlassCard, Button, Input
app/register/brand/page.tsx → GlassCard, Button, Input

## Static Pages
app/privacy/page.tsx → (no components)
app/terms/page.tsx → (no components)
app/posts/page.tsx → (redirect only)

## Preview Pages (UI showcase)
app/preview/* → GlassCard, Button, Badge (various combinations)
