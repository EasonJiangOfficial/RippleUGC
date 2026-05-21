/**
 * Integration flow: brand approval workflow.
 *
 * Creator creates a post in a brand campaign that has requireApproval=true.
 * Post should start PENDING_APPROVAL and NOT enqueue a BullMQ publish job.
 * Brand lists pending posts, then approves (or rejects) — status transitions
 * and notifications fire appropriately.
 *
 * NOTE: The POST /api/posts route creates a rich post with many dependent
 * mocks (plan, site-settings, rate-limit, queue, messaging). We stub them all.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

// Shared store
const store = vi.hoisted(() => ({
  users: new Map<string, any>(),
  campaigns: new Map<string, any>(),
  videos: new Map<string, any>(),
  accounts: new Map<string, any>(),
  posts: new Map<string, any>(),
  teamMembers: new Map<string, any>(),
  notifications: [] as any[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where, select }: any) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        if (!select) return u;
        const out: any = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = (u as any)[k] ?? null;
        return out;
      }),
    },
    video: {
      findFirst: vi.fn(async ({ where }: any) => {
        return [...store.videos.values()].find(
          (v) => v.id === where.id && v.userId === where.userId
        ) ?? null;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: any) => {
        const ids = where.id?.in ?? [];
        return [...store.accounts.values()].filter(
          (a) => ids.includes(a.id) && a.userId === where.userId
        );
      }),
    },
    campaign: {
      findFirst: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.id) list = list.filter((c) => c.id === where.id);
        if (where?.userId) list = list.filter((c) => c.userId === where.userId);
        return list[0]
          ? { ...list[0], messagingIntegrations: list[0].messagingIntegrations ?? [] }
          : null;
      }),
      findMany: vi.fn(async ({ where }: any) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId?.in) list = list.filter((c) => where.brandId.in.includes(c.brandId));
        return list.map((c) => ({ id: c.id }));
      }),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const id = genId();
        const rec: any = {
          ...data,
          id,
          createdAt: new Date(),
          updatedAt: new Date(),
          targets: data.targets?.create?.map((t: any) => ({ ...t, id: genId() })) ?? [],
          campaign: data.campaignId ? store.campaigns.get(data.campaignId) ?? null : null,
          user: store.users.get(data.userId) ?? null,
        };
        store.posts.set(id, rec);
        return rec;
      }),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const post = store.posts.get(where.id);
        if (!post) return null;
        if (!include) return post;
        const hydrated: any = { ...post };
        if (include.campaign) hydrated.campaign = store.campaigns.get(post.campaignId) ?? null;
        return hydrated;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.posts.get(where.id);
        if (!existing) throw new Error("Not found");
        const updated = { ...existing, ...data };
        store.posts.set(where.id, updated);
        return updated;
      }),
      findMany: vi.fn(async ({ where, include }: any) => {
        let list = [...store.posts.values()];
        if (where?.campaignId?.in)
          list = list.filter((p) => where.campaignId.in.includes(p.campaignId));
        if (where?.status) list = list.filter((p) => p.status === where.status);
        if (!include) return list;
        return list.map((p) => ({
          ...p,
          video: include.video ? store.videos.get(p.videoId) ?? null : undefined,
          user: include.user ? store.users.get(p.userId) ?? null : undefined,
          campaign: include.campaign ? store.campaigns.get(p.campaignId) ?? null : undefined,
        }));
      }),
    },
    campaignMessaging: {
      count: vi.fn(async () => 0),
      findMany: vi.fn(async () => []),
    },
    brandTeamMember: {
      findMany: vi.fn(async ({ where }: any) => {
        return [...store.teamMembers.values()].filter((m) => m.userId === where.userId);
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        return (
          [...store.teamMembers.values()].find(
            (m) => m.brandId === where.brandId && m.userId === where.userId
          ) ?? null
        );
      }),
    },
    notification: {
      create: vi.fn(async ({ data }: any) => {
        const rec = { ...data, id: genId(), createdAt: new Date() };
        store.notifications.push(rec);
        return rec;
      }),
    },
  };
  return { prisma };
});

// ── Mock dependent libs ─────────────────────────────────────────────────────
const postQueueAdd = vi.hoisted(() => vi.fn(async () => ({ id: "job" })));
const warmupQueueAdd = vi.hoisted(() => vi.fn(async () => ({ id: "wjob" })));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: postQueueAdd },
  warmupQueue: { add: warmupQueueAdd },
  engagementQueue: { add: vi.fn() },
  matchQueue: { add: vi.fn() },
  scrapeQueue: { add: vi.fn() },
  driveWatchQueue: { add: vi.fn() },
}));

vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  incrementPostUsage: vi.fn(async () => {}),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
}));

vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn(async () => ({ prePostScrollMin: 5 })),
}));

const handleApprovalDecisionSpy = vi.hoisted(() => vi.fn(async () => ({ success: true })));
vi.mock("@/lib/messaging", () => ({
  notifyNewPost: vi.fn(async () => ({ success: true })),
  handleApprovalDecision: handleApprovalDecisionSpy,
  // For brand campaigns, the route resolves to the brand's master campaign.
  // In tests the brand master and creator's view share the same messaging
  // config, so returning the passed-in id is a faithful default.
  resolveMessagingSourceCampaignId: vi.fn(async (campaignId: string) => campaignId),
}));

const createNotificationSpy = vi.hoisted(() => vi.fn(async (params: any) => {
  store.notifications.push({ ...params, id: `notif-${Date.now()}`, createdAt: new Date() });
  return { id: "notif" };
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: createNotificationSpy,
}));

vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.test/${path}`,
}));

const postsRoute = await import("@/app/api/posts/route");
const approvalRoute = await import("@/app/api/brand/approval/route");
const approvePostRoute = await import("@/app/api/posts/[id]/approve/route");
const rejectPostRoute = await import("@/app/api/posts/[id]/reject/route");

// ── Helpers ─────────────────────────────────────────────────────────────────
function setupBrandCampaign(
  { requireApproval = true }: { requireApproval?: boolean } = {}
) {
  const brandId = "brand-1";
  const creatorId = "creator-1";
  const campaignId = "camp-1";
  const videoId = "vid-1";
  const accountId = "acct-1";

  store.users.set(brandId, {
    id: brandId,
    role: "BRAND",
    email: "brand@test.com",
    name: "Brand",
  });
  store.users.set(creatorId, {
    id: creatorId,
    role: "CREATOR",
    email: "creator@test.com",
    name: "Creator",
  });
  store.campaigns.set(campaignId, {
    id: campaignId,
    userId: creatorId, // creator's mirrored campaign
    brandId,
    name: "Acme UGC",
    requireApproval,
    messagingIntegrations: [],
  });
  store.videos.set(videoId, { id: videoId, userId: creatorId, filename: "v.mp4" });
  store.accounts.set(accountId, {
    id: accountId,
    userId: creatorId,
    platform: "INSTAGRAM",
    username: "c1",
    autoWarmup: false,
    browserCookies: null,
  });

  return { brandId, creatorId, campaignId, videoId, accountId };
}

function asCreator(creatorId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: creatorId, role: "CREATOR", email: "creator@test.com" },
  });
}
function asBrand(brandId: string) {
  mockGetServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", email: "brand@test.com" },
  });
}

function futureIso(minutesFromNow = 60) {
  return new Date(Date.now() + minutesFromNow * 60 * 1000).toISOString();
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users.clear();
  store.campaigns.clear();
  store.videos.clear();
  store.accounts.clear();
  store.posts.clear();
  store.teamMembers.clear();
  store.notifications.length = 0;
  store.seq = 0;
});

describe("Flow: brand approval workflow", () => {
  it("creator post starts PENDING_APPROVAL, no publish job enqueued", async () => {
    const { creatorId, campaignId, videoId, accountId } = setupBrandCampaign();
    asCreator(creatorId);

    const req = new NextRequest("https://test.app/api/posts", {
      method: "POST",
      body: JSON.stringify({
        videoId,
        description: "hello",
        scheduledAt: futureIso(60),
        accountIds: [accountId],
        campaignId,
        feedback: false, // feedback=false so only brand approval gates the post
        recordWarmup: false,
      }),
      headers: { "content-type": "application/json" },
    });
    const res = await postsRoute.POST(req);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("PENDING_APPROVAL");

    // No publish job enqueued for pending posts
    expect(postQueueAdd).not.toHaveBeenCalled();
    expect(warmupQueueAdd).not.toHaveBeenCalled();
  });

  it("brand sees the pending post in GET /api/brand/approval queue", async () => {
    const { brandId, creatorId, campaignId, videoId, accountId } =
      setupBrandCampaign();
    asCreator(creatorId);
    const createReq = new NextRequest("https://test.app/api/posts", {
      method: "POST",
      body: JSON.stringify({
        videoId,
        description: "draft",
        scheduledAt: futureIso(60),
        accountIds: [accountId],
        campaignId,
        feedback: false,
        recordWarmup: false,
      }),
      headers: { "content-type": "application/json" },
    });
    await postsRoute.POST(createReq);

    asBrand(brandId);
    const listRes = await approvalRoute.GET();
    expect(listRes.status).toBe(200);
    const list = await listRes.json();
    expect(list).toHaveLength(1);
    expect(list[0].status).toBe("PENDING_APPROVAL");
  });

  it("approve transitions to SCHEDULED and notifies creator", async () => {
    const { brandId, creatorId, campaignId, videoId, accountId } =
      setupBrandCampaign();
    asCreator(creatorId);
    const createReq = new NextRequest("https://test.app/api/posts", {
      method: "POST",
      body: JSON.stringify({
        videoId,
        description: "draft",
        scheduledAt: futureIso(60),
        accountIds: [accountId],
        campaignId,
        feedback: false,
        recordWarmup: false,
      }),
      headers: { "content-type": "application/json" },
    });
    const createRes = await postsRoute.POST(createReq);
    const created = await createRes.json();

    // Simulate what handleApprovalDecision does: flip to SCHEDULED.
    // Our mock for handleApprovalDecision returns success; we simulate the
    // downstream state change in this test since we're mocking messaging.
    handleApprovalDecisionSpy.mockImplementationOnce(async () => {
      const p = store.posts.get(created.id);
      if (p) store.posts.set(p.id, { ...p, status: "SCHEDULED" });
      return { success: true };
    });

    asBrand(brandId);
    const approveReq = new NextRequest(
      `https://test.app/api/posts/${created.id}/approve`,
      { method: "POST" }
    );
    const approveRes = await approvePostRoute.POST(approveReq, {
      params: Promise.resolve({ id: created.id }),
    });
    expect(approveRes.status).toBe(200);
    expect(handleApprovalDecisionSpy).toHaveBeenCalledWith(
      created.id,
      "DISCORD",
      "APPROVED",
      brandId,
      expect.any(String)
    );

    // Post is now SCHEDULED (via our mock)
    expect(store.posts.get(created.id)?.status).toBe("SCHEDULED");

    // Creator got a BRAND_APPROVED notification
    // Allow microtask for the fire-and-forget notification
    await new Promise((r) => setTimeout(r, 10));
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: creatorId,
        type: "BRAND_APPROVED",
      })
    );
  });

  it("reject with reason saves reason, marks REJECTED, notifies creator", async () => {
    const { brandId, creatorId, campaignId, videoId, accountId } =
      setupBrandCampaign();
    asCreator(creatorId);
    const createReq = new NextRequest("https://test.app/api/posts", {
      method: "POST",
      body: JSON.stringify({
        videoId,
        description: "draft",
        scheduledAt: futureIso(60),
        accountIds: [accountId],
        campaignId,
        feedback: false,
        recordWarmup: false,
      }),
      headers: { "content-type": "application/json" },
    });
    const created = await (await postsRoute.POST(createReq)).json();

    handleApprovalDecisionSpy.mockImplementationOnce(async () => {
      const p = store.posts.get(created.id);
      if (p) store.posts.set(p.id, { ...p, status: "REJECTED" });
      return { success: true };
    });

    asBrand(brandId);
    const rejectReq = new NextRequest(
      `https://test.app/api/posts/${created.id}/reject`,
      {
        method: "POST",
        body: JSON.stringify({ reason: "Wrong format, try again" }),
        headers: { "content-type": "application/json" },
      }
    );
    const rejectRes = await rejectPostRoute.POST(rejectReq, {
      params: Promise.resolve({ id: created.id }),
    });
    expect(rejectRes.status).toBe(200);

    const saved = store.posts.get(created.id);
    expect(saved?.status).toBe("REJECTED");
    expect(saved?.rejectionReason).toBe("Wrong format, try again");

    await new Promise((r) => setTimeout(r, 10));
    expect(createNotificationSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: creatorId,
        type: "BRAND_REJECTED",
        body: expect.stringContaining("Wrong format"),
      })
    );
  });

  it("non-brand user cannot access approval queue (returns empty list, not 403)", async () => {
    // Route returns empty array for users without any brand linkage
    store.users.set("u1", { id: "u1", role: "CREATOR" });
    asCreator("u1");
    const res = await approvalRoute.GET();
    const list = await res.json();
    expect(list).toEqual([]);
  });
});
