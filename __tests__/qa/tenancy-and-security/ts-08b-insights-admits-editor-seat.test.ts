/**
 * tenancy-and-security-08b — BEHAVIOURAL twin of ts-08 for the one route this
 * lane owns.
 *
 * ts-08 is a source-shape guard ("the exempted routes must not carry a
 * plan-only gate"). This drives the handler and pins the audience the fix
 * defines: PRO/MAX **or** an EDITOR/HEAD_EDITOR seat.
 *
 *   · a LITE creator with NO seat  → 403 (the 2026-09-03 hole stays closed)
 *   · a LITE account WITH a seat   → 200 (middleware.ts:325-339's exemption
 *                                        actually opens the route it exempts)
 *   · PRO with no seat             → 200, and the seat lookup is never made
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockFindUser = vi.hoisted(() => vi.fn());
const mockHoldsSeat = vi.hoisted(() => vi.fn());
const mockSession = vi.hoisted(() => vi.fn());
const mockInsights = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockFindUser(...a) } },
}));
vi.mock("@/lib/session", () => ({ requireSession: () => mockSession() }));
vi.mock("@/lib/editor/auth", () => ({
  userHoldsEditorSeat: (...a: unknown[]) => mockHoldsSeat(...a),
}));
vi.mock("@/lib/inspiration/video-insights", () => ({
  getVideoInsights: (...a: unknown[]) => mockInsights(...a),
}));

const route = await import("@/app/api/inspiration/video/[id]/insights/route");

function planRow(plan: string) {
  return {
    plan,
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    scheduledPosts: [],
  };
}

async function get() {
  return route.GET(
    new NextRequest(
      new Request(
        "https://app.test/api/inspiration/video/v1/insights?source=TREND_VIDEO",
      ),
    ),
    { params: Promise.resolve({ id: "v1" }) },
  );
}

describe("tenancy-and-security-08b: the insights audience is plan OR editor seat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSession.mockResolvedValue({ userId: "u1", error: null });
    mockInsights.mockResolvedValue({ views: 1 });
  });

  it("CONTROL: a LITE creator with no seat is still refused", async () => {
    mockFindUser.mockResolvedValue(planRow("LITE"));
    mockHoldsSeat.mockResolvedValue(false);
    expect((await get()).status).toBe(403);
  });

  it("a LITE account holding an editor seat is admitted", async () => {
    mockFindUser.mockResolvedValue(planRow("LITE"));
    mockHoldsSeat.mockResolvedValue(true);
    expect((await get()).status).toBe(200);
  });

  it("PRO is admitted without ever asking about a seat", async () => {
    mockFindUser.mockResolvedValue(planRow("PRO"));
    mockHoldsSeat.mockResolvedValue(false);
    expect((await get()).status).toBe(200);
    expect(mockHoldsSeat).not.toHaveBeenCalled();
  });

  it("a seat lookup that fails closed keeps a LITE creator out", async () => {
    mockFindUser.mockResolvedValue(planRow("LITE"));
    mockHoldsSeat.mockResolvedValue(false); // userHoldsEditorSeat catches → false
    expect((await get()).status).toBe(403);
  });
});
