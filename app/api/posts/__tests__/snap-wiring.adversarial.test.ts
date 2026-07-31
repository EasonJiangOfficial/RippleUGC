/**
 * app/api/posts/__tests__/snap-wiring.adversarial.test.ts
 *
 * Inc 5b/9 merge-gate — the REAL POST /api/posts snap+create WIRING (the locked
 * snap LOGIC lives in lib/ultra/__tests__/snap-schedule*.test.ts). Fully
 * self-contained mocks so it passes in ISOLATION. Proves:
 *   - a managed row whose grid is exhausted returns HTTP 409 with the EXACT
 *     { reason: "no-slot" } body, creates NO ScheduledPost, consumes no usage;
 *   - a non-managed row persists scheduledAt BYTE-IDENTICAL (ms precision) via a
 *     plain create — the locked `createManagedUltraPost` is NEVER invoked;
 *   - a managed row that snaps persists the SNAPPED slot (from the locked create
 *     helper), not the client time, AND mints the PRE/POST warmup tasks (S.gap0);
 *   - the gate is fed the loaded planUser + the resolved campaign.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({
  posts: [] as Array<Record<string, unknown>>,
  seq: 0,
}));

// Shared create impl — used by BOTH the plain (non-managed) prisma.scheduledPost
// .create AND the managed createManagedUltraPost mock's createPost callback, so
// every persisted row lands in the same store at its RESOLVED scheduledAt.
const txStub = vi.hoisted(() => ({
  scheduledPost: {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const id = `id-${++store.seq}`;
      const rec = { id, ...data, targets: [], user: { name: "C", email: "c@x.com" } };
      store.posts.push(rec);
      return rec;
    },
    update: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const p = store.posts.find((x) => x.id === where.id);
      if (p) Object.assign(p, data);
      return p;
    },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

const mintMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: mintMock }));

const planMocks = vi.hoisted(() => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  incrementPostUsage: vi.fn(async () => {}),
  EFFECTIVE_PLAN_SELECT: {},
  // Consumed by @/lib/posts/warmup-gate (shouldScheduleWarmupAtCreation) — the
  // snap gate is mocked separately, so this only needs to resolve a plan string.
  effectivePlan: vi.fn((u: { plan?: string } | null | undefined) => u?.plan ?? "FREE"),
}));
vi.mock("@/lib/plan", () => planMocks);

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })) }));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(async () => {}),
}));

const dbState = vi.hoisted(() => ({
  campaign: null as Record<string, unknown> | null,
  planUser: {
    id: "creator-1",
    // FREE deliberately: the plan is irrelevant to the gate (isVaGridManaged is
    // mocked per test) and FREE is NOT credit-metered, so this scheduling suite
    // does not drag the credit engine into its prisma stub.
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
    // Spec Q17: the gate reads the ROSTER relation, not the (deleted) ULTRA
    // plan. `isVaGridManaged` is mocked per-test, so this fixture only has to
    // carry the shape the route selects and hands to it.
    managedByVa: { id: "va-assignment-1" },
  } as Record<string, unknown> | null,
}));

vi.mock("@/lib/prisma", () => {
  const prismaStub: Record<string, unknown> = {
    user: { findUnique: vi.fn(async () => dbState.planUser) },
    video: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        where.id === "vid-1" && where.userId === "creator-1"
          ? { id: "vid-1", userId: "creator-1", storagePath: "p" }
          : null,
      ),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes("acc-1")
          ? [{ id: "acc-1", userId: "creator-1", platform: "INSTAGRAM", disconnectedAt: null }]
          : [],
      ),
    },
    campaign: {
      findFirst: vi.fn(async ({ select }: { select?: Record<string, unknown> }) => {
        const c = dbState.campaign;
        if (!c) return null;
        if (!select) return c;
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(select)) {
          out[k] = k === "brand" ? (c.brand ?? null) : (c[k] ?? null);
        }
        return out;
      }),
    },
    scheduledPost: txStub.scheduledPost,
    /**
     * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
     * so the non-managed create path now opens one. The callback runs inline
     * against this same stub, preserving the exact call sequence this suite was
     * written against.
     */
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
  };
  return { prisma: prismaStub };
});

import { POST } from "@/app/api/posts/route";

const OWN_CAMPAIGN = {
  id: "camp-own",
  userId: "creator-1",
  brandId: null,
  name: "Own",
  requireApproval: false,
  approvalMode: "NONE",
  brand: null,
};
const BRAND_CAMPAIGN = {
  id: "camp-brand",
  userId: "creator-1",
  brandId: "brand-1",
  name: "Brand",
  requireApproval: false,
  approvalMode: "NONE",
  brand: { orgType: "BRAND" },
};

function futureIsoWithMs(ms: string): string {
  return new Date(Date.now() + 60 * 60 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, `.${ms}Z`);
}

function req(campaignId: string, scheduledAt: string): NextRequest {
  return new NextRequest("https://t/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt,
      accountIds: ["acc-1"],
      campaignId,
    }),
  });
}

beforeEach(() => {
  store.posts.length = 0;
  store.seq = 0;
  queueAdd.mockClear();
  mintMock.mockClear();
  snapMocks.isVaGridManaged.mockReset();
  snapMocks.createManagedUltraPost.mockReset();
  planMocks.incrementPostUsage.mockClear();
  dbState.planUser = {
    id: "creator-1",
    // FREE deliberately: the plan is irrelevant to the gate (isVaGridManaged is
    // mocked per test) and FREE is NOT credit-metered, so this scheduling suite
    // does not drag the credit engine into its prisma stub.
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
    // Spec Q17: the gate reads the ROSTER relation, not the (deleted) ULTRA
    // plan. `isVaGridManaged` is mocked per-test, so this fixture only has to
    // carry the shape the route selects and hands to it.
    managedByVa: { id: "va-assignment-1" },
  };
});

