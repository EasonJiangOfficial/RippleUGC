import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({ membership: vi.fn(), session: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/brand-auth", () => ({ requireOrgSession: m.session }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  user: {
    findUnique: async () => ({ role: "BRAND", orgType: "COMMUNITY", brandName: "Community", name: null, adminRole: "NONE" }),
    findFirst: async () => ({ id: "coach" }),
  },
  brandMembership: { findUnique: m.membership },
  connectedAccount: { count: async () => 1 },
} }));
vi.mock("@/lib/community/discord-digest", () => ({ resolveOrgDiscordConnection: vi.fn(), resolveDigestChannelId: vi.fn() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 4 }),
  peekRateLimit: async () => ({ remaining: 5 }),
  sharedRedis: () => ({ zrange: async () => [] }),
}));
vi.mock("@/lib/refresh/creator-accounts", () => ({ refreshCreatorAccounts: m.refresh }));
vi.mock("@/lib/site-settings", () => ({ getSiteSettings: async () => ({ viewFreezeDays: 14 }) }));
vi.mock("@/lib/sync/manual-account-refresh", () => ({ createManualRefreshContext: () => ({ pfmSyncs: new Map() }) }));
vi.mock("@/lib/matching/after-refresh", () => ({ awaitMatchJobs: async () => ({ completed: 1, failed: 0, pending: 0 }) }));

import { GET, POST } from "../route";
import { requireOrgMemberGate } from "@/lib/org/post-detail";

const request = (method: "GET" | "POST") => new NextRequest("http://localhost/api/org/members/coach/refresh?orgKind=community", { method });
const params = { params: Promise.resolve({ creatorId: "coach" }) };

beforeEach(() => {
  vi.clearAllMocks();
  // Auth resolved the signed-in coach's OWNER seat to this community.
  m.session.mockResolvedValue({ userId: "coach", brandId: "community", error: null });
  m.membership.mockResolvedValue({ id: "membership" });
  m.refresh.mockResolvedValue({ synced: 0, accounts: 1, matchJobId: "fresh-job" });
});

describe("refresh-only self access through the real member gate", () => {
  it("lets a coach who is also a member GET and POST their own refresh", async () => {
    expect((await GET(request("GET"), params)).status).toBe(200);
    const response = await POST(request("POST"), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ synced: 0, matched: true });
    expect(m.refresh).toHaveBeenCalledOnce();
    expect(m.membership).toHaveBeenCalledWith({ where: { brandId_creatorId: { brandId: "community", creatorId: "coach" } }, select: { id: true } });
  });

  it("still refuses self when the caller omits the option", async () => {
    expect((await requireOrgMemberGate(request("GET"), "coach")).error?.status).toBe(403);
    expect(m.membership).not.toHaveBeenCalled();
  });

  it("still refuses a coach with no membership for GET and POST", async () => {
    m.membership.mockResolvedValue(null);
    expect((await GET(request("GET"), params)).status).toBe(403);
    expect((await POST(request("POST"), params)).status).toBe(403);
    expect(m.refresh).not.toHaveBeenCalled();
  });
});
