/**
 * Hardcoded-palette guard — Ripple V2.1 (Signal · Grid · Klein).
 *
 * Owner, 2026-08-04: "theres places in the ui where colors are inconstant."
 * The spec (docs/design/ripple-v2-visual-spec.md) was not the problem;
 * ADOPTION was. The 25-agent redesign covered PAGES and missed everything that
 * renders INSTEAD of a page — error boundaries, gates, interstitials — which is
 * precisely where the drift was visible. The screenshotted example was
 * app/error.tsx: a `bg-blue-600` "Try Again" (the pre-V2 palette) sitting next
 * to a correctly-outlined secondary, a half-migrated pair.
 *
 * This scan is what stops that from recurring. It walks every source file under
 * app/ and components/ and flags raw Tailwind palette classes — `bg-blue-600`,
 * `text-gray-500`, `border-amber-500/40` and friends — which by definition
 * cannot respond to the theme, because the V2.1 tokens are what flip between
 * Day and Night. The replacements are the tokens in app/globals.css:
 *
 *   --color-primary / --color-primary-hover   accent, links, focus, selection
 *   --color-danger / --color-success / --color-warning        status
 *   --glass-text / --glass-text-muted / --glass-text-dim      type
 *      (via the .text-themed / .text-themed-muted / .text-themed-dim utilities)
 *   --hairline / --border-strong              decorative vs load-bearing edges
 *   --surface / --elevated / --loud           surfaces
 *   --sel / --link / --focus                  selection, links, focus ring
 *
 * Tailwind cannot apply a slash-alpha to a `var()` colour, so a tinted token is
 * written with color-mix — the idiom this repo already uses:
 *   bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]
 *
 * ── THE ALLOWLIST IS A CEILING, NEVER A FLOOR ─────────────────────────────
 * Every entry below is a file this sweep did NOT convert, and every one is a
 * debt, not a decision. Entries come OFF as surfaces migrate; an entry may
 * never be ADDED to make a red test green. A new offender is a bug in the new
 * code, not a gap in this list. The "no stale entry" test at the bottom
 * enforces the one-way ratchet: the moment a file stops offending, its entry
 * must be deleted or the suite goes red.
 *
 * Modelled on app/__tests__/boot-path-ripple-loader.test.tsx, including its two
 * hard-won guards: a >500-file precondition so the walker can never pass
 * vacuously, and comment-stripping before matching — a docblock naming a banned
 * class is documentation, not a violation, and that guard shipped with exactly
 * that bug (it punished the files explaining the rule they were obeying).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import path from "path";

const SCAN_ROOTS = ["app", "components"];
const REPO_ROOT = path.resolve(process.cwd());

const PALETTE = [
  "slate", "gray", "zinc", "neutral", "stone", "red", "orange", "amber",
  "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue",
  "indigo", "violet", "purple", "fuchsia", "pink", "rose",
].join("|");

const PROPERTY = [
  "bg", "text", "border", "ring", "ring-offset", "from", "via", "to", "fill",
  "stroke", "divide", "placeholder", "decoration", "outline", "shadow",
  "accent", "caret",
].join("|");

/**
 * `white` and `black` carry no numeric step, so they need their own alternation
 * — and their absence was a hole exactly the shape of the bug this file exists
 * to catch. The ENTIRE `text-white` / `bg-white/N` / `border-white/N` family was
 * invisible to this scan, which is why the severity-1 contrast sweep (2026-08)
 * found a Bio textarea painted `border-white/10 bg-white/5` on a #FFFFFF card —
 * a field with no fill, no border and no focus ring, measured 1.00:1, literally
 * not there — an inbox tab pill at 1.00:1 against the page, and a leaderboard
 * rank chip labelled `text-white` on amber-400 at 1.67:1 in BOTH themes. Not
 * one of them tripped anything.
 *
 * Matched with an optional `/NN` alpha, because `bg-white/5` is the common
 * form, and with a trailing guard so `bg-white-ish` cannot false-positive.
 */
const WHITE_BLACK = `(?:${PROPERTY})-(?:white|black)(?:\\/\\d{1,3})?(?![\\w-])`;

