/**
 * GET /api/org/reminders/due?orgKind=brand|community&today=YYYY-MM-DD
 *
 * ALL of the ORG'S LIVE reminders — set by anyone on this org, never
 * acknowledged — soonest-due first (overdue and today's mixed with upcoming
 * ones), each carrying the creator it is about and the name of whoever set it.
 *
 * This is the ONE read behind the dashboard block. It is the TEAM's shared
 * check-in list for this org (owner, 2026-08-09: "it should just show the
 * reminder to whoever is logged in"), and it writes nothing.
 *
 * WIDENED 2026-08-10 — was `dueOn <= today` ONLY, so a reminder set for
 * tomorrow was invisible on the dashboard until the day it fired. Owner: "where
 * am I supposed to see the reminder for students, it should be on my dashboard"
 * — he'd just set one and could not find it. There is now NO upper bound: every
 * undone reminder shows, due or not, exactly like the per-creator card
 * (CreatorRemindersCard) already lists every live reminder regardless of date.
 * Each row's own date label (`dueLabel`, see lib/org/creator-reminders.ts)
 * already said "Due 2026-08-20" for a future date and "3 days overdue" for a
 * past one — that honesty was already built, only the query was hiding rows
 * from it.
 *
 * WHY THE CLIENT STILL SUPPLIES `today`
 * ──────────────────────────────────────
 * `today` no longer bounds this query — see above — but it is still REQUIRED
 * and still shape-validated (400 on missing/malformed), unchanged from before
 * the widening. Ripping that out would be a second, unrelated change: every
 * sibling org-date read in this codebase (POST /api/posts/ensure-daily,
 * lib/org/creator-reminders.ts's own `parseCalendarDate` callers) takes the
 * same shape, and the validation costs nothing to keep. `dueOn` is a wall-clock
 * "YYYY-MM-DD" with no timezone (see lib/org/creator-reminders.ts) — if a
 * forward-looking cutoff is ever reintroduced here, it must be computed from
 * the CLIENT's own local day, never `new Date()` on the server, for the exact
 * day-shift reason documented there.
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
      // No `dueOn` bound — see the 2026-08-10 widening note above. `today` is
      // still validated (400s above) but deliberately unused here.
    },
    // Soonest due first — most-overdue leads, then today's, then upcoming.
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
