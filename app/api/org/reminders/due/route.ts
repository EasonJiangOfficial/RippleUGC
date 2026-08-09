/**
 * GET /api/org/reminders/due?orgKind=brand|community&today=YYYY-MM-DD
 *
 * MY OWN reminders that are DUE for a manager whose local calendar day is
 * `today` — i.e. written by me, never acknowledged, and scheduled on or before
 * today — soonest-overdue first, each carrying the creator it is about.
 *
 * This is the ONE read behind the dashboard block. It is literally the signed-in
 * manager's own to-do list, not a feed: it returns rows only when THEY personally
 * scheduled something, and it writes nothing.
 *
 * WHY THE CLIENT SUPPLIES `today`
 * ───────────────────────────────
 * `dueOn` is a wall-clock "YYYY-MM-DD" with no timezone (see
 * lib/org/creator-reminders.ts). "Due" therefore depends on which calendar day
 * the READER is living in, which only the reader's browser knows. The client
 * sends its own local date exactly as POST /api/posts/ensure-daily already sends
 * its `today`, and the predicate is the plain string comparison
 * `dueOn <= today`. The server never calls `new Date()` to make this decision,
 * so a reminder set for the 14th cannot fire on the 13th for a manager in
 * UTC+13, nor stay hidden all morning of the 14th for one in UTC-8.
 *
 * A missing/malformed `today` is a 400 rather than a silent server-clock
 * fallback: falling back to UTC is precisely the day-shift bug this design
 * exists to prevent, and it would be invisible in testing from a UTC machine.
 *
 * Tenancy (no IDOR): TWO predicates, both session-derived, from
 * {@link reminderOwnerScope}:
 *   · `createdByUserId === org.userId` — the owner asked to remind "whoever set
 *     the reminder", so a COLLEAGUE on the same org sees nothing of mine;
 *   · `membership.brandId === org.brandId` — and only for the org whose
 *     dashboard this is, so a manager holding a brand seat AND a community seat
 *     does not see one workspace's reminders on the other's. Reminders hang off a
 *     BrandMembership row, and a second org sharing the same creator has a
 *     DIFFERENT membership row, so it structurally cannot match here.
 * Neither value is ever read from the query string.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  DASHBOARD_REMINDER_LIMIT,
  parseCalendarDate,
  parseOrgKindParam,
  reminderOwnerScope,
  toReminderPayload,
  type DueCreatorReminderPayload,
} from "@/lib/org/creator-reminders";

export async function GET(req: NextRequest) {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return NextResponse.json({ error: orgKindResult.error }, { status: 400 });
  }

  const todayResult = parseCalendarDate(
    req.nextUrl.searchParams.get("today"),
    "today",
  );
  if (todayResult.error !== null) {
    return NextResponse.json({ error: todayResult.error }, { status: 400 });
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return org.error;

  const rows = await prisma.creatorReminder.findMany({
    where: {
      ...reminderOwnerScope(org.userId, org.brandId),
      doneAt: null,
      dueOn: { lte: todayResult.date },
    },
    // Oldest due date first — the most overdue thing is the most urgent.
    orderBy: [{ dueOn: "asc" }, { createdAt: "asc" }],
    take: DASHBOARD_REMINDER_LIMIT,
    include: {
      membership: {
        select: {
          creatorId: true,
          creator: { select: { name: true, image: true } },
        },
      },
    },
  });

  const reminders: DueCreatorReminderPayload[] = rows.map((r) => ({
    ...toReminderPayload(r),
    creatorId: r.membership.creatorId,
    creatorName: r.membership.creator?.name ?? null,
    creatorImage: r.membership.creator?.image ?? null,
  }));

  return NextResponse.json({ reminders });
}
