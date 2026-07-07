/**
 * GET/POST /api/ultra/apply — in-app Ultra application for authenticated creators.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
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
  const effectiveStatus =
    plan === "ULTRA"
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
    select: { plan: true, name: true, email: true },
  });
  if (user?.plan === "ULTRA") {
    return NextResponse.json(
      { error: "You are already on Ripple Ultra" },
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

  const application = await prisma.ultraApplication.upsert({
    where: { userId: userId! },
    create: {
      userId: userId!,
      status: lead.qualified ? "WAITLISTED" : "PENDING",
      notes,
    },
    update: {
      status: lead.qualified ? "WAITLISTED" : "PENDING",
      notes,
      appliedAt: new Date(),
      reviewedAt: null,
      reviewedByAdminId: null,
    },
    select: {
      id: true,
      status: true,
      appliedAt: true,
      notes: true,
    },
  });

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
