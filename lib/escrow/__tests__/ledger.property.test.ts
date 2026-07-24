/**
 * Property test (spec §9 U1 acceptance criteria, C4 verification round 1):
 * random credit/debit/reserve/consume/release/reverse sequences must always
 * leave the cached buckets equal to a from-scratch replay, and NEVER let a
 * bucket go negative. Deterministic (seeded RNG) so a failure reproduces.
 *
 * Round 3 (opus re-verifier, minor b): the fuzzer originally excluded
 * lib/escrow/debt.ts entirely — both reproduced blockers (B1, B2) survived
 * PRECISELY because debt record/repay was outside its op set. RECORD_DEBT
 * and REPAY_DEBT are now included so the same random-replay pressure covers
 * debt idempotency too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakePrisma } from "./fake-prisma";

const fake = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    {
      get(_target, prop) {
        return (fake.current as Record<string, unknown>)[prop as string];
      },
    },
  ),
}));

import { assertEscrowInvariant, postLedgerEntry } from "@/lib/escrow/ledger";
import { createEscrowReservation, releaseEscrowReservation } from "@/lib/escrow/reservation";
import { recordBrandDebtInTx, repayBrandDebtInTx } from "@/lib/escrow/debt";
import { EscrowError } from "@/lib/escrow/errors";

let fp: ReturnType<typeof createFakePrisma>;

beforeEach(() => {
  fp = createFakePrisma();
  fake.current = fp.client;
});

/** mulberry32 — small, fast, deterministic PRNG (no external dependency). */
function mulberry32(seed: number): () => number {
  let state = seed;
  return function next() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

type OpKind =
  | "DEPOSIT"
  | "DEPOSIT_FEE"
  | "REFUND_TO_BRAND"
  | "ADJUSTMENT_CREDIT"
  | "ADJUSTMENT_DEBIT"
  | "RESERVE"
  | "PAYOUT"
  | "PAYOUT_FEE"
  | "REVERSE"
  | "RELEASE"
  | "RECORD_DEBT"
  | "REPAY_DEBT";

const OP_KINDS: OpKind[] = [
  "DEPOSIT",
  "DEPOSIT_FEE",
  "REFUND_TO_BRAND",
  "ADJUSTMENT_CREDIT",
  "ADJUSTMENT_DEBIT",
  "RESERVE",
  "PAYOUT",
  "PAYOUT_FEE",
  "REVERSE",
  "RELEASE",
  "RECORD_DEBT",
  "REPAY_DEBT",
];

const NUM_SEQUENCES = 200;
const OPS_PER_SEQUENCE = 25;

describe("property: random operation sequences never violate the escrow invariants", () => {
  it(`${NUM_SEQUENCES} seeded sequences x ${OPS_PER_SEQUENCE} ops — buckets never negative, cache always matches replay`, async () => {
    let globalCounter = 0;
    const nextKey = (label: string) => {
      globalCounter += 1;
      return `${label}:${globalCounter}`;
    };

    for (let seq = 0; seq < NUM_SEQUENCES; seq++) {
      const rng = mulberry32(seq + 1);
      const account = await fp.client.escrowAccount.create({ data: { brandId: `brand_${seq}` } });
      // Reservations we've successfully created for THIS account, tracked so
      // consume/release/reverse ops have something to target. Each entry
      // tracks enough local bookkeeping to pick sensible random amounts.
      const openReservations: string[] = [];
      let payCycleCounter = 0;
      // Debts we've successfully created for THIS account (round 3, minor
      // b), tracked so REPAY_DEBT has something to target. A previously-used
      // key is occasionally replayed on purpose (below) to keep stress-
      // testing the round-3 idempotency fix, not just first-time calls.
      const debtIds: string[] = [];
      const usedDebtKeys: string[] = [];
      const usedRepayKeys: string[] = [];

      for (let op = 0; op < OPS_PER_SEQUENCE; op++) {
        const kind = OP_KINDS[randInt(rng, 0, OP_KINDS.length - 1)];
        try {
          switch (kind) {
            case "DEPOSIT": {
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "DEPOSIT",
                amountCents: randInt(rng, 1, 5_000),
                idempotencyKey: nextKey("dep"),
              });
              break;
            }
            case "DEPOSIT_FEE": {
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "DEPOSIT_FEE",
                amountCents: -randInt(rng, 1, 200),
                idempotencyKey: nextKey("depfee"),
              });
              break;
            }
            case "REFUND_TO_BRAND": {
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "REFUND_TO_BRAND",
                amountCents: -randInt(rng, 1, 3_000),
                idempotencyKey: nextKey("refund"),
              });
              break;
            }
            case "ADJUSTMENT_CREDIT": {
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "ADJUSTMENT",
                amountCents: randInt(rng, 1, 2_000),
                idempotencyKey: nextKey("adjc"),
                createdById: "admin_1",
              });
              break;
            }
            case "ADJUSTMENT_DEBIT": {
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "ADJUSTMENT",
                amountCents: -randInt(rng, 1, 2_000),
                idempotencyKey: nextKey("adjd"),
                createdById: "admin_1",
              });
              break;
            }
            case "RESERVE": {
              payCycleCounter += 1;
              const reservation = await createEscrowReservation({
                escrowAccountId: account.id,
                payCycleId: `seq${seq}-cycle${payCycleCounter}`,
                amountCents: randInt(rng, 1, 3_000),
              });
              openReservations.push(reservation.id);
              break;
            }
            case "PAYOUT":
            case "PAYOUT_FEE": {
              if (openReservations.length === 0) continue;
              const reservationId = openReservations[randInt(rng, 0, openReservations.length - 1)];
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: kind,
                amountCents: -randInt(rng, 1, 1_500),
                idempotencyKey: nextKey(kind.toLowerCase()),
                reservationId,
              });
              break;
            }
            case "REVERSE": {
              if (openReservations.length === 0) continue;
              const reservationId = openReservations[randInt(rng, 0, openReservations.length - 1)];
              await postLedgerEntry({
                escrowAccountId: account.id,
                type: "PAYOUT_REVERSAL",
                amountCents: randInt(rng, 1, 1_500),
                idempotencyKey: nextKey("reverse"),
                reservationId,
              });
              break;
            }
            case "RELEASE": {
              if (openReservations.length === 0) continue;
              const reservationId = openReservations[randInt(rng, 0, openReservations.length - 1)];
              await releaseEscrowReservation({
                reservationId,
                amountCents: randInt(rng, 1, 1_500),
                idempotencyKey: nextKey("release"),
              });
              break;
            }
            case "RECORD_DEBT": {
              // Occasionally REPLAY a prior key instead of minting a new one
              // — keeps stress-testing the round-3 idempotency fix (B2), not
              // just first-time calls.
              const key =
                usedDebtKeys.length > 0 && rng() < 0.3
                  ? usedDebtKeys[randInt(rng, 0, usedDebtKeys.length - 1)]
                  : nextKey("debt");
              if (!usedDebtKeys.includes(key)) usedDebtKeys.push(key);
              const result = await recordBrandDebtInTx(fp.tx, {
                escrowAccountId: account.id,
                totalOwedCents: randInt(rng, 1, 2_000),
                idempotencyKey: key,
                createdById: "admin_1",
              });
              if (result.debt && !debtIds.includes(result.debt.id)) debtIds.push(result.debt.id);
              break;
            }
            case "REPAY_DEBT": {
              if (debtIds.length === 0) continue;
              const debtId = debtIds[randInt(rng, 0, debtIds.length - 1)];
              // Same replay stress as RECORD_DEBT, for the B1 fix.
              const key =
                usedRepayKeys.length > 0 && rng() < 0.3
                  ? usedRepayKeys[randInt(rng, 0, usedRepayKeys.length - 1)]
                  : nextKey("repay");
              if (!usedRepayKeys.includes(key)) usedRepayKeys.push(key);
              await repayBrandDebtInTx(fp.tx, {
                debtId,
                amountCents: randInt(rng, 1, 1_500),
                idempotencyKey: key,
                createdById: "admin_1",
              });
              break;
            }
          }
        } catch (err) {
          // Expected domain rejections (insufficient funds, overdraw,
          // terminal reservation, etc.) are exactly what the guards are FOR
          // — a random sequence is expected to hit them constantly. Any
          // error that is NOT one of our typed domain errors is a real bug
          // and must fail the test loudly.
          if (!(err instanceof EscrowError)) throw err;
        }

        // After EVERY operation (successful or rejected), both cached
        // buckets must be non-negative — the core "never negative escrow"
        // guarantee.
        const current = await fp.client.escrowAccount.findUnique({ where: { id: account.id } });
        expect(current!.availableCents).toBeGreaterThanOrEqual(0);
        expect(current!.reservedCents).toBeGreaterThanOrEqual(0);
      }

      // End of sequence: replay-from-history must match the cache exactly,
      // AND the reservation-consumption cross-check (C1(a)) must hold.
      await expect(assertEscrowInvariant(account.id, fp.tx)).resolves.toBeDefined();
    }
  });
});
