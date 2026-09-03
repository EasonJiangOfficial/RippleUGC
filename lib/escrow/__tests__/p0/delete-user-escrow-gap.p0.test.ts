/**
 * Escrow P0 verification suite — P0 #14b (C3, H6 continued): does
 * `deleteUserPreservingFinancials`'s in-flight-money guard know about
 * escrow?
 *
 * UPDATED for U3's round-2 tip (1d84055f): `assertNoInFlightPayouts` now
 * calls `assertNoEscrowFundsInFlight`, which blocks deletion for a brand
 * with a nonzero escrow bucket or an OPEN reservation, throwing the typed
 * `EscrowFundsInFlightError`. This test FLIPS from documenting a gap to
 * confirming the fix — kept in its own file (a plain, non-Proxy prisma
 * mock) to avoid a fragile same-file mock-registry override with the
 * fake-prisma-backed real-pg-integration.p0.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPayoutTransferCount = vi.hoisted(() => vi.fn(async () => 0));
const mockPayCycleFundingCount = vi.hoisted(() => vi.fn(async () => 0));
const mockEscrowAccountFindUnique = vi.hoisted(() =>
  vi.fn(
    async (): Promise<{ availableCents: number; pendingCents: number; reservedCents: number } | null> =>
      null,
  ),
);
const mockEscrowReservationCount = vi.hoisted(() => vi.fn(async () => 0));
// D-5: the editor-money arm of the same shared guard. Zero here so these escrow
// cases stay about escrow; the arm's own behaviour lives in
// lib/__tests__/user-delete-editor-earnings.test.ts.
const mockEditorEarningCount = vi.hoisted(() => vi.fn(async () => 0));
const mockEditorWithdrawalRequestCount = vi.hoisted(() => vi.fn(async () => 0));
// RUGC-B-P1-03: the creator-side OUTSTANDING-editing-job arm of the same shared
// guard. Zero for the same reason as the two above — these cases are about
// escrow. Its own behaviour lives in
// app/api/user/delete/__tests__/creator-edit-earnings-order.test.ts.
const mockEditRequestCount = vi.hoisted(() => vi.fn(async () => 0));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    payoutTransfer: { count: mockPayoutTransferCount },
    payCycleFunding: { count: mockPayCycleFundingCount },
    escrowAccount: { findUnique: mockEscrowAccountFindUnique },
    escrowReservation: { count: mockEscrowReservationCount },
    editorEarning: { count: mockEditorEarningCount },
    editorWithdrawalRequest: { count: mockEditorWithdrawalRequestCount },
    editRequest: { count: mockEditRequestCount },
  },
}));

import { assertUserDeletable, EscrowFundsInFlightError } from "@/lib/user-delete";

beforeEach(() => {
  vi.clearAllMocks();
  mockPayoutTransferCount.mockResolvedValue(0);
  mockPayCycleFundingCount.mockResolvedValue(0);
  mockEscrowAccountFindUnique.mockResolvedValue(null);
  mockEscrowReservationCount.mockResolvedValue(0);
  mockEditorEarningCount.mockResolvedValue(0);
  mockEditorWithdrawalRequestCount.mockResolvedValue(0);
});

describe("P0 #14b (C3, H6): deleteUserPreservingFinancials' in-flight guard now covers escrow (U3 round 2 fix)", () => {
  it("a brand with NO EscrowAccount at all (never escrow-enabled) is deletable — trivially passes", async () => {
    mockEscrowAccountFindUnique.mockResolvedValue(null);
    await expect(assertUserDeletable("brand_never_escrow")).resolves.toBeUndefined();
    expect(mockEscrowReservationCount).not.toHaveBeenCalled(); // short-circuits before the reservation check
  });

  it("a brand with a nonzero availableCents balance is BLOCKED via EscrowFundsInFlightError", async () => {
    mockEscrowAccountFindUnique.mockResolvedValue({
      availableCents: 50_000,
      pendingCents: 0,
      reservedCents: 0,
    });
    mockEscrowReservationCount.mockResolvedValue(0);
    await expect(assertUserDeletable("brand_with_available")).rejects.toThrow(EscrowFundsInFlightError);
  });

  it("a brand with an OPEN EscrowReservation (reservedCents > 0) is BLOCKED even with availableCents at 0", async () => {
    mockEscrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 25_000,
    });
    mockEscrowReservationCount.mockResolvedValue(1);
    await expect(assertUserDeletable("brand_with_reservation")).rejects.toThrow(EscrowFundsInFlightError);
  });

  it("a brand with a nonzero pendingCents (ACH mid-hold) is BLOCKED", async () => {
    mockEscrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 10_000,
      reservedCents: 0,
    });
    mockEscrowReservationCount.mockResolvedValue(0);
    await expect(assertUserDeletable("brand_with_pending")).rejects.toThrow(EscrowFundsInFlightError);
  });

  it("a brand with an EscrowAccount but every bucket at zero and no OPEN reservation is deletable", async () => {
    mockEscrowAccountFindUnique.mockResolvedValue({
      availableCents: 0,
      pendingCents: 0,
      reservedCents: 0,
    });
    mockEscrowReservationCount.mockResolvedValue(0);
    await expect(assertUserDeletable("brand_clean_escrow_slate")).resolves.toBeUndefined();
  });

  it("legacy in-flight-payout counts are still consulted FIRST (byte-identical pre-existing behavior)", async () => {
    mockPayoutTransferCount.mockResolvedValueOnce(1); // brandCycleTransfers
    mockEscrowAccountFindUnique.mockResolvedValue(null);
    await expect(assertUserDeletable("brand_legacy_in_flight")).rejects.toThrow(/in-flight/i);
    // Escrow check never reached — legacy guard threw first.
    expect(mockEscrowAccountFindUnique).not.toHaveBeenCalled();
  });
});
