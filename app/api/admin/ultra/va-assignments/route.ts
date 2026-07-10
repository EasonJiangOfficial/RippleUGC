/**
 * Admin VA↔creator assignment routes (platform-wide).
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { VA_ROLE, VA_MAX_CREATORS, resolveVaMaxCreators } from "@/lib/va/auth";
import { countAssignmentsByVa } from "@/lib/ultra/capacity";
import {
  checkVaCapacity,
  capacityRejectionMessage,
} from "@/lib/ultra/va-capacity";
import { transferOrCancelVaWarmup } from "@/lib/va/warmup-transfer";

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

  // Per-VA configurable cap — the tab renders each VA's OWN maxCreators (not the
  // constant). VAs without a profile row fall back to the default via
  // resolveVaMaxCreators(null).
  const profiles = await prisma.vaProfile.findMany({
    where: { vaUserId: { in: vaMembers.map((m) => m.userId) } },
    select: { vaUserId: true, maxCreators: true },
  });
  const maxByVa = new Map(profiles.map((p) => [p.vaUserId, p.maxCreators]));

  return NextResponse.json({
    vas: vaMembers.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      orgName: m.brand.brandName,
      assignedCount: countsByVa.get(m.userId) ?? 0,
      maxCreators: resolveVaMaxCreators(
        maxByVa.has(m.userId) ? { maxCreators: maxByVa.get(m.userId)! } : null,
      ),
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
            select: { id: true, plan: true, role: true, brandId: true },
          }),
        ]);
        if (!vaSeat) throw new AssignError(404, "VA not found");
        if (!creator || creator.plan !== "ULTRA" || creator.role !== "CREATOR") {
          throw new AssignError(404, "Ultra creator not found");
        }

        // (S6) ORG MATCH: the VA seat must be in the SAME org the creator belongs
        // to. requireVa (lib/va/auth.ts) scopes a VA's creators by BOTH assignment
        // AND org membership, and dispatch mints warmup/edit tasks per that org —
        // so a cross-org assignment produces work the VA can NEVER see (invisible
        // tasks, requireVa excludes them). A creator with no org is unassignable.
        if (!creator.brandId) {
          throw new AssignError(
            409,
            "This creator has no organization yet — set the creator's brand before assigning a VA.",
          );
        }
        const orgVaSeat = await tx.brandTeamMember.findFirst({
          where: { userId: vaUserId, role: VA_ROLE, brandId: creator.brandId },
          select: { id: true },
        });
        if (!orgVaSeat) {
          throw new AssignError(
            409,
            "That VA belongs to a different organization than this creator.",
          );
        }

        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId },
          select: { id: true, vaUserId: true },
        });
        // Idempotent no-op: already this exact VA.
        if (existingForCreator && existingForCreator.vaUserId === vaUserId) {
          return;
        }
        // (S7) REASSIGN when a DIFFERENT VA currently holds the creator: the
        // capacity/profile guards below apply to the NEW VA, then we move the
        // assignment AND transfer the warmup work in ONE tx (see the update +
        // transferOrCancelVaWarmup below). The creator is still on the old VA at
        // this point, so the target VA's count/roster correctly EXCLUDES them.
        const isReassign = Boolean(existingForCreator);

        // Load the VA's profile — including their CONFIGURABLE creator cap
        // (maxCreators) — INSIDE this Serializable tx, so the cap compared
        // against the in-tx count below is the VA's own value and a concurrent
        // assignment can't push past it. `resolveVaMaxCreators(null)` falls back
        // to the default VA_MAX_CREATORS when the VA has no profile row (that
        // case is then rejected by the shift precondition just after).
        const vaProfile = await tx.vaProfile.findUnique({
          where: { vaUserId },
          select: { id: true, maxCreators: true },
        });
        const cap = resolveVaMaxCreators(vaProfile);

        const count = await tx.vaAssignment.count({ where: { vaUserId } });
        if (count >= cap) {
          throw new AssignError(
            409,
            `A VA can manage at most ${cap} creators`,
          );
        }

        // A VA with NO VaProfile row cannot be assigned: dispatch
        // (loadUltraScheduleContext) THROWS on the missing row and holds EVERY
        // post for that VA, so the mutating guard must not accept what dispatch
        // rejects (do NOT auto-create a default shift — that resurrects the
        // silent-wrong-hours bug Inc-3 made dispatch throw on).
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

        if (isReassign) {
          // Move the (unique) assignment to the new VA and transfer the creator's
          // actionable warmup work so it doesn't stay stranded under the old VA
          // (per-post VaWarmupTask.vaUserId is denormalized; the daily
          // [connectedAccountId, day] unique would block re-mint for the new VA).
          await tx.vaAssignment.update({
            where: { creatorUserId },
            data: { vaUserId },
          });
          await transferOrCancelVaWarmup(tx, {
            creatorUserId,
            toVaUserId: vaUserId,
          });
        } else {
          await tx.vaAssignment.create({ data: { vaUserId, creatorUserId } });
        }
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

  // (S7 UNASSIGN) Delete the assignment AND cancel the creator's stranded warmup
  // work in ONE tx: without this the per-post VaWarmupTask rows keep vaUserId=A
  // (now invisible — A is no longer assigned) and the daily WarmupTask rows sit
  // unclaimed under a VA who no longer manages the creator. Terminal
  // (DONE/MISSED/window-past) rows are preserved for accounting.
  await prisma.$transaction(async (tx) => {
    await tx.vaAssignment.delete({ where: { id: assignment.id } });
    await transferOrCancelVaWarmup(tx, { creatorUserId });
  });
  return NextResponse.json({ ok: true });
}
