/**
 * POST /api/posts/batch-plan — THE MONTH'S INCLUDED EDITS, PRICED FOR THE BATCH.
 *
 * Owner, 2026-10-23: *"Just offer editing services for Pro and Max. Don't
 * offer any credits."* / *"I want the credit packs live so people can buy
 * editing if they want"*. Only the videos over the month's included edits cost
 * credits, and a batch whose purchased credits do not cover them is refused
 * WHOLE, before a single planner row is minted (each `EditRequest` would debit
 * at submit, so a half-sent batch is money taken for part of an order).
 *
 * `evaluateBatchEditAssign` is the REAL predicate here; the gate and the
 * per-video `assignBatchEditRequest` are the seams. Each video's own debit is
 * proven on Postgres in integration/batch-to-pool-charges-once-per-video.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(() => ({ current: null as unknown as FakeBatchOperationDelegate }));
const assignMock = vi.hoisted(() =>
  vi.fn(async (_input: Record<string, unknown>) => ({ ok: true as const, editRequestId: "er-1" })),
);
const gate = vi.hoisted(() => ({
  current: {
    planEligible: true,
    creditMetered: true,
    balanceCredits: 0,
    requiredCredits: 4,
    accountStatus: "ACTIVE" as const,
    trialEditsRemaining: null as number | null,
    monthlyEditsRemaining: 1 as number | null,
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 19, retryAfterSec: 0 }),
  sharedRedis: () => ({
    get: async (k: string) => kv.get(k) ?? null,
    set: async (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes("NX") && kv.has(k)) return null;
      kv.set(k, v);
      return "OK";
    },
    eval: async (_s: string, _n: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  remainingPostsToday: async () => ({ limit: 100, usedToday: 0, remaining: 100 }),
  remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
  canCreatePost: async () => ({ allowed: true }),
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: async () => ({ allowed: true }),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: async () => gate.current,
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: (input: Record<string, unknown>) => assignMock(input),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: async (_intent: unknown, thunk: () => Promise<unknown>) => thunk(),
}));
vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    campaign: { findFirst: vi.fn(async () => null) },
    connectedAccount: { count: vi.fn(async () => 1) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: { findMany: vi.fn(async () => []) },
    scheduledPost: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `row-${++store.seq}`, ...data };
        store.rows.push(row);
        return row;
      }),
    },
    batchOperation: batchOps.current,
  };
  prismaStub.$transaction = async (fn: (tx: unknown) => unknown) => {
    const mark = store.rows.length;
    try {
      return await fn(prismaStub);
    } catch (err) {
      store.rows.length = mark;
      throw err;
    }
  };
  return { prisma: prismaStub };
});

const route = await import("@/app/api/posts/batch-plan/route");

const soon = () => new Date(Date.now() + 3_600_000).toISOString();
const path = (n: number) => `edit-requests/creator-1/aaa${n}/clip-${n}.mp4`;
const LIMIT_MESSAGE = "This month's edits are used. Buy a credit pack for more.";

function sendThree() {
  return route.POST(
    new NextRequest("https://t/api/posts/batch-plan", {
      method: "POST",
      body: JSON.stringify({
        batchRunId: "run-monthly",
        referenceVideoId: "https://www.tiktok.com/@ref/video/1",
        items: [1, 2, 3].map((n) => ({
          ref: `v${n}`,
          assetPaths: [path(n)],
          description: `video ${n}`,
          scheduledAt: soon(),
          autoEdit: true,
        })),
      }),
    }),
  );
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  assignMock.mockClear();
  gate.current = { ...gate.current, balanceCredits: 0, monthlyEditsRemaining: 1, trialEditsRemaining: null };
});

describe("a batch of three with one included edit left", () => {
  it("too few credits for the two paid videos: 402 MONTHLY_EDIT_LIMIT, and NO post is minted", async () => {
    gate.current.balanceCredits = 4;
    const res = await sendThree();
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({
      code: "MONTHLY_EDIT_LIMIT",
      error: LIMIT_MESSAGE,
      requiredCredits: 8,
      balanceCredits: 4,
      shortfallCredits: 4,
    });
    expect(store.rows).toHaveLength(0);
    expect(assignMock).not.toHaveBeenCalled();
  });

  it("credits that cover the two paid videos: all three are planned and sent", async () => {
    gate.current.balanceCredits = 8;
    const res = await sendThree();
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(3);
    expect(assignMock).toHaveBeenCalledTimes(3);
  });
});

describe("a batch inside the month's included edits", () => {
  it("goes through on a 0 balance", async () => {
    gate.current.monthlyEditsRemaining = 3;
    const res = await sendThree();
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(3);
  });

  it("an unlimited plan (null) goes through on a 0 balance", async () => {
    gate.current.monthlyEditsRemaining = null;
    const res = await sendThree();
    expect(res.status).toBe(200);
    expect(store.rows).toHaveLength(3);
  });
});
