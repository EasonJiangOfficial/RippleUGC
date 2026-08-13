/**
 * Account move/detach routes must SURFACE inspiration-reconcile failures.
 *
 * reconcileBrandInspiration / reconcileGroupInspiration swallow their own
 * errors (lifecycle callers must stay resilient) and report `ok` instead. A
 * failed cleanup means stale "Same-Campaign Creators" rows remain until the
 * daily reconcile — the routes must say so via a non-fatal `warnings` field
 * rather than reporting a silent success. The move/detach itself succeeded,
 * so the response stays 200 either way.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  reconcileBrandInspiration: vi.fn(),
  reconcileGroupInspiration: vi.fn(),
  syncBrandInspirationForCreator: vi.fn(),
  syncGroupInspirationForCreator: vi.fn(),
  triggerMatch: vi.fn(),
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
  triggerMatchIfCampaignCrossPlatform: (...a: unknown[]) => mocks.triggerMatch(...a),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: (...a: unknown[]) => mocks.reconcileBrandInspiration(...a),
  reconcileGroupInspiration: (...a: unknown[]) => mocks.reconcileGroupInspiration(...a),
  syncBrandInspirationForCreator: (...a: unknown[]) =>
    mocks.syncBrandInspirationForCreator(...a),
  syncGroupInspirationForCreator: (...a: unknown[]) =>
    mocks.syncGroupInspirationForCreator(...a),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";
import { DELETE } from "@/app/api/campaigns/[id]/accounts/[accountId]/route";

function movePost() {
  const req = new NextRequest("http://test/api/campaigns/camp-new/accounts", {
    method: "POST",
    body: JSON.stringify({ accountId: "acct-1" }),
  });
  return POST(req, { params: Promise.resolve({ id: "camp-new" }) });
}

function detachDelete() {
  const req = new NextRequest(
    "http://test/api/campaigns/camp-1/accounts/acct-1",
    { method: "DELETE" },
  );
  return DELETE(req, {
    params: Promise.resolve({ id: "camp-1", accountId: "acct-1" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.reconcileBrandInspiration.mockResolvedValue({ added: 0, removed: 1, ok: true });
  mocks.reconcileGroupInspiration.mockResolvedValue({
    syncsRun: 1,
    sourcesAdded: 0,
    sourcesRemoved: 1,
    ok: true,
  });
  mocks.syncBrandInspirationForCreator.mockResolvedValue(undefined);
  mocks.syncGroupInspirationForCreator.mockResolvedValue(undefined);
  mocks.triggerMatch.mockResolvedValue(undefined);
});

describe("POST /api/campaigns/[id]/accounts (move between campaigns)", () => {
  function seedMove(previousCampaign: { brandId: string | null; masterCampaignId: string | null }) {
    // New campaign the account is being attached to.
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: "camp-new",
      userId: "u1",
      brandId: null,
      masterCampaignId: null,
    });
    // 1st findFirst: the account (currently attached to camp-old);
    // 2nd findFirst: the same-platform-conflict check (none).
    mocks.prisma.connectedAccount.findFirst
      .mockResolvedValueOnce({
        id: "acct-1",
        userId: "u1",
        platform: "INSTAGRAM",
        username: "a_ig",
        campaignId: "camp-old",
      })
      .mockResolvedValueOnce(null);
    mocks.prisma.connectedAccount.update.mockResolvedValue({
      id: "acct-1",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: "camp-new",
    });
    // The OLD campaign's org lookup.
    mocks.prisma.campaign.findUnique.mockResolvedValue(previousCampaign);
  }

  it("returns 200 with a populated warnings field when the old-brand reconcile fails", async () => {
    seedMove({ brandId: "brand-old", masterCampaignId: null });
    mocks.reconcileBrandInspiration.mockResolvedValue({ added: 0, removed: 0, ok: false });

    const res = await movePost();
    const json = await res.json();

    expect(res.status).toBe(200); // the move itself succeeded
    expect(json.id).toBe("acct-1");
    expect(json.campaignId).toBe("camp-new");
    expect(json.warnings).toHaveLength(1);
    expect(json.warnings[0]).toContain("Stale Same-Campaign Creators");
    expect(mocks.reconcileBrandInspiration).toHaveBeenCalledWith("brand-old");
  });

  it("returns 200 with warnings when the old GROUP reconcile fails", async () => {
    seedMove({ brandId: null, masterCampaignId: "master-old" });
    mocks.reconcileGroupInspiration.mockResolvedValue({
      syncsRun: 0,
      sourcesAdded: 0,
      sourcesRemoved: 0,
      ok: false,
    });

    const res = await movePost();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.warnings).toHaveLength(1);
    expect(mocks.reconcileGroupInspiration).toHaveBeenCalledWith("master-old");
  });

  it("omits warnings entirely when the reconcile succeeds", async () => {
    seedMove({ brandId: "brand-old", masterCampaignId: null });

    const res = await movePost();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.id).toBe("acct-1");
    expect(json).not.toHaveProperty("warnings");
  });

  it("does not reconcile at all when the account was not previously attached", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: "camp-new",
      userId: "u1",
      brandId: null,
      masterCampaignId: null,
    });
    mocks.prisma.connectedAccount.findFirst
      .mockResolvedValueOnce({
        id: "acct-1",
        userId: "u1",
        platform: "INSTAGRAM",
        username: "a_ig",
        campaignId: null, // fresh attach, not a move
      })
      .mockResolvedValueOnce(null);
    mocks.prisma.connectedAccount.update.mockResolvedValue({
      id: "acct-1",
      platform: "INSTAGRAM",
      username: "a_ig",
      campaignId: "camp-new",
    });

    const res = await movePost();

    expect(res.status).toBe(200);
    expect(mocks.reconcileBrandInspiration).not.toHaveBeenCalled();
    expect(mocks.reconcileGroupInspiration).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/campaigns/[id]/accounts/[accountId] (detach)", () => {
  function seedDetach(campaign: { brandId: string | null; masterCampaignId: string | null }) {
    mocks.prisma.connectedAccount.findFirst.mockResolvedValueOnce({
      id: "acct-1",
      userId: "u1",
      campaignId: "camp-1",
    });
    mocks.prisma.connectedAccount.update.mockResolvedValue({
      id: "acct-1",
      campaignId: null,
    });
    mocks.prisma.campaign.findUnique.mockResolvedValue(campaign);
  }

  it("returns success with warnings when the reconcile fails", async () => {
    seedDetach({ brandId: "brand-1", masterCampaignId: null });
    mocks.reconcileBrandInspiration.mockResolvedValue({ added: 0, removed: 0, ok: false });

    const res = await detachDelete();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.warnings).toHaveLength(1);
    expect(json.warnings[0]).toContain("Stale Same-Campaign Creators");
    expect(mocks.reconcileBrandInspiration).toHaveBeenCalledWith("brand-1");
  });

  it("returns plain success (no warnings key) when the reconcile succeeds", async () => {
    seedDetach({ brandId: "brand-1", masterCampaignId: null });

    const res = await detachDelete();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toEqual({ success: true });
  });
});
