/**
 * Tests for /api/campaigns/[id]/messaging — brand/creator ACL.
 *
 * For a brand campaign (creator's copy of a brand's program):
 *  - GET returns the BRAND's master messaging config (read-only).
 *  - PATCH/DELETE from the creator are rejected with 403.
 *
 * For personal campaigns, the existing owner-only behavior is preserved.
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
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const prisma = {
    campaign: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const c = store.campaigns.get(where.id);
        if (!c) return null;
        if (!select) return c;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (c as any)[k] ?? null;
        return out;
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId !== undefined) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId !== undefined) list = list.filter((c) => c.userId === where.userId);
        return list[0] ?? null;
      }),
    },
    campaignMessaging: {
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.messaging.values()].filter((m) => m.campaignId === where.campaignId);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const list = [...store.messaging.values()].filter(
          (m) =>
            (!where.id || m.id === where.id) &&
            (!where.campaignId || m.campaignId === where.campaignId),
        );
        return list[0] ?? null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.messaging.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.messaging.set(where.id, updated);
        return updated;
      }),
      delete: vi.fn(async ({ where }: any) => {
        store.messaging.delete(where.id);
        return { id: where.id };
      }),
    },
  };
  return { prisma };
});

const route = await import("@/app/api/campaigns/[id]/messaging/route");

function asUser(id: string, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue({
    user: { id, role, email: `${id}@test.com` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.campaigns.clear();
  store.messaging.clear();
  store.seq = 0;
});

describe("GET /api/campaigns/[id]/messaging (brand campaign, creator viewer)", () => {
  it("returns the brand's master config read-only", async () => {
    // Brand master.
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
    });
    // Creator's copy of the brand campaign.
    store.campaigns.set("creator-copy-1", {
      id: "creator-copy-1",
      userId: "creator-1",
      brandId: "brand-1",
    });
    // Messaging lives on the master.
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
      guildName: "Acme HQ",
      channelName: "approvals",
    });

    asUser("creator-1");
    const req = new NextRequest("https://t/api/campaigns/creator-copy-1/messaging");
    const res = await route.GET(req, { params: Promise.resolve({ id: "creator-copy-1" }) });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe("mi-1");
    expect(body[0].guildName).toBe("Acme HQ");
  });
});

describe("PATCH /api/campaigns/[id]/messaging (creator on brand campaign)", () => {
  it("returns 403 because brand owns messaging", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
    });
    store.campaigns.set("creator-copy-1", {
      id: "creator-copy-1",
      userId: "creator-1",
      brandId: "brand-1",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
      approvalRequired: false,
    });

    asUser("creator-1");
    const req = new NextRequest("https://t/api/campaigns/creator-copy-1/messaging", {
      method: "PATCH",
      body: JSON.stringify({ messagingId: "mi-1", approvalRequired: true }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.PATCH(req, { params: Promise.resolve({ id: "creator-copy-1" }) });

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/brand controls/i);
    // And the messaging row is untouched.
    expect(store.messaging.get("mi-1")?.approvalRequired).toBe(false);
  });
});

describe("DELETE /api/campaigns/[id]/messaging (creator on brand campaign)", () => {
  it("returns 403 and does not delete the brand's integration", async () => {
    store.campaigns.set("master-1", {
      id: "master-1",
      userId: "brand-1",
      brandId: "brand-1",
    });
    store.campaigns.set("creator-copy-1", {
      id: "creator-copy-1",
      userId: "creator-1",
      brandId: "brand-1",
    });
    store.messaging.set("mi-1", {
      id: "mi-1",
      campaignId: "master-1",
      platform: "DISCORD",
    });

    asUser("creator-1");
    const req = new NextRequest(
      "https://t/api/campaigns/creator-copy-1/messaging?messagingId=mi-1",
      { method: "DELETE" },
    );
    const res = await route.DELETE(req, { params: Promise.resolve({ id: "creator-copy-1" }) });

    expect(res.status).toBe(403);
    expect(store.messaging.has("mi-1")).toBe(true);
  });
});

describe("Personal (non-brand) campaign", () => {
  it("owner can PATCH their own messaging", async () => {
    store.campaigns.set("personal-1", {
      id: "personal-1",
      userId: "creator-1",
      brandId: null,
    });
    store.messaging.set("mi-2", {
      id: "mi-2",
      campaignId: "personal-1",
      platform: "DISCORD",
      approvalRequired: false,
    });

    asUser("creator-1");
    const req = new NextRequest("https://t/api/campaigns/personal-1/messaging", {
      method: "PATCH",
      body: JSON.stringify({ messagingId: "mi-2", approvalRequired: true }),
      headers: { "content-type": "application/json" },
    });
    const res = await route.PATCH(req, { params: Promise.resolve({ id: "personal-1" }) });

    expect(res.status).toBe(200);
    expect(store.messaging.get("mi-2")?.approvalRequired).toBe(true);
  });

  it("non-owner cannot access", async () => {
    store.campaigns.set("personal-1", {
      id: "personal-1",
      userId: "creator-1",
      brandId: null,
    });
    asUser("other-creator");
    const req = new NextRequest("https://t/api/campaigns/personal-1/messaging");
    const res = await route.GET(req, { params: Promise.resolve({ id: "personal-1" }) });
    expect(res.status).toBe(404);
  });
});
