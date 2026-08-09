/**
 * GET  /api/org/members/[creatorId]/reminders?orgKind=brand|community[&includeDone=1]
 *   List MY OWN reminders about one roster creator, soonest first. Live
 *   (not-done) only by default; `includeDone=1` appends the acknowledged ones so
 *   the card can show recent history.
 * POST /api/org/members/[creatorId]/reminders?orgKind=brand|community
 *   Set a reminder. Body { dueOn: "YYYY-MM-DD", body: string }.
 *
 * These are a manager's private notes ABOUT a person, never notifications TO
 * them: this route family has no creator-facing read (the creator's own
 * /api/creator|/api/community/member surfaces do not query CreatorReminder at
 * all) and writes nothing to Notification, the email outbox or Discord.
 *
 * Tenancy (no IDOR) — TWO predicates on every read, never one:
 *  - the org is ALWAYS session-resolved (requireOrgSession, owner OR manager),
 *    from the REQUIRED ?orgKind so a user holding both a brand seat and a
 *    community seat cannot be served the wrong tenant's rows;
 *  - the (org, creatorId) BrandMembership row must exist → else 404, before any
 *    read or write. A second org that shares this creator has a DIFFERENT
 *    membership row, so it can never reach these rows;
 *  - AND the rows are filtered to `createdByUserId === org.userId`, so a
 *    COLLEAGUE on the SAME org does not see this manager's private notes either.
 *    Both halves come from {@link reminderOwnerScope} so no call site can
 *    express only one of them.
 *  - createdByUserId is stamped as the REAL signed-in person (org.userId), never
 *    org.brandId — a MANAGER seat's userId differs from the org owner's.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  CREATOR_REMINDER_PAGE_SIZE,
  MAX_LIVE_REMINDERS_PER_CREATOR,
  parseCalendarDate,
  parseOrgKindParam,
  parseReminderBody,
  toReminderPayload,
} from "@/lib/org/creator-reminders";

/** Resolve the acting org + assert the creator is on ITS roster. */
async function resolveMembership(
  req: NextRequest,
  creatorId: string,
): Promise<
  | { error: NextResponse; membershipId: null; userId: null; orgId: null }
  | { error: null; membershipId: string; userId: string; orgId: string }
> {
  const orgKindResult = parseOrgKindParam(
    req.nextUrl.searchParams.getAll("orgKind"),
  );
  if (orgKindResult.error !== null) {
    return {
      error: NextResponse.json({ error: orgKindResult.error }, { status: 400 }),
      membershipId: null,
      userId: null,
      orgId: null,
    };
  }

  const org = await requireOrgSession(orgKindResult.orgKind);
  if (org.error) {
    return { error: org.error, membershipId: null, userId: null, orgId: null };
  }

  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: org.brandId, creatorId } },
    select: { id: true },
  });
  if (!membership) {
    return {
      error: NextResponse.json({ error: "Member not found" }, { status: 404 }),
      membershipId: null,
      userId: null,
      orgId: null,
    };
  }
  return {
    error: null,
    membershipId: membership.id,
    userId: org.userId,
    orgId: org.brandId,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const { creatorId } = await params;
  const resolved = await resolveMembership(req, creatorId);
  if (resolved.error) return resolved.error;

  const includeDone = req.nextUrl.searchParams.get("includeDone") === "1";

  const rows = await prisma.creatorReminder.findMany({
    where: {
      // MY rows on THIS membership: the owner predicate is what keeps a
      // colleague on the same org from reading these.
      membershipId: resolved.membershipId,
      createdByUserId: resolved.userId,
      ...(includeDone ? {} : { doneAt: null }),
    },
    // Live ones first, then soonest due. `dueOn` is a "YYYY-MM-DD" string and
    // sorts chronologically because ISO-8601 dates sort lexicographically.
    orderBy: [{ doneAt: "asc" }, { dueOn: "asc" }, { createdAt: "asc" }],
    take: CREATOR_REMINDER_PAGE_SIZE,
  });

  return NextResponse.json({
    reminders: rows.map((r) => toReminderPayload(r)),
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string }> },
) {
  const { creatorId } = await params;
  const resolved = await resolveMembership(req, creatorId);
  if (resolved.error) return resolved.error;

  const raw = (await req.json().catch(() => null)) as {
    dueOn?: unknown;
    body?: unknown;
  } | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const dueResult = parseCalendarDate(raw.dueOn);
  if (dueResult.error !== null) {
    return NextResponse.json({ error: dueResult.error }, { status: 400 });
  }
  const bodyResult = parseReminderBody(raw.body);
  if (bodyResult.error !== null) {
    return NextResponse.json({ error: bodyResult.error }, { status: 400 });
  }

  // Bound the unbounded child table. Only LIVE reminders count, so the cap is
  // always clearable by acknowledging the work rather than by deleting history.
  // Cap MY OWN live reminders for this creator — a colleague's rows must not
  // consume my budget, so this counts the same scope the list read uses.
  const live = await prisma.creatorReminder.count({
    where: {
      membershipId: resolved.membershipId,
      createdByUserId: resolved.userId,
      doneAt: null,
    },
  });
  if (live >= MAX_LIVE_REMINDERS_PER_CREATOR) {
    return NextResponse.json(
      {
        error: `You already have ${MAX_LIVE_REMINDERS_PER_CREATOR} open reminders for this person — clear some first`,
      },
      { status: 400 },
    );
  }

  // No past-date rejection: a manager backdating a reminder means "this is
  // already overdue", which is a legitimate way to put something on today's
  // dashboard. The dashboard's `dueOn <= today` predicate surfaces it at once.
  const created = await prisma.creatorReminder.create({
    data: {
      membershipId: resolved.membershipId,
      dueOn: dueResult.date,
      body: bodyResult.body,
      createdByUserId: resolved.userId,
    },
  });

  return NextResponse.json(
    { reminder: toReminderPayload(created) },
    { status: 201 },
  );
}
