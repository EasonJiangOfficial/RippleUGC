/**
 * Fixtures for the severity-1 contrast harness (`/review/harness/contrast-sev1`).
 *
 * Every object here is shaped exactly as the API route that feeds the real
 * component returns it, so the harness can drive REAL components (level 3 in
 * `e2e/visual/README.md`) instead of copying their JSX. Nothing reaches a
 * database.
 */

const NOW = new Date().toISOString();

/** GET /api/creator/inquiries — the marketplace inbox tabs. */
export const INQUIRIES = {
  inquiries: [
    {
      id: "inq-1",
      fromName: "Ada Brand",
      fromEmail: "ada@example.com",
      fromBrand: "Northwind",
      message: "We'd love a 3-video UGC package for our spring launch.",
      status: "NEW",
      createdAt: NOW,
    },
  ],
};

/** GET /api/portfolio/profile — the creator profile editor payload. */
export const PROFILE_EDITOR = {
  hasPortfolio: true,
  slug: "ada-creator",
  status: "PAID",
  settings: {
    displayName: "Ada Creator",
    headline: "Beauty & lifestyle UGC that converts",
    bio: "",
    tagline: "",
    niches: ["beauty", "skincare"],
    tags: ["ugc", "grwm"],
    hidden: false,
    videoIds: [],
    accountIds: [],
    brandIds: [],
  },
  preview: null,
  pool: { videos: [], accounts: [], brands: [] },
};

/**
 * GET /api/brand/campaigns/:id/documents — the category badges under test.
 * The route returns a BARE array (DocumentUpload does `setDocuments(data)`).
 */
export const CAMPAIGN_DOCUMENTS = [
  {
    id: "doc-general",
    filename: "call-notes.pdf",
    mimeType: "application/pdf",
    sizeBytes: 24_000,
    category: "GENERAL",
    createdAt: NOW,
    downloadUrl: "#",
  },
  {
    id: "doc-brand",
    filename: "brand-guidelines.pdf",
    mimeType: "application/pdf",
    sizeBytes: 180_000,
    category: "BRAND_GUIDELINES",
    createdAt: NOW,
    downloadUrl: "#",
  },
  {
    id: "doc-video",
    filename: "video-guidelines.pdf",
    mimeType: "application/pdf",
    sizeBytes: 90_000,
    category: "VIDEO_GUIDELINES",
    createdAt: NOW,
    downloadUrl: "#",
  },
];

/** GET /api/admin/portfolio-builder/brands — the review queue's Approve button. */
export const PF_BRANDS = {
  brands: [
    {
      id: "pf-1",
      name: "Northwind Coffee",
      slug: "northwind-coffee",
      logoPath: "brands/northwind.png",
      logoUrl:
        "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='36' height='36'%3E%3Crect width='36' height='36' fill='%23888'/%3E%3C/svg%3E",
      websiteUrl: "https://example.com",
      active: true,
      sortOrder: 0,
      source: "USER_SUBMITTED",
      status: "PENDING",
      mergedIntoId: null,
      submittedByPortfolioId: "pf-owner",
      createdAt: NOW,
    },
  ],
};

/** Props for the real `DebtPanel`. */
export const OPEN_DEBTS = [
  {
    id: "debt-1",
    amountCents: 42_500,
    repaidCents: 0,
    reason: "Post-payout clawback",
    createdAt: NOW,
  },
];

/** Props for the real `ProposalQueue` — the two-admin approval gate. */
export const PROPOSALS = [
  {
    id: "prop-1",
    brandId: "brand-1",
    brandName: "Northwind",
    action: "ADJUSTMENT" as const,
    amountCents: 125_000,
    reason: "Goodwill credit after the failed Feb campaign",
    proposedByUserId: "some-other-admin",
    proposedByName: "admin@example.com",
    createdAt: NOW,
    expired: false,
  },
];

/** Props for the real `CreatorLeaderboard` — the #1 gold rank chip. */
export const LEADERBOARD_ENTRIES = [
  { creatorId: "c1", name: "Ada Creator", image: null, totalViews: 1_240_000, videoCount: 48 },
  { creatorId: "c2", name: "Ben Maker", image: null, totalViews: 880_000, videoCount: 31 },
  { creatorId: "c3", name: "Cleo Films", image: null, totalViews: 512_000, videoCount: 22 },
];

/** GET /api/posts for the calendar — one post per status, INCLUDING CANCELLED. */
const TODAY = new Date();
function isoAt(hour: number): string {
  return new Date(
    TODAY.getFullYear(),
    TODAY.getMonth(),
    TODAY.getDate(),
    hour,
    0,
    0,
  ).toISOString();
}

export const CALENDAR_POSTS_ALL_STATUSES = [
  {
    id: "p-cancelled",
    description: "Cancelled — the unreadable pill",
    status: "CANCELLED",
    scheduledAt: isoAt(8),
    video: { id: "v1", filename: "cancelled.mp4" },
    targets: [{ id: "t1", connectedAccount: { platform: "TIKTOK", username: "creator" } }],
    campaignId: null,
  },
  {
    id: "p-published",
    description: "Published — the correct sibling",
    status: "PUBLISHED",
    scheduledAt: isoAt(9),
    video: { id: "v2", filename: "published.mp4" },
    targets: [{ id: "t2", connectedAccount: { platform: "TIKTOK", username: "creator" } }],
    campaignId: null,
  },
  {
    id: "p-scheduled",
    description: "Scheduled — the correct sibling",
    status: "SCHEDULED",
    scheduledAt: isoAt(10),
    video: { id: "v3", filename: "scheduled.mp4" },
    targets: [{ id: "t3", connectedAccount: { platform: "TIKTOK", username: "creator" } }],
    campaignId: null,
  },
];

/** Props for the real `EscrowAutoTopupCard` — OFF is the default and the bug. */
export const AUTO_TOPUP_OFF = {
  enabled: false,
  thresholdCents: null,
  topUpToCents: null,
};
