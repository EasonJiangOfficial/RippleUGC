/**
 * A small in-memory fake Prisma client covering exactly the escrowAccount /
 * escrowLedgerEntry / escrowReservation surface lib/escrow/* uses (plus
 * $transaction / $executeRaw). NOT a test file itself (no `.test.` in the
 * name) — a shared helper imported by ledger/reservation/account tests.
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
 *     clause that doesn't match the CURRENT row returns `{ count: 0 }` and
 *     writes nothing, exactly like the real CAS pattern this code relies on.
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
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
  status: "ACTIVE" | "FROZEN";
  version: number;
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

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });
}

function applyUpdateData(row: object, data: Record<string, unknown>): void {
  const target = row as Record<string, unknown>;
  for (const [key, value] of Object.entries(data)) {
    if (value !== null && typeof value === "object" && "increment" in (value as object)) {
      const inc = (value as { increment: number }).increment;
      target[key] = (target[key] as number) + inc;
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
        lifetimeDepositedCents: data.lifetimeDepositedCents ?? 0,
        lifetimePaidOutCents: data.lifetimePaidOutCents ?? 0,
        status: data.status ?? "ACTIVE",
        version: data.version ?? 0,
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
      where: { id: string; version?: number };
      data: Record<string, unknown>;
    }) {
      const row = accounts.get(where.id);
      if (!row) return { count: 0 };
      if (typeof where.version === "number" && row.version !== where.version) {
        return { count: 0 };
      }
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
      where: { escrowAccountId: string; type?: { in: string[] } };
    }) {
      let sum = 0;
      let matched = 0;
      for (const e of ledgerEntries.values()) {
        if (e.escrowAccountId !== where.escrowAccountId) continue;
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
      where: { id: string; status?: string };
      data: Record<string, unknown>;
    }) {
      const row = reservations.get(where.id);
      if (!row) return { count: 0 };
      if (where.status && row.status !== where.status) return { count: 0 };
      applyUpdateData(row, data);
      return { count: 1 };
    },
  };

  // Named separately (rather than `typeof client` inline below) to avoid the
  // classic circular-self-reference TS error for an object literal whose own
  // method signature refers to the literal's own type.
  interface FakeClient {
    escrowAccount: typeof escrowAccount;
    escrowLedgerEntry: typeof escrowLedgerEntry;
    escrowReservation: typeof escrowReservation;
    $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T>;
    $executeRaw(...args: unknown[]): Promise<number>;
  }

  const client: FakeClient = {
    escrowAccount,
    escrowLedgerEntry,
    escrowReservation,
    async $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T> {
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
    // the 3 escrow delegates + $transaction/$executeRaw actually used by
    // lib/escrow/*, so this is an intentional, single, well-contained cast —
    // NOT a claim that the fake satisfies the full Prisma client shape.
    // Reassigning a method on `client` (the interleaving-hook tests) is
    // reassigning the SAME object `tx` points at, so both stay in sync.
    tx: client as unknown as PrismaTx,
    // Raw store access for test setup/assertions beyond the public API.
    accounts,
    ledgerEntries,
    reservations,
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
      idCounter = 0;
    },
  };
}

export type FakePrisma = ReturnType<typeof createFakePrisma>;
