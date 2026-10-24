/**
 * POST /api/posts/draft — A RETRY AFTER AN AMBIGUOUS OUTCOME MUST NOT MINT A
 * SECOND ROW.
 *
 * ═══ THE DEFECT (Codex review finding) ═════════════════════════════════════
 * The planner's single "+ Add" row has always created a fresh `ScheduledPost`
 * on every call, with NO identity carried across requests. If the insert
 * committed but the creator's browser never saw the 201 (a dropped response,
 * an aborted fetch, a flaky connection), the client rolled the optimistic row
 * back and showed an error — and the ONLY thing the creator could do was
 * press "+ Add" again, which mints a genuinely new row with no way to tell
 * it apart from the first.
 *
 * This mirrors the exact defect class `__tests__/api/batch-plan-route-
 * idempotency.test.ts` already closed for the two bulk flows (`batch-post`,
 * `batch-plan`) — see `lib/idempotency/batch-operation-record.ts`'s docblock.
 * `POST /api/posts/draft` is the THIRD creator that mints a `ScheduledPost`
 * row and, until this fix, the only one with no idempotency identity at all.
 *
 * The fix reuses that SAME durable table under a new `"draft-create"` flow —
 * see the type's doc in `lib/idempotency/batch-operations.ts` for why this
 * route only needs the durable half, not the Redis lease.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const batchOps = vi.hoisted(() => ({ current: null as unknown as any }));

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ userId: "creator-1", error: null })),
}));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));

vi.mock("@/lib/prisma", async () => {
  const { createFakeBatchOperationDelegate } = await import(
    "@/lib/idempotency/__tests__/fake-batch-operation"
  );
  batchOps.current = createFakeBatchOperationDelegate();
  const prismaStub: Record<string, unknown> = {
    driveWatchFolder: { findFirst: vi.fn(async () => null) },
    // Settings -> "Require approval by default" (owner 2026-10-23), off.
    user: { findUnique: vi.fn(async () => ({ requireApprovalByDefault: false })) },
    campaign: { findFirst: vi.fn(async () => null) },
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts) — satisfied by default
    // so this suite (draft-row idempotency) is unaffected.
    connectedAccount: { count: vi.fn(async () => 1) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: `row-${++store.seq}`,
          ...data,
          campaign: null,
        };
        store.rows.push(row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: any) =>
        store.rows.find((r) => r.id === where.id) ?? null,
      ),
    },
    batchOperation: batchOps.current,
  };
  // Real Postgres semantics: a throw inside the callback rolls back
  // everything the callback did, including the row insert above.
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

const route = await import("@/app/api/posts/draft/route");

function draftReq(body: Record<string, unknown>) {
  return new NextRequest("https://t/api/posts/draft", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  store.rows.length = 0;
  store.seq = 0;
  batchOps.current.clear();
});

describe("⛳ a replayed draft-row click mints ONE row, not two", () => {
  it("the second identical request (same clientRef) returns the ORIGINAL row", async () => {
    const first = await route.POST(
      draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z", clientRef: "add:-:2026-09-01T09:00" }),
    );
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(store.rows).toHaveLength(1);

    // The retry after a lost response — same clientRef, same logical click.
    const second = await route.POST(
      draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z", clientRef: "add:-:2026-09-01T09:00" }),
    );
    const secondBody = await second.json();

    expect(secondBody.id).toBe(firstBody.id);
    // ⛳ NO SECOND ROW.
    expect(store.rows).toHaveLength(1);
  });

  it("a DIFFERENT clientRef is a genuinely different click", async () => {
    await route.POST(
      draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z", clientRef: "add:-:slotA" }),
    );
    await route.POST(
      draftReq({ scheduledAt: "2026-09-01T10:00:00.000Z", clientRef: "add:-:slotB" }),
    );
    expect(store.rows).toHaveLength(2);
  });

  it("no clientRef at all keeps today's behaviour — always a fresh row", async () => {
    await route.POST(draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z" }));
    await route.POST(draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z" }));
    expect(store.rows).toHaveLength(2);
  });

  it("manual planning remains available beyond 120 rows", async () => {
    for (let i = 0; i < 121; i++) {
      const response = await route.POST(
        draftReq({
          scheduledAt: "2026-09-01T09:00:00.000Z",
          clientRef: `manual-${i}`,
        }),
      );
      expect(response.status).toBe(201);
    }

    expect(store.rows).toHaveLength(121);
  });
});
