/**
 * Org VA↔creator assignment routes (leader/owner only).
 *
 * A VA is org team staff (BrandTeamMember.role === "VA"). Here the org OWNER
 * links a VA to specific CREATORS who are members (BrandMembership) of the
 * SAME org, so the VA can manage their posting + warmup schedules on /va.
 *
 * ORG-SCOPED (every read/write is bounded to the acting owner's org, resolved
 * server-side via requireBrandOwner — works for both brand and community orgs,
 * since a community is a BRAND-role org):
 *   - GET  → the org's VAs, its assignable creators, and current assignments.
 *   - POST → assign a creator to a VA (both must belong to this org; ≤3 per VA,
 *            enforced in a serializable tx; creatorUserId is globally UNIQUE so
 *            a creator has at most one VA).
 *   - DELETE → unassign a creator from a VA (scoped to this org's VAs).
 *
 * NO new schema: BrandTeamMember.role (String) + the existing VaAssignment
 * model. MONEY-FREE: only names/emails are read — never pay/payout fields.
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { requireTeamInviteManager } from "@/lib/team/invite-link-http";
import { VA_ROLE, VA_MAX_CREATORS, resolveVaMaxCreators } from "@/lib/va/auth";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";

/** GET — the org's VAs, assignable creators, and existing VA↔creator links. */
export async function GET() {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "vas");
  if (disabled) return disabled;

  const [vaMembers, creatorMembers] = await Promise.all([
    prisma.brandTeamMember.findMany({
      where: { brandId: brandId!, role: VA_ROLE },
      select: {
        userId: true,
        user: { select: { name: true, email: true, image: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
    prisma.brandMembership.findMany({
      where: { brandId: brandId! },
      select: {
        creatorId: true,
        creator: { select: { name: true, email: true, image: true } },
      },
      orderBy: { joinedAt: "asc" },
    }),
  ]);

  const vaUserIds = vaMembers.map((m) => m.userId);
  const creatorUserIds = creatorMembers.map((m) => m.creatorId);

  // Only assignments whose BOTH ends are in this org (defensive intersection).
  const assignments =
    vaUserIds.length && creatorUserIds.length
      ? await prisma.vaAssignment.findMany({
          where: {
            vaUserId: { in: vaUserIds },
            creatorUserId: { in: creatorUserIds },
          },
          select: { vaUserId: true, creatorUserId: true },
        })
      : [];

  return NextResponse.json({
    vas: vaMembers.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      image: m.user.image,
    })),
    creators: creatorMembers.map((m) => ({
      userId: m.creatorId,
      name: m.creator.name,
      email: m.creator.email,
      image: m.creator.image,
    })),
    assignments,
    maxPerVa: VA_MAX_CREATORS,
  });
}

const assignSchema = z.object({
  vaUserId: z.string().min(1),
  creatorUserId: z.string().min(1),
});

/** POST — assign a creator to a VA within this org. */
export async function POST(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "vas");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;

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
        // Both ends MUST belong to THIS org (org scoping / IDOR guard).
        const [vaSeat, membership] = await Promise.all([
          tx.brandTeamMember.findFirst({
            where: { brandId: brandId!, userId: vaUserId, role: VA_ROLE },
            select: { id: true },
          }),
          tx.brandMembership.findFirst({
            where: { brandId: brandId!, creatorId: creatorUserId },
            select: { id: true },
          }),
        ]);
        if (!vaSeat) throw new AssignError(404, "VA not found in this org");
        if (!membership) {
          throw new AssignError(404, "Creator is not a member of this org");
        }

        // creatorUserId is globally UNIQUE — a creator has at most one VA.
        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId },
          select: { vaUserId: true },
        });
        if (existingForCreator) {
          if (existingForCreator.vaUserId === vaUserId) return; // idempotent
          throw new AssignError(
            409,
            "This creator is already assigned to another VA",
          );
        }

        // Cap: a VA manages at most their configurable maxCreators (VaProfile),
        // falling back to the default when no profile row exists. Loaded IN-TX
        // with the count so a concurrent assign can't exceed the cap.
        const vaProfile = await tx.vaProfile.findUnique({
          where: { vaUserId },
          select: { maxCreators: true },
        });
        const cap = resolveVaMaxCreators(vaProfile);
        const count = await tx.vaAssignment.count({ where: { vaUserId } });
        if (count >= cap) {
          throw new AssignError(
            409,
            `A VA can manage at most ${cap} creators`,
          );
        }

        await tx.vaAssignment.create({ data: { vaUserId, creatorUserId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof AssignError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    // Serializable retry conflict or the unique constraint racing a concurrent
    // assign — surface as a soft conflict the client can retry.
    return NextResponse.json(
      { error: "That assignment changed, please try again" },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true });
}

const unassignSchema = z.object({
  creatorUserId: z.string().min(1),
});

/** DELETE — unassign a creator from their VA (scoped to this org's VAs). */
export async function DELETE(req: NextRequest) {
  const { userId, brandId, error } = await requireBrandSession();
  if (error) return error;
  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "vas");
  if (disabled) return disabled;

  const denied = await requireTeamInviteManager(brandId!, userId!);
  if (denied) return denied;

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

  // Scope: the creator must be a member of THIS org, and the assignment's VA
  // must be a VA staff of THIS org — otherwise a cross-org owner could clear
  // another org's assignment.
  const assignment = await prisma.vaAssignment.findFirst({
    where: {
      creatorUserId,
      creator: { creatorMemberships: { some: { brandId: brandId! } } },
      va: { teamMemberships: { some: { brandId: brandId!, role: VA_ROLE } } },
    },
    select: { id: true },
  });
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found" }, { status: 404 });
  }

  await prisma.vaAssignment.delete({ where: { id: assignment.id } });
  return NextResponse.json({ ok: true });
}

/** Internal control-flow error carrying an HTTP status. */
class AssignError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
