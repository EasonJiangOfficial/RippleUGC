/**
 * `GET /api/posts/[id]/edit-request` — the row-scoped read the planner slideout
 * asks (owner, 2026-08-08: *"editing shouldnt be it's own page. this should be
 * built into the plan post flow and also the auto poster slideout when I click
 * on a row."*).
 *
 * ═══ THE THREE PROPERTIES ══════════════════════════════════════════════════
 *   1. IDOR — a post id is guessable, and an edit request carries a brief, a
 *      caption and a 4-credit charge. Ownership is proven BEFORE anything is
 *      read, and the request query is independently scoped on `creatorUserId`.
 *   2. THE GATE IS THE SAME GATE. Moving the feature off `/editing` must not
 *      widen who can use it, so this route resolves it with
 *      `resolveCreatorEditRequestGate` — the exact resolver the create route
 *      uses — off the EFFECTIVE plan.
 *   3. ⚠️ Q8 — a non-credit-metered plan's balance is NEVER READ. Not "returns
 *      zero": the query does not happen.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const db = vi.hoisted(() => ({
  ownedPost: null as Record<string, unknown> | null,
  editRequest: null as Record<string, unknown> | null,
  postWhere: null as Record<string, unknown> | null,
  requestWhere: null as Record<string, unknown> | null,
  /** The creator's trial columns — what `isTrialFunded` reads. */
  creatorUser: null as Record<string, unknown> | null,
  /** Non-cancelled requests this creator already has (the trial-subsidy count). */
  requestCount: 0,
  countWhere: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        if (!db.postWhere) db.postWhere = where;
        return db.ownedPost;
      }),
      findMany: vi.fn(async () => []),
    },
    editRequest: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        db.requestWhere = where;
        return db.editRequest;
      }),
      // The free trial's subsidised-edit budget (lib/editor/trial-subsidy.ts).
      // The gate reports what is LEFT of it so the slideout can say so before
      // the creator uploads anything, rather than after a 403.
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        db.countWhere = where;
        return Array.from({ length: db.requestCount }, () => ({ videoCount: 1 }));
      }),
    },
    user: {
      findUnique: vi.fn(async () => db.creatorUser),
    },
    video: { findMany: vi.fn(async () => []) },
  },
}));

const balance = vi.hoisted(() => ({
  read: 0,
}));
vi.mock("@/lib/credits", async (importActual) => {
  const actual = (await importActual()) as Record<string, unknown>;
  return {
    ...actual,
    getCreditBalance: vi.fn(async () => {
      balance.read += 1;
      return { balanceCredits: 46, status: "ACTIVE" as const };
    }),
  };
});

// Included monthly edits (2026-10-23). The count itself is proven on Postgres
// in lib/editor/__tests__/monthly-edit-budget.db.test.ts; this file proves the
// route hands the gate's figure to the slideout.
const monthlyEdits = vi.hoisted(() => ({ remaining: 5 as number | null | "PAUSED", calls: [] as unknown[][] }));
vi.mock("@/lib/editor/monthly-edit-budget", () => ({
  remainingMonthlyEdits: vi.fn(async (...args: unknown[]) => {
    monthlyEdits.calls.push(args);
    return monthlyEdits.remaining;
  }),
}));

const mockSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockSession(),
}));

import { GET } from "../edit-request/route";
import { TRIAL_DURATION_MS } from "@/lib/trial-duration";

const CREATOR = "u_creator";

function req() {
  return new NextRequest("http://localhost/api/posts/post_1/edit-request");
}
const ctx = { params: Promise.resolve({ id: "post_1" }) };

