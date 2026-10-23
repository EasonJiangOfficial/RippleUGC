/**
 * PATCH /api/accounts/[id] — the 409 that guards a campaign's platform slot.
 *
 * The sentence this route returned was "This campaign already has a instagram
 * account (@old). Remove it first." Two things were wrong with it and only one
 * was cosmetic: it printed a raw lowercased DB enum behind a broken article,
 * and "Remove it first" named a control the UI did not render — the accounts
 * card showed Reconnect INSTEAD OF Disconnect for any flagged row, and under
 * the Post for Me cutover every stored row is flagged. A creator who renamed
 * their handle got this 409 with no way to satisfy it.
 *
 * lib/accounts/__tests__/campaign-slot-conflict.test.ts pins the sentence.
 * THIS pins that the route actually returns it — the route is the only reason
 * the helper exists, and a route that reverted to its own inline copy would
 * leave that unit test green while the creator still read the old copy.
 *
 * SIM-VS-LIVE: Prisma is mocked. The uniqueness rule itself (one account per
 * platform per campaign) is a query, not a DB constraint, so what is proven
 * here is the response — status, message, and that no write happened.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  prisma: {
    connectedAccount: { findFirst: vi.fn(), update: vi.fn() },
    campaign: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-inspiration", () => ({
  removeCreatorFromBrandInspiration: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: vi.fn(),
  emitRecomputedPostStatus: vi.fn(),
}));

import { PATCH } from "@/app/api/accounts/[id]/route";

const USER = "user-1";
const ACCOUNT = "acct-new";
const CAMPAIGN = "camp-1";

async function patch(body: Record<string, unknown> = { campaignId: CAMPAIGN }) {
  const res = await PATCH(
    new NextRequest("http://localhost/api/accounts/acct-new", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: ACCOUNT }) },
  );
  return { res, body: (await res.json()) as { error?: string } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER, error: null });
  mocks.prisma.connectedAccount.findFirst
    // the account being assigned
    .mockResolvedValueOnce({
      id: ACCOUNT,
      userId: USER,
      platform: "INSTAGRAM",
      username: "new",
      provider: "PARTNER",
    })
    // the occupant of the slot
    .mockResolvedValueOnce({ username: "old" });
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN,
    userId: USER,
  });
  mocks.prisma.connectedAccount.update.mockResolvedValue({
    id: ACCOUNT,
    username: "new",
    campaignId: CAMPAIGN,
  });
});

describe("the slot is already taken", () => {
  it("409s with copy that names a control the creator actually has", async () => {
    const { res, body } = await patch();
    expect(res.status).toBe(409);
    expect(body.error).toBe(
      "This UGC deal already has Instagram connected (@old). Disconnect that account first, then try again.",
    );
  });

  it("never prints the raw platform enum or the unfollowable old copy", async () => {
    const { body } = await patch();
    expect(body.error).not.toContain("instagram");
    expect(body.error).not.toContain("INSTAGRAM");
    expect(body.error).not.toContain("Remove it first");
  });

  it("does not write the assignment through", async () => {
    await patch();
    expect(mocks.prisma.connectedAccount.update).not.toHaveBeenCalled();
  });

  it("ignores soft-disconnected rows when deciding the slot is taken", async () => {
    await patch();
    const where = mocks.prisma.connectedAccount.findFirst.mock.calls[1][0].where;
    // A disconnected row must not hold a slot hostage — that is exactly the
    // trap Disconnect is now rendered to let the creator escape.
    expect(where.disconnectedAt).toBeNull();
    expect(where.id).toEqual({ not: ACCOUNT });
  });
});

describe("the slot is free", () => {
  it("assigns without a 409", async () => {
    mocks.prisma.connectedAccount.findFirst.mockReset();
    mocks.prisma.connectedAccount.findFirst
      .mockResolvedValueOnce({
        id: ACCOUNT,
        userId: USER,
        platform: "INSTAGRAM",
        username: "new",
        provider: "PARTNER",
      })
      .mockResolvedValueOnce(null);
    const { res } = await patch();
    expect(res.status).toBe(200);
    expect(mocks.prisma.connectedAccount.update).toHaveBeenCalled();
  });
});

describe("tenancy", () => {
  it("404s on another user's campaign rather than reporting its occupant", async () => {
    // findFirst is scoped `{ id, userId }`, so a foreign campaign misses.
    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    const { res, body } = await patch();
    expect(res.status).toBe(404);
    expect(body.error).toBe("UGC Deal not found");
    // The occupant's handle is a different tenant's data. It must not leak.
    expect(JSON.stringify(body)).not.toContain("old");
  });

  it("404s on an account this session does not own", async () => {
    mocks.prisma.connectedAccount.findFirst.mockReset();
    mocks.prisma.connectedAccount.findFirst.mockResolvedValue(null);
    const { res } = await patch();
    expect(res.status).toBe(404);
    const where = mocks.prisma.connectedAccount.findFirst.mock.calls[0][0].where;
    expect(where.userId).toBe(USER);
  });
});

// A creator may keep two handles for the same platform on one deal.
it("attaches a creator OAuth account even when the same platform is occupied", async () => {
  mocks.prisma.connectedAccount.findFirst.mockReset();
  mocks.prisma.connectedAccount.findFirst.mockResolvedValueOnce({ id: ACCOUNT, userId: USER, platform: "INSTAGRAM", provider: "POST_FOR_ME", username: "second", accessToken: "encrypted" }).mockResolvedValueOnce({ username: "first" });
  const { res } = await patch();
  expect(res.status).toBe(200);
  expect(mocks.prisma.connectedAccount.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ACCOUNT }, data: { campaignId: CAMPAIGN } }));
});
