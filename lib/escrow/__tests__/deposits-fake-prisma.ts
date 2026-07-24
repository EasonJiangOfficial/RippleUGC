/**
 * A small in-memory fake Prisma client for lib/escrow/deposits.ts tests.
 *
 * Deliberately a SEPARATE file from lib/escrow/__tests__/fake-prisma.ts (U1's
 * owned test helper) rather than extending it in place — this unit's tests
 * need `escrowDeposit` / `user` / `brandFundingSource` delegates on top of the
 * SAME escrowAccount/escrowLedgerEntry surface postLedgerEntryInTx exercises,
 * and duplicating the ~60 lines needed keeps U1's test file untouched. Mirrors
 * its semantics: `updateMany` is a real WHERE-matched CAS, a unique-constraint
 * violation throws a Prisma.PrismaClientKnownRequestError({code:"P2002"}), and
 * `$executeRaw` is present-but-no-op (single-process fake; the escrow advisory
 * lock has nothing to serialize against here).
 */
import { Prisma } from "@prisma/client";
import type { PrismaTx } from "@/lib/escrow/tx";

interface FakeEscrowAccountRow {
  id: string;
  brandId: string;
  currency: string;
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  // P0 verification suite (merge-coherence fix): U1's round-2 hardening
  // widened these two columns to BigInt (schema.prisma + lib/escrow/fake-prisma.ts)
  // so lifetime rollups can't overflow int4 (M8's lifetime half). This fake
  // predates that hardening and modeled them as plain `number` — every DEPOSIT
  // (postLedgerEntryInTx's `account.lifetimeDepositedCents + BigInt(...)`)
  // then threw "Cannot mix BigInt and other types" against this store. Widened
  // to match lib/escrow/__tests__/fake-prisma.ts's (U1's) already-correct shape.
  lifetimeDepositedCents: bigint;
  lifetimePaidOutCents: bigint;
  status: "ACTIVE" | "FROZEN";
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeEscrowLedgerEntryRow {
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

export interface FakeEscrowDepositRow {
  id: string;
  escrowAccountId: string;
  brandId: string;
  method: "CARD" | "ACH_DEBIT" | "MANUAL_BANK";
  grossCents: number;
  feeCents: number;
  netCreditedCents: number;
  currency: string;
  status:
    | "CREATED"
    | "PROCESSING"
    | "PENDING_SETTLEMENT"
    | "SETTLED_HELD"
    | "SUCCEEDED"
    | "FAILED"
    | "REVERSED";
  stripePaymentIntentId: string | null;
  idempotencyKey: string;
  availableAt: Date | null;
  failureReason: string | null;
  holdUntil: Date | null;
  livemode: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface FakeUserRow {
  id: string;
  email: string;
  name: string | null;
  stripeCustomerId: string | null;
  escrowEnabled: boolean;
}

interface FakeBrandFundingSourceRow {
  brandId: string;
  status: string;
  stripeCustomerId: string;
  stripePaymentMethodId: string | null;
  stripeMandateId: string | null;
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
      const inc = (value as { increment: unknown }).increment;
      const current = target[key];
      // Mirrors lib/escrow/__tests__/fake-prisma.ts's (U1's) branch: the two
      // BigInt lifetime-rollup fields increment with a BigInt delta, every
      // other numeric field increments with a plain number — branch on the
      // CURRENT stored value's actual runtime type rather than assuming.
      target[key] =
        typeof current === "bigint" ? current + (inc as bigint) : (current as number) + (inc as number);
    } else {
      target[key] = value;
    }
  }
}

export function createDepositsFakePrisma() {
  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_${idCounter}`;
  };

  const accounts = new Map<string, FakeEscrowAccountRow>();
  const accountsByBrand = new Map<string, string>();
  const ledgerEntries = new Map<string, FakeEscrowLedgerEntryRow>();
  const ledgerByIdemKey = new Map<string, string>();
  const deposits = new Map<string, FakeEscrowDepositRow>();
  const depositsByIdemKey = new Map<string, string>();
  const depositsByPi = new Map<string, string>();
  const users = new Map<string, FakeUserRow>();
  const fundingSources = new Map<string, FakeBrandFundingSourceRow>();

  const escrowAccount = {
    async findUnique({ where }: { where: { id?: string; brandId?: string } }) {
      if (where.id) return accounts.has(where.id) ? { ...accounts.get(where.id)! } : null;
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
    async create({ data }: { data: Partial<FakeEscrowAccountRow> & { brandId: string } }) {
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
      where: { id: string; version?: number; status?: string };
      data: Record<string, unknown>;
    }) {
      const row = accounts.get(where.id);
      if (!row) return { count: 0 };
      if (typeof where.version === "number" && row.version !== where.version) return { count: 0 };
      if (where.status && row.status !== where.status) return { count: 0 };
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
    async create({ data }: { data: Omit<FakeEscrowLedgerEntryRow, "id" | "createdAt"> }) {
      if (ledgerByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const row: FakeEscrowLedgerEntryRow = { id: nextId("led"), createdAt: new Date(), ...data };
      ledgerEntries.set(row.id, row);
      ledgerByIdemKey.set(row.idempotencyKey, row.id);
      return { ...row };
    },
    async aggregate({ where }: { where: { escrowAccountId: string; type?: { in: string[] } } }) {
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

  const escrowDeposit = {
    async findUnique({
      where,
    }: {
      where: { id?: string; idempotencyKey?: string; stripePaymentIntentId?: string };
    }) {
      if (where.id) return deposits.has(where.id) ? { ...deposits.get(where.id)! } : null;
      if (where.idempotencyKey) {
        const id = depositsByIdemKey.get(where.idempotencyKey);
        return id ? { ...deposits.get(id)! } : null;
      }
      if (where.stripePaymentIntentId) {
        const id = depositsByPi.get(where.stripePaymentIntentId);
        return id ? { ...deposits.get(id)! } : null;
      }
      throw new Error("fake escrowDeposit.findUnique: unsupported where");
    },
    async findMany({
      where,
    }: {
      where?: {
        escrowAccountId?: string;
        status?: FakeEscrowDepositRow["status"] | { in: FakeEscrowDepositRow["status"][] };
        holdUntil?: { lte: Date };
      };
    }) {
      const out: FakeEscrowDepositRow[] = [];
      for (const row of deposits.values()) {
        if (where?.escrowAccountId && row.escrowAccountId !== where.escrowAccountId) continue;
        if (where?.status) {
          const statusOk =
            typeof where.status === "string"
              ? row.status === where.status
              : where.status.in.includes(row.status);
          if (!statusOk) continue;
        }
        if (where?.holdUntil) {
          if (!row.holdUntil || row.holdUntil.getTime() > where.holdUntil.lte.getTime()) continue;
        }
        out.push({ ...row });
      }
      return out;
    },
    async create({
      data,
    }: {
      data: Partial<FakeEscrowDepositRow> & {
        escrowAccountId: string;
        brandId: string;
        method: FakeEscrowDepositRow["method"];
        grossCents: number;
        idempotencyKey: string;
      };
    }) {
      if (depositsByIdemKey.has(data.idempotencyKey)) throw uniqueConstraintError();
      const now = new Date();
      const row: FakeEscrowDepositRow = {
        id: nextId("dep"),
        escrowAccountId: data.escrowAccountId,
        brandId: data.brandId,
        method: data.method,
        grossCents: data.grossCents,
        feeCents: data.feeCents ?? 0,
        netCreditedCents: data.netCreditedCents ?? 0,
        currency: data.currency ?? "USD",
        status: data.status ?? "CREATED",
        stripePaymentIntentId: data.stripePaymentIntentId ?? null,
        idempotencyKey: data.idempotencyKey,
        availableAt: data.availableAt ?? null,
        failureReason: data.failureReason ?? null,
        holdUntil: data.holdUntil ?? null,
        livemode: data.livemode ?? true,
        createdAt: now,
        updatedAt: now,
      };
      deposits.set(row.id, row);
      depositsByIdemKey.set(row.idempotencyKey, row.id);
      if (row.stripePaymentIntentId) depositsByPi.set(row.stripePaymentIntentId, row.id);
      return { ...row };
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = deposits.get(where.id);
      if (!row) throw new Error("fake escrowDeposit.update: not found");
      applyUpdateData(row, data);
      row.updatedAt = new Date();
      if (typeof data.stripePaymentIntentId === "string") {
        depositsByPi.set(data.stripePaymentIntentId, row.id);
      }
      return { ...row };
    },
    async updateMany({
      where,
      data,
    }: {
      where: { id: string; status?: string | { in: string[] } };
      data: Record<string, unknown>;
    }) {
      const row = deposits.get(where.id);
      if (!row) return { count: 0 };
      if (where.status) {
        const statusOk =
          typeof where.status === "string"
            ? row.status === where.status
            : where.status.in.includes(row.status);
        if (!statusOk) return { count: 0 };
      }
      applyUpdateData(row, data);
      row.updatedAt = new Date();
      if (typeof data.stripePaymentIntentId === "string") {
        depositsByPi.set(data.stripePaymentIntentId, row.id);
      }
      return { count: 1 };
    },
  };

  const user = {
    async findUnique({ where }: { where: { id: string } }) {
      return users.has(where.id) ? { ...users.get(where.id)! } : null;
    },
    async findUniqueOrThrow(args: { where: { id: string } }) {
      const row = await user.findUnique(args);
      if (!row) throw new Error("fake user.findUniqueOrThrow: not found");
      return row;
    },
    async update({ where, data }: { where: { id: string }; data: Record<string, unknown> }) {
      const row = users.get(where.id);
      if (!row) throw new Error("fake user.update: not found");
      applyUpdateData(row, data);
      return { ...row };
    },
  };

  const brandFundingSource = {
    async findUnique({ where }: { where: { brandId: string } }) {
      return fundingSources.has(where.brandId) ? { ...fundingSources.get(where.brandId)! } : null;
    },
  };

  interface FakeClient {
    escrowAccount: typeof escrowAccount;
    escrowLedgerEntry: typeof escrowLedgerEntry;
    escrowDeposit: typeof escrowDeposit;
    user: typeof user;
    brandFundingSource: typeof brandFundingSource;
    $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T>;
    $executeRaw(...args: unknown[]): Promise<number>;
  }

  const client: FakeClient = {
    escrowAccount,
    escrowLedgerEntry,
    escrowDeposit,
    user,
    brandFundingSource,
    async $transaction<T>(fn: (tx: FakeClient) => Promise<T>): Promise<T> {
      return fn(client);
    },
    async $executeRaw() {
      return 0;
    },
  };

  return {
    client,
    tx: client as unknown as PrismaTx,
    accounts,
    deposits,
    ledgerEntries,
    users,
    fundingSources,
    seedAccount(row: Partial<FakeEscrowAccountRow> & { brandId: string }) {
      const now = new Date();
      const full: FakeEscrowAccountRow = {
        id: row.id ?? nextId("acct"),
        brandId: row.brandId,
        currency: row.currency ?? "USD",
        availableCents: row.availableCents ?? 0,
        pendingCents: row.pendingCents ?? 0,
        reservedCents: row.reservedCents ?? 0,
        lifetimeDepositedCents: row.lifetimeDepositedCents ?? BigInt(0),
        lifetimePaidOutCents: row.lifetimePaidOutCents ?? BigInt(0),
        status: row.status ?? "ACTIVE",
        version: row.version ?? 0,
        createdAt: now,
        updatedAt: now,
      };
      accounts.set(full.id, full);
      accountsByBrand.set(full.brandId, full.id);
      return full;
    },
    seedUser(row: FakeUserRow) {
      users.set(row.id, row);
    },
    seedFundingSource(row: FakeBrandFundingSourceRow) {
      fundingSources.set(row.brandId, row);
    },
    reset() {
      accounts.clear();
      accountsByBrand.clear();
      ledgerEntries.clear();
      ledgerByIdemKey.clear();
      deposits.clear();
      depositsByIdemKey.clear();
      depositsByPi.clear();
      users.clear();
      fundingSources.clear();
      idCounter = 0;
    },
  };
}

export type DepositsFakePrisma = ReturnType<typeof createDepositsFakePrisma>;