/** e.g. `bg-blue-600`, `text-gray-500`, `border-amber-500/40`, `text-white`. */
const HARDCODED_PALETTE = new RegExp(
  `\\b(?:${PROPERTY})-(?:${PALETTE})-(?:50|\\d{3})\\b|\\b${WHITE_BLACK}`,
);

/**
 * ONE exemption, and it is not a concession: `bg-black/5 dark:bg-white/5` (and
 * its border/divide/ring siblings) is the CORRECT theme idiom, not debt.
 * `tailwind.config.ts` sets `darkMode: "class"`, so the `dark:` variant keys
 * off the very same `.dark` class on `<html>` that the tokens flip on — the
 * pair re-themes exactly like a token would. The 2026-08 audit walked this
 * family across the repo and cleared every one of ~150 occurrences.
 *
 * Recognised per LINE (both halves are always written together in one class
 * string), so an UNPAIRED `bg-white/5` on the same file still fails — which is
 * precisely the Bio-textarea bug that started this.
 */
// `dark:` may sit anywhere in a variant chain (`dark:hover:bg-white/5`), so the
// pattern allows arbitrary variants on either side of it.
const DARK_HALF = `\\bdark:(?:[\\w-]+:)*${WHITE_BLACK}`;
const PAIRED_THEME_IDIOM = new RegExp(`\\b${WHITE_BLACK}`);
const DARK_VARIANT_WHITE_BLACK = new RegExp(DARK_HALF);

function isPairedThemeIdiomLine(line: string): boolean {
  if (!DARK_VARIANT_WHITE_BLACK.test(line)) return false;
  // Strip the dark: half, then require a light half to still be there.
  const light = line.replace(new RegExp(DARK_HALF, "g"), "");
  return PAIRED_THEME_IDIOM.test(light);
}

/**
 * Files this sweep deliberately left on raw palette classes. Grouped by WHY,
 * because "why" is what tells the next person whether they may delete the entry.
 *
 * Nothing here is blessed. See the ceiling note in the file docblock.
 */
