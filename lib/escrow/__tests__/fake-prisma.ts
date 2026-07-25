/**
 * A small in-memory fake Prisma client covering exactly the escrow* model
 * surface lib/escrow/* uses (plus $transaction / $executeRaw). NOT a test
 * file itself (no `.test.` in the name) — a shared helper imported by
 * ledger/reservation/account/debt tests.
 *
 * Why a fake instead of the repo's usual per-call jest.fn() mock choreography
 * (see lib/stripe/__tests__/connect-payouts-worker.test.ts): the ledger core
 * is genuinely stateful (buckets, versions, idempotency uniqueness, CAS
 * semantics) and its OWN correctness is what's under test. A real in-memory
 * store lets tests assert outcomes ("available is now 900, reserved is now
 * 400") instead of choreographing dozens of mockResolvedValueOnce calls, and
 * — critically — lets a test genuinely INTERLEAVE two operations (see
 * `ledger.test.ts`'s concurrent-posting case) by hooking a read to run a
 * second full operation to completion before the first one's write, which a
 * pure call-recorder mock cannot express at all.
 *
 * Mirrors real Prisma semantics that the code under test relies on:
 *   - `aggregate` sums return `null` (not 0) when nothing matches.
 *   - a unique-constraint violation throws an object shaped like
 *     Prisma.PrismaClientKnownRequestError (`{ code: "P2002" }, instanceof`
 *     matched via a real subclass) — lib/escrow/tx.ts's
 *     `isUniqueConstraintError` checks `instanceof Prisma.PrismaClientKnownRequestError`.
 *   - `updateMany` is a plain guarded count-of-matched-rows update — a WHERE
 *     clause that doesn't match the CURRENT row (checked generically, field
 *     by field, so it supports whatever CAS predicate a caller adds — e.g.
 *     round 2's `status`/`consumedCents`/`releasedCents` guards alongside
 *     `version`) returns `{ count: 0 }` and writes nothing.
 *   - every read returns a fresh shallow copy so callers can never mutate the
 *     store by mutating a returned object.
 */
import { Prisma } from "@prisma/client";
import type { PrismaTx } from "@/lib/escrow/tx";

export interface FakeEscrowAccountRow {
  id: string;
  brandId: string;
  currency: string;
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  /** BigInt — matches schema.prisma (verification round 1: widened from Int,
   * unbounded lifetime accumulators). */
  lifetimeDepositedCents: bigint;
  lifetimePaidOutCents: bigint;
  status: "ACTIVE" | "FROZEN";
  version: number;
  /** Round 2 (H11). */
  providerEnvironment: "SANDBOX" | "LIVE";
  /** Round 2 (H4) — cached sum of OPEN EscrowBrandDebt.amountCents. */
  outstandingDebtCents: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface FakeEscrowLedgerEntryRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  type: string;
  amountCents: number;
  currency: string;
  /** Round 2 (H11) — denormalized from the account at write time. */
  providerEnvironment: "SANDBOX" | "LIVE";
  balanceAfterCents: number;
  refType: string | null;
  refId: string | null;
  idempotencyKey: string;
  memo: string | null;
  createdById: string | null;
  createdAt: Date;
}

export interface FakeEscrowReservationRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  payCycleId: string;
  amountCents: number;
  consumedCents: number;
  releasedCents: number;
  status: "OPEN" | "CONSUMED" | "RELEASED";
  createdAt: Date;
  resolvedAt: Date | null;
}

/** Round 2 (M2). */
export interface FakeEscrowReservationReleaseEventRow {
  id: string;
  reservationId: string;
  idempotencyKey: string;
  amountCents: number;
  refType: string | null;
  refId: string | null;
  createdAt: Date;
}

/** Round 2 (H4), round 3 (B2: sourceIdempotencyKey). */
export interface FakeEscrowBrandDebtRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  sourceIdempotencyKey: string;
  amountCents: number;
  repaidCents: number;
  status: "OPEN" | "RESOLVED";
  reason: string | null;
  refType: string | null;
  refId: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

/** U6 fast-follow (H12) — the second-approver proposal queue. */
export interface FakeEscrowAdjustmentProposalRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  action: "ADJUSTMENT" | "UNFREEZE";
  amountCents: number;
  reason: string;
  proposedByUserId: string;
  approvedByUserId: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED";
  createdAt: Date;
  resolvedAt: Date | null;
}

/** Pay stack 3 — the settlement-keyed reservation (parallel to
 * FakeEscrowReservationRow but keyed by settlementId instead of payCycleId).
 * Backs lib/escrow/maturity-reservation.ts's consume/reverse primitives and is
 * folded into computeDerivedBalances's reservedCents replay. */
export interface FakeEscrowMaturityReservationRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  settlementId: string;
  amountCents: number;
  consumedCents: number;
  releasedCents: number;
  status: "OPEN" | "CONSUMED" | "RELEASED";
  createdAt: Date;
  resolvedAt: Date | null;
}

/** Pay stack 3 — a maturity-window payout row (the maturity equivalent of a
 * Payment). Only the columns lib/escrow/maturity-dispatch.ts reads/writes are
 * modeled; `amount` is stored as a plain number (toNum passes it through). */
/** The maturity twin of FakeEscrowReservationReleaseEventRow — release's own
 * idempotency record (a release writes no ledger row to dedupe against). */
