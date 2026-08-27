/**
 * POST /api/posts/batch-plan — THE ACCOUNTS GATE MUST NEVER BLOCK A REPLAY,
 * EVEN INSIDE A MIXED BATCH.
 *
 * ═══ THE DEFECT (Codex review, 2026-08-14) ═══════════════════════════════
 * The accounts gate (lib/posts/require-linked-account-campaign.ts) used to
 * be a WHOLE-BATCH pre-refusal, run before the per-item replay lookup. A
 * creator who: (1) planned a batch while linked, (2) then disconnected
 * every account, (3) then retried the SAME batch (same batchRunId + refs —
 * e.g. after a dropped response) was refused 403 for the ENTIRE batch, even
 * for items that had already committed and only needed to be replayed.
 *
 * The fix resolves the gate ONCE (a single query, not one per item) but
 * applies it PER ITEM, inside the loop, strictly AFTER that item's own
 * replay check — so an already-committed item always replays regardless of
 * the creator's current account state, and only a GENUINELY NEW item in the
 * same batch is refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { FakeBatchOperationDelegate } from "@/lib/idempotency/__tests__/fake-batch-operation";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const kv = vi.hoisted(() => new Map<string, string>());
const batchOps = vi.hoisted(
  () => ({ current: null as unknown as FakeBatchOperationDelegate }),
);
/** Mutable across calls — flips to simulate a disconnect BETWEEN requests. */
const accountCount = vi.hoisted(() => ({ value: 1 }));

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
    eval: async (_script: string, _numKeys: number, k: string, expected: string) => {
      if (kv.get(k) !== expected) return 0;
      kv.delete(k);
      return 1;
    },
  }),
}));
/**
 * ⛳ SPREAD THE REAL MODULE — A HAND-LISTED `@/lib/plan` GOES STALE SILENTLY.
 *
 * This was an exhaustive object literal, and the moment the route started
 * reading `batchGateRemaining` / `trialPostBudgetSpentReason` (the trial's five
 * as a second ceiling on the batch gate) every case here died 500 on "No
 * `batchGateRemaining` export is defined on the mock" — a failure about the
 * fixture, in a file that is about the ACCOUNTS gate and replays. Only the two
 * database-touching allowances are overridden now; everything else stays real,
 * so the next export the route reaches for is simply there.
 */
vi.mock("@/lib/plan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plan")>()),
  remainingPostsToday: async () => ({ limit: 100, usedToday: 0, remaining: 100 }),
  // Nobody here is trialing — Infinity is what `remainingTrialPosts` really
  // answers off-trial, so the trial ceiling is uncapped and the day cap binds.
  remainingTrialPosts: async () => ({ limit: Infinity, used: 0, remaining: Infinity }),
  canCreatePost: async () => ({ allowed: true }),
}));
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: async () => ({ allowed: true }),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: async () => ({}),
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: async () => ({ ok: true as const, editRequestId: "er-1" }),
}));
vi.mock("@/lib/planner/batch-plan", async () => {
  const actual = await vi.importActual<typeof import("@/lib/planner/batch-plan")>(
    "@/lib/planner/batch-plan",
  );
  return { ...actual, evaluateBatchEditAssign: () => ({ offered: true, blocked: null }) };
});
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: async (_intent: unknown, thunk: () => Promise<unknown>) =>
    thunk(),
}));

vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    campaign: { findFirst: vi.fn(async () => null) },
    connectedAccount: { count: vi.fn(async () => accountCount.value) },
    user: { findUnique: vi.fn(async () => ({ plan: "PRO", brandId: null })) },
    video: {
      findMany: vi.fn(async ({ where }: any) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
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

function planReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/batch-plan", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function item(ref: string, over: Record<string, unknown> = {}) {
  return {
    ref,
    videoId: `vid-${ref}`,
    description: ref,
    scheduledAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...over,
  };
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  kv.clear();
  batchOps.current.clear();
  accountCount.value = 1;
});

describe("the accounts gate vs a batch-plan replay", () => {
  it("plans while linked, then a full-batch retry after disconnect still replays every row (no REFUSED)", async () => {
    const body = { batchRunId: "run-1", items: [item("r1"), item("r2")] };

    const first = await route.POST(planReq(body));
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.outcomes.every((o: any) => o.status === "planned")).toBe(true);
    expect(store.rows).toHaveLength(2);

    accountCount.value = 0;
    kv.clear(); // the Redis lease would have expired long before a real retry

    const retry = await route.POST(planReq(body));
    expect(retry.status).toBe(200);
    const retryBody = await retry.json();
    expect(retryBody.outcomes.every((o: any) => o.status === "planned")).toBe(true);
    expect(retryBody.outcomes.map((o: any) => o.postId).sort()).toEqual(
      firstBody.outcomes.map((o: any) => o.postId).sort(),
    );
    // Nothing new was created — still exactly the original two rows.
    expect(store.rows).toHaveLength(2);
  });

  it("a MIXED batch replays the committed item and refuses only the genuinely new one, once disconnected", async () => {
    const first = await route.POST(
      planReq({ batchRunId: "run-2", items: [item("r1")] }),
    );
    expect(first.status).toBe(200);
    expect(store.rows).toHaveLength(1);

    accountCount.value = 0;
    kv.clear();

    // Same batchRunId, r1 already committed, r2 is genuinely new.
    const mixed = await route.POST(
      planReq({ batchRunId: "run-2", items: [item("r1"), item("r2")] }),
    );
    expect(mixed.status).toBe(200);
    const body = await mixed.json();
    const byRef = Object.fromEntries(body.outcomes.map((o: any) => [o.ref, o]));
    expect(byRef.r1.status).toBe("planned");
    expect(byRef.r2.status).toBe("failed");
    expect(byRef.r2.code).toBe("REFUSED");
    // Still just the one row from before — r2 was refused, not created.
    expect(store.rows).toHaveLength(1);
  });

  it("refuses a GENUINELY new batch (no prior item at all) once every account is disconnected", async () => {
    accountCount.value = 0;
    const res = await route.POST(
      planReq({ batchRunId: "run-3", items: [item("r1")] }),
    );
    expect(res.status).toBe(200); // whole-batch 200; per-item failure inside
    const body = await res.json();
    expect(body.outcomes[0].status).toBe("failed");
    expect(body.outcomes[0].code).toBe("REFUSED");
    expect(store.rows).toHaveLength(0);
  });
});
