/**
 * Member-facing SELF-REPORT progress log — the direct manual replacement for
 * "scrape the student's Discord activity." Unlike the leader routes (org-
 * scoped, explicit `?orgKind=`), a member isn't choosing which org to act as
 * — they're posting about themselves, and getCreatorTodoSummariesForMember
 * already establishes a creator can belong to MULTIPLE communities
 * (BrandMembership.creatorId is not unique). Reads aggregate ACROSS every
 * community the member belongs to; writes need an explicit orgId only when
 * ambiguous (see resolveMemberOrgId). DB logic lives HERE, not inline in the
 * route — mirrors lib/community/self-todos.ts's own split.
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  toEntryPayload,
  CREATOR_VISIBLE_ENTRY_SCOPE,
  type ProgressLogEntryPayload,
} from "@/lib/org/progress-log";

/** A member's own entry, annotated with which community it belongs to (a
 *  multi-community member needs to tell entries apart). */
export interface MemberProgressLogEntry extends ProgressLogEntryPayload {
  orgId: string;
  orgName: string;
}

/**
 * Every entry the member has authored themselves, across ALL their community
 * memberships (mirrors getCreatorTodoSummariesForMember's aggregation).
 * Newest first (entryDate desc, createdAt desc).
 */
export async function getProgressLogEntriesForMember(
  memberId: string,
  now: Date = new Date(),
): Promise<MemberProgressLogEntry[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: { brandId: true, brand: { select: { name: true, brandName: true } } },
  });
  if (memberships.length === 0) return [];
  const brandIds = memberships.map((m) => m.brandId);
  const nameByBrand = new Map(
    memberships.map((m) => [
      m.brandId,
      m.brand.brandName ?? m.brand.name ?? "your community",
    ]),
  );

  const rows = await prisma.progressLogEntry.findMany({
    where: {
      creatorId: memberId,
      brandId: { in: brandIds },
      // ═══ THE LINE THAT KEEPS PRIVATE NOTES PRIVATE ═══════════════════════
      // This is the ONLY read that puts progress-log entries in front of the
      // creator they are about, so it is the single place a manager's private
      // note could leak to the student it is about. It is an allow-list
      // ("SHARED, and only SHARED"), not `NOT: { visibility: PRIVATE }`, so a
      // future third visibility is hidden here by default rather than exposed
      // on the day it is introduced. Removing this spread is caught by
      // lib/org/__tests__/progress-log-visibility.structure.test.ts.
      ...CREATOR_VISIBLE_ENTRY_SCOPE,
    },
    orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
  });

  return rows.map((r) => ({
    ...toEntryPayload(r, null, memberId, now),
    orgId: r.brandId,
    orgName: nameByBrand.get(r.brandId) ?? "your community",
  }));
}

/** The member's own community org, for the composer's org picker. */
export interface MemberCommunityOrg {
  orgId: string;
  orgName: string;
}

/**
 * Every COMMUNITY org the member belongs to (BRAND memberships excluded) —
 * NOT derived from their progress-log entries, so a brand-new member with
 * zero entries anywhere still gets a complete org picker. Powers
 * MyProgressLogCard's multi-community selector (only rendered when this
 * list has >1 entry).
 */
export async function getMemberCommunityOrgs(
  memberId: string,
): Promise<MemberCommunityOrg[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: {
      brandId: true,
      brand: { select: { orgType: true, name: true, brandName: true } },
    },
  });
  return memberships
    .filter((m) => m.brand.orgType === COMMUNITY_ORG_TYPE)
    .map((m) => ({
      orgId: m.brandId,
      orgName: m.brand.brandName ?? m.brand.name ?? "your community",
    }));
}

export type ResolveOrgResult =
  | { orgId: string; error: null; status?: undefined }
  | { orgId: null; error: string; status: 400 | 403 };

/**
 * Resolve which community org a member's POST should write into:
 *  - 0 COMMUNITY memberships → 400 "Join a community to log an update.";
 *  - exactly 1 → auto-resolved (orgId param optional);
 *  - >1 → orgId REQUIRED, and must be one of THIS creator's own COMMUNITY
 *    memberships — 400 when missing, 403 when it names an org the caller
 *    isn't in OR a BRAND org (community-first: rejected explicitly, not
 *    silently accepted just because the creator happens to also be a member
 *    of that brand).
 */