function row(over: Record<string, unknown> = {}) {
  return {
    id: "er_1",
    status: "AVAILABLE",
    cancelReason: null,
    title: "Gym bag essentials",
    caption: null,
    notes: null,
    campaignId: "c1",
    referenceVideoId: "https://www.tiktok.com/@ref/video/1",
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    creditsCharged: 4,
    refundedAt: null,
    claimDeadlineAt: new Date("2026-08-09T09:00:00.000Z"),
    deliveryDeadlineAt: null,
    claimedAt: null,
    deliveredAt: null,
    deliveredAssetPath: null,
    deliveryNote: null,
    reclaimCount: 0,
    createdAt: new Date("2026-08-08T09:00:00.000Z"),
    assets: [],
    // The remake history (owner, 2026-08-14: unlimited free revisions). Both
    // are part of `CREATOR_SELECT`, so a row from the real query always carries
    // them; a fixture without them is a fixture that does not model the query.
    revisions: [],
    _count: { revisions: 0 },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.ownedPost = { id: "post_1" };
  db.editRequest = null;
  db.postWhere = null;
  db.requestWhere = null;
  // DEFAULT: an ordinary PAYING subscriber. Not trial-funded, so the subsidy
  // does not apply and `trialEditsRemaining` is null — which is what every
  // pre-existing assertion in this file was written against.
  db.creatorUser = { stripeSubscriptionId: "sub_live_1", trialEndsAt: null };
  db.requestCount = 0;
  db.countWhere = null;
  balance.read = 0;
  monthlyEdits.remaining = 5;
  monthlyEdits.calls = [];
  mockSession.mockResolvedValue({ userId: CREATOR, plan: "MAX", error: null });
});

describe("authorization", () => {
  it("404s a post that is not the caller's, and never reads the request", async () => {
    db.ownedPost = null;

    const res = await GET(req(), ctx);

    expect(res.status).toBe(404);
    expect(db.requestWhere).toBeNull();
  });

  it("proves ownership with a userId term in the WHERE, not by filtering after", async () => {
    await GET(req(), ctx);
    expect(db.postWhere).toMatchObject({ id: "post_1", userId: CREATOR });
  });

  it("scopes the request read on the creator AND the row — two independent bounds", async () => {
    await GET(req(), ctx);
    expect(db.requestWhere).toEqual({
      creatorUserId: CREATOR,
      scheduledPostId: "post_1",
    });
  });
});

describe("the payload", () => {
  it("returns null when this row has never been sent to an editor", async () => {
    const body = await (await GET(req(), ctx)).json();
    expect(body.request).toBeNull();
    expect(body.gate.planEligible).toBe(true);
  });

  it("projects the request through the creator-facing state vocabulary", async () => {
    // CANCELLED + a cancel reason is THREE different stories to the person who
    // paid; the wire must carry which one, not the raw column.
    db.editRequest = row({ status: "CANCELLED", cancelReason: "CLAIM_TIMEOUT" });

    const body = await (await GET(req(), ctx)).json();

    expect(body.request.state).toBe("TIMED_OUT_UNCLAIMED");
    expect(body.request.id).toBe("er_1");
  });

  it("the gate is PRO/MAX only — an ineligible plan is told so by the server", async () => {
    mockSession.mockResolvedValue({ userId: CREATOR, plan: "FREE", error: null });

    const body = await (await GET(req(), ctx)).json();

    expect(body.gate.planEligible).toBe(false);
  });

  it("⚠️ Q8 — a LITE creator's credit balance is never READ, not merely hidden", async () => {
    mockSession.mockResolvedValue({ userId: CREATOR, plan: "LITE", error: null });

    const body = await (await GET(req(), ctx)).json();

    expect(balance.read).toBe(0);
    expect(body.gate.creditMetered).toBe(false);
    expect(body.gate.balanceCredits).toBe(0);
  });

  it("a metered creator's balance IS read (the guard above is not vacuous)", async () => {
    await GET(req(), ctx);
    expect(balance.read).toBe(1);
  });
});

