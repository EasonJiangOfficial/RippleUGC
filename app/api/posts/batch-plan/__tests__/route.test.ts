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

/** What ONE edit request costs. The gate carries it; 4 at rate version 1. */
const EDIT_CREDITS = 4;
const REF = "https://www.tiktok.com/@ref/video/1";
/** Same id `boosted-gate.test.ts` uses. Money tests must ride a BOOSTED
 *  campaign — CAMPAIGN_NOT_BOOSTED outranks a shortfall, so a missing /
 *  normal deal would 400 and hide the 402 this file owns. */
const BOOSTED = "camp-boosted";

// ─── Mocks ──────────────────────────────────────────────────────────────────

const mockRequireSession = vi.hoisted(() => vi.fn());
const mockCheckRateLimit = vi.hoisted(() => vi.fn());
const mockRemaining = vi.hoisted(() => vi.fn());
const mockResolveGate = vi.hoisted(() => vi.fn());
const mockCreateRow = vi.hoisted(() => vi.fn());
const mockPrisma = vi.hoisted(() => {
  const stub = {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    // `count` backs the accounts-gate
    // (lib/posts/require-linked-account-campaign.ts) — satisfied by default
    // so this suite (batch gating and per-item reporting) is unaffected.
    connectedAccount: { count: vi.fn(async () => 1) },
    video: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    scheduledPost: { create: vi.fn() },
    // The DURABLE batch-item identity (BatchOperation). Never throws here — the
    // constraint's own behaviour is pinned in
    // __tests__/api/batch-plan-route-idempotency.test.ts against a fake with a
    // real P2002; this suite is about the route's batch gating and per-item
    // reporting, so the delegate only has to exist and stay quiet.
    batchOperation: {
      create: vi.fn(async () => ({ id: "bop-1" })),
      findUnique: vi.fn(async () => null),
      update: vi.fn(async () => ({ id: "bop-1" })),
    },
  };
  // Each item is its OWN transaction, so item 13 failing leaves 1-12 committed.
  return Object.assign(stub, {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(stub),
  });
});

vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => mockCheckRateLimit(...a),
  // `readBatchOperation` reaches for this. Stubbed to a NEVER-HELD key rather
  // than left off the mock: a missing export throws inside the route's replay
  // read and turns every item in this suite into an unrelated failure.
  sharedRedis: () => ({
    get: async () => null,
    set: async () => "OK",
    eval: async () => 1,
  }),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plan")>();
  return {
    ...actual,
    remainingPostsToday: (...a: unknown[]) => mockRemaining(...a),
    // A PRO creator, not a trialing one — the trial's 5-post budget is not this
    // file's subject. The REAL `canCreatePost` is pinned over a fake Prisma in
    // `__tests__/u05-batch-plan-trial-cap.test.ts`; here it would only reach
    // for delegates (`scheduledPost.count`) this stub deliberately omits.
    canCreatePost: async () => ({ allowed: true }),
  };
});
vi.mock("@/lib/plan/premium-rail-gate", () => ({
  resolvePremiumRailGate: (...a: unknown[]) => mockResolveGate(...a),
}));
vi.mock("@/lib/scheduling/create", () => ({
  createScheduledPostRow: (...a: unknown[]) => mockCreateRow(...a),
}));

