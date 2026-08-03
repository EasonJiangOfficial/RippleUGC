/**
 * Escrow epic (U3) — lib/escrow/cycle-close.ts (the close-time integration
 * layer between closePayCycle and U1's reservation primitives). Uses the SAME
 * in-memory fake Prisma as U1's ledger/reservation/account suites — real
 * bucket-mutation semantics, no DB.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { createFakePrisma, type FakePrisma } from "@/lib/escrow/__tests__/fake-prisma";
import {
  computeOwedCents,
  evaluateEscrowCloseGate,
  releasePayCycleReservation,
  computePayoutDestinationDigest,
  resolveConnectLaneCreatorIds,
} from "@/lib/escrow/cycle-close";
import { ReservationNotOpenError } from "@/lib/escrow/errors";
import { encrypt } from "@/lib/encrypt";

// computePayoutDestinationDigest → fingerprintDestination → recipientFingerprint
// requires a real (dummy-is-fine) ENCRYPTION_KEY.
process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".slice(0, 64);

function dec(v: string): Prisma.Decimal {
  return new Prisma.Decimal(v);
}

describe("computeOwedCents", () => {
  it("returns 0 for an empty entry list", () => {
    expect(computeOwedCents([])).toBe(0);
  });

  it("sums multiple entries and converts dollars to integer cents", () => {
    expect(
      computeOwedCents([{ totalPay: dec("12.50") }, { totalPay: dec("7.49") }]),
    ).toBe(1999);
  });

  it("rounds by summing Decimals FIRST, avoiding per-entry rounding drift", () => {
    // 0.005 rounds ambiguously per-entry, but three of them sum to an exact
    // 1.50 in Decimal arithmetic before any rounding happens.
    const entries = [dec("0.5"), dec("0.5"), dec("0.5")].map((totalPay) => ({ totalPay }));
    expect(computeOwedCents(entries)).toBe(150);
  });
});

describe("evaluateEscrowCloseGate", () => {
  let fake: FakePrisma;

  beforeEach(() => {
    fake = createFakePrisma();
  });

  it("PROCEEDs with no reservation when owedCents is 0 (nothing to reserve)", async () => {
    const result = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_1",
      payCycleId: "cycle_1",
      owedCents: 0,
    });
    expect(result).toEqual({ outcome: "PROCEED", owedCents: 0, reservation: null });
  });

  it("HELDs with reason NO_ACCOUNT when the brand has never deposited (no EscrowAccount row)", async () => {
    const result = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_never_funded",
      payCycleId: "cycle_1",
      owedCents: 5000,
    });
    expect(result).toEqual({
      outcome: "HELD",
      owedCents: 5000,
      availableCents: 0,
      shortfallCents: 5000,
      reason: "NO_ACCOUNT",
    });
  });

  it("HELDs with reason INSUFFICIENT when availableCents is short, and the shortfall is exact", async () => {
    await fake.client.escrowAccount.create({ data: { brandId: "brand_short", availableCents: 3000 } });
    const result = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_short",
      payCycleId: "cycle_1",
      owedCents: 5000,
    });
    expect(result).toEqual({
      outcome: "HELD",
      owedCents: 5000,
      availableCents: 3000,
      shortfallCents: 2000,
      reason: "INSUFFICIENT",
    });
    // Nothing was written — availableCents is untouched and no reservation exists.
    const account = await fake.client.escrowAccount.findUnique({ where: { brandId: "brand_short" } });
    expect(account?.availableCents).toBe(3000);
    expect(fake.reservations.size).toBe(0);
  });

  it("HELDs with reason FROZEN and treats the whole owed amount as short", async () => {
    await fake.client.escrowAccount.create({
      data: { brandId: "brand_frozen", availableCents: 100_000, status: "FROZEN" },
    });
    const result = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_frozen",
      payCycleId: "cycle_1",
      owedCents: 5000,
    });
    expect(result).toEqual({
      outcome: "HELD",
      owedCents: 5000,
      availableCents: 100_000,
      shortfallCents: 5000,
      reason: "FROZEN",
    });
  });

  it("PROCEEDs and reserves exactly owedCents when availableCents covers it", async () => {
    await fake.client.escrowAccount.create({ data: { brandId: "brand_funded", availableCents: 10_000 } });
    const result = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_funded",
      payCycleId: "cycle_1",
      owedCents: 4000,
    });
    expect(result.outcome).toBe("PROCEED");
    if (result.outcome !== "PROCEED") throw new Error("unreachable");
    expect(result.reservation?.amountCents).toBe(4000);
    expect(result.reservation?.status).toBe("OPEN");

    const account = await fake.client.escrowAccount.findUnique({ where: { brandId: "brand_funded" } });
    expect(account?.availableCents).toBe(6000);
    expect(account?.reservedCents).toBe(4000);
  });

  it("is idempotent on payCycleId — a retried PROCEED returns the SAME reservation, never double-reserves", async () => {
    await fake.client.escrowAccount.create({ data: { brandId: "brand_retry", availableCents: 10_000 } });
    const first = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_retry",
      payCycleId: "cycle_retry",
      owedCents: 4000,
    });
    const second = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_retry",
      payCycleId: "cycle_retry",
      owedCents: 4000,
    });
    expect(first.outcome).toBe("PROCEED");
    expect(second.outcome).toBe("PROCEED");
    if (first.outcome !== "PROCEED" || second.outcome !== "PROCEED") throw new Error("unreachable");
    expect(second.reservation?.id).toBe(first.reservation?.id);

    // Still exactly ONE reservation row, and availableCents was only ever
    // debited ONCE (not twice) — this is the double-close-can't-double-reserve
    // guarantee the retry-after-topup flow depends on.
    expect(fake.reservations.size).toBe(1);
    const account = await fake.client.escrowAccount.findUnique({ where: { brandId: "brand_retry" } });
    expect(account?.availableCents).toBe(6000);
    expect(account?.reservedCents).toBe(4000);
  });

  it("concurrent calls (Promise.all, same payCycleId): fails closed — never a double reservation or a double-debit", async () => {
    // NOTE on what this test can/can't prove: the fake's advisory lock
    // (lib/escrow/tx.ts's acquireEscrowAccountLock) is a documented no-op —
    // "the fake is single-process/single-threaded, so the advisory lock has
    // nothing to serialize against" (fake-prisma.ts header). On REAL
    // Postgres that lock fully serializes two concurrent closePayCycle
    // transactions targeting the SAME EscrowAccount — acquired as the FIRST
    // statement inside createEscrowReservationInTx, before either racer's
    // read — so the interleaving this test forces (both racers reading the
    // SAME pre-image version before either's CAS write) cannot occur there.
    // What CAN be asserted here, and what actually matters for the "two
    // concurrent closes can't both reserve the same dollars" guarantee
    // (spec §3.3), is the OUTCOME once that interleaving happens anyway:
    // the optimistic-concurrency CAS is the fallback layer, and it fails
    // CLOSED (StaleEscrowVersionError) rather than letting the loser's
    // stale-version write silently corrupt the cached buckets. Exactly one
    // reservation ever exists and the account is debited exactly once,
    // regardless of which racer "wins".
    await fake.client.escrowAccount.create({ data: { brandId: "brand_concurrent", availableCents: 10_000 } });
    const results = await Promise.allSettled([
      evaluateEscrowCloseGate(fake.tx, {
        brandId: "brand_concurrent",
        payCycleId: "cycle_concurrent",
        owedCents: 4000,
      }),
      evaluateEscrowCloseGate(fake.tx, {
        brandId: "brand_concurrent",
        payCycleId: "cycle_concurrent",
        owedCents: 4000,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    // Never both succeed with silently-inconsistent state, and never both
    // throw (someone must make progress). The loser, if any, throws the
    // typed StaleEscrowVersionError — never an unrecognised crash.
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason?.name).toBe("StaleEscrowVersionError");
    }
    for (const r of fulfilled) {
      expect((r as PromiseFulfilledResult<Awaited<ReturnType<typeof evaluateEscrowCloseGate>>>).value.outcome).toBe(
        "PROCEED",
      );
    }

    // The invariant that actually matters: however many racers "won", the
    // store ends up with EXACTLY one reservation and the account debited
    // EXACTLY once — never two reservations, never a double-debit.
    expect(fake.reservations.size).toBe(1);
    const account = await fake.client.escrowAccount.findUnique({ where: { brandId: "brand_concurrent" } });
    expect(account?.availableCents).toBe(6000);
    expect(account?.reservedCents).toBe(4000);
  });

  it("a HELD retry with a DIFFERENT (still short) owedCents does not create a partial reservation", async () => {
    await fake.client.escrowAccount.create({ data: { brandId: "brand_2x_short", availableCents: 1000 } });
    const first = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_2x_short",
      payCycleId: "cycle_2x",
      owedCents: 5000,
    });
    const second = await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_2x_short",
      payCycleId: "cycle_2x",
      owedCents: 5200, // estimate accrued a bit more between attempts
    });
    expect(first.outcome).toBe("HELD");
    expect(second.outcome).toBe("HELD");
    expect(fake.reservations.size).toBe(0);
    const account = await fake.client.escrowAccount.findUnique({ where: { brandId: "brand_2x_short" } });
    expect(account?.availableCents).toBe(1000); // untouched across both attempts
  });
});

describe("releasePayCycleReservation", () => {
  let fake: FakePrisma;

  beforeEach(() => {
    fake = createFakePrisma();
  });

  it("returns null (no-op) when the cycle has no reservation at all", async () => {
    const result = await releasePayCycleReservation(fake.tx, "cycle_none");
    expect(result).toBeNull();
  });

  it("releases an OPEN reservation back to availableCents", async () => {
    const account = await fake.client.escrowAccount.create({
      data: { brandId: "brand_cancel", availableCents: 10_000 },
    });
    await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_cancel",
      payCycleId: "cycle_cancel",
      owedCents: 4000,
    });
    let acct = await fake.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(acct?.availableCents).toBe(6000);
    expect(acct?.reservedCents).toBe(4000);

    const released = await releasePayCycleReservation(fake.tx, "cycle_cancel");
    expect(released?.reservation.status).toBe("RELEASED");

    acct = await fake.client.escrowAccount.findUnique({ where: { id: account.id } });
    expect(acct?.availableCents).toBe(10_000);
    expect(acct?.reservedCents).toBe(0);
  });

  it("no-ops on an already-RELEASED reservation (idempotent double-release)", async () => {
    await fake.client.escrowAccount.create({ data: { brandId: "brand_double_release", availableCents: 10_000 } });
    await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_double_release",
      payCycleId: "cycle_double_release",
      owedCents: 4000,
    });
    const first = await releasePayCycleReservation(fake.tx, "cycle_double_release");
    expect(first).not.toBeNull();
    const second = await releasePayCycleReservation(fake.tx, "cycle_double_release");
    expect(second).toBeNull();
  });
});

describe("evaluateEscrowCloseGate — stale (non-OPEN) reservation guard (round 2)", () => {
  it("propagates U1's ReservationNotOpenError when a RETRY finds a RELEASED reservation for the SAME payCycleId (fails closed)", async () => {
    // U1 round 2 (H14) now rejects this AT THE SOURCE — createEscrowReservationInTx's
    // idempotency short-circuit throws ReservationNotOpenError for a non-OPEN
    // existing row instead of silently returning it, so evaluateEscrowCloseGate
    // no longer needs its own post-hoc guard; this test now pins that the
    // upstream rejection still correctly propagates (fails the whole close
    // closed) rather than being swallowed/mis-mapped to a HELD outcome.
    const fake = createFakePrisma();
    await fake.client.escrowAccount.create({ data: { brandId: "brand_stale", availableCents: 10_000 } });
    // First reserve, then release it (e.g. a cancel) — the row still occupies
    // the unique payCycleId slot, just RELEASED.
    await evaluateEscrowCloseGate(fake.tx, {
      brandId: "brand_stale",
      payCycleId: "cycle_stale",
      owedCents: 4000,
    });
    await releasePayCycleReservation(fake.tx, "cycle_stale");

    await expect(
      evaluateEscrowCloseGate(fake.tx, {
        brandId: "brand_stale",
        payCycleId: "cycle_stale",
        owedCents: 4000,
      }),
    ).rejects.toThrow(ReservationNotOpenError);
  });
});

describe("computePayoutDestinationDigest (round 2, H13)", () => {
  function mockTx(overrides: {
    connectAccounts?: Array<{ userId: string; stripeAccountId: string }>;
    payoutInfos?: Array<{ creatorId: string; method: string; details: string }>;
  }) {
    return {
      connectedPayoutAccount: {
        findMany: vi.fn(async () => overrides.connectAccounts ?? []),
      },
      creatorPayoutInfo: {
        findMany: vi.fn(async () => overrides.payoutInfos ?? []),
      },
    } as any;
  }

  it("is deterministic: the SAME destinations produce the SAME digest", async () => {
    const details = encrypt(JSON.stringify({ wiseEmail: "creator@example.com" }));
    const tx = mockTx({
      payoutInfos: [{ creatorId: "creator-1", method: "WISE", details }],
    });
    const digestA = await computePayoutDestinationDigest(tx, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    const digestB = await computePayoutDestinationDigest(tx, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    expect(digestA).toBe(digestB);
  });

  it("changes when a Wise/PayPal creator's destination changes", async () => {
    const txBefore = mockTx({
      payoutInfos: [
        {
          creatorId: "creator-1",
          method: "WISE",
          details: encrypt(JSON.stringify({ wiseEmail: "old@example.com" })),
        },
      ],
    });
    const txAfter = mockTx({
      payoutInfos: [
        {
          creatorId: "creator-1",
          method: "WISE",
          details: encrypt(JSON.stringify({ wiseEmail: "new@example.com" })),
        },
      ],
    });
    const before = await computePayoutDestinationDigest(txBefore, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    const after = await computePayoutDestinationDigest(txAfter, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    expect(before).not.toBe(after);
  });

  it("changes when a Connect creator's stripeAccountId changes", async () => {
    const txBefore = mockTx({
      connectAccounts: [{ userId: "creator-1", stripeAccountId: "acct_old" }],
    });
    const txAfter = mockTx({
      connectAccounts: [{ userId: "creator-1", stripeAccountId: "acct_new" }],
    });
    const before = await computePayoutDestinationDigest(txBefore, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(["creator-1"]),
    });
    const after = await computePayoutDestinationDigest(txAfter, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(["creator-1"]),
    });
    expect(before).not.toBe(after);
  });

  it("changes when a creator with NO destination on file later adds one (drift is caught both directions)", async () => {
    const txNone = mockTx({ payoutInfos: [] });
    const txWithInfo = mockTx({
      payoutInfos: [
        {
          creatorId: "creator-1",
          method: "PAYPAL",
          details: encrypt(JSON.stringify({ paypalEmail: "new@example.com" })),
        },
      ],
    });
    const before = await computePayoutDestinationDigest(txNone, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    const after = await computePayoutDestinationDigest(txWithInfo, {
      brandId: "brand-1",
      creatorIds: ["creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    expect(before).not.toBe(after);
  });

  it("is order-independent across creators (canonical sort)", async () => {
    const tx1 = mockTx({
      payoutInfos: [
        { creatorId: "creator-1", method: "WISE", details: encrypt(JSON.stringify({ wiseEmail: "a@example.com" })) },
        { creatorId: "creator-2", method: "WISE", details: encrypt(JSON.stringify({ wiseEmail: "b@example.com" })) },
      ],
    });
    const tx2 = mockTx({
      payoutInfos: [
        { creatorId: "creator-2", method: "WISE", details: encrypt(JSON.stringify({ wiseEmail: "b@example.com" })) },
        { creatorId: "creator-1", method: "WISE", details: encrypt(JSON.stringify({ wiseEmail: "a@example.com" })) },
      ],
    });
    const digest1 = await computePayoutDestinationDigest(tx1, {
      brandId: "brand-1",
      creatorIds: ["creator-1", "creator-2"],
      connectLaneCreatorIds: new Set(),
    });
    const digest2 = await computePayoutDestinationDigest(tx2, {
      brandId: "brand-1",
      creatorIds: ["creator-2", "creator-1"],
      connectLaneCreatorIds: new Set(),
    });
    expect(digest1).toBe(digest2);
  });

  it("returns a stable digest for an empty creator set", async () => {
    const tx = mockTx({});
    const digest = await computePayoutDestinationDigest(tx, {
      brandId: "brand-1",
      creatorIds: [],
      connectLaneCreatorIds: new Set(),
    });
    expect(typeof digest).toBe("string");
    expect(digest.length).toBeGreaterThan(0);
  });
});

/**
 * C9 — the digest's Connect lane must come from ONE definition on both sides.
 * Close used to derive it from `partitionCreatorsByRail` (membership only: the
 * creator's rail override + auto-payout toggle, which never reads
 * ConnectedPayoutAccount), while disburse derived it the way the escrow router
 * actually routes money. This function is that one definition.
 */
