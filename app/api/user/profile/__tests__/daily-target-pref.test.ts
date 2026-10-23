/** /api/user/profile: the daily target reminder switch and the browser time zone. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ requireSession: () => mockRequireSession() }));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PATCH } from "@/app/api/user/profile/route";

const patch = (body: unknown) =>
  PATCH(
    new NextRequest("http://localhost/api/user/profile", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
  mockPrisma.user.update.mockResolvedValue({ id: "creator-1" });
});

describe("emailOnDailyTarget", () => {
  it("PATCH writes the switch and echoes it", async () => {
    expect((await patch({ emailOnDailyTarget: false })).status).toBe(200);
    const arg = mockPrisma.user.update.mock.calls[0][0];
    expect(arg.data).toEqual({ emailOnDailyTarget: false });
    expect(arg.select.emailOnDailyTarget).toBe(true);
  });

  it("PATCH rejects a non-boolean", async () => {
    expect((await patch({ emailOnDailyTarget: "off" })).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });
});

describe("timezone", () => {
  it("PATCH stores a real IANA zone", async () => {
    expect((await patch({ timezone: "America/Chicago" })).status).toBe(200);
    expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({ timezone: "America/Chicago" });
  });

  it("PATCH rejects a zone the runtime does not know", async () => {
    expect((await patch({ timezone: "Mars/Olympus" })).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("under admin 'Log in as' the admin's browser zone is not written onto the creator", async () => {
    mockRequireSession.mockResolvedValue({ userId: "creator-1", actingAsTarget: true, error: null });
    expect((await patch({ timezone: "Asia/Tokyo" })).status).toBe(200);
    expect(mockPrisma.user.update.mock.calls[0][0].data).toEqual({});
  });

  it("GET serves both columns so the app can tell a missing or changed zone", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "creator-1",
      role: "USER",
      adminRole: null,
      plan: "MAX",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: false,
      stripeCustomerId: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      emailOnDailyTarget: true,
      timezone: "America/Chicago",
      discordUserId: null,
      _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    });
    const res = await GET();
    const select = mockPrisma.user.findUnique.mock.calls[0][0].select;
    expect(select.emailOnDailyTarget).toBe(true);
    expect(select.timezone).toBe(true);
    expect(await res.json()).toMatchObject({ emailOnDailyTarget: true, timezone: "America/Chicago" });
  });
});
