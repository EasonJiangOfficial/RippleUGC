/**
 * Escrow epic (U1) — account lookup/creation.
 *
 * Backfill strategy per spec §2.6: "for a brand flipped to escrow, create an
 * empty EscrowAccount lazily on first deposit. No historical Payment/
 * PayCycleFunding rows are migrated." `getOrCreateEscrowAccount` is that lazy
 *-create primitive — a fresh account starts ACTIVE with every bucket at 0,
 * which is a true statement (no deposit has ever happened) and requires no
 * backfill math.
 */
import { prisma } from "@/lib/prisma";
import { isUniqueConstraintError, type PrismaTx } from "@/lib/escrow/tx";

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
 * creates a fresh ACTIVE, all-zero one. Race-safe — a concurrent create
 * (unique `brandId`) is caught and re-fetched rather than erroring.
 */
export async function getOrCreateEscrowAccountInTx(
  tx: PrismaTx,
  brandId: string,
): Promise<AccountRow> {
  const existing = await tx.escrowAccount.findUnique({ where: { brandId } });
  if (existing) return existing;

  try {
    return await tx.escrowAccount.create({ data: { brandId } });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const raced = await tx.escrowAccount.findUnique({ where: { brandId } });
      if (raced) return raced;
    }
    throw err;
  }
}

export async function getOrCreateEscrowAccount(brandId: string): Promise<AccountRow> {
  return prisma.$transaction(async (tx) => getOrCreateEscrowAccountInTx(tx, brandId));
}
