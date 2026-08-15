/**
 * REGRESSION — "a creator detaches the account an admin bound to their BOOSTED
 * campaign, and the admin board still reads Live".
 *
 * A BOOSTED campaign posts from an account the OWNER's side sources and an
 * ADMIN binds (lib/connected-account/admin-connect-policy.ts). The creator does
 * not get to re-point it. That invariant was enforced on the campaign-scoped
 * attach route and the three OAuth callbacks — and on NOTHING that runs from
 * the /accounts page, which is where a creator actually manages accounts:
 *
 *   PATCH /api/accounts/<id> {"campaignId":""}  → detached, 200
 *   DELETE /api/accounts/<id>                   → row hard-deleted, 200
 *
 * The empty string is the sharper half: `campaignId` was `z.string().optional()`
 * with no `.min(1)`, so `""` parsed clean, skipped the `if (campaignId)`
 * ownership branch entirely, and then `campaignId || null` wrote NULL. An empty
 * string is not "no campaign supplied" — it is a malformed one, and the money
 * invariant must never be reachable through a hole in a validator.
 *
 * Named after the scenario, not the function: these are the two requests an
 * ordinary unprivileged creator can send today.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockAccountFindFirst = vi.fn();
const mockAccountUpdate = vi.fn();
const mockAccountFindMany = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockCampaignFindUnique = vi.fn();
/** The shared guard reads every campaign the write touches in one findMany. */
const mockCampaignFindMany = vi.fn();
const mockTransaction = vi.fn();
const mockBrandMembershipFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findFirst: (...a: unknown[]) => mockAccountFindFirst(...a),
      update: (...a: unknown[]) => mockAccountUpdate(...a),
      findMany: (...a: unknown[]) => mockAccountFindMany(...a),
    },
    campaign: {
      findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a),
      findUnique: (...a: unknown[]) => mockCampaignFindUnique(...a),
      findMany: (...a: unknown[]) => mockCampaignFindMany(...a),
    },
    brandMembership: {
      findMany: (...a: unknown[]) => mockBrandMembershipFindMany(...a),
    },
    $transaction: (...a: unknown[]) => mockTransaction(...a),
  },
}));

vi.mock("@/lib/brand-inspiration", () => ({
  removeCreatorFromBrandInspiration: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/posts/recompute-status", () => ({
  recomputeScheduledPostStatusAfterRecovery: vi.fn().mockResolvedValue(null),
  emitRecomputedPostStatus: vi.fn(),
}));

import { PATCH, DELETE } from "@/app/api/accounts/[id]/route";

/** The account an admin bound to the creator's boosted campaign. */
const BOOSTED_ACCOUNT = {
  id: "acc_1",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "creator",
  provider: "POST_FOR_ME",
  providerAccountId: "sa_1",
  campaignId: "camp_boosted",
};

/** The campaign row as `CAMPAIGN_CONNECT_MODE_SELECT` reads it. */
const BOOSTED_CAMPAIGN = {
  id: "camp_boosted",
  userId: "u1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
};

const NORMAL_CAMPAIGN = {
  id: "camp_normal",
  userId: "u1",
  fulfilment: "NORMAL",
  archivedAt: null,
  masterCampaignId: null,
};

/** The campaign table these tests run against, keyed by id. */
const CAMPAIGNS: Record<string, typeof BOOSTED_CAMPAIGN> = {
  camp_boosted: BOOSTED_CAMPAIGN,
  camp_normal: NORMAL_CAMPAIGN,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockAccountFindFirst.mockResolvedValue(BOOSTED_ACCOUNT);
  // The shared guard's read: resolve whatever ids it was handed.
  mockCampaignFindMany.mockImplementation(
    async (args: { where?: { id?: { in?: string[] } } }) =>
      (args?.where?.id?.in ?? [])
        .map((id) => CAMPAIGNS[id])
        .filter((row) => row !== undefined),
  );
  mockAccountUpdate.mockResolvedValue({
    id: "acc_1",
    username: "creator",
    campaignId: null,
    campaign: null,
  });
  mockAccountFindMany.mockResolvedValue([]);
  mockBrandMembershipFindMany.mockResolvedValue([]);
  // Every campaign lookup in these tests resolves the BOOSTED row unless a
  // test overrides it — the account under test is bound to a boosted campaign.
  mockCampaignFindFirst.mockResolvedValue(BOOSTED_CAMPAIGN);
  mockCampaignFindUnique.mockResolvedValue(BOOSTED_CAMPAIGN);
  mockTransaction.mockImplementation(async (fn: unknown) => {
    if (typeof fn !== "function") return [];
    return (fn as (tx: unknown) => unknown)({
      unifiedVideoLink: { findMany: async () => [] },
      postTarget: { findMany: async () => [], count: async () => 0 },
      connectedAccount: { delete: async () => BOOSTED_ACCOUNT },
      unifiedVideo: { delete: async () => ({}) },
      scheduledPost: { delete: async () => ({}) },
    });
  });
});

function patch(body: unknown) {
  const req = new NextRequest("http://localhost/api/accounts/acc_1", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
  return PATCH(req, { params: Promise.resolve({ id: "acc_1" }) });
}

function del() {
  const req = new NextRequest("http://localhost/api/accounts/acc_1", {
    method: "DELETE",
  });
  return DELETE(req, { params: Promise.resolve({ id: "acc_1" }) });
}

describe("a creator cannot detach an admin-bound boosted account", () => {
  it('rejects an empty-string campaignId instead of treating it as "detach"', async () => {
    const res = await patch({ campaignId: "" });

    expect(res.status).toBe(400);
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("refuses PATCH campaignId:null on an account bound to a BOOSTED campaign", async () => {
    const res = await patch({ campaignId: null });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ reason: "ADMIN_CONTROLLED" });
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("refuses PATCH that MOVES an admin-bound account onto another campaign", async () => {
    // The target is NORMAL — the account's CURRENT campaign is the boosted one,
    // which is exactly the case a target-only check waves through.
    mockCampaignFindFirst.mockImplementation(
      async (args: { where?: { id?: string } }) =>
        args?.where?.id === "camp_normal" ? NORMAL_CAMPAIGN : BOOSTED_CAMPAIGN,
    );
    mockCampaignFindUnique.mockImplementation(
      async (args: { where?: { id?: string } }) =>
        args?.where?.id === "camp_normal" ? NORMAL_CAMPAIGN : BOOSTED_CAMPAIGN,
    );

    const res = await patch({ campaignId: "camp_normal" });

    expect(res.status).toBe(403);
    expect(mockAccountUpdate).not.toHaveBeenCalled();
  });

  it("refuses DELETE of an account bound to a BOOSTED campaign", async () => {
    const res = await del();

    expect(res.status).toBe(403);
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("still lets a creator manage an account on a NORMAL campaign", async () => {
    mockAccountFindFirst.mockResolvedValue({
      ...BOOSTED_ACCOUNT,
      campaignId: "camp_normal",
    });
    mockCampaignFindFirst.mockResolvedValue(NORMAL_CAMPAIGN);
    mockCampaignFindUnique.mockResolvedValue(NORMAL_CAMPAIGN);

    const res = await patch({ campaignId: null });

    expect(res.status).toBe(200);
    expect(mockAccountUpdate).toHaveBeenCalled();
  });
});
