/**
 * GET /api/posts/[id] — impersonation cross-tenant scope (VIEW-AS wave A / A3).
 *
 * A leader "viewing as" M may not read M's post detail (pay config,
 * connected-account identifiers, scheduled content) for a campaign owned by
 * ANOTHER brand M belongs to — on EITHER the primary ScheduledPost path OR the
 * synced PlatformPost/UnifiedVideo fallback. A post with no campaign is denied
 * (fail-closed). 404 hides existence. Non-impersonated self-access is
 * byte-identical.
 *
 * Prisma mocked; real scopeControlledCampaignIds runs against it. SIM-VS-LIVE:
 * filter logic only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.fn();
const scheduledPostFindFirstMock = vi.fn();
const platformPostFindManyMock = vi.fn();
const platformPostFindFirstMock = vi.fn();
const unifiedVideoFindFirstMock = vi.fn();
const campaignFindManyMock = vi.fn();
const connectedAccountFindManyMock = vi.fn();
const trendingFormatFindUniqueMock = vi.fn();

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => ({ userId: "member-M", error: null }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findFirst: (a: unknown) => scheduledPostFindFirstMock(a) },
    platformPost: {
      findMany: (a: unknown) => platformPostFindManyMock(a),
      findFirst: (a: unknown) => platformPostFindFirstMock(a),
    },
    unifiedVideo: { findFirst: (a: unknown) => unifiedVideoFindFirstMock(a) },
    campaign: { findMany: (a: unknown) => campaignFindManyMock(a) },
    connectedAccount: { findMany: (a: unknown) => connectedAccountFindManyMock(a) },
    trendingFormat: { findUnique: (a: unknown) => trendingFormatFindUniqueMock(a) },
  },
}));
vi.mock("@/lib/posts/warmup-gate", () => ({ isBrandSponsoredCampaign: () => false }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { getJob: vi.fn(), add: vi.fn() },
  engagementQueue: { getJob: vi.fn() },
  cancelWarmupJobs: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: () => "FREE",
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  isVaGridManaged: vi.fn(() => false),
  rescheduleManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/storage", () => ({
  createSignedDownloadUrl: vi.fn().mockResolvedValue("https://signed/url"),
  deleteStorageObject: vi.fn(),
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/money", async () => {
  const actual = await vi.importActual<typeof import("@/lib/money")>("@/lib/money");
  return actual;
});

import { GET } from "@/app/api/posts/[id]/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function req() {
  return new NextRequest("http://localhost/api/posts/post-1");
}
const params = { params: Promise.resolve({ id: "post-1" }) };

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

/**
 * Faithful stand-in for Prisma's relation filter on the r4 account-scope predicate
 * `{ userId, campaign: { OR: [{ brandId }, { brandId: null, masterCampaignId: { in } }] } }`,
 * evaluated against an account's CURRENT campaign tenant. Absent → row survives.
 */
function passesAccountScope(
  connectedAccountWhere:
    | { campaign?: { OR?: Array<{ brandId?: string | null; masterCampaignId?: { in?: string[] } }> } }
    | undefined,
  accountCampaign: { brandId: string | null; masterCampaignId: string | null } | null,
): boolean {
  const campWhere = connectedAccountWhere?.campaign;
  if (!campWhere) return true;
  return (campWhere.OR ?? []).some((b) => {
    if (b.masterCampaignId?.in !== undefined) {
      return (
        accountCampaign?.brandId == null &&
        b.masterCampaignId.in.includes(accountCampaign?.masterCampaignId as string)
      );
    }
    return accountCampaign != null && accountCampaign.brandId === b.brandId;
  });
}

