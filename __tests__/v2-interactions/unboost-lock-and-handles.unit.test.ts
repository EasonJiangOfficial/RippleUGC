/**
 * Un-boost lock, second request no-op, admin partner handles stay.
 *
 * A frozen boosted post blocks DELETE. A second un-boost after NORMAL is
 * alreadyNormal and writes nothing. `detachPartnerAccountsFromCampaign` still
 * refuses to strip token-less admin handles from a campaign that is NOT
 * leaving BOOSTED — that is the race the row lock exists to close.
 *
 * ⚠️ RE-AIMED 2026-09-06 (boosted-rail-02). The un-boost that DOES flip the
 * deal detaches the partner handle, as the route docblock has said since
 * 2026-08-15; until now that detach ran before the flip against the locked
 * BOOSTED snapshot and returned 0 every time, and these cases pinned the
 * no-op. The helper-level guard below is unchanged and still meaningful for a
 * caller that is not the flipper.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => null,
}));

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));
// DELETE /boost moved behind the BOOSTED_CAMPAIGNS capability (owner
// 2026-08-26: *"you shouldnt be able to revert it to normal"*). These cases
// are about the un-boost DRIVER, not about who may call it, so the gate is
// stubbed open here. The refusal itself is pinned in
// __tests__/admin-capabilities/unboost-creator-refused.test.ts.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: async () => ({ userId: "admin-1", error: null }),
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import {
  detachPartnerAccountsFromCampaign,
  unboostCampaign,
} from "@/lib/plan/boosted-campaign-billing";
import { DELETE } from "@/app/api/campaigns/[id]/boost/route";
import { BOOSTED_CHANGE_FREEZE_MS } from "@/lib/scheduling/destination";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const NOW = new Date("2026-07-20T12:00:00.000Z");
const INSIDE_FREEZE = new Date(NOW.getTime() + BOOSTED_CHANGE_FREEZE_MS / 3);

function seedBoostedWithHandle() {
  fp.seedUser({ id: "u1", plan: "PRO", createdAt: new Date("2025-03-15") });
  fp.seedCampaign({
    id: "camp-1",
    userId: "u1",
    fulfilment: "BOOSTED",
    boostedAt: new Date("2026-07-01T00:00:00.000Z"),
  });
  fp.connectedAccounts.push({
    id: "h-ig",
    campaignId: "camp-1",
    accessToken: "",
  });
}

beforeEach(() => {
  fp.reset();
  mockRequireCreatorWithPlan.mockResolvedValue({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  });
});

describe("frozen boosted post locks un-boost and leaves handles", () => {
  it("unboostCampaign returns FROZEN_POSTS and does not flip or detach", async () => {
    seedBoostedWithHandle();
    fp.scheduledPosts.push({
      campaignId: "camp-1",
      premiumRail: true,
      scheduledAt: INSIDE_FREEZE,
      status: "SCHEDULED",
    });

    const res = await unboostCampaign({
      userId: "u1",
      campaignId: "camp-1",
      now: NOW,
    });

    expect(res).toMatchObject({ ok: false, reason: "FROZEN_POSTS" });
    expect(fp.campaigns.get("camp-1")!.fulfilment).toBe("BOOSTED");
    expect(fp.connectedAccounts[0]!.campaignId).toBe("camp-1");
  });

  it("DELETE /boost maps that lock to 409 and still leaves the handle", async () => {
    seedBoostedWithHandle();
    const liveNow = new Date();
    fp.scheduledPosts.push({
      campaignId: "camp-1",
      premiumRail: true,
      scheduledAt: new Date(liveNow.getTime() + BOOSTED_CHANGE_FREEZE_MS / 3),
      status: "PUBLISHING",
    });

    const res = await DELETE(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: "camp-1" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { reason?: string };
    expect(body.reason).toBe("FROZEN_POSTS");
    expect(fp.campaigns.get("camp-1")!.fulfilment).toBe("BOOSTED");
    expect(fp.connectedAccounts[0]!.campaignId).toBe("camp-1");
  });
});

describe("second un-boost is a no-op; locked BOOSTED snapshot cannot strip handles", () => {
  // MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-02). This case expected
  // the partner handle to still carry `campaignId` after the FIRST un-boost —
  // which was the no-op detach, not the rule. The first un-boost really does
  // take the deal off the rail, so the token-less handle comes off with it
  // (route docblock, owner 2026-08-15). The part of this case that was always
  // the point is unchanged and is what the second half asserts: a SECOND
  // un-boost is `alreadyNormal` and touches nothing at all.
  it("first DELETE flips to NORMAL and detaches; second is alreadyNormal and writes nothing", async () => {
    seedBoostedWithHandle();
    fp.connectedAccounts.push({
      id: "own-yt",
      campaignId: "camp-1",
      accessToken: "enc:token",
    });

    const first = await unboostCampaign({
      userId: "u1",
      campaignId: "camp-1",
      now: NOW,
    });
    expect(first).toMatchObject({ ok: true, alreadyNormal: false });
    expect(fp.campaigns.get("camp-1")!.fulfilment).toBe("NORMAL");
    expect(fp.connectedAccounts[0]!.campaignId).toBeNull();
    // The creator's own account is the OTHER set and is never moved.
    expect(fp.connectedAccounts.find((a) => a.id === "own-yt")!.campaignId).toBe("camp-1");

    // Re-attach it by hand, then prove the second call leaves it alone: an
    // `alreadyNormal` un-boost must not reach the detach at all.
    fp.connectedAccounts[0]!.campaignId = "camp-1";
    const second = await unboostCampaign({
      userId: "u1",
      campaignId: "camp-1",
      now: NOW,
    });
    expect(second).toMatchObject({ ok: true, alreadyNormal: true });
    expect(fp.connectedAccounts[0]!.campaignId).toBe("camp-1");
  });

  it("detach with the locked BOOSTED snapshot returns 0 even when token-less rows exist", async () => {
    seedBoostedWithHandle();
    const detachDb = {
      campaign: fp.client.campaign,
      connectedAccount: fp.client.connectedAccount,
    } as unknown as Parameters<typeof detachPartnerAccountsFromCampaign>[1];
    const n = await detachPartnerAccountsFromCampaign("camp-1", detachDb, {
      fulfilment: "BOOSTED",
      archivedAt: null,
      masterCampaignId: null,
    });
    expect(n).toBe(0);
    expect(fp.connectedAccounts[0]!.campaignId).toBe("camp-1");
  });

  it("without the locked snapshot, a NORMAL re-read would detach — that is the race", async () => {
    seedBoostedWithHandle();
    fp.campaigns.get("camp-1")!.fulfilment = "NORMAL";
    fp.campaigns.get("camp-1")!.boostedAt = null;
    const n = await detachPartnerAccountsFromCampaign(
      "camp-1",
      {
        campaign: fp.client.campaign,
        connectedAccount: fp.client.connectedAccount,
      } as unknown as Parameters<typeof detachPartnerAccountsFromCampaign>[1],
    );
    expect(n).toBe(1);
    expect(fp.connectedAccounts[0]!.campaignId).toBeNull();
  });
});
