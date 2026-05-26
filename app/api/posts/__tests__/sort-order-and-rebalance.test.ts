/**
 * Tests for FIX 4 — planner DnD wiring on the posts API.
 *
 * Two surfaces are covered:
 *
 *   1. PATCH /api/posts/[id] now accepts `sortOrder` (and an optional
 *      `creativePhase` in the SAME request for cross-phase moves). The
 *      zod patchSchema is recreated here to exercise the validation
 *      branches without booting Next.js.
 *
 *   2. POST /api/posts/rebalance-sort-order accepts `{ phase, campaignId,
 *      sortOrders }` for batch updates. The body schema is recreated
 *      to confirm the validation rules — duplicate ids, duplicate
 *      sortOrders, missing rows — and a simulated handler covers the
 *      ownership / cross-section guards.
 */
import { describe, it, expect } from "vitest";
import { z } from "zod";

// ─── Mirror of the new patchSchema slice for sortOrder ────────────────────

const patchSchema = z.object({
  description: z.string().min(1).max(2200).optional(),
  scheduledAt: z.string().datetime().optional(),
  status: z.enum(["SCHEDULED", "PENDING_APPROVAL", "CANCELLED"]).optional(),
  creativePhase: z
    .enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "POSTED"])
    .optional(),
  sortOrder: z.number().int().min(1).max(2_000_000_000).optional(),
});

describe("PATCH /api/posts/[id] — sortOrder validation", () => {
  it("accepts a valid sortOrder", () => {
    const r = patchSchema.safeParse({ sortOrder: 50_000 });
    expect(r.success).toBe(true);
  });

  it("rejects non-integer sortOrder", () => {
    const r = patchSchema.safeParse({ sortOrder: 1.5 });
    expect(r.success).toBe(false);
  });

  it("rejects sortOrder below MIN", () => {
    const r = patchSchema.safeParse({ sortOrder: 0 });
    expect(r.success).toBe(false);
  });

  it("rejects sortOrder above MAX", () => {
    const r = patchSchema.safeParse({ sortOrder: 3_000_000_000 });
    expect(r.success).toBe(false);
  });

  it("accepts cross-phase move (sortOrder + creativePhase together)", () => {
    const r = patchSchema.safeParse({
      sortOrder: 100_000,
      creativePhase: "EDITING",
    });
    expect(r.success).toBe(true);
  });

  it("rejects unknown creativePhase even with valid sortOrder", () => {
    const r = patchSchema.safeParse({
      sortOrder: 100_000,
      creativePhase: "OOPS",
    });
    expect(r.success).toBe(false);
  });
});

// ─── Mirror of the rebalance endpoint's body schema ───────────────────────

const rebalanceSchema = z.object({
  phase: z.enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "POSTED"]),
  campaignId: z.string().min(1).nullable(),
  sortOrders: z
    .array(
      z.object({
        id: z.string().min(1),
        sortOrder: z.number().int().min(1).max(2_000_000_000),
      }),
    )
    .min(2)
    .max(500),
});

describe("POST /api/posts/rebalance-sort-order — body schema", () => {
  it("accepts a typical 3-row rebalance batch", () => {
    const r = rebalanceSchema.safeParse({
      phase: "FILMING",
      campaignId: "cmp-1",
      sortOrders: [
        { id: "a", sortOrder: 30_000 },
        { id: "b", sortOrder: 20_000 },
        { id: "c", sortOrder: 10_000 },
      ],
    });
    expect(r.success).toBe(true);
  });

  it("accepts null campaignId (uncategorised bucket)", () => {
    const r = rebalanceSchema.safeParse({
      phase: "FILMING",
      campaignId: null,
      sortOrders: [
        { id: "a", sortOrder: 30_000 },
        { id: "b", sortOrder: 20_000 },
      ],
    });
    expect(r.success).toBe(true);
  });

  it("rejects single-row batches (rebalance is a no-op)", () => {
    const r = rebalanceSchema.safeParse({
      phase: "FILMING",
      campaignId: "cmp-1",
      sortOrders: [{ id: "a", sortOrder: 10_000 }],
    });
    expect(r.success).toBe(false);
  });

  it("rejects empty sortOrders", () => {
    const r = rebalanceSchema.safeParse({
      phase: "FILMING",
      campaignId: "cmp-1",
      sortOrders: [],
    });
    expect(r.success).toBe(false);
  });

  it("rejects unknown phase", () => {
    const r = rebalanceSchema.safeParse({
      phase: "BOGUS",
      campaignId: "cmp-1",
      sortOrders: [
        { id: "a", sortOrder: 1 },
        { id: "b", sortOrder: 2 },
      ],
    });
    expect(r.success).toBe(false);
  });

  it("rejects batches over the 500 ceiling (DoS guard)", () => {
    const sortOrders = Array.from({ length: 501 }, (_, i) => ({
      id: `r${i}`,
      sortOrder: i + 1,
    }));
    const r = rebalanceSchema.safeParse({
      phase: "FILMING",
      campaignId: "cmp-1",
      sortOrders,
    });
    expect(r.success).toBe(false);
  });
});