const NOT_YET_CONVERTED = [
  // Ceiling after palette-primitive + contrast cluster (2026-08-16).
  // Off: Toggle/Badge/AffiliationTag/Button, Auto Poster, error cards,
  // ViewProfileButton, CopyLinkButton, FeaturesSettingsCard, brand/community
  // swatches, AdminDebugTab hover pair.
  "app/(dashboard)/referrals/page.tsx",
  "app/admin/components/AdminCampaignsTab.tsx",
  "app/admin/components/AdminCostsTab.tsx",
  "app/admin/components/AdminDebugArchive.tsx",
  "app/admin/components/AdminDebugTab.tsx",
  "app/admin/components/AdminFeedbackTab.tsx",
  "app/admin/components/AdminInHouseStaffCard.tsx",
  "app/admin/components/AdminInspirationTab.tsx",
  "app/admin/components/AdminInvoicesTab.tsx",
  "app/admin/components/AdminManageTab.tsx",
  "app/admin/components/AdminNav.tsx",
  "app/admin/components/AdminPayoutTreasuryCard.tsx",
  "app/admin/components/AdminPortfolioBuilderTab.tsx",
  "app/admin/components/AdminPrimitives.tsx",
  "app/admin/components/AdminReferralsTab.tsx",
  "app/admin/components/AdminSectionHeader.tsx",
  "app/admin/components/AdminSettingsTab.tsx",
  "app/admin/components/AdminStaffAssignmentsCard.tsx",
  "app/admin/components/AdminStatsTab.tsx",
  "app/admin/components/AdminSystemHealthTab.tsx",
  "app/admin/components/AdminUI.tsx",
  "app/admin/components/AdminUltraOpsPanel.tsx",
  "app/admin/components/AdminUltraTab.tsx",
  "app/admin/components/AdminVaShiftCard.tsx",
  "app/admin/components/CreateOrgCard.tsx",
  "app/admin/components/costs/AdminCostsPerUserSection.tsx",
  "app/admin/components/costs/cost-quality-badge.tsx",
  "app/admin/components/invoices/InvoiceFormModal.tsx",
  "app/admin/components/invoices/InvoiceTable.tsx",
  "app/admin/components/portfolio-builder/BrandLibrarySection.tsx",
  "app/admin/components/portfolio-builder/OverviewSection.tsx",
  "app/admin/components/portfolio-builder/PortfolioDetail.tsx",
  "app/admin/components/portfolio-builder/PortfolioEditForm.tsx",
  "app/admin/components/portfolio-builder/PortfolioListSection.tsx",
  "app/admin/components/portfolio-builder/SettingsSection.tsx",
  "app/admin/escrow/[brandId]/page.tsx",
  "app/admin/escrow/components/AdjustmentPanel.tsx",
  "app/admin/escrow/components/DebtPanel.tsx",
  "app/admin/escrow/components/FreezeControls.tsx",
  "app/admin/escrow/components/ProposalQueue.tsx",
  "app/admin/escrow/page.tsx",
  "app/admin/leads/page.tsx",
  "app/admin/page.tsx",
  "app/api/va/dashboard/route.ts",
  "app/brand/approvals/page.tsx",
  "app/brand/balance/page.tsx",
  "app/brand/creators/[id]/page.tsx",
  "app/brand/creators/page.tsx",
  "app/brand/dashboard/BrandOverviewSection.tsx",
  "app/brand/dashboard/BrandTopCreatorsSection.tsx",
  "app/brand/dashboard/BrandTopVideosSection.tsx",
  "app/brand/dashboard/CostPerDownloadTile.tsx",
  "app/brand/dashboard/LatestPostsSection.tsx",
  "app/brand/dashboard/PostingCalendarSection.tsx",
  "app/brand/dashboard/page.tsx",
  "app/brand/payments/page.tsx",
  "app/brand/team/page.tsx",
  "app/campaigns/[id]/page.tsx",
  "app/campaigns/[id]/videos/[videoId]/page.tsx",
  "app/campaigns/join/page.tsx",
  "app/campaigns/new/page.tsx",
  "app/communities/[id]/page.tsx",
  "app/community-view/[communityId]/MemberLeaderboardClient.tsx",
  "app/community-view/[communityId]/charts/MemberHeroKpiRow.tsx",
  "app/community/CommunityLeaderboard.tsx",
  "app/community/course/page.tsx",
  "app/community/creators/[id]/page.tsx",
  "app/community/creators/page.tsx",
  "app/community/dashboard/charts/CampaignsSection.tsx",
  "app/community/dashboard/charts/ContentSection.tsx",
  "app/community/dashboard/charts/TrendsSection.tsx",
  "app/community/dashboard/charts/chart-kit.tsx",
  "app/community/dashboard/page.tsx",
  "app/community/leaderboard/page.tsx",
  "app/community/login/page.tsx",
  "app/community/roadmap/page.tsx",
  "app/community/team/page.tsx",
  "app/community/view/[creatorId]/ViewAsCreatorClient.tsx",
  "app/community/warmup-qa/page.tsx",
  "app/creators/[slug]/page.tsx",
  "app/dashboard/CreatorAnalyticsBands.tsx",
  "app/dashboard/EngagementCard.tsx",
  "app/dashboard/page.tsx",
  "app/dashboard/portfolio/page.tsx",
  "app/data-deletion-status/page.tsx",
  "app/design-lab/loader/page.tsx",
  "app/enable-creator/page.tsx",
  "app/fable/guide/page.tsx",
  "app/finances/page.tsx",
  "app/finances/video/[campaignId]/[videoId]/page.tsx",
  "app/forgot-password/page.tsx",
  "app/invite/[code]/page.tsx",
  "app/invites/[token]/page.tsx",
  "app/login/brand/page.tsx",
  "app/login/page.tsx",
  "app/onboarding/brand/page.tsx",
  "app/onboarding/page.tsx",
  "app/page.tsx",
  "app/posts/[id]/page.tsx",
  "app/preview/layout.tsx",
  "app/preview/page.tsx",
  "app/pricing/decide/page.tsx",
  "app/pricing/page.tsx",
  "app/privacy/page.tsx",
  "app/reconcile/page.tsx",
  "app/register/brand/page.tsx",
  "app/register/page.tsx",
  "app/review/[token]/link-details-hint.tsx",
  "app/review/[token]/page.tsx",
  "app/review/harness/page.tsx",
  "app/team-invite/[token]/page.tsx",
  "app/terms/page.tsx",
  "app/va-invite/[token]/page.tsx",
  "app/va/overall/page.tsx",
  "app/va/warmup/page.tsx",
  "components/AdminImpersonationBanner.tsx",
  "components/CompetitorComparisonTable.tsx",
  "components/ImpersonationBanner.tsx",
  "components/PreviewRoleBanner.tsx",
  "components/StudentViewBanner.tsx",
  "components/access/ImpersonationGuardStates.tsx",
  "components/accounts/AccountsContent.tsx",
  "components/accounts/BoundElsewhereCard.tsx",
  "components/accounts/ConnectWarmupWarningModal.tsx",
  "components/alerts/AlertCard.tsx",
  "components/alerts/AlertNotificationStrip.tsx",
  "components/alerts/AlertRoutingMatrix.tsx",
  "components/alerts/AlertsDigestCreatorList.tsx",
  "components/alerts/AlertsDigestToggle.tsx",
  "components/alerts/AlertsDiscordCard.tsx",
  "components/alerts/AlertsFilterBar.tsx",
  "components/alerts/AlertsPageClient.tsx",
  "components/alerts/AlertsPagination.tsx",
  "components/brand/BrandCreatorsLeaderboard.tsx",
  "components/brand/BrandSection.tsx",
  "components/brand/BrandVideoMatchingSection.tsx",
  "components/brand/CloseCycleConfirmModal.tsx",
  "components/brand/ConnectBankCard.tsx",
  "components/brand/CreatorPaymentCustomizeCard.tsx",
  "components/brand/CreatorPayoutInfoCard.tsx",
  "components/brand/CycleFundsCheck.tsx",
  "components/brand/DaysOfMonthPicker.tsx",
  "components/brand/DocumentList.tsx",
  "components/brand/DocumentUpload.tsx",
  "components/brand/EscrowAddFundsModal.tsx",
  "components/brand/EscrowAutoTopupCard.tsx",
  "components/brand/EscrowBalanceHeader.tsx",
  "components/brand/EscrowHeldBanner.tsx",
  "components/brand/EscrowLedgerTable.tsx",
  "components/brand/EscrowPointerCard.tsx",
  "components/brand/InviteCreatorModal.tsx",
  "components/brand/Leaderboard.tsx",
  "components/brand/MaturityHeldNotice.tsx",
  "components/brand/PayNowModal.tsx",
  "components/brand/PaymentIntegrationsCard.tsx",
  "components/brand/PaymentsCreatorRoster.tsx",
  "components/brand/PayoutMethodSelector.tsx",
  "components/brand/RemoveCreatorDialog.tsx",
  "components/brand/RequiredPlatformsCard.tsx",
  "components/brand/approval/ApprovalModeCard.tsx",
  "components/brand/approvals/ApprovalCard.tsx",
  "components/brand/approvals/ApprovalQueue.tsx",
  "components/brand/messaging/DiscordManualSetup.tsx",
  "components/brand/messaging/MessagingIntegrationCard.tsx",
  "components/brand/messaging/MessagingSettingsCard.tsx",
  "components/campaigns/AccountStatusIndicator.tsx",
  "components/campaigns/CampaignCreatorLeaderboard.tsx",
  "components/campaigns/CampaignFeedbackFeed.tsx",
  "components/campaigns/CampaignLeaderboard.tsx",
  "components/campaigns/CampaignStatsCard.tsx",
  "components/campaigns/CampaignsPageContent.tsx",
  "components/campaigns/InspirationCard.tsx",
  "components/campaigns/InspirationSection.tsx",
  "components/campaigns/ManualMatchPanel.tsx",
  "components/campaigns/PayStructureForm.tsx",
  "components/campaigns/SponsoredClickStats.tsx",
  "components/campaigns/UnifiedVideoCard.tsx",
  "components/campaigns/UnlinkButton.tsx",
  "components/campaigns/analytics/CampaignAnalyticsSection.tsx",
  "components/campaigns/wizard/CreateWizardChrome.tsx",
  "components/campaigns/wizard/JoinStepBasics.tsx",
  "components/campaigns/wizard/JoinStepConnect.tsx",
  "components/campaigns/wizard/JoinStepReview.tsx",
  "components/campaigns/wizard/StepBasics.tsx",
  "components/campaigns/wizard/StepReview.tsx",
  "components/charts/CreatorCadenceSection.tsx",
  "components/community/AssignedWeeklyGoalsCard.tsx",
  "components/community/CommunityInviteCard.tsx",
  "components/community/CommunityLeadersCard.tsx",
  "components/community/CommunityOpportunitiesBoard.tsx",
  "components/community/CommunityRoadmapOverview.tsx",
  "components/community/CreatorInfoCard.tsx",
  "components/community/CreatorTodoCard.tsx",
  "components/community/CreatorTodoEditor.tsx",
  "components/community/CreatorWeeklyGoalEditor.tsx",
  "components/community/LessonAttachmentSlot.tsx",
  "components/community/MemberAssignedWeeklyGoalsView.tsx",
  "components/community/MemberCourseView.tsx",
  "components/community/MemberOpportunitiesView.tsx",
  "components/community/MemberOpportunityCard.tsx",
  "components/community/MemberRoadmapProgressCard.tsx",
  "components/community/MemberRoadmapView.tsx",
  "components/community/MemberTodoView.tsx",
  "components/community/MyProgressLogCard.tsx",
  "components/community/MyTodosCard.tsx",
  "components/community/MyWeeklyGoalsCard.tsx",
  "components/community/NicheChipsInput.tsx",
  "components/community/OpportunityApplicationsPanel.tsx",
  "components/community/OpportunityFormModal.tsx",
  "components/community/OrgResourceAttachmentList.tsx",
  "components/community/RoadmapJourneyTrack.tsx",
  "components/community/RoadmapNextUpCard.tsx",
  "components/creator/CampaignIncomeOutlook.tsx",
  "components/creator/ConnectPayoutsCard.tsx",
  "components/creator/CreatorOnboardingRoadmapCard.tsx",
  "components/creator/CreatorPayoutPrompt.tsx",
  "components/creator/CreatorTopVideosGrid.tsx",
  "components/creator/PayoutInfoCard.tsx",
  "components/creator/RequiredPlatformsNudge.tsx",
  "components/dashboard/ConsistencyHeatmap.tsx",
  "components/dashboard/ExpiredTokenBanner.tsx",
  "components/dashboard/RecentPostsCompact.tsx",
  "components/editor/CreatorEditorRoster.tsx",
  "components/editor/EditorQueueView.tsx",
  "components/engagement/BatchLinkCookiesModal.tsx",
  "components/fable/ChannelCanvas.tsx",
  "components/fable/DropletSection.tsx",
  "components/fable/FableFooter.tsx",
  "components/fable/GrindMarquee.tsx",
  "components/fable/HeroSection.tsx",
  "components/fable/PoolsSection.tsx",
  "components/finances/PaymentControlModal.tsx",
  "components/finances/PayoutStatementsSection.tsx",
  "components/help/FeedbackForm.tsx",
  "components/inspiration/AddToPlannerSlideout.tsx",
  "components/inspiration/AllCreatorsSection.tsx",
  "components/inspiration/AskPanel.tsx",
  "components/inspiration/AskPanelFullPage.tsx",
  "components/inspiration/CampaignInspirationPanel.tsx",
  "components/inspiration/CitationCard.tsx",
  "components/inspiration/EmptyState.tsx",
  "components/inspiration/InlineVideoPlayer.tsx",
  "components/inspiration/InspirationCreatorsPage.tsx",
  "components/inspiration/InspirationThumb.tsx",
  "components/inspiration/NicheFilterChips.tsx",
  "components/inspiration/PopularCreatorCard.tsx",
  "components/inspiration/PopularCreatorsSection.tsx",
  "components/inspiration/SectionHeader.tsx",
  "components/inspiration/TrendingFormatCard.tsx",
  "components/inspiration/TrendingNowSection.tsx",
  "components/inspiration/VideoDetailBody.tsx",
  "components/inspiration/VideoInsightsPanel.tsx",
  "components/inspiration/ask-shared.tsx",
  "components/invites/InviteLandingCard.tsx",
  "components/landing/InteractiveDemo.tsx",
  "components/layout/JoinDiscordCard.tsx",
  "components/layout/ReconcileGate.tsx",
  "components/layout/Sidebar.tsx",
  "components/layout/TrialGate.tsx",
  "components/layout/WorkspaceSidebar.tsx",
  "components/leaderboard/CreatorLeaderboard.tsx",
  "components/leaderboard/RankedCreatorRows.tsx",
  "components/marketplace/CreatorCard.tsx",
  "components/marketplace/CreatorProfileView.tsx",
  "components/marketplace/InboxClient.tsx",
  "components/marketplace/InquiryForm.tsx",
  "components/marketplace/MarketplaceClient.tsx",
  "components/marketplace/ProfileEditor.tsx",
  "components/notifications/NotificationInbox.tsx",
  "components/onboarding/StepAccounts.tsx",
  "components/onboarding/StepCampaign.tsx",
  "components/onboarding/StepHashtags.tsx",
  "components/onboarding/StepTour.tsx",
  "components/onboarding/WizardChrome.tsx",
  "components/org/CreatorTracker.tsx",
  "components/org/MemberStatusPicker.tsx",
  "components/org/ProgressLogFreshnessChip.tsx",
  "components/org/ProgressLogTimeline.tsx",
  "components/portfolio/AssetUploader.tsx",
  "components/portfolio/FormSteps.tsx",
  "components/portfolio/LiveLogStream.tsx",
  "components/portfolio/StatusView.tsx",
  "components/posts/AccountReconnectBanner.tsx",
  "components/posts/BatchDriveModal.tsx",
  "components/posts/DriveAutoPostSettings.tsx",
  "components/posts/DriveReadyFolderField.tsx",
  "components/posts/DriveUploaderInstructions.tsx",
  "components/posts/EmptyStatusRow.tsx",
  "components/posts/FootageWorkflowActions.tsx",
  "components/posts/InspirationPickerPanel.tsx",
  "components/posts/InstagramPostSettings.tsx",
  "components/posts/PlannerEmptyState.tsx",
  "components/posts/PlannerSlideout.tsx",
  "components/posts/PlannerViewerBoard.tsx",
  "components/posts/PostCalendar.tsx",
  "components/posts/PostCard.tsx",
  "components/posts/PostCommentThread.tsx",
  "components/posts/PostPlanner.tsx",
  "components/posts/PostPlannerTable.tsx",
  "components/posts/PostTranscriptCard.tsx",
  "components/posts/ReadOnlyPostDetail.tsx",
  "components/posts/ReferenceFromUrlInput.tsx",
  "components/posts/ReferenceVideoCell.tsx",
  "components/posts/ReferenceVideoViewer.tsx",
  "components/posts/ReviewLinkShare.tsx",
  "components/posts/ReviewOutcomePanel.tsx",
  "components/posts/ScheduledPostsPagination.tsx",
  "components/posts/SetDefaultHashtagsPrompt.tsx",
  "components/posts/StatusPicker.tsx",
  "components/posts/TikTokPostSettings.tsx",
  "components/posts/TikTokPreviewCard.tsx",
  "components/posts/VideoUploadSection.tsx",
  "components/posts/ViewsOverTimeChart.tsx",
  "components/posts/YouTubePostSettings.tsx",
  "components/posts/composer/NewVideoComposer.tsx",
  "components/pricing/PlanEarningsBadge.tsx",
  "components/sapient/Brain3D.tsx",
  "components/sapient/BrainViz.tsx",
  "components/sapient/ScanResults.tsx",
  "components/sapient/VideoFeedback.tsx",
  "components/settings/BrandSettingsSections.tsx",
  "components/settings/CommunitySettingsSections.tsx",
  "components/settings/CreatorAccountCard.tsx",
  "components/settings/CreatorAlertEmailCard.tsx",
  "components/settings/CreatorSettingsSections.tsx",
  "components/settings/EmailNotificationsCard.tsx",
  "components/settings/MemberDashboardVisibilityCard.tsx",
  "components/settings/MemberStatusSettings.tsx",
  "components/settings/MyDashboardVisibilityCard.tsx",
  "components/settings/PasswordSection.tsx",
  "components/settings/PayoutCycleCard.tsx",
  "components/settings/SidebarItemsSettingsCard.tsx",
  "components/settings/TrackerPhaseSettings.tsx",
  "components/settings/VisibilitySettingsCard.tsx",
  "components/shadcn/alert-dialog.tsx",
  "components/shadcn/dialog.tsx",
  "components/shadcn/sheet.tsx",
  "components/team/CompletedVideosSection.tsx",
  "components/team/LeaderEditorDetailView.tsx",
  "components/team/LeaderVaOverviewView.tsx",
  "components/team/ShareableInviteLink.tsx",
  "components/ui/DateTimePicker.tsx",
  "components/ui/HexColorInput.tsx",
  "components/ui/Input.tsx",
  "components/ui/Modal.tsx",
  "components/ui/SlideoutPanel.tsx",
  "components/ui/Toast.tsx",
  "components/va/RunsheetTaskRow.tsx",
  "components/va/VaApprovalQueue.tsx",
  "components/va/VaBrandApprovalCard.tsx",
  "components/va/VaCalendarSubscribeCard.tsx",
  "components/va/VaRunsheetAgenda.tsx",
  "components/va/VaShiftEditor.tsx",
  "components/va/WarmupTaskRow.tsx",
  "components/workspace/WorkspaceAssigneeNav.tsx",
  "components/workspace/dashboard/EditorDashboardView.tsx",
  "components/workspace/dashboard/VaDashboardView.tsx",
  "components/workspace/dashboard/VaShiftCard.tsx",
];

