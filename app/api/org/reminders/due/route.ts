/**
 * GET /api/org/reminders/due?orgKind=brand|community&today=YYYY-MM-DD
 *
 * THE ORG'S reminders that are DUE for a viewer whose local calendar day is
 * `today` — i.e. set by anyone on this org, never acknowledged, and scheduled on
 * or before today — soonest-overdue first, each carrying the creator it is about
 * and the name of whoever set it.
 *
 * This is the ONE read behind the dashboard block. It is the TEAM's shared
 * check-in list for this org (owner, 2026-08-09: "it should just show the
 * reminder to whoever is logged in"), and it writes nothing.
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
 * Tenancy (no IDOR): ONE predicate now, session-derived, from
 * {@link reminderOrgScope}:
 *   · `membership.brandId === org.brandId` — only the org whose dashboard this
 *     is, so a manager holding a brand seat AND a community seat does not see
 *     one workspace's reminders on the other's. Reminders hang off a
 *     BrandMembership row, and a second org sharing the same creator has a
 *     DIFFERENT membership row, so it structurally cannot match here.
 *
 * The author predicate that used to ride alongside it was removed on 2026-08-09
 * (see lib/org/creator-reminders.ts for both owner quotes). The org half is
 * therefore no longer belt-and-braces — it is the ONLY thing separating two
 * tenants on this read. It is never read from the query string.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  DASHBOARD_REMINDER_LIMIT,
  REMINDER_AUTHOR_SELECT,
  parseCalendarDate,
  parseOrgKindParam,
  reminderOrgScope,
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
      ...reminderOrgScope(org.brandId),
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
      // Five reminders from three managers are unattributable without this.
      createdBy: REMINDER_AUTHOR_SELECT,
    },
  });

  const reminders: DueCreatorReminderPayload[] = rows.map((r) => ({
    ...toReminderPayload(r, org.userId),
    creatorId: r.membership.creatorId,
    creatorName: r.membership.creator?.name ?? null,
    creatorImage: r.membership.creator?.image ?? null,
  }));

  return NextResponse.json({ reminders });
}