describe("POST /api/posts — snap wiring", () => {
  it("managed grid exhausted → 409 { reason: 'no-slot' }, NO post created", async () => {
    dbState.campaign = { ...BRAND_CAMPAIGN };
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.createManagedUltraPost.mockResolvedValue({ conflict: true });

    const res = await POST(req("camp-brand", futureIsoWithMs("321")));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { reason?: string; error?: string };
    expect(json.reason).toBe("no-slot");
    expect(typeof json.error).toBe("string");

    // Hard invariant: a conflict must NEVER persist a post or consume usage.
    expect(store.posts).toHaveLength(0);
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("managed + PAUSED campaign → 409 { reason: 'campaign-paused' }, NO post created (E3)", async () => {
    dbState.campaign = { ...BRAND_CAMPAIGN };
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.createManagedUltraPost.mockResolvedValue({ paused: true });

    const res = await POST(req("camp-brand", futureIsoWithMs("321")));
    expect(res.status).toBe(409);
    const json = (await res.json()) as { reason?: string; error?: string };
    expect(json.reason).toBe("campaign-paused");
    expect(json.error).toMatch(/paused/i);

    // Same hard invariant as the conflict path: nothing persisted, no usage, no
    // enqueue — a paused campaign is a clean hold, never a raw-time success.
    expect(store.posts).toHaveLength(0);
    expect(planMocks.incrementPostUsage).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it("NON-managed persists scheduledAt BYTE-IDENTICAL (ms precision), createManagedUltraPost never called", async () => {
    dbState.campaign = { ...OWN_CAMPAIGN };
    snapMocks.isVaGridManaged.mockReturnValue(false);
    const iso = futureIsoWithMs("789");

    const res = await POST(req("camp-own", iso));
    expect(res.status).toBe(201);
    // The locked create helper was NEVER invoked for a non-managed row.
    expect(snapMocks.createManagedUltraPost).not.toHaveBeenCalled();
    expect(store.posts).toHaveLength(1);
    const scheduledAt = store.posts[0].scheduledAt as Date;
    expect(scheduledAt.getTime()).toBe(new Date(iso).getTime());
    expect(scheduledAt.getMilliseconds()).toBe(789);
    // Non-managed rows never mint VA warmup tasks.
    expect(mintMock).not.toHaveBeenCalled();
  });

  it("managed + snap success persists the SNAPPED slot (not the client time) and mints warmup tasks", async () => {
    dbState.campaign = { ...BRAND_CAMPAIGN };
    const requestedIso = futureIsoWithMs("654");
    const snappedSlot = new Date(Date.now() + 2 * 60 * 60 * 1000);
    snapMocks.isVaGridManaged.mockReturnValue(true);
    // Faithfully run the route's createPost callback at the snapped slot so the
    // persisted row reflects the locked helper's assigned time.
    snapMocks.createManagedUltraPost.mockImplementation(
      async (args: {
        requestedAt: Date;
        createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>>;
      }) => {
        const post = await args.createPost(txStub, snappedSlot);
        return {
          ok: true,
          post,
          slot: snappedSlot,
          vaUserId: "va-1",
          warmupPreMin: 10,
          warmupPostMin: 5,
        };
      },
    );

    const res = await POST(req("camp-brand", requestedIso));
    expect(res.status).toBe(201);

    const managedArg = snapMocks.createManagedUltraPost.mock.calls[0][0] as {
      campaignId: string;
      creatorUserId: string;
      requestedAt: Date;
    };
    expect(managedArg.campaignId).toBe("camp-brand");
    expect(managedArg.creatorUserId).toBe("creator-1");
    expect(managedArg.requestedAt.getTime()).toBe(new Date(requestedIso).getTime());

    const scheduledAt = store.posts[0].scheduledAt as Date;
    expect(scheduledAt.getTime()).toBe(snappedSlot.getTime());
    expect(scheduledAt.getTime()).not.toBe(new Date(requestedIso).getTime());

    // S.gap0: a VA-grid-managed NON-approval create mints the PRE/POST warmup
    // tasks (owned by the resolved VA, anchored to the SNAPPED slot).
    expect(mintMock).toHaveBeenCalledTimes(1);
    const [postId, vaUserId, slotArg, mins] = mintMock.mock.calls[0] as unknown as [
      string,
      string,
      Date,
      { warmupPreMin: number; warmupPostMin: number },
    ];
    expect(postId).toBe(store.posts[0].id);
    expect(vaUserId).toBe("va-1");
    expect(slotArg.getTime()).toBe(snappedSlot.getTime());
    expect(mins).toEqual({ warmupPreMin: 10, warmupPostMin: 5 });
  });

  it("feeds the gate the loaded planUser + the resolved campaign", async () => {
    dbState.campaign = { ...BRAND_CAMPAIGN };
    snapMocks.isVaGridManaged.mockReturnValue(false); // own/non-managed → byte path
    await POST(req("camp-brand", futureIsoWithMs("111")));
    expect(snapMocks.isVaGridManaged).toHaveBeenCalledTimes(1);
    const [planUserArg, campaignArg] = snapMocks.isVaGridManaged.mock.calls[0];
    expect(
      (planUserArg as { managedByVa: { id: string } | null }).managedByVa,
    ).toEqual({ id: "va-assignment-1" });
    expect((campaignArg as { id: string }).id).toBe("camp-brand");
  });
});
