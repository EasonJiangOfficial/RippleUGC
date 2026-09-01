/**
 * Delete a boosted post vs un-boost the campaign — two different money moves.
 *
 * Deleting (or cancelling) a boosted *post* refunds that post's PREMIUM_POST
 * charge. Un-boosting the campaign refunds nothing. The posts DELETE/cancel
 * handlers call the same reconcile helper; this file runs that helper against
 * a real ledger and pins the handlers still call it.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
import { DELETE as DELETE_BOOST } from "@/app/api/campaigns/[id]/boost/route";
import { runBoostedCampaignCharges } from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_REF_TYPE,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { debitCreditsInTx } from "@/lib/credits/debit";
import {
  PREMIUM_POST_CREDITS,
  reconcilePremiumPostCharge,
  SCHEDULED_POST_REF_TYPE,
  scheduledPostChargeKey,
} from "@/lib/scheduling/hooks";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

const entriesOf = (refType: string) =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === refType);

async function fund(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, MID_CYCLE),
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

describe("delete boosted post refunds the post; un-boost refunds the campaign never", () => {
  it("DELETE /boost leaves the PREMIUM_POST debit; reconcile on delete gives that post back", async () => {
    // ⬅️ RE-POINTED 2026-08-31 (owner: *"For Pro Yeah limited to three boosted
    // campaigns. Once they meet the three, then obviously make them upgrade to
    // max, which is unlimited boosted campaigns."*).
    //
    // USED TO create the BOOSTED_CAMPAIGN debit by POSTing /boost twice on PRO,
    // the second of which bought a 30-credit paid extra. Pressing Boost no
    // longer charges anything, and PRO cannot reach a fourth campaign at all —
    // so the roster here is GRANDFATHERED and the debit comes from the MONTHLY
    // driver, which still bills rows beyond an inclusion. The case's claim is
    // unchanged: DELETE /boost gives back NOTHING, while deleting a boosted
    // POST refunds that post's PREMIUM_POST charge.
    await fund("u1");
    for (const [i, id] of ["fill1", "fill2", "included", "paid"].entries()) {
      fp.seedCampaign({
        id,
        userId: "u1",
        fulfilment: "BOOSTED",
        boostedAt: new Date(`2026-05-0${i + 1}T00:00:00.000Z`),
      });
    }
    // PRO includes three; `paid` boosted last, so `paid` is the billed one.
    expect(await runBoostedCampaignCharges({ now: MID_CYCLE })).toMatchObject({
      charged: 1,
      chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      included: 3,
    });
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "DEBIT")).toBe(true);

    const cycleKey = billingCycleKey(fp.users.get("u1")!, MID_CYCLE);
    const debit = await debitCreditsInTx(fp.tx, {
      userId: "u1",
      plan: "PRO",
      action: "PREMIUM_POST",
      unitCount: 2,
      refType: SCHEDULED_POST_REF_TYPE,
      refId: "post-boosted",
      idempotencyKey: scheduledPostChargeKey("post-boosted"),
      cycleKey,
    });
    expect(debit.ok).toBe(true);
    const afterBothCharges = await balanceOf("u1");

    const unboost = await DELETE_BOOST(new Request("http://localhost/x"), params("paid"));
    expect(unboost.status).toBe(200);
    expect(await balanceOf("u1")).toBe(afterBothCharges);
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "REFUND")).toBe(false);
    expect(entriesOf(SCHEDULED_POST_REF_TYPE).some((e) => e.type === "REFUND")).toBe(false);

    const money = await reconcilePremiumPostCharge({
      tx: fp.tx,
      userId: "u1",
      plan: "PRO",
      postId: "post-boosted",
      targetCount: 0,
      onPremiumRail: false,
      origin: "CREATOR_API",
    });

    expect(money.refunded).toBe(PREMIUM_POST_CREDITS * 2);
    expect(await balanceOf("u1")).toBe((afterBothCharges ?? 0) + PREMIUM_POST_CREDITS * 2);
    expect(entriesOf(SCHEDULED_POST_REF_TYPE).some((e) => e.type === "REFUND")).toBe(true);
    expect(entriesOf(BOOSTED_CAMPAIGN_REF_TYPE).some((e) => e.type === "REFUND")).toBe(false);
    // ⛳ NOT a price pin — `lib/plan/__tests__/boosted-campaigns.test.ts` owns
    // the figure. This asserts the charge is NON-ZERO, which is what makes the
    // "no REFUND entry" assertion above mean anything: refunding nothing is
    // trivially true, so a 0 here would make this whole case pass vacuously.
    // Written as `toBe(50)` until 2026-08-26, when the owner moved the price to
    // 30 and three files broke on a number none of them was testing.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);
  });

  it("posts DELETE and cancel still call reconcilePremiumPostCharge the same way", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../../app/api/posts/[id]/route.ts", import.meta.url)),
      "utf8",
    );
    expect(src).toMatch(/export const DELETE = routeHandler\("posts\/\[id\] DELETE"/);
    expect(src).toMatch(/reconcilePremiumPostCharge\(/);
    expect(src).toMatch(/onPremiumRail:\s*false/);
    expect(src).toMatch(/targetCount:\s*0/);
    expect(src).not.toMatch(/unboostCampaign/);
    // `\s*(?:\/\/)?\s*` — the sentence is a comment and wraps across lines;
    // a re-wrap must not read as the safety having been removed.
    expect(src).toMatch(
      /can never claw back the campaign's monthly BOOSTED_CAMPAIGN\s*(?:\/\/)?\s*fee/,
    );
  });
});
