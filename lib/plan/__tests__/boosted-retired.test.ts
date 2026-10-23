/**
 * BOOSTED CAMPAIGNS NO LONGER EXIST (owner, 2026-10-21, verbatim):
 * "prevent peopel from using boosted or making boosted campaigns" and
 * "disable the credits system except for editing".
 *
 * `boostCampaign` was the only writer of `fulfilment = BOOSTED` and one of the
 * two BOOSTED_CAMPAIGN debit sites; the daily renewal sweep was the other. Both
 * are pinned here against the same fake the old billing suite used, on the
 * LEDGER (not on a return flag): nothing is written, nothing is charged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));
const createNotification = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/lib/notification-service", () => ({ createNotification }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/site-settings", () => ({ getPartnerCallBookingUrl: async () => null }));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

import {
  BOOSTED_RETIRED_MESSAGE,
  boostCampaign,
  runBoostedCampaignCharges,
} from "@/lib/plan/boosted-campaign-billing";
import { offerBoostedSlotPickerIfNewlyEntitled } from "@/lib/plan/boosted-slot-picker";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-10-22T03:20:00.000Z");

async function fundedProCreator(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  await grantCycleCredits({ userId: id, plan: "PRO", cycleKey: billingCycleKey(fp.users.get(id)!, NOW) });
}

const boostedDebits = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.action === "BOOSTED_CAMPAIGN" || e.refType === "CAMPAIGN");

beforeEach(() => {
  fp.reset();
  createNotification.mockClear();
});

describe("boostCampaign is retired", () => {
  it.each(["PRO", "MAX", "ADMIN", "LITE"] as const)("%s: returns RETIRED and writes nothing", async (plan) => {
    await fundedProCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const ledgerBefore = fp.ledgerEntries.size;

    const res = await boostCampaign({ userId: "u1", plan, campaignId: "c1", now: NOW });

    expect(res).toEqual({ ok: false, reason: "RETIRED", message: BOOSTED_RETIRED_MESSAGE });
    expect(BOOSTED_RETIRED_MESSAGE).toBe("Boosted posting has ended");
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
    expect(fp.campaigns.get("c1")!.boostedAt).toBeNull();
    expect(fp.ledgerEntries.size).toBe(ledgerBefore);
    expect(boostedDebits()).toEqual([]);
  });
});

describe("the boosted renewal sweep charges nothing", () => {
  it("leaves a still-BOOSTED deal (pre-migration) unbilled and untouched", async () => {
    await fundedProCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", fulfilment: "BOOSTED", boostedAt: ANCHOR });
    fp.seedCampaign({ id: "c2", userId: "u1", fulfilment: "BOOSTED", boostedAt: NOW });
    const ledgerBefore = fp.ledgerEntries.size;

    const s = await runBoostedCampaignCharges({ now: NOW });

    expect(s.charged).toBe(0);
    expect(s.chargedCredits).toBe(0);
    expect(s.suspended).toBe(0);
    expect(s.scanned).toBe(0);
    expect(fp.ledgerEntries.size).toBe(ledgerBefore);
    expect(boostedDebits()).toEqual([]);
    expect(fp.campaigns.get("c2")!.boostUnpaidAt).toBeNull();
  });
});

describe("the free boosted-deal picker is never offered", () => {
  it.each([
    ["PRO", true],
    ["MAX", true],
    ["MAX", false],
  ] as const)("%s (creditMetered %s): no notification", async (plan, metered) => {
    await offerBoostedSlotPickerIfNewlyEntitled("u1", plan, metered);
    expect(createNotification).not.toHaveBeenCalled();
  });
});
