/**
 * ROSTER PAYLOAD PARITY — GET /api/brand/creators ⇄ GET /api/community/creators.
 *
 * WHY THIS EXISTS. The two rosters are the SAME feature, but their APIs used to
 * be mirror images of one another: the brand payload carried email / username /
 * joinedAt / totalPaid / publicProfileUrl and no about / per-account handles /
 * portfolioUrl / deals; the community payload carried exactly the inverse. That
 * difference was never a product decision — it was an implementation accident,
 * and it was the stated reason the two roster CONTAINERS stayed forked (neither
 * could render the other's data). This suite is what stops it coming back.
 *
 * HOW IT GUARDS. It runs BOTH REAL route handlers over the SAME logical
 * database rows and compares the payloads they actually emit — not their source
 * text, not a hand-maintained field list. The expected key set is DERIVED from
 * the shared builder (`buildOrgRosterRow`, lib/org/roster-row.ts), so adding a
 * field to the contract without emitting it on both sides fails here, and
 * emitting a field on ONE side that the contract does not know about fails too.
 *
 * THE ONE SANCTIONED ASYMMETRY IS MONEY. `BRAND_ONLY_MONEY_FIELDS` (CR-8) is
 * read from the contract rather than restated, so widening it is a deliberate
 * edit to a shared module. Everything else must match key-for-key.
 *
 * `email` is a key on BOTH sides and populated on neither by accident: the
 * brand lens fills it, the community lens emits null — the same recorded
 * decision the community creator-DETAIL route enforces ("never PII like
 * email"). That is asserted below so a future change is deliberate.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BRAND_ONLY_MONEY_FIELDS,
  buildOrgRosterRow,
  type OrgRosterCreator,
} from "@/lib/org/roster-row";

// ─── Mocks (both lenses in one file, so both handlers see the same DB) ───────

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    campaign: { findFirst: vi.fn(), findMany: vi.fn() },
    brandMembership: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
    payment: { groupBy: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    portfolio: { findMany: vi.fn() },
    progressLogEntry: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  requireCommunityLeader: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mocks.requireCommunityLeader(),
}));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET as brandGET } from "@/app/api/brand/creators/route";
import { GET as communityGET } from "@/app/api/community/creators/route";
import { NextRequest } from "next/server";

// ─── One creator, one set of DB rows, served to BOTH lenses ─────────────────

const ORG_ID = "org-1";
const CREATOR_ID = "creator-a";
const JOINED_AT = new Date("2024-03-04T05:06:07.000Z");

/** The membership row, in the shape each lens's query asks for. */
const MEMBERSHIP = {
  creatorId: CREATOR_ID,
  joinedAt: JOINED_AT,
  portfolioUrl: "https://portfolio.example.com/alice",
  status: { id: "s1", label: "Onboarding", color: "#112233" },
  trackerLight: "GREEN",
  trackerStartDate: new Date("2026-07-01T00:00:00.000Z"),
  trackerMilestone: "Hit 10 videos",
  trackerNotes: "Waiting on assets",
  trackerPhase: { id: "p1", label: "Ramping", sortOrder: 0 },
};

const CREATOR_FIELDS = {
  id: CREATOR_ID,
  name: "Alice",
  email: "alice@example.com",
  image: null,
  creatorHeadline: "UGC for beauty brands",
  creatorBio: "I make skincare demos.",
  marketplaceSlug: "alice",
  role: "CREATOR",
  marketplaceHidden: false,
};

const ACCOUNTS = [
  {
    id: "acc-1",
    userId: CREATOR_ID,
    platform: "INSTAGRAM",
    username: "alice_ig",
    platformUserId: null,
  },
  {
    id: "acc-2",
    userId: CREATOR_ID,
    platform: "TIKTOK",
    username: "alice_tt",
    platformUserId: null,
  },
];

const DEAL_CAMPAIGNS = [
  {
    userId: CREATOR_ID,
    name: "Summer Drop",
    brandId: "brand-x",
    brand: { brandName: "BrandX", name: null },
  },
];

const PLATFORM_POSTS = [
  {
    viewCount: 700,
    postedAt: new Date("2026-01-01T00:00:00.000Z"),
    connectedAccount: { userId: CREATOR_ID },
    unifiedVideoLink: null,
  },
  {
    viewCount: 100,
    postedAt: new Date("2026-01-02T00:00:00.000Z"),
    connectedAccount: { userId: CREATOR_ID },
    unifiedVideoLink: null,
  },
];

const PROGRESS_ENTRIES = [
  {
    creatorId: CREATOR_ID,
    authorRole: "MEMBER",
    entryDate: new Date("2026-07-22T00:00:00.000Z"),
    body: "Posted 3 reels today",
  },
];

/** A listed, non-deleted portfolio — feeds getMarketplaceAbout on both sides. */
const PORTFOLIOS = [
  {
    userId: CREATOR_ID,
    slug: "alice",
    headline: null,
    formData: {},
  },
];

