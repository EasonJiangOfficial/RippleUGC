/**
 * Escrow epic (U4, round 2 — H9) — Wise AMBIGUOUS-outcome backstop tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockPaymentFindMany = vi.hoisted(() => vi.fn());
const mockPaymentUpdateMany = vi.hoisted(() => vi.fn());
const mockReservationFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    payment: {
      findMany: (...a: unknown[]) => mockPaymentFindMany(...a),
      updateMany: (...a: unknown[]) => mockPaymentUpdateMany(...a),
    },
    escrowReservation: {
      findUnique: (...a: unknown[]) => mockReservationFindUnique(...a),
    },
  },
}));

const mockRecordAlert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
  }),
);

const mockPostLedgerEntry = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/ledger", () => ({
  postLedgerEntry: (...a: unknown[]) => mockPostLedgerEntry(...a),
}));

const mockGetWiseTransferStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/wise-payouts", () => ({
  getWiseTransferStatusWithCredentials: (...a: unknown[]) => mockGetWiseTransferStatus(...a),
}));

const mockGetPlatformWiseCredentials = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformWiseCredentials: (...a: unknown[]) => mockGetPlatformWiseCredentials(...a),
}));

import {
  reconcileEscrowWiseAmbiguousPayouts,
  escrowWiseCustomerTransactionId,
} from "@/lib/escrow/wise-reconcile";

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    id: "pay-1",
    brandId: "brand-1",
    payCycleId: "cycle-1",
    amount: 50,
    providerPayoutId: null,
    transaction: { providerPayoutId: "999" },
    ...overrides,
  };
}

/**
 * The module now issues TWO `payment.findMany` calls — the resolvable scan and
 * the report-only stranded scan. Route them by their where-shape so a test can
 * populate one WITHOUT accidentally populating the other (which is exactly the
 * confusion the two separate queries exist to prevent).
 */
let candidateRows: unknown[] = [];
let strandedRows: unknown[] = [];
function isStrandedQuery(args: unknown): boolean {
  const where = (args as { where?: Record<string, unknown> } | undefined)?.where;
  return !!where && "providerPayoutId" in where && where.providerPayoutId === null;
}
function setCandidates(rows: unknown[]): void {
  candidateRows = rows;
}
function setStranded(rows: unknown[]): void {
  strandedRows = rows;
}

beforeEach(() => {
  vi.clearAllMocks();
  candidateRows = [];
  strandedRows = [];
  mockGetPlatformWiseCredentials.mockReturnValue({
    configured: true,
    value: { apiToken: "tok", profileId: 42 },
  });
  mockPaymentFindMany.mockImplementation(async (args: unknown) =>
    isStrandedQuery(args) ? strandedRows : candidateRows,
  );
  mockPaymentUpdateMany.mockResolvedValue({ count: 1 });
  mockReservationFindUnique.mockResolvedValue({ id: "resv-1", escrowAccountId: "acct-1" });
  mockPostLedgerEntry.mockResolvedValue({ entry: {}, account: {}, duplicate: false });
  mockRecordAlert.mockResolvedValue(undefined);
});

describe("reconcileEscrowWiseAmbiguousPayouts", () => {
  it("skips cleanly (never crashes) when platform Wise credentials are not configured", async () => {
    mockGetPlatformWiseCredentials.mockReturnValue({ configured: false });
    const result = await reconcileEscrowWiseAmbiguousPayouts();
    expect(result).toEqual({
      scanned: 0,
      confirmed: 0,
      failed: 0,
      stillPending: 0,
      strandedNoProviderId: 0,
      skippedNotConfigured: true,
    });
    expect(mockPaymentFindMany).not.toHaveBeenCalled();
  });

  it("only scans SENT/WISE Payments belonging to an escrow cycle with a transfer id on file", async () => {
    setCandidates([]);
    await reconcileEscrowWiseAmbiguousPayouts();
    expect(mockPaymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "SENT",
          provider: "WISE",
          payCycle: { escrowReservation: { isNot: null } },
        }),
      }),
    );
  });

  it("posts the DEFERRED PAYOUT exactly once and marks CONFIRMED when Wise confirms delivery", async () => {
    setCandidates([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 1, failed: 0, stillPending: 0 });
    expect(mockPostLedgerEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PAYOUT",
        amountCents: -5_000,
        reservationId: "resv-1",
        idempotencyKey: "escrow-payout:pay-1",
      }),
    );
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-1", status: "SENT" },
      data: { status: "CONFIRMED", confirmedAt: expect.any(Date) },
    });
  });

  it("marks FAILED (no ledger entry — money never left) when Wise confirms a terminal failure", async () => {
    setCandidates([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "funds_refunded" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 0, failed: 1, stillPending: 0 });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).toHaveBeenCalledWith({
      where: { id: "pay-1", status: "SENT" },
      data: { status: "FAILED", failureReason: expect.stringContaining("funds_refunded") },
    });
  });

  it("leaves a still-non-terminal transfer alone (e.g. bounced_back / processing) — no-op, re-checked next run", async () => {
    setCandidates([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "processing" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 0, failed: 0, stillPending: 1 });
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
  });

  it("counts as still-pending (never crashes) when Wise's status read itself fails", async () => {
    setCandidates([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue(null);

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ stillPending: 1, confirmed: 0, failed: 0 });
  });

  it("never flips CONFIRMED without a successfully-posted ledger entry — leaves SENT for retry on a ledger failure", async () => {
    setCandidates([candidate()]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });
    mockPostLedgerEntry.mockRejectedValue(new Error("reservation already consumed"));

    await reconcileEscrowWiseAmbiguousPayouts();

    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({ severity: "CRITICAL", code: "ESCROW_PAYOUT_HELD" }),
    );
  });

  it("resolves a row whose id lives only on the Payment (pre-hook rows carry it in one place, not both)", async () => {
    setCandidates([
      candidate({ providerPayoutId: "777", transaction: null }),
    ]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(mockGetWiseTransferStatus).toHaveBeenCalledWith(expect.anything(), 777);
    expect(result).toMatchObject({ confirmed: 1 });
  });
});

