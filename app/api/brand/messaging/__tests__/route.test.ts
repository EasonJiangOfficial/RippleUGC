/**
 * Tests for /api/brand/messaging.
 *
 * - Brand OWNER can GET and PATCH messaging on their master campaign.
 * - Brand MANAGER (non-owner team member) can GET but NOT PATCH.
 * - Non-brand users get 401/403 (via requireBrandSession).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const store = vi.hoisted(() => ({
  campaigns: new Map<string, any>(),
  messaging: new Map<string, any>(),
  teamMembers: [] as { userId: string; brandId: string; role: string }[],
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: {
      findFirst: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId !== undefined) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId !== undefined) list = list.filter((c) => c.userId === where.userId);
        return list[0] ?? null;
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = data.id || `camp-${store.campaigns.size + 1}`;
        const rec = { ...data, id };
        store.campaigns.set(id, rec);
        return rec;
      }),
    },
    user: {
      findUnique: vi.fn(async () => ({
        brandName: "Acme",
        brandColors: { primary: "#FF0000" },
        name: null,
      })),
    },
    campaignMessaging: {
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.messaging.values()].filter((m) => m.campaignId === where.campaignId);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return (
          [...store.messaging.values()].find(
            (m) =>
              (!where.id || m.id === where.id) &&
              (!where.campaignId || m.campaignId === where.campaignId),
          ) ?? null
        );
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.messaging.get(where.id);
        if (!existing) throw new Error("not found");
        const updated = { ...existing, ...data };
        store.messaging.set(where.id, updated);
        return updated;
      }),
    },
    $queryRaw: vi.fn(async (..._args: unknown[]) => {
      // requireBrandSession looks up BrandTeamMember via raw query when user is
      // not a BRAND role. We simulate by filtering store.teamMembers using the
      // currently-mocked session user ID.
      const session = await mockGetServerSession();
      const userId = session?.user?.id;
      return store.teamMembers.filter((m) => m.userId === userId);
    }),
  };
  return { prisma };
});

const route = await import("@/app/api/brand/messaging/route");

function asBrandOwner(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "brand@test.com" },
  });
}
function asTeamManager(userId: string, brandId: string) {
  store.teamMembers.push({ userId, brandId, role: "MANAGER" });
  mockGetServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR", email: "manager@test.com" },
  });
}
function asRandom(userId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR", email: "rando@test.com" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.campaigns.clear();
  store.messaging.clear();
  store.teamMembers.length = 0;
});

describe("GET /api/brand/messaging", () => {
  it("returns the brand's master campaign messaging list", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
      name: "Acme UGC Program",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
      guildName: "Acme HQ",
      channelName: "approvals",
    });

    asBrandOwner("brand-1");
    const res = await route.GET();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.campaignId).toBe("master-1");
    expect(body.integrations).toHaveLength(1);
    expect(body.integrations[0].id).toBe("mi-1");
  });

  it("returns empty array when no messaging is configured", async () => {
    store.campaigns.set("master-2", {
      id: "master-2",
      userId: "brand-2",
      brandId: "brand-2",
      name: "Other UGC",
    });

    asBrandOwner("brand-2");
    const res = await route.GET();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.integrations).toEqual([]);
  });

  it("rejects non-brand users with 401/403", async () => {
    asRandom("random-user-1");
    const res = await route.GET();
    expect([401, 403]).toContain(res.status);
  });
});

describe("PATCH /api/brand/messaging (OWNER only)", () => {
  it("OWNER can update channel/approvalRequired on the master", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
      name: "Acme UGC",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
      approvalRequired: false,
    });

    asBrandOwner("brand-1");
    const req = new NextRequest("https://t/api/brand/messaging", {
      method: "PATCH",
      body: JSON.stringify({
        messagingId: "mi-1",
        channelId: "discord-new",
        channelName: "new-channel",
        approvalRequired: true,
      }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.PATCH(req);

    expect(res.status).toBe(200);
    const saved = store.messaging.get("mi-1");
    expect(saved.channelId).toBe("discord-new");
    expect(saved.approvalRequired).toBe(true);
  });

  it("MANAGER cannot PATCH — returns 403", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
      name: "Acme UGC",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
      approvalRequired: false,
    });

    asTeamManager("manager-user", "brand-1");
    const req = new NextRequest("https://t/api/brand/messaging", {
      method: "PATCH",
      body: JSON.stringify({ messagingId: "mi-1", approvalRequired: true }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.PATCH(req);

    expect(res.status).toBe(403);
    expect(store.messaging.get("mi-1")?.approvalRequired).toBe(false);
  });

  it("rejects invalid body with 400", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
      name: "Acme UGC",
    });
    asBrandOwner("brand-1");
    const req = new NextRequest("https://t/api/brand/messaging", {
      method: "PATCH",
      body: JSON.stringify({ foo: "bar" }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.PATCH(req);
    expect(res.status).toBe(400);
  });
});

describe("MANAGER read-only", () => {
  it("MANAGER can GET", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
      name: "Acme UGC",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "SLACK",
    });

    asTeamManager("manager-user", "brand-1");
    const res = await route.GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.integrations).toHaveLength(1);
  });
});
