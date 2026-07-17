/**
 * Tests for /api/user/profile — the emailOnCreatorAlerts preference (the org
 * account's toggle for the nightly creator-alert digest, PR pattern of the
 * emailOnPost* prefs).
 *
 * Pins:
 *  - PATCH persists ONLY the provided field (a pref-only PATCH never touches
 *    name or the other prefs) and is self-scoped via requireSession's userId.
 *  - PATCH echoes the new value; GET selects the pref.
 *  - 401 propagation and empty-body 400 stay intact.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    user: { update: vi.fn(), findUnique: vi.fn() },
    // GET now resolves a self-only marketplaceAbout via getMarketplaceAbout,
    // which reads prisma.portfolio.findMany — supply the dependency.
    portfolio: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { GET, PATCH } from "@/app/api/user/profile/route";
import { NextRequest } from "next/server";

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/user/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "user-1", error: null });
  mocks.prisma.user.update.mockResolvedValue({
    id: "user-1",
    name: "Org",
    email: "org@acme.com",
    plan: "PRO",
    emailOnPostSuccess: true,
    emailOnPostFailure: true,
    emailOnPostReminder: true,
    emailOnCreatorAlerts: false,
  });
  mocks.prisma.portfolio.findMany.mockResolvedValue([]);
});

describe("PATCH /api/user/profile — emailOnCreatorAlerts", () => {
  it("persists ONLY the provided pref, scoped to the session user", async () => {
    const res = await PATCH(patchReq({ emailOnCreatorAlerts: false }));
    expect(res.status).toBe(200);

    expect(mocks.prisma.user.update).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.user.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: "user-1" });
    // Partial update — nothing but the flipped pref may be written.
    expect(arg.data).toEqual({ emailOnCreatorAlerts: false });
    expect(arg.select.emailOnCreatorAlerts).toBe(true);

    const body = await res.json();
    expect(body.emailOnCreatorAlerts).toBe(false);
  });

  it("401s when unauthenticated", async () => {
    mocks.requireSession.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await PATCH(patchReq({ emailOnCreatorAlerts: true }));
    expect(res.status).toBe(401);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("still 400s an empty body", async () => {
    const res = await PATCH(patchReq({}));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a non-boolean value", async () => {
    const res = await PATCH(patchReq({ emailOnCreatorAlerts: "yes" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/user/profile — emailOnCreatorAlerts", () => {
  it("selects and returns the pref", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      name: "Org",
      email: "org@acme.com",
      image: null,
      plan: "PRO",
      role: "BRAND",
      onboardingCompleted: true,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: false,
      _count: { connectedAccounts: 0, scheduledPosts: 0, campaigns: 0 },
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const select = mocks.prisma.user.findUnique.mock.calls[0][0].select;
    expect(select.emailOnCreatorAlerts).toBe(true);
    expect((await res.json()).emailOnCreatorAlerts).toBe(false);
  });
});
