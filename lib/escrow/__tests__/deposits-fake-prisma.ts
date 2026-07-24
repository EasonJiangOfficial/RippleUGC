/**
 * A small in-memory fake Prisma client for lib/escrow/deposits.ts tests.
 *
 * COMPOSES U1's shared `createFakePrisma()` (./fake-prisma.ts) — which owns
 * the escrowAccount/escrowLedgerEntry/escrowReservation/escrowBrandDebt/
 * escrowReservationReleaseEvent surface, including round-2 hardening
 * (BigInt lifetime fields, providerEnvironment, generic CAS-predicate
 * matching, brand-debt) — rather than duplicating it. This unit's deposits
 * tests exercise the REAL (unmocked) lib/escrow/account.ts, ledger.ts, and
 * debt.ts against that same fake store, so this file only adds the
 * `escrowDeposit` / `user` / `brandFundingSource` delegates deposits.ts
 * itself needs, via `Object.assign` onto U1's SAME client object — its
 * `$transaction` closure already returns THAT object as `tx`, so the added
 * delegates are automatically visible inside a transaction too, with zero
 * extra plumbing (verified: none of U1's delegate methods reference `this`,
 * so re-attaching them to an extended object is safe by construction).
 */
import { Prisma } from "@prisma/client";
import type { PrismaTx } from "@/lib/escrow/tx";
import { createFakePrisma } from "./fake-prisma";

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
  const base = createFakePrisma();

  let idCounter = 0;
  const nextId = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_${idCounter}`;
  };

  const deposits = new Map<string, FakeEscrowDepositRow>();
  const depositsByIdemKey = new Map<string, string>();
  const depositsByPi = new Map<string, string>();
  const users = new Map<string, FakeUserRow>();
  const fundingSources = new Map<string, FakeBrandFundingSourceRow>();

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

  // Extend U1's SAME client object — its own $transaction closes over this
  // exact object, so `tx.escrowDeposit` etc. are visible inside a
  // transaction automatically. See the file-header note.
  const client = Object.assign(base.client, { escrowDeposit, user, brandFundingSource });

  return {
    client,
    tx: client as unknown as PrismaTx,
    // U1's stores (real ledger core state) — exposed for assertions.
    accounts: base.accounts,
    ledgerEntries: base.ledgerEntries,
    reservations: base.reservations,
    brandDebts: base.brandDebts,
    // This unit's own stores.
    deposits,
    users,
    fundingSources,
    /** Routed through U1's REAL escrowAccount.create (not a direct Map
     * write) so the brandId -> id index it privately maintains is populated
     * correctly — findUnique({where:{brandId}}) (used by
     * getOrCreateEscrowAccountInTx et al) would otherwise never find a
     * seeded row. Async because the real create() is (even though this fake
     * resolves synchronously under the hood). */
    async seedAccount(row: Partial<Parameters<typeof client.escrowAccount.create>[0]["data"]> & {
      brandId: string;
    }) {
      return client.escrowAccount.create({ data: row });
    },
    seedUser(row: FakeUserRow) {
      users.set(row.id, row);
    },
    seedFundingSource(row: FakeBrandFundingSourceRow) {
      fundingSources.set(row.brandId, row);
    },
    reset() {
      base.reset();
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
