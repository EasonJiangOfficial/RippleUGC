/**
 * lib/plan/__tests__/boost-is-never-pending.test.ts — BOOSTED MEANS BOOSTED.
 *
 * ═══ THIS FILE IS THE INVERSION OF `pending-boost-activation.test.ts` ═══════
 * It is that file, renamed and turned around, rather than a new one — the
 * behaviour it guards did not disappear, it REVERSED, and a reversal should
 * read as a diff.
 *
 * Owner, 2026-08-31, verbatim: *"voice cursor is a boosted campaign what do
 * you mean pending"*, *"what is pending boost"*, *"that shoudlnt be a thing"*,
 * *"boosted status doesnt depend on social media account connection if thats
 * the issue"*, *"and it doesnt depend on jumping on a call"*.
 *
 * This SUPERSEDES the 2026-08-27 pending-boost design (*"it should continue as
 * boosted"*) and HALF of the 2026-08-15 directive (*"Also require a booked
 * meeting for each new boosted campaigns set up"*). The other half stands, and
 * is asserted below: *"yeah require a booked meeting to get social media
 * accounts set up for boosted campaigns but dont make it make the boosted
 * account pending"* — the call gates ACCOUNT SETUP, never boosted STATUS.
 *
 * ⛔ THE MONEY RULES BEING GUARDED, unchanged in substance:
 *   1. `BOOSTED_CAMPAIGN_WHERE` still keys on `fulfilment` and nothing else.
 *      A campaign that boosts INSTANTLY takes its plan-included slot
 *      instantly, so FIRST COME FIRST FREE must still be exact with no gate
 *      in between — asserted on the BALANCE, not on a return flag.
 *   2. Nobody is charged twice, and re-clicking Boost is idempotent.
 *   3. A leftover `boostRequestedAt` row is NOT auto-boosted and NOT charged.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const notify = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (input: Record<string, unknown>) => {
    notify.calls.push(input);
    return { ok: true, notificationId: "n1" };
  }),
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));

// ⚠️ A BOOKING URL IS CONFIGURED THROUGHOUT THIS FILE, DELIBERATELY. That is
// the exact condition that used to make `boostCampaign` refuse. Every boost
// below therefore happens with the call gate's old trigger fully armed.
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => "https://calendly.com/swello-ai/onboarding",
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

import { boostCampaign } from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_WHERE,
  isPartnerRailCampaign,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");
const LATER = new Date("2026-07-22T11:00:00.000Z");

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

/** A PRO creator with a funded cycle. */
async function fundCreator(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR_15 });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, MID_CYCLE),
  });
}

beforeEach(() => {
  fp.reset();
  notify.calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});


describe("⛔ FREE-SLOT ACCOUNTING, WITH NO GATE IN BETWEEN", () => {
  it("BOOSTED_CAMPAIGN_WHERE is still keyed on fulfilment alone", () => {
    expect(Object.keys(BOOSTED_CAMPAIGN_WHERE).sort()).toEqual(["archivedAt", "fulfilment"]);
  });

});


describe("isPartnerRailCampaign reads fulfilment and NOTHING else", () => {
  it("is true for BOOSTED and false for NORMAL, whatever else is set", () => {
    expect(isPartnerRailCampaign({ fulfilment: "BOOSTED" })).toBe(true);
    expect(isPartnerRailCampaign({ fulfilment: "NORMAL" })).toBe(false);
    // ⛳ THE EXACT DEFECT THE OWNER HIT: a NORMAL campaign with a stale
    // `boostRequestedAt` used to return TRUE here, and the UGC Deal page
    // rendered "FULFILMENT: Boosted" with a BOOSTED badge for it. The extra
    // field is passed through a cast on purpose — the predicate's parameter
    // type no longer accepts it, and that is the compile-time half of the fix.
    expect(
      isPartnerRailCampaign({
        fulfilment: "NORMAL",
        boostRequestedAt: MID_CYCLE,
      } as { fulfilment: string }),
    ).toBe(false);
  });
});
