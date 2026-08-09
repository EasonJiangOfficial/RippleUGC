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
 * Tenancy (no IDOR): the reminder is looked up by the path id AND
 * {@link reminderOwnerScope} — i.e. `createdByUserId === the signed-in user` AND
 * `membership.brandId === the session org` — AND the path creatorId. So an id
 * belonging to another ORG *or to a COLLEAGUE on the same org* is
 * indistinguishable from a nonexistent one (404, never 403 — a 403 would confirm
 * the id exists somewhere). The org predicate rides the relation filter rather
 * than a denormalised column, so it cannot be satisfied by a stale copy of
 * brandId, and the owner predicate is a plain column on the row itself.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  parseCalendarDate,
  parseOrgKindParam,
  parseReminderBody,
  reminderOwnerScope,
  toReminderPayload,
} from "@/lib/org/creator-reminders";

/**
 * Resolve the acting org and locate the reminder inside the caller's OWN scope.
 * Returns 404 for a reminder belonging to another org OR to a colleague on the
 * same org — never 403, which would confirm the id exists somewhere.
 */
async function locate(
  req: NextRequest,
  creatorId: string,
  reminderId: string,
): Promise<{ error: NextResponse; id: null } | { error: null; id: string }> {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return {
      error: NextResponse.json({ error: orgKindResult.error }, { status: 400 }),
      id: null,
    };
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) return { error: org.error, id: null };

  const scope = reminderOwnerScope(org.userId, org.brandId);
  const reminder = await prisma.creatorReminder.findFirst({
    where: {
      id: reminderId,
      createdByUserId: scope.createdByUserId,
      membership: { ...scope.membership, creatorId },
    },
    select: { id: true },
  });
  if (!reminder) {
    return {
      error: NextResponse.json({ error: "Reminder not found" }, { status: 404 }),
      id: null,
    };
  }
  return { error: null, id: reminder.id };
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
  });

  return NextResponse.json({
    reminder: toReminderPayload(updated),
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
