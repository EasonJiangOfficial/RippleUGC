import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockConnectedAccountFindFirst = vi.fn();
const mockConnectedAccountUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: (...args: unknown[]) => mockConnectedAccountFindFirst(...args),
      update: (...args: unknown[]) => mockConnectedAccountUpdate(...args),
    },
    user: {
      findUnique: (...args: unknown[]) => mockUserFindUnique(...args),
    },
  },
}));

const mockCountWarmupSessionsCreatedToday = vi.fn();
const mockCanCreateWarmupSession = vi.fn();
vi.mock("@/lib/plan", () => ({
  PLAN_LIMITS: {
    FREE: { warmupsPerDay: 0 },
    PRO: { warmupsPerDay: 10 },
    MAX: { warmupsPerDay: 25 },
    ADMIN: { warmupsPerDay: Infinity },
  },
  countWarmupSessionsCreatedToday: (...args: unknown[]) =>
    mockCountWarmupSessionsCreatedToday(...args),
  canCreateWarmupSession: (...args: unknown[]) =>
    mockCanCreateWarmupSession(...args),
}));

import { PATCH } from "@/app/api/accounts/[id]/auto-warmup/route";

function req(autoWarmup: boolean): NextRequest {
  return new NextRequest("http://localhost/api/accounts/ca_1/auto-warmup", {
    method: "PATCH",
    body: JSON.stringify({ autoWarmup }),
  });
}

const params = { params: Promise.resolve({ id: "ca_1" }) };

describe("PATCH /api/accounts/[id]/auto-warmup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
    mockConnectedAccountFindFirst.mockResolvedValue({
      id: "ca_1",
      browserCookies: "{}",
    });
    mockConnectedAccountUpdate.mockResolvedValue({});
    mockUserFindUnique.mockResolvedValue({ plan: "PRO", trialEndsAt: null });
    mockCountWarmupSessionsCreatedToday.mockResolvedValue(0);
    mockCanCreateWarmupSession.mockResolvedValue({ allowed: true });
  });

  it("refuses to ENABLE auto warmup while the feature is shelved (flag off)", async () => {
    // WARMUP_FEATURE_ENABLED defaults to false (env unset), so the route
    // short-circuits any enable request with a 403 before touching the DB or
    // the daily-cap checks. The feature is disabled end-to-end.
    const res = await PATCH(req(true), params);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.error).toContain("temporarily unavailable");
    expect(mockCountWarmupSessionsCreatedToday).not.toHaveBeenCalled();
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("still allows DISABLING auto warmup so a previously-enabled account can be cleared", async () => {
    const res = await PATCH(req(false), params);

    expect(res.status).toBe(200);
    expect(mockConnectedAccountUpdate).toHaveBeenCalledWith({
      where: { id: "ca_1" },
      data: { autoWarmup: false },
    });
  });
});
