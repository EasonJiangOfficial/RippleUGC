/**
 * `GET /api/credits/ledger` — THE CREATOR'S OWN STATEMENT.
 *
 * A credit is a dollar, and until this route existed the creator saw exactly
 * one number with nothing behind it: the 4-credit edit, the per-platform
 * premium post, the 50-credit boost renewal, the refund from a cancelled edit,
 * the monthly grant — none of it visible anywhere. Zero routes in `app/` read
 * `CreditLedgerEntry` at all.
 *
 * ═══ ⚠️ SCOPED TO THE ACTING USER, STRUCTURALLY ════════════════════════════
 * The `userId` passed to `listCreditStatement` is the SESSION's, resolved by
 * `requireCreatorWithPlan`. This route accepts NO user, account, or id
 * parameter of any kind — there is no query string to tamper with and no body
 * to forge, so "show me someone else's ledger" is not a request this endpoint
 * can express. The only tunable is `take`, which is a page size.
 *
 * ═══ THE SAME READER THE ADMIN USES ════════════════════════════════════════
 * `listCreditStatement` (lib/credits/statement.ts) is the one query and the one
 * labelling function behind BOTH this screen and the admin's ledger view, so
 * support and the customer can never be looking at different histories of the
 * same money. The difference between the two callers is authorization, and it
 * is an argument rather than a branch.
 *
 * ═══ Q8: A NON-METERED CREATOR GETS NO STATEMENT ═══════════════════════════
 * LITE and FREE are outside the credit system, and a trialing creator is too
 * (owner, 2026-08-13). They get `{ metered: false }` and no rows — the same
 * shape-not-flag discipline `/api/credits/balance` uses, and for the same
 * reason: no client refactor can render a figure it was never sent. Their
 * ledger is also never READ, so the query does not run for them at all.
 *
 * Read-only. It never creates a `CreditAccount`, and it never writes.
 */
import { NextRequest, NextResponse } from "next/server";
import { routeHandler } from "@/lib/api/json-boundary";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { isCreditExempt } from "@/lib/credits/debit";
import {
  CREDIT_STATEMENT_DEFAULT_TAKE,
  CREDIT_STATEMENT_MAX_TAKE,
  listCreditStatement,
  type CreditStatementEntry,
} from "@/lib/credits/statement";

export type CreditLedgerResponse =
  /** Outside the credit system. No rows, on purpose. */
  | { metered: false; plan: string }
  | {
      metered: true;
      plan: string;
      entries: CreditStatementEntry[];
      hasMore: boolean;
    };

async function getHandler(req: NextRequest) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  // `creditMetered`, NOT `isCreditMeteredPlan(plan)` — a trialing creator
  // resolves to MAX but is outside the credit system and has no entries to
  // show. Same gate as /api/credits/balance.
  //
  // A FULL admin is unmetered too (2026-10-12) but keeps the statement: it may
  // still buy packs (see /api/credits/packs) and holds its pre-exemption rows.
  if (!creditMetered && !(await isCreditExempt(userId))) {
    return NextResponse.json({ metered: false, plan } satisfies CreditLedgerResponse);
  }

  // `new URL(req.url)`, not `req.nextUrl`: the latter exists only on a real
  // NextRequest, so reading it makes this handler untestable with a plain
  // `Request` and turns a unit test into a 500 that looks like a logic bug.
  const rawTake = Number(new URL(req.url).searchParams.get("take"));
  const take = Number.isFinite(rawTake) && rawTake > 0 ? rawTake : CREDIT_STATEMENT_DEFAULT_TAKE;

  const statement = await listCreditStatement({
    // ⚠️ THE SESSION'S user id. Never a parameter — see the header.
    userId: userId!,
    // `listCreditStatement` clamps this itself; the ceiling is named here too
    // so the contract is readable at the boundary.
    take: Math.min(take, CREDIT_STATEMENT_MAX_TAKE),
  });

  return NextResponse.json({
    metered: true,
    plan,
    entries: statement.entries,
    hasMore: statement.hasMore,
  } satisfies CreditLedgerResponse);
}

export const GET = routeHandler("credits/ledger GET", getHandler);