export interface FakeEscrowMaturityReservationReleaseEventRow {
  id: string;
  maturityReservationId: string;
  idempotencyKey: string;
  amountCents: number;
  refType: string | null;
  refId: string | null;
  createdAt: Date;
}

/** Minimal PayCycleMaturitySettlement row — only the fields the leftover
 * classifier and the HELD-provenance paths read. */
export interface FakeMaturitySettlementRow {
  id: string;
  status: string;
  heldReason: string | null;
  heldAt: Date | null;
}

export interface FakeMaturityPaymentRow {
  id: string;
  settlementId: string;
  brandId: string | null;
  creatorId: string | null;
  amount: number;
  currency: string;
  method: string | null;
  provider: string | null;
  providerPayoutId: string | null;
  status: "PENDING" | "APPROVED" | "SENT" | "CONFIRMED" | "FAILED";
  recipientFingerprint: string | null;
  failureReason: string | null;
  sentAt: Date | null;
  // Rolling-settlement provenance marker (Boolean?): true = escrow-funded at
  // materialisation, false = off-escrow, null = legacy pre-marker row.
  escrowBacked: boolean | null;
  createdAt: Date;
}

/** Pay stack 3 — the provider-call audit row (parallel to PaymentTransaction),
 * keyed 1:1 by maturityPaymentId. */
export interface FakeMaturityPaymentTransactionRow {
  id: string;
  maturityPaymentId: string;
  provider: string;
  providerPayoutId: string;
  providerStatus: string;
  responsePayload: object | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The escrow payout EMERGENCY STOP singleton row (id is always "default"). */
export interface FakeEscrowKillSwitchRow {
  id: string;
  engaged: boolean;
  reason: string | null;
  engagedBy: string | null;
  engagedAt: Date | null;
  updatedAt: Date;
}

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

/**
 * Thrown when a lock-requiring escrow write runs in a transaction that never
 * acquired the matching `escrow-account:<id>` advisory lock.
 *
 * This is the whole point of the lock-discipline layer below. Before it, the
 * fake's `$executeRaw` was a bare `return 0` that recorded nothing, so
 * `acquireEscrowAccountLock` was a silent no-op in EVERY escrow test — deleting
 * the lock acquisition outright would have left the entire suite green. A money
 * path whose concurrency guard cannot be observed by any test is a guard
 * nobody is actually testing.
 */
export class UnlockedEscrowWriteError extends Error {
  constructor(operation: string, expectedKey: string, held: readonly string[]) {
    super(
      `[fake-prisma] LOCK DISCIPLINE VIOLATION: ${operation} ran WITHOUT the advisory lock ` +
        `${expectedKey}. Locks held by this transaction: ${
          held.length ? held.join(", ") : "(none)"
        }. Every bucket-mutating escrow write must run inside a transaction whose FIRST ` +
        `statement is acquireEscrowAccountLock(tx, escrowAccountId) — see lib/escrow/tx.ts.`,
    );
    this.name = "UnlockedEscrowWriteError";
    Object.setPrototypeOf(this, UnlockedEscrowWriteError.prototype);
  }
}

/**
 * Extract the advisory-lock KEY from the `Prisma.sql` template that
 * lib/escrow/tx.ts / disburse-lock.ts pass to `$executeRaw`:
 *
 *   Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
 *
 * The key is the single interpolated value. Returns null for any other raw
 * statement, so a non-lock `$executeRaw` is recorded as nothing rather than
 * being mistaken for a lock.
 */
function extractLockKey(arg: unknown): string | null {
  if (!arg || typeof arg !== "object") return null;
  const sql = arg as { strings?: readonly string[]; values?: readonly unknown[] };
  const text = Array.isArray(sql.strings) ? sql.strings.join("") : "";
  if (!text.includes("pg_advisory_xact_lock")) return null;
  const key = sql.values?.[0];
  return typeof key === "string" ? key : null;
}

function escrowAccountLockKey(escrowAccountId: string): string {
  return `escrow-account:${escrowAccountId}`;
}

/** Generic CAS predicate check: every key in `where` (besides `id`) must
 * strictly equal the CURRENT row's value. Supports any combination of guard
 * fields (version, status, consumedCents, releasedCents, ...) uniformly, plus a
 * Prisma `{ in: [...] }` membership predicate (pay stack 3's
 * claimMaturityPayment CASes on `status: { in: ["PENDING","APPROVED"] }`). */
function matchesWhere(row: object, where: Record<string, unknown>): boolean {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(where)) {
    if (key === "id" || value === undefined) continue;
    if (value !== null && typeof value === "object" && "in" in (value as object)) {
      const members = (value as { in: unknown[] }).in;
      if (!members.includes(target[key])) return false;
      continue;
    }
    if (target[key] !== value) return false;
  }
  return true;
}

function applyUpdateData(row: object, data: Record<string, unknown>): void {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && "increment" in (value as object)) {
      const inc = (value as { increment: unknown }).increment;
      const current = target[key];
      // BigInt fields (lifetimeDepositedCents/lifetimePaidOutCents) increment
      // with a BigInt delta; every other numeric field increments with a
      // plain number. Mixing the two throws at the JS `+` operator, so branch
      // on the CURRENT stored value's actual runtime type.
      target[key] =
        typeof current === "bigint" ? current + (inc as bigint) : (current as number) + (inc as number);
    } else {
      target[key] = value;
    }
  }
}

