// FIRST import: bind the test DB URL before any @/lib import constructs prisma.
import "./wise-env";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { Prisma } from "@prisma/client";
import { makeTestPrisma, truncate } from "./db";
import { createBrandUser, createCampaign, createOpenPayCycle } from "./fixtures";
import {
  createCreatorUser,
  createWisePayoutInfo,
  createWisePayoutInfoNoEmail,
  createPaypalPayoutInfo,
  createPayCycleEntry,
} from "./wise-fixtures";
import { prisma } from "@/lib/prisma";
import {
  previewWiseEligibilitySplit,
  wiseEligibleSetDigest,
} from "@/lib/payout/wise-eligibility";

/**
 * Wise wave-1 integration test — ELIGIBILITY SPLIT + SET DIGEST (real Postgres).
 *
 * Spec §7.4 (wise-eligibility digest: "preview==close equivalence on real rows; digest
 * sensitivity to set/amount changes") + §7.7 (preview==persist equivalence; digest
 * set/amount sensitivity), K-3/F-I2. The close echoes the preview's digest and requires
 * EXACT equality, so an equal-total creator SWAP or a +1¢ inflation between preview and
 * close must both change the digest. This runs the REAL `previewWiseEligibilitySplit`
 * over REAL PayCycleEntry + CreatorPayoutInfo rows (with real `@/lib/encrypt` decrypt of
 * each Wise email), and proves:
 *   1. The persisted-row read (the close path) and the in-memory `entriesOverride` read
 *      (the pure funding-preview path) produce the IDENTICAL split + digest.
 *   2. The digest binds each creator's exact cents: a +1¢ amount change flips it.
 *   3. The digest binds set membership: an equal-total A↔B swap flips it.
 *   4. The digest is order-independent: reordering the same pairs is stable.
 *   5. Method + email BOTH gate eligibility: PAYPAL and WISE-without-email are excluded.
 */

const db = makeTestPrisma();
const TABLES = [
  "PayCycleEntry",
  "CreatorPayoutInfo",
  "PayCycle",
  "Campaign",
  "User",
] as const;

