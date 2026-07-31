/**
 * GET/POST /api/ultra/apply — in-app Ultra application for authenticated creators.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type UltraApplicationStatus } from "@prisma/client";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import {
  MANAGED_CREATOR_SELECT,
  isVaManagedCreator,
} from "@/lib/va/managed-creator";
import {
  buildUltraApplicationReceivedEmail,
  ultraApplicationReceivedMessageKey,
} from "@/lib/email/ultra-application";
import {
  getUltraApplyBlockReason,
  ultraApplyBlockMessage,
} from "@/lib/ultra/apply-eligibility";
import {
  formatUltraApplicationNotes,
  persistUltraLead,
} from "@/lib/ultra/lead-qualification";

const applySchema = z
  .object({
    email: z.string().email().optional(),
    monthlyRevenue: z.number().int().min(0).max(100_000_000),
    deals: z.number().int().min(0).max(100_000),
    videosPerDay: z.number().int().min(0).max(1000),
  })
  .strict();

export async function GET() {
  const { userId, session, error } = await requireSession();
  if (error) return error;

  const [application, user, assignment] = await Promise.all([
    prisma.ultraApplication.findUnique({
      where: { userId: userId! },
      select: {
        id: true,
        status: true,
        notes: true,
        appliedAt: true,
        reviewedAt: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: userId! },
      select: { plan: true, name: true },
    }),
    prisma.vaAssignment.findUnique({
      where: { creatorUserId: userId! },
      select: {
        va: { select: { name: true, email: true, image: true } },
      },
    }),
  ]);

  const plan = user?.plan ?? "FREE";
  // "Already approved" used to be inferred from `plan === "ULTRA"` — approval
  // WAS the plan grant. Spec Q17 deleted the tier and approval no longer touches
  // the plan, so the ROSTER row is the observable fact that the creator is being
  // fulfilled; the application row itself carries the decision otherwise. See
  // lib/va/managed-creator.ts.
  const effectiveStatus = assignment
    ? "APPROVED"
    : application?.status ?? "NONE";

  return NextResponse.json({
    status: effectiveStatus,
    plan,
    application,
    assignedVa:
      effectiveStatus === "APPROVED" && assignment
        ? {
            name: assignment.va.name,
            email: assignment.va.email,
            image: assignment.va.image,
          }
        : null,
    sessionRole: (session?.user as { role?: string })?.role ?? "CREATOR",
  });
}

export async function POST(req: NextRequest) {
  const { userId, session, error } = await requireSession();
  if (error) return error;

  const sessionUser = session?.user as { role?: string; email?: string };
  const block = await getUltraApplyBlockReason(userId!, sessionUser?.role);
  if (block) {
    return NextResponse.json(
      { error: ultraApplyBlockMessage(block) },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = applySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const existing = await prisma.ultraApplication.findUnique({
    where: { userId: userId! },
    select: { status: true },
  });
  if (existing && (existing.status === "PENDING" || existing.status === "APPROVED")) {
    return NextResponse.json(
      { error: "You already have an active Ultra application" },
      { status: 409 },
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { name: true, email: true, ...MANAGED_CREATOR_SELECT },
  });
  if (isVaManagedCreator(user)) {
    return NextResponse.json(
      { error: "You are already on the managed service" },
      { status: 409 },
    );
  }

  const email = (parsed.data.email ?? user?.email ?? sessionUser?.email ?? "").trim();
  if (!email) {
    return NextResponse.json({ error: "Email is required" }, { status: 400 });
  }

  const lead = await persistUltraLead({
    email,
    monthlyRevenue: parsed.data.monthlyRevenue,
    deals: parsed.data.deals,
    videosPerDay: parsed.data.videosPerDay,
    userId: userId!,
  });

  const notes = formatUltraApplicationNotes(
    {
      email,
      monthlyRevenue: parsed.data.monthlyRevenue,
      deals: parsed.data.deals,
      videosPerDay: parsed.data.videosPerDay,
      userId: userId!,
    },
    lead.qualified,
  );

  const newStatus: UltraApplicationStatus = lead.qualified
    ? "WAITLISTED"
    : "PENDING";
  const applicationSelect = {
    id: true,
    status: true,
    appliedAt: true,
    notes: true,
  } as const;
  type ApplicationRow = {
    id: string;
    status: UltraApplicationStatus;
    appliedAt: Date;
    notes: string | null;
  };
  const decidedResponse = () =>
    NextResponse.json({ error: "Application already decided" }, { status: 409 });

  // S8: a status-CONDITIONAL write (compare-and-set), NOT a blind upsert. The
  // eligibility guards above are separate reads; an admin `approve` can commit
  // between them and this write. A blind upsert would reset the just-APPROVED
  // row back to WAITLISTED/PENDING and NULL reviewedAt/reviewedByAdminId,
  // resurrecting it into a re-approvable state (the approve route claims from
  // {PENDING, WAITLISTED}) → double side effects. Only a genuinely re-appliable
  // row (REJECTED / WAITLISTED) is ever overwritten.
  //
  // B4 (DEFERRED by the review gate — owner decision, not a pilot blocker): a
  // legitimate re-apply KEEPS the reset of reviewedAt/reviewedByAdminId so the
  // row reads as un-reviewed again (the admin UI treats reviewedAt=null as
  // "needs review"). `notes` is REPLACED with the fresh applicant data — we do
  // NOT overload it to preserve prior rejection text. Retaining prior-decision
  // history (immutable prior-decision fields + a reapply cooldown + a migration)
  // is intentionally out of scope this round pending an owner call; see PR body.
  const reapplied = await prisma.ultraApplication.updateMany({
    where: { userId: userId!, status: { in: ["REJECTED", "WAITLISTED"] } },
    data: {
      status: newStatus,
      notes,
      appliedAt: new Date(),
      reviewedAt: null,
      reviewedByAdminId: null,
    },
  });

  let application: ApplicationRow;
  if (reapplied.count === 0) {
    // No re-appliable row matched. Either the application raced into a decided
    // state (APPROVED / plan flipped to ULTRA) after our guard read, or there
    // is simply no row yet (a brand-new applicant).
    const [current, freshUser] = await Promise.all([
      prisma.ultraApplication.findUnique({
        where: { userId: userId! },
        select: applicationSelect,
      }),
      prisma.user.findUnique({
        where: { id: userId! },
        select: MANAGED_CREATOR_SELECT,
      }),
    ]);
    if (current || isVaManagedCreator(freshUser)) {
      // A decision already landed (APPROVED / already rostered) or a row exists
      // in a non-reappliable state — never resurrect it.
      return decidedResponse();
    }
    // Genuinely new applicant → create. A concurrent create loses the unique
    // (userId) race with P2002 → treat as already-decided rather than 500.
    try {
      application = await prisma.ultraApplication.create({
        data: { userId: userId!, status: newStatus, notes },
        select: applicationSelect,
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        return decidedResponse();
      }
      throw err;
    }
  } else {
    // Re-apply committed — re-read the fresh row for the response shape.
    const updated = await prisma.ultraApplication.findUnique({
      where: { userId: userId! },
      select: applicationSelect,
    });
    if (!updated) return decidedResponse();
    application = updated;
  }

  if (user?.email) {
    const { subject, html } = buildUltraApplicationReceivedEmail({
      creatorName: user.name,
    });
    await enqueueEmail({
      messageKey: ultraApplicationReceivedMessageKey(userId!),
      to: user.email,
      subject,
      html,
    });
  }

  return NextResponse.json({
    application,
    qualified: lead.qualified,
    waitlisted: lead.waitlisted,
  });
}