/**
 * Gap 2, second half — before this, the candidate query required
 * `transaction.providerPayoutId != null`, so the rows most in need of rescue
 * were the exact rows it could not select.
 */
describe("reconcileEscrowWiseAmbiguousPayouts — rows stranded with NO provider id", () => {
  const strandedRow = { id: "pay-strand", payCycleId: "cycle-9" };

  it("SELECTS them: a dedicated query for escrow Wise SENT rows with no id on the Payment OR its transaction", async () => {
    setStranded([strandedRow]);
    await reconcileEscrowWiseAmbiguousPayouts();

    expect(mockPaymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "SENT",
          provider: "WISE",
          payCycle: { escrowReservation: { isNot: null } },
          providerPayoutId: null,
          OR: [{ transaction: { is: null } }, { transaction: { providerPayoutId: null } }],
        }),
      }),
    );
  });

  it("REPORTS them and NEVER acts: no ledger entry, no status write, counted in the result", async () => {
    setStranded([strandedRow, { id: "pay-strand-2", payCycleId: "cycle-9" }]);

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ strandedNoProviderId: 2, scanned: 0 });
    // The whole point: money whose fate is unknown is never guessed at.
    expect(mockPostLedgerEntry).not.toHaveBeenCalled();
    expect(mockPaymentUpdateMany).not.toHaveBeenCalled();
    expect(mockGetWiseTransferStatus).not.toHaveBeenCalled();
  });

  it("alerts ONCE per run (not once per row) with the derived Wise customerTransactionId for each", async () => {
    setStranded([strandedRow, { id: "pay-strand-2", payCycleId: "cycle-9" }]);

    await reconcileEscrowWiseAmbiguousPayouts();

    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "CRITICAL",
        code: "ESCROW_PAYOUT_HELD",
        context: expect.objectContaining({
          strandedCount: 2,
          stranded: [
            {
              paymentId: "pay-strand",
              payCycleId: "cycle-9",
              customerTransactionId: escrowWiseCustomerTransactionId("pay-strand"),
            },
            {
              paymentId: "pay-strand-2",
              payCycleId: "cycle-9",
              customerTransactionId: escrowWiseCustomerTransactionId("pay-strand-2"),
            },
          ],
        }),
      }),
    );
  });

  it("caps how many ids one alert enumerates, but reports the TRUE total", async () => {
    setStranded(
      Array.from({ length: 25 }, (_, i) => ({ id: `pay-${i}`, payCycleId: "cycle-9" })),
    );

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result.strandedNoProviderId).toBe(25);
    const alert = mockRecordAlert.mock.calls[0]![0] as {
      context: { strandedCount: number; shownCount: number; stranded: unknown[] };
    };
    expect(alert.context.strandedCount).toBe(25);
    expect(alert.context.shownCount).toBe(20);
    expect(alert.context.stranded).toHaveLength(20);
  });

  it("stays silent when there are none — no alert, no counter", async () => {
    setStranded([]);
    const result = await reconcileEscrowWiseAmbiguousPayouts();
    expect(result.strandedNoProviderId).toBe(0);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });

  it("does not let stranded rows starve the resolvable scan — separate queries, separate budgets", async () => {
    setCandidates([candidate()]);
    setStranded(Array.from({ length: 100 }, (_, i) => ({ id: `s-${i}`, payCycleId: "c" })));
    mockGetWiseTransferStatus.mockResolvedValue({ status: "outgoing_payment_sent" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 1, confirmed: 1, strandedNoProviderId: 100 });
  });
});