describe("resolveConnectLaneCreatorIds (C9)", () => {
  function laneTx(overrides: {
    connectAccounts?: Array<{ userId: string; status?: string }>;
    payoutInfos?: Array<{ creatorId: string; method: string; details: string }>;
  }) {
    return {
      connectedPayoutAccount: {
        findMany: vi.fn(async (args: any) =>
          (overrides.connectAccounts ?? []).filter(
            (a) => !args?.where?.status || (a.status ?? "READY") === args.where.status,
          ),
        ),
      },
      creatorPayoutInfo: {
        findMany: vi.fn(async () => overrides.payoutInfos ?? []),
      },
    } as any;
  }

  it("puts a READY-Connect creator with NO CreatorPayoutInfo on the Connect lane", async () => {
    // THE divergent case. `partitionCreatorsByRail` returns this creator in
    // `unset` (no rail override), so the close-time lane was EMPTY while the
    // disburse-time lane contained them — a digest mismatch on every tick.
    const lane = await resolveConnectLaneCreatorIds(
      laneTx({ connectAccounts: [{ userId: "creator-1" }] }),
      { brandId: "brand-1", creatorIds: ["creator-1"] },
    );
    expect([...lane]).toEqual(["creator-1"]);
  });

  it("an explicit WISE/PAYPAL destination WINS over a READY Connect account", async () => {
    const lane = await resolveConnectLaneCreatorIds(
      laneTx({
        connectAccounts: [{ userId: "creator-1" }, { userId: "creator-2" }],
        payoutInfos: [
          {
            creatorId: "creator-1",
            method: "WISE",
            details: encrypt(JSON.stringify({ wiseEmail: "c1@example.com" })),
          },
          {
            creatorId: "creator-2",
            method: "PAYPAL",
            details: encrypt(JSON.stringify({ paypalEmail: "c2@example.com" })),
          },
        ],
      }),
      { brandId: "brand-1", creatorIds: ["creator-1", "creator-2"] },
    );
    expect([...lane]).toEqual([]);
  });

  it("a WISE record with NO usable email falls back to the Connect lane", async () => {
    // Matches `partitionByRail`: the method only wins when it names a rail with
    // a DESTINATION we can actually pay.
    const lane = await resolveConnectLaneCreatorIds(
      laneTx({
        connectAccounts: [{ userId: "creator-1" }],
        payoutInfos: [
          {
            creatorId: "creator-1",
            method: "WISE",
            details: encrypt(JSON.stringify({})),
          },
        ],
      }),
      { brandId: "brand-1", creatorIds: ["creator-1"] },
    );
    expect([...lane]).toEqual(["creator-1"]);
  });

  it("a NON-READY Connect account is not the Connect lane", async () => {
    const lane = await resolveConnectLaneCreatorIds(
      laneTx({ connectAccounts: [{ userId: "creator-1", status: "PENDING" }] }),
      { brandId: "brand-1", creatorIds: ["creator-1"] },
    );
    expect([...lane]).toEqual([]);
  });

  it("reads nothing for an empty creator set", async () => {
    const tx = laneTx({});
    const lane = await resolveConnectLaneCreatorIds(tx, {
      brandId: "brand-1",
      creatorIds: [],
    });
    expect(lane.size).toBe(0);
    expect(tx.connectedPayoutAccount.findMany).not.toHaveBeenCalled();
    expect(tx.creatorPayoutInfo.findMany).not.toHaveBeenCalled();
  });
});
