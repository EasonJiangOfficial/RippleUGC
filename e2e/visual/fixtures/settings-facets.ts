/**
 * Fixtures for the Settings FACET harness (`/review/harness/settings-facets`).
 *
 * Plain objects shaped like the GET payloads the real Creator / Community /
 * Brand settings cards read on mount. Never a live query — there is no local
 * database (the repo `.env.local` points at PRODUCTION and e2e's
 * `assertLocalDatabase` refuses), so the authenticated /settings page is
 * unreachable and a stubbed transport is the only way to measure the layout.
 *
 * Every shape below was read off the consuming component, not guessed:
 *   /api/user/profile          — CreatorSettingsSections `UserProfile`
 *   /api/accounts              — CreatorSettingsSections `ConnectedAccount[]`
 *   /api/creator/editors       — components/posts/SendClipsAccess `parseSendClips`
 *   /api/creator/payout-account— components/creator/ConnectPayoutsCard
 *   /api/community/settings    — CommunitySettingsSections + VisibilitySettingsCard
 *                                + SidebarItemsSettingsCard
 *                                + MemberDashboardVisibilityCard
 *   /api/brand/settings        — BrandSettingsSections (same + program fields)
 *   /api/brand/campaign        — PayoutCycleCard / ApprovalModeCard /
 *                                RequiredPlatformsCard / BrandSettingsSections
 *   /api/org/member-statuses   — MemberStatusSettings `MemberStatusDefinitionPayload`
 *   /api/org/tracker-phases    — TrackerPhaseSettings `TrackerPhasePayload`
 */

/**
 * Which fixture shape to serve. Each one exists to reach a DIFFERENT layout,
 * because the ragged-bottom defect is situational:
 *  - `default`     a populated org — every card at a realistic height.
 *  - `empty-lists` the two list editors return ZERO rows (the unbounded case
 *                  SettingsLayout.tsx rule 1 is written about).
 *  - `no-editor`   no assigned editor, so AutoEditingCard returns null and its
 *                  share-row slot disappears.
 *  - `no-accounts` zero connected social accounts.
 */
export type SettingsFacetVariant =
  | "default"
  | "empty-lists"
  | "no-editor"
  | "no-accounts";

export const SETTINGS_FACET_VARIANTS: readonly SettingsFacetVariant[] = [
  "default",
  "empty-lists",
  "no-editor",
  "no-accounts",
];

export type SettingsFacetName = "creator" | "community" | "brand";

export const SETTINGS_FACET_NAMES: readonly SettingsFacetName[] = [
  "creator",
  "community",
  "brand",
];

export function isFacetName(value: unknown): value is SettingsFacetName {
  return SETTINGS_FACET_NAMES.includes(value as SettingsFacetName);
}

export function isVariant(value: unknown): value is SettingsFacetVariant {
  return SETTINGS_FACET_VARIANTS.includes(value as SettingsFacetVariant);
}

/** GET /api/user/profile — CreatorSettingsSections `UserProfile`. */
const PROFILE = {
  id: "harness-user",
  name: "Avery Lindqvist",
  email: "avery@example.com",
  image: null,
  plan: "PRO",
  // PROFILE role gates ConnectPayoutsCard (CreatorSettingsSections:819 renders it
  // only when role !== "BRAND"); the SESSION role below is what gates
  // CreatorAlertEmailCard. They are separate sources, so they get separate values.
  role: "CREATOR",
  createdAt: "2025-11-04T09:12:00.000Z",
  creatorHeadline: "Short-form UGC for skincare and wellness brands",
  creatorBio:
    "Four years cutting hook-first vertical video. I shoot, edit and post — 40+ brands, mostly beauty and supplements.",
  marketplaceAbout: {
    headline: "Short-form UGC for skincare and wellness brands",
    bio: "Four years cutting hook-first vertical video.",
  },
  emailOnPostSuccess: true,
  emailOnPostFailure: true,
  emailOnPostReminder: false,
  emailOnCreatorAlerts: true,
  emailOnPerformance: true,
  hideDashboardRoadmap: false,
  hideDashboardTodos: false,
  autoEditingEnabled: true,
  _count: { connectedAccounts: 3, scheduledPosts: 42, campaigns: 2 },
};

/** GET /api/accounts — CreatorSettingsSections `ConnectedAccount[]`. */
const ACCOUNTS = [
  {
    id: "acct-tiktok",
    platform: "TIKTOK",
    username: "averymakes",
    platformUserId: "tt-99001",
    tokenExpiresAt: "2026-09-14T09:12:00.000Z",
    createdAt: "2026-02-11T09:12:00.000Z",
    tokenExpired: false,
    tokenExpiresInDays: 22,
  },
  {
    id: "acct-instagram",
    platform: "INSTAGRAM",
    username: "avery.makes",
    platformUserId: "ig-44120",
    tokenExpiresAt: "2026-08-28T09:12:00.000Z",
    createdAt: "2026-01-06T09:12:00.000Z",
    tokenExpired: false,
    tokenExpiresInDays: 5,
  },
  {
    id: "acct-youtube",
    platform: "YOUTUBE",
    username: "AveryMakes",
    platformUserId: "yt-70233",
    tokenExpiresAt: null,
    createdAt: "2025-12-19T09:12:00.000Z",
    tokenExpired: false,
    tokenExpiresInDays: null,
  },
];

