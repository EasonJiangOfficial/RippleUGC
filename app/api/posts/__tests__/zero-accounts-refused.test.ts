/**
 * ⛳ SCHEDULING WITH NO ACCOUNTS SELECTED IS REFUSED BY THE SERVER — on the
 * boosted rail and on the normal one.
 *
 * Owner, 2026-08-31, verbatim: *"if the user is posting with Boosted, don't
 * allow them to schedule a post unless they select the social media accounts.
 * If they hit the schedule button without selecting any social media accounts,
 * it should tell them to select some"*.
 *
 * ⚠️ WHY THIS FILE EXISTS EVEN THOUGH THE RULE ALREADY HELD. `createSchema`
 * declares `accountIds: z.array(z.string()).min(1, "Select at least one
 * account")`, so a zero-target post has been a 400 since long before the rail
 * toggle. That is the enforcement, and it is server-side — the two compose
 * surfaces only add the ADVICE. Nothing was guarding the `.min(1)` itself
 * though, and it is one character away from being relaxed by someone tidying a
 * schema, which is exactly the change that would let a boosted-stamped post
 * through with nothing to publish to.
 *
 * ⚠️ THE BOOSTED CASE IS NOT A SEPARATE RULE, AND MUST NOT BECOME ONE. Adding
 * a boosted-only refusal on top would leave the normal rail able to regress
 * independently. The third case below is the control that pins BOTH rails to
 * the same shared refusal.
 *
 * Mocks adapted from org-root-reject.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
// Per-deal Boosted coverage (owner 2026-10-19) has its own suites; covered here.
vi.mock("@/lib/plan/boosted-coverage", () => ({ loadBoostedDealCoverage: async () => ({ boosted: true, covered: true }), loadBoostedCoverageForUser: async () => null }));
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ posts: [] as Array<Record<string, unknown>>, seq: 0 }));

const txStub = vi.hoisted(() => ({
  scheduledPost: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => store.posts.find(post => post.id === where.id) ?? null),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const id = `id-${++store.seq}`;
      const rec = { id, ...data, targets: [], campaign: null, user: { name: "C", email: "c@x.com" } };
      store.posts.push(rec);
      return rec;
    }),
    update: vi.fn(async () => ({})),
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "user-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(() => false),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: vi.fn(async () => {}) }));

vi.mock("@/lib/plan", () => ({
  canCreatePost: vi.fn(async () => ({ allowed: true })),
  incrementPostUsage: vi.fn(async () => {}),
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: vi.fn(() => "FREE"),
}));

vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));

const queueAdd = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => queueAdd(...a) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({
  notifyApprovalRequest: vi.fn(async () => ({ sent: [], skipped: [], failed: [] })),
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: vi.fn(async () => {}),
}));

const dbState = vi.hoisted(() => ({
  campaign: null as Record<string, unknown> | null,
}));

const campaignFindFirst = vi.hoisted(() =>
  vi.fn(async ({ select }: { select?: Record<string, unknown> }) => {
    const c = dbState.campaign;
    if (!c) return null;
    if (!select) return c;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(select)) {
      out[k] = k === "brand" ? (c.brand ?? null) : (c[k] ?? null);
    }
    return out;
  }),
);

vi.mock("@/lib/prisma", () => {
  const prismaStub: Record<string, unknown> = {
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "FREE" })) },
    video: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        where.id === "vid-1" && where.userId === "user-1"
          ? { id: "vid-1", userId: "user-1", storagePath: "p" }
          : null,
      ),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes("acc-partner-1")
          ? [{ id: "acc-partner-1", userId: "user-1", platform: "INSTAGRAM", disconnectedAt: null }]
          : [],
      ),
      count: vi.fn(async () => 1),
    },
    campaign: { findFirst: campaignFindFirst },
    scheduledPost: txStub.scheduledPost,
    postTarget: {
      // This fixture's sole partner IG connection has no saved cross-post default.
      findMany: vi.fn(async ({ where }: { where: { scheduledPostId: string } }) =>
        store.posts.some(post => post.id === where.scheduledPostId)
          ? [{ id: "target-1", connectedAccount: { swelloAccountMapping: null } }]
          : []),
    },
    // A held Boosted post is selected for Swello at creation (spec §2.1),
    // which takes the post's row lock.
    $queryRaw: vi.fn(async () => []),
    $transaction: async (fn: (tx: unknown) => unknown) => fn(prismaStub),
  };
  return { prisma: prismaStub };
});

import { POST } from "@/app/api/posts/route";

// Not a posting-window suite (lib/scheduling/__tests__/boosted-window.test.ts is), and its
// times are relative to the wall clock, so Swello's window is held open all day here.
vi.mock("@/lib/swello/capabilities", () => ({
  getBoostedLimits: async () => ({ spacingHours: 6, windowOpen: "00:00", windowClose: "24:00", timezone: "America/New_York", minLeadHours: 2, maxDaysOut: 100_000, source: "fallback" }),
}));


function req(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hi",
      scheduledAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString(),
      campaignId: "camp-1",
      ...body,
    }),
  });
}

/** A live boosted UGC deal. `fulfilment` is the ONLY boost signal read. */
function boostedCampaign() {
  dbState.campaign = {
    id: "camp-1",
    userId: "user-1",
    brandId: null,
    name: "Boosted Deal",
    requireApproval: false,
    approvalMode: "NONE",
    brand: null,
    fulfilment: "BOOSTED",
  };
}

function normalCampaign() {
  dbState.campaign = {
    id: "camp-1",
    userId: "user-1",
    brandId: null,
    name: "Normal Deal",
    requireApproval: false,
    approvalMode: "NONE",
    brand: null,
    fulfilment: "NORMAL",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.posts = [];
  store.seq = 0;
  snapMocks.isVaGridManaged.mockReturnValue(false);
});

describe("POST /api/posts — no accounts selected", () => {
  it("refuses a BOOSTED post with zero accounts, and says to select one", async () => {
    boostedCampaign();

    const res = await POST(req({ accountIds: [], premiumRail: true }));
    const json = await res.json();

    expect(res.status).toBe(400);
    // The refusal names the action rather than just failing: the zod message
    // travels back in `fieldErrors.accountIds`.
    expect(JSON.stringify(json.error)).toMatch(/select at least one account/i);
    // ⛳ AND NOTHING WAS WRITTEN. A boosted-stamped row with no targets is the
    // shape that has nothing legitimate to publish to.
    expect(txStub.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("allows a BOOSTED post that HAS an account — the control", async () => {
    boostedCampaign();

    const res = await POST(
      req({ accountIds: ["acc-partner-1"], premiumRail: true }),
    );

    expect(res.status).toBe(201);
    expect(txStub.scheduledPost.create).toHaveBeenCalledTimes(1);
  });

  it("refuses a NORMAL post with zero accounts too — the rule is not boosted-only", async () => {
    normalCampaign();

    const res = await POST(req({ accountIds: [] }));
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(JSON.stringify(json.error)).toMatch(/select at least one account/i);
    expect(txStub.scheduledPost.create).not.toHaveBeenCalled();
  });
});
