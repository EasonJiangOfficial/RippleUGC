/**
 * Integration flow: invite sent → user registers → user accepts invite.
 *
 * The token persistence (localStorage) is client-side — this test focuses
 * purely on the API contract:
 *   1. POST /api/brand/invites generates a token (no user yet).
 *   2. A creator account is created (simulating signup).
 *   3. POST /api/invites/[token]/accept creates BrandMembership + creator-side
 *      campaign mirror.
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
  brandInvites: new Map<string, any>(),
  memberships: new Map<string, any>(),
  connectedAccounts: new Map<string, any>(),
  seq: 0,
}));

/**
 * The accept route fires `autoAddBrandCreatorsAsInspirationSources` as a
 * fire-and-forget side effect (`void ...`, app/api/invites/[token]/accept/
 * route.ts:139 and :183). This suite does not test inspiration sync, and its
 * prisma mock deliberately models only the accept flow — so the real function
 * threw `TypeError: Cannot read properties of undefined (reading 'findMany')`
 * on its first delegate call and lib/brand-inspiration.ts's deliberate catch
 * ("Never block the caller's lifecycle event on inspiration-sync failures")
 * swallowed it, printing a stack per accept. The tests passed throughout; the
 * output was pure noise, and it drowned real signal in CI logs.
 *
 * Stubbing the boundary is this repo's EXISTING convention for this exact
 * route — app/api/invites/[token]/accept/__tests__/{payment-copy,cap-gating,
 * community-redirect}.test.ts and app/api/invites/[token]/__tests__/route.test.ts
 * all already do it. These two suites were simply the ones that missed it.
 *
 * Nothing measurable changes: the fan-out already terminated at its first
 * statement, so a no-op stub does exactly what the real call was doing, minus
 * the stack trace. Inspiration fan-out itself is covered directly by
 * inspiration-fanout.test.ts.
 */
vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => {}),
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const u =
          store.users.get(where.id) ||
          [...store.users.values()].find((x) => x.email === where.email);
        if (!u) return null;
        if (!select) return u;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k] ?? null;
        return out;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const u = store.users.get(where.id);
        if (!u) return { count: 0 };
        if (where.onboardingCompleted !== undefined && (u as any).onboardingCompleted !== where.onboardingCompleted) {
          return { count: 0 };
        }
        Object.assign(u as any, data);
        return { count: 1 };
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId) list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId) list = list.filter((c) => c.userId === where.userId);
        // The accept route's same-name lookup is scoped to active rows.
        if (where?.name !== undefined) list = list.filter((c) => c.name === where.name);
        if (where?.archivedAt === null) list = list.filter((c) => c.archivedAt == null);
        if (orderBy?.createdAt === "asc") list.sort((a, b) => +a.createdAt - +b.createdAt);
        return list[0] ?? null;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        if (where?.id) return store.campaigns.get(where.id) ?? null;
        if (where?.userId_name) {
          return (
            [...store.campaigns.values()].find(
              (c) => c.userId === where.userId_name.userId && c.name === where.userId_name.name
            ) ?? null
          );
        }
        return null;
      }),
      findMany: vi.fn(async () => []),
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
    },
    brandInvite: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const invite = [...store.brandInvites.values()].find((i) => i.token === where.token);
        if (!invite) return null;
        const hydrated: any = { ...invite };
        if (include?.campaign) hydrated.campaign = store.campaigns.get(invite.campaignId);
        if (include?.brand) hydrated.brand = store.users.get(invite.brandId);
        return hydrated;
      }),
      findMany: vi.fn(async () => []),
      create: vi.fn(async ({ data }: any) => {
        const id = genId();
        const rec = { ...data, id, createdAt: new Date() };
        store.brandInvites.set(id, rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.brandInvites.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.brandInvites.set(where.id, updated);
        return updated;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const existing = store.brandInvites.get(where.id);
        if (!existing) return { count: 0 };
        if (where.status && existing.status !== where.status) return { count: 0 };
        const updated = { ...existing, ...data };
        store.brandInvites.set(where.id, updated);
        return { count: 1 };
      }),
    },
    brandMembership: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.brandId_creatorId.brandId}:${where.brandId_creatorId.creatorId}`;
        return store.memberships.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, create }: any) => {
        const key = `${where.brandId_creatorId.brandId}:${where.brandId_creatorId.creatorId}`;
        if (store.memberships.has(key)) return store.memberships.get(key);
        const rec = { ...create, id: genId(), joinedAt: new Date() };
        store.memberships.set(key, rec);
        return rec;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async () => []),
    },
    publicCreator: { upsert: vi.fn(async ({ create }: any) => ({ ...create, id: "pc" })) },
    inspirationSource: { upsert: vi.fn(async () => ({ id: "is" })) },
    // Simulate Prisma interactive transaction by passing the same mocked
    // `prisma` as the tx client. Required because the invites POST route
    // wraps its create logic in prisma.$transaction.
    $transaction: vi.fn(async (arg: any) => {
      if (typeof arg === "function") return arg(prisma);
      return Promise.all(arg);
    }),
  };
  return { prisma };
});

const mockSendBrandInviteEmail = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ id: "e" }))
);
vi.mock("@/lib/brand-invite-email", () => ({
  sendBrandInviteEmail: (...args: unknown[]) => mockSendBrandInviteEmail(...args),
}));

vi.mock("@/lib/refresh/targets", () => ({
  linkPublicCreatorToCampaign: vi.fn(async () => "link-1"),
  deleteCampaignRefreshLinks: vi.fn(async () => 0),
}));


// The accept route now plan-cap-gates new-campaign creation; this onboarding
// flow isn't about the cap, so always-allow. Cap coverage lives in
// app/api/invites/[token]/accept/__tests__/cap-gating.test.ts.
vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(async () => ({ allowed: true })),
}));
const createNotificationSpy = vi.hoisted(() => vi.fn(async () => ({ id: "n" })));
vi.mock("@/lib/notification-service", () => ({
  createNotification: createNotificationSpy,
}));

process.env.NEXTAUTH_URL = "https://test.app";

const brandInvitesRoute = await import("@/app/api/brand/invites/route");
const acceptRoute = await import("@/app/api/invites/[token]/accept/route");

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.brandInvites.clear();
  store.memberships.clear();
  store.connectedAccounts.clear();
  store.seq = 0;
});

describe("Flow: onboarding + invite acceptance", () => {
  it("invite sent before user exists → user registers → accept succeeds", async () => {
    const brandId = "brand-1";
    const campaignId = "camp-1";
    store.users.set(brandId, {
      id: brandId,
      role: "BRAND",
      brandName: "Acme",
      name: "Acme",
      email: "acme@test.com",
    });
    store.campaigns.set(campaignId, {
      id: campaignId,
      userId: brandId,
      brandId,
      name: "Acme UGC Program",
      description: "",
      color: "#FF0000",
      paymentPerVideo: 75,
      viewBonuses: [],
      inviteCode: "ACME",
      createdAt: new Date(),
    });

    // STEP 1: brand invites an email that has no account
    mockGetServerSession.mockResolvedValue({
      user: { id: brandId, role: "BRAND", email: "acme@test.com" },
    });
    const req = new NextRequest("https://test.app/api/brand/invites", {
      method: "POST",
      body: JSON.stringify({ email: "newuser@example.com" }),
      headers: { "content-type": "application/json" },
    });
    const res = await brandInvitesRoute.POST(req);
    expect(res.status).toBe(201);
    const token = [...store.brandInvites.values()][0].token;

    // No in-app notification should have fired — the user doesn't exist yet
    expect(createNotificationSpy).not.toHaveBeenCalled();

    // STEP 2: simulate registration + onboarding — user exists now
    const creatorId = "creator-new";
    store.users.set(creatorId, {
      id: creatorId,
      role: "CREATOR",
      email: "newuser@example.com",
      name: null,
    });

    // STEP 3: POST /api/invites/[token]/accept as the new creator
    mockGetServerSession.mockResolvedValue({
      user: { id: creatorId, role: "CREATOR", email: "newuser@example.com" },
    });
    const acceptReq = new NextRequest(`https://test.app/api/invites/${token}/accept`, {
      method: "POST",
    });
    const acceptRes = await acceptRoute.POST(acceptReq, {
      params: Promise.resolve({ token }),
    });
    expect(acceptRes.status).toBe(200);

    // STEP 4: BrandMembership + creator-side campaign created
    expect(store.memberships.size).toBe(1);
    const memberships = [...store.memberships.values()];
    expect(memberships[0]).toMatchObject({ brandId, creatorId });

    // Creator-side campaign was created (name matches brand's)
    const creatorCampaigns = [...store.campaigns.values()].filter(
      (c) => c.userId === creatorId
    );
    expect(creatorCampaigns).toHaveLength(1);
    expect(creatorCampaigns[0].name).toBe("Acme UGC Program");
    expect(creatorCampaigns[0].paymentPerVideo).toBe(75);
    expect(creatorCampaigns[0].brandId).toBe(brandId);

    // Brand was notified (BRAND_INVITE_ACCEPTED)
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: brandId, type: "BRAND_INVITE_ACCEPTED" })
    );
  });

  it("email mismatch blocks accept (can't hijack another user's invite)", async () => {
    const brandId = "brand-1";
    store.users.set(brandId, { id: brandId, role: "BRAND", brandName: "Acme" });
    store.campaigns.set("camp-1", {
      id: "camp-1",
      userId: brandId,
      brandId,
      name: "Acme UGC Program",
      createdAt: new Date(),
    });
    mockGetServerSession.mockResolvedValue({
      user: { id: brandId, role: "BRAND", email: "acme@test.com" },
    });
    await brandInvitesRoute.POST(
      new NextRequest("https://test.app/api/brand/invites", {
        method: "POST",
        body: JSON.stringify({ email: "target@example.com" }),
        headers: { "content-type": "application/json" },
      })
    );
    const token = [...store.brandInvites.values()][0].token;

    const hijacker = "hijacker-1";
    store.users.set(hijacker, {
      id: hijacker,
      role: "CREATOR",
      email: "different@example.com",
    });
    mockGetServerSession.mockResolvedValue({
      user: { id: hijacker, role: "CREATOR", email: "different@example.com" },
    });

    const res = await acceptRoute.POST(
      new NextRequest(`https://test.app/api/invites/${token}/accept`, { method: "POST" }),
      { params: Promise.resolve({ token }) }
    );
    expect(res.status).toBe(403);
    expect(store.memberships.size).toBe(0);
  });
});
