/**
 * POST /api/campaigns/[id]/accounts — the SECOND route that returns the
 * platform-slot 409.
 *
 * This sentence lived twice, as two identical inline template literals, in
 * this route and in PATCH /api/accounts/[id]. Both said "This campaign already
 * has a instagram account (@old). Remove it first." — a raw lowercased DB enum
 * behind a broken article, telling the creator to use a control the accounts
 * card did not render (it showed Reconnect INSTEAD OF Disconnect for any
 * flagged row, which under the Post for Me cutover is every stored row).
 *
 * Two copies is how they drift, and a fix applied to one is how a creator gets
 * different advice depending on which button they pressed. Pinned here as well
 * as on the PATCH route because "one message" is only true while BOTH routes
 * are asserted to speak it.
 *
 * Harness lifted from reconcile-warnings.test.ts in this directory.
 * SIM-VS-LIVE: Prisma is mocked — the response is what is proven, not the
 * uniqueness rule, which is a query rather than a DB constraint.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
    connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: vi.fn().mockResolvedValue({ ok: true }),
  reconcileGroupInspiration: vi.fn().mockResolvedValue({ ok: true }),
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
  syncGroupInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";

const CAMPAIGN = "camp-1";
const ACCOUNT = "acct-new";

async function assign() {
  const res = await POST(
    new NextRequest(`http://test/api/campaigns/${CAMPAIGN}/accounts`, {
      method: "POST",
      body: JSON.stringify({ accountId: ACCOUNT }),
    }),
    { params: Promise.resolve({ id: CAMPAIGN }) },
  );
  return { res, body: (await res.json()) as { error?: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN,
    userId: "u1",
    brandId: null,
    masterCampaignId: null,
  });
  mocks.prisma.connectedAccount.findFirst
    // the account being assigned
    .mockResolvedValueOnce({
      id: ACCOUNT,
      userId: "u1",
      platform: "TIKTOK",
      provider: "PARTNER",
      username: "new",
    })
    // the occupant of the slot
    .mockResolvedValueOnce({ username: "old" });
  mocks.prisma.connectedAccount.update.mockResolvedValue({
    id: ACCOUNT,
    platform: "TIKTOK",
    username: "new",
    campaignId: CAMPAIGN,
  });
});

describe("the slot is already taken", () => {
  it("speaks the SAME sentence the PATCH route does", async () => {
    const { res, body } = await assign();
    expect(res.status).toBe(409);
    expect(body.error).toBe(
      "This UGC deal already has TikTok connected (@old). Disconnect that account first, then try again.",
    );
  });

  it("never prints the raw enum or the unfollowable old copy", async () => {
    const { body } = await assign();
    expect(body.error).not.toContain("a tiktok");
    expect(body.error).not.toContain("TIKTOK");
    expect(body.error).not.toContain("Remove it first");
  });

  it("does not move the account", async () => {
    await assign();
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });
});

describe("the slot is free", () => {
  it("assigns without a 409", async () => {
    mocks.prisma.connectedAccount.findFirst.mockReset();
    mocks.prisma.connectedAccount.findFirst
      .mockResolvedValueOnce({
        id: ACCOUNT,
        userId: "u1",
        platform: "TIKTOK",
        username: "new",
      })
      .mockResolvedValueOnce(null);
    const { res } = await assign();
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalled();
  });
});

describe("tenancy", () => {
  it("404s on someone else's campaign before it can name its occupant", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    const { res, body } = await assign();
    expect(res.status).toBe(404);
    expect(JSON.stringify(body)).not.toContain("old");
  });
});

// A creator may keep two handles for the same platform on one deal.
it("attaches a creator OAuth account even when the same platform is occupied", async () => {
  mocks.prisma.connectedAccount.findFirst.mockReset();
  mocks.prisma.connectedAccount.findFirst.mockResolvedValueOnce({ id: ACCOUNT, userId: "u1", platform: "INSTAGRAM", provider: "POST_FOR_ME", username: "second", accessToken: "encrypted" }).mockResolvedValueOnce({ username: "first" });
  const { res } = await assign();
  expect(res.status).toBe(200);
  expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ACCOUNT }, data: { campaignId: CAMPAIGN } }));
});
