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

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

/** Generic CAS predicate check: every key in `where` (besides `id`) must
 * strictly equal the CURRENT row's value. Supports any combination of guard
 * fields (version, status, consumedCents, releasedCents, ...) uniformly. */
function matchesWhere(row: object, where: Record<string, unknown>): boolean {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(where)) {
    if (key === "id" || value === undefined) continue;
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
    async create({
      data,
    }: {
      data: Omit<FakeEscrowLedgerEntryRow, "id" | "createdAt">;
    }): Promise<FakeEscrowLedgerEntryRow> {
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

  // Pay stack 3: computeDerivedBalances (lib/escrow/ledger.ts) unconditionally
  // reads escrowMaturityReservation.findMany to fold maturity-settlement
  // reservations into the SAME reservedCents replay as escrowReservation. No
  // test in THIS suite exercises pay stack 3, so an always-empty result is
  // exactly correct (a brand who has never touched a maturity settlement) —
  // this exists purely so that read doesn't throw against the fake.
  const escrowMaturityReservation = {
    async findMany({ where: _where }: { where?: { escrowAccountId?: string } } = {}) {
      return [] as { amountCents: number; consumedCents: number; releasedCents: number }[];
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
    async $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T> {
      // The `options` (maxWait/timeout/isolationLevel — round 2, M6/M7) arg
      // is accepted and ignored: the fake is single-process/in-memory, so
      // there is nothing for isolation-level semantics to act on, and no
      // real wait/timeout ever occurs.
      return fn(client);
    },
    // Present (so lib/escrow/tx.ts's $executeRaw feature-detect takes the
    // "real Postgres" branch) but a no-op — the fake is single-process/
    // single-threaded, so the advisory lock has nothing to serialize against;
    // tests that need genuine interleaving hook a `findUnique`/`updateMany`
    // call directly (see ledger.test.ts).
    async $executeRaw() {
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
    // Raw store access for test setup/assertions beyond the public API.
    accounts,
    ledgerEntries,
    reservations,
    releaseEvents,
    brandDebts,
    adjustmentProposals,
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
      idCounter = 0;
    },
  };
}

export type FakePrisma = ReturnType<typeof createFakePrisma>;
