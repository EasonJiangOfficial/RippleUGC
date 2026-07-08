/**
 * Admin VA↔creator assignment routes (platform-wide).
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { VA_ROLE, VA_MAX_CREATORS } from "@/lib/va/auth";
import { countAssignmentsByVa } from "@/lib/ultra/capacity";
import {
  checkVaCapacity,
  capacityRejectionMessage,
} from "@/lib/ultra/va-capacity";

/** GET — all VAs, Ultra creators, and current assignments. */
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  const [vaMembers, ultraCreators, assignments] = await Promise.all([
    prisma.brandTeamMember.findMany({
      where: { role: VA_ROLE },
      select: {
        brandId: true,
        userId: true,
        user: { select: { name: true, email: true } },
        brand: { select: { brandName: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
    prisma.user.findMany({
      where: { plan: "ULTRA", role: "CREATOR" },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
    }),
    prisma.vaAssignment.findMany({
      select: { id: true, vaUserId: true, creatorUserId: true },
    }),
  ]);

  const countsByVa = countAssignmentsByVa(assignments);

  return NextResponse.json({
    vas: vaMembers.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      orgName: m.brand.brandName,
      assignedCount: countsByVa.get(m.userId) ?? 0,
    })),
    creators: ultraCreators,
    assignments: assignments.map((a) => ({
      id: a.id,
      vaUserId: a.vaUserId,
      creatorUserId: a.creatorUserId,
    })),
    maxPerVa: VA_MAX_CREATORS,
  });
}

const assignSchema = z.object({
  vaUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

const unassignSchema = z.object({
  creatorUserId: z.string().min(1),
});

class AssignError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** POST — assign a creator to a VA (admin, platform-wide). */
export async function POST(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { vaUserId, creatorUserId } = parsed.data;

  try {
    await prisma.$transaction(
      async (tx) => {
        const [vaSeat, creator] = await Promise.all([
          tx.brandTeamMember.findFirst({
            where: { userId: vaUserId, role: VA_ROLE },
            select: { id: true },
          }),
          tx.user.findUnique({
            where: { id: creatorUserId },
            select: { id: true, plan: true, role: true },
          }),
        ]);
        if (!vaSeat) throw new AssignError(404, "VA not found");
        if (!creator || creator.plan !== "ULTRA" || creator.role !== "CREATOR") {
          throw new AssignError(404, "Ultra creator not found");
        }

        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId },
          select: { vaUserId: true },
        });
        if (existingForCreator) {
          if (existingForCreator.vaUserId === vaUserId) return;
          throw new AssignError(
            409,
            "This creator is already assigned to another VA",
          );
        }

        const count = await tx.vaAssignment.count({ where: { vaUserId } });
        if (count >= VA_MAX_CREATORS) {
          throw new AssignError(
            409,
            `A VA can manage at most ${VA_MAX_CREATORS} creators`,
          );
        }

        // A VA with NO VaProfile row cannot be assigned: dispatch
        // (loadUltraScheduleContext) THROWS on the missing row and holds EVERY
        // post for that VA, so the mutating guard must not accept what dispatch
        // rejects (do NOT auto-create a default shift — that resurrects the
        // silent-wrong-hours bug Inc-3 made dispatch throw on).
        const vaProfile = await tx.vaProfile.findUnique({
          where: { vaUserId },
          select: { id: true },
        });
        if (!vaProfile) {
          throw new AssignError(
            409,
            "Set this VA's shift (VaProfile) before assigning creators.",
          );
        }

        // Capacity/phase guard: would the VA's shift still absorb the warmup
        // load once this creator's brand campaigns join the roster? Reject an
        // over-capacity or phase-infeasible result (do NOT reimplement the math
        // — the shared Inc-1 capacityGuard decides). `requireProfile` re-asserts
        // the real shift so it never falls back to default hours. Runs inside
        // this Serializable tx so the roster it reads matches what we commit.
        const report = await checkVaCapacity(
          vaUserId,
          { extraCreatorIds: [creatorUserId], requireProfile: true },
          tx,
        );
        if (!report.ok) {
          throw new AssignError(409, capacityRejectionMessage(report));
        }

        await tx.vaAssignment.create({ data: { vaUserId, creatorUserId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof AssignError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: "That assignment changed, please try again" },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true });
}

/** DELETE — unassign a creator from their VA. */
export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = unassignSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }
  const { creatorUserId } = parsed.data;

  const assignment = await prisma.vaAssignment.findUnique({
    where: { creatorUserId },
    select: { id: true },
  });
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
  }

  await prisma.vaAssignment.delete({ where: { id: assignment.id } });
  return NextResponse.json({ ok: true });
}
