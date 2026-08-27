/**
 * GET /api/editor/earnings/calendar?month=YYYY-MM — one month of the acting
 * editor's accrued pay, one row per job, for the earnings calendar.
 *
 * ⛔ READ-ONLY AND MONEY-FREE IN EFFECT. It imports no payout rail, writes
 * nothing, and reports figures `lib/editor/earnings.ts` already recorded.
 *
 * ⚠️ FORFEITED ROWS ARE EXCLUDED, through the SAME `LIVE_EARNING_WHERE` the
 * withdrawable balance uses. A calendar that counted them would show an editor
 * money the payout page then refuses to pay, which is the worst possible way to
 * find that out.
 *
 * ⚠️ SCOPED TO THE SESSION EDITOR. `requireEditor()` resolves who is asking and
 * that id is the only one used; nothing a caller sends can widen it.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor } from "@/lib/editor/auth";
import { LIVE_EARNING_WHERE } from "@/lib/editor/earnings";
import {
  localMonthKey,
  localMonthRange,
} from "@/lib/finances/earnings-calendar";
import type { EditorCalendarJob } from "@/lib/editor/earnings-calendar";

/** Anything else falls back to the current month rather than 500-ing on a typo. */
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function GET(req: Request) {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const asked = new URL(req.url).searchParams.get("month");
  const month = asked && MONTH_KEY.test(asked) ? asked : localMonthKey();
  const { start, end } = localMonthRange(month);

  const rows = await prisma.editorEarning.findMany({
    where: {
      editorUserId: userId,
      recordedAt: { gte: start, lte: end },
      ...LIVE_EARNING_WHERE,
    },
    select: {
      amountCents: true,
      recordedAt: true,
      request: {
        select: { campaignId: true, campaign: { select: { name: true } } },
      },
    },
    orderBy: { recordedAt: "asc" },
  });

  const jobs: EditorCalendarJob[] = rows.map((row) => ({
    recordedAt: row.recordedAt.toISOString(),
    amountCents: row.amountCents,
    dealId: row.request?.campaignId ?? null,
    dealName: row.request?.campaign?.name ?? null,
  }));

  return NextResponse.json({ month, jobs });
}
