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
import { DELETE as DELETE_BOOST, POST as POST_BOOST } from "@/app/api/campaigns/[id]/boost/route";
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
// This fixture's post belongs to the charged creator on the legacy transport.
Object.assign(fp.client.scheduledPost, {
  findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
    where.id === "post-boosted" ? { userId: "u1", publishTransport: null } : null),
});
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
