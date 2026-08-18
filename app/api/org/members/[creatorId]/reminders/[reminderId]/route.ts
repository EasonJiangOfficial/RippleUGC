/**
 * PATCH  /api/org/members/[creatorId]/reminders/[reminderId]?orgKind=brand|community
 *   Partial of { done: boolean, dueOn: "YYYY-MM-DD", body: string }.
 *     - `done: true`  → acknowledge. Stamps doneAt=now(); the reminder leaves the
 *       dashboard PERMANENTLY (this is what stops a fired reminder re-firing).
 *     - `done: false` → un-acknowledge (undo a mis-click); clears doneAt.
 *     - `dueOn`       → reschedule. This is ALSO how SNOOZE works: the dashboard
 *       sends the viewer's own local tomorrow. Snooze is deliberately not a
 *       separate state or column — a snoozed reminder is just a pending one with
 *       a later date, and it re-fires normally on that date.
 *     - `body`        → fix the text.
 * DELETE /api/org/members/[creatorId]/reminders/[reminderId]?orgKind=brand|community
 *   Drop a reminder that should never have existed. Distinct from `done`, which
 *   keeps the row for audit.
 *
 * WHO MAY MUTATE — ANY TEAM MEMBER ON THE ORG, SINCE 2026-08-09
 * ─────────────────────────────────────────────────────────────
 * A colleague CAN now complete, snooze, edit and delete a reminder somebody
 * else set. That is a REVERSAL of what shipped in PR #1272 and it is the point
 * of the change: owner, 2026-08-09, "whoever set it doesnt matter … it should
 * just show the reminder to whoever is logged in". A reminder you can see on
 * your dashboard but cannot clear would be worse than not showing it at all.
 * The row keeps `createdByUserId` so the UI can still say who set it.
 *
 * Tenancy (no IDOR): the reminder is looked up by the path id AND
 * {@link reminderOrgScope} — `membership.brandId === the session org` — AND the
 * path creatorId. So an id belonging to another ORG is indistinguishable from a
 * nonexistent one (404, never 403 — a 403 would confirm the id exists
 * somewhere). The org predicate rides the relation filter rather than a
 * denormalised column, so it cannot be satisfied by a stale copy of brandId.
 * With the author half gone this single predicate is the ENTIRE cross-tenant
 * boundary, so it must never be relaxed further.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  REMINDER_AUTHOR_SELECT,
  parseCalendarDate,
  parseOrgKindParam,
  parseReminderBody,
  reminderOrgScope,
  toReminderPayload,
} from "@/lib/org/creator-reminders";

/**
 * Resolve the acting org and locate the reminder inside THAT ORG's scope.
 * Returns 404 for a reminder belonging to another org — never 403, which would
 * confirm the id exists somewhere. A colleague's reminder on the SAME org
 * resolves normally: that is deliberate (see the header).
 *
 * Also returns the session user id, which the payload mapper needs to decide
 * "set by you" vs "set by <name>".
 */
async function locate(
  req: NextRequest,
  creatorId: string,
  reminderId: string,
): Promise<
  | { error: NextResponse; id: null; viewerUserId: null }
  | { error: null; id: string; viewerUserId: string }
> {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return {
      error: NextResponse.json({ error: orgKindResult.error }, { status: 400 }),
      id: null,
      viewerUserId: null,
    };
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return { error: org.error, id: null, viewerUserId: null };

  const scope = reminderOrgScope(org.brandId);
  const reminder = await prisma.creatorReminder.findFirst({
    where: {
      id: reminderId,
      membership: { ...scope.membership, creatorId },
    },
    select: { id: true },
  });
  if (!reminder) {
    return {
      error: NextResponse.json({ error: "Reminder not found" }, { status: 404 }),
      id: null,
      viewerUserId: null,
    };
  }
  return { error: null, id: reminder.id, viewerUserId: org.userId };
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; reminderId: string }> },
) {
  const { creatorId, reminderId } = await params;

  const raw = (await req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const data: Prisma.CreatorReminderUncheckedUpdateInput = {};

  if (raw.done !== undefined) {
    if (typeof raw.done !== "boolean") {
      return NextResponse.json(
        { error: "done must be a boolean" },
        { status: 400 },
      );
    }
    data.doneAt = raw.done ? new Date() : null;
  }
  if (raw.dueOn !== undefined) {
    const r = parseCalendarDate(raw.dueOn);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.dueOn = r.date;
  }
  if (raw.body !== undefined) {
    const r = parseReminderBody(raw.body);
    if (r.error !== null) {
      return NextResponse.json({ error: r.error }, { status: 400 });
    }
    data.body = r.body;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const found = await locate(req, creatorId, reminderId);
  if (found.error) return found.error;

  const updated = await prisma.creatorReminder.update({
    where: { id: found.id },
    data,
    include: { createdBy: REMINDER_AUTHOR_SELECT },
  });

  return NextResponse.json({
    reminder: toReminderPayload(updated, found.viewerUserId),
  });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; reminderId: string }> },
) {
  const { creatorId, reminderId } = await params;
  const found = await locate(req, creatorId, reminderId);
  if (found.error) return found.error;

  await prisma.creatorReminder.delete({ where: { id: found.id } });
  return NextResponse.json({ ok: true });
}
