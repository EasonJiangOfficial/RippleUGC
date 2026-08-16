/**
 * Who receives a CreatorReminder due-date email.
 *
 * Same grain as the in-app audience: the org ACCOUNT plus every BrandTeamMember
 * with org authority (OWNER / MANAGER). EDITOR / HEAD_EDITOR / VA seats can
 * see the Team page but cannot open the reminder dashboard, so they must not
 * receive the note either.
 *
 * Recipients are deduped by normalised email. The SUBJECT creator is excluded
 * by user id and by email so a creator who also coaches never gets mail about
 * themselves.
 *
 * Mirrors lib/community/roadmap-managers.ts (owner + team, cap, email dedup)
 * rather than inventing a second team model.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import { normaliseEmail } from "@/lib/email/outbox";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { MAX_MANAGER_RECIPIENTS } from "@/lib/community/roadmap-managers";

type Db = PrismaClient | Prisma.TransactionClient;

const ORG_AUTHORITY_TEAM_ROLES = ["OWNER", "MANAGER"] as const;
const TEAM_QUERY_LIMIT = 200;

export type ReminderOrgKind = "BRAND" | "COMMUNITY";

export interface ReminderTeamMember {
  userId: string;
  email: string;
  norm: string;
  name: string | null;
}

export interface ReminderTeamResolution {
  orgName: string;
  orgKind: ReminderOrgKind;
  members: ReminderTeamMember[];
}

export function reminderOrgKindFromType(orgType: string | null | undefined): ReminderOrgKind {
  return orgType === COMMUNITY_ORG_TYPE ? "COMMUNITY" : "BRAND";
}

export async function resolveReminderTeam(
  db: Db,
  brandId: string,
  excludeUserIds: readonly string[] = [],
): Promise<ReminderTeamResolution> {
  const excluded = new Set(excludeUserIds);
  const [owner, teamMembers] = await Promise.all([
    db.user.findUnique({
      where: { id: brandId },
      select: { id: true, email: true, name: true, brandName: true, orgType: true },
    }),
    db.brandTeamMember.findMany({
      where: { brandId, role: { in: [...ORG_AUTHORITY_TEAM_ROLES] } },
      select: { userId: true, user: { select: { email: true, name: true } } },
      take: TEAM_QUERY_LIMIT,
    }),
  ]);

  const seen = new Set<string>();
  const members: ReminderTeamMember[] = [];
  const candidates: Array<{
    userId: string;
    email: string | null;
    name: string | null;
  }> = [
    {
      userId: owner?.id ?? brandId,
      email: owner?.email ?? null,
      name: owner?.name ?? null,
    },
    ...teamMembers.map((t) => ({
      userId: t.userId,
      email: t.user.email,
      name: t.user.name,
    })),
  ];

  for (const r of candidates) {
    if (!r.email) continue;
    if (excluded.has(r.userId)) continue;
    const norm = normaliseEmail(r.email);
    if (seen.has(norm)) continue;
    seen.add(norm);
    members.push({ userId: r.userId, email: r.email, norm, name: r.name });
    if (members.length >= MAX_MANAGER_RECIPIENTS) break;
  }

  return {
    orgName: owner?.brandName ?? owner?.name ?? "your team",
    orgKind: reminderOrgKindFromType(owner?.orgType),
    members,
  };
}

/** Drop anyone whose address matches the subject creator (case-insensitive). */
export function excludeSubjectEmail(
  members: readonly ReminderTeamMember[],
  subjectEmail: string | null | undefined,
): ReminderTeamMember[] {
  if (!subjectEmail) return [...members];
  const norm = normaliseEmail(subjectEmail);
  return members.filter((m) => m.norm !== norm);
}