// ─── Simulated handler — duplicate / ownership / cross-section guards ────

interface FakePost {
  id: string;
  userId: string;
  phase: string;
  campaignId: string | null;
}

interface SimRebalanceInput {
  sessionUserId: string | null;
  body: {
    phase: string;
    campaignId: string | null;
    sortOrders: { id: string; sortOrder: number }[];
  };
  worldPosts: FakePost[];
}

type SimOutcome =
  | { httpStatus: 401 }
  | { httpStatus: 400; error: string }
  | { httpStatus: 403; error: string }
  | { httpStatus: 200; count: number };

function simulateRebalance(input: SimRebalanceInput): SimOutcome {
  if (!input.sessionUserId) return { httpStatus: 401 };
  const parsed = rebalanceSchema.safeParse(input.body);
  if (!parsed.success) return { httpStatus: 400, error: "validation" };
  const { phase, campaignId, sortOrders } = parsed.data;

  const ids = sortOrders.map((s) => s.id);
  if (new Set(ids).size !== ids.length)
    return { httpStatus: 400, error: "duplicate ids" };
  const values = new Set(sortOrders.map((s) => s.sortOrder));
  if (values.size !== sortOrders.length)
    return { httpStatus: 400, error: "duplicate sortOrders" };

  const owned = input.worldPosts.filter(
    (p) =>
      ids.includes(p.id) &&
      p.userId === input.sessionUserId &&
      p.phase === phase &&
      (p.campaignId ?? null) === (campaignId ?? null),
  );
  if (owned.length !== ids.length)
    return {
      httpStatus: 403,
      error: "not yours / wrong section",
    };

  return { httpStatus: 200, count: sortOrders.length };
}

describe("POST /api/posts/rebalance-sort-order — simulated handler", () => {
  const user = "user-a";
  const otherUser = "user-b";

  it("401 without a session", () => {
    const r = simulateRebalance({
      sessionUserId: null,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 1 },
          { id: "b", sortOrder: 2 },
        ],
      },
      worldPosts: [],
    });
    expect(r.httpStatus).toBe(401);
  });

  it("200 happy path", () => {
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
        { id: "b", userId: user, phase: "FILMING", campaignId: "cmp-1" },
      ],
    });
    expect(r.httpStatus).toBe(200);
    expect(r).toMatchObject({ count: 2 });
  });

  it("400 on duplicate ids", () => {
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "a", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
      ],
    });
    expect(r.httpStatus).toBe(400);
  });

  it("400 on duplicate sortOrder values", () => {
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 10_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
        { id: "b", userId: user, phase: "FILMING", campaignId: "cmp-1" },
      ],
    });
    expect(r.httpStatus).toBe(400);
  });

  it("403 when one of the ids is owned by another user", () => {
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
        { id: "b", userId: otherUser, phase: "FILMING", campaignId: "cmp-1" },
      ],
    });
    expect(r.httpStatus).toBe(403);
  });

  it("403 when one of the rows lives in a different section", () => {
    // Claim phase = FILMING but row "b" is actually EDITING — the
    // guard refuses rather than silently mass-updating across sections.
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
        { id: "b", userId: user, phase: "EDITING", campaignId: "cmp-1" },
      ],
    });
    expect(r.httpStatus).toBe(403);
  });

  it("403 when one of the rows is in a different campaign", () => {
    const r = simulateRebalance({
      sessionUserId: user,
      body: {
        phase: "FILMING",
        campaignId: "cmp-1",
        sortOrders: [
          { id: "a", sortOrder: 20_000 },
          { id: "b", sortOrder: 10_000 },
        ],
      },
      worldPosts: [
        { id: "a", userId: user, phase: "FILMING", campaignId: "cmp-1" },
        { id: "b", userId: user, phase: "FILMING", campaignId: "cmp-2" },
      ],
    });
    expect(r.httpStatus).toBe(403);
  });
});
