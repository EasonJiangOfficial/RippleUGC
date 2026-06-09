/**
 * Integration flow: PATCH /api/brand/campaign approval toggle (E25 / R4).
 *
 * A BRAND can force-enable Auto Feedback (requireApproval + approvalMode) on its
 * campaign, and the setting propagates to creator-side copies (read-only on the
 * creator side). A COMMUNITY org is rejected — approval is brand-managed only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const prisma: any = {
    user: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        if (!select) return u;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = u[k] ?? null;
        return out;
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId) list = list.filter((c) => c.userId === where.userId);
        if (where?.NOT?.id) list = list.filter((c) => c.id !== where.NOT.id);
        if (where?.name) list = list.filter((c) => c.name === where.name);
        return list[0] ?? null;
      }),
      findUnique: vi.fn(async ({ where }: any) =>
        where?.id ? store.campaigns.get(where.id) ?? null : null,
      ),
      create: vi.fn(async ({ data }: any) => {
        const id = data.id || genId();
        const rec = { ...data, id, createdAt: new Date() };
        store.campaigns.set(id, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.campaigns.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.campaigns.set(where.id, updated);
        return updated;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        [...store.campaigns.values()].filter(
          (c) =>
            (where?.brandId === undefined || c.brandId === where.brandId) &&
            (!where?.NOT?.userId || c.userId !== where.NOT.userId),
        ),
      ),
    },
    brandMembership: { count: vi.fn(async () => 0) },
    scheduledPost: { count: vi.fn(async () => 0) },
    postTarget: { aggregate: vi.fn(async () => ({ _sum: { viewCount: 0 } })) },
    payment: { aggregate: vi.fn(async () => ({ _sum: { amount: 0 } })) },
  };
  prisma.campaign.updateMany = vi.fn(async ({ where, data }: any) => {
    let count = 0;
    for (const [id, c] of store.campaigns.entries()) {
      const matchesBrand = where?.brandId === undefined || c.brandId === where.brandId;
      const notUser = !where?.NOT?.userId || c.userId !== where.NOT.userId;
      if (matchesBrand && notUser) {
        store.campaigns.set(id, { ...c, ...data });
        count++;
      }
    }
    return { count };
  });
  return { prisma };
});

const route = await import("@/app/api/brand/campaign/route");

function asBrand(brandId: string, orgType = "BRAND") {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "b@x.com" },
  });
  store.users.set(brandId, { id: brandId, role: "BRAND", orgType, name: null });
}

function patch(body: unknown) {
  return new NextRequest("https://t/api/brand/campaign", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.seq = 0;
});

describe("brand approval toggle — brand campaign", () => {
  it("enables requireApproval + approvalMode and propagates to creator copies", async () => {
    const brandId = "brand-1";
    asBrand(brandId);
    store.campaigns.set("master", {
      id: "master",
      userId: brandId,
      brandId,
      name: "Acme UGC",
      requireApproval: false,
      approvalMode: "NONE",
      createdAt: new Date(),
    });
    // A creator-side copy of the brand campaign.
    store.campaigns.set("copy", {
      id: "copy",
      userId: "creator-1",
      brandId,
      name: "Acme UGC",
      requireApproval: false,
      approvalMode: "NONE",
    });

    const res = await route.PATCH(
      patch({ requireApproval: true, approvalMode: "DISCORD" }),
    );
    expect(res.status).toBe(200);

    expect(store.campaigns.get("master").requireApproval).toBe(true);
    expect(store.campaigns.get("master").approvalMode).toBe("DISCORD");
    // Propagated to the creator copy (read-only on their side).
    expect(store.campaigns.get("copy").requireApproval).toBe(true);
    expect(store.campaigns.get("copy").approvalMode).toBe("DISCORD");
  });
});

describe("brand approval toggle — community org rejected (E25)", () => {
  it("a COMMUNITY org cannot enable approval ⇒ 403", async () => {
    const brandId = "community-1";
    asBrand(brandId, "COMMUNITY");
    store.campaigns.set("master", {
      id: "master",
      userId: brandId,
      brandId,
      name: "Community",
      requireApproval: false,
      approvalMode: "NONE",
      createdAt: new Date(),
    });

    const res = await route.PATCH(
      patch({ requireApproval: true, approvalMode: "ON_SITE" }),
    );
    expect(res.status).toBe(403);
    // Setting was NOT applied.
    expect(store.campaigns.get("master").requireApproval).toBe(false);
  });
});
