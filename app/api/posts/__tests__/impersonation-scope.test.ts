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
    targets: [],
  };
}

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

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
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([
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
    mocks.prisma.campaign.findMany.mockImplementation((args: { where?: { userId?: string; id?: { in?: string[] } } }) =>
      Promise.resolve(
        args?.where?.userId
          ? [TENANT.campA]
          : (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
    );
    mocks.prisma.connectedAccount.findMany.mockResolvedValue([{ id: "acc-good" }]);
    // scheduledPost.findMany honors the targets where predicate.
    mocks.prisma.scheduledPost.findMany.mockImplementation((args: {
      include?: { targets?: { where?: { connectedAccountId?: { in?: string[] } } } };
    }) => {
      const allowed = args?.include?.targets?.where?.connectedAccountId?.in;
      const rawTargets = [
        { id: "tg", connectedAccountId: "acc-good", viewCount: 1, status: "PUBLISHED", platformPostId: "GOOD", connectedAccount: { id: "acc-good", platform: "TIKTOK", username: "good_h" } },
        { id: "tf", connectedAccountId: "acc-foreign", viewCount: 2, status: "PUBLISHED", platformPostId: "FOREIGN", connectedAccount: { id: "acc-foreign", platform: "TIKTOK", username: "foreign_h" } },
      ];
      const kept = allowed ? rawTargets.filter((t) => allowed.includes(t.connectedAccountId)) : rawTargets;
      return Promise.resolve([{ ...post("postA", "campA"), targets: kept }]);
    });

    const res = await GET(req());
    const serialized = JSON.stringify(await res.json());
    expect(serialized).toContain("good_h");
    expect(serialized).not.toContain("foreign_h");
    expect(serialized).not.toContain("acc-foreign");
  });
});
