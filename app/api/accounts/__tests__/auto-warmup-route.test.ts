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

  it("blocks enabling auto warmup when the user is already at the daily session cap", async () => {
    mockCountWarmupSessionsCreatedToday.mockResolvedValue(10);

    const res = await PATCH(req(true), params);
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error).toContain("Daily auto warmup limit reached (10/10)");
    expect(mockConnectedAccountUpdate).not.toHaveBeenCalled();
  });

  it("enables auto warmup when the daily session count is below the plan cap", async () => {
    const res = await PATCH(req(true), params);

    expect(res.status).toBe(200);
    expect(mockCountWarmupSessionsCreatedToday).toHaveBeenCalledWith("u1");
    expect(mockConnectedAccountUpdate).toHaveBeenCalledWith({
      where: { id: "ca_1" },
      data: { autoWarmup: true },
    });
  });
});
