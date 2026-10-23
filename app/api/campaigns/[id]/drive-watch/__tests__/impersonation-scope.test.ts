/**
 * GET /api/campaigns/[id]/drive-watch — impersonation cross-tenant scope
 * (VIEW-AS wave B / B1).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. verifyCampaignOwnership is `where: { id, userId: M }`, so M's
 * brand-B Drive watch config (folder ids/names, target account ids, schedule)
 * would legitimately load. The canonical guard admits the campaign iff its owning
 * org === scopeOrgId; 404 otherwise. Replica matrix: branded, standalone-master,
 * dangling. Real sessionControlsCampaign runs against mocked Prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    driveWatchFolder: { findMany: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET } from "@/app/api/campaigns/[id]/drive-watch/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

/**
 * Faithful stand-in for how Postgres would evaluate the connectedAccount scope
 * predicate `connectedAccountScopeWhere` builds: an account passes iff its
 * CURRENT campaign is a brand-linked campaign of the bound org, or a standalone-
 * master replica whose master the bound org owns. Mirrors the evaluator used by
 * the other impersonation-scope suites so the intersection is genuinely exercised.
 */
function passesAccountScope(
  campWhere:
    | { OR?: Array<{ brandId?: string | null; masterCampaignId?: { in: string[] } }> }
    | undefined,
  acctCampaign: { brandId: string | null; masterCampaignId: string | null } | null,
): boolean {
  if (!campWhere) return true;
  return (campWhere.OR ?? []).some((b) => {
    if (b.masterCampaignId?.in !== undefined) {
      return (
        acctCampaign?.brandId == null &&
        acctCampaign?.masterCampaignId != null &&
        b.masterCampaignId.in.includes(acctCampaign.masterCampaignId)
      );
    }
    return acctCampaign != null && acctCampaign.brandId === b.brandId;
  });
}

/** Two accounts referenced by drive-watch postToAccountIds: one on the bound
 *  org's campaign, one reassigned to a FOREIGN org. */
