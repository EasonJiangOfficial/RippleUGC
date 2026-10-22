/**
 * Hyper Credits — THE STATEMENT. One reader, two screens.
 *
 * In a system where 1 credit = $1, the creator saw a bare number and the
 * operator saw nothing at all: zero routes anywhere in `app/` read
 * `CreditLedgerEntry`. Every "why did my balance drop?" was a support ticket
 * that support could not answer either.
 *
 * ═══ WHY THIS IS ONE MODULE AND NOT TWO ════════════════════════════════════
 * The creator's statement and the admin's ledger view are the SAME QUESTION
 * asked by two people, so they read through this one function and render the
 * same rows. Two queries would eventually drift — a filter added on one side, a
 * type excluded on the other — and the failure mode is a support conversation
 * where the operator and the customer are looking at different histories of the
 * same money. There is deliberately no second `creditLedgerEntry.findMany`
 * anywhere in `app/`.
 *
 * The ONLY difference between the two callers is authorization, and it is
 * expressed as an argument, not as a branch: the creator route passes its
 * session's own `userId`, the admin route passes the user it is inspecting.
 *
 * ═══ ⚠️ SCOPED BY `userId`, NOT BY `creditAccountId` ═══════════════════════
 * The query filters on `CreditLedgerEntry.userId` — the denormalized,
 * SERVER-DERIVED column that `postCreditEntryInTx` copies off the account at
 * write time and never accepts from a caller. Scoping by an account id taken
 * from a request would make "whose statement is this?" a parameter; scoping by
 * the session's user id makes it structural. Backed by the
 * `@@index([userId, createdAt])` that already exists for exactly this read.
 *
 * READ-ONLY. No write of any kind lives in this file.
 *
 * PRISMA-ONLY, worker-safe (no `next/*`, no `next-auth`) like every module
 * under lib/credits — enforced by lib/credits/__tests__/boundary.test.ts.
 */
import type { CreditEntryType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "./tx";

/** Default page size. */
export const CREDIT_STATEMENT_DEFAULT_TAKE = 50;
/** Hard ceiling on `take`, so a client cannot ask for the whole table. */
export const CREDIT_STATEMENT_MAX_TAKE = 200;

export interface CreditStatementEntry {
  id: string;
  type: CreditEntryType;
  /** SIGNED credits. Negative is money leaving. */
  amountCredits: number;
  /** The balance immediately after this line committed. */
  balanceAfterCredits: number;
  /**
   * What this line WAS, in words. Derived here so the creator screen and the
   * admin screen cannot label the same row differently.
   */
  label: string;
  /** The billable action key for a DEBIT ("EDIT", "PREMIUM_POST", ...). */
  action: string | null;
  /** How many units of `action` — the platform count for a premium post. */
  unitCount: number | null;
  /**
   * The entry's memo. For an ADJUSTMENT this is the admin's REQUIRED reason,
   * and showing it to the creator is the point: an unexplained correction to
   * someone's money is what this whole surface exists to stop.
   */
  memo: string | null;
  cycleKey: string | null;
  /** ISO 8601. */
  createdAt: string;
  /** True when an admin posted this by hand. The creator screen says so in
   *  words too; this is for the operator's own view. */
  manual: boolean;
}

/**
 * Turn a stored row into the words a human reads.
 *
 * Falls back to the entry type rather than inventing a label for an action it
 * has never heard of: `BILLABLE_ACTIONS` is deliberately an open set (a new
 * action is priceable by editing the rate table, with no migration), so this
 * function MUST stay total over unknown strings. An unlabelled new action
 * reads as "Charge", never as a crash and never as a blank cell.
 */
export function describeCreditEntry(row: {
  type: CreditEntryType;
  action: string | null;
  unitCount: number | null;
}): string {
  switch (row.type) {
    case "GRANT":
      return "Monthly plan credits";
    case "TOPUP":
      return "Credits purchased";
    case "REFUND":
      return "Refund";
    case "EXPIRY":
      return "Credits expired";
    case "ADJUSTMENT":
      return "Adjustment by Ripple";
    case "DEBIT":
      switch (row.action) {
        case "EDIT":
          return "Video edit";
        // ⛔ RETIRED PURPOSES (review UI-5, 2026-10-22). Boosted posting ended
        // 2026-10-21 (owner: "boosted posting no longer exists"), and "boosted
        // campaign" was never product vocabulary. These rows are true history,
        // so they stay, labelled the way the admin ledger already labels them
        // (AdminPersonProfile: "Posting", "Deal setup (ended)").
        case "PREMIUM_POST":
          return row.unitCount && row.unitCount > 1
            ? `Posting to ${row.unitCount} platforms (ended)`
            : "Posting (ended)";
        case "BOOSTED_CAMPAIGN":
          return "Deal setup (ended)";
        case "POST":
          return "Post";
        default:
          return "Charge";
      }
    default:
      return "Entry";
  }
}

export interface ListCreditStatementOptions {
  /** WHOSE statement. Never taken from a request body on the creator side. */
  userId: string;
  /** Clamped to CREDIT_STATEMENT_MAX_TAKE. */
  take?: number;
}

export interface CreditStatement {
  entries: CreditStatementEntry[];
  /** More rows exist beyond `entries`. */
  hasMore: boolean;
}

/**
 * The most recent entries for ONE user, newest first.
 *
 * ponytail: newest-N with a `hasMore` flag, no cursor pagination. Nobody has
 * more than a couple of hundred entries yet (the whole system posts a handful
 * per month per account), and a "load more" nobody clicks is a second query
 * shape to keep correct. Add a cursor when a real account outgrows one page.
 */
export async function listCreditStatement(
  options: ListCreditStatementOptions,
  client: PrismaTx | typeof prisma = prisma,
): Promise<CreditStatement> {
  const take = Math.min(
    Math.max(1, Math.trunc(options.take ?? CREDIT_STATEMENT_DEFAULT_TAKE)),
    CREDIT_STATEMENT_MAX_TAKE,
  );

  // `take + 1` is how `hasMore` is answered without a second COUNT query: ask
  // for one more row than will be shown and check whether it came back.
  const rows = await client.creditLedgerEntry.findMany({
    where: { userId: options.userId },
    orderBy: { createdAt: "desc" },
    take: take + 1,
  });

  const hasMore = rows.length > take;
  const page = hasMore ? rows.slice(0, take) : rows;

  return {
    hasMore,
    entries: page.map((row) => ({
      id: row.id,
      type: row.type,
      // `.toNumber()`: both columns are `Prisma.Decimal` (2026-08-12). A
      // Decimal serialises to JSON as an object, so sending one over the wire
      // would put `{"s":1,"e":0,"d":[4]}` on a creator's statement.
      amountCredits: row.amountCredits.toNumber(),
      balanceAfterCredits: row.balanceAfterCredits.toNumber(),
      label: describeCreditEntry(row),
      action: row.action,
      unitCount: row.unitCount,
      memo: row.memo,
      cycleKey: row.cycleKey,
      createdAt: row.createdAt.toISOString(),
      manual: row.type === "ADJUSTMENT",
    })),
  };
}
