/**
 * /api/user/profile and the Discord link-deadline banner.
 *
 * GET serves `discordLinked` as a BOOLEAN and must never ship the snowflake.
 * PATCH accepts the banner's own dismissal column and nothing else rides along.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { update: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, PATCH } from "@/app/api/user/profile/route";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "creator-1",
    name: "C",
    email: "c@example.com",
    image: null,
    role: "USER",
    adminRole: null,
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    stripeCustomerId: null,
    onboardingCompleted: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    discordLinkDeadlineBannerDismissed: false,
    discordUserId: null,
    isCoachingAccount: false,
    isCreatorEnabled: false,
    _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "creator-1", error: null });
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
});

describe("GET serves the link state", () => {
  it("discordLinked is false for an unlinked user", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(row());
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.discordLinked).toBe(false);
    expect(body.discordLinkDeadlineBannerDismissed).toBe(false);
  });

  it("discordLinked is true for a linked user, and the snowflake never ships", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(
      row({ discordUserId: "1234567890123456789" }),
    );
    const body = (await (await GET()).json()) as Record<string, unknown>;
    expect(body.discordLinked).toBe(true);
    expect(JSON.stringify(body)).not.toContain("1234567890123456789");
    expect("discordUserId" in body).toBe(false);
  });
});

describe("PATCH takes the dismissal column", () => {
  it("writes discordLinkDeadlineBannerDismissed and nothing else", async () => {
    mockPrisma.user.update.mockResolvedValue(
      row({ discordLinkDeadlineBannerDismissed: true }),
    );
    const res = await PATCH(
      new NextRequest("http://localhost/api/user/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ discordLinkDeadlineBannerDismissed: true }),
      }),
    );
    expect(res.status).toBe(200);
    const arg = mockPrisma.user.update.mock.calls[0][0];
    expect(arg.data).toEqual({ discordLinkDeadlineBannerDismissed: true });
    expect(arg.select.discordLinkDeadlineBannerDismissed).toBe(true);
  });
});
