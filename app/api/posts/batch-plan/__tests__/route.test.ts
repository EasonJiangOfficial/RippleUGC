/**
 * `POST /api/posts/batch-plan` — the server half.
 *
 * The properties under test are the ones that cost money or lose work:
 *   · a plain batch NEVER reaches the credit engine (the row shape is what
 *     makes it free, so the intent it hands the scheduling seam is the proof);
 *   · a premium batch is priced against the WHOLE batch and refused whole,
 *     with nothing created, rather than half-sold;
 *   · the day cap truncates and reports per item — it never refuses the batch;
 *   · one item's throw does not unwind the other nineteen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

import { PREMIUM_RAIL_CREDIT_COST } from "@/lib/plan/premium-rail";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockRemaining = vi.hoisted(() => vi.fn());
const mockResolveGate = vi.hoisted(() => vi.fn());
const mockCreateRow = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  video: { findMany: vi.fn() },
  user: { findUnique: vi.fn() },
  scheduledPost: { create: vi.fn() },
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return {
    ...actual,
    remainingPostsToday: (...a: unknown[]) => mockRemaining(...a),
  };
});
vi.mock("@/lib/plan/premium-rail-gate", () => ({
  resolvePremiumRailGate: (...a: unknown[]) => mockResolveGate(...a),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: (...a: unknown[]) => mockCreateRow(...a),
}));

import { POST, GET } from "@/app/api/posts/batch-plan/route";

// ─── Helpers ────────────────────────────────────────────────────────────────

function req(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/posts/batch-plan", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

let rowSeq = 0;
function item(n: number, over: Record<string, unknown> = {}) {
  return {
    ref: `r${n}`,
    videoId: `vid-${n}`,
    description: "",
    scheduledAt: new Date(Date.UTC(2026, 8, 1, 9 + (n % 12))).toISOString(),
    ...over,
  };
}

/** Every intent handed to the shared scheduling seam this run. */
function intents(): Record<string, unknown>[] {
  return mockCreateRow.mock.calls.map((c) => c[0] as Record<string, unknown>);
}

