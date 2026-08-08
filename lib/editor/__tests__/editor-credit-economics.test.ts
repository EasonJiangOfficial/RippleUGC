/**
 * lib/editor/__tests__/editor-credit-economics.test.ts
 *
 * THE WHOLE EDIT ECONOMY, END TO END, ASSERTED ON STATE.
 *
 * Owner, 2026-08-08, three sentences that fix every number:
 *   "it should cost 4 credits to edit and ripple takes a .50 credit cut"
 *   "when the user pays it should just give 3.5 credits per vid it doesnt have
 *    to send .5 credits to the platform I dont think right?"
 *   "Editor should get credits ... One credit is $1 USD."
 *
 * lib/editor/__tests__/pay-rate.test.ts pins the CONSTANTS. This file pins what
 * actually lands in the database when a real request is charged, claimed and
 * delivered — because the two failure modes that matter are both invisible to a
 * constants test:
 *
 *   1. THE 0.50 BECOMING A TRANSFER. The owner said nothing is sent to the
 *      platform, so the creator's ledger must contain exactly ONE entry for an
 *      edit: the 4-credit DEBIT. A "platform cut" row, a house account, or a
 *      fractional entry would show up here as an extra ledger row.
 *   2. HISTORY RE-PRICING. A v1/v2 accrual must still write its ORIGINAL cents
 *      through the LIVE code path, not just through the pure rate function.
 *
 * Same non-vacuity discipline as marketplace-requests.test.ts: the real credit
 * engine runs against the real credit fake, and every assertion reads ROWS.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeMarketplacePrisma } from "@/lib/editor/__tests__/fake-marketplace-prisma";

const fake = createFakeMarketplacePrisma();
const fakeRef = fake;

vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fakeRef.client;
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));

vi.mock("@/lib/platform-org", () => ({
  getOrCreatePlatformOrg: vi.fn(async () => ({ id: "org_platform", isPlatformOrg: true })),
  isPlatformOrgId: vi.fn(async (_tx: unknown, id: string) => id === "org_platform"),
}));

import {
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_STATUS,
  claimEditRequest,
  createEditRequest,
  deliverEditRequest,
  editDeliveryPrefix,
} from "@/lib/editor/requests";
import { sweepEditRequestTimeouts } from "@/lib/editor/request-sweep";
import {
  EDITOR_PAY_RATE_CENTS_V1,
  EDITOR_PAY_RATE_CENTS_V2,
  EDITOR_PAY_RATE_CENTS_V3,
  EDITOR_PAY_RATE_VERSION,
  getEditorEarningsSummary,
  recordEditorEarningInTx,
  rippleRetainedCentsPerEdit,
} from "@/lib/editor/earnings";
import { CREDIT_CENTS } from "@/lib/credits/cash-value";
import { priceCredits } from "@/lib/credits/rates";

const CREATOR = "u_creator";
const ORG_A = "org_a";

const deliveryPath = (editRequestId: string) =>
  `${editDeliveryPrefix(editRequestId)}cut.mp4`;

async function seedFundedCreator() {
  fake.seedUser({ id: CREATOR, plan: "MAX", brandId: ORG_A });
  await fake.seedCredits(CREATOR, 100);
}

async function submitRequest() {
  return createEditRequest({
    creatorUserId: CREATOR,
    plan: "MAX",
    referenceVideoId: "ref_1",
    brandId: ORG_A,
    title: "A video",
  } as Parameters<typeof createEditRequest>[0]);
}

async function deliverOne(): Promise<string> {
  const created = await submitRequest();
  if (!created.ok) throw new Error("setup failed");
  fake.seedEditor("ed_1", { brandId: ORG_A });
  await claimEditRequest(created.editRequestId, "ed_1", ORG_A);
  const res = await deliverEditRequest(created.editRequestId, "ed_1", ORG_A, {
    assetPath: deliveryPath(created.editRequestId),
  });
  if (!res.ok) throw new Error("delivery failed");
  return created.editRequestId;
}

beforeEach(() => {
  fake.reset();
  vi.clearAllMocks();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("one delivered edit: 4 charged, 3.50 accrued, 0.50 retained", () => {
  it("charges the creator exactly 4 WHOLE credits and accrues the editor 350 cents", async () => {
    await seedFundedCreator();
    await deliverOne();

    const debits = [...fake.credits.ledgerEntries.values()].filter((e) => e.type === "DEBIT");
    expect(debits).toHaveLength(1);
    expect(debits[0].amountCredits).toBe(-4);
    expect(Number.isInteger(debits[0].amountCredits)).toBe(true);

    const earnings = [...fake.editorEarnings.values()];
    expect(earnings).toHaveLength(1);
    expect(earnings[0].amountCents).toBe(350);
    expect(earnings[0].amountCents).toBe(EDITOR_PAY_RATE_CENTS_V3);
    expect(earnings[0].rateVersion).toBe(EDITOR_PAY_RATE_VERSION);
    expect(earnings[0].status).toBe("RECORDED");
  });

  it("⛔ writes NO platform entry anywhere — the 0.50 is retained, not transferred", async () => {
    await seedFundedCreator();
    await deliverOne();

    // THE state assertion the owner's second sentence demands. The creator's
    // ledger holds the GRANT that seeded them and the single 4-credit DEBIT, and
    // nothing else. A platform-cut row would be a third entry here.
    const entries = [...fake.credits.ledgerEntries.values()];
    expect(entries.filter((e) => e.type === "DEBIT")).toHaveLength(1);
    expect(entries.every((e) => Number.isInteger(e.amountCredits))).toBe(true);
    expect(entries.some((e) => Math.abs(e.amountCredits) !== Math.trunc(Math.abs(e.amountCredits)))).toBe(false);

    // Exactly ONE credit account exists: the creator's. No house/platform
    // account was materialised to receive a cut.
    expect(fake.credits.accounts.size).toBe(1);
    expect([...fake.credits.accounts.values()][0].userId).toBe(CREATOR);

    // And the arithmetic still balances, as a pure subtraction.
    expect(rippleRetainedCentsPerEdit()).toBe(
      priceCredits("EDIT", 1) * CREDIT_CENTS - EDITOR_PAY_RATE_CENTS_V3,
    );
    expect(rippleRetainedCentsPerEdit()).toBe(50);
  });

  it("the editor's own summary reads back 3.50 credits", async () => {
    await seedFundedCreator();
    await deliverOne();

    const summary = await getEditorEarningsSummary("ed_1", fake.client as never);
    expect(summary.totalCents).toBe(350);
    expect(summary.totalCredits).toBe("3.50");
    expect(summary.jobCount).toBe(1);
    // Still recorded, never paid.
    expect(summary.paidOut).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("HISTORY RE-PRICES IDENTICALLY through the live accrual path", () => {
  it("an accrual back-posted at rateVersion 1 still writes $15.00, and 2 still writes $2.00", async () => {
    await seedFundedCreator();

    const a = await submitRequest();
    const b = await submitRequest();
    if (!a.ok || !b.ok) throw new Error("setup failed");

    const first = await recordEditorEarningInTx(fake.client as never, {
      editorUserId: "ed_old",
      editRequestId: a.editRequestId,
      rateVersion: 1,
    });
    const second = await recordEditorEarningInTx(fake.client as never, {
      editorUserId: "ed_old",
      editRequestId: b.editRequestId,
      rateVersion: 2,
    });

    expect(first.amountCents).toBe(EDITOR_PAY_RATE_CENTS_V1);
    expect(first.amountCents).toBe(1500);
    expect(second.amountCents).toBe(EDITOR_PAY_RATE_CENTS_V2);
    expect(second.amountCents).toBe(200);

    // And the ROWS carry their own stamps, so a later reader re-prices them
    // correctly without consulting today's default.
    const rows = [...fake.editorEarnings.values()];
    expect(rows.map((r) => [r.rateVersion, r.amountCents]).sort()).toEqual(
      [
        [1, 1500],
        [2, 200],
      ].sort(),
    );
  });

  it("publishing v3 did not touch v1/v2 — the three versions are all answerable", () => {
    expect(EDITOR_PAY_RATE_CENTS_V1).toBe(1500);
    expect(EDITOR_PAY_RATE_CENTS_V2).toBe(200);
    expect(EDITOR_PAY_RATE_CENTS_V3).toBe(350);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("the margin is realised on DELIVERY ONLY", () => {
  it("a charged-but-undelivered request accrues nothing — Ripple keeps no cut on work not done", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(96);
    expect(fake.editorEarnings.size).toBe(0);
    expect(fake.editRequests.get(created.editRequestId)!.status).toBe(
      EDIT_REQUEST_STATUS.AVAILABLE,
    );
  });

  it("a timed-out request refunds all 4 credits and leaves NO earning and NO margin", async () => {
    await seedFundedCreator();
    const created = await submitRequest();
    if (!created.ok) throw new Error("setup failed");

    const later = new Date(Date.now() + EDIT_REQUEST_CLAIM_WINDOW_MS + 1000);
    const summary = await sweepEditRequestTimeouts(later);
    expect(summary.refundedCredits).toBe(4);

    // The creator is whole again — Ripple did NOT keep 0.50 of a job nobody did.
    expect([...fake.credits.accounts.values()][0].balanceCredits).toBe(100);
    expect(fake.editorEarnings.size).toBe(0);
    expect(fake.editRequests.get(created.editRequestId)!.status).toBe(
      EDIT_REQUEST_STATUS.CANCELLED,
    );
  });
});
