/**
 * POST /api/posts — dual-account F1: a creator post must NEVER be scheduled INTO
 * the brand org's ROOT program campaign (userId === brandId). For an
 * `isCreatorEnabled` brand owner the session userId IS the brand id, so the
 * ownership `where: { userId }` alone would match the org-root row; once
 * published there it would mint a pay-cycle entry with creatorId === brandId
 * (the org paying its own owner). The org-root row must be rejected with the SAME
 * 404 as a missing/archived campaign (no enumeration signal).
 *
 * Self-contained mocks (adapted from snap-wiring.adversarial.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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
  requireSession: vi.fn(async () => ({ userId: "brand-1", error: null })),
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
    user: { findUnique: vi.fn(async () => ({ id: "brand-1", plan: "FREE" })) },
    video: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        where.id === "vid-1" && where.userId === "brand-1"
          ? { id: "vid-1", userId: "brand-1", storagePath: "p" }
          : null,
      ),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes("acc-1")
          ? [{ id: "acc-1", userId: "brand-1", platform: "INSTAGRAM", disconnectedAt: null }]
          : [],
      ),
      // `count` backs the accounts-gate
      // (lib/posts/require-linked-account-campaign.ts) — this suite is about
      // the org-root guard, so the gate is satisfied by default.
      count: vi.fn(async () => 1),
    },
    campaign: { findFirst: campaignFindFirst },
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

function req(campaignId: string): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hi",
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      accountIds: ["acc-1"],
      campaignId,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.posts = [];
  store.seq = 0;
  snapMocks.isVaGridManaged.mockReturnValue(false);
});

describe("POST /api/posts — org-root program campaign rejected (F1)", () => {
  it("404s when the campaign is the brand's org-root (userId === brandId) and creates NO post", async () => {
    dbState.campaign = {
      id: "camp-org",
      userId: "brand-1",
      brandId: "brand-1", // org-root: userId === brandId
      name: "Acme UGC Program",
      requireApproval: false,
      approvalMode: "NONE",
      brand: { orgType: "BRAND" },
    };

    const res = await POST(req("camp-org"));
    const json = await res.json();

    expect(res.status).toBe(404);
    expect(json.error).toMatch(/not found or is archived/i);
    expect(txStub.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("allows a personal campaign (brandId null) — control", async () => {
    dbState.campaign = {
      id: "camp-personal",
      userId: "brand-1",
      brandId: null, // personal creator campaign — not org-root
      name: "Solo Content",
      requireApproval: false,
      approvalMode: "NONE",
      brand: null,
    };

    const res = await POST(req("camp-personal"));

    expect(res.status).toBe(201);
    expect(txStub.scheduledPost.create).toHaveBeenCalledTimes(1);
  });
});
