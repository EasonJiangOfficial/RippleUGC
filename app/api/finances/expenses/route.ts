/**
 * GET  /api/finances/expenses — the session user's own expenses.
 * POST /api/finances/expenses — add one.
 *
 * A creator's private bookkeeping (lib/finances/expenses.ts). Display only:
 * it never feeds payouts. A leader "viewing as" a member gets an empty list
 * (these are the member's own books, not the org's), and an admin act-as
 * session cannot write (guardAdminImpersonation). The middleware already 403s
 * every view-as write.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { resolveActingUserId } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  MAX_EXPENSES_PER_USER,
  badRequest,
  createExpenseSchema,
  dayToDate,
  endsOnError,
  expenseSelect,
  ownsCampaign,
  serializeExpense,
} from "@/lib/finances/expense-input";

export async function GET() {
  const { actingUserId, impersonating, error } = await resolveActingUserId();
  if (error) return error;
  if (impersonating) return NextResponse.json({ expenses: [], private: true });

  const rows = await prisma.expense.findMany({
    where: { userId: actingUserId! },
    select: expenseSelect,
    orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
  });
  return NextResponse.json({ expenses: rows.map(serializeExpense) });
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return badRequest("Invalid JSON body");
  }
  const parsed = createExpenseSchema.safeParse(body);
  if (!parsed.success) return badRequest(parsed.error);
  const input = parsed.data;

  const repeatsMonthly = input.repeatsMonthly ?? false;
  const endsOn = input.endsOn ?? null;
  const bad = endsOnError({ spentOn: input.spentOn, repeatsMonthly, endsOn });
  if (bad) return badRequest(bad);
  if (input.campaignId && !(await ownsCampaign(userId!, input.campaignId))) {
    return badRequest("That deal is not yours");
  }
  if ((await prisma.expense.count({ where: { userId: userId! } })) >= MAX_EXPENSES_PER_USER) {
    return badRequest("Too many expenses. Delete some old ones first.");
  }

  const row = await prisma.expense.create({
    data: {
      userId: userId!,
      amountCents: input.amountCents,
      spentOn: dayToDate(input.spentOn),
      category: input.category,
      note: input.note || null,
      campaignId: input.campaignId ?? null,
      repeatsMonthly,
      endsOn: endsOn ? dayToDate(endsOn) : null,
    },
    select: expenseSelect,
  });
  return NextResponse.json({ expense: serializeExpense(row) }, { status: 201 });
}