beforeEach(() => {
  vi.clearAllMocks();
  rowSeq = 0;
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockCheckRateLimit.mockResolvedValue({ allowed: true });
  mockRemaining.mockResolvedValue({ limit: 60, usedToday: 0, remaining: 60 });
  mockPrisma.user.findUnique.mockResolvedValue({ id: "u1", plan: "PRO" });
  mockPrisma.video.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id })),
  );
  // Pass the intent through, run the thunk, hand back an id.
  mockCreateRow.mockImplementation(async (_intent: unknown, create: () => Promise<unknown>) => {
    await create();
    return { id: `post-${(rowSeq += 1)}` };
  });
  mockPrisma.scheduledPost.create.mockImplementation(async () => ({ id: "row" }));
  mockResolveGate.mockResolvedValue({
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a plain batch cannot charge — the intent proves it", () => {
  it("routes EVERY row through the shared seam as origin BATCH_PLAN", async () => {
    // Bypassing lib/scheduling/create.ts is what would make a new creator
    // invisible to the charge classifier for good.
    const res = await POST(req({ items: [item(1), item(2), item(3)] }));
    expect(res.status).toBe(200);
    expect(intents()).toHaveLength(3);
    for (const i of intents()) expect(i.origin).toBe("BATCH_PLAN");
  });

  it("declares hasTargets:false and willPublish:false on every row", async () => {
    // These two are what make the row unpublishable BY CONSTRUCTION (the
    // worker refuses a row with no publishJobId) and therefore free.
    await POST(req({ items: [item(1), item(2)] }));
    for (const i of intents()) {
      expect(i.hasTargets).toBe(false);
      expect(i.willPublish).toBe(false);
    }
  });

  it("BATCH_PLAN is NOT in the chargeable origin set", async () => {
    // The rule stated where it is enforced. Adding it there would bill a
    // creator 2 credits per row for pressing "plan 20 videos", and bill them
    // AGAIN when each row is actually scheduled.
    const { CHARGEABLE_SCHEDULE_ORIGINS } = await import("@/lib/scheduling/hooks");
    expect(CHARGEABLE_SCHEDULE_ORIGINS.has("BATCH_PLAN")).toBe(false);
  });

  it("never resolves the premium gate for an unmarked batch", async () => {
    await POST(req({ items: [item(1), item(2)] }));
    expect(mockResolveGate).not.toHaveBeenCalled();
  });

  it("stores no premiumRail column when the item did not ask for it", async () => {
    await POST(req({ items: [item(1)] }));
    const data = mockPrisma.scheduledPost.create.mock.calls[0][0].data;
    expect(data.premiumRail).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the premium quote is the BATCH's, and a refusal creates nothing", () => {
  it("⛳ 402s a 20-row premium batch a 1-post balance would have passed", async () => {
    mockResolveGate.mockResolvedValue({
      plan: "PRO",
      planEligible: true,
      railAvailable: true,
      creditMetered: true,
      balanceCredits: PREMIUM_RAIL_CREDIT_COST, // affords exactly ONE
      requiredCredits: PREMIUM_RAIL_CREDIT_COST,
      accountStatus: "ACTIVE",
    });
    const items = Array.from({ length: 20 }, (_, i) =>
      item(i + 1, { premiumRail: true }),
    );

    const res = await POST(req({ items }));
    const body = await res.json();

    expect(res.status).toBe(402);
    expect(body.requiredCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 20);
    expect(body.shortfallCredits).toBe(PREMIUM_RAIL_CREDIT_COST * 19);
    // ⛳ NOTHING CREATED. Planning "as many as they can afford" would split the
    // batch across two rails behind the creator's back.
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("400s (creating nothing) when the rail is not offerable at all", async () => {
    // RAIL_UNAVAILABLE / PLAN_INELIGIBLE both silently downgrade server-side,
    // so writing `premiumRail: true` and staying quiet sells the wrong product.
    mockResolveGate.mockResolvedValue({
      plan: "PRO",
      planEligible: true,
      railAvailable: false,
      creditMetered: true,
      balanceCredits: 1000,
      requiredCredits: PREMIUM_RAIL_CREDIT_COST,
      accountStatus: "ACTIVE",
    });
    const res = await POST(req({ items: [item(1, { premiumRail: true })] }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("RAIL_UNAVAILABLE");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("persists the mark as INTENT when the batch is affordable", async () => {
    await POST(req({ items: [item(1, { premiumRail: true })] }));
    const data = mockPrisma.scheduledPost.create.mock.calls[0][0].data;
    expect(data.premiumRail).toBe(true);
    // Still free at creation: the row has no targets, so the PREMIUM_POST
    // debit falls due at the schedule moment, not here.
    expect(intents()[0].hasTargets).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the day cap truncates and reports — it never refuses the batch", () => {
  it("plans the 17 that fit and defers 3 with DAY_CAP_REACHED", async () => {
    mockRemaining.mockResolvedValue({ limit: 40, usedToday: 23, remaining: 17 });
    const items = Array.from({ length: 20 }, (_, i) => item(i + 1));

    const res = await POST(req({ items }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.planned).toBe(17);
    expect(body.failed).toBe(3);
    expect(body.outcomes).toHaveLength(20);
    const deferred = body.outcomes.filter(
      (o: { code?: string }) => o.code === "DAY_CAP_REACHED",
    );
    expect(deferred).toHaveLength(3);
    expect(deferred[0].message).toContain("40");
  });

  it("⛳ a VIDEOLESS row does not consume the cap", async () => {
    // `countPostsCreatedToday` counts rows with a video. Metering a bare
    // planner shell here would be a second, stricter cap that no other create
    // path applies and the pricing page does not advertise.
    mockRemaining.mockResolvedValue({ limit: 40, usedToday: 40, remaining: 0 });
    const res = await POST(
      req({
        items: [
          { ref: "a", description: "", scheduledAt: new Date().toISOString() },
          { ref: "b", description: "", scheduledAt: new Date().toISOString() },
        ],
      }),
    );
    const body = await res.json();
    expect(body.planned).toBe(2);
  });

  it("an uncapped plan (ADMIN) plans everything", async () => {
    mockRemaining.mockResolvedValue({
      limit: Infinity,
      usedToday: 0,
      remaining: Infinity,
    });
    const res = await POST(
      req({ items: Array.from({ length: 30 }, (_, i) => item(i + 1)) }),
    );
    expect((await res.json()).planned).toBe(30);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ one row failing does not unwind the batch", () => {
  it("commits the other nineteen and reports the one", async () => {
    let n = 0;
    mockCreateRow.mockImplementation(async (_i: unknown, create: () => Promise<unknown>) => {
      n += 1;
      if (n === 13) throw new Error("unique violation");
      await create();
      return { id: `post-${n}` };
    });
    const res = await POST(
      req({ items: Array.from({ length: 20 }, (_, i) => item(i + 1)) }),
    );
    const body = await res.json();
    expect(body.planned).toBe(19);
    const bad = body.outcomes.find((o: { ref: string }) => o.ref === "r13");
    expect(bad.status).toBe("failed");
    expect(bad.code).toBe("ROW_FAILED");
  });

  it("returns 200 even when EVERY item failed — the body is the report", async () => {
    // A 4xx here would make a client's `!res.ok` branch discard the very
    // outcomes that say what to retry.
    mockCreateRow.mockRejectedValue(new Error("db down"));
    const res = await POST(req({ items: [item(1), item(2)] }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.planned).toBe(0);
    expect(body.outcomes).toHaveLength(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("ownership and validation", () => {
  it("401s without a session", async () => {
    mockRequireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await POST(req({ items: [item(1)] }))).status).toBe(401);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("⛳ fails ONLY the item whose videoId belongs to somebody else", async () => {
    // Per item, not per batch: an enumeration attempt gets 50 identical
    // refusals and learns nothing, and a legitimate creator keeps their rows.
    mockPrisma.video.findMany.mockResolvedValue([{ id: "vid-1" }]);
    const res = await POST(req({ items: [item(1), item(2)] }));
    const body = await res.json();
    expect(body.planned).toBe(1);
    const stolen = body.outcomes.find((o: { ref: string }) => o.ref === "r2");
    expect(stolen.status).toBe("failed");
    expect(stolen.code).toBe("ROW_FAILED");
    // And no row was created for it.
    expect(mockCreateRow).toHaveBeenCalledTimes(1);
  });

  it("404s an archived or foreign campaign before creating anything", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(null);
    const res = await POST(req({ campaignId: "c-other", items: [item(1)] }));
    expect(res.status).toBe(404);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("rejects a batch over the cap rather than truncating it silently", async () => {
    const res = await POST(
      req({ items: Array.from({ length: 51 }, (_, i) => item(i + 1)) }),
    );
    expect(res.status).toBe(400);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("400s duplicate refs — an unmatchable outcome list is worse than a refusal", async () => {
    const res = await POST(req({ items: [item(1), item(1)] }));
    expect(res.status).toBe(400);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("429s over the batch rate limit", async () => {
    mockCheckRateLimit.mockResolvedValue({ allowed: false });
    expect((await POST(req({ items: [item(1)] }))).status).toBe(429);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("GET — the pre-commit allowance", () => {
  it("reports the remaining allowance and the batch bound", async () => {
    mockRemaining.mockResolvedValue({ limit: 60, usedToday: 12, remaining: 48 });
    const body = await (await GET()).json();
    expect(body).toEqual({
      maxItems: 50,
      limit: 60,
      usedToday: 12,
      remaining: 48,
    });
  });

  it("⛳ an uncapped plan reports null, NEVER 0", async () => {
    // `Infinity` is not representable in JSON. A `?? 0` fallback would read as
    // "no room left" and warn an ADMIN that none of their batch will land.
    mockRemaining.mockResolvedValue({
      limit: Infinity,
      usedToday: 0,
      remaining: Infinity,
    });
    const body = await (await GET()).json();
    expect(body.remaining).toBeNull();
    expect(body.limit).toBeNull();
  });
});
