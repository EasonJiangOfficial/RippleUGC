/** /api/user/profile and the YouTube direct-reconnect banner's own dismissal column. */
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
});

describe("youtubeDirectBannerDismissed", () => {
  it("PATCH writes that column and nothing else", async () => {
    mockPrisma.user.update.mockResolvedValue({ id: "creator-1", youtubeDirectBannerDismissed: true });
    const res = await patch({ youtubeDirectBannerDismissed: true });
    expect(res.status).toBe(200);
    const arg = mockPrisma.user.update.mock.calls[0][0];
    expect(arg.data).toEqual({ youtubeDirectBannerDismissed: true });
    expect(arg.select.youtubeDirectBannerDismissed).toBe(true);
  });

  it("PATCH rejects a non-boolean", async () => {
    expect((await patch({ youtubeDirectBannerDismissed: "yes" })).status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("GET selects the column and returns it", async () => {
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
      youtubeDirectBannerDismissed: true,
      discordUserId: null,
      _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    });
    const res = await GET();
    expect(mockPrisma.user.findUnique.mock.calls[0][0].select.youtubeDirectBannerDismissed).toBe(true);
    expect(((await res.json()) as Record<string, unknown>).youtubeDirectBannerDismissed).toBe(true);
  });
});