export function createFakePrisma() {
  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_${idCounter}`;
  };

  // ─── Advisory-lock observability (see `$executeRaw` below) ─────────────
  /** Every advisory-lock key acquired, in order, across the whole fake. */
  const lockLog: string[] = [];
  /** One entry per transaction: the keys that transaction acquired, in order. */
  const txLockScopes: string[][] = [];
  /** Locks held by the transaction currently executing; null outside a tx. */
  let currentTxLocks: string[] | null = null;
  /**
   * When true, a bucket-mutating escrow write that runs without the matching
   * `escrow-account:<id>` lock THROWS `UnlockedEscrowWriteError`.
   *
   * OPT-IN (default off) on purpose. Turning it on globally would fail suites
   * for reasons that are about TEST SETUP rather than production lock
   * discipline — several existing suites drive `postLedgerEntryInTx` with a
   * hand-rolled tx double, or seed rows through the delegates directly,
   * neither of which goes anywhere near `acquireEscrowAccountLock`. Those are
   * not lock bugs, and making them fail would say nothing true. The suite that
   * DOES exercise the real entrypoints (advisory-lock.test.ts) turns it on, so
   * the enforcement is real where it is meaningful.
   */
  let lockEnforcement = false;

  /** Assert the current tx holds `escrow-account:<escrowAccountId>`. */
  const requireAccountLock = (operation: string, escrowAccountId: string | undefined): void => {
    if (!lockEnforcement) return;
    if (!escrowAccountId) return;
    const expected = escrowAccountLockKey(escrowAccountId);
    const held = currentTxLocks ?? [];
    if (!held.includes(expected)) {
      throw new UnlockedEscrowWriteError(operation, expected, held);
    }
  };

  const accounts = new Map<string, FakeEscrowAccountRow>();
  const accountsByBrand = new Map<string, string>();
  const ledgerEntries = new Map<string, FakeEscrowLedgerEntryRow>();
  const ledgerByIdemKey = new Map<string, string>();
  const reservations = new Map<string, FakeEscrowReservationRow>();
  const reservationsByPayCycle = new Map<string, string>();
  const releaseEvents = new Map<string, FakeEscrowReservationReleaseEventRow>();
  const releaseEventsByIdemKey = new Map<string, string>();
  const brandDebts = new Map<string, FakeEscrowBrandDebtRow>();
  const brandDebtsBySourceKey = new Map<string, string>();
  const adjustmentProposals = new Map<string, FakeEscrowAdjustmentProposalRow>();
  // Pay stack 3 stores.
  const maturityReservations = new Map<string, FakeEscrowMaturityReservationRow>();
  const maturityReservationsBySettlement = new Map<string, string>();
  const maturityReleaseEvents = new Map<string, FakeEscrowMaturityReservationReleaseEventRow>();
  const maturityReleaseEventsByIdemKey = new Map<string, string>();
  const maturitySettlements = new Map<string, FakeMaturitySettlementRow>();
  const maturityPayments = new Map<string, FakeMaturityPaymentRow>();
  const maturityPaymentTransactions = new Map<string, FakeMaturityPaymentTransactionRow>();
  const maturityPaymentTransactionsByPayment = new Map<string, string>();
  const killSwitchRows = new Map<string, FakeEscrowKillSwitchRow>();

  const escrowAccount = {
    async findUnique({ where }: { where: { id?: string; brandId?: string } }) {
      if (where.id) {
        const row = accounts.get(where.id);
        return row ? { ...row } : null;
      }
      if (where.brandId) {
        const id = accountsByBrand.get(where.brandId);
        return id ? { ...accounts.get(id)! } : null;
      }
      throw new Error("fake escrowAccount.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string; brandId?: string } }) {
      const row = await escrowAccount.findUnique(args);
      if (!row) throw new Error("fake escrowAccount.findUniqueOrThrow: not found");
      return row;
    },
    async create({
      data,
    }: {
      data: Partial<FakeEscrowAccountRow> & { brandId: string };
    }): Promise<FakeEscrowAccountRow> {
      if (accountsByBrand.has(data.brandId)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeEscrowAccountRow = {
        id: nextId("acct"),
        brandId: data.brandId,
        currency: data.currency ?? "USD",
        availableCents: data.availableCents ?? 0,
        pendingCents: data.pendingCents ?? 0,
        reservedCents: data.reservedCents ?? 0,
        lifetimeDepositedCents: data.lifetimeDepositedCents ?? BigInt(0),
        lifetimePaidOutCents: data.lifetimePaidOutCents ?? BigInt(0),
        status: data.status ?? "ACTIVE",
        version: data.version ?? 0,
        providerEnvironment: data.providerEnvironment ?? "LIVE",
        outstandingDebtCents: data.outstandingDebtCents ?? 0,
        createdAt: now,
        updatedAt: now,
      };
      accounts.set(row.id, row);
      accountsByBrand.set(row.brandId, row.id);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      // THE bucket-mutating write — availableCents / reservedCents /
      // pendingCents / lifetime* / status / version all land here. This is
      // exactly what acquireEscrowAccountLock exists to serialize.
      requireAccountLock("escrowAccount.updateMany", where.id);
      const row = accounts.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      row.updatedAt = new Date();
      return { count: 1 };
    },
  };

  const escrowLedgerEntry = {
    async findUnique({ where }: { where: { idempotencyKey?: string } }) {
      if (where.idempotencyKey) {
        const id = ledgerByIdemKey.get(where.idempotencyKey);
        return id ? { ...ledgerEntries.get(id)! } : null;
      }
      throw new Error("fake escrowLedgerEntry.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { idempotencyKey?: string } }) {
      const row = await escrowLedgerEntry.findUnique(args);
      if (!row) throw new Error("fake escrowLedgerEntry.findUniqueOrThrow: not found");
      return row;
    },
    /**
     * Provenance scan — `{ refType, refId, type: { in: [...] } }`. Backs
     * lib/escrow/maturity-dispatch.ts's per-payment leg count, which derives a
     * maturity payment's CURRENT escrow-funded state (and its next
     * attempt-scoped idempotency key) from the ledger itself rather than from
     * a fixed key. Deliberately key-AGNOSTIC, exactly like production: legacy
     * un-suffixed entries carry the same refType/refId and must still count.
     */
    async findMany({
      where,
    }: {
      where?: {
        escrowAccountId?: string;
        refType?: string | null;
        refId?: string | null;
        type?: { in: string[] } | string;
      };
      select?: unknown;
      orderBy?: unknown;
    } = {}) {
      const out: FakeEscrowLedgerEntryRow[] = [];
      for (const e of ledgerEntries.values()) {
        if (where?.escrowAccountId && e.escrowAccountId !== where.escrowAccountId) continue;
        if (where?.refType !== undefined && e.refType !== where.refType) continue;
        if (where?.refId !== undefined && e.refId !== where.refId) continue;
        if (typeof where?.type === "string" && e.type !== where.type) continue;
        if (where?.type && typeof where.type === "object" && !where.type.in.includes(e.type)) {
          continue;
        }
        out.push({ ...e });
      }
      out.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return out;
    },
    async create({
      data,
    }: {
      data: Omit<FakeEscrowLedgerEntryRow, "id" | "createdAt">;
    }): Promise<FakeEscrowLedgerEntryRow> {
      // The ledger append. postLedgerEntryInTx reads the account, computes
      // balanceAfterCents from it, and writes both — a count-and-write that is
      // only safe under the account lock.
      requireAccountLock("escrowLedgerEntry.create", data.escrowAccountId);
      if (ledgerByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const row: FakeEscrowLedgerEntryRow = { id: nextId("led"), createdAt: new Date(), ...data };
      ledgerEntries.set(row.id, row);
      ledgerByIdemKey.set(row.idempotencyKey, row.id);
      return { ...row };
    },
    async aggregate({
      where,
    }: {
      where: { escrowAccountId: string; currency?: string; type?: { in: string[] } };
    }) {
      let sum = 0;
      let matched = 0;
      for (const e of ledgerEntries.values()) {
        if (e.escrowAccountId !== where.escrowAccountId) continue;
        if (where.currency && e.currency !== where.currency) continue;
        if (where.type && !where.type.in.includes(e.type)) continue;
        sum += e.amountCents;
        matched += 1;
      }
      return { _sum: { amountCents: matched === 0 ? null : sum } };
    },
  };

  const escrowReservation = {
    async findUnique({ where }: { where: { id?: string; payCycleId?: string } }) {
      if (where.id) {
        const row = reservations.get(where.id);
        return row ? { ...row } : null;
      }
      if (where.payCycleId) {
        const id = reservationsByPayCycle.get(where.payCycleId);
        return id ? { ...reservations.get(id)! } : null;
      }
      throw new Error("fake escrowReservation.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string; payCycleId?: string } }) {
      const row = await escrowReservation.findUnique(args);
      if (!row) throw new Error("fake escrowReservation.findUniqueOrThrow: not found");
      return row;
    },
    async findMany({ where }: { where?: { escrowAccountId?: string } }) {
      const out: FakeEscrowReservationRow[] = [];
      for (const r of reservations.values()) {
        if (where?.escrowAccountId && r.escrowAccountId !== where.escrowAccountId) continue;
        out.push({ ...r });
      }
      return out;
    },
    async create({
      data,
    }: {
      data: { escrowAccountId: string; brandId: string; payCycleId: string; amountCents: number };
    }): Promise<FakeEscrowReservationRow> {
      if (reservationsByPayCycle.has(data.payCycleId)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeEscrowReservationRow = {
        id: nextId("resv"),
        escrowAccountId: data.escrowAccountId,
        brandId: data.brandId,
        payCycleId: data.payCycleId,
        amountCents: data.amountCents,
        consumedCents: 0,
        releasedCents: 0,
        status: "OPEN",
        createdAt: now,
        resolvedAt: null,
      };
      reservations.set(row.id, row);
      reservationsByPayCycle.set(row.payCycleId, row.id);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const row = reservations.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
  };

  const escrowReservationReleaseEvent = {
    async findUnique({ where }: { where: { idempotencyKey?: string } }) {
      if (where.idempotencyKey) {
        const id = releaseEventsByIdemKey.get(where.idempotencyKey);
        return id ? { ...releaseEvents.get(id)! } : null;
      }
      throw new Error("fake escrowReservationReleaseEvent.findUnique: unsupported where");
    },
    async create({
      data,
    }: {
      data: Omit<FakeEscrowReservationReleaseEventRow, "id" | "createdAt">;
    }): Promise<FakeEscrowReservationReleaseEventRow> {
      if (releaseEventsByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const row: FakeEscrowReservationReleaseEventRow = {
        id: nextId("rele"),
        createdAt: new Date(),
        ...data,
      };
      releaseEvents.set(row.id, row);
      releaseEventsByIdemKey.set(row.idempotencyKey, row.id);
      return { ...row };
    },
  };

  const escrowBrandDebt = {
    async findUnique({ where }: { where: { id?: string; sourceIdempotencyKey?: string } }) {
      if (where.id) {
        const row = brandDebts.get(where.id);
        return row ? { ...row } : null;
      }
      if (where.sourceIdempotencyKey) {
        const id = brandDebtsBySourceKey.get(where.sourceIdempotencyKey);
        return id ? { ...brandDebts.get(id)! } : null;
      }
      throw new Error("fake escrowBrandDebt.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string; sourceIdempotencyKey?: string } }) {
      const row = await escrowBrandDebt.findUnique(args);
      if (!row) throw new Error("fake escrowBrandDebt.findUniqueOrThrow: not found");
      return row;
    },
    async create({
      data,
    }: {
      data: Partial<FakeEscrowBrandDebtRow> & {
        escrowAccountId: string;
        brandId: string;
        sourceIdempotencyKey: string;
      };
    }): Promise<FakeEscrowBrandDebtRow> {
      if (brandDebtsBySourceKey.has(data.sourceIdempotencyKey)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeEscrowBrandDebtRow = {
        id: nextId("debt"),
        escrowAccountId: data.escrowAccountId,
        brandId: data.brandId,
        sourceIdempotencyKey: data.sourceIdempotencyKey,
        amountCents: data.amountCents ?? 0,
        repaidCents: data.repaidCents ?? 0,
        status: data.status ?? "OPEN",
        reason: data.reason ?? null,
        refType: data.refType ?? null,
        refId: data.refId ?? null,
        createdAt: now,
        resolvedAt: null,
      };
      brandDebts.set(row.id, row);
      brandDebtsBySourceKey.set(row.sourceIdempotencyKey, row.id);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const row = brandDebts.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
  };

  const escrowAdjustmentProposal = {
    async findUnique({ where }: { where: { id?: string } }) {
      if (where.id) {
        const row = adjustmentProposals.get(where.id);
        return row ? { ...row } : null;
      }
      throw new Error("fake escrowAdjustmentProposal.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: { where: { id?: string } }) {
      const row = await escrowAdjustmentProposal.findUnique(args);
      if (!row) throw new Error("fake escrowAdjustmentProposal.findUniqueOrThrow: not found");
      return row;
    },
    async findMany({
      where,
      orderBy,
    }: {
      where?: { escrowAccountId?: string; brandId?: string; status?: string };
      orderBy?: { createdAt?: "asc" | "desc" };
    } = {}) {
      let out = [...adjustmentProposals.values()];
      if (where?.escrowAccountId) out = out.filter((p) => p.escrowAccountId === where.escrowAccountId);
      if (where?.brandId) out = out.filter((p) => p.brandId === where.brandId);
      if (where?.status) out = out.filter((p) => p.status === where.status);
      if (orderBy?.createdAt) {
        const dir = orderBy.createdAt === "asc" ? 1 : -1;
        out.sort((a, b) => dir * (a.createdAt.getTime() - b.createdAt.getTime()));
      }
      return out.map((p) => ({ ...p }));
    },
    async create({
      data,
    }: {
      data: Partial<FakeEscrowAdjustmentProposalRow> & {
        escrowAccountId: string;
        brandId: string;
        reason: string;
        proposedByUserId: string;
      };
    }): Promise<FakeEscrowAdjustmentProposalRow> {
      const now = new Date();
      const row: FakeEscrowAdjustmentProposalRow = {
        id: nextId("prop"),
        escrowAccountId: data.escrowAccountId,
        brandId: data.brandId,
        action: data.action ?? "ADJUSTMENT",
        amountCents: data.amountCents ?? 0,
        reason: data.reason,
        proposedByUserId: data.proposedByUserId,
        approvedByUserId: data.approvedByUserId ?? null,
        status: data.status ?? "PENDING",
        createdAt: now,
        resolvedAt: null,
      };
      adjustmentProposals.set(row.id, row);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const row = adjustmentProposals.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
  };

  // Pay stack 3: a real settlement-keyed reservation store (parallel to
  // escrowReservation, keyed by settlementId). computeDerivedBalances
  // (lib/escrow/ledger.ts) folds findMany's rows into the SAME reservedCents
  // replay as escrowReservation; the maturity consume/reverse primitives in
  // lib/escrow/maturity-reservation.ts create/CAS them. An empty store still
  // returns [] from findMany (a brand who never touched a maturity settlement),
  // so suites that don't exercise pay stack 3 see identical behavior to before.
  /**
   * Hydrate the `settlement` relation (and its nested `payments`) when a
   * caller's `select` asks for it — what `lib/escrow/maturity-leftover.ts`
   * needs in order to tell a stranded reservation from one an in-flight payout
   * still owns. Without this the classifier would see `settlement: undefined`
   * on every row, read that as "settlement missing", and never return
   * RELEASABLE — the tests would pass for entirely the wrong reason.
   */
  const withSettlementRelation = (
    row: FakeEscrowMaturityReservationRow,
    select: Record<string, unknown> | undefined,
  ) => {
    if (!select || !("settlement" in select) || !select.settlement) return { ...row };
    const settlement = maturitySettlements.get(row.settlementId) ?? null;
    return {
      ...row,
      settlement: settlement
        ? {
            ...settlement,
            payments: [...maturityPayments.values()]
              .filter((p) => p.settlementId === row.settlementId)
              .map((p) => ({ ...p })),
          }
        : null,
    };
  };

  const escrowMaturityReservation = {
    async findUnique({
      where,
      select,
    }: {
      where: { id?: string; settlementId?: string };
      select?: Record<string, unknown>;
    }) {
      if (where.id) {
        const row = maturityReservations.get(where.id);
        return row ? withSettlementRelation(row, select) : null;
      }
      if (where.settlementId) {
        const id = maturityReservationsBySettlement.get(where.settlementId);
        const row = id ? maturityReservations.get(id) : undefined;
        return row ? withSettlementRelation(row, select) : null;
      }
      throw new Error("fake escrowMaturityReservation.findUnique: unsupported where");
    },
    async findUniqueOrThrow(args: {
      where: { id?: string; settlementId?: string };
      select?: Record<string, unknown>;
    }) {
      const row = await escrowMaturityReservation.findUnique(args);
      if (!row) throw new Error("fake escrowMaturityReservation.findUniqueOrThrow: not found");
      return row;
    },
    async findMany({
      where,
      select,
    }: {
      where?: { escrowAccountId?: string; status?: string };
      select?: Record<string, unknown>;
    } = {}) {
      const out: ReturnType<typeof withSettlementRelation>[] = [];
      for (const r of maturityReservations.values()) {
        if (where?.escrowAccountId && r.escrowAccountId !== where.escrowAccountId) continue;
        if (where?.status && r.status !== where.status) continue;
        out.push(withSettlementRelation(r, select));
      }
      return out;
    },
    async create({
      data,
    }: {
      data: { escrowAccountId: string; brandId: string; settlementId: string; amountCents: number };
    }): Promise<FakeEscrowMaturityReservationRow> {
      if (maturityReservationsBySettlement.has(data.settlementId)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeEscrowMaturityReservationRow = {
        id: nextId("mresv"),
        escrowAccountId: data.escrowAccountId,
        brandId: data.brandId,
        settlementId: data.settlementId,
        amountCents: data.amountCents,
        consumedCents: 0,
        releasedCents: 0,
        status: "OPEN",
        createdAt: now,
        resolvedAt: null,
      };
      maturityReservations.set(row.id, row);
      maturityReservationsBySettlement.set(row.settlementId, row.id);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const row = maturityReservations.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
  };

  const escrowMaturityReservationReleaseEvent = {
    async findUnique({ where }: { where: { idempotencyKey?: string } }) {
      if (where.idempotencyKey) {
        const id = maturityReleaseEventsByIdemKey.get(where.idempotencyKey);
        return id ? { ...maturityReleaseEvents.get(id)! } : null;
      }
      throw new Error(
        "fake escrowMaturityReservationReleaseEvent.findUnique: unsupported where",
      );
    },
    async create({
      data,
    }: {
      data: Omit<FakeEscrowMaturityReservationReleaseEventRow, "id" | "createdAt">;
    }): Promise<FakeEscrowMaturityReservationReleaseEventRow> {
      if (maturityReleaseEventsByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const row: FakeEscrowMaturityReservationReleaseEventRow = {
        id: nextId("mrele"),
        createdAt: new Date(),
        ...data,
      };
      maturityReleaseEvents.set(row.id, row);
      maturityReleaseEventsByIdemKey.set(row.idempotencyKey, row.id);
      return { ...row };
    },
  };

  const payCycleMaturitySettlement = {
    async findUnique({ where }: { where: { id: string } }) {
      const row = maturitySettlements.get(where.id);
      return row ? { ...row } : null;
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = maturitySettlements.get(where.id);
      if (!row) throw new Error("fake payCycleMaturitySettlement.update: not found");
      applyUpdateData(row, data);
      return { ...row };
    },
  };

  // Pay stack 3: a maturity-payment store — the maturity-window payout rows the
  // dispatch primitives (lib/escrow/maturity-dispatch.ts) claim/revert/
  // fingerprint. Only the delegate methods those helpers call are modeled.
  const payCycleMaturityPayment = {
    async findUnique({ where }: { where: { id: string }; select?: unknown }) {
      const row = maturityPayments.get(where.id);
      return row ? { ...row } : null;
    },
    async findFirst({ where }: { where: { id?: string; brandId?: string }; include?: unknown }) {
      for (const r of maturityPayments.values()) {
        if (where.id && r.id !== where.id) continue;
        if (where.brandId && r.brandId !== where.brandId) continue;
        return { ...r };
      }
      return null;
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = maturityPayments.get(where.id);
      if (!row) throw new Error("fake payCycleMaturityPayment.update: not found");
      applyUpdateData(row, data);
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) {
      const row = maturityPayments.get(where.id);
      if (!row) return { count: 0 };
      if (!matchesWhere(row, where)) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
    // Test-only seed helper (never called by production code — the real table
    // is populated by settleCycleMaturity, out of scope for these suites).
    async create({ data }: { data: Partial<FakeMaturityPaymentRow> & { id: string; settlementId: string } }) {
      const now = new Date();
      const row: FakeMaturityPaymentRow = {
        id: data.id,
        settlementId: data.settlementId,
        brandId: data.brandId ?? null,
        creatorId: data.creatorId ?? null,
        amount: data.amount ?? 0,
        currency: data.currency ?? "USD",
        method: data.method ?? null,
        provider: data.provider ?? null,
        providerPayoutId: data.providerPayoutId ?? null,
        status: data.status ?? "PENDING",
        recipientFingerprint: data.recipientFingerprint ?? null,
        failureReason: data.failureReason ?? null,
        sentAt: data.sentAt ?? null,
        // Preserve an explicit false; default to null (legacy) when unspecified.
        escrowBacked: data.escrowBacked ?? null,
        createdAt: now,
      };
      maturityPayments.set(row.id, row);
      return { ...row };
    },
  };

  const payCycleMaturityPaymentTransaction = {
    async findUnique({ where }: { where: { maturityPaymentId: string } }) {
      const id = maturityPaymentTransactionsByPayment.get(where.maturityPaymentId);
      return id ? { ...maturityPaymentTransactions.get(id)! } : null;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { maturityPaymentId: string };
      create: Partial<FakeMaturityPaymentTransactionRow> & {
        maturityPaymentId: string;
        provider: string;
        providerPayoutId: string;
        providerStatus: string;
      };
      update: Partial<FakeMaturityPaymentTransactionRow>;
    }) {
      const existingId = maturityPaymentTransactionsByPayment.get(where.maturityPaymentId);
      if (existingId) {
        const row = maturityPaymentTransactions.get(existingId)!;
        applyUpdateData(row, update as Record<string, unknown>);
        row.updatedAt = new Date();
        return { ...row };
      }
      const now = new Date();
      const row: FakeMaturityPaymentTransactionRow = {
        id: nextId("mtx"),
        maturityPaymentId: create.maturityPaymentId,
        provider: create.provider,
        providerPayoutId: create.providerPayoutId,
        providerStatus: create.providerStatus,
        responsePayload: create.responsePayload ?? null,
        createdAt: now,
        updatedAt: now,
      };
      maturityPaymentTransactions.set(row.id, row);
      maturityPaymentTransactionsByPayment.set(row.maturityPaymentId, row.id);
      return { ...row };
    },
  };

  /** The escrow payout EMERGENCY STOP singleton (lib/escrow/kill-switch.ts).
   *  Absent by default — which the production module reads as DISENGAGED, so
   *  every existing suite behaves exactly as it did before the switch existed.
   *  Seed via `setKillSwitch(...)` below. */
  const escrowKillSwitch = {
    async findUnique({ where }: { where: { id: string } }) {
      const row = killSwitchRows.get(where.id);
      return row ? { ...row } : null;
    },
    async upsert({
      where,
      create,
      update,
    }: {
      where: { id: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) {
      const existing = killSwitchRows.get(where.id);
      if (existing) {
        applyUpdateData(existing, update);
        existing.updatedAt = new Date();
        return { ...existing };
      }
      const row = {
        id: where.id,
        engaged: false,
        reason: null,
        engagedBy: null,
        engagedAt: null,
        updatedAt: new Date(),
        ...create,
      } as FakeEscrowKillSwitchRow;
      killSwitchRows.set(row.id, row);
      return { ...row };
    },
  };

  // Named separately (rather than `typeof client` inline below) to avoid the
  // classic circular-self-reference TS error for an object literal whose own
  // method signature refers to the literal's own type.
  interface FakeClient {
    escrowAccount: typeof escrowAccount;
    escrowLedgerEntry: typeof escrowLedgerEntry;
    escrowReservation: typeof escrowReservation;
    escrowReservationReleaseEvent: typeof escrowReservationReleaseEvent;
    escrowBrandDebt: typeof escrowBrandDebt;
    escrowAdjustmentProposal: typeof escrowAdjustmentProposal;
    escrowMaturityReservation: typeof escrowMaturityReservation;
    escrowMaturityReservationReleaseEvent: typeof escrowMaturityReservationReleaseEvent;
    payCycleMaturitySettlement: typeof payCycleMaturitySettlement;
    payCycleMaturityPayment: typeof payCycleMaturityPayment;
    payCycleMaturityPaymentTransaction: typeof payCycleMaturityPaymentTransaction;
    escrowKillSwitch: typeof escrowKillSwitch;
    $transaction<T>(fn: (tx: FakeClient) => Promise<T>, options?: unknown): Promise<T>;
    $executeRaw(...args: unknown[]): Promise<number>;
  }

  const client: FakeClient = {
    escrowAccount,
    escrowLedgerEntry,
    escrowReservation,
    escrowReservationReleaseEvent,
    escrowBrandDebt,
    escrowAdjustmentProposal,
    escrowMaturityReservation,
    escrowMaturityReservationReleaseEvent,
    payCycleMaturitySettlement,
    payCycleMaturityPayment,
    payCycleMaturityPaymentTransaction,
    escrowKillSwitch,
    async $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T> {
      // The `options` (maxWait/timeout/isolationLevel — round 2, M6/M7) arg
      // is accepted and ignored: the fake is single-process/in-memory, so
      // there is nothing for isolation-level semantics to act on, and no
      // real wait/timeout ever occurs.
      //
      // LOCK SCOPE: a nested $transaction REUSES the enclosing scope rather
      // than opening a new one, mirroring `pg_advisory_xact_lock`'s real
      // semantics — locks stack within one transaction and all release
      // together at COMMIT/ROLLBACK.
      if (currentTxLocks !== null) return fn(client);
      const locks: string[] = [];
      currentTxLocks = locks;
      txLockScopes.push(locks);
      try {
        return await fn(client);
      } finally {
        currentTxLocks = null;
      }
    },
    // Records advisory-lock acquisitions instead of silently swallowing them.
    //
    // This used to be a bare `return 0`, which made `acquireEscrowAccountLock`
    // an unobservable no-op in EVERY escrow suite: deleting the lock entirely
    // left the whole suite green, so no test could tell "locked" from "not
    // locked" — precisely the class of bug that only ever shows up under real
    // contention, in a money path. Now the key and its ORDER are facts a test
    // can assert (`lockLog`, `txLockScopes`), and `lockEnforcement` turns a
    // bucket write that skipped its lock into a loud failure.
    //
    // Still a no-op in the SERIALIZATION sense — the fake is single-process, so
    // there is nothing to actually block on. Genuine serialization is proved
    // against real Postgres in integration/escrow-advisory-lock.integration.test.ts.
    async $executeRaw(...args: unknown[]) {
      const key = extractLockKey(args[0]);
      if (key !== null) {
        lockLog.push(key);
        if (currentTxLocks) currentTxLocks.push(key);
      }
      return 0;
    },
  };

  return {
    client,
    // The SAME object as `client`, viewed as the production `PrismaTx` type
    // (which — like the repo's existing PrismaTx idiom in
    // lib/stripe/connect-payouts-worker.ts — is `Omit<typeof prisma, ...>`,
    // i.e. the FULL generated client surface). The fake only ever implements
    // the escrow delegates + $transaction/$executeRaw actually used by
    // lib/escrow/*, so this is an intentional, single, well-contained cast —
    // NOT a claim that the fake satisfies the full Prisma client shape.
    // Reassigning a method on `client` (the interleaving-hook tests) is
    // reassigning the SAME object `tx` points at, so both stay in sync.
    tx: client as unknown as PrismaTx,
    // ─── Advisory-lock observability ───────────────────────────────────
    /** Every advisory-lock key acquired, in order. Assert BOTH the key and
     *  its position — a lock taken after the read it is meant to protect is
     *  as broken as no lock at all. */
    lockLog,
    /** Per-transaction lock keys, in acquisition order. */
    txLockScopes,
    /** Turn the fail-loud unlocked-write guard on/off (default off). */
    setLockEnforcement(on: boolean) {
      lockEnforcement = on;
    },
    /** Seed the EMERGENCY STOP singleton. Pass null to remove the row (which
     *  the production module reads as DISENGAGED). */
    setKillSwitch(state: Partial<FakeEscrowKillSwitchRow> | null) {
      if (state === null) {
        killSwitchRows.clear();
        return;
      }
      killSwitchRows.set("default", {
        id: "default",
        engaged: false,
        reason: null,
        engagedBy: null,
        engagedAt: null,
        updatedAt: new Date(),
        ...state,
      });
    },
    // Raw store access for test setup/assertions beyond the public API.
    accounts,
    ledgerEntries,
    reservations,
    releaseEvents,
    brandDebts,
    adjustmentProposals,
    maturityReservations,
    maturityReleaseEvents,
    maturitySettlements,
    maturityPayments,
    maturityPaymentTransactions,
    /** Clears every internal Map in place — keeps the SAME `client` object
     * identity so a `vi.mock("@/lib/prisma", () => ({ prisma: fake.client }))`
     * captured once at module load still points at a freshly-empty store when
     * called from `beforeEach`. */
    reset() {
      accounts.clear();
      accountsByBrand.clear();
      ledgerEntries.clear();
      ledgerByIdemKey.clear();
      reservations.clear();
      reservationsByPayCycle.clear();
      releaseEvents.clear();
      releaseEventsByIdemKey.clear();
      brandDebts.clear();
      brandDebtsBySourceKey.clear();
      maturityReservations.clear();
      maturityReservationsBySettlement.clear();
      maturityReleaseEvents.clear();
      maturityReleaseEventsByIdemKey.clear();
      maturitySettlements.clear();
      maturityPayments.clear();
      maturityPaymentTransactions.clear();
      maturityPaymentTransactionsByPayment.clear();
      killSwitchRows.clear();
      lockLog.length = 0;
      txLockScopes.length = 0;
      currentTxLocks = null;
      lockEnforcement = false;
      idCounter = 0;
    },
  };
}

export type FakePrisma = ReturnType<typeof createFakePrisma>;