/** GET /api/creator/payout-account — ConnectPayoutsCard `PayoutAccountResponse`. */
const PAYOUT_ACCOUNT = {
  status: "READY",
  country: "US",
  payoutsEnabled: true,
  transfersActive: true,
  detailsSubmitted: true,
  disabledReason: null,
  requirementsCurrentlyDue: [],
  requirementsPastDue: [],
  externalAccountLast4: "4412",
};

/**
 * The org settings payload. `/api/community/settings` and `/api/brand/settings`
 * are the SAME shape to their shared cards (VisibilitySettingsCard,
 * SidebarItemsSettingsCard, MemberDashboardVisibilityCard); the brand route
 * additionally carries the program fields BrandSettingsSections reads.
 *
 * `hiddenNavItems` carries real `staff:<role>:*` keys so the Team members tab
 * renders with selections rather than an all-clear list.
 */
const ORG_SETTINGS = {
  brandName: "Northlight Collective",
  name: "Northlight Collective",
  brandWebsite: "https://northlight.example.com",
  brandLogo: "",
  brandColors: { primary: "#0a66ed", secondary: "#06b6d4", background: null },
  programDescription:
    "Post three vertical clips a week featuring the refill system. Hook in the first two seconds, no voice-over required.",
  programHashtags: "#northlight #refill #ugc",
  programDailyVideos: 3,
  showDashboardAlerts: true,
  showNotificationBell: true,
  hiddenNavItems: ["staff:va:roadmap", "staff:editor:card:analytics"],
  hiddenMemberBlocks: ["course"],
  roadmapEnabled: true,
  todosAndWeeklyGoalsEnabled: true,
  opportunitiesEnabled: true,
  alertsEnabled: true,
  showMemberDashboardRoadmap: true,
  showMemberDashboardTodos: true,
  showMemberCommunityAnalytics: true,
};

/** GET /api/brand/campaign — the four cards that read it. */
const CAMPAIGN = {
  name: "Refill season",
  description:
    "Post three vertical clips a week featuring the refill system. Hook in the first two seconds.",
  color: "#0a66ed",
  defaultHashtags: "#northlight #refill",
  dailyVideos: 3,
  payCycleFrequency: "MONTHLY",
  payCycleAnchorDays: [],
  requireApproval: true,
  approvalMode: "ON_SITE",
  requiredPlatforms: ["TIKTOK", "INSTAGRAM"],
};

const MEMBER_STATUSES = [
  { id: "st-1", label: "Onboarding", color: "#4F7DF0", sortOrder: 0 },
  { id: "st-2", label: "Active", color: "#22C55E", sortOrder: 1 },
  { id: "st-3", label: "Paused", color: "#F59E0B", sortOrder: 2 },
];

const TRACKER_PHASES = [
  { id: "ph-1", label: "Kickoff", sortOrder: 0 },
  { id: "ph-2", label: "First post live", sortOrder: 1 },
  { id: "ph-3", label: "Scaling", sortOrder: 2 },
];

/** GET /api/creator/editors — the sendClips gate AutoEditingCard composes with. */
function editorsPayload(hasEditor: boolean) {
  return {
    sendClips: {
      allowed: hasEditor,
      hasAssignedEditor: hasEditor,
      editorName: hasEditor ? "Sam Okafor" : null,
      label: hasEditor ? "Send clips to Sam Okafor" : "Send clips to your editor",
      editors: hasEditor
        ? [{ userId: "editor-1", name: "Sam Okafor", brandId: "" }]
        : [],
      defaultEditorUserId: hasEditor ? "editor-1" : null,
    },
    autoEditing: { enabled: true },
    remainingPostsToday: null,
  };
}

/** The whole stubbed world for one variant, keyed by what the cards request. */
export interface SettingsFacetFixture {
  profile: typeof PROFILE;
  accounts: typeof ACCOUNTS;
  payoutAccount: typeof PAYOUT_ACCOUNT;
  orgSettings: typeof ORG_SETTINGS;
  campaign: typeof CAMPAIGN;
  memberStatuses: typeof MEMBER_STATUSES;
  trackerPhases: typeof TRACKER_PHASES;
  editors: ReturnType<typeof editorsPayload>;
}

export function settingsFacetFixture(
  variant: SettingsFacetVariant,
): SettingsFacetFixture {
  return {
    profile: PROFILE,
    accounts: variant === "no-accounts" ? [] : ACCOUNTS,
    payoutAccount: PAYOUT_ACCOUNT,
    orgSettings: ORG_SETTINGS,
    campaign: CAMPAIGN,
    memberStatuses: variant === "empty-lists" ? [] : MEMBER_STATUSES,
    trackerPhases: variant === "empty-lists" ? [] : TRACKER_PHASES,
    // AutoEditingCard returns null when `access.hasAssignedEditor` is false
    // (components/settings/AutoEditingCard.tsx:88) — that is the ONLY condition
    // besides `status !== "ready"`, and the harness never leaves it loading.
    editors: editorsPayload(variant !== "no-editor"),
  };
}

/** The stub session `useSession()` hands the facet components. */
export const SETTINGS_FACET_SESSION = {
  user: {
    id: PROFILE.id,
    name: PROFILE.name,
    email: PROFILE.email,
    image: null,
    role: "BRAND",
    orgType: "COMMUNITY",
    isCreatorEnabled: true,
  },
  expires: "2099-01-01T00:00:00.000Z",
};