/** A ScheduledPost (primary path) attached to `campaignId` (brand `brandId`). */
function scheduledPost(campaignId: string | null) {
  return {
    id: "post-1",
    userId: MEMBER,
    status: "SCHEDULED",
    description: "hi",
    scheduledAt: new Date("2026-12-01T12:00:00Z"),
    trendingFormatId: null,
    campaignId,
    videoId: null,
    video: null,
    campaign: campaignId
      ? {
          id: campaignId,
          name: `C-${campaignId}`,
          color: "#000",
          paymentPerVideo: null,
          basePayMinViews: 0,
          viewBonuses: null,
          viewBonusMode: "REPLACE",
          cpmRate: null,
          cpmViewUnit: 1000,
          cpmCapViews: null,
          cpmTiers: null,
          cpmMode: "ADD",
          cpmMinViews: null,
          tierEvaluationMode: "PER_VIDEO",
          brandId: campaignId === "campA" ? ORG_A : ORG_B,
          brand: null,
        }
      : null,
    approvalRecords: [],
    logs: [],
    engagementSessions: [],
    targets: [],
  };
}

/** A standalone synced PlatformPost (fallback path) on `campaignId`. */
function standalonePlatformPost(campaignId: string) {
  return {
    id: "post-1",
    platform: "TIKTOK",
    platformPostId: "tt-1",
    caption: "synced",
    mediaUrl: null,
    permalinkUrl: null,
    viewCount: 500,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-04-15T00:00:00Z"),
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride: null,
    connectedAccount: {
      id: "acc-1",
      platform: "TIKTOK",
      username: "creator",
      userId: MEMBER,
      campaign: {
        id: campaignId,
        name: `C-${campaignId}`,
        color: "#000",
        paymentPerVideo: null,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "REPLACE",
        cpmRate: null,
        cpmViewUnit: 1000,
        cpmCapViews: null,
        cpmTiers: null,
        cpmMode: "ADD",
        cpmMinViews: null,
        tierEvaluationMode: "PER_VIDEO",
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  platformPostFindManyMock.mockResolvedValue([]);
  platformPostFindFirstMock.mockResolvedValue(null);
  unifiedVideoFindFirstMock.mockResolvedValue(null);
  connectedAccountFindManyMock.mockResolvedValue([]);
  trendingFormatFindUniqueMock.mockResolvedValue(null);
  campaignFindManyMock.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
});

function viewingAs(scopeOrgId: string) {
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

describe("GET /api/posts/[id] — impersonation tenant scope (primary path)", () => {
  it("404s a foreign-org post detail even though M owns it", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(scheduledPost("campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Not found");
  });

  it("404s a post with NO campaign linkage under impersonation (fail-closed)", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(scheduledPost(null));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    // The PARENT tenant guard (scopeControlledCampaignIds → campaign.findMany with
    // { id: { in } }) is never consulted for a campaignless post. The account-scope
    // pre-resolve DOES query M's own campaigns ({ where: { userId } }) — a distinct,
    // tenant-safe lookup — so assert specifically that NO id-scoped guard query ran.
    const idScopedCalls = campaignFindManyMock.mock.calls.filter(
      (c) => (c[0] as { where?: { id?: unknown } } | undefined)?.where?.id !== undefined,
    );
    expect(idScopedCalls).toHaveLength(0);
  });

  it("serves the detail for a post owned by the BOUND org", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(scheduledPost("campA"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaign.id).toBe("campA");
  });

  // ── Reassignment escape (codex FINAL F3) ─────────────────────────────────
  // The post's campaign is owned by the bound org, but a target AND an
  // engagement session reference a connectedAccount reassigned to a foreign org.
  // Both relations are constrained to the acting user's in-scope account id set,
  // so the reassigned handle / platformPostId / privacy flag / engagement handle
  // never serialize (and the foreign account's PlatformPost is never queried).
  it("F3: a reassigned foreign target + engagement session are NOT serialized", async () => {
    viewingAs(ORG_A);
    campaignFindManyMock.mockImplementation((args: { where?: { brandId?: null; id?: { in?: string[] } } }) =>
      Promise.resolve(
        // resolveScopeOwnedMasterIds' replica query (brandId:null) → M has none.
        args?.where?.brandId === null
          ? []
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );

    // Each referenced account's CURRENT campaign tenant: acc-good on campA (org A,
    // in scope); acc-foreign reassigned to org B. The r4 relation predicate reads
    // that CURRENT campaign atomically at BOTH the targets + sessions `where`.
    const accountCampaign: Record<string, { brandId: string | null; masterCampaignId: string | null }> = {
      "acc-good": { brandId: ORG_A, masterCampaignId: null },
      "acc-foreign": { brandId: ORG_B, masterCampaignId: null },
    };
    scheduledPostFindFirstMock.mockImplementation((args: {
      include?: {
        targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } };
        engagementSessions?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } };
      };
    }) => {
      const tWhere = args?.include?.targets?.where?.connectedAccount;
      const eWhere = args?.include?.engagementSessions?.where?.connectedAccount;
      const rawTargets = [
        {
          id: "t-good",
          connectedAccountId: "acc-good",
          platformPostId: "GOOD_PP",
          status: "PUBLISHED",
          viewCount: 100,
          tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
          connectedAccount: { id: "acc-good", platform: "TIKTOK", username: "good_h" },
        },
        {
          id: "t-foreign",
          connectedAccountId: "acc-foreign",
          platformPostId: "FOREIGN_PP",
          status: "PUBLISHED",
          viewCount: 200,
          tiktokPrivacyLevel: "SELF_ONLY",
          connectedAccount: { id: "acc-foreign", platform: "TIKTOK", username: "foreign_h" },
        },
      ];
      const rawSessions = [
        {
          id: "es-foreign",
          platform: "TIKTOK",
          sessionType: "post-post",
          status: "COMPLETED",
          recordingUrl: "https://rec/foreign",
          connectedAccountId: "acc-foreign",
          connectedAccount: { username: "eng_foreign_h", platform: "TIKTOK" },
        },
      ];
      return Promise.resolve({
        ...scheduledPost("campA"),
        // predicate absent (regression) → passesAccountScope true → foreign survives → RED.
        targets: rawTargets.filter((t) =>
          passesAccountScope(tWhere, accountCampaign[t.connectedAccountId]),
        ),
        engagementSessions: rawSessions.filter((s) =>
          passesAccountScope(eWhere, accountCampaign[s.connectedAccountId]),
        ),
      });
    });

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const serialized = JSON.stringify(await res.json());
    expect(serialized).toContain("good_h");
    expect(serialized).not.toContain("foreign_h");
    expect(serialized).not.toContain("acc-foreign");
    expect(serialized).not.toContain("FOREIGN_PP");
    expect(serialized).not.toContain("SELF_ONLY");
    expect(serialized).not.toContain("eng_foreign_h");
    // The per-target PlatformPost lookup only asked for the in-scope account key.
    const ppCall = platformPostFindManyMock.mock.calls[0]?.[0] as
      | { where: { OR: { connectedAccountId: string }[] } }
      | undefined;
    if (ppCall) {
      const ids = ppCall.where.OR.map((k) => k.connectedAccountId);
      expect(ids).not.toContain("acc-foreign");
    }
  });

  it("self-session (not impersonating) is byte-identical: the foreign-brand post's detail still loads", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    scheduledPostFindFirstMock.mockResolvedValue(scheduledPost("campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(campaignFindManyMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/posts/[id] — impersonation tenant scope (synced fallback path)", () => {
  it("404s a foreign-org standalone synced post (fallback)", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null); // → fallback
    platformPostFindFirstMock.mockResolvedValue(standalonePlatformPost("campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
  });

  it("serves a bound-org standalone synced post (fallback)", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null);
    platformPostFindFirstMock.mockResolvedValue(standalonePlatformPost("campA"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body._type).toBe("synced");
    expect(body.campaign.id).toBe("campA");
  });
});

/**
 * One UnifiedVideo link's platformPost (fallback group path). `campaignId` null
 * → the link's connectedAccount.campaign is null (fail-closed under scope).
 */
function linkedPlatformPost(postId: string, campaignId: string | null) {
  return {
    id: postId,
    platform: "TIKTOK",
    platformPostId: `tt-${postId}`,
    caption: "grouped",
    mediaUrl: null,
    permalinkUrl: null,
    viewCount: 500,
    likeCount: 0,
    commentCount: 0,
    postedAt: new Date("2026-04-15T00:00:00Z"),
    paymentPerVideoSnapshot: null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "REPLACE",
    cpmRateSnapshot: null,
    cpmViewUnitSnapshot: 1000,
    cpmCapViewsSnapshot: null,
    cpmTiersSnapshot: null,
    cpmModeSnapshot: "ADD",
    cpmMinViewsSnapshot: null,
    tierEvaluationModeSnapshot: "PER_VIDEO",
    manualEarningsOverride: null,
    connectedAccount: {
      id: `acc-${postId}`,
      platform: "TIKTOK",
      username: `creator_${postId}`,
      campaign:
        campaignId === null
          ? null
          : {
              id: campaignId,
              name: `C-${campaignId}`,
              color: "#000",
              paymentPerVideo: null,
              basePayMinViews: 0,
              viewBonuses: null,
              viewBonusMode: "REPLACE",
              cpmRate: null,
              cpmViewUnit: 1000,
              cpmCapViews: null,
              cpmTiers: null,
              cpmMode: "ADD",
              cpmMinViews: null,
              tierEvaluationMode: "PER_VIDEO",
            },
    },
  };
}

/** A UnifiedVideo group whose links belong to the given campaigns (in order). */
function unifiedGroup(...campaignIds: (string | null)[]) {
  return {
    id: "uv-1",
    label: "grouped clip",
    links: campaignIds.map((cid, i) => ({
      id: `l-${i}`,
      platformPost: linkedPlatformPost(`pp-${i}`, cid),
    })),
  };
}

describe("GET /api/posts/[id] — impersonation tenant scope (UnifiedVideo group, F4)", () => {
  it("404s a group whose FIRST link is the bound org but which ALSO carries a FOREIGN org-B link (per-link, not links[0])", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null); // → fallback
    // links[0]=campA (bound) but links[1]=campB (foreign): the whole group denies.
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup("campA", "campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("Not found");
  });

  it("404s a group where ANY link has no campaign linkage (fail-closed) — scope resolver never consulted", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null);
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup("campA", null));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
    // A null-campaign link short-circuits BEFORE the tenant lookup: the PARENT
    // guard's id-scoped campaign.findMany never runs. (The account-scope
    // pre-resolve queries M's own campaigns by { userId }, which is unrelated.)
    const idScopedCalls = campaignFindManyMock.mock.calls.filter(
      (c) => (c[0] as { where?: { id?: unknown } } | undefined)?.where?.id !== undefined,
    );
    expect(idScopedCalls).toHaveLength(0);
  });

  it("404s a group whose only link is a foreign org-B campaign", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null);
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup("campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(404);
  });

  it("serves a group whose EVERY link is owned by the bound org (200)", async () => {
    viewingAs(ORG_A);
    scheduledPostFindFirstMock.mockResolvedValue(null);
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup("campA", "campA"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body._type).toBe("synced");
    expect(body.campaign.id).toBe("campA");
    // No foreign handle/name leaked into the serialized group.
    expect(JSON.stringify(body)).not.toContain("campB");
  });

  it("self-session: a group whose FIRST link is on no deal still shows the deal (and revenue) of a later link", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    scheduledPostFindFirstMock.mockResolvedValue(null);
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup(null, "campA"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaign?.id).toBe("campA");
    expect(body.revenue).not.toBeNull();
    // The links are read in a fixed order, so the pick is deterministic.
    const args = unifiedVideoFindFirstMock.mock.calls[0][0] as {
      select: { links: { orderBy?: unknown } };
    };
    expect(args.select.links.orderBy).toEqual({ id: "asc" });
  });

  it("self-session (not impersonating) is byte-identical: a mixed org-A/org-B group still serves in full", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    scheduledPostFindFirstMock.mockResolvedValue(null);
    unifiedVideoFindFirstMock.mockResolvedValue(unifiedGroup("campA", "campB"));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    // The tenant guard never ran off-impersonation.
    expect(campaignFindManyMock).not.toHaveBeenCalled();
  });
});