/**
 * C12 — a bounded query whose ordering key is unrelated to why rows enter the
 * set. The candidate pool SELF-REPLENISHES: a row that maps to neither
 * CONFIRMED nor FAILED is left exactly as found (`stillPending`), and
 * lib/payout/wise-batch.ts documents that `incoming_payment_waiting` maps back
 * to non-terminal SENT indefinitely. With `take: 100` and NO orderBy, Postgres
 * may return the SAME 100 unresolvable rows forever while a genuinely-delivered
 * payout ranked #101 never reaches `resolveConfirmed` — the only writer of the
 * deferred `escrow-payout:<paymentId>` PAYOUT ledger entry. Real cash leaves the
 * Wise balance and the reservation is never consumed.
 */
describe("reconcileEscrowWiseAmbiguousPayouts — starvation (C12)", () => {
  /** Oldest-sent-first, NULL sentAt first (those are the MOST stranded), id as
   *  the total-order tiebreak. */
  const EXPECTED_ORDER = [
    { sentAt: { sort: "asc", nulls: "first" } },
    { id: "asc" },
  ];

  it("orders the RESOLVABLE scan deterministically, oldest-sent-first", async () => {
    setCandidates([]);
    await reconcileEscrowWiseAmbiguousPayouts();

    const call = mockPaymentFindMany.mock.calls.find(([a]) => !isStrandedQuery(a));
    expect(call).toBeDefined();
    expect(call![0].orderBy).toEqual(EXPECTED_ORDER);
    // The cap is only safe BECAUSE the order is total — pin both together.
    expect(call![0].take).toBe(100);
  });

  it("orders the STRANDED report scan the same way", async () => {
    setStranded([]);
    await reconcileEscrowWiseAmbiguousPayouts();

    const call = mockPaymentFindMany.mock.calls.find(([a]) => isStrandedQuery(a));
    expect(call).toBeDefined();
    expect(call![0].orderBy).toEqual(EXPECTED_ORDER);
  });

  it("ALERTS when the whole per-run budget went to non-terminal rows (the starvation signal)", async () => {
    // 100 candidates, every one still moving at Wise → the run resolved
    // nothing, and any resolvable row past the cap is unreachable this tick.
    setCandidates(
      Array.from({ length: 100 }, (_, i) => candidate({ id: `pay-${i}` })),
    );
    setStranded([]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "processing" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result).toMatchObject({ scanned: 100, stillPending: 100, confirmed: 0 });
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "WARN",
        code: "ESCROW_PAYOUT_HELD",
        context: expect.objectContaining({
          maxPerRun: 100,
          stillPending: 100,
          scanned: 100,
        }),
      }),
    );
  });

  it("stays quiet when the budget was NOT saturated", async () => {
    setCandidates(
      Array.from({ length: 99 }, (_, i) => candidate({ id: `pay-${i}` })),
    );
    setStranded([]);
    mockGetWiseTransferStatus.mockResolvedValue({ status: "processing" });

    const result = await reconcileEscrowWiseAmbiguousPayouts();

    expect(result.stillPending).toBe(99);
    expect(mockRecordAlert).not.toHaveBeenCalled();
  });
});

/**
 * The stranded-row alert is only actionable if the customerTransactionId it
 * prints is the one Wise actually has. `customerTransactionIdFor` is private to
 * lib/payout/wise-payouts.ts (a file this change may not edit), so the helper is
 * duplicated — and pinned HERE against the real client's wire format.
 */
describe("escrowWiseCustomerTransactionId", () => {
  it("is a pure deterministic function of the payment id (UUID v4 shape, stable across calls)", () => {
    const a = escrowWiseCustomerTransactionId("pay-abc");
    expect(a).toBe(escrowWiseCustomerTransactionId("pay-abc"));
    expect(a).not.toBe(escrowWiseCustomerTransactionId("pay-abd"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("MATCHES the id the real Wise client puts on the wire (guards the duplication)", async () => {
    // Drive the ACTUAL client with a stubbed fetch and capture the transfer
    // create body. If wise-payouts.ts ever changes its derivation, this fails
    // instead of the alert quietly printing a key that finds nothing at Wise.
    vi.resetModules();
    vi.doUnmock("@/lib/payout/wise-payouts");
    const bodies: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        if (init?.body && u.includes("/v1/transfers")) bodies.push(String(init.body));
        const payload = u.includes("/accounts")
          ? { id: 1 }
          : u.includes("/quotes")
            ? { id: "q1", paymentOptions: [{ payIn: "BALANCE", disabled: false }] }
            : { id: 4242 };
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });

    try {
      const real = await vi.importActual<typeof import("@/lib/payout/wise-payouts")>(
        "@/lib/payout/wise-payouts",
      );
      await real.sendWisePayoutWithCredentials(
        { token: "t", profileId: 1, live: false },
        {
          paymentId: "pay-wire-check",
          recipientEmail: "c@example.com",
          recipientName: "Creator",
          amount: 10,
          currency: "USD",
        },
      );
      const transferBody = bodies.find((b) => b.includes("customerTransactionId"));
      expect(transferBody).toBeDefined();
      const sent = JSON.parse(transferBody!) as { customerTransactionId: string };
      expect(sent.customerTransactionId).toBe(
        escrowWiseCustomerTransactionId("pay-wire-check"),
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
