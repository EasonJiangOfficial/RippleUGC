/**
 * Integration flow: full invite → accept → appears on creators page.
 *
 * This is a true multi-route integration test: the same in-memory Prisma mock
 * is shared across POST /api/brand/invites, POST /api/invites/[token]/accept,
 * and GET /api/brand/creators. Data written by one route is observable by the next.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Session mock (switchable per assertion) ─────────────────────────────────
const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

// ─── Prisma mock — shared in-memory store ────────────────────────────────────
const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  brandInvites: new Map<string, any>(),
  memberships: new Map<string, any>(), // key: `${brandId}:${creatorId}`
  notifications: [] as any[],
  connectedAccounts: new Map<string, any>(),
  scheduledPosts: new Map<string, any>(),
  postTargets: new Map<string, any>(),
  payments: new Map<string, any>(),
  publicCreators: new Map<string, any>(),
  inspirationSources: new Map<string, any>(),
  seq: 0,
}));

const mockPrisma = vi.hoisted(() => {
  // Closure capture trick for vi.hoisted — see below for the actual factory.
  return {} as Record<string, any>;
});

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;

  const prisma = {
    // GET /api/brand/creators calls getPublicProfileUrls, which reads
    // prisma.user.findMany for the "View portfolio" links. Stub it empty.
    portfolio: { findMany: vi.fn(async () => []) },
    user: {
      findMany: vi.fn(async () => []),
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
        // Supports the accept route's idempotent onboarding flip:
        // where: { id, onboardingCompleted: false }.
        const u = store.users.get(where.id);
        if (!u) return { count: 0 };
        if (
          where.onboardingCompleted !== undefined &&
          Boolean((u as any).onboardingCompleted) !== where.onboardingCompleted
        ) {
          return { count: 0 };
        }
        store.users.set(where.id, { ...u, ...data });
        return { count: 1 };
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId)
          list = list.filter((c) => c.brandId === where.brandId);
        if (where?.userId)
          list = list.filter((c) => c.userId === where.userId);
        // The accept route's same-name lookup is scoped to active rows.
        if (where?.name !== undefined)
          list = list.filter((c) => c.name === where.name);
        if (where?.archivedAt === null)
          list = list.filter((c) => c.archivedAt == null);
        if (orderBy?.createdAt === "asc")
          list.sort((a, b) => +a.createdAt - +b.createdAt);
        return list[0] ?? null;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        if (where?.id) return store.campaigns.get(where.id) ?? null;
        if (where?.userId_name) {
          const { userId, name } = where.userId_name;
          return (
            [...store.campaigns.values()].find(
              (c) => c.userId === userId && c.name === name
            ) ?? null
          );
        }
        return null;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId) {
          if (where.brandId?.in) list = list.filter((c) => where.brandId.in.includes(c.brandId));
          else list = list.filter((c) => c.brandId === where.brandId);
        }
        if (where?.userId?.not)
          list = list.filter((c) => c.userId !== where.userId.not);
        return list;
      }),
      create: vi.fn(async ({ data }: any) => {
        const id = data.id || genId();
        const rec = {
          ...data,
          id,
          createdAt: new Date(),
          inviteCode: data.inviteCode ?? "CODE0001",
          viewBonuses: data.viewBonuses ?? null,
          paymentPerVideo: data.paymentPerVideo ?? null,
          basePayMinViews: data.basePayMinViews ?? 0,
          viewBonusMode: data.viewBonusMode ?? "ADD",
          requireApproval: data.requireApproval ?? false,
        };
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
      findFirst: vi.fn(async ({ where }: any) => {
        const list = [...store.brandInvites.values()];
        return (
          list.find(
            (i) =>
              i.brandId === where.brandId &&
              i.email === where.email &&
              i.status === where.status &&
              (!where.createdAt?.gte || i.createdAt >= where.createdAt.gte)
          ) ?? null
        );
      }),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const invite = [...store.brandInvites.values()].find(
          (i) => i.token === where.token
        );
        if (!invite) return null;
        if (!include) return invite;
        const hydrated: any = { ...invite };
        if (include.campaign) hydrated.campaign = store.campaigns.get(invite.campaignId);
        if (include.brand) hydrated.brand = store.users.get(invite.brandId);
        return hydrated;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.brandInvites.values()].filter(
          (i) => i.brandId === where.brandId
        );
      }),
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
        // Supports the atomic-claim pattern: where: { id, status: "PENDING" }.
        // Only flips the record if its current status matches.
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
      findMany: vi.fn(async ({ where, include }: any) => {
        const list = [...store.memberships.values()].filter(
          (m) => m.brandId === where.brandId
        );
        if (!include?.creator) return list;
        return list.map((m) => ({
          ...m,
          creator: store.users.get(m.creatorId) ?? null,
        }));
      }),
      upsert: vi.fn(async ({ where, create }: any) => {
        const key = `${where.brandId_creatorId.brandId}:${where.brandId_creatorId.creatorId}`;
        if (store.memberships.has(key)) return store.memberships.get(key);
        const rec = { ...create, id: genId(), joinedAt: new Date() };
        store.memberships.set(key, rec);
        return rec;
      }),
      count: vi.fn(async ({ where }: any) => {
        return [...store.memberships.values()].filter(
          (m) => m.brandId === where.brandId
        ).length;
      }),
    },
    notification: {
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, id: genId(), createdAt: new Date() };
        store.notifications.push(rec);
        return rec;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: any) => {
        let list = [...store.connectedAccounts.values()];
        if (where?.userId) {
          if (where.userId.in) list = list.filter((a) => where.userId.in.includes(a.userId));
          else list = list.filter((a) => a.userId === where.userId);
        }
        if (where?.disconnectedAt === null)
          list = list.filter((a) => a.disconnectedAt === null);
        return list;
      }),
    },
    scheduledPost: {
      findMany: vi.fn(async () => []),
    },
    // brand/creators now sources views from PlatformPost (lib/brand-view-stats).
    platformPost: {
      findMany: vi.fn(async () => []),
    },
    postTarget: {
      groupBy: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _sum: { viewCount: 0 } })),
    },
    payment: {
      groupBy: vi.fn(async () => []),
    },
    progressLogEntry: {
      findMany: vi.fn(async () => []),
    },
    publicCreator: {
      upsert: vi.fn(async ({ where, create }: any) => {
        const key = `${where.platform_username.platform}:${where.platform_username.username}`;
        if (store.publicCreators.has(key)) return store.publicCreators.get(key);
        const rec = { ...create, id: genId() };
        store.publicCreators.set(key, rec);
        return rec;
      }),
    },
    inspirationSource: {
      upsert: vi.fn(async ({ where, create }: any) => {
        const key = `${where.campaignId_publicCreatorId.campaignId}:${where.campaignId_publicCreatorId.publicCreatorId}`;
        if (store.inspirationSources.has(key))
          return store.inspirationSources.get(key);
        const rec = { ...create, id: genId() };
        store.inspirationSources.set(key, rec);
        return rec;
      }),
    },
    $queryRaw: vi.fn(async () => []),
    // Simulate a Prisma interactive transaction by invoking the callback
    // with the same mocked `prisma` as the transaction client. This matches
    // how invites route wraps create logic in prisma.$transaction.
    $transaction: vi.fn(async (arg: any) => {
      if (typeof arg === "function") {
        return arg(prisma);
      }
      // Array form: run sequentially.
      return Promise.all(arg);
    }),
  };

  Object.assign(mockPrisma, prisma);
  // The brand-org invite accept takes the deal-cap lock in a transaction.
  Object.assign(prisma, {
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  });
  return { prisma };
});

// ─── Mock dependent libs ─────────────────────────────────────────────────────
// The accept route now gates new-campaign creation on the plan cap. This flow
// test isn't about the cap (it's about invite → membership → creators list), so
// always-allow. Dedicated cap-gating coverage lives in
// app/api/invites/[token]/accept/__tests__/cap-gating.test.ts.
vi.mock("@/lib/refresh/targets", () => ({
  linkPublicCreatorToCampaign: vi.fn(async () => "link-1"),
  deleteCampaignRefreshLinks: vi.fn(async () => 0),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: vi.fn(async () => ({ allowed: true })),
}));

const mockSendBrandInviteEmail = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]) => ({ id: "email-sent" }))
);
vi.mock("@/lib/brand-invite-email", () => ({
  sendBrandInviteEmail: (...args: unknown[]) => mockSendBrandInviteEmail(...args),
}));

// notification-service uses createNotification which talks to prisma.notification.
// We mock it to bypass the email side and capture calls directly.
const createNotificationSpy = vi.hoisted(() => vi.fn(async (params: any) => {
  store.notifications.push({ ...params, id: `notif-${Date.now()}-${Math.random()}`, createdAt: new Date() });
  return { id: "notif" };
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: createNotificationSpy,
}));

// Seed env
process.env.NEXTAUTH_URL = "https://test.app";

// Import routes AFTER mocks are set up
const brandInvitesRoute = await import("@/app/api/brand/invites/route");
const acceptRoute = await import("@/app/api/invites/[token]/accept/route");
const brandCreatorsRoute = await import("@/app/api/brand/creators/route");

// ─── Helpers ────────────────────────────────────────────────────────────────
function seedBrand(brandId = "brand-1") {
  store.users.set(brandId, {
    id: brandId,
    role: "BRAND",
    email: "acme@test.com",
    brandName: "Acme",
    brandLogo: null,
    name: "Acme Inc",
  });
  const campaignId = "camp-1";
  store.campaigns.set(campaignId, {
    id: campaignId,
    userId: brandId,
    brandId,
    name: "Acme UGC Program",
    description: "",
    color: "#FF0000",
    inviteCode: "ACME1234",
    paymentPerVideo: 50,
    viewBonuses: [],
    basePayMinViews: 0,
    viewBonusMode: "ADD",
    requireApproval: false,
    createdAt: new Date(),
  });
  return { brandId, campaignId };
}

function seedCreator(creatorId = "creator-1", email = "jane@example.com") {
  store.users.set(creatorId, {
    id: creatorId,
    role: "CREATOR",
    email,
    name: "Jane Doe",
    image: null,
  });
  return creatorId;
}

function asBrandSession(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "acme@test.com" },
  });
}
function asCreatorSession(creatorId: string, email: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: creatorId, role: "CREATOR", email },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.brandInvites.clear();
  store.memberships.clear();
  store.notifications.length = 0;
  store.connectedAccounts.clear();
  store.scheduledPosts.clear();
  store.postTargets.clear();
  store.payments.clear();
  store.publicCreators.clear();
  store.inspirationSources.clear();
  store.seq = 0;
});

// ─── The flow test ──────────────────────────────────────────────────────────
describe("Flow: brand invites creator → creator accepts → appears on creators page", () => {
  it("runs the full 9-step flow", async () => {
    const { brandId } = seedBrand();
    // Creator already has an account (so in-app notification will also be sent)
    const creatorId = seedCreator("creator-1", "jane@example.com");

    // STEP 1: brand calls POST /api/brand/invites
    asBrandSession(brandId);
    const req1 = new NextRequest("https://test.app/api/brand/invites", {
      method: "POST",
      body: JSON.stringify({ email: "jane@example.com" }),
      headers: { "content-type": "application/json" },
    });
    const res1 = await brandInvitesRoute.POST(req1);
    expect(res1.status).toBe(201);
    const body1 = await res1.json();
    expect(body1.invite.email).toBe("jane@example.com");
    expect(body1.invite.status).toBe("PENDING");

    // STEP 2: BrandInvite created with PENDING status
    const invites = [...store.brandInvites.values()];
    expect(invites).toHaveLength(1);
    expect(invites[0].status).toBe("PENDING");
    expect(invites[0].email).toBe("jane@example.com");
    const token = invites[0].token;
    expect(typeof token).toBe("string");
    expect(token.length).toBeGreaterThan(10);

    // STEP 3: email send was called with correct args
    expect(mockSendBrandInviteEmail).toHaveBeenCalledTimes(1);
    const emailCalls = mockSendBrandInviteEmail.mock.calls as unknown as unknown[][];
    const emailArg = emailCalls[0][0] as any;
    expect(emailArg.to).toBe("jane@example.com");
    expect(emailArg.brandName).toBe("Acme");
    expect(emailArg.acceptUrl).toContain(`/invites/${token}`);
    expect(emailArg.paymentPerVideo).toBe(50);

    // (Because the creator has an account, createNotification was also called for BRAND_INVITE)
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({ userId: creatorId, type: "BRAND_INVITE" })
    );
    createNotificationSpy.mockClear();

    // STEP 4: creator calls POST /api/invites/[token]/accept
    asCreatorSession(creatorId, "jane@example.com");
    const req2 = new NextRequest(`https://test.app/api/invites/${token}/accept`, {
      method: "POST",
    });
    const res2 = await acceptRoute.POST(req2, {
      params: Promise.resolve({ token }),
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.success).toBe(true);
    expect(body2.redirectTo).toMatch(/^\/campaigns\//);

    // STEP 5: invite marked ACCEPTED
    const updatedInvite = [...store.brandInvites.values()][0];
    expect(updatedInvite.status).toBe("ACCEPTED");
    expect(updatedInvite.acceptedBy).toBe(creatorId);
    expect(updatedInvite.acceptedAt).toBeInstanceOf(Date);

    // STEP 6: BrandMembership created
    const memberships = [...store.memberships.values()];
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ brandId, creatorId });

    // STEP 7: BRAND_INVITE_ACCEPTED notification sent to brand owner
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: brandId,
        type: "BRAND_INVITE_ACCEPTED",
      })
    );

    // STEP 8+9: GET /api/brand/creators returns the creator
    asBrandSession(brandId);
    const req3 = new NextRequest("https://test.app/api/brand/creators");
    const res3 = await brandCreatorsRoute.GET(req3);
    expect(res3.status).toBe(200);
    const body3 = await res3.json();
    expect(body3.creators).toHaveLength(1);
    expect(body3.creators[0]).toMatchObject({
      id: creatorId,
      email: "jane@example.com",
      name: "Jane Doe",
      totalViews: 0,
      videoCount: 0,
      connectedAccountCount: 0,
      totalPaid: 0,
      platforms: [],
    });
  });

  it("rejects invite when email is invalid", async () => {
    const { brandId } = seedBrand();
    asBrandSession(brandId);
    const req = new NextRequest("https://test.app/api/brand/invites", {
      method: "POST",
      body: JSON.stringify({ email: "not-an-email" }),
      headers: { "content-type": "application/json" },
    });
    const res = await brandInvitesRoute.POST(req);
    expect(res.status).toBe(400);
  });

  it("rejects accept when token is missing", async () => {
    const creatorId = seedCreator();
    asCreatorSession(creatorId, "jane@example.com");
    const req = new NextRequest("https://test.app/api/invites/bogus/accept", {
      method: "POST",
    });
    const res = await acceptRoute.POST(req, {
      params: Promise.resolve({ token: "bogus" }),
    });
    expect(res.status).toBe(404);
  });
});
