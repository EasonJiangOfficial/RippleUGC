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
 *
 * ═══ ⛳ THE MONTH WINDOW BELONGS TO THE BROWSER, NOT TO THIS SERVER ════════
 * `month=YYYY-MM` alone made the server resolve the window with
 * `localMonthRange`, i.e. in the SERVER's timezone (UTC on Vercel), while the
 * client buckets every returned row into days with `localDayKey`, i.e. in the
 * VIEWER's timezone. At UTC+8 those two windows are eight hours apart, so a
 * job recorded in the first eight hours of a local month fell in NO request's
 * window: August's query started after it, and July's query returned it only
 * for the client to bucket it onto an August day July's grid does not draw.
 * The row was silently dropped from the editor's pay — the worst class of
 * calendar bug, because nothing looks broken.
 *
 * So `start` / `end` (ISO instants computed by the client, exactly as
 * `components/finances/EarningsCalendar.tsx` sends them to `/api/finances`)
 * take precedence when both are present and valid. `month` stays supported and
 * stays the fallback: it is what a caller with no timezone opinion sends, and
 * it keeps every existing caller working unchanged.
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

/** An ISO instant, or null for absent/garbage. Never throws, never 500s. */
function toInstant(raw: string | null): Date | null {
  if (!raw) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

export async function GET(req: Request) {
  const { userId, error } = await requireEditor();
  if (error) return error;

  const params = new URL(req.url).searchParams;
  const asked = params.get("month");
  const month = asked && MONTH_KEY.test(asked) ? asked : localMonthKey();

  // The client's own window wins when it sent one. BOTH bounds or neither: a
  // half-supplied range would silently mix one client-local edge with one
  // server-local edge, which is the very drift this exists to remove. An
  // unparseable value falls back rather than 400-ing — this route has always
  // preferred the current month to an error on a bad parameter.
  const askedStart = toInstant(params.get("start"));
  const askedEnd = toInstant(params.get("end"));
  const { start, end } =
    askedStart && askedEnd && askedStart <= askedEnd
      ? { start: askedStart, end: askedEnd }
      : localMonthRange(month);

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
