/**
 * Escrow epic (U1) — account lookup/creation/freeze lifecycle.
 *
 * Backfill strategy per spec §2.6: "for a brand flipped to escrow, create an
 * empty EscrowAccount lazily on first deposit. No historical Payment/
 * PayCycleFunding rows are migrated." `getOrCreateEscrowAccount` is that lazy
 * create primitive — a fresh account starts ACTIVE with every bucket at 0,
 * which is a true statement (no deposit has ever happened) and requires no
 * backfill math.
 */
import type { ProviderEnvironment } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EscrowAccountNotFoundError, StaleEscrowVersionError } from "@/lib/escrow/errors";
import {
  acquireEscrowAccountCreationLock,
  acquireEscrowAccountLock,
  ESCROW_TX_OPTIONS,
  isUniqueConstraintError,
  type PrismaTx,
} from "@/lib/escrow/tx";

type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

export async function getEscrowAccountByBrandId(
  brandId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<AccountRow | null> {
  return client.escrowAccount.findUnique({ where: { brandId } });
}

export async function getEscrowAccountById(
  escrowAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<AccountRow | null> {
  return client.escrowAccount.findUnique({ where: { id: escrowAccountId } });
}

/**
 * Idempotent lazy-create: returns the existing account for `brandId`, or
 * creates a fresh ACTIVE, all-zero one. `environment` (round 2, H11) is
 * IMMUTABLE for the account's lifetime once created — pass the caller's
 * actual Stripe/Wise/PayPal credential mode; defaults LIVE.
 *
 * Round 2 (M5): takes a `brandId`-keyed advisory lock BEFORE the
 * read/create attempt, serializing concurrent get-or-creates for the SAME
 * brand. This is the PRIMARY guard on real Postgres — without it, two
 * concurrent callers can both pass the `findUnique` check and both attempt
 * `.create()`; the loser's unique-constraint violation would abort the
 * ENTIRE transaction on real Postgres (error 25P02), and the catch block's
 * `findUnique` retry — which works fine in the lighter in-memory test fake —
 * would itself fail inside that already-aborted transaction. The lock makes
 * this structurally unreachable for the common case; the catch/re-fetch
 * stays as a defense-in-depth backstop only.
 */
export async function getOrCreateEscrowAccountInTx(
  tx: PrismaTx,
  brandId: string,
  environment: ProviderEnvironment = "LIVE",
): Promise<AccountRow> {
  await acquireEscrowAccountCreationLock(tx, brandId);

  const existing = await tx.escrowAccount.findUnique({ where: { brandId } });
  if (existing) return existing;

  try {
    return await tx.escrowAccount.create({ data: { brandId, providerEnvironment: environment } });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // Defense-in-depth only — see the doc comment above. Unreachable in
      // production once the creation lock above is respected by every
      // caller; kept for a `tx` mock that skips the lock.
      const raced = await tx.escrowAccount.findUnique({ where: { brandId } });
      if (raced) return raced;
    }
    throw err;
  }
}

export async function getOrCreateEscrowAccount(
  brandId: string,
  environment: ProviderEnvironment = "LIVE",
): Promise<AccountRow> {
  return prisma.$transaction(
    async (tx) => getOrCreateEscrowAccountInTx(tx, brandId, environment),
    ESCROW_TX_OPTIONS,
  );
}

/**
 * Round 2 (M1): explicit freeze/unfreeze primitives — the ONLY intended way
 * to flip EscrowAccount.status. Idempotent (freezing an already-FROZEN
 * account, or unfreezing an already-ACTIVE one, is a silent no-op returning
 * the current row) and version+status CAS-guarded like every other writer.
 * `reason`/`createdById` are accepted for future audit-logging callers (U6)
 * but are NOT persisted by this unit — no admin-action log table exists yet;
 * documented here so the call site doesn't need to change when one lands.
 */
export interface FreezeEscrowAccountInput {
  escrowAccountId: string;
  reason?: string;
  createdById?: string;
}

export async function freezeEscrowAccountInTx(
  tx: PrismaTx,
  input: FreezeEscrowAccountInput,
): Promise<AccountRow> {
  await acquireEscrowAccountLock(tx, input.escrowAccountId);
  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);
  if (account.status === "FROZEN") return account; // idempotent no-op

  const cas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: "ACTIVE" },
    data: { status: "FROZEN", version: { increment: 1 } },
  });
  if (cas.count !== 1) throw new StaleEscrowVersionError(account.id);
  return tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
}

export async function freezeEscrowAccount(input: FreezeEscrowAccountInput): Promise<AccountRow> {
  return prisma.$transaction(async (tx) => freezeEscrowAccountInTx(tx, input), ESCROW_TX_OPTIONS);
}

export interface UnfreezeEscrowAccountInput {
  escrowAccountId: string;
  reason?: string;
  createdById?: string;
}

export async function unfreezeEscrowAccountInTx(
  tx: PrismaTx,
  input: UnfreezeEscrowAccountInput,
): Promise<AccountRow> {
  await acquireEscrowAccountLock(tx, input.escrowAccountId);
  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);
  if (account.status === "ACTIVE") return account; // idempotent no-op

  const cas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: "FROZEN" },
    data: { status: "ACTIVE", version: { increment: 1 } },
  });
  if (cas.count !== 1) throw new StaleEscrowVersionError(account.id);
  return tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
}

export async function unfreezeEscrowAccount(
  input: UnfreezeEscrowAccountInput,
): Promise<AccountRow> {
  return prisma.$transaction(
    async (tx) => unfreezeEscrowAccountInTx(tx, input),
    ESCROW_TX_OPTIONS,
  );
}
