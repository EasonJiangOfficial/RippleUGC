/**
 * ⛳⛳ THE HTTP BOOST ROUTE NO LONGER GATES ON THE PARTNER CALL — REVERSED
 * 2026-08-31 (owner: *"what is pending boost"*, *"that shoudlnt be a thing"*,
 * *"and it doesnt depend on jumping on a call"*).
 *
 * WAS: GET preview named PARTNER_CALL_REQUIRED; POST returned 403 with that
 * reason and wrote no ledger row.
 *
 * NOW: GET REPORTS `partnerCallRequired` and blocks nothing; POST boosts. The
 * call still gates ACCOUNT SETUP on a boosted deal — *"yeah require a booked
 * meeting to get social media accounts set up for boosted campaigns but dont
 * make it make the boosted account pending"* — which is a different route.
 * This file covers the route skin that creators hit; `boostCampaign` itself is
 * covered by lib/plan/__tests__/boosted-partner-call-before-charge.test.ts.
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

const bookingUrl = vi.hoisted(() => ({
  current: "https://calendar.app.google/qxYquvptmbEYugkJA" as string | null,
}));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => bookingUrl.current,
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
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-07-20T03:20:00.000Z");

const boostLedger = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN");

async function fund(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, NOW),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  fp.reset();
  bookingUrl.current = "https://calendar.app.google/qxYquvptmbEYugkJA";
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

describe("GET /boost reports the outstanding call and blocks nothing", () => {
  it("preview names the call but leaves blockedReason null and debits nothing", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await GET(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      partnerCallRequired?: boolean;
      blockedReason?: string;
      chargeCredits?: number;
    };
    expect(body.partnerCallRequired).toBe(true);
    // ⛔ WAS "PARTNER_CALL_REQUIRED". A missing call is information, not a wall.
    expect(body.blockedReason).toBeNull();
    expect(body.chargeCredits).toBe(0);
    expect(boostLedger()).toHaveLength(0);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
  });
});

describe("POST /boost boosts when the call is missing", () => {
  it("200, fulfilment BOOSTED, and the included slot is taken on the spot", async () => {
    // ⛳ THIS ASSERTED `403` + `reason: "PARTNER_CALL_REQUIRED"` +
    // `fulfilment: "NORMAL"` until 2026-08-31. Pressing Boost now boosts.
    await fund("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const res = await POST(new Request("http://localhost/x"), params("c1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { partnerCallRequired?: boolean };
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
    // The FIRST boost is inside the PRO inclusion, so no ledger row and no
    // balance movement — the call never had anything to do with that.
    expect(boostLedger()).toHaveLength(0);
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(after).toBe(before);
    // ⛳ And the response still carries the setup step that survives.
    expect(body.partnerCallRequired).toBe(true);
  });

  it("self-attestation then POST debits the paid extra, not the included slot", async () => {
    await fund("u1");
    const booked = new Date("2026-07-19T12:00:00.000Z");
    fp.seedCampaign({ id: "included", userId: "u1", partnerCallBookedAt: booked });
    fp.seedCampaign({ id: "paid", userId: "u1", partnerCallBookedAt: booked });

    const first = await POST(new Request("http://localhost/x"), params("included"));
    expect(first.status).toBe(200);
    expect((await first.json()) as { chargedCredits?: number }).toMatchObject({
      chargedCredits: 0,
    });

    const beforePaid = (await fp.client.creditAccount.findUnique({
      where: { userId: "u1" },
    }))!.balanceCredits.toNumber();

    const second = await POST(new Request("http://localhost/x"), params("paid"));
    expect(second.status).toBe(200);
    expect((await second.json()) as { chargedCredits?: number }).toMatchObject({
      chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    });
    const afterPaid = (await fp.client.creditAccount.findUnique({
      where: { userId: "u1" },
    }))!.balanceCredits.toNumber();
    expect(beforePaid - afterPaid).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(boostLedger()).toHaveLength(1);
  });
});
