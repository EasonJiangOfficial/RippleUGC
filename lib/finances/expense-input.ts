/**
 * Request validation + row shape for /api/finances/expenses. The owner is
 * always the session user; a body never names a userId.
 */
import { z } from "zod";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { EXPENSE_CATEGORY_VALUES, isValidDay, dayNumber } from "@/lib/finances/expenses";

/** $10M — far past any real cost, well inside a 32-bit Int of cents. */
export const MAX_EXPENSE_CENTS = 1_000_000_000;
/** Per-user row cap: stops a runaway client, not a real creator. */
export const MAX_EXPENSES_PER_USER = 5_000;

const day = z.string().refine(isValidDay, "Use a real date (YYYY-MM-DD)");

const fields = {
  amountCents: z.number().int().positive().max(MAX_EXPENSE_CENTS),
  spentOn: day,
  category: z.enum(EXPENSE_CATEGORY_VALUES),
  note: z.string().trim().max(500).nullable().optional(),
  campaignId: z.string().min(1).nullable().optional(),
  repeatsMonthly: z.boolean().optional(),
  endsOn: day.nullable().optional(),
};

export const createExpenseSchema = z.object(fields).strict();
export const updateExpenseSchema = z.object(fields).partial().strict();

/** endsOn only means something on a monthly expense, and never before it starts. */
export function endsOnError(e: {
  spentOn: string;
  repeatsMonthly: boolean;
  endsOn: string | null;
}): string | null {
  if (!e.endsOn) return null;
  if (!e.repeatsMonthly) return "Only a monthly expense can have an end date";
  if (dayNumber(e.endsOn) < dayNumber(e.spentOn)) return "The end date is before the start date";
  return null;
}

/** A deal link must be one of the user's own deals. */
export async function ownsCampaign(userId: string, campaignId: string): Promise<boolean> {
  const c = await prisma.campaign.findFirst({ where: { id: campaignId, userId }, select: { id: true } });
  return c !== null;
}

export const expenseSelect = {
  id: true,
  amountCents: true,
  currency: true,
  spentOn: true,
  category: true,
  note: true,
  campaignId: true,
  repeatsMonthly: true,
  endsOn: true,
} as const;

type Row = {
  id: string;
  amountCents: number;
  currency: string;
  spentOn: Date;
  category: string;
  note: string | null;
  campaignId: string | null;
  repeatsMonthly: boolean;
  endsOn: Date | null;
};

/** Days leave as `YYYY-MM-DD` (a string slice, never a local re-read). */
export function serializeExpense(r: Row) {
  return {
    ...r,
    spentOn: r.spentOn.toISOString().slice(0, 10),
    endsOn: r.endsOn ? r.endsOn.toISOString().slice(0, 10) : null,
  };
}
export type ExpenseDto = ReturnType<typeof serializeExpense>;

/** `YYYY-MM-DD` → the UTC-midnight Date Prisma writes to a DATE column. */
export function dayToDate(d: string): Date {
  return new Date(`${d}T00:00:00.000Z`);
}

export function badRequest(error: z.ZodError | string) {
  const message =
    typeof error === "string"
      ? error
      : error.issues[0]?.message ?? "Invalid input";
  return NextResponse.json({ error: message }, { status: 400 });
}