// ── The editor handoff (owner, 2026-08: "assigning vids for auto editing") ──
// `assignBatchEditRequest` is mocked because it copies an S3 object and opens
// `createEditRequest`'s transaction; what is under test HERE is the route's
// batch-level gating and its per-item reporting. The wrapper's own contract —
// that it reuses `createEditRequest` and never writes a second creation path —
// is a property of that module, not of this one.
const mockAutoEditGate = vi.hoisted(() => vi.fn());
const mockEditGate = vi.hoisted(() => vi.fn());
const mockAssign = vi.hoisted(() => vi.fn());
vi.mock("@/lib/discord/auto-edit-gate", () => ({
  assertAutoEditingAllowed: (...a: unknown[]) => mockAutoEditGate(...a),
}));
vi.mock("@/lib/editor/creator-requests", () => ({
  resolveCreatorEditRequestGate: (...a: unknown[]) => mockEditGate(...a),
}));
vi.mock("@/lib/editor/batch-edit-assign", () => ({
  assignBatchEditRequest: (...a: unknown[]) => mockAssign(...a),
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
  mockPrisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    userId: "u1",
    brandId: null,
    fulfilment: "NORMAL",
  });
  mockPrisma.video.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id })),
  );
  // Same fulfilment-from-id rule as boosted-gate.test.ts. Tests that need a
  // 404 or a stolen deal override this; tests that send no campaignId never
  // hit it (campaignIdsInPlay is empty).
  mockPrisma.campaign.findFirst.mockImplementation(
    async ({ where }: { where: { id: string } }) => ({
      id: where.id,
      userId: "u1",
      brandId: null,
      fulfilment: where.id === BOOSTED ? "BOOSTED" : "NORMAL",
    }),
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
  mockAutoEditGate.mockResolvedValue({
    allowed: true,
    reason: "member",
    message: "You're in the Ripple Discord. Auto-editing is available.",
    joinUrl: "https://discord.gg/x",
    actionLabel: "Open Discord",
    userActionable: false,
  });
  mockEditGate.mockResolvedValue({
    plan: "PRO",
    planEligible: true,
    creditMetered: true,
    balanceCredits: 1000,
    requiredCredits: EDIT_CREDITS,
    accountStatus: "ACTIVE",
    trialEditsRemaining: null,
  });
  let erSeq = 0;
  mockAssign.mockImplementation(async () => ({
    ok: true,
    editRequestId: `er-${(erSeq += 1)}`,
  }));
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

  it("stamps premiumRail false from a normal campaign", async () => {
    await POST(req({ items: [item(1, { campaignId: "camp-1" })] }));
    const data = mockPrisma.scheduledPost.create.mock.calls[0][0].data;
    expect(data.premiumRail).toBe(false);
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
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      userId: "u1",
      brandId: null,
      fulfilment: "BOOSTED",
    });
    const items = Array.from({ length: 20 }, (_, i) =>
      item(i + 1, { campaignId: "camp-1" }),
    );

    // BOOSTED on purpose: without it the shared predicate 400s
    // PREMIUM_REQUIRES_BOOSTED_CAMPAIGN before the shortfall can speak.
    const res = await POST(req({ campaignId: BOOSTED, items }));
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
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      userId: "u1",
      brandId: null,
      fulfilment: "BOOSTED",
    });
    const res = await POST(req({ items: [item(1, { campaignId: "camp-1" })] }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("RAIL_UNAVAILABLE");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("stamps premiumRail from a boosted campaign when the batch is affordable", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: "camp-1",
      userId: "u1",
      brandId: null,
      fulfilment: "BOOSTED",
    });
    await POST(req({ items: [item(1, { campaignId: "camp-1" })] }));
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

  // ── Per-row UGC Deal (owner, 2026-08-10) ────────────────────────────────
  it("⛳ a row's OWN deal wins over the batch's, per row", async () => {
    mockPrisma.campaign.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        userId: "u1",
        brandId: null,
      }),
    );
    const res = await POST(
      req({
        campaignId: "c-batch",
        items: [item(1), item(2, { campaignId: "c-row" })],
      }),
    );
    expect(res.status).toBe(200);
    const written = mockPrisma.scheduledPost.create.mock.calls.map(
      (c) => (c[0] as { data: { campaignId?: string } }).data.campaignId,
    );
    expect(written).toEqual(["c-batch", "c-row"]);
  });

  it("⛳ a per-row deal is ownership-checked too — it is not a way around the 404", async () => {
    // The batch-level deal is the creator's; the row's is not. Refused WHOLE:
    // planning the good rows would leave the creator reconciling by hand.
    mockPrisma.campaign.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        where.id === "c-mine"
          ? { id: "c-mine", userId: "u1", brandId: null }
          : null,
    );
    const res = await POST(
      req({
        campaignId: "c-mine",
        items: [item(1), item(2, { campaignId: "c-stolen" })],
      }),
    );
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

// ═══════════════════════════════════════════════════════════════════════════
// THE EDITOR HANDOFF (owner, 2026-08: "assigning vids for auto editing")
// ═══════════════════════════════════════════════════════════════════════════

describe("⛳ marking clips for the editors raises one request per clip", () => {
  it("creates N edit requests for N marked clips, each pointed at its own row", async () => {
    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [
          item(1, { autoEdit: true }),
          item(2, { autoEdit: true }),
          item(3, { autoEdit: true }),
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(mockAssign).toHaveBeenCalledTimes(3);

    // Each request carries THE ROW IT WAS RAISED FROM — that column is what
    // stops the delivered cut minting a second planner row for the same video.
    const posts = mockAssign.mock.calls.map((c) => (c[0] as { scheduledPostId: string }).scheduledPostId);
    expect(new Set(posts).size).toBe(3);

    // …and the ONE reference link the whole batch shares.
    for (const call of mockAssign.mock.calls) {
      expect((call[0] as { referenceVideoId: string }).referenceVideoId).toBe(REF);
    }

    const body = await res.json();
    expect(body.outcomes.map((o: { editRequestId?: string }) => o.editRequestId)).toEqual([
      "er-1",
      "er-2",
      "er-3",
    ]);
  });

  it("⛳ marks SOME, not all — an unmarked row in the same batch stays plain", async () => {
    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [item(1, { autoEdit: true }), item(2), item(3, { autoEdit: true })],
      }),
    );
    expect(mockAssign).toHaveBeenCalledTimes(2);
    const body = await res.json();
    expect(body.outcomes[1].editRequestId).toBeUndefined();
    // All three rows still landed.
    expect(body.planned).toBe(3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ marking ZERO clips changes nothing about today's batch", () => {
  it("never asks Discord, never reads the editing gate, never assigns", async () => {
    // The regression this guards: a plain batch that started paying for a
    // Discord round trip and a credit read it has no use for.
    const res = await POST(req({ items: [item(1), item(2)] }));
    expect(res.status).toBe(200);
    expect(mockAutoEditGate).not.toHaveBeenCalled();
    expect(mockEditGate).not.toHaveBeenCalled();
    expect(mockAssign).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.planned).toBe(2);
    for (const o of body.outcomes) {
      expect(o.editRequestId).toBeUndefined();
      expect(o.editFailure).toBeUndefined();
    }
  });

  it("does not require a reference link", async () => {
    const res = await POST(req({ items: [item(1)] }));
    expect(res.status).toBe(200);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ a closed auto-edit gate refuses the WHOLE batch, creating nothing", () => {
  it("403s on a Discord membership the server could not confirm", async () => {
    mockAutoEditGate.mockResolvedValue({
      allowed: false,
      reason: "not_in_guild",
      message: "Auto-editing is for members of the Ripple Discord.",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Join the Discord",
      userActionable: true,
    });

    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [item(1, { autoEdit: true }), item(2), item(3)],
      }),
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("AUTO_EDIT_GATE_CLOSED");
    // The server's own sentence, so the composer can render it verbatim.
    expect(body.error).toMatch(/Ripple Discord/);
    // NOTHING was created — not even the two rows that were never marked.
    // Planning "as much as we can" would split the batch the creator committed.
    expect(mockCreateRow).not.toHaveBeenCalled();
    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("403s a creator who has not LINKED Discord either — the other definitive answer", async () => {
    mockAutoEditGate.mockResolvedValue({
      allowed: false,
      reason: "not_linked",
      message: "Connect your Discord account to turn auto-editing on.",
      joinUrl: "https://discord.gg/x",
      actionLabel: "Connect Discord",
      userActionable: true,
    });
    const res = await POST(
      req({ referenceVideoId: REF, items: [item(1, { autoEdit: true })] }),
    );
    expect(res.status).toBe(403);
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  /**
   * ⛔ REGRESSION — LAUNCH BLOCKER 2(a): THIS ROUTE 403'd ON *ANY* NON-MEMBER
   * ANSWER, OUTAGES INCLUDED.
   *
   * `bot_misconfigured`, `rate_limited` and `unreachable` are not answers about
   * the creator at all — they are answers about OUR infrastructure. A rate limit
   * on our bot token used to refuse every batch every creator submitted.
   *
   * Only a DEFINITIVE refusal (`discordJoinBlocks`: not_linked / not_in_guild)
   * may block. This route's pre-flight is NOT the authority — `createEditRequest`
   * is, and it applies the SAME predicate — so a wrong answer here cannot let an
   * un-joined creator through either.
   *
   * DO NOT "RESTORE FAIL-CLOSED" HERE. See `discordJoinBlocks`.
   */
  it("REGRESSION (launch blocker 2a): an INDETERMINATE Discord answer must NOT refuse the batch", async () => {
    for (const reason of ["bot_misconfigured", "rate_limited", "unreachable"] as const) {
      mockCreateRow.mockClear();
      mockAssign.mockClear();
      mockAutoEditGate.mockResolvedValue({
        allowed: false,
        reason,
        message: "We couldn't check your Discord membership. This is on us, not you.",
        joinUrl: "https://discord.gg/x",
        actionLabel: "Join the Discord",
        userActionable: false,
      });
      const res = await POST(
        req({ referenceVideoId: REF, items: [item(1, { autoEdit: true })] }),
      );
      expect(res.status, `reason=${reason} must not 403 the batch`).toBe(200);
      expect(mockCreateRow, `reason=${reason} must still plan`).toHaveBeenCalled();
      expect(mockAssign, `reason=${reason} must still reach the editors`).toHaveBeenCalled();
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ an unaffordable batch is refused up front, with nothing created", () => {
  it("402s a creator whose balance covers ONE edit but not the batch", async () => {
    // The exact bug the batch predicate exists for: 4 >= 4 passes the
    // single-request check, and the batch costs 12. An edit DEBITS AT SUBMIT,
    // so letting this run would take money for the first and refuse the rest.
    mockEditGate.mockResolvedValue({
      plan: "PRO",
      planEligible: true,
      creditMetered: true,
      balanceCredits: EDIT_CREDITS,
      requiredCredits: EDIT_CREDITS,
      accountStatus: "ACTIVE",
      trialEditsRemaining: null,
    });

    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [
          item(1, { autoEdit: true }),
          item(2, { autoEdit: true }),
          item(3, { autoEdit: true }),
        ],
      }),
    );

    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.code).toBe("INSUFFICIENT_CREDITS");
    expect(body.requiredCredits).toBe(3 * EDIT_CREDITS);
    expect(body.shortfallCredits).toBe(3 * EDIT_CREDITS - EDIT_CREDITS);
    expect(mockCreateRow).not.toHaveBeenCalled();
    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("⛳ 403s when the free trial's subsidised edits cannot cover the batch", async () => {
    // Counted in EDITS, not credits, and enforced one request at a time inside
    // createEditRequest — so a batch would otherwise beat it by arithmetic.
    mockEditGate.mockResolvedValue({
      plan: "MAX",
      planEligible: true,
      creditMetered: true,
      balanceCredits: 1000,
      requiredCredits: EDIT_CREDITS,
      accountStatus: "ACTIVE",
      trialEditsRemaining: 1,
    });
    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [item(1, { autoEdit: true }), item(2, { autoEdit: true })],
      }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("TRIAL_EDIT_LIMIT");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("400s a marked batch with no reference link — the column is NOT NULL", async () => {
    const res = await POST(req({ items: [item(1, { autoEdit: true })] }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("NO_REFERENCE_VIDEO");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });

  it("⛳ 400s a space-padded NON-url reference link — it must not buy up to 10 charged edits", async () => {
    // Codex finding: `referenceVideoId.length > 0` treated any non-blank text
    // as a valid reference, so "   not a link   " passed the gate and the
    // batch went on to charge MAX_BATCH_EDIT_ITEMS (10) edit requests against
    // it. Nothing may be created or charged for a reference that is not a
    // real http(s) URL.
    const res = await POST(
      req({
        referenceVideoId: "   not a real link   ",
        items: Array.from({ length: 10 }, (_, i) =>
          item(i + 1, { autoEdit: true }),
        ),
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("NO_REFERENCE_VIDEO");
    expect(mockCreateRow).not.toHaveBeenCalled();
    expect(mockAssign).not.toHaveBeenCalled();
  });

  it("400s a marked item that carries no video — there is nothing to edit", async () => {
    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [item(1, { autoEdit: true, videoId: undefined })],
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("AUTO_EDIT_WITHOUT_MATERIAL");
    expect(mockCreateRow).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ one clip failing to reach the editors does not lose the others", () => {
  it("reports the failure on ITS row and keeps every other row and request", async () => {
    // The commonest real cause: the trial cap is counted under an advisory lock
    // INSIDE createEditRequest, so it can still bite between the batch quote
    // and the individual call.
    mockAssign
      .mockResolvedValueOnce({ ok: true, editRequestId: "er-1" })
      .mockResolvedValueOnce({
        ok: false,
        message: "Your free trial includes 5 edited videos and you have used all 5.",
      })
      .mockResolvedValueOnce({ ok: true, editRequestId: "er-3" });

    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [
          item(1, { autoEdit: true }),
          item(2, { autoEdit: true }),
          item(3, { autoEdit: true }),
        ],
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();

    // ⛳ THE ROW STILL LANDED. It is not a `failed` outcome, because the row is
    // committed and re-running the item would mint a SECOND one for one video.
    expect(body.planned).toBe(3);
    expect(body.outcomes[1].status).toBe("planned");
    expect(body.outcomes[1].editRequestId).toBeUndefined();
    expect(body.outcomes[1].editFailure).toMatch(/free trial/i);

    // The others are untouched.
    expect(body.outcomes[0].editRequestId).toBe("er-1");
    expect(body.outcomes[2].editRequestId).toBe("er-3");
  });

  it("a row the day cap deferred never reaches the editors", async () => {
    // No row ⇒ nothing to attach a request to, and nothing to charge for.
    mockRemaining.mockResolvedValue({ limit: 40, usedToday: 39, remaining: 1 });
    const res = await POST(
      req({
        referenceVideoId: REF,
        items: [item(1, { autoEdit: true }), item(2, { autoEdit: true })],
      }),
    );
    const body = await res.json();
    expect(body.outcomes[1].code).toBe("DAY_CAP_REACHED");
    expect(mockAssign).toHaveBeenCalledTimes(1);
  });
});
