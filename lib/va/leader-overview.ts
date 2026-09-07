/**
 * Leader-facing VA overview — org-wide roster + per-VA drill-down.
 *
 * MONEY-FREE: roster membership and assignment counts only.
 *
 * TOMBSTONE (2026-08-26): every row also carried `warmupCompleted` /
 * `warmupTodayDone` / `warmupTodayTotal`, sourced from `getVaSelfPerformance`
 * (lib/va/analytics.ts) which counted `prisma.warmupTask` rows, and the roster
 * was SORTED by `warmupCompleted` descending. All of it belonged to the in-app
 * warmup product. What survives is the ORG VA ROSTER — who the org's VA seats
 * are, which creators each is assigned, and what those creators have connected
 * and scheduled. That is team management, a different feature, and it stays.
 * The rows now sort by name. See lib/posts/warmup-gate.ts.
 */
import { prisma } from "@/lib/prisma";
import { getVaCreatorStats } from "@/lib/va/creator-stats";
import { VA_ROLE } from "@/lib/va/auth";
import { resolveDisplayImage } from "@/lib/resolve-image";

export interface LeaderVaOverviewRow {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  assignedCreators: number;
}

export async function getOrgVasOverview(
  orgId: string,
  opts: { since?: Date } = {},
): Promise<LeaderVaOverviewRow[]> {
  const vaMembers = await prisma.brandTeamMember.findMany({
    where: { brandId: orgId, role: VA_ROLE },
    select: {
      userId: true,
      user: { select: { name: true, email: true, image: true } },
    },
    orderBy: { invitedAt: "asc" },
  });

  if (vaMembers.length === 0) return [];

  const assignments = await prisma.vaAssignment.findMany({
    where: {
      vaUserId: { in: vaMembers.map((m) => m.userId) },
      creatorUserId: {
        in: (
          await prisma.brandMembership.findMany({
            where: { brandId: orgId },
            select: { creatorId: true },
          })
        ).map((m) => m.creatorId),
      },
    },
    select: { vaUserId: true, creatorUserId: true },
  });

  const creatorsByVa = new Map<string, string[]>();
  for (const row of assignments) {
    const list = creatorsByVa.get(row.vaUserId) ?? [];
    list.push(row.creatorUserId);
    creatorsByVa.set(row.vaUserId, list);
  }

  const rows = await Promise.all(
    vaMembers.map(async (member) => {
      const creatorIds = creatorsByVa.get(member.userId) ?? [];
      return {
        userId: member.userId,
        name: member.user.name,
        email: member.user.email,
        // Resolved here: a bare `avatars/<id>/profile.jpg` storage key in an
        // <img src> resolves against the current route and 404s to a
        // broken-image glyph. These rows render as avatars in
        // LeaderVaOverviewView -> AssignedPersonCard.
        image: await resolveDisplayImage(member.user.image),
        assignedCreators: creatorIds.length,
      };
    }),
  );

  rows.sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));

  return rows;
}

export interface LeaderVaDetailCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  connectedAccounts: number;
  upcomingPosts: number;
}

export interface LeaderVaDetail {
  va: LeaderVaOverviewRow;
  creators: LeaderVaDetailCreator[];
}

export async function getOrgVaDetail(
  orgId: string,
  vaUserId: string,
  opts: { since?: Date } = {},
): Promise<LeaderVaDetail | null> {
  const member = await prisma.brandTeamMember.findFirst({
    where: { brandId: orgId, userId: vaUserId, role: VA_ROLE },
    select: { userId: true },
  });
  if (!member) return null;

  const overviewRows = await getOrgVasOverview(orgId, opts);
  let va = overviewRows.find((row) => row.userId === vaUserId);
  if (!va) {
    const user = await prisma.user.findUnique({
      where: { id: vaUserId },
      select: { name: true, email: true, image: true },
    });
    if (!user) return null;
    va = {
      userId: vaUserId,
      name: user.name,
      email: user.email,
      image: user.image,
      assignedCreators: 0,
    };
  }

  // Double-scope by org (mirror resolveVaCreatorIds / getOrgVasOverview): only
  // creators who are members of THIS org may surface in the leader drill-down.
  // Without the `creator.creatorMemberships.some.brandId` intersection, an
  // (admin-created) cross-org VaAssignment would leak a foreign creator's
  // id/name/email/image to an org-A manager — a cross-tenant IDOR. VaAssignment
  // has no brandId column, so the membership relation is the only org anchor.
  const assignments = await prisma.vaAssignment.findMany({
    where: {
      vaUserId,
      creator: { creatorMemberships: { some: { brandId: orgId } } },
    },
    select: { creatorUserId: true },
  });
  const creatorIds = assignments.map((a) => a.creatorUserId);

  const creators = creatorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: creatorIds } },
        select: { id: true, name: true, email: true, image: true },
        orderBy: [{ name: "asc" }, { email: "asc" }],
      })
    : [];

  const creatorStats = await Promise.all(
    creators.map(async (creator) => {
      const stats = await getVaCreatorStats(vaUserId, creator.id);
      return {
        id: creator.id,
        name: creator.name,
        email: creator.email,
        image: creator.image,
        ...stats,
      };
    }),
  );

  return { va, creators: creatorStats };
}