export async function resolveMemberOrgId(
  memberId: string,
  orgId: string | null | undefined,
): Promise<ResolveOrgResult> {
  const memberships = await prisma.brandMembership.findMany({
    where: { creatorId: memberId },
    select: { brandId: true, brand: { select: { orgType: true } } },
  });
  const communityMemberships = memberships.filter(
    (m) => m.brand.orgType === COMMUNITY_ORG_TYPE,
  );

  if (communityMemberships.length === 0) {
    return {
      orgId: null,
      error: "Join a community to log an update.",
      status: 400,
    };
  }

  if (!orgId) {
    if (communityMemberships.length === 1) {
      return { orgId: communityMemberships[0].brandId, error: null };
    }
    return {
      orgId: null,
      error: "orgId is required when you belong to more than one community",
      status: 400,
    };
  }

  const match = communityMemberships.find((m) => m.brandId === orgId);
  if (!match) {
    return {
      orgId: null,
      error: "You are not a member of that community",
      status: 403,
    };
  }
  return { orgId, error: null };
}

/** The wire shape returned after a successful create — the payload plus
 *  which community org it landed in (orgName omitted; the route/UI already
 *  knows which org it just posted to). */
export interface CreatedProgressLogEntry extends ProgressLogEntryPayload {
  orgId: string;
}

/** Create a MEMBER entry — ALWAYS creates (never upserts), always "today." */
export async function createMemberProgressLogEntry(
  memberId: string,
  orgId: string,
  body: string,
  now: Date = new Date(),
): Promise<CreatedProgressLogEntry> {
  const todayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const created = await prisma.progressLogEntry.create({
    data: {
      brandId: orgId,
      creatorId: memberId,
      authorRole: "MEMBER",
      authorUserId: memberId,
      entryDate: new Date(todayMs),
      body,
    },
  });
  return {
    ...toEntryPayload(created, null, memberId, now),
    orgId: created.brandId,
  };
}

export type MemberWriteResult =
  | { error: null; status?: undefined }
  | { error: string; status: 403 | 404 | 409 };

/** Self-scope + edit-window WHERE clause shared by update/delete. Ownership
 *  is enforced by construction: a member can never touch a leader's note or
 *  another member's entry (the row simply won't match). */
function ownWhere(entryId: string, memberId: string) {
  return {
    id: entryId,
    authorUserId: memberId,
    authorRole: "MEMBER" as const,
    // Redundant TODAY and deliberately kept: a MEMBER entry can never be
    // PRIVATE (assertVisibilityForAuthorRole refuses it), so this narrows
    // nothing. It is here so that EVERY creator-facing predicate in this file
    // carries the scope uniformly — which is what lets the structure test
    // assert "every creator-facing query, no exceptions" instead of maintaining
    // a list of blessed omissions that the next reader has to trust.
    ...CREATOR_VISIBLE_ENTRY_SCOPE,
  };
}

/**
 * Edit ONE of the member's OWN entries — self-scope mirrors self-todos/[id]:
 * `entry.authorUserId === memberId && entry.authorRole === "MEMBER"` (404
 * otherwise, IDOR-proof by construction). Additionally enforces the edit
 * window (entryDate === today) — 409 once it has closed for editing.
 */
export async function updateMemberProgressLogEntry(
  entryId: string,
  memberId: string,
  body: string,
  now: Date = new Date(),
): Promise<MemberWriteResult> {
  const entry = await prisma.progressLogEntry.findFirst({
    where: ownWhere(entryId, memberId),
    select: { entryDate: true },
  });
  if (!entry) {
    return { error: "Entry not found", status: 404 };
  }
  const todayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const entryMs = Date.UTC(
    entry.entryDate.getUTCFullYear(),
    entry.entryDate.getUTCMonth(),
    entry.entryDate.getUTCDate(),
  );
  if (entryMs !== todayMs) {
    return { error: "Today's entry has closed for editing", status: 409 };
  }

  await prisma.progressLogEntry.updateMany({
    where: ownWhere(entryId, memberId),
    data: { body },
  });
  return { error: null };
}

/**
 * Delete ONE of the member's OWN entries — same self-scope + edit-window
 * rule as {@link updateMemberProgressLogEntry} (§1: a MEMBER-authored entry
 * is editable/deletable by its author only while entryDate === today).
 */
export async function deleteMemberProgressLogEntry(
  entryId: string,
  memberId: string,
  now: Date = new Date(),
): Promise<MemberWriteResult> {
  const entry = await prisma.progressLogEntry.findFirst({
    where: ownWhere(entryId, memberId),
    select: { entryDate: true },
  });
  if (!entry) {
    return { error: "Entry not found", status: 404 };
  }
  const todayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const entryMs = Date.UTC(
    entry.entryDate.getUTCFullYear(),
    entry.entryDate.getUTCMonth(),
    entry.entryDate.getUTCDate(),
  );
  if (entryMs !== todayMs) {
    return { error: "Today's entry has closed for editing", status: 409 };
  }

  await prisma.progressLogEntry.deleteMany({ where: ownWhere(entryId, memberId) });
  return { error: null };
}