describe("the included monthly edits (owner, 2026-10-23)", () => {
  it("a paying MAX creator's gate carries the edits left this month", async () => {
    db.creatorUser = { id: CREATOR, createdAt: new Date("2026-01-05T00:00:00Z"), adminRole: null, stripeSubscriptionId: "sub_live_1", trialEndsAt: null };
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.monthlyEditsRemaining).toBe(5);
    expect(monthlyEdits.calls[0]?.[2]).toBe("MAX");
  });

  it("null (unlimited) passes through as null", async () => {
    db.creatorUser = { id: CREATOR, createdAt: new Date("2026-01-05T00:00:00Z"), adminRole: null, stripeSubscriptionId: "sub_live_1", trialEndsAt: null };
    monthlyEdits.remaining = null;
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.monthlyEditsRemaining).toBeNull();
    expect(body.gate.editingPaused).toBe(false);
  });

  // r1-NEW-1: paused used to fold into null, the same wire value as unlimited.
  it("a 0 limit (PAUSED) is a paused gate that prices nothing, not an unlimited one", async () => {
    db.creatorUser = { id: CREATOR, createdAt: new Date("2026-01-05T00:00:00Z"), adminRole: null, stripeSubscriptionId: "sub_live_1", trialEndsAt: null };
    monthlyEdits.remaining = "PAUSED";
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.monthlyEditsRemaining).toBeNull();
    expect(body.gate.editingPaused).toBe(true);
  });

  it("a LITE creator has no monthly figure and nothing is counted", async () => {
    mockSession.mockResolvedValue({ userId: CREATOR, plan: "LITE", error: null });
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.monthlyEditsRemaining).toBeNull();
    expect(monthlyEdits.calls).toHaveLength(0);
  });

  it("a TRIALING creator is not under the monthly limit (the trial cap applies)", async () => {
    db.creatorUser = { stripeSubscriptionId: null, trialEndsAt: new Date(Date.now() + 3 * 86_400_000) };
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.trialEditsRemaining).toBe(5);
    expect(body.gate.monthlyEditsRemaining).toBeNull();
    expect(monthlyEdits.calls).toHaveLength(0);
  });
});

describe("the session", () => {
  it("hands back the session error untouched when there is no creator", async () => {
    mockSession.mockResolvedValue({
      userId: null,
      plan: null,
      error: new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }),
    });

    const res = await GET(req(), ctx);
    expect(res.status).toBe(401);
  });
});

describe("the free trial's subsidised-edit budget", () => {
  // Owner, 2026-08-08: posting and warm-up are covered by the partnership,
  // "auto-editing is not. I'm going to have to subsidize that." A delivered
  // edit accrues real cash to a human editor, so the trial includes a fixed
  // number of them and the slideout has to be able to SAY so — spec Q6's rule
  // that the block is visible before the creator composes, not after.
  it("a PAYING subscriber's gate carries null — the subsidy does not apply", async () => {
    const body = await (await GET(req(), ctx)).json();
    expect(body.gate.trialEditsRemaining).toBeNull();
  });

  it("a TRIALING creator's gate carries what is left of the five", async () => {
    db.creatorUser = {
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000),
    };
    db.requestCount = 2;

    const body = await (await GET(req(), ctx)).json();

    expect(body.gate.trialEditsRemaining).toBe(3);
  });

  it("reaches ZERO, and never goes negative on an over-quota account", async () => {
    // An account can legitimately sit ABOVE the cap — the constant could be
    // lowered, or rows could predate the cap. A negative "remaining" would be
    // rendered as copy, so it is clamped at the source.
    db.creatorUser = {
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 3 * 86_400_000),
    };
    db.requestCount = 9;

    const body = await (await GET(req(), ctx)).json();

    expect(body.gate.trialEditsRemaining).toBe(0);
  });

  it("⚠️ CANCELLED requests are EXCLUDED from the count — a dead editor pool must not cost the creator", async () => {
    // A cancelled request refunded the credits and accrued NOTHING, so it did
    // not spend any of the subsidy. Asserted on the WHERE actually sent, not on
    // a returned number, because that clause is the entire rule.
    //
    // ⚠️ TWO MORE TERMS SINCE editing-intake-03, and this case grew to pin all
    // three because they are ONE rule: what counts against the five is a
    // request Ripple actually SUBSIDISED (`trialSubsidised`), raised during
    // THIS trial (`createdAt >= trialEndsAt - 7d`), that was not cancelled.
    // Without them, six edits a creator PAID FOR on PRO before a restored
    // trial refused their first trial edit with "you have used all 5".
    const trialEndsAt = new Date(Date.now() + 3 * 86_400_000);
    db.creatorUser = { stripeSubscriptionId: null, trialEndsAt };
    await GET(req(), ctx);

    expect(db.countWhere).toEqual({
      creatorUserId: CREATOR,
      status: { not: "CANCELLED" },
      trialSubsidised: true,
      createdAt: {
        gte: new Date(trialEndsAt.getTime() - TRIAL_DURATION_MS),
      },
    });
  });
});
