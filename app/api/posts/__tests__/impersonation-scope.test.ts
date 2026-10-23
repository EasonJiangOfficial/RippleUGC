/**
 * GET /api/posts — impersonation cross-tenant scope (VIEW-AS wave A / A3, list).
 *
 * Threat model: leader L runs org A (scopeOrgId). Member M ALSO belongs to brand
 * B. L "views as" M. The list is `where: { userId: M }`, so M's brand-B posts
 * would load. Under impersonation only posts whose CAMPAIGN is owned by the bound
 * org are visible; a post with NO campaign linkage is denied (fail-closed).
 * Non-impersonated self-access is byte-identical.
 *
 * The real scopeControlledCampaignIds runs against mocked Prisma. SIM-VS-LIVE:
 * proves the filter logic + wiring, NOT live projection or cookie resolution.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { plannerLegs } from "@/__tests__/helpers/planner-legs";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
    trendingFormat: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/ultra/snap-schedule", () => ({
  createManagedUltraPost: vi.fn(),
  isVaGridManaged: vi.fn(() => false),
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
}));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn() }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

import { GET } from "@/app/api/posts/route";

/**
 * GET /api/posts issues TWO phase legs (active rows first, terminal rows with
 * the leftover budget) since 2026-08-02, so a flat `mockResolvedValue` would
 * hand the same fixture to both legs and every row would appear twice.
 * `plannerLegs` splits the fixture across the legs the way Postgres would.
 */
function setPlannerRows<T>(rows: T[]) {
  mocks.prisma.scheduledPost.findMany.mockImplementation(plannerLegs(rows));
}


const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";

function req() {
  return new NextRequest("http://localhost/api/posts");
}

function post(id: string, campaignId: string | null) {
  return {
    id,
    userId: MEMBER,
    campaignId,
    status: "SCHEDULED",
    trendingFormatId: null,
    video: null,
    targets: [], plannedEditRequests: [],
  };
}

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

/**
 * Faithful stand-in for Prisma's relation filter on the r4 account-scope predicate
 * `{ userId, campaign: { OR: [{ brandId }, { brandId: null, masterCampaignId: { in } }] } }`,
 * evaluated against an account's CURRENT campaign tenant. Absent predicate → row
 * survives (self / not impersonating).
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.trendingFormat.findMany.mockResolvedValue([]);
  mocks.prisma.connectedAccount.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
  setPlannerRows([
    post("postA", "campA"),
    post("postB", "campB"),
    post("postNoCampaign", null),
  ]);
});

describe("GET /api/posts — impersonation tenant scope", () => {
  it("shows ONLY bound-org-campaign posts; brand-B posts and campaignless posts are hidden (fail-closed)", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((p: { id: string }) => p.id)).toEqual(["postA"]);
  });

  it("returns EMPTY when NONE of the member's posts belong to the bound org", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: "brand-UNRELATED",
      impersonating: true,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("self-session (not impersonating) is byte-identical: ALL posts shown, no scope resolver run", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });

    const res = await GET(req());
    const body = await res.json();
    expect(body.map((p: { id: string }) => p.id)).toEqual([
      "postA",
      "postB",
      "postNoCampaign",
    ]);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });

  // ── Reassignment escape (codex FINAL sweep) ──────────────────────────────
  // A visible bound-org post carries a target on an account reassigned to a
  // foreign org: the target relation is constrained to the in-scope account set,
  // so the reassigned handle never serializes on the list.
  it("F-sweep: a bound-org post's target on a REASSIGNED account is not serialized", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: "leader-L",
      scopeOrgId: ORG_A,
      impersonating: true,
      error: null,
    });
    mocks.prisma.campaign.findMany.mockImplementation((args: { where?: { brandId?: null; id?: { in?: string[] } } }) =>
      Promise.resolve(
        // resolveScopeOwnedMasterIds' replica query (brandId:null) → M has none.
        args?.where?.brandId === null
          ? []
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );
    // Each raw target's account carries its CURRENT campaign tenant: acc-good is on
    // campA (org A, in scope); acc-foreign was reassigned to org B. The r4 relation
    // predicate reads that CURRENT campaign atomically at the targets `where`.
    const accountCampaign: Record<string, { brandId: string | null; masterCampaignId: string | null }> = {
      "acc-good": { brandId: ORG_A, masterCampaignId: null },
      "acc-foreign": { brandId: ORG_B, masterCampaignId: null },
    };
    // The route fetches in TWO phase legs (2026-08-02). The scope predicate is
    // a security control, so it has to ride BOTH `include`s — scoping one leg
    // and forgetting the other leaks a reassigned account's handle for every
    // row that happens to sit in the unscoped leg. Record what each leg was
    // handed and assert on all of them below.
    const legScopes: Array<Parameters<typeof passesAccountScope>[0]> = [];
    mocks.prisma.scheduledPost.findMany.mockImplementation((args: {
      where?: { creativePhase?: { in?: string[]; notIn?: string[] } };
      include?: { targets?: { where?: { connectedAccount?: Parameters<typeof passesAccountScope>[0] } } };
    }) => {
      const caWhere = args?.include?.targets?.where?.connectedAccount;
      legScopes.push(caWhere);
      const rawTargets = [
        { id: "tg", connectedAccountId: "acc-good", viewCount: 1, status: "PUBLISHED", platformPostId: "GOOD", connectedAccount: { id: "acc-good", platform: "TIKTOK", username: "good_h" } },
        { id: "tf", connectedAccountId: "acc-foreign", viewCount: 2, status: "PUBLISHED", platformPostId: "FOREIGN", connectedAccount: { id: "acc-foreign", platform: "TIKTOK", username: "foreign_h" } },
      ];
      // predicate absent (regression) → passesAccountScope true → foreign survives → RED.
      const kept = rawTargets.filter((t) =>
        passesAccountScope(caWhere, accountCampaign[t.connectedAccountId]),
      );
      // postA is NOT_STARTED, so it belongs to the ACTIVE leg only.
      return Promise.resolve(
        args?.where?.creativePhase?.in
          ? []
          : [{ ...post("postA", "campA"), targets: kept }],
      );
    });

    const res = await GET(req());
    const serialized = JSON.stringify(await res.json());
    expect(serialized).toContain("good_h");
    expect(serialized).not.toContain("foreign_h");
    expect(serialized).not.toContain("acc-foreign");

    // Every leg the route issued carried the scope predicate — not just the
    // first one.
    expect(legScopes.length).toBeGreaterThan(1);
    for (const scope of legScopes) {
      expect(scope).toBeTruthy();
      expect(passesAccountScope(scope, accountCampaign["acc-foreign"])).toBe(false);
    }
  });
});