describe("wise eligibility split + set digest (real Postgres)", () => {
  let brandId = "";
  let cycleId = "";
  let creatorA = ""; // WISE + email, $30 → eligible
  let creatorB = ""; // WISE + email, $70 → eligible
  let creatorC = ""; // PAYPAL,     $50 → ineligible (method)
  let creatorD = ""; // WISE no-email, $25 → ineligible (no email)

  beforeAll(async () => {
    await truncate(db, TABLES);
  });

  afterAll(async () => {
    await truncate(db, TABLES);
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncate(db, TABLES);
    brandId = (await createBrandUser(db)).id;
    const campaign = await createCampaign(db, brandId);
    cycleId = (await createOpenPayCycle(db, { campaignId: campaign.id, brandId })).id;

    creatorA = (await createCreatorUser(db)).id;
    creatorB = (await createCreatorUser(db)).id;
    creatorC = (await createCreatorUser(db)).id;
    creatorD = (await createCreatorUser(db)).id;

    await createWisePayoutInfo(db, { creatorId: creatorA, brandId });
    await createWisePayoutInfo(db, { creatorId: creatorB, brandId });
    await createPaypalPayoutInfo(db, { creatorId: creatorC, brandId });
    await createWisePayoutInfoNoEmail(db, { creatorId: creatorD, brandId });

    await createPayCycleEntry(db, { payCycleId: cycleId, creatorId: creatorA, totalPay: "30.00" });
    await createPayCycleEntry(db, { payCycleId: cycleId, creatorId: creatorB, totalPay: "70.00" });
    await createPayCycleEntry(db, { payCycleId: cycleId, creatorId: creatorC, totalPay: "50.00" });
    await createPayCycleEntry(db, { payCycleId: cycleId, creatorId: creatorD, totalPay: "25.00" });
  });

  /** In-memory entries mirroring the persisted rows, for the funding-preview path. */
  function memEntries(
    overrides: Partial<Record<"A" | "B" | "C" | "D", string>> = {},
  ): Array<{ creatorId: string; totalPay: Prisma.Decimal }> {
    return [
      { creatorId: creatorA, totalPay: new Prisma.Decimal(overrides.A ?? "30.00") },
      { creatorId: creatorB, totalPay: new Prisma.Decimal(overrides.B ?? "70.00") },
      { creatorId: creatorC, totalPay: new Prisma.Decimal(overrides.C ?? "50.00") },
      { creatorId: creatorD, totalPay: new Prisma.Decimal(overrides.D ?? "25.00") },
    ];
  }

  it("preview (in-memory entries) == close (persisted rows): identical split + digest", async () => {
    // Close path: read the persisted PayCycleEntry rows.
    const closeSplit = await previewWiseEligibilitySplit(brandId, cycleId);
    // Preview path: same brand, but the would-be entries computed in memory.
    const previewSplit = await previewWiseEligibilitySplit(
      brandId,
      cycleId,
      prisma,
      memEntries(),
    );

    // Only A + B are Wise-payable ($30 + $70 = $100.00 = 10_000¢).
    expect(closeSplit.eligibleCount).toBe(2);
    expect(closeSplit.ineligibleCount).toBe(2);
    expect(closeSplit.wiseEligibleTotalCents).toBe(10_000);
    expect([...closeSplit.eligibleCreatorIds].sort()).toEqual(
      [creatorA, creatorB].sort(),
    );

    // Equivalence — the exact invariant the close-vs-preview bind relies on.
    expect(previewSplit.wiseEligibleTotalCents).toBe(closeSplit.wiseEligibleTotalCents);
    expect(previewSplit.eligibleCount).toBe(closeSplit.eligibleCount);
    expect(previewSplit.ineligibleCount).toBe(closeSplit.ineligibleCount);
    expect(previewSplit.digest).toBe(closeSplit.digest);

    // And the digest equals the standalone canonical hash of {A:3000, B:7000}.
    expect(closeSplit.digest).toBe(
      wiseEligibleSetDigest([
        { creatorId: creatorA, amountCents: 3_000 },
        { creatorId: creatorB, amountCents: 7_000 },
      ]),
    );
  });

  it("digest is amount-sensitive: a +1¢ change on one eligible creator flips it", async () => {
    const base = await previewWiseEligibilitySplit(brandId, cycleId, prisma, memEntries());
    const bumped = await previewWiseEligibilitySplit(
      brandId,
      cycleId,
      prisma,
      memEntries({ A: "30.01" }),
    );
    expect(bumped.wiseEligibleTotalCents).toBe(10_001);
    expect(bumped.digest).not.toBe(base.digest);
  });

  it("digest is set-sensitive: an equal-total A↔B swap flips it (same $100 total)", async () => {
    const base = await previewWiseEligibilitySplit(brandId, cycleId, prisma, memEntries());
    const swapped = await previewWiseEligibilitySplit(
      brandId,
      cycleId,
      prisma,
      memEntries({ A: "70.00", B: "30.00" }),
    );
    // Same eligible total…
    expect(swapped.wiseEligibleTotalCents).toBe(base.wiseEligibleTotalCents);
    // …but a different per-creator distribution → different digest (swap is caught).
    expect(swapped.digest).not.toBe(base.digest);
  });

  it("digest is order-independent: reordering the same pairs is stable", async () => {
    const forward = wiseEligibleSetDigest([
      { creatorId: creatorA, amountCents: 3_000 },
      { creatorId: creatorB, amountCents: 7_000 },
    ]);
    const reversed = wiseEligibleSetDigest([
      { creatorId: creatorB, amountCents: 7_000 },
      { creatorId: creatorA, amountCents: 3_000 },
    ]);
    expect(reversed).toBe(forward);
  });

  it("method AND email both gate eligibility (PAYPAL and WISE-without-email excluded)", async () => {
    const split = await previewWiseEligibilitySplit(brandId, cycleId);
    expect(split.eligibleCreatorIds).not.toContain(creatorC); // PAYPAL
    expect(split.eligibleCreatorIds).not.toContain(creatorD); // WISE, no email
    expect(split.eligibleCreatorIds).toContain(creatorA);
    expect(split.eligibleCreatorIds).toContain(creatorB);
  });
});