beforeEach(() => {
  vi.clearAllMocks();

  // Brand session (the org account itself).
  mocks.getServerSession.mockResolvedValue({
    user: { id: ORG_ID, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ role: "BRAND" });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId: ORG_ID,
    userId: ORG_ID,
  });

  // Community leader session (the SAME org id, so both lenses read one org).
  mocks.requireCommunityLeader.mockResolvedValue({
    userId: "leader-1",
    communityId: ORG_ID,
    communityName: "Creator Catalyst",
    teamRole: "OWNER",
    opportunitiesEnabled: true,
    error: null,
  });

  // brandMembership is read by BOTH lenses with different arg shapes:
  //  - community fan-out: { select: { creatorId }, take }
  //  - community detail read + the brand roster read: everything else.
  mocks.prisma.brandMembership.findMany.mockImplementation((args: {
    take?: number;
  }) => {
    if (args?.take) return Promise.resolve([{ creatorId: CREATOR_ID }]);
    return Promise.resolve([{ ...MEMBERSHIP, creator: CREATOR_FIELDS }]);
  });

  mocks.prisma.user.findMany.mockResolvedValue([CREATOR_FIELDS]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue(ACCOUNTS);
  mocks.prisma.platformPost.findMany.mockResolvedValue(PLATFORM_POSTS);
  mocks.prisma.payment.groupBy.mockResolvedValue([
    { creatorId: CREATOR_ID, _sum: { amount: 300 } },
  ]);
  mocks.prisma.progressLogEntry.findMany.mockResolvedValue(PROGRESS_ENTRIES);
  mocks.prisma.portfolio.findMany.mockResolvedValue(PORTFOLIOS);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  // Both the deals query and the community aggregate's campaign query.
  mocks.prisma.campaign.findMany.mockResolvedValue(DEAL_CAMPAIGNS);
});

