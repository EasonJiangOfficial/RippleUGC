/**
 * Escrow P0 verification suite — P0 #14b (C3, H6 continued): does
 * `deleteUserPreservingFinancials`'s in-flight-money guard know about
 * escrow at all? Split into its own file (a plain, non-Proxy prisma mock)
 * rather than sharing real-pg-integration.p0.test.ts's fake-prisma-backed
 * mock, to avoid a fragile same-file mock-registry override.
 */
import { describe, expect, it, vi } from "vitest";

const mockPayoutTransferCount = vi.hoisted(() => vi.fn(async () => 0));
const mockPayCycleFundingCount = vi.hoisted(() => vi.fn(async () => 0));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: mockPayoutTransferCount },
    payCycleFunding: { count: mockPayCycleFundingCount },
  },
}));

import { assertUserDeletable } from "@/lib/user-delete";

describe("P0 #14b (C3, H6): deleteUserPreservingFinancials' in-flight guard has NO escrow arm", () => {
  it(
    "BLOCKED-BY: C3/H6 — assertUserDeletable resolves (does NOT block) for a brand with a " +
      "live EscrowAccount balance / OPEN EscrowReservation, because lib/user-delete.ts's " +
      "assertNoInFlightPayouts only counts payoutTransfer + payCycleFunding rows",
    async () => {
      // FINDING: grep confirms zero references to any escrow* table anywhere
      // in lib/user-delete.ts (`grep -n "escrow|Escrow" lib/user-delete.ts`
      // returns nothing). A brand with reservedCents/availableCents > 0 or an
      // OPEN EscrowReservation is invisible to this guard — legacy counts
      // below are both zero (no PayoutTransfer/PayCycleFunding in flight), so
      // `assertUserDeletable` MUST resolve cleanly regardless of any escrow
      // state, because it structurally never looks. The only thing that
      // would still stop the eventual `tx.user.delete()` on real Postgres is
      // the schema-level RESTRICT FK (asserted in
      // real-pg-integration.p0.test.ts), which throws an UNCLASSIFIED Prisma
      // P2003 — not InFlightPayoutError, not any escrow-aware typed
      // rejection — a worse failure mode than every other in-flight-money
      // guard this function has for the legacy rails.
      await expect(assertUserDeletable("brand_with_escrow_funds")).resolves.toBeUndefined();
      expect(mockPayoutTransferCount).toHaveBeenCalled();
      expect(mockPayCycleFundingCount).toHaveBeenCalled();
      // No escrow table delegate exists on this mock at all — if
      // assertNoInFlightPayouts ever tried to read one, this test would
      // throw a "not a function" error instead of resolving, which is itself
      // proof no such read happens today.
    },
  );
});
