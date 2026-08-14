# RippleUGC — Component & Route Dependency Map

**Snapshot:** origin/main @ `76df7338` (read-only recon). Line counts and importer counts below are
from that snapshot; importer counts are grep-based heuristics (see Open Questions before acting on any
"[DEAD]" call).

This document is a navigable reference — grep for a component name, a route path, or a `[TAG]`. It is
assembled from five independent mapping passes (creator, brand/editor/VA, community/admin/auth/fable, a
community cross-validation fork, and the shared-library/nav slice). Where two passes disagreed, both
readings are preserved and flagged in **§5 Cross-file contradictions**.

---

## §1 Legend

Classification tag on every component below:

| Tag | Meaning |
|---|---|
| `[shared]` | Used by 2+ sides / app-wide. The reuse backbone. |
| `[side-only]` | Scoped to exactly one side, e.g. `[creator-only]`, `[brand-only]`, `[va-only]`, `[community-only]`, `[admin-only]`, `[editor-only]`, `[fable-only]`. |
| `[DUP-SUSPECT]` | A parallel or forked implementation of a job another component already does (candidate to collapse). |
| `[DEAD]` | Zero real importers found across `app/` + `components/` (excluding tests, self-refs, comment-only mentions). Verify before deleting. |
| `[MISFILED]` | Lives in a folder that does not match its actual ownership/usage (relocate, don't rewrite). |

Sides covered: **Creator, Brand, Editor, VA, Community, Admin, Auth/Onboarding, Fable**, plus the
**Shared Library** and **Nav/Layout** backbone.

---

## §2 Per-side page → component inventory

### 2.1 Creator

| Route (file) | Renders (path — classification) |
|---|---|
| `/dashboard` (`app/dashboard/page.tsx`) | GlassCard/Button/Spinner/Confetti/PlatformIcon `components/ui/*` `[shared]`; ConsistencyHeatmap, ExpiredTokenBanner, CampaignViewsChart (dynamic ssr:false) `components/dashboard/*` `[creator-only]`; PostCard `components/posts/PostCard.tsx` `[shared]` (also campaigns/[id], ManualMatchPanel); CreatorWorkspaceHub `components/creator/CreatorWorkspaceHub.tsx` `[creator-only]`; hook `useCreatorOnboardingRoadmap` → CreatorOnboardingRoadmapCard |
| `/dashboard/inbox` | InboxClient `components/marketplace/InboxClient.tsx` `[creator-only]` |
| `/dashboard/portfolio` | **NO design-system components** — raw lucide + hand-rolled markup. See §3E. |
| `/dashboard/profile` | ProfileEditor `components/marketplace/ProfileEditor.tsx` `[creator-only]` |
| `/dashboard/ultra` | UltraApplyCard, UltraStatusCard, VaInviteCard, AssignedVaCard `components/ultra/*` `[creator-only]` |
| `/posts` | pure redirect → `/posts/create` |
| `/posts/create` — **THE PLANNER** | PostPlannerTable `components/posts/PostPlannerTable.tsx` (2604L) `[creator-only]`; PlannerSlideout `components/posts/PlannerSlideout.tsx` (3669L) `[creator-only]`; DriveUploaderInstructions, DriveReadyFolderField, PerformanceGraph, PostCalendar `components/posts/*` `[creator-only]`; TikTok/YouTube/InstagramPostSettings `components/posts/*PostSettings.tsx` `[shared within posts]`; CreatorEditorRoster `components/editor/CreatorEditorRoster.tsx` `[shared]` (cross-folder, single use); PlatformIcon `[shared]`. Internals: StatusPicker, FootageWorkflowActions, ReferenceVideoCell, EmptyStatusRow, VideoThumbnail (all `components/posts/*` single-use); PlannerSlideout composes ReferenceVideoViewer `[shared]` (also inspiration/AddToPlannerSlideout, posts/InspirationPickerPanel, posts/ReadOnlyPostDetail), InspirationPickerPanel `[DUP-SUSPECT]` |
| `/posts/[id]` — **CLICK-A-POST DETAIL** | GlassCard/Badge/Button/Spinner/DateTimePicker `[shared]`; UnlinkButton `components/campaigns/UnlinkButton.tsx` `[shared]` (also campaigns/[id]/videos/[videoId]); PostCommentThread, PostTranscriptCard, BrandFeedbackCard, AccountReconnectBanner `components/posts/*` `[creator-only]`. **Third independent "one-post detail" impl — see §3A #1.** |
| `/creators/[slug]` (public ISR) | CreatorProfileView `components/marketplace/CreatorProfileView.tsx` `[creator-only]` → renders PostThumbnail `components/posts/PostThumbnail.tsx` `[shared]` (brand/dashboard, community-view, ManualMatchPanel, CreatorTopVideosGrid, ReferenceVideoViewer) |
| `/campaigns/[id]` (largest creator fan-in, 13+ comps) | GlassCard/Spinner/DateTimePicker/VideoLinks/PlatformIcon `[shared]`; PostCard `[shared]`; InspirationSection `components/campaigns/InspirationSection.tsx` `[shared]`; CampaignStatsCard/CampaignLeaderboard/CampaignCreatorLeaderboard/CampaignFeedbackFeed/SponsoredClickStats `components/campaigns/*` (`CampaignLeaderboard` `[shared]` — also community/dashboard charts + onboarding/brand); ManualMatchPanel `components/campaigns/ManualMatchPanel.tsx` `[shared]` (brand PaymentsCreatorRoster + BrandVideoMatchingSection); CampaignAnalyticsSection `[creator-only]`; **DocumentList, BrandThemeStyle `components/brand/*` `[shared][MISFILED]`** (brand-folder comps on a creator page — see §3C); CreatorPayoutPrompt/PayoutInfoCard/CampaignIncomeOutlook `components/creator/*` `[creator-only]`; ConnectWarmupWarningModal `components/accounts/*` `[shared]` |
| `/campaigns` (1242L monolith) | GlassCard/Button/Input/Spinner/PlatformIcon `[shared]`. **`CampaignCard` + `CampaignSection` defined INLINE (~L162, ~L317)** — not extracted. See §3E. |
| `/campaigns/[id]/videos/[videoId]` | GlassCard/Badge/Spinner `[shared]`; UnlinkButton `[shared]`; **local `function PlatformIcon` (L81) `[DUP-SUSPECT]`** of `components/ui/PlatformIcon.tsx` |
| `/finances` | GlassCard/Spinner/Button/Badge/VideoLinks/DateTimePicker `[shared]`; CampaignPayEditor, PaymentControlModal, UnifiedEarningsChart `components/finances/*` `[creator-only]` |
| `/finances/video/[campaignId]/[videoId]` | GlassCard/Spinner `[shared]`; **local `const TikTokIcon` (L27) + `function PlatformIcon` (L34) `[DUP-SUSPECT]`** — near-twin of `/campaigns/[id]/videos/[videoId]`. See §3A #8. |
| `/accounts` | GlassCard/Button/Spinner/Badge/PlatformIcon `[shared]`; BatchLinkCookiesModal `components/engagement/BatchLinkCookiesModal.tsx` `[shared][MISFILED]` (also campaigns/[id]; folder = dead feature); ConnectWarmupWarningModal `[shared]` |
| `/settings` | GlassCard/Button/Input/Badge/Spinner `[shared]`; PasswordSection `components/settings/PasswordSection.tsx` `[creator-only]`; ConnectPayoutsCard `components/creator/ConnectPayoutsCard.tsx` `[shared]` (also /(dashboard)/referrals) |
| `/marketplace` | MarketplaceClient `components/marketplace/MarketplaceClient.tsx` `[creator-only]` (composes CreatorCard/PlatformGlyph/InquiryForm/ViewProfileButton). PlatformGlyph `components/marketplace/PlatformGlyph.tsx` `[shared][DUP-SUSPECT]` (VA/brand/community); ViewProfileButton `[shared]` (community/creators, the shared OrgCreatorsRoster) |
| `/onboarding` (creator wizard) | Spinner `[shared]`; WizardShell/StepCampaign/StepHashtags/StepDailyLimit/StepPay/StepAccounts/StepTour/wizard-core `components/onboarding/*` `[creator-only]`. StepPay reuses PayStructureForm; StepAccounts reuses ConnectWarmupWarningModal (good reuse) |
| `/pricing` | GlassCard/Spinner/Toggle `[shared]`; CompetitorComparisonTable `components/CompetitorComparisonTable.tsx` `[creator-only][MISFILED]` (at `components/` root); PlanEarningsBadge `components/pricing/*` `[shared]` |
| `/pricing/decide` | GlassCard/Spinner/Toggle `[shared]`; PlanEarningsBadge `[shared]`; UltraApplyButton `components/pricing/UltraApplyButton.tsx` `[creator-only]` |
| `/portfolio/[id]/keep` | KeepLiveForm `components/portfolio/KeepLiveForm.tsx` `[creator-only]`. (No `/portfolio/[id]` root page exists — only `/keep`.) |
| `/portfolio-maker` | **NO design-system components** — hand-rolled. See §3E. |
| `/portfolio-maker/create` | FormStepper `components/portfolio/FormStepper.tsx` `[creator-only]` (composes FormSteps/FormFields/AssetUploader/ConnectedAccountsPicker/DetectedBrands/usePortfolioDraft) |
| `/portfolio-maker/edit` | PortfolioEditView `components/portfolio/PortfolioEditView.tsx` `[creator-only]` |
| `/portfolio-maker/status` | StatusView `components/portfolio/StatusView.tsx` `[creator-only]` (composes LiveLogStream) |
| `/portfolio-maker/check-email` | **NO design-system components** — hand-rolled. See §3E. |
| `/inspiration` | InspirationCreatorsPage `components/inspiration/InspirationCreatorsPage.tsx` `[creator-only]` (composes AskPanel/CitationCard/PopularCreatorCard/…/EmptyState/CampaignInspirationPanel). CampaignInspirationPanel wraps `components/campaigns/InspirationSection` `[DUP-SUSPECT]`; TrendingNowSection renders AddToPlannerSlideout (2nd add-to-planner path) |
| `/engagement` | **[DEAD]** — client redirect to /dashboard (warmup-bot removed 2026-07-12; the rest of the in-app warmup product removed 2026-08-08 — the stub is kept only so stale bookmarks don't 404) |
| `/tools` | CreatorToolsHub `components/creator/CreatorToolsHub.tsx` `[creator-only]`; Spinner `[shared]` |
| `/(dashboard)/referrals` | GlassCard/Button/Badge/Spinner `[shared]`; ConnectPayoutsCard `[shared]` |
| `/preview` | GlassCard `[shared]` — internal design-preview index (133L); `/preview/*` children unexplored |
| `/reconcile` | GlassCard/Spinner/Button `[shared]` — self-contained utility (321L) |
| `/retry-result` | **NO shared components — by design** (public, logged-out, shell-less; documented in-file) |
| `/video-feedback` | VideoFeedback `components/sapient/VideoFeedback.tsx` `[creator-only]` |

### 2.2 Brand

| Route (file) | Renders (path — classification) |
|---|---|
| `/brand/dashboard` (bespoke colocated `app/brand/dashboard/*.tsx`, ~9 files) | GlassCard/Button `[shared]`; WindowedCreatorLeaderboard `components/leaderboard/*` `[shared]`; AlertNotificationStrip `components/alerts/*` `[shared]`; BrandOverviewSection `app/brand/dashboard/BrandOverviewSection.tsx` `[shared:brand,community][DUP-SUSPECT]` (variant="community"; twin of WorkspaceOverviewTiles — §3A #9); BrandTopVideosSection, BrandTopCreatorsSection, CostPerDownloadTile, LatestPostsSection, PostingCalendarSection `app/brand/dashboard/*` `[brand-only]` (LatestPosts uses PostThumbnail; PostingCalendar wraps MonthPostingCalendar). **Does NOT use `components/workspace/dashboard/*` primitives — the outlier. See §3A #9.** |
| `/brand/approvals` | ApprovalQueue → ApprovalCard `components/brand/approvals/*` `[brand-only][DUP-SUSPECT]` (VaBrandApprovalCard was "Forked from" it — §3A #2) |
| `/brand/alerts` | AlertsPageClient `components/alerts/AlertsPageClient.tsx` `[shared]` → AlertCard/AlertsPagination/AlertsDiscordCard; AlertsDiscordCard → MessagingSettingsCard/MessagingIntegrationCard/DiscordManualSetup/SharedFeedbackChannelPicker/ChannelMappingTable `components/brand/messaging/*` `[brand-only]` (reachable only transitively via alerts) |
| `/brand/course` | **11-line re-export of `@/app/community/course/page`** — `[shared]` (NOT a stub — see §5). |
| `/brand/roadmap` | **11-line re-export of `@/app/community/roadmap/page`** — `[shared]` (NOT a stub — see §5). |
| `/brand/creators` | OrgInviteCreatorsCard `components/org/OrgInviteCreatorsCard.tsx` `[shared:brand,community]` (§3A #6 — **DONE**, replaced the InviteCreatorsCard/CommunityInviteCard fork, both now deleted); CreatorsViewToggle `components/org/CreatorsViewToggle.tsx` `[shared:brand,community]`; **OrgCreatorsRoster `components/org/OrgCreatorsRoster.tsx` `[shared:brand,community]`** (§3A #7 — **DONE**; replaced BrandCreatorsLeaderboard, now deleted. Money rides `showEarnings`, which only this page passes); CreatorRankBadge `components/org/CreatorRankBadge.tsx` `[shared:brand,community]`; RemoveCreatorDialog `[shared:brand,community]`; ImpersonationBanner/useImpersonation `components/ImpersonationBanner.tsx` `[shared]` |
| `/brand/creators/[id]` | CreatorCadenceSection `components/charts/*` `[brand-only]`; CreatorTopVideosGrid `components/creator/*` `[shared:brand,creator,community]`; BrandVideoMatchingSection (BrandMatchingLibrary) `components/brand/*` `[brand-only]` (wraps ManualMatchPanel `[shared]`); CreatorPayoutInfoCard/CreatorPaymentCustomizeCard/CreatorDigestToggleCard `components/brand/*` `[brand-only]`; **CreatorWeeklyGoalEditor `components/community/CreatorWeeklyGoalEditor.tsx` `[shared:brand,community][MISFILED]`** (§3C) |
| `/brand/payments` (**2203L page.tsx** — outlier, logic not delegated) | PayNowModal/BrandFundingSection/PaymentsCreatorRoster/AddPaymentModal/CycleFundsCheck `components/brand/*` `[brand-only]` (PaymentsCreatorRoster embeds ManualMatchPanel); DaysOfMonthPicker `components/brand/DaysOfMonthPicker.tsx` `[shared:brand]` (also /brand/settings); ui/Badge/Button/Input/Modal/Spinner `[shared]` |
| `/brand/settings` | ApprovalModeCard `components/brand/approval/*` `[brand-only]`; CreatorAlertEmailCard `[shared:brand,community]`, CreatorAccountCard `[shared]` `components/settings/*` (generic folder); DaysOfMonthPicker `[shared:brand]`; Toggle `[shared]` |
| `/brand/team` | OrgTeamCard `components/org/OrgTeamCard.tsx` `[shared:brand,community]` (§3A #5 — **DONE**; the 434L inline fork is gone, and the card renders ShareableInviteLink `components/team/ShareableInviteLink.tsx` `[shared:brand,community]` itself); EditorManager `components/editor/EditorManager.tsx` `[shared:brand,community,editor][DUP-SUSPECT]` (mirrors VaManager); VaManager `components/va/VaManager.tsx` `[shared:brand,community][DUP-SUSPECT]` (→ VaShiftEditor `[brand-only]`) |
| `/brand/team/editors` | LeaderEditorOverviewView `components/team/*` `[shared:brand,community]` → AssignedPersonGrid/AssignedPersonCard `[shared:brand,editor,va]`, WorkspacePeriodTabs/WorkspaceOverviewTiles `[shared:brand,editor,va]` |
| `/brand/team/editors/[editorId]` | LeaderEditorDetailView `[shared:brand,community]` → VideoThumbnail `[shared]`, WorkspacePeriodTabs/WorkspaceOverviewTiles `[shared]`, ReadOnlyPostDetail `components/posts/ReadOnlyPostDetail.tsx` `[shared:brand,editor]` (good reuse), CompletedVideosSection `[brand-only]` |
| `/brand/team/va` | LeaderVaOverviewView `[shared:brand,community]` → AssignedPersonGrid/WorkspacePeriodTabs/WorkspaceOverviewTiles `[shared]` |
| `/brand/team/va/[vaId]` | LeaderVaDetailView `[shared:brand,community]` → WorkspacePeriodTabs/WorkspaceOverviewTiles `[shared]` (no video-detail section — legitimately leaner) |
| `/onboarding/brand` (**2615L driver.js product tour**) | TikTokIcon/Spinner/GlassCard/Button `[shared]` **only** (charts/UI mocked inline). WiseOnboardingWizard `[DEAD]`. **Side classification was contested — snapshot confirms brand. See §5.** |
| `/login/brand` (+layout) | AuthShell/AuthCard/AuthDivider/GoogleAuthButton `components/auth/AuthShell.tsx` `[shared]`; ui/Button/Input `[shared]`. 2FA state machine inline — §3A #4. |
| `/register/brand` (+layout) | AuthShell/AuthCard `[shared]`; ui/Button/Input `[shared]` |

### 2.3 Editor

| Route (file) | Renders (path — classification) |
|---|---|
| `/editor` | redirect → /editor/dashboard |
| `/editor/dashboard` | EditorDashboardView `components/workspace/dashboard/EditorDashboardView.tsx` `[editor-only]` wrapper built from `[shared:editor,va]` primitives: AssignedPersonGrid `[shared:brand,editor,va]`, WorkspacePeriodTabs/WorkspaceOverviewTiles/WorkspacePersonBreakdown/WorkspaceActivityFeed/WorkspaceQueueBars `[shared:editor,va]`, ReadOnlyPostDetail `[shared:brand,editor]`, PlannerViewerBoard `components/posts/PlannerViewerBoard.tsx` `[shared:editor,va]` (merged in 2026-08-14 from the retired `/editor/overall`). **The model brand/dashboard should follow (§3F).** |
| `/editor/queue` | EditorQueueView `components/editor/EditorQueueView.tsx` `[editor-only]`; GlassCard/Spinner `[shared]`. **NOT a post-approval surface** (task-claim queue) — see §5 / §4. |
| `/editor/overall` | RETIRED 2026-08-14 — redirects to `/editor/dashboard` (content merged there; the nav no longer links here, kept as a redirect so old links don't 404). |
| `/editor/assignments` (head-editor) | EditorManager `[shared:brand,community,editor]` |
| `/editor/[creatorId]` | PlannerViewerBoard `[shared:editor,va]`; DriveFoldersCard `components/editor/DriveFoldersCard.tsx` `[editor-only]`; WorkspacePersonStatsBand `[shared:editor,va]`; GlassCard/Spinner `[shared]` |

### 2.4 VA

| Route (file) | Renders (path — classification) |
|---|---|
| `/va` | redirect → /va/approvals |
| `/va/dashboard` | VaDashboardView `components/workspace/dashboard/VaDashboardView.tsx` `[va-only]` — VaShiftCard `components/workspace/dashboard/VaShiftCard.tsx` `[va-only]` + AssignedPersonGrid `[shared]`. **2026-08-08: the six workspace primitives (tiles/trend/breakdown/queue-bars/activity) were WARMUP metrics and went with the in-app warmup product** — this view is now the VA's shift + their creators. §3F. |
| `/va/approvals` | VaApprovalQueue `[va-only]` → VaBrandApprovalCard `components/va/VaBrandApprovalCard.tsx` `[va-only][DUP-SUSPECT]` ("Forked from" ApprovalCard — §3A #2) |
| ~~`/va/overall`~~ | **DELETED 2026-08-08** — its four tiles were warmup counts. |
| ~~`/va/today`~~ (was the VA home) | **DELETED 2026-08-08** — the per-post warmup runsheet. VaRunsheetHero/VaRunsheetList/VaRunsheetAgenda/RunsheetTaskRow/VaCalendarSubscribeCard went with it. `/va/approvals` is the VA home now. |
| ~~`/va/warmup`~~ | **DELETED 2026-08-08** — the daily human warmup queue (WarmupTaskRow). |
| `/va/[creatorId]` | PlannerViewerBoard `[shared:editor,va]`; WorkspacePersonStatsBand `[shared:editor,va]`; GlassCard/Spinner `[shared]` |
| ~~`/va/[creatorId]/warmup`~~ | **DELETED 2026-08-08** — per-student warmup tasks. |

### 2.5 Community

| Route (file) | Renders (path — classification) |
|---|---|
| `/community` (layout guard) | BrandThemeInjector `components/brand/BrandThemeInjector.tsx` `[shared:community,brand]`; AccessCheckFailedCard/VerifyingAccessScreen `components/access/ImpersonationGuardStates.tsx` `[shared:community,brand,va,editor]` |
| `/community/dashboard` | DashboardCharts `app/community/dashboard/charts/DashboardCharts.tsx` `[shared:community,brand]` (brand cross-imports); CreatorShareSection, BrandOverviewSection, BrandTopVideos, LatestPostsSection `app/brand/dashboard/*` `[shared:community,brand]` (community cross-imports brand-owned files); WindowedCreatorLeaderboard, AlertNotificationStrip `[shared]`; CommunityRoadmapOverview, EditorProductivitySection `components/community/*` `[community-only]` |
| `/community/team` | OrgTeamCard `components/org/OrgTeamCard.tsx` `[shared:brand,community]` (§3A #5 — **DONE**; replaced CommunityLeadersCard, now deleted); EditorManager, VaManager `[shared:community,brand]` |
| `/community/team/editors` (+`[editorId]`) | LeaderEditorOverviewView / LeaderEditorDetailView `[shared:community,brand]` |
| `/community/team/va` (+`[vaId]`) | LeaderVaOverviewView / LeaderVaDetailView `[shared:community,brand]` |
| `/community/creators` | OrgInviteCreatorsCard `components/org/OrgInviteCreatorsCard.tsx` `[shared:brand,community]` (§3A #6 — **DONE**; replaced CommunityInviteCard, now deleted); CreatorsViewToggle `[shared:brand,community]`; **OrgCreatorsRoster `components/org/OrgCreatorsRoster.tsx` `[shared:brand,community]`** (§3A #7 — **DONE**; replaced this page's own inline card grid. `showEarnings` is deliberately NOT passed — money-free, CR-8); CreatorRankBadge `components/org/CreatorRankBadge.tsx` `[shared:brand,community]`; RemoveCreatorDialog `[shared]`; ViewProfileButton `[shared]`; useImpersonation `[shared]` |
| `/community/creators/[id]` | CreatorTopVideosGrid `[shared:community,brand]`; MemberRoadmapProgressCard/CreatorTodoEditor/CreatorInfoCard `components/community/*` `[community-only]`; CreatorWeeklyGoalEditor `[shared:community,brand][MISFILED]` |
| `/community/settings` | CreatorAlertEmailCard `[shared:community,brand]`; own inline profile/logo/color form; GlassCard/Button/Input/Spinner/Toggle `[shared]`. (Odd: logo PATCHes `/api/brand/logo` even from community — flag.) |
| `/community/alerts` | AlertsPageClient variant="community" `[shared]` |
| `/community/leaderboard` | CreatorLeaderboard `components/leaderboard/CreatorLeaderboard.tsx` `[shared]` (brand/dashboard, campaigns/[id], community/dashboard); CommunityLeaderboard `app/community/CommunityLeaderboard.tsx` `[community-only]` (wraps RankedCreatorRows `[shared]`) |
| `/community/roadmap` | self-contained 556L inline builder — **IS the shared unit** (brand re-exports it) |
| `/community/course` | self-contained inline course builder — **IS the shared unit** (brand re-exports it) |
| ~~`/community/warmup-qa`~~ | **DELETED 2026-08-08** — the leader's warmup add-on / bot-toggle QA surface. |
| `/community/login` (public) | AuthShell/AuthCard `[shared]` (all 5 auth entries); Button/Input `[shared]`. **2FA logic inline — §3A #4.** |
| `/community/view/[creatorId]` | GlassCard/Spinner `[shared]`; ViewAsCreatorClient (route-local) |
| `/community-view/[communityId]` (creator-facing, LIVE — linked from `app/campaigns/page.tsx:178`) | CommunityMemberTabs `components/community/CommunityMemberTabs.tsx` (→ MemberCourseView/MemberRoadmapView/MemberTodoView/MemberWeeklyGoalsView); BrandThemeStyle `[shared]`; MemberLeaderboardClient + charts reuse `@/app/community/dashboard/charts/*` `[shared]`. MemberWeeklyGoalsView → MyWeeklyGoalsCard (also CreatorWorkspaceHub — see §3C) |
| `/communities/[id]` (387L) | GlassCard/Spinner `[shared]` only; everything else page-local. **[DEAD] — superseded by `/community-view/[communityId]`; no live link found. See §3B.** |

### 2.6 Admin

| Route (file) | Renders (path — classification) |
|---|---|
| `/admin` (919L, tabbed) + layout | AdminStatsTab/AdminManageTab/AdminCampaignsTab/AdminSettingsTab/AdminReferralsTab/AdminCostsTab/AdminFeedbackTab/AdminBrandBillingTab/AdminInspirationTab/AdminPortfolioBuilderTab/AdminSystemHealthTab/AdminUltraTab/AdminNav `app/admin/components/*` `[admin-only]`. layout = bare Metadata export. |
| `/admin/leads` | fully self-contained (0 `@/` imports) `[admin-only]` |
| `/admin/portfolio-brands` | fully self-contained (0 `@/` imports) `[admin-only]` |
| `/admin/portfolios` | self-contained; portfolio-builder sub-views `app/admin/components/portfolio-builder/*`. Exceptions: PortfolioDetail → LiveLogStream `[shared]`; PortfolioEditForm → FormStepper + usePortfolioDraft `[shared]`; SettingsSection → Toggle `[shared]` |

Admin has **no shared layout/nav** and no cross-feature dup with brand/community — every admin tab imports only generic `components/ui/*`. Admin chrome lives in `app/admin/components/AdminUI.tsx` (which rolls its own `StatCard` — §3D).

### 2.7 Auth / Onboarding

| Route (file) | Renders (path — classification) |
|---|---|
| `/login`, `/login/brand`, `/register`, `/register/brand`, `/community/login` | AuthShell/AuthCard `components/auth/AuthShell.tsx` + Button + Input `[shared]` — all 5 unified on the shell. **But the 2FA login LOGIC is re-implemented 3× (login / login/brand / community/login) — §3A #4.** |
| `/forgot-password` (+layout) | GlassCard/Button/Input `[shared]` (standalone card, no AuthShell — minor inconsistency) |
| `/onboarding` (creator wizard) | WizardShell/Step*/wizard-core `components/onboarding/*` `[creator-only]` (see §2.1) |
| `/onboarding/brand` | brand driver.js tour (see §2.2) — zero `components/onboarding/*` reuse |
| `/invite/[code]` | GlassCard/Button `[shared]`; InviteLandingCard `components/invites/InviteLandingCard.tsx` `[shared]` |
| `/invites/[token]` | InviteLandingCard `[shared]`; PendingInviteResolver `components/invites/PendingInviteResolver.tsx`. **The reuse baseline the other invite pages ignore.** |
| `/team-invite/[token]` (398L inline) | GlassCard/Button `[shared]` only — **no InviteLandingCard `[DUP-SUSPECT]`** (§3A #10) |
| `/va-invite/[token]` (171L inline) | inline JSX only — **3rd independent invite-accept impl `[DUP-SUSPECT]`** (§3A #10) |
| `/data-deletion-status`, `/privacy`, `/terms` | fully static, no `@/` imports |
| `/pricing`, `/pricing/decide` | see §2.1 |

> Note: `/invite/[code]` (singular/code) and `/invites/[token]` (plural/token) are treated as two distinct routes across the source passes; both use InviteLandingCard. Confirm they are genuinely separate routes (see §5).

### 2.8 Fable

| Route (file) | Renders (path — classification) |
|---|---|
| `/fable`, `/fable/guide` (+layout) | ChannelSection/DepthSection/DropletSection/FableFooter/FableNav/GrindMarquee/HeroSection/PoolsSection/HeroCanvasLoader/FableGrain `components/fable/*` `[fable-only]` — self-contained, zero cross-import. (`RippleField` name inside HeroCanvas is a false-positive collision with `components/auth/RippleField`, not a dup.) |

### 2.9 Shared Library

**`components/ui` (16 files — canonical primitive library):**

| Component | Purpose / props | Importers |
|---|---|---|
| GlassCard | canonical card/surface; `variant: surface\|glass` | **128** — every side (most-reused component) |
| Button | only button primitive; `variant`, `size`, `isLoading`, `allowDuringImpersonation` | **75** — every side |
| Spinner | loading; `size` | **78** — every side |
| PlatformIcon | TikTok/IG/FB/YouTube glyphs | **37** — all sides (the canonical platform icon) |
| Badge | status pill; 5 variants | 26 |
| Input | text input w/ icon/error/label/password-reveal | 24 |
| Toggle | canonical switch; docblock: "Do NOT create new toggle implementations"; `tone`, `size` | 17 |
| Modal | dialog; `isOpen/onClose/title/size` | 9 |
| DateTimePicker | canonical scheduler control (+ DateField wrapper for date-only) | campaigns/finances/posts |
| Toast / ToastWrapper | backed by `lib/toast-context` `useToast()` (72 hook users); mounted once by AppLayout | — |
| VideoLinks | IG/TikTok "view post" links | campaigns/finances |
| SlideoutPanel | right drawer w/ stacking `layer` | posts/inspiration/campaigns |
| Confetti | 1 file (app/dashboard) — narrow | 1 |
| DateField | date-only wrapper over DateTimePicker | community only |
| HexColorInput | hex field + swatch | admin only |

**Other shared folders:**
- `components/providers/AuthProvider.tsx` — SessionProvider wrapper, mounted once (root). (Folder is plural but holds one file — Toast/Theme/PlanStatus providers live in `lib/`.)
- `components/help/*` — HelpWidget (mounted once via AppLayout) → HelpChat, FeedbackForm.
- `components/notifications/NotificationInbox.tsx` — bell for **editor/va** (via WorkspaceShell). Twin of `GlobalNotificationBell` (creator/brand/community) — §3A #12.
- `components/alerts/*` — AlertsPageClient `[shared:brand,community]`; AlertNotificationStrip `[shared]`; AlertCard (hand-rolls card chrome — §3A #13); AlertRoutingMatrix (hand-rolls toggle — §3A #13).
- `components/settings/*` — CreatorAccountCard `[shared]` (brand only today), CreatorAlertEmailCard `[shared:brand,community]`, PasswordSection `[creator-only]`.
- `components/charts/*` — CreatorCadenceSection `[brand-only]`, MonthPostingCalendar `[brand-only]`, PostingCadenceCalendar (documented-reusable but only self-consumed so far).
- `components/sapient/*` — Brain3D `[shared]` (landing + VideoFeedback), ScanResults, VideoFeedback; BrainViz `[DEAD]`, TimelineChart `[DEAD]`.
- `components/landing/InteractiveDemo.tsx` (1097L) — app/page.tsx only, single-use.
- `components/workspace/*` — AssignedPersonCard (→ Grid only), AssignedPersonGrid `[shared:brand,editor,va]`, WorkspaceAssigneeNav `[shared:editor,va]`, PerformanceStrip `[DEAD]`; `components/workspace/dashboard/*` (12 files) — editor/va dashboard views; **WorkspaceOverviewTiles is the de facto canonical stat tile but is scoped to workspace/ (not promoted to ui/) — §3D.**
- `components/leaderboard/*` (5 files) — CreatorLeaderboard/RankedCreatorRows/WindowedCreatorLeaderboard/shared.tsx/format.ts — **well-factored shared layer, zero dup. The model (§3F).**

### 2.10 Nav / Layout (`components/layout/*`)

| Component (LoC) | Serves | Live? |
|---|---|---|
| AppLayout (361) | creator + brand + community root shell (Sidebar, ToastProvider/Wrapper, TrialGate, ReconcileGate, GlobalNotificationBell, HelpWidget, PendingInviteResolver, impersonation banners) | **LIVE** |
| Sidebar (914) | creator + brand + community (branches on `isBrand`/`isCommunity`/`orgType`/role) | **LIVE** |
| WorkspaceShell (206) | editor + va ("MONEY-FREE" shell) — **duplicates ~80L of AppLayout chrome `[DUP-SUSPECT]` (§3A #11)** | **LIVE** |
| WorkspaceSidebar (448) | editor + va | **LIVE** |
| WorkspaceAssigneeNav | editor + va nested-assignee nav | **LIVE** |
| TrialGate / ReconcileGate | plan gates inside AppLayout (Trial skips brand) | **LIVE** (1 importer each) |
| GlobalNotificationBell | creator/brand/community bell (twin of NotificationInbox — §3A #12) | **LIVE** |
| BrandSidebar (256) | nominally brand — 0 real importers (`brandNavigation` superseded by Sidebar's `isBrand` branch) | **[DEAD]** |

---

## §3 Reuse & Dedup Plan

Effort **S/M/L**, Impact **High/Med/Low**.

### A. Confirmed duplicates to COLLAPSE

| # | Duplicate set (paths) | Recommendation | Effort | Impact |
|---|---|---|---|---|
| 1 | **Post-detail trio**: `components/posts/PlannerSlideout.tsx` (3669L, creator edit) ⇄ `components/posts/ReadOnlyPostDetail.tsx` (185L, VA/editor/brand read) ⇄ `app/posts/[id]/page.tsx` (bespoke "click-a-post" layout) | **DOWNGRADED (map-verify, source-checked):** the three do NOT collapse. `app/posts/[id]` is a money/metrics/comments superset (live per-platform metrics, posting logs, engagement sessions, reschedule/unlink/delete, `PostCommentThread`+`PostTranscriptCard`+`BrandFeedbackCard`+`AccountReconnectBanner`, `DollarSign`-visible); `ReadOnlyPostDetail` is deliberately money-free/write-free by design — its own docstring: "the sanctioned fallback... after PlannerSlideout was assessed as too money-coupled to safely reuse in read-only mode." They share only ui/ primitives — `BrandFeedbackCard` is NOT actually shared (imported only by `app/posts/[id]`, contra the original claim). Realistic win: extract a NARROW shared media/caption/script/reference block (ReadOnlyPostDetail already approximates it); do NOT attempt to unify the three containers. No longer "headline finding." | L | ~~High~~ **Med** |
| 2 | `components/brand/approvals/ApprovalCard.tsx` ⇄ `components/va/VaBrandApprovalCard.tsx` (header says "Forked from" the former) | Extract `PostApprovalCard` (video preview + creator/campaign/time/platform/caption + decision-button row) parameterized by actions/labels; brand supplies reject-reason, VA supplies brand-sponsored chip + send-to-brand. Note: `/editor/queue` is NOT the 3rd leg (§5) — confirmed a duo. **CONFIRMED-COLLAPSIBLE (map-verify)** — target `PostApprovalCard`: data adapter (creator/platforms/caption/video getters) + injected decision config (label/icon/confirm-copy/callback) + optional slots (brand chip, send-to-brand). No auth risk — both presentational; parent owns network + optimistic drop. | M | High |
| 3 | `components/va/VaManager.tsx` ⇄ `components/editor/EditorManager.tsx` (EditorManager: "Mirrors VaManager") | Factor a generic `StaffManager<TPerson>`; inject editor's many-to-many assignment vs VA's capped-at-3 single-VA-per-creator rule as a strategy prop. **CONFIRMED-COLLAPSIBLE (map-verify)** — target `StaffManager<TPerson>` with a strategy prop (cap/single vs uncapped/many) + optional slots (VA shift editor, editor preferences). Money-free both sides — low risk. | M | Med |
| 4 | **3-way login 2FA**: `app/login/page.tsx` (creator) ⇄ `app/login/brand/page.tsx` ⇄ `app/community/login/page.tsx` — shell (AuthShell/AuthCard/RippleField) IS shared, the `signIn/startTwoFactor/verifyTwoFactorCode/error` state machine is re-implemented 3× | Extract a `useTwoFactorLogin` hook or `LoginForm` parameterized by copy + callbackUrl + redirect-branch. **CONFIRMED for shell+2FA machine (map-verify); AUTH-SENSITIVE** — the post-auth `completeSignIn`/redirect/role branch MUST stay per-surface via an injected callback (creator: BRAND-reject + VA/editor/coaching routing, richest branch; brand: role!=="BRAND" reject + fixed `/brand/dashboard` redirect, no callbackUrl; community: deliberately NO role check — a unified merge that inherits the brand rejection would lock out community leaders, who legitimately hold session role BRAND). Requires the auth-seam verifier panel before merge. | M | High |
| 5 | `components/community/CommunityLeadersCard.tsx` ⇄ `app/brand/team/page.tsx` (434L inline) — identical state shape, icons, fetch pattern; brand/team even had a code comment referencing CommunityLeadersCard's `viewerRole` | **DONE** — both sides now render `components/org/OrgTeamCard.tsx` (`orgKind: "brand" \| "community"`, the components/org/CreatorTracker precedent); CommunityLeadersCard is deleted. NOTE the map's original advice to "preserve brand's `currentUserRole==="BRAND"` owner-acceptance" was WRONG and was deliberately NOT followed: `requireOrgSession` caps an org account's effective `teamRole` OWNER→MANAGER while a preview-role cookie is live, and every mutation route gates on that capped role, so the `role === "BRAND"` shortcut showed owner-only controls the API would 403. The card trusts the server-resolved `viewerRole` ONLY. | M | High |
| 6 | `components/community/CommunityInviteCard.tsx` (353L) ⇄ `components/brand/InviteCreatorsCard.tsx` (177L) — same invite-via-code/link/email feature, never cross-imported, 2× size | **DONE** — one component, `components/org/OrgInviteCreatorsCard.tsx` (`orgKind` branches on the API path + the org noun only); both forks and `InviteCreatorModal` are deleted. The structural divergence the map flagged resolved in the community card's favour: the brand side GAINED the always-open layout, the inline email form and the sent-invites list (a brand owner previously could not see a pending invite). The one real difference kept is where the shareable code comes from — the brand's lives on its campaign row, so that side takes a second parallel GET. | M | Med |
| 7 | Community `/community/creators` card grid (was an inline `<table>`) ⇄ `components/brand/BrandCreatorsLeaderboard.tsx` — same sortable-roster-with-actions UI built twice | **DONE — one component, `components/org/OrgCreatorsRoster.tsx`; BrandCreatorsLeaderboard deleted.** The blocker was real and was removed FIRST: the two roster PAYLOADS were mirror images (brand had email/username/joinedAt/money/publicProfileUrl and no about/handles/portfolio/deals; community the inverse), so neither container could render the other's data. Both routes now build every row through the shared `lib/org/roster-row.ts` builder, so the key sets match by construction. The card grid won the container because it can host BOTH sides' content (About, @handle chips, portfolio, deal chips) while a 1080px metrics table cannot; every brand-table affordance came with it (rank badge, real name link + identity subline, avg/video, Total Paid + CPM, View profile, modifier-click/drag exclusions, the money sort dimensions). The ONLY sanctioned divergence is money (Total Paid / CPM, CR-8), named once in `BRAND_ONLY_MONEY_COLUMNS` / `BRAND_ONLY_MONEY_SORT_KEYS` / `BRAND_ONLY_MONEY_FIELDS`. The retired `it.todo` is REPLACED by a behavioural guard that renders BOTH real pages over the same rows and compares their affordance sets (`__tests__/components/CreatorsRosterParity.component.test.tsx`), plus a payload guard that runs BOTH real handlers (`app/api/__tests__/roster-payload-parity.test.ts`). | M | Med |
| 8 | **4× platform icon**: `components/ui/PlatformIcon.tsx` (canonical, 37 users — actually a SET of named glyph components, not a dispatcher) + `components/marketplace/PlatformGlyph.tsx` (34L, VA/brand/community) + hand-rolled `PlatformIcon` in `app/campaigns/[id]/videos/[videoId]/page.tsx:81` + `app/finances/video/[campaignId]/[videoId]/page.tsx:34` (both also inline-duplicate the TikTok SVG path verbatim, L71-75 / L27-32) | **CORRECTED (map-verify):** `marketplace/PlatformGlyph` is NOT a dup and has no label (returns bare `<Icon className/>`) — it is the clean dispatcher to GENERALIZE FROM, not to kill. Build a single `<PlatformIcon platform=…>` dispatcher in `components/ui/` from it; replace both inline dispatchers; delete the 2 verbatim inline TikTok SVG copies. Bonus correction: the 2 video pages use lucide outline `Youtube` where ui/PlatformIcon.YouTubeIcon is the branded glyph — a real visual inconsistency, not just a dup. **`components/campaigns/UnifiedVideoCard.tsx` is itself DEAD (0 importers) and unified-case-only — do NOT wire it in as the fix here; moved to §3B.** | S–M | Med |
| 9 | `app/brand/dashboard/BrandOverviewSection.tsx` ⇄ `components/workspace/dashboard/WorkspaceOverviewTiles.tsx` — brand reimplements the tile band editor/va/community share (BrandOverviewSection was already generalized once to `variant="community"`) | Add `variant="brand"` the same way, retire the bespoke brand tile/section family. **Highest-leverage single change** ("pull brand onto Workspace* primitives"). | L | High |
| 10 | **3× invite-acceptance**: `app/invites/[token]/page.tsx` (uses InviteLandingCard) ⇄ `app/team-invite/[token]/page.tsx` (398L inline) ⇄ `app/va-invite/[token]/page.tsx` (171L inline) | Generalize InviteLandingCard/PendingInviteResolver to cover the staff register+2FA-code flow; converge all three. | M | Med |
| 11 | `components/layout/WorkspaceShell.tsx` ⇄ `components/layout/AppLayout.tsx` — ~80L of mobile-topbar/backdrop/collapse/localStorage logic copied (AppLayout L54-83/254-320 vs WorkspaceShell L55-84/88-163) | Extract a shared `AppShellChrome`; both shells wrap it with their own sidebar. | M | Med |
| 12 | `components/layout/GlobalNotificationBell.tsx` (creator/brand/community) ⇄ `components/notifications/NotificationInbox.tsx` (editor/va) — same "unread bell" job, disjoint sides, different data sources | Layout team decides whether to unify behind one bell + a data-source prop. | M | Low |
| 13 | **Hand-rolled toggle / surface-card**: `components/alerts/AlertRoutingMatrix.tsx:338-354` re-rolls a `role="switch"` toggle (contradicts Toggle's own docblock); `components/alerts/AlertCard.tsx:160` re-rolls `surface-card …` chrome instead of `<GlassCard variant="surface">` (loses the entrance animation) | Replace with `components/ui/Toggle.tsx` and `<GlassCard>`. | S | Low |
| 14 | `components/posts/PostPlannerTable.tsx` (2604L, editable) ⇄ `components/posts/PlannerViewerBoard.tsx` (726L, read-only) — PlannerViewerBoard's own comment: "the viewer-mode branch of PostPlannerTable… SAME grouping… READ-ONLY". Share `lib/planner/grouping` already; dup is at the render layer | Extract the shared table-shell/phase-grouping JSX, parameterize by a read-only flag. **CONFIRMED-COLLAPSIBLE (map-verify)** — both already import `groupPosts` from `@/lib/planner/grouping` and call it at the same call site; PlannerViewerBoard's docstring states it IS "the viewer-mode branch of PostPlannerTable … READ-ONLY and money-safe." They already share `groupPosts` — the dup is purely the table-shell/phase-pill render JSX. PostPlannerTable additionally carries `@dnd-kit` drag/drop the viewer omits — keep effort at L. | L | Med |
| 15 | `components/posts/InspirationPickerPanel.tsx` (comments "mirrors InspirationSection" ×2) ⇄ `components/campaigns/InspirationSection.tsx`; and the 2 add-to-planner entry points `components/inspiration/AddToPlannerSlideout.tsx` ⇄ `components/posts/InspirationPickerPanel.tsx` | Make InspirationPickerPanel compose InspirationSection (or extract the add-source-and-poll hook both use); converge the two add-to-planner slideouts. `CampaignInspirationPanel` already wraps InspirationSection correctly — follow it. | M | Med |

### B. DEAD code to delete

Each: **verify no feature-flag / dynamic-string (`import()`, string-built path) import first** — importer counts here are grep heuristics.

| Path | LoC | Note |
|---|---|---|
| `components/layout/BrandSidebar.tsx` | 256 | superseded by Sidebar's `isBrand` branch; owner-suspected, confirmed |
| `components/brand/Leaderboard.tsx` | — | predecessor of the retired BrandCreatorsLeaderboard ("merged two cards"); superseded by the shared `components/org/OrgCreatorsRoster.tsx` |
| `components/brand/WiseOnboardingWizard.tsx` | — | 0 importers repo-wide |
| `components/sapient/BrainViz.tsx` | — | superseded by Brain3D |
| `components/sapient/TimelineChart.tsx` | — | ScanResults reimplemented its own timeline |
| `components/workspace/PerformanceStrip.tsx` | — | 0 importers |
| `components/posts/PostPlanner.tsx` | 1306 | superseded by PostPlannerTable. **CORRECTED (map-verify):** the map's stated reason ("only an old test references it") is WRONG — word-boundary grep found only the definition + a doc comment; NO test references it. Fully orphaned, still safe to delete. |
| `components/posts/VideoUploadSection.tsx` | — | **CORRECTED (map-verify):** map said "only a logic-extracted test file" — no file, test or otherwise, references it. Fully orphaned. |
| `components/posts/BatchDriveModal.tsx` | 464 | **CORRECTED (map-verify):** map said "only a pure-logic test file references it" — no such reference exists. Fully orphaned. |
| `components/campaigns/UnifiedVideoCard.tsx` | — | **ADDED (map-verify):** ZERO importers repo-wide — unwired/dead. Load-bearing for §3A #8: the original map proposed "wire it in" as the platform-icon fix, but it's dead AND handles only the unified case (not standalone) — not a drop-in. |
| `app/communities/[id]/page.tsx` | 387 | superseded by `/community-view/[communityId]`; no live link (campaigns/page.tsx:178 links only `/community-view/`). **CARVE-OUT (map-verify): the PAGE is dead, but the sibling API route `app/api/communities/[id]/route.ts` is LIVE** — fetched by the page itself (page.tsx:269) AND referenced as `apiPath` by `app/community/CommunityLeaderboard.tsx:15` + member-view types, with its own passing test suite (`app/api/communities/[id]/__tests__/money-privacy.test.ts`). **Delete the PAGE only — do not touch the API route** without separately confirming no live caller feeds that `apiPath`. |

> **PRE-CHECK before deleting any §3B item:** grep `middleware.ts` and `next.config.*` for each basename first — string-built/dynamic-import paths would not show up in the ordinary import grep this table is based on. No dynamic/lazy/string-path importer was found for any candidate in the map-verify pass (the only `dynamic(import())` hit near this area targets `./charts/MemberDashboardCharts`, unrelated), but middleware/next.config specifically were not checked — do not skip this step.

### C. MISFILED to relocate (move, don't rewrite)

| Component(s) | Current folder | Actual usage → suggested home | Effort | Impact |
|---|---|---|---|---|
| CreatorTodoCard, MyTodosCard, MyWeeklyGoalsCard, RoadmapJourneyTrack, RoadmapNextUpCard, AssignedWeeklyGoalsCard (6) | `components/community/` | consumed by `components/creator/CreatorWorkspaceHub.tsx` / `CreatorOnboardingRoadmapCard.tsx` — creator-workspace, not community-leader → `components/creator-workspace/` or `components/goals/` | S | Med |
| DocumentList, BrandThemeStyle | `components/brand/` | rendered by creator `app/campaigns/[id]/page.tsx` (BrandThemeStyle also community-view) → neutral `components/campaigns/` or `components/shared/` | S | Low |
| CreatorWeeklyGoalEditor | `components/community/` | true cross-side reuse (community + `brand/creators/[id]`) → cross-family home reflecting brand+community ownership | S | Low |

> Also minor: `components/settings/{CreatorAccountCard,CreatorAlertEmailCard}` are cross-role in a generic folder; `components/CompetitorComparisonTable.tsx` sits at `components/` root (should be `components/pricing/`); `components/engagement/BatchLinkCookiesModal.tsx` lives in a now-dead feature folder but is used by accounts + campaigns.

### D. MISSING shared primitives to create

| Job | Build | Source to generalize from | Effort | Impact |
|---|---|---|---|---|
| stat / metric tile | `components/ui/StatCard.tsx` | generalize `components/workspace/dashboard/WorkspaceOverviewTiles.tsx` (admin AdminUI StatCard, community, referrals each rolled their own) | M | High |
| data table | `components/ui/Table.tsx` | 3 bespoke: CompetitorComparisonTable, PostPlannerTable, brand/messaging/ChannelMappingTable (confirm column overlap first) | M | Med |
| page header | `components/ui/PageHeader.tsx` | greenfield — 0 hits for "PageHeader"; every page hand-rolls `<h1>` + subtitle + actions | S | Med |
| avatar | `components/ui/Avatar.tsx` | greenfield — 0 real "Avatar"; initials inlined ad hoc (e.g. WorkspacePersonBreakdown's `initials()`) | S | Med |
| empty state | promote `components/inspiration/EmptyState.tsx` → `components/ui/EmptyState.tsx` | already generic, 7 cross-side importers | S | Med |
| tabs | `components/ui/Tabs.tsx` | unify `components/community/CommunityMemberTabs.tsx` + `components/workspace/dashboard/WorkspacePeriodTabs.tsx` (~54L each) | S | Low |

### E. Thin / inconsistent creator-side spots

| Spot | Problem | Recommendation | Effort | Impact |
|---|---|---|---|---|
| `app/dashboard/portfolio/page.tsx`, `app/portfolio-maker/page.tsx`, `app/portfolio-maker/check-email/page.tsx` | zero design-system components — raw Tailwind; will read "off-brand" next to redesigned pages | Re-skin on GlassCard/Button/Badge | S–M | Med |
| `app/campaigns/page.tsx` (1242L) | `CampaignCard` + `CampaignSection` defined inline (~L162, ~L317) while `components/campaigns/` already holds 9+ extracted pieces | Extract CampaignCard/CampaignSection into `components/campaigns/` | S | Med |

### F. Positive reuse MODELS to replicate

| Model (paths) | Why it's the target pattern |
|---|---|
| **roadmap/course re-export** — `app/brand/{roadmap,course}/page.tsx` are 11-line `export { default } from "@/app/community/…/page"` | Cleanest sharing pattern in the codebase — one owner, zero dup. |
| **`components/leaderboard/*`** — CreatorLeaderboard/RankedCreatorRows/WindowedCreatorLeaderboard/shared.tsx/format.ts | Well-factored shared layer, 6 consumers, zero dup. |
| **`components/workspace/dashboard/*` primitives** — AssignedPersonGrid/AssignedPersonCard `[shared:brand,editor,va]`; EditorDashboardView still uses all 6 (VaDashboardView no longer does — see §2.4, 2026-08-08) | The convergence target for brand/dashboard (§3A #9). |
| **editor/VA parameterized overview/detail views** — LeaderEditorOverviewView/DetailView, LeaderVaOverviewView/DetailView; PlannerViewerBoard + WorkspacePersonStatsBand | 4 route pairs perfectly deduped via one shared view each. |
| **`components/campaigns/PayStructureForm.tsx`** — reused via CampaignPayEditor (/finances) + StepPay (/onboarding) | The pattern the inspiration/planner dups (§3A #14/#15) should follow. |
| **`components/posts/ReadOnlyPostDetail.tsx`** — shared by EditorDashboardView + LeaderEditorDetailView (brand+editor) | Presentational post rendering, a possible base for the approval-card dedup (§3A #2). |

---

## §4 Open questions for the owner

1. **`/brand/course` & `/brand/roadmap`** — one pass flagged them as possible empty 11-line stubs; the community + fork passes confirmed they are 11-line **re-exports** of the community pages (working shared content). Reconciled in favor of re-export (matches the community-owned 556L roadmap page). **Confirm** neither is meant to be brand-specific.
2. **Large brand page files were import-grepped, not fully read** — `app/brand/payments/page.tsx` (2203L) and `app/brand/settings/page.tsx` (~984L per orchestrator) may contain deeply-nested conditional sub-views not captured above. Read fully before a redesign of either.
3. **Importer counts are grep heuristics.** Every `[DEAD]` in §3B must be re-verified for feature-flag / dynamic-`import()` / string-built-path usage before deletion.
4. **The "review/approve a post" trio may be a duo.** `/editor/queue` (EditorQueueView) is a task-**claim** queue (accept/submit an edit job) — no video preview, no Approve/Reject/Needs-changes actions, no ApprovalCard-shaped component. Either a different editor route was intended, or editor legitimately has no third approval leg. **Confirm which.**
5. **`/onboarding/brand` classification.** Snapshot ground truth: 2615L brand-side driver.js product tour importing only TikTokIcon/Spinner/GlassCard/Button. The creator pass mis-labeled it creator-facing and listed a CampaignLeaderboard render (not imported); the brand pass listed ConnectBankCard/PaymentIntegrationsCard/CampaignLeaderboard as "tour illustrations" — also not imported (mocked inline). Filed under **Brand** here. **Confirm** the mocked-inline reading.
6. **`/community/settings` logo endpoint** PATCHes `/api/brand/logo` even from the community page — odd cross-org API coupling (acknowledged in source). Intentional?
7. **`/invite/[code]` vs `/invites/[token]`** — treated as two distinct routes across passes (both use InviteLandingCard). Confirm they are genuinely separate and not a mis-transcription of one route.

---

## §5 Cross-file contradictions & reconciliations (mapper QA)

Per rails, where two section passes disagreed on a specific component, both readings are recorded rather than silently merged.

| Item | Pass A said | Pass B said | Reconciliation |
|---|---|---|---|
| **`/onboarding/brand` side + components** | creator pass: creator-facing onboarding step, renders CampaignLeaderboard | brand + community passes: brand-side driver.js tour, only ui primitives imported | **Resolved against the snapshot** (`app/onboarding/brand/page.tsx`: 2615L, driver.js + `lib/brand-tutorial-state`, imports only TikTokIcon/Spinner/GlassCard/Button). Filed as **Brand**; CampaignLeaderboard render is not real. See §4.5. |
| **`/brand/course`, `/brand/roadmap`** | brand pass: "11 lines, zero imports — verify not a dead/placeholder stub" | community + fork passes: 11-line re-exports of the community pages (working shared content) | **Resolved as re-exports** (fork quotes the literal `export { default } from …`). Not stubs. Confirm with owner (§4.1). |
| **CreatorWeeklyGoalEditor** | brand pass: `[DUP-SUSPECT]` / folder mismatch | community + fork passes: TRUE cross-side reuse, just `[MISFILED]` | **Both preserved.** It is genuine shared reuse (community + brand/creators/[id]) that is misfiled by folder — listed under §3C, not §3A. No functional dup. |
| **Approval "trio" 3rd leg** | brand pass framed `/editor/queue` as the editor leg of the approval trio | brand pass's own deeper read: `/editor/queue` is a task-claim queue, not an approval surface | Recorded as an **open question** (§4.4); the confirmed dup is the brand⇄VA **duo** (§3A #2). |

---

## §6 Cross-side parity matrix + creator gaps

Sides compared: **creator** = the logged-in creator's own `/dashboard`. **brand/community** = leader
analytics dashboards. **editor/VA** = money-free staff workspaces (`/editor/dashboard`, `/va/dashboard`).
"Surfaced" means actually rendered on that side's primary dashboard, not merely existing in the repo.

**Structural headline:** brand and community dashboards are already heavily cross-shared
(`BrandOverviewSection`, `DashboardCharts`, `CreatorShareSection`, `WindowedCreatorLeaderboard`,
`BrandTopVideos`, `LatestPostsSection` are all cross-imported). **The creator dashboard is the outlier
that adopted none of the shared dashboard system** — it hand-rolls its own stat strip, its own charts,
its own post list. That, not any single missing component, is the highest-leverage redesign lever.

### Top-videos case (resolved)

The real gap is "component EXISTS but is NOT surfaced on the creator's own dashboard" — not "no
component." `components/creator/CreatorTopVideosGrid.tsx` (static 9:16 tile grid, `CreatorDetailTopVideo`
shape) already exists and is proven, but renders **only** on the two leader-facing creator-detail pages
(`app/brand/creators/[id]/page.tsx:541`, `app/community/creators/[id]/page.tsx:540`) — **not** on
`app/dashboard/page.tsx` (read in full, 893L — zero top-videos import), and not on the public marketplace
profile either. Surprise: `components/marketplace/CreatorProfileView.tsx:237` renders its OWN separate
inline "Top performing" grid via a route-local `WorkTile` — a *second* bespoke per-creator top-videos
grid that doesn't reuse `CreatorTopVideosGrid`. Separately, `BrandTopVideosSection.tsx` (exports
`BrandTopVideos`) is a divergent-by-design *multi-creator* ranked list (Day/Week/Month/All/Custom tabs,
Views/Newest sort, cursor pagination, per-row @handle/email byline) shared by brand **and** community
(`app/community/dashboard/page.tsx:404` cross-imports it — its own header comment "brand-only" is stale
and wrong). Verdict: **[SURFACE-EXISTING]** — mount the already-proven `CreatorTopVideosGrid` on
`app/dashboard/page.tsx`; needs a small backend addition, since `/api/dashboard` does not currently
return a ranked `topVideos` list. Do NOT port `BrandTopVideos` to the creator dashboard — its
multi-creator ranked shape is wrong for single-creator scope. Bonus dedup: point `CreatorProfileView`'s
inline `WorkTile` grid at `CreatorTopVideosGrid` too.

### Parity matrix

| surface | creator (/dashboard) | brand (/brand/dashboard) | community (/community/dashboard) | editor | VA | reuse verdict |
|---|---|---|---|---|---|---|
| top videos | **ABSENT** (public profile has bespoke `WorkTile` grid; leader-detail pages use `CreatorTopVideosGrid`) | `BrandTopVideos` (interactive) | `BrandTopVideos` (shared) | – | – | **SURFACE-EXISTING** (mount CreatorTopVideosGrid) |
| overview stat tiles | hand-rolled 6-tile strip (page.tsx:564, inline, static) | `BrandOverviewSection` (range-filterable) | `BrandOverviewSection` variant=community | `WorkspaceOverviewTiles` | `WorkspaceOverviewTiles` | **EXTRACT-SHARED** (no canonical StatCard exists) |
| analytics/trend charts (16-visual) | only `CampaignViewsChart` + platform bars | `DashboardCharts` (Trends/Creators/Campaigns/Content) | `DashboardCharts` (shared) | – | – | **EXTRACT-SHARED / NEW** (creator-scoped payload) |
| latest / recent posts | `PostCard` list ("Recent Activity", capped, no paging) | `LatestPostsSection` (cursor-paginated) | `LatestPostsSection` (shared) | – | – | creator covered lightly; EXTRACT-SHARED for paging parity |
| creator leaderboard/ranking | ABSENT on dashboard (has `CampaignLeaderboard` on /campaigns/[id]) | `WindowedCreatorLeaderboard` | `WindowedCreatorLeaderboard` (shared) | – | – | mostly N/A (multi-creator); optional NEW "your rank" tile |
| top creators | N/A (single creator) | `BrandTopCreators` (brand-only) | – (not rendered) | – | – | N/A for creator |
| creator-share donuts | N/A | `CreatorShareSection` | `CreatorShareSection` (shared) | – | – | N/A for creator |
| cost-per-download (money) | N/A | `CostPerDownloadTile` | – (money-free) | – | – | N/A |
| consistency/streak heatmap | `ConsistencyHeatmap` (creator-only) | – (brand-detail has `CreatorCadenceSection`) | – | – | – | **reverse gap** (creator-only) |
| Instagram per-account insights | `InstagramInsightsWidget` (creator-only) | – | – | – | – | **reverse gap** (creator-only) |
| views-by-platform split | inline IG/TikTok/YT bars (page.tsx:757) | inside DashboardCharts | inside DashboardCharts | – | – | creator has it |
| alerts / notification strip | `ExpiredTokenBanner` (token only) | `AlertNotificationStrip` (trend alerts) | `AlertNotificationStrip` (shared) | – | – | N/A (trend alerts are an org product) |
| roadmap / course progress | `CreatorWorkspaceHub` + `CreatorOnboardingRoadmapCard` | – | `CommunityRoadmapOverview` (leader aggregate) | – | – | creator well-covered (self-view); community view is aggregate |
| goals / todos | `CreatorWorkspaceHub` (uses shared community/* cards) | – | (on /community/creators/[id]) | – | – | creator well-covered |
| profile completeness / onboarding | `useCreatorOnboardingRoadmap` focus-mode | – | – | – | – | creator-only |
| editor productivity | – | – | `EditorProductivitySection` (community-only) | – | – | N/A for creator |
| assigned-person roster | N/A | (leader team pages) | – | `AssignedPersonGrid` | `AssignedPersonGrid` | staff-only domain |
| activity feed (staff) | – | – | – | `WorkspaceActivityFeed` | `WorkspaceActivityFeed` | staff-only domain |
| queue bars (staff) | – | – | – | `WorkspaceQueueBars` | `WorkspaceQueueBars` | staff-only domain |
| header + range/refresh | greeting + conditional refresh | name + window + refresh + Payouts | name + refresh | – | – | per-side, fine |

### CREATOR-GAP list (priority deliverable)

1. **Top videos** — creator UNSURFACED on /dashboard. Exists as `CreatorTopVideosGrid@components/creator/CreatorTopVideosGrid.tsx` (per-creator, proven on brand+community creator-detail pages); interactive multi-creator variant `BrandTopVideos@app/brand/dashboard/BrandTopVideosSection.tsx` on brand+community dashboards. Data diff: brand=all-campaign-creators' videos, community=all-members', leader-detail=one chosen creator's; creator dashboard = the logged-in creator's OWN videos (session-scoped, same `CreatorDetailTopVideo` shape). Verdict **[SURFACE-EXISTING]** (mount grid) + small **[NEW]** backend (no `topVideos` in /api/dashboard today). Effort **M**.
2. **Range-filterable overview tiles** — creator has a static hand-rolled 6-tile strip (`app/dashboard/page.tsx:564`); brand/community have `BrandOverviewSection@app/brand/dashboard/BrandOverviewSection.tsx` (All/Day/Week/Month/Custom, per-platform chips); editor/VA have `WorkspaceOverviewTiles@components/workspace/dashboard/`. Data diff: creator's own totals vs org aggregates. No canonical `ui/StatCard` exists (shared-map gap). Verdict **[EXTRACT-SHARED]**. Effort **M**.
3. **Full analytics/trend chart suite** — creator has only `CampaignViewsChart` + inline platform bars; brand/community render the 16-visual `DashboardCharts@app/community/dashboard/charts/DashboardCharts.tsx` (Trends/Creators/Campaigns/Content). The chart-kit is org-agnostic but the payload (`TrendsData/CreatorsHealthData/…`) is multi-creator. Data diff: creator-scoped time series would need its own aggregation lens. Verdict **[EXTRACT-SHARED]** (chart-kit reusable) **/ [NEW]** (creator payload). Effort **L**.
4. **Cursor-paginated latest posts** — creator's "Recent Activity" `PostCard` list is capped/unpaged; brand/community have `LatestPostsSection@app/brand/dashboard/LatestPostsSection.tsx` (Show-more cursor). Data diff: creator's own posts vs all-creators'. Lower priority (creator already has a recent-posts surface). Verdict **[EXTRACT-SHARED]** if paging parity wanted. Effort **S**.
5. **"Your rank" tile (optional)** — creator dashboard shows no leaderboard position; brand/community have `WindowedCreatorLeaderboard`. Inherently multi-creator, so a full leaderboard is N/A, but a single "your rank in this campaign/community" tile could be derived. Verdict **[NEW]** (small). Effort **S**. Low priority.

### Reverse gaps (creator-only worth porting out), if any

- **`ConsistencyHeatmap@components/dashboard/ConsistencyHeatmap.tsx`** — creator-only GitHub-style posting-streak heatmap. Brand/community dashboards have no per-creator consistency view (brand creator-*detail* has the adjacent `CreatorCadenceSection@components/charts/`, documented as reusable-but-not-yet-reused). Could surface on leader creator-detail pages. Effort S-M.
- **`InstagramInsightsWidget` (inline in `app/dashboard/page.tsx:171`)** — creator-only IG 30-day reach/engagement/followers card; not extracted to a component, not available to any leader lens. Extract + optionally reuse. Effort M.
- **`CreatorWorkspaceHub@components/creator/CreatorWorkspaceHub.tsx`** — creator goals/todos/roadmap hub, itself built from shared `components/community/*` cards (MyTodosCard, MyWeeklyGoalsCard, RoadmapNextUpCard). Already a good reuse story; noted as the pattern the gaps above should follow, not a gap.

### Cross-cutting notes / surprises

- **Three+ top-videos renderers on the "creator" data:** shared `CreatorTopVideosGrid` (leader-detail), bespoke `WorkTile` grid (public profile `CreatorProfileView.tsx:237`), `BrandTopVideos` ranked list (brand+community dashboards), and `ContentSection`'s static `TopVideoCard` grid (community chart band). The creator's OWN dashboard has none of them.
- **Stale doc-comment:** `BrandTopVideosSection.tsx` header says "this card is brand-only" — false; `app/community/dashboard/page.tsx:60,404` imports and renders it (`scopeLabel="across the community"`).
- **Editor/VA dashboards are a different domain** (managing others' posting, money-free) — most analytics surfaces are legitimately N/A there; only the overview-tiles surface (`WorkspaceOverviewTiles`) overlaps and reinforces gap #2.

---

## §7 Phased Relocate & Reuse Plan

Synthesized from the six read-only passes above (four side mappers + community fork + parity +
adversarial verification) against origin/main @ `76df7338`. Verification REFUTED/DOWNGRADED several
first-pass claims (see §3 corrections above) — this plan reflects the corrected, source-verified state.
**No code has been changed as part of producing this plan.**

### Guiding read (the real lever)

Brand and community surfaces are heavily cross-shared (same section components, even literal page
re-exports — §3F). The **creator dashboard is the outlier that adopted almost none of the shared
system** (§6) — it hand-rolls its own stat strip, its own charts, its own post list. The redesign's
biggest win is bringing the creator dashboard onto the shared dashboard toolkit, of which "top videos
per creator" is one instance.

### PHASE 0 — Foundation (build the shared primitives; unblocks Phases 2–3)

- **StatTile / overview-tiles** — canonical metric tile. Generalize from `WorkspaceOverviewTiles` (editor/VA) + `BrandOverviewSection`. Today admin/community/referrals/creator each hand-roll one. **M / High.**
- **DataTable** — one shared table (3 bespoke today). **M / Med.**
- **PageHeader** and **Avatar** — neither exists repo-wide; both greenfield primitives. **S / Med.**
- **Promote `EmptyState`** from `components/inspiration/` into `components/ui/`. **S / Low.**
- **Unify Tabs** (2 impls today). **S / Low.**
- **`ui/PlatformIcon` dispatcher** — generalize from the clean `marketplace/PlatformGlyph` (§3A #8, corrected); delete the 2 verbatim inline TikTok SVGs on the video-detail pages (visual + code dup). **S / Med.**
- **Relocate 6 misfiled components** out of `components/community/` (CreatorTodoCard, MyTodosCard, MyWeeklyGoalsCard, RoadmapJourneyTrack, RoadmapNextUpCard, AssignedWeeklyGoalsCard) → a neutral `components/creator-workspace/` (they're consumed by `CreatorWorkspaceHub`, not community leaders — §3C, confirmed by map-verify). Do this BEFORE touching those files so the redesign isn't reasoning off wrong folders. **S / Med.**

### PHASE 1 — Delete dead code (safe, shrinks surface)

Confirmed zero real importers, no dynamic/lazy: `layout/BrandSidebar`, `brand/Leaderboard`,
`brand/WiseOnboardingWizard`, `sapient/BrainViz`, `sapient/TimelineChart`, `workspace/PerformanceStrip`,
`posts/PostPlanner` (1306L), `posts/VideoUploadSection`, `posts/BatchDriveModal`,
`components/campaigns/UnifiedVideoCard`, and `app/communities/[id]/page.tsx` (the PAGE). **S / Med.**
- **CARVE-OUT:** keep `app/api/communities/[id]/route.ts` — LIVE (`CommunityLeaderboard` passes it as `apiPath`, has its own passing test suite).
- **PRE-CHECK:** grep `middleware.ts` + `next.config.*` for these basenames first (the underlying dead-code proof is grep-only and did not specifically check middleware/next.config — closes the last gap).

### PHASE 2 — Collapse confirmed duplicates (reuse wins)

- **`PostApprovalCard`** ← `brand/approvals/ApprovalCard` + `va/VaBrandApprovalCard` ("forked from"). Data adapter + decision-config + brand/send-to-brand slots. **M / High.**
- **`StaffManager<TPerson>`** ← `va/VaManager` + `editor/EditorManager` ("mirrors"). Cap/single vs uncapped/many as a strategy prop. **M / Med.**
- **`TeamManagementCard`** — **DONE**, shipped as `components/org/OrgTeamCard.tsx` (see §3A #5). The `apiBase` prop became `orgKind`, and brand's `currentUserRole==="BRAND"` owner-acceptance was deliberately DROPPED, not preserved: it was more permissive than the server gate.
- **`PostPlannerTable` read-only mode** ← fold `PlannerViewerBoard`'s table-shell into it (they already share `groupPosts`; the dup is only the shell JSX). **M / Med.**
- **`useTwoFactorLogin` hook** ← the 3-way login 2FA machine (creator/brand/community). AUTH-SENSITIVE: share only the shell + 2FA state machine; the redirect/role branch MUST stay per-surface via an injected `completeSignIn` (creator does BRAND-reject + VA/editor routing; brand asserts role!=="BRAND"; community deliberately omits the role check — unifying it risks locking out community leaders). **M / Med. → REQUIRES the auth-seam verifier panel before merge.**
- **Invite-core** — **DONE**, and it did collapse to a single component: `components/org/OrgInviteCreatorsCard.tsx` (see §3A #6). No wrappers needed; the two endpoint families are shaped identically apart from where the shareable code lives.
- **Post-detail (DOWNGRADED — NOT a merge):** `app/posts/[id]` is a money/metrics/comments superset; `ReadOnlyPostDetail` is deliberately money-free. Extract a NARROW shared media/caption/script/reference block used by all three surfaces; do not attempt to unify the containers. **M / Med.**

### PHASE 3 — Port parity gaps to the creator side (owner's ask)

- **Top videos** — `CreatorTopVideosGrid` EXISTS but renders only on leader-facing `*/creators/[id]` pages, not the creator's own dashboard. SURFACE-EXISTING: mount it on `app/dashboard` + supply a top-videos list (add to `/api/dashboard`, or assemble client-side from existing `recentPosts` — verify which is cheaper). Do NOT reuse `BrandTopVideos` (different multi-creator ranked-list shape). **M / High.**
- **Overview tiles** — replace the creator's hand-rolled static strip with the Phase-0 StatTile. **M / High.**
- **Trend charts** — bring `DashboardCharts` (16 visuals) to creator; needs a creator-scoped payload. **L / Med.**
- **Latest posts** — cursor-paginated `LatestPostsSection` for creator (has a capped list today). **S / Low.**
- **"Your rank" tile** — small NEW tile (creator's rank among peers). **S / Low.**
- Umbrella: this IS "adopt the shared dashboard system on the creator side."

### Sequencing / risk

0 → 1 → 2 → 3. Phase 0 primitives must exist before 2/3 target them; Phase 1 early shrinks surface;
the login collapse (Phase 2) is the only auth-seam item → 3-lens verifier panel required. Parity ports
(Phase 3) mostly depend on Phase 0's StatTile + DataTable + charts. Each phase = its own PR train,
gated as usual.

### Honesty caveats (from the passes)

- Big post-files (PlannerSlideout 3669L, PostPlannerTable 2604L, app/posts/[id] 1417L) were read at header/props depth only — the narrow-shared-block scope in Phase 2 is an estimate, confirm on execution.
- Effort grades for the charts/tiles extraction are estimates (component-internal coupling not fully read).
- Dead-code proof is grep-based; the Phase 1 pre-check (middleware/next.config) closes the last gap.

---

*Assembled read-only from five mapping passes over origin/main @ `76df7338`, plus a subsequent
adversarial verification pass, a cross-side parity pass, and a phased-plan synthesis pass (all
read-only, same ref). No component source was modified. LoC and importer figures are snapshot-time
and, for importer counts, grep-heuristic.*
