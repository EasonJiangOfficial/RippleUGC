/**
 * PATCH  /api/finances/expenses/[id] — edit one of your own expenses.
 * DELETE /api/finances/expenses/[id] — delete one.
 *
 * Every read and write is keyed on (id, session userId), so another user's
 * id is a 404, never a leak. See ../route.ts for the impersonation rules.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  badRequest,
  dayToDate,
  endsOnError,
  expenseSelect,
  ownsCampaign,
  serializeExpense,
  updateExpenseSchema,
} from "@/lib/finances/expense-input";

type Params = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Expense not found" }, { status: 404 });

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return badRequest("Invalid JSON body");
  }
  const parsed = updateExpenseSchema.safeParse(body);
  if (!parsed.success) return badRequest(parsed.error);
  const input = parsed.data;

  const current = await prisma.expense.findFirst({ where: { id, userId: userId! }, select: expenseSelect });
  if (!current) return notFound();
  const now = serializeExpense(current);

  const repeatsMonthly = input.repeatsMonthly ?? now.repeatsMonthly;
  // Turning repeat off drops a stale end date instead of rejecting the edit.
  const endsOn = !repeatsMonthly ? null : input.endsOn !== undefined ? input.endsOn : now.endsOn;
  const spentOn = input.spentOn ?? now.spentOn;
  const bad = endsOnError({ spentOn, repeatsMonthly, endsOn });
  if (bad) return badRequest(bad);
  if (input.campaignId && !(await ownsCampaign(userId!, input.campaignId))) {
    return badRequest("That deal is not yours");
  }

  // updateMany keyed on the owner too: a row that changed hands (it cannot,
  // but) or vanished between the read and the write is a 404, not a write.
  const { count } = await prisma.expense.updateMany({
    where: { id, userId: userId! },
    data: {
      ...(input.amountCents !== undefined ? { amountCents: input.amountCents } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.note !== undefined ? { note: input.note || null } : {}),
      ...(input.campaignId !== undefined ? { campaignId: input.campaignId } : {}),
      spentOn: dayToDate(spentOn),
      repeatsMonthly,
      endsOn: endsOn ? dayToDate(endsOn) : null,
    },
  });
  if (count === 0) return notFound();
  const row = await prisma.expense.findFirst({ where: { id, userId: userId! }, select: expenseSelect });
  if (!row) return notFound();
  return NextResponse.json({ expense: serializeExpense(row) });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const { id } = await params;

  const { count } = await prisma.expense.deleteMany({ where: { id, userId: userId! } });
  if (count === 0) return notFound();
  return NextResponse.json({ ok: true });
}
