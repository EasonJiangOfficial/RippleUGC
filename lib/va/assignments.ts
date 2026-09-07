/**
 * Leader-driven VA↔creator assignment, shared by the brand
 * (`/api/brand/team/va-assignments`) and community
 * (`/api/community/team/va-assignments`) surfaces. Mirrors
 * lib/editor/assignments.ts: the two routes differ only in HOW they authorise
 * (requireBrandSession vs requireCommunityLeader); the org scoping +
 * validation live HERE, written once.
 *
 * WHY THIS EXISTS (H7). The community team page used to call the BRAND
 * assignment route, which resolves its org via `requireBrandSession()` —
 * brand-PREFERRED. A leader who holds OWNER/MANAGER in BOTH a brand org and a
 * community org therefore saw the BRAND's roster on /community/team?tab=vas,
 * and "Assign" wrote against the BRAND. The community twin needs the identical
 * tenancy rules, so they are extracted rather than copied.
 *
 * Both parties MUST belong to the SAME org (`brandId`):
 *   - the VA is a BrandTeamMember with role VA;
 *   - the creator is a BrandMembership creator of the org.
 * Every mutation re-verifies this so a guessed id can never cross orgs.
 *
 * MONEY-FREE: only names/emails are read — never pay/payout fields.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { VA_ROLE, VA_MAX_CREATORS, resolveVaMaxCreators } from "@/lib/va/auth";

export interface OrgVaPerson {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
}

export interface OrgVaAssignmentRow {
  vaUserId: string;
  creatorUserId: string;
}

export interface OrgVaData {
  vas: OrgVaPerson[];
  creators: OrgVaPerson[];
  assignments: OrgVaAssignmentRow[];
  maxPerVa: number;
}

/** List the org's VAs, assignable creators, and existing VA↔creator links. */
export async function getOrgVaData(brandId: string): Promise<OrgVaData> {
  const [vaMembers, creatorMembers] = await Promise.all([
    prisma.brandTeamMember.findMany({
      where: { brandId, role: VA_ROLE },
      select: {
        userId: true,
        user: { select: { name: true, email: true, image: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
    prisma.brandMembership.findMany({
      where: { brandId },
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

  return {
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
  };
}

export type AssignVaResult =
  | { status: "ok" }
  | { status: "invalid-va" }
  | { status: "invalid-creator" }
  | { status: "taken" }
  | { status: "cap"; cap: number }
  | { status: "conflict" };

/** Internal control-flow error carrying the caller-facing result. */
class AssignError extends Error {
  constructor(public readonly result: AssignVaResult) {
    super("assign");
  }
}

/**
 * Link a VA to a creator within `brandId`. Both memberships are re-validated in
 * a SERIALIZABLE transaction alongside the per-VA cap, so a concurrent assign
 * can never exceed it.
 */
export async function assignVaToCreator(
  brandId: string,
  vaUserId: string,
  creatorUserId: string,
): Promise<AssignVaResult> {
  try {
    await prisma.$transaction(
      async (tx) => {
        // Both ends MUST belong to THIS org (org scoping / IDOR guard).
        const [vaSeat, membership] = await Promise.all([
          tx.brandTeamMember.findFirst({
            where: { brandId, userId: vaUserId, role: VA_ROLE },
            select: { id: true },
          }),
          tx.brandMembership.findFirst({
            where: { brandId, creatorId: creatorUserId },
            select: { id: true },
          }),
        ]);
        if (!vaSeat) throw new AssignError({ status: "invalid-va" });
        if (!membership) throw new AssignError({ status: "invalid-creator" });

        // creatorUserId is globally UNIQUE — a creator has at most one VA.
        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId },
          select: { vaUserId: true },
        });
        if (existingForCreator) {
          if (existingForCreator.vaUserId === vaUserId) return; // idempotent
          throw new AssignError({ status: "taken" });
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
        if (count >= cap) throw new AssignError({ status: "cap", cap });

        await tx.vaAssignment.create({ data: { vaUserId, creatorUserId } });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof AssignError) return e.result;
    // Serializable retry conflict or the unique constraint racing a concurrent
    // assign — surface as a soft conflict the client can retry.
    return { status: "conflict" };
  }

  return { status: "ok" };
}

/**
 * Remove a creator's VA link within this org. Scoped BOTH ways — the creator
 * must be a member of THIS org and the assignment's VA must be VA staff of THIS
 * org — otherwise a cross-org owner could clear another org's assignment.
 *
 * Returns false when no such in-org assignment exists (caller → 404).
 */
export async function unassignVaCreator(
  brandId: string,
  creatorUserId: string,
): Promise<boolean> {
  const assignment = await prisma.vaAssignment.findFirst({
    where: {
      creatorUserId,
      creator: { creatorMemberships: { some: { brandId } } },
      va: { teamMemberships: { some: { brandId, role: VA_ROLE } } },
    },
    select: { id: true },
  });
  if (!assignment) return false;

  await prisma.vaAssignment.delete({ where: { id: assignment.id } });
  return true;
}
