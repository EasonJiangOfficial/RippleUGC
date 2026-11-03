/**
 * DELETE /api/accounts/[id] on a tracking-only account (provider PUBLIC_HANDLE,
 * added by username) is a SOFT disconnect: no cascade wipe of its tracked
 * posts, no Post for Me call. A login account keeps the hard delete.
 *
 * PATCH rebinds a tracking-only account's deal like a login account's, except
 * onto a brand-sponsored deal: an unverified username never reaches brand pay.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  disconnect: vi.fn(),
  removeInspiration: vi.fn(),
  tx: {
    unifiedVideoLink: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    unifiedVideo: { delete: vi.fn(async () => ({})) },
    connectedAccount: {
      delete: vi.fn(async () => ({})),
      findFirst: vi.fn(),
      updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
      findUnique: vi.fn(),
    },
    campaign: { findMany: vi.fn(async () => []) },
    postTarget: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    scheduledPost: { delete: vi.fn(async () => ({})) },
  },
  update: vi.fn(),
  campaignFindFirst: vi.fn(),
  campaignFindMany: vi.fn(async () => []),
}));

vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: "student", error: null }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: (...a: unknown[]) => mocks.findFirst(...a),
      update: (...a: unknown[]) => mocks.update(...a),
    },
    campaign: {
      findFirst: (...a: unknown[]) => mocks.campaignFindFirst(...a),
      findMany: (...a: unknown[]) => mocks.campaignFindMany(...(a as [])),
    },
    brandMembership: { findMany: vi.fn(async () => [{ brandId: "brand-1" }]) },
    $transaction: async (fn: (t: typeof mocks.tx) => unknown) => fn(mocks.tx),
  },
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  disconnectSocialAccount: (...a: unknown[]) => mocks.disconnect(...a),
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: vi.fn() }));
vi.mock("@/lib/brand-inspiration", () => ({
  removeCreatorFromBrandInspiration: (...a: unknown[]) => mocks.removeInspiration(...a),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));

import { DELETE, PATCH } from "@/app/api/accounts/[id]/route";

const params = { params: Promise.resolve({ id: "acc-handle" }) };

const handleAccount = {
  id: "acc-handle",
  userId: "student",
  platform: "INSTAGRAM",
  username: "maya.posts",
  provider: PUBLIC_HANDLE_PROVIDER,
  providerAccountId: null,
  campaignId: "deal-1",
  accessToken: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.removeInspiration.mockResolvedValue(undefined);
  mocks.tx.connectedAccount.findFirst.mockResolvedValue({ id: "acc-handle", campaignId: "deal-1" });
  mocks.tx.connectedAccount.updateMany.mockResolvedValue({ count: 1 });
});

describe("DELETE a tracking-only account", () => {
  it("soft-disconnects it: no hard delete, no cascade, no Post for Me call", async () => {
    mocks.findFirst.mockResolvedValue(handleAccount);
    const res = await DELETE(
      new NextRequest("http://localhost/api/accounts/acc-handle", { method: "DELETE" }),
      params,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, pfmDisconnect: { attempted: false } });

    expect(mocks.tx.connectedAccount.delete).not.toHaveBeenCalled();
    expect(mocks.tx.unifiedVideoLink.findMany).not.toHaveBeenCalled();
    expect(mocks.disconnect).not.toHaveBeenCalled();

    const { where, data } = mocks.tx.connectedAccount.updateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    // Scoped to this user's own live PUBLIC_HANDLE row only.
    expect(where).toMatchObject({
      id: "acc-handle",
      userId: "student",
      provider: PUBLIC_HANDLE_PROVIDER,
      disconnectedAt: null,
    });
    expect(data).toMatchObject({ campaignId: null });
    expect(data.disconnectedAt).toBeInstanceOf(Date);
  });

  it("still strips it from brand inspiration", async () => {
    mocks.findFirst.mockResolvedValue(handleAccount);
    await DELETE(new NextRequest("http://localhost/api/accounts/acc-handle", { method: "DELETE" }), params);
    await vi.waitFor(() =>
      expect(mocks.removeInspiration).toHaveBeenCalledWith("brand-1", "student", {
        platform: "INSTAGRAM",
        username: "maya.posts",
      }),
    );
  });

  it("a login account keeps the hard delete", async () => {
    mocks.findFirst.mockResolvedValue({
      ...handleAccount,
      provider: "META_DIRECT",
      campaignId: null,
    });
    const res = await DELETE(
      new NextRequest("http://localhost/api/accounts/acc-handle", { method: "DELETE" }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.tx.connectedAccount.delete).toHaveBeenCalledWith({ where: { id: "acc-handle" } });
    expect(mocks.tx.connectedAccount.updateMany).not.toHaveBeenCalled();
  });
});

describe("PATCH a tracking-only account's UGC deal", () => {
  it("rebinds it like a login account", async () => {
    mocks.findFirst.mockResolvedValue({ ...handleAccount, campaignId: null });
    mocks.campaignFindFirst.mockResolvedValue({ id: "deal-2", userId: "student", brandId: null, brand: null });
    mocks.update.mockResolvedValue({ id: "acc-handle", username: "maya.posts", campaignId: "deal-2", campaign: null });

    const res = await PATCH(
      new NextRequest("http://localhost/api/accounts/acc-handle", {
        method: "PATCH",
        body: JSON.stringify({ campaignId: "deal-2" }),
      }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc-handle" }, data: { campaignId: "deal-2" } }),
    );
  });

  const patchTo = (campaignId: string) =>
    PATCH(
      new NextRequest("http://localhost/api/accounts/acc-handle", {
        method: "PATCH",
        body: JSON.stringify({ campaignId }),
      }),
      params,
    );

  it("refuses a brand-sponsored deal with 403 and writes nothing", async () => {
    mocks.findFirst.mockResolvedValue({ ...handleAccount, campaignId: null });
    mocks.campaignFindFirst.mockResolvedValue({
      id: "brand-deal",
      userId: "student",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
    });
    const res = await patchTo("brand-deal");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/brand-sponsored/);
    expect(mocks.update).not.toHaveBeenCalled();
    // The deal read loads the brand's orgType the refusal needs.
    expect(mocks.campaignFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ include: { brand: { select: { orgType: true } } } }),
    );
  });

  it("fails closed when the brand's orgType did not load", async () => {
    mocks.findFirst.mockResolvedValue({ ...handleAccount, campaignId: null });
    mocks.campaignFindFirst.mockResolvedValue({ id: "brand-deal", userId: "student", brandId: "brand-1", brand: null });
    expect((await patchTo("brand-deal")).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("allows a community replica (brand org of type COMMUNITY)", async () => {
    mocks.findFirst.mockResolvedValue({ ...handleAccount, campaignId: null });
    mocks.campaignFindFirst.mockResolvedValue({
      id: "community-deal",
      userId: "student",
      brandId: "community-1",
      brand: { orgType: "COMMUNITY" },
    });
    mocks.update.mockResolvedValue({ id: "acc-handle", username: "maya.posts", campaignId: "community-deal", campaign: null });
    expect((await patchTo("community-deal")).status).toBe(200);
  });

  it("a login account may still go on a brand-sponsored deal", async () => {
    mocks.findFirst.mockResolvedValue({ ...handleAccount, provider: "META_DIRECT", accessToken: "enc", campaignId: null });
    mocks.campaignFindFirst.mockResolvedValue({
      id: "brand-deal",
      userId: "student",
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
    });
    mocks.update.mockResolvedValue({ id: "acc-handle", username: "maya.posts", campaignId: "brand-deal", campaign: null });
    expect((await patchTo("brand-deal")).status).toBe(200);
  });

  it("detaches it with null", async () => {
    mocks.findFirst.mockResolvedValue(handleAccount);
    mocks.update.mockResolvedValue({ id: "acc-handle", username: "maya.posts", campaignId: null, campaign: null });
    const res = await PATCH(
      new NextRequest("http://localhost/api/accounts/acc-handle", {
        method: "PATCH",
        body: JSON.stringify({ campaignId: null }),
      }),
      params,
    );
    expect(res.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { campaignId: null } }),
    );
  });
});
