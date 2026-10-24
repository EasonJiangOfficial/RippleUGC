/**
 * POST /api/posts/draft — THE ACCOUNTS GATE MUST NEVER BLOCK A RETRY OF
 * ALREADY-CREATED WORK.
 *
 * ═══ THE DEFECT (Codex review, 2026-08-14) ═══════════════════════════════
 * The accounts gate (lib/posts/require-linked-account-campaign.ts) used to
 * sit BEFORE the `clientRef` idempotent-replay lookup in this route. A
 * creator who: (1) created a draft while linked, (2) then disconnected
 * every account, (3) then retried the SAME request (same `clientRef`,
 * e.g. after a dropped response) was refused 403 — even though nothing
 * new needed to be created; the row already existed and the retry only
 * needed to be told so.
 *
 * "A post that was legitimately created when an account was linked must
 * still be retryable, republishable, and completable afterwards, even if
 * every account has since been disconnected."
 *
 * This pins BOTH directions so they cannot regress independently:
 *   - genuinely NEW work (no clientRef match) IS refused with 0 accounts;
 *   - a RETRY of already-committed work (same clientRef) is ALLOWED even
 *     with 0 accounts, and creates nothing new.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ rows: [] as any[], seq: 0 }));
const batchOps = vi.hoisted(() => ({ current: null as unknown as any }));
/** Mutable across calls — flips to simulate a disconnect BETWEEN requests. */
const accountCount = vi.hoisted(() => ({ value: 1 }));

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
    connectedAccount: { count: vi.fn(async () => accountCount.value) },
    scheduledPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `row-${++store.seq}`, ...data, campaign: null };
        store.rows.push(row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: any) =>
        store.rows.find((r) => r.id === where.id) ?? null,
      ),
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
  accountCount.value = 1;
});

describe("the accounts gate vs a clientRef retry", () => {
  it("creates while linked, then a retry after every account disconnects still replays the SAME row (200, not 403)", async () => {
    const body = {
      scheduledAt: "2026-09-01T09:00:00.000Z",
      clientRef: "add:-:2026-09-01T09:00",
    };

    const first = await route.POST(draftReq(body));
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    expect(store.rows).toHaveLength(1);

    // Every account disconnects between the two requests.
    accountCount.value = 0;

    const retry = await route.POST(draftReq(body));
    expect(retry.status).toBe(200);
    const retryBody = await retry.json();
    expect(retryBody.id).toBe(firstBody.id);
    // Nothing new was created — still exactly one row.
    expect(store.rows).toHaveLength(1);
  });

  it("still refuses a GENUINELY new draft (no matching prior) once every account is disconnected", async () => {
    accountCount.value = 0;
    const res = await route.POST(
      draftReq({
        scheduledAt: "2026-09-01T09:00:00.000Z",
        clientRef: "a-ref-nothing-has-ever-committed-under",
      }),
    );
    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
  });

  it("a plain retry with NO clientRef at all is always fresh work — refused with 0 accounts", async () => {
    // No clientRef means no idempotency identity: every call is inherently
    // a new attempt (pre-existing behaviour, unrelated to this gate), so it
    // is correctly subject to the gate every time.
    accountCount.value = 0;
    const res = await route.POST(
      draftReq({ scheduledAt: "2026-09-01T09:00:00.000Z" }),
    );
    expect(res.status).toBe(403);
    expect(store.rows).toHaveLength(0);
  });
});
