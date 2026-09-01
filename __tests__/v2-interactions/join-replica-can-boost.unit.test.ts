/**
 * A joined UGC Deal CAN be boosted, and it COUNTS.
 *
 * ⚠️ THIS FILE IS AN INVERSION, NOT A DELETION. It used to prove the opposite:
 * "a joined replica cannot be boosted", GET naming JOINED_REPLICA and POST
 * refusing 403. Owner ruling 2026-08-26, verbatim: *"im telling you this is
 * wrong you should be able to choose normal vs boosted how else would it
 * become boosted, you would have to upgrade it on the page"*.
 *
 * ⛔ THE REVENUE HOLE THIS GUARDS. Making a joined deal boostable while
 * leaving it OUT of `BOOSTED_CAMPAIGN_WHERE` would have made every joined deal
 * a free, uncounted, partner-run campaign the owner pays for and never bills.
 * So the load-bearing case below is not "the boost succeeds" but "the boosted
 * replica CONSUMES A SLOT", which can only be true if it is counted.
 *
 * ⬅️ HOW THAT IS MEASURED CHANGED 2026-08-31, the claim did not. It used to be
 * measured in MONEY — the second boosted deal was CHARGED, which could only
 * happen if the replica had eaten PRO's single included slot. Owner, verbatim:
 * *"For Pro Yeah limited to three boosted campaigns. Once they meet the three,
 * then obviously make them upgrade to max, which is unlimited boosted
 * campaigns."* Nothing is sold past the inclusion any more, so the same fact is
 * now measured in REFUSAL: with the replica holding the third of three slots,
 * the next deal comes back `PLAN_BOOST_CAP`. An uncounted replica would leave a
 * slot free and that boost would succeed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  getPartnerCallBookingUrl: async () => "https://calendar.app.google/partner-call",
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

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import { GET, POST } from "@/app/api/campaigns/[id]/boost/route";
import { BOOSTED_CAMPAIGN_REF_TYPE } from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-07-20T03:20:00.000Z");
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const boostLedger = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === BOOSTED_CAMPAIGN_REF_TYPE);

async function fund(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, NOW),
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

afterEach(() => {
  vi.clearAllMocks();
});

describe("a joined UGC Deal boosts like any other", () => {
  it("GET /boost offers the boost on a replica instead of blocking it", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "replica-1", userId: "u1", masterCampaignId: "master-1" });

    const res = await GET(new Request("http://localhost/x"), params("replica-1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      blockedReason?: string;
      boosted?: boolean;
      eligible?: boolean;
    };
    // ⛳ NOTHING stands between this replica and a boost, exactly as for a deal
    // the creator created themselves. This asserted "PARTNER_CALL_REQUIRED"
    // until 2026-08-31, when the call stopped gating boosted status (owner:
    // *"it doesnt depend on jumping on a call"*).
    expect(body.blockedReason).toBeNull();
    expect(body.eligible).toBe(true);
    expect(body.boosted).toBe(false);
    expect(boostLedger()).toHaveLength(0);
  });

  it("POST /boost boosts a replica once the partner has marked the call", async () => {
    await fund("u1");
    fp.seedCampaign({
      id: "replica-1",
      userId: "u1",
      masterCampaignId: "master-1",
      partnerCallBookedAt: new Date("2026-07-19T00:00:00.000Z"),
    });

    const res = await POST(new Request("http://localhost/x"), params("replica-1"));
    expect(res.status).toBe(200);
    expect(fp.campaigns.get("replica-1")!.fulfilment).toBe("BOOSTED");
  });

  // ⛔ THE REVENUE ASSERTION. PRO includes exactly THREE boosted deals since
  // 2026-08-31. Two of them are taken here, the replica takes the third, and
  // the fourth deal must be REFUSED. If the boosted replica were not counted by
  // BOOSTED_CAMPAIGN_WHERE, that fourth boost would succeed and every joined
  // deal would be an unbilled partner-run campaign.
  //
  // ⬅️ RE-MEASURED 2026-08-31. This USED TO ASSERT that the second boost came
  // back with `chargedCredits > 0` (or a `shortfallCredits > 0` refusal) — the
  // 30-credit paid extra. There is no paid extra to observe now; the cap is
  // the observable, and it is a strictly sharper one.
  it("a boosted joined deal COUNTS against the plan entitlement", async () => {
    await fund("u1");
    const called = new Date("2026-07-19T00:00:00.000Z");
    // The first two of PRO's three, boosted before this test's subject so the
    // replica lands on the LAST included slot.
    for (const id of ["owned-1", "owned-2"]) {
      fp.seedCampaign({ id, userId: "u1", masterCampaignId: null, partnerCallBookedAt: called });
      const res = await POST(new Request("http://localhost/x"), params(id));
      expect(res.status, id).toBe(200);
    }
    fp.seedCampaign({
      id: "replica-1",
      userId: "u1",
      masterCampaignId: "master-1",
      partnerCallBookedAt: called,
    });
    fp.seedCampaign({
      id: "owned-4",
      userId: "u1",
      masterCampaignId: null,
      partnerCallBookedAt: called,
    });

    const third = await POST(new Request("http://localhost/x"), params("replica-1"));
    expect(third.status).toBe(200);
    const thirdBody = (await third.json()) as { chargedCredits?: number };
    expect(thirdBody.chargedCredits).toBe(0);

    const fourth = await POST(new Request("http://localhost/x"), params("owned-4"));
    const fourthBody = (await fourth.json()) as {
      reason?: string;
      upgradeRequired?: boolean;
      error?: string;
    };
    // ⛳ THE WHOLE POINT. The replica occupied the third slot, so this one is
    // capped. A 200 here would mean the replica was never counted.
    expect(fourth.status).toBe(403);
    expect(fourthBody.reason).toBe("PLAN_BOOST_CAP");
    expect(fourthBody.upgradeRequired).toBe(true);
    expect(fp.campaigns.get("owned-4")!.fulfilment).toBe("NORMAL");
    // Refused, never sold: no credits changed hands on any of this.
    expect(boostLedger()).toHaveLength(0);
  });

  it("an owned campaign boosts the same way a replica does", async () => {
    // The control case: the replica path must not be special. It asserted a
    // 403 PARTNER_CALL_REQUIRED until 2026-08-31; now both boost on press,
    // which keeps the two paths identical for the reason this file exists.
    await fund("u1");
    fp.seedCampaign({ id: "owned", userId: "u1", masterCampaignId: null });

    const res = await POST(new Request("http://localhost/x"), params("owned"));
    expect(res.status).toBe(200);
    expect(fp.campaigns.get("owned")!.fulfilment).toBe("BOOSTED");
  });
});