const ACCT_FIXTURES = [
  { id: "acct-1", userId: MEMBER, campaign: { brandId: ORG_A, masterCampaignId: null } },
  { id: "acct-foreign", userId: MEMBER, campaign: { brandId: ORG_B, masterCampaignId: null } },
];

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function reqGet() {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}/drive-watch`);
}

/** A full campaign row (verifyCampaignOwnership uses no select). */
function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: MEMBER,
    brandId,
    masterCampaignId,
    archivedAt: null,
  });
}

/** A full DriveWatchFolder row — secrets (driveRefreshToken) included. */
const WATCH_FOLDER = {
  id: "wf-1",
  campaignId: CAMPAIGN_ID,
  folderId: "folder-xyz",
  folderName: "Ready Folder",
  rawFolderId: null,
  rawFolderName: null,
  readyFolderId: null,
  readyFolderName: null,
  lastCheckedAt: new Date("2026-01-01T00:00:00Z"),
  isActive: true,
  scheduleInterval: 60,
  scheduleStartTime: "09:00",
  customTimes: null,
  timezone: "UTC",
  autoApprove: true,
  postToAccountIds: ["acct-1"],
  driveTokenExpiry: new Date("2026-06-01T00:00:00Z"),
  driveRefreshToken: "ENC_DRIVE_REFRESH_secret",
  youtubePrivacy: null,
  youtubeCategoryId: null,
  youtubeMadeForKids: null,
  tiktokPrivacyLevel: null,
  tiktokAllowComment: true,
  tiktokAllowDuet: true,
  tiktokAllowStitch: true,
  tiktokIsBrandOrganic: false,
  tiktokIsBrandedContent: false,
  igTrialReelType: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.driveWatchFolder.findMany.mockImplementation(async (args) => {
    const folder = await mocks.prisma.driveWatchFolder.findUnique(args);
    return folder ? [folder] : [];
  });
  mocks.prisma.driveWatchFolder.findUnique.mockResolvedValue(WATCH_FOLDER);
  // connectedAccountScopeWhere -> resolveScopeOwnedMasterIds: the acting user
  // owns no standalone-master replicas by default (ownedMasterIds -> []), so the
  // scope predicate reduces to brand-linked-to-bound-org. Tests that need master
  // ownership override this.
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  // The postToAccountIds intersection: return exactly the referenced accounts
  // that pass the scope predicate (id ∈ requested ids AND same acting user AND
  // current campaign owned by the bound org).
  mocks.prisma.connectedAccount.findMany.mockImplementation(
    (args: {
      where?: {
        id?: { in?: string[] };
        userId?: string;
        campaign?: {
          OR?: Array<{ brandId?: string | null; masterCampaignId?: { in: string[] } }>;
        };
      };
    }) => {
      const ids = args?.where?.id?.in ?? [];
      const userId = args?.where?.userId;
      const campWhere = args?.where?.campaign;
      return Promise.resolve(
        ACCT_FIXTURES.filter(
          (a) =>
            ids.includes(a.id) &&
            (userId === undefined || a.userId === userId) &&
            passesAccountScope(campWhere, a.campaign),
        ).map((a) => ({ id: a.id })),
      );
    },
  );
});

describe("GET /api/campaigns/[id]/drive-watch — impersonation tenant scope", () => {
  it("404s a leader (org A) viewing M for a brand-B campaign — folder config never read", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "UGC Deal not found" });
    expect(mocks.prisma.driveWatchFolder.findUnique).not.toHaveBeenCalled();
  });

  it("branded replica whose brand IS the bound org: 200 + folder config", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.folderId).toBe("folder-xyz");
  });

  it("standalone-master replica (brandId null) whose master's owner IS the bound org: 200", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-A");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: null, userId: ORG_A });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
  });

  it("404s a standalone-master replica whose master belongs to a FOREIGN org", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "master-B");
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: ORG_B, userId: "owner-B" });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.driveWatchFolder.findUnique).not.toHaveBeenCalled();
  });

  it("404s a DANGLING replica whose master no longer exists (fail closed)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, "ghost");
    mocks.prisma.campaign.findUnique.mockResolvedValue(null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
  });

  it("404s a plain personal campaign (brandId null, no master)", async () => {
    viewingAs(ORG_A);
    stubCampaign(null, null);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(404);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("credential sentinel: an ALLOWED response never serializes the Drive refresh token", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET(reqGet(), params());
    const serialized = JSON.stringify(await res.json());
    for (const key of [
      "driveRefreshToken",
      "accessToken",
      "refreshToken",
      "pageAccessToken",
      "browserCookies",
      "proxyUrl",
      "fingerprintSeed",
    ]) {
      expect(serialized).not.toContain(key);
    }
    expect(serialized).not.toContain("ENC_DRIVE_REFRESH_secret");
  });

  it("postToAccountIds intersection (F/test2): a FOREIGN account referenced by the folder is filtered out of the serialized response", async () => {
    // The bound org owns the campaign, so the folder loads — but its
    // postToAccountIds references BOTH an account on the bound org (acct-1) AND
    // one reassigned to a foreign org (acct-foreign). Under "View as" only the
    // in-scope id may be serialized; the foreign id must be dropped relationally
    // at read time (r4 directive C).
    viewingAs(ORG_A);
    stubCampaign(ORG_A);
    mocks.prisma.driveWatchFolder.findUnique.mockResolvedValue({
      ...WATCH_FOLDER,
      postToAccountIds: ["acct-1", "acct-foreign"],
    });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.postToAccountIds).toEqual(["acct-1"]);
    expect(body.postToAccountIds).not.toContain("acct-foreign");
    // The intersection was driven by a relational read keyed on the requested ids.
    expect(mocks.prisma.connectedAccount.findMany).toHaveBeenCalledTimes(1);
    const call = mocks.prisma.connectedAccount.findMany.mock.calls[0][0];
    expect(call.where.id.in).toEqual(["acct-1", "acct-foreign"]);
    expect(call.where.campaign).toBeDefined();
  });

  it("self-session (not impersonating) leaves postToAccountIds untouched (no scope query)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCampaign(ORG_B);
    mocks.prisma.driveWatchFolder.findUnique.mockResolvedValue({
      ...WATCH_FOLDER,
      postToAccountIds: ["acct-1", "acct-foreign"],
    });

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    const body = await res.json();
    // Self-access is byte-identical: no intersection, both ids survive.
    expect(body.postToAccountIds).toEqual(["acct-1", "acct-foreign"]);
    expect(mocks.prisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });

  it("self-session (not impersonating) is byte-identical: a brand-B campaign still loads", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCampaign(ORG_B);

    const res = await GET(reqGet(), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});
