/**
 * POST /api/posts — THE ACCOUNTS GATE MUST NEVER BLOCK A REPLAY OF AN
 * ALREADY-COMMITTED (batchRunId, batchItemRef).
 *
 * ═══ WHY THIS FILE EXISTS (Codex review, 2026-08-14) ═══════════════════════
 * The accounts gate (lib/posts/require-linked-account-campaign.ts) sits at
 * route.ts:~311, AFTER the batch-replay short-circuit (route.ts:~252-289).
 * That ordering was reported correct by construction — the replay branch
 * only READS and returns, it never reaches the gate — but "reproduce before
 * fixing" applies to a claim of correctness too. This pins it explicitly so
 * the ordering cannot silently invert later: a retry of an already-committed
 * item must replay even with 0 linked-account campaigns, while a genuinely
 * new item is still refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({
  videos: new Map<string, any>(),
  accounts: new Map<string, any>(),
  posts: [] as any[],
  seq: 0,
}));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
/** Mutable across calls — flips to simulate a disconnect BETWEEN requests. */
const accountCount = vi.hoisted(() => ({ value: 1 }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/community", () => ({ resolveActingUserId: vi.fn() }));
vi.mock("@/lib/plan", () => ({
  canCreatePost: async () => ({ allowed: true }),
  incrementPostUsage: async () => {},
  EFFECTIVE_PLAN_SELECT: {},
  effectivePlan: (user: { plan?: string } | null | undefined) => user?.plan ?? "FREE",
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 29, retryAfterSec: 0 }),
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_script: string, _numKeys: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
vi.mock("@/lib/storage", () => ({ getPublicUrl: (p: string) => `https://pub/${p}` }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: vi.fn(async () => {}) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn(async () => {}) }));

vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const genId = () => `post-${++store.seq}`;
  const prismaStub: Record<string, unknown> = {
    user: {
      findUnique: vi.fn(async () => ({
        plan: "FREE",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      })),
    },
    video: {
      findFirst: vi.fn(async ({ where }: any) => {
        const v = store.videos.get(where.id);
        return v && v.userId === where.userId ? v : null;
      }),
    },
    connectedAccount: {
      findMany: vi.fn(async ({ where }: any) =>
        [...store.accounts.values()].filter(
          (a) =>
            where.id.in.includes(a.id) &&
            a.userId === where.userId &&
            a.disconnectedAt === null,
        ),
      ),
      count: vi.fn(async () => accountCount.value),
    },
    campaign: { findFirst: vi.fn(async () => null) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const id = genId();
        const targets = (data.targets?.create ?? []).map((t: any, i: number) => ({
          id: `${id}-t${i}`,
          ...t,
        }));
        const rec = { id, ...data, targets, campaign: null, user: { name: "C", email: "c@x" } };
        store.posts.push(rec);
        return rec;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const p = store.posts.find((x) => x.id === where.id);
        if (p) Object.assign(p, data);
        return p;
      }),
      findUnique: vi.fn(async () => null),
    },
    batchOperation: batchOps.current,
  };
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mark = store.posts.length;
    try {
      return await fn(prismaStub);
    } catch (err) {
      store.posts.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/route");

function batchItemReq(
  over: { batchRunId?: string; batchItemRef?: string; videoId?: string } = {},
) {
  return new NextRequest("https://t/api/posts", {
    method: "POST",
    body: JSON.stringify({
      batchRunId: "run-1",
      batchItemRef: "r1",
      videoId: "vid-1",
      description: "hello",
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      accountIds: ["acc-1"],
      ...over,
    }),
  });
}

beforeEach(() => {
  store.videos.clear();
  store.accounts.clear();
  store.posts.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  accountCount.value = 1;
  store.videos.set("vid-1", { id: "vid-1", userId: "creator-1", storagePath: "p" });
  store.videos.set("vid-2", { id: "vid-2", userId: "creator-1", storagePath: "p2" });
  store.accounts.set("acc-1", {
    id: "acc-1",
    userId: "creator-1",
    platform: "INSTAGRAM",
    disconnectedAt: null,
  });
});

describe("the accounts gate vs a (batchRunId, batchItemRef) replay", () => {
  it("creates while linked, then a retry after every account disconnects still replays the SAME post (200, not 403)", async () => {
    const first = await route.POST(batchItemReq());
    expect(first.status).toBe(201);
    const originalId = (await first.json()).id as string;
    expect(store.posts).toHaveLength(1);

    accountCount.value = 0;

    const retry = await route.POST(batchItemReq());
    expect(retry.status).toBe(200);
    const retryBody = await retry.json();
    expect(retryBody.id).toBe(originalId);
    expect(retryBody.idempotentReplay).toBe(true);
    expect(store.posts).toHaveLength(1);
  });

  it("still refuses a GENUINELY new item (different ref) once every account is disconnected", async () => {
    accountCount.value = 0;
    const res = await route.POST(
      batchItemReq({ batchItemRef: "a-ref-nothing-has-ever-committed-under" }),
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toMatch(/campaign with a connected account/i);
    expect(body.nextHref).toBe("/campaigns");
    expect(store.posts).toHaveLength(0);
  });

  it("a plain single-post request with no batchRunId/ref at all is always fresh work — refused with 0 accounts", async () => {
    accountCount.value = 0;
    const res = await route.POST(
      batchItemReq({ batchRunId: undefined, batchItemRef: undefined }),
    );
    expect(res.status).toBe(403);
    expect(store.posts).toHaveLength(0);
  });
});
