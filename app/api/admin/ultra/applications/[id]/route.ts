/**
 * PATCH /api/admin/ultra/applications/[id] — approve / reject / waitlist.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { sendUltraApplicationEmail, type UltraApplicationDecision } from "@/lib/email/ultra-application";

const patchSchema = z.object({
  action: z.enum(["approve", "reject", "waitlist"]),
  notes: z.string().max(5000).optional(),
});

const ACTION_TO_STATUS: Record<
  z.infer<typeof patchSchema>["action"],
  UltraApplicationDecision
> = {
  approve: "APPROVED",
  reject: "REJECTED",
  waitlist: "WAITLISTED",
};

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId: adminId, error } = await requireAdmin();
  if (error) return error;

  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const application = await prisma.ultraApplication.findUnique({
    where: { id },
    include: {
      user: {
        select: { id: true, email: true, name: true, role: true, plan: true },
      },
    },
  });
  if (!application) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  if (application.user.role === "BRAND") {
    return NextResponse.json(
      { error: "Ultra applications are creator-only — reject brand org accounts" },
      { status: 400 },
    );
  }

  const status = ACTION_TO_STATUS[parsed.data.action];
  const reviewedAt = new Date();

  await prisma.$transaction(async (tx) => {
    await tx.ultraApplication.update({
      where: { id },
      data: {
        status,
        notes: parsed.data.notes ?? application.notes,
        reviewedAt,
        reviewedByAdminId: adminId!,
      },
    });

    if (parsed.data.action === "approve") {
      await tx.user.update({
        where: { id: application.userId },
        data: { plan: "ULTRA", trialDecisionMade: true },
      });
    }
  });

  await sendUltraApplicationEmail({
    userId: application.userId,
    to: application.user.email,
    creatorName: application.user.name,
    decision: status,
    reviewedAt,
  });

  return NextResponse.json({ ok: true, status });
}