async function brandRow(): Promise<Record<string, unknown>> {
  const res = await brandGET(
    new NextRequest("http://localhost/api/brand/creators"),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { creators: Record<string, unknown>[] };
  expect(body.creators).toHaveLength(1);
  return body.creators[0];
}

async function communityRow(): Promise<Record<string, unknown>> {
  const res = await communityGET();
  expect(res.status).toBe(200);
  const body = (await res.json()) as { creators: Record<string, unknown>[] };
  expect(body.creators).toHaveLength(1);
  return body.creators[0];
}

/**
 * The contract's OWN key set, derived by asking the shared builder for a row —
 * never a list retyped in this file. `withMoney` mirrors the brand lens.
 */
function contractKeys(withMoney: boolean): string[] {
  const row: OrgRosterCreator = buildOrgRosterRow({
    creatorId: "x",
    name: null,
    email: null,
    image: null,
    joinedAt: null,
    totalViews: 0,
    videoCount: 0,
    accounts: [],
    about: { headline: null, bio: null },
    portfolioUrlCandidates: [],
    publicProfileUrl: null,
    deals: [],
    status: null,
    tracker: {
      light: null,
      startDate: null,
      milestone: null,
      notes: null,
      phase: null,
    },
    latestEntry: null,
    ...(withMoney ? { totalPaid: 0, payableViews: 0 } : {}),
  });
  return Object.keys(row).sort();
}

describe("roster payload parity · the two lenses emit ONE shape", () => {
  it("both rosters emit exactly the shared contract's keys — money is the ONLY difference", async () => {
    const brand = await brandRow();
    const community = await communityRow();

    const brandKeys = Object.keys(brand).sort();
    const communityKeys = Object.keys(community).sort();

    // Each side matches the contract as the shared builder defines it…
    expect(brandKeys).toEqual(contractKeys(true));
    expect(communityKeys).toEqual(contractKeys(false));

    // …and the difference between the two IS the money exception, no more.
    const brandOnly = brandKeys.filter((k) => !communityKeys.includes(k));
    const communityOnly = communityKeys.filter((k) => !brandKeys.includes(k));
    expect(brandOnly.sort()).toEqual([...BRAND_ONLY_MONEY_FIELDS].sort());
    expect(communityOnly).toEqual([]);
    // The exception really is only money (guards the line above from being
    // widened by quietly editing the shared constant).
    // `payableViews` is CPM's denominator (views on THIS brand's campaigns).
    expect([...BRAND_ONLY_MONEY_FIELDS]).toEqual(["totalPaid", "payableViews"]);
  });

  it("NO money reaches the community payload (CR-8) — absent key, not a zero", async () => {
    const res = await communityGET();
    const body = await res.json();
    const community = body.creators[0];

    for (const field of BRAND_ONLY_MONEY_FIELDS) {
      expect(field in community).toBe(false);
    }
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("totalPaid");
    expect(serialized).not.toContain("payableViews");
    expect(serialized).not.toContain("earnings");
    expect(serialized).not.toContain("cpm");
  });

  it("the brand lens still carries its money field", async () => {
    const brand = await brandRow();
    expect(brand.totalPaid).toBe(300);
  });

  it("given the SAME rows, every shared field resolves to the SAME value", async () => {
    const brand = await brandRow();
    const community = await communityRow();

    // Money is the sanctioned difference; `email` is the recorded PII lens
    // difference (asserted on its own below). Everything else must agree.
    const lensGoverned = new Set<string>([...BRAND_ONLY_MONEY_FIELDS, "email"]);
    for (const key of Object.keys(community)) {
      if (lensGoverned.has(key)) continue;
      expect({ [key]: brand[key] }).toEqual({ [key]: community[key] });
    }
  });

  it("the community lens exposes NO member email (product decision, mirrored from the detail route)", async () => {
    const brand = await brandRow();
    const community = await communityRow();

    expect(brand.email).toBe("alice@example.com");
    expect(community.email).toBeNull();
    // The address never appears anywhere else in the community payload either.
    const res = await communityGET();
    expect(JSON.stringify(await res.json())).not.toContain("alice@example.com");
  });

  it("both lenses carry joinedAt — the shared ranking's tie-break needs it on BOTH sides", async () => {
    const brand = await brandRow();
    const community = await communityRow();

    expect(brand.joinedAt).toBe(JOINED_AT.toISOString());
    expect(community.joinedAt).toBe(JOINED_AT.toISOString());
  });

  it("both lenses carry the affordances that used to belong to only one of them", async () => {
    const brand = await brandRow();
    const community = await communityRow();

    for (const row of [brand, community]) {
      // Community-only until the payloads converged:
      expect(row.about).toEqual({
        headline: "UGC for beauty brands",
        bio: "I make skincare demos.",
      });
      expect(row.accounts).toEqual([
        {
          platform: "INSTAGRAM",
          username: "alice_ig",
          profileUrl: "https://www.instagram.com/alice_ig/",
        },
        {
          platform: "TIKTOK",
          username: "alice_tt",
          profileUrl: "https://www.tiktok.com/@alice_tt",
        },
      ]);
      expect(row.portfolioUrl).toBe("https://portfolio.example.com/alice");
      expect(row.deals).toEqual([
        { campaignName: "Summer Drop", brandName: "BrandX" },
      ]);
      // Brand-only until the payloads converged:
      expect(row.username).toBe("alice_ig");
      expect(row.publicProfileUrl).toBe("/portfolio/alice");
      expect(row.joinedAt).toBe(JOINED_AT.toISOString());
    }
  });
});

describe("roster payload parity · per-row safety (one bad row must not 500 a roster)", () => {
  it("drops a legacy javascript: portfolio URL on BOTH lenses instead of emitting a live href", async () => {
    mocks.prisma.brandMembership.findMany.mockImplementation((args: {
      take?: number;
    }) => {
      if (args?.take) return Promise.resolve([{ creatorId: CREATOR_ID }]);
      return Promise.resolve([
        {
          ...MEMBERSHIP,
          // eslint-disable-next-line no-script-url
          portfolioUrl: "javascript:alert(1)",
          creator: CREATOR_FIELDS,
        },
      ]);
    });

    const brand = await brandRow();
    const community = await communityRow();

    // Falls through to the safe canonical slug on both sides.
    expect(brand.portfolioUrl).toBe("/portfolio/alice");
    expect(community.portfolioUrl).toBe("/portfolio/alice");
  });

  it("survives a member with no accounts, no about and no membership extras on BOTH lenses", async () => {
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    mocks.prisma.portfolio.findMany.mockResolvedValue([]);
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    mocks.prisma.progressLogEntry.findMany.mockResolvedValue([]);
    mocks.prisma.user.findMany.mockResolvedValue([
      {
        id: CREATOR_ID,
        name: null,
        image: null,
        creatorHeadline: null,
        creatorBio: null,
        marketplaceSlug: null,
        role: "CREATOR",
        marketplaceHidden: false,
      },
    ]);
    mocks.prisma.brandMembership.findMany.mockImplementation((args: {
      take?: number;
    }) => {
      if (args?.take) return Promise.resolve([{ creatorId: CREATOR_ID }]);
      return Promise.resolve([
        {
          creatorId: CREATOR_ID,
          joinedAt: JOINED_AT,
          portfolioUrl: null,
          status: null,
          trackerLight: null,
          trackerStartDate: null,
          trackerMilestone: null,
          trackerNotes: null,
          trackerPhase: null,
          creator: {
            id: CREATOR_ID,
            name: null,
            email: "alice@example.com",
            image: null,
            creatorHeadline: null,
            creatorBio: null,
            marketplaceSlug: null,
            role: "CREATOR",
            marketplaceHidden: false,
          },
        },
      ]);
    });

    const brand = await brandRow();
    const community = await communityRow();

    for (const row of [brand, community]) {
      expect(row.accounts).toEqual([]);
      expect(row.platforms).toEqual([]);
      expect(row.connectedAccountCount).toBe(0);
      expect(row.username).toBeNull();
      expect(row.about).toEqual({ headline: null, bio: null });
      expect(row.portfolioUrl).toBeNull();
      expect(row.publicProfileUrl).toBeNull();
      expect(row.deals).toEqual([]);
      expect(row.latestEntry).toBeNull();
      expect(row.status).toBeNull();
    }
    // Key parity survives the degenerate row too.
    expect(Object.keys(brand).sort()).toEqual(contractKeys(true));
    expect(Object.keys(community).sort()).toEqual(contractKeys(false));
  });
});
