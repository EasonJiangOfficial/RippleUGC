/**
 * GET  /api/org/members/[creatorId]/reminders?orgKind=brand|community[&includeDone=1]
 *   List THE ORG'S reminders about one roster creator, soonest first. Live
 *   (not-done) only by default; `includeDone=1` appends the acknowledged ones so
 *   the card can show recent history.
 * POST /api/org/members/[creatorId]/reminders?orgKind=brand|community
 *   Set a reminder. Body { dueOn: "YYYY-MM-DD", body: string }.
 *
 * These are the TEAM's notes ABOUT a person, never notifications TO them: this
 * route family has no creator-facing read (the creator's own
 * /api/creator|/api/community/member surfaces do not query CreatorReminder at
 * all) and writes nothing to Notification, the email outbox or Discord.
 *
 * ORG-VISIBLE SINCE 2026-08-09 (a reversal — owner: "it should just show the
 * reminder to whoever is logged in"). The author predicate that used to ride
 * every query here is GONE; see lib/org/creator-reminders.ts for both quotes.
 *
 * Tenancy (no IDOR) — the two org predicates are now the WHOLE boundary:
 *  - the org is ALWAYS session-resolved (requireOrgSession, owner OR manager),
 *    from the REQUIRED ?orgKind so a user holding both a brand seat and a
 *    community seat cannot be served the wrong tenant's rows;
 *  - the (org, creatorId) BrandMembership row must exist → else 404, before any
 *    read or write. A second org that shares this creator has a DIFFERENT
 *    membership row, so it can never reach these rows, and every query below is
 *    keyed on that session-resolved membership id.
 *  - createdByUserId is still stamped as the REAL signed-in person (org.userId),
 *    never org.brandId — but it is now ATTRIBUTION ("set by Sam"), not audience.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOrgSession } from "@/lib/brand-auth";
import {
  CREATOR_REMINDER_PAGE_SIZE,
  MAX_LIVE_REMINDERS_PER_CREATOR,
  REMINDER_AUTHOR_SELECT,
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
      // THE ORG's rows on THIS membership. The membership id is itself
      // (session org × path creator), so it IS the tenant predicate — there is
      // no author filter any more, on purpose.
      membershipId: resolved.membershipId,
      ...(includeDone ? {} : { doneAt: null }),
    },
    // Live ones first, then soonest due. `dueOn` is a "YYYY-MM-DD" string and
    // sorts chronologically because ISO-8601 dates sort lexicographically.
    orderBy: [{ doneAt: "asc" }, { dueOn: "asc" }, { createdAt: "asc" }],
    take: CREATOR_REMINDER_PAGE_SIZE,
    // Colleagues see each other's rows now, so every row must say whose it is.
    include: { createdBy: REMINDER_AUTHOR_SELECT },
  });

  return NextResponse.json({
    reminders: rows.map((r) => toReminderPayload(r, resolved.userId)),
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
  //
  // Counted ORG-WIDE for this creator, not per author (it used to be per
  // author). The cap exists to bound what the card and the dashboard RENDER,
  // and both now render every manager's rows — so a per-author cap of 100 would
  // let five managers put 500 live reminders on one person's card and defeat
  // the bound entirely. Same scope as the list read directly above.
  const live = await prisma.creatorReminder.count({
    where: {
      membershipId: resolved.membershipId,
      doneAt: null,
    },
  });
  if (live >= MAX_LIVE_REMINDERS_PER_CREATOR) {
    return NextResponse.json(
      {
        error: `This person already has ${MAX_LIVE_REMINDERS_PER_CREATOR} open reminders — clear some first`,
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
      // ATTRIBUTION, not audience: the real signed-in person, so the card can
      // say "set by Sam" to the rest of the team.
      createdByUserId: resolved.userId,
    },
    include: { createdBy: REMINDER_AUTHOR_SELECT },
  });

  return NextResponse.json(
    { reminder: toReminderPayload(created, resolved.userId) },
    { status: 201 },
  );
}
