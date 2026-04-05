# Feature Components → Pages

CompetitorComparisonTable → app/page.tsx, app/pricing/page.tsx
PostCard → app/dashboard/page.tsx, app/campaigns/[id]/page.tsx
PostPlanner → app/posts/create/page.tsx
PlannerSlideout → app/posts/create/page.tsx
BatchDriveModal → app/posts/create/page.tsx
PerformanceGraph → app/posts/create/page.tsx
VideoUploadSection → app/posts/create/page.tsx
InspirationSection → app/campaigns/[id]/page.tsx, PlannerSlideout (internal)
MessagingIntegrations → app/campaigns/[id]/page.tsx
BatchLinkCookiesModal → app/campaigns/[id]/page.tsx, app/accounts/page.tsx
LinkCookiesModal → (used inside BatchLinkCookiesModal only)
Confetti → app/dashboard/page.tsx
VideoLinks → app/campaigns/[id]/page.tsx, app/finances/page.tsx, PostCard (internal)
DateTimePicker → app/campaigns/[id]/page.tsx, app/posts/[id]/page.tsx, app/finances/page.tsx, BatchDriveModal (internal)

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
LinkCookiesModal → Modal, Button
BatchLinkCookiesModal → Modal, Button, Badge

## Potentially Unused
UnifiedVideoCard → no importers found
BrandSidebar → may be in app/brand/layout.tsx
TutorialBanner → may be in a layout file
TutorialOverlay → may be in a layout file