const EXCLUDED_DIR_SEGMENTS = new Set([
  "node_modules",
  "__tests__",
  ".next",
  ".claude",
]);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (EXCLUDED_DIR_SEGMENTS.has(entry)) continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip comments before matching.
 *
 * ⚠️ WHY THIS EXISTS. The scan matches raw strings against whole-file source, so
 * a docblock saying "`bg-blue-600` is banned — use --color-primary" counts as a
 * VIOLATION unless comments are removed first. That is backwards: writing the
 * rule down is the behaviour we want. The sibling guard
 * (app/__tests__/boot-path-ripple-loader.test.tsx) shipped with exactly this bug
 * and two files tripped it, both explaining the ban they were obeying.
 *
 * Deliberately crude (block + line comments, no string-literal awareness). A
 * class name lives in a JSX/TSX attribute, never inside a comment, so removing
 * comments cannot hide a real offender — only stop a false one.
 */
function codeOnly(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const allFiles = SCAN_ROOTS.flatMap((root) => listSourceFiles(path.join(REPO_ROOT, root)));

function relPathOf(full: string): string {
  return path.relative(REPO_ROOT, full).split(path.sep).join("/");
}

function offends(relOrFull: string): boolean {
  return codeOnly(readFileSync(relOrFull, "utf8"))
    .split("\n")
    .some((line) => !isPairedThemeIdiomLine(line) && HARDCODED_PALETTE.test(line));
}

describe("V2.1 palette adoption — no hardcoded Tailwind colors outside the frozen allowlist", () => {
  it("found source files to scan (the walker itself isn't silently empty)", () => {
    expect(allFiles.length).toBeGreaterThan(500);
  });

  it("no file uses a raw Tailwind palette class outside the allowlist", () => {
    const offenders = allFiles
      .filter((full) => offends(full))
      .map(relPathOf)
      .filter((rel) => !NOT_YET_CONVERTED.includes(rel))
      .sort();

    // A failure here means NEW code introduced a raw palette class. Fix the
    // code — do not add the file to NOT_YET_CONVERTED. That list only shrinks.
    expect(offenders).toEqual([]);
  });

  it("every allowlist entry still exists and still offends (the list can only shrink)", () => {
    const stale = NOT_YET_CONVERTED.filter((rel) => {
      const full = path.join(REPO_ROOT, rel);
      try {
        return !offends(full);
      } catch {
        return true; // file is gone — the entry is stale either way
      }
    }).sort();

    // Delete these entries: the files are converted (or deleted), and a stale
    // ceiling is how the ratchet silently stops ratcheting.
    expect(stale).toEqual([]);
  });

  it("the allowlist has no duplicate entries", () => {
    const dupes = NOT_YET_CONVERTED.filter((rel, i) => NOT_YET_CONVERTED.indexOf(rel) !== i);
    expect(dupes).toEqual([]);
  });
});

describe("V2.1 palette adoption — the fallback surfaces stay converted", () => {
  /**
   * The owner's complaint was specifically about what renders INSTEAD of a
   * page. These are the surfaces the page-by-page redesign structurally could
   * not reach, so they get a named check rather than relying on the repo-wide
   * scan above: if one of them is ever rewritten from scratch, this says why it
   * matters before the diff lands.
   */
  const FALLBACK_SURFACES = [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/posts/create/error.tsx",
    "app/campaigns/[id]/error.tsx",
    "app/finances/error.tsx",
    "app/brand/payments/error.tsx",
  ] as const;

  it.each(FALLBACK_SURFACES)("%s uses no raw palette class", (rel) => {
    expect(offends(path.join(REPO_ROOT, rel))).toBe(false);
  });

  /**
   * All six error boundaries render the same card. They used to render three
   * different ones — two on `glass-button-primary`, one hand-rolling the
   * accent fill with a raw `#7C96FF` hover, three still on `bg-blue-600` — and
   * a user who hit two of them saw two different products. The primary action
   * is the app's canonical primary button in every one of them.
   */
  const ERROR_BOUNDARIES = [
    "app/error.tsx",
    "app/global-error.tsx",
    "app/posts/create/error.tsx",
    "app/campaigns/[id]/error.tsx",
    "app/finances/error.tsx",
    "app/brand/payments/error.tsx",
  ] as const;

  it.each(ERROR_BOUNDARIES)("%s renders the canonical primary button", (rel) => {
    const source = readFileSync(path.join(REPO_ROOT, rel), "utf8");
    expect(source).toMatch(/glass-button-primary/);
  });

  it.each(ERROR_BOUNDARIES)("%s wears the V2.1 frame, not a plate shadow", (rel) => {
    const source = codeOnly(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    expect(source).toMatch(/border-\[var\(--border-strong\)\]/);
    expect(source).toMatch(/outline-\[var\(--hairline\)\]/);
    expect(source).not.toMatch(/shadow-lg/);
  });
});

describe("--loud-link is the only place product UI may name the lifted Klein", () => {
  it("is declared in globals.css and wired through tailwind", () => {
    const css = readFileSync(path.join(REPO_ROOT, "app/globals.css"), "utf8");
    expect(css).toMatch(/--loud-link:\s*#7C96FF/i);
    const tw = readFileSync(path.join(REPO_ROOT, "tailwind.config.ts"), "utf8");
    expect(tw).toMatch(/['"]loud-link['"]:\s*['"]var\(--loud-link\)['"]/);
  });

  it("does not hardcode #7C96FF in app/ or components/ code", () => {
    const HEX = /#7[Cc]96[Ff]{2}\b/;
    const hits: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of listSourceFiles(path.join(REPO_ROOT, root))) {
        const source = codeOnly(readFileSync(file, "utf8"));
        const rel = relPathOf(file);
        if (rel.startsWith("app/review/harness/design-language/")) continue;
        if (HEX.test(source)) hits.push(rel);
      }
    }
    expect(hits).toEqual([]);
  });
});
