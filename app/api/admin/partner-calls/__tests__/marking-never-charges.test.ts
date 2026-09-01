/**
 * ⛔⛔ MARKING THE PARTNER CALL MUST NEVER CHARGE ANYBODY — 2026-08-31.
 *
 * ═══ THIS FILE IS `marking-activates-boost.test.ts`, INVERTED ══════════════
 * It asserted the exact opposite until today, and is renamed rather than
 * deleted so the reversal reads as a diff.
 *
 * WAS (2026-08-27): marking `booked: true` routed into `activatePendingBoost`,
 * which charged the boost `boostCampaign` had refused. That existed only
 * because a boost could be PENDING.
 *
 * NOW (owner, verbatim): *"what is pending boost"*, *"that shoudlnt be a
 * thing"*, *"boosted status doesnt depend on social media account connection
 * if thats the issue"*, *"and it doesnt depend on jumping on a call"*.
 * Boosting charges the moment the creator presses Boost, so a marked call has
 * nothing left to activate. `activatePendingBoost` is deleted.
 *
 * ⛳ THE PARTNER CALL IS NOT DELETED, IT IS RE-POINTED (owner, same day):
 * *"yeah require a booked meeting to get social media accounts set up for
 * boosted campaigns but dont make it make the boosted account pending"*. This
 * route still records `Campaign.partnerCallBookedAt`, which is what lets a
 * partner attach accounts on a BOOSTED deal
 * (`isAdminControlledConnect`). Marking is bookkeeping now, never billing.
 *
 * ⛔ THE PROPERTY THIS FILE EXISTS FOR: an admin ticking a box CANNOT move
 * money. Production still holds `boostRequestedAt` rows from the old flow
 * whose creators never completed a purchase; charging them from this route
 * would take real money for something never confirmed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const updateMany = vi.hoisted(() => vi.fn());
const campaignCount = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: {
      findMany: vi.fn(),
      updateMany: (...a: unknown[]) => updateMany(...a),
      count: (...a: unknown[]) => campaignCount(...a),
    },
  },
}));

// ⛔ THE MODULE IS MOCKED WHOLE, AND `activatePendingBoost` IS NOT IN IT.
// If the route ever imports a charge path again, this mock is what makes it
// fail loudly rather than silently debiting a creator in a test.
vi.mock("@/lib/plan/boosted-campaign-billing", () => ({
  isBoostedBillingUnavailable: () => false,
}));

import { POST } from "@/app/api/admin/partner-calls/route";

const post = (body: unknown) =>
  POST({ json: async () => body } as unknown as Parameters<typeof POST>[0]);

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  updateMany.mockResolvedValue({ count: 1 });
  campaignCount.mockResolvedValue(1);
});

describe("marking the call records the booking and nothing else", () => {
  it("booked: true records the mark and charges nothing", async () => {
    // ⛳ THIS ASSERTED `activate` WAS CALLED AND THE BODY SAID "ACTIVATED".
    const res = await post({ campaignId: "c1", booked: true });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      booked: true,
      boostActivation: { status: "NOT_PENDING" },
    });
    // The ONE write is the marker itself.
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(
      (updateMany.mock.calls[0]![0] as { data: Record<string, unknown> }).data,
    ).toHaveProperty("partnerCallBookedAt");
  });

  it("⛔ un-marking never charges anybody either", async () => {
    const res = await post({ campaignId: "c1", booked: false });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      boostActivation: { status: "NOT_PENDING" },
    });
  });

  it("⛔ a stranded pending row is NOT boosted by marking its call", async () => {
    // The real leftover case: a creator who chose Boosted on 2026-08-27, was
    // refused, and was never charged. A partner marking their call must leave
    // the deal exactly as NORMAL as it was. Proven structurally — the route
    // issues ONE update, and it touches only the booking marker.
    await post({ campaignId: "voice-cursor", booked: true });

    expect(updateMany).toHaveBeenCalledTimes(1);
    const data = (updateMany.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(Object.keys(data)).toEqual(["partnerCallBookedAt"]);
    expect(data).not.toHaveProperty("fulfilment");
    expect(data).not.toHaveProperty("boostedAt");
  });

  it("a JOINED UGC Deal can have its call marked, so its accounts can be attached", async () => {
    // ⛳ THE DEAD END THIS CLOSES. Both queries here filtered
    // `masterCampaignId: null`, so a joined brand/community replica could never
    // have its partner call marked.
    //
    // That was harmless while joined deals could not be boosted at all. They
    // became boostable on 2026-08-26 (owner: *"you should be able to choose
    // normal vs boosted how else would it become boosted"*), at which point
    // the filter stranded them: a joined deal could be boosted, and boosted
    // deals need a partner to attach their accounts, and this is the route
    // that records that call happening.
    //
    // The GET queue never filtered on it, so the tab LISTED a joined deal and
    // then refused to mark it. Asserting the WHERE directly, because a passing
    // status code would not have caught that mismatch.
    updateMany.mockResolvedValue({ count: 1 });

    await post({ campaignId: "joined-1", booked: true });

    expect(updateMany).toHaveBeenCalled();
    const where = updateMany.mock.calls[0]![0].where as Record<string, unknown>;
    expect(where).not.toHaveProperty("masterCampaignId");
    // The guards that DO belong are untouched: the deal must be live, and
    // first-wins on the timestamp so re-marking cannot move the date.
    expect(where.archivedAt).toBeNull();
    expect(where.partnerCallBookedAt).toBeNull();
  });
});
