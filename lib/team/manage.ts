/**
 * Shared team-roster management (list / change role / remove) for the brand
 * (`/api/brand/team*`) and community (`/api/community/team*`) staff surfaces.
 *
 * Communities reuse the BrandTeamMember model (a community is a BRAND-role
 * User with `orgType === "COMMUNITY"`), so the same helpers serve both — the
 * routes differ only in HOW they authorize (requireBrandSession vs
 * requireCommunityLeader) and in their copy.
 *
 * Every mutation re-verifies that the target membership row belongs to the
 * caller's org (no cross-org IDOR via a guessed member id). Helpers return
 * discriminated results instead of throwing for expected business outcomes.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { TeamMemberSummary } from "@/lib/team/provision";
import {
  findCrossOrgConfinedSeat,
  isConfinedStaffRole,
  preserveCreatorAccess,
} from "@/lib/team/seat-conflict";
import { resolveDisplayImage } from "@/lib/resolve-image";

/** One row of the team list — the org owner plus each membership. */
export interface TeamListEntry {
  /** Membership row id (or the owner's user id for the synthetic owner row). */
  id: string;
  /** Present on membership rows; absent on the synthetic owner row. */
  userId?: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  isOwner: boolean;
  /**
   * Creator-alert digest opt-in. Membership rows carry their OWN
   * BrandTeamMember toggle; the synthetic owner row carries the org
   * account's User.emailOnCreatorAlerts (flipped in org settings via the
   * profile API, not the team API).
   */
  emailOnCreatorAlerts: boolean;
}

/**
 * List the org's team: a synthetic OWNER row for the org account itself,
 * followed by every BrandTeamMember (oldest invite first).
 */
export async function listTeam(orgId: string): Promise<TeamListEntry[]> {
  const [owner, members] = await Promise.all([
    prisma.user.findUnique({
      where: { id: orgId },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        emailOnCreatorAlerts: true,
      },
    }),
    prisma.brandTeamMember.findMany({
      where: { brandId: orgId },
      include: {
        user: { select: { id: true, name: true, email: true, image: true } },
      },
      orderBy: { invitedAt: "asc" },
    }),
  ]);

  // `image` MUST go through `resolveDisplayImage` before it leaves here.
  // `User.image` is dual-format — a full https URL from Google OAuth, or the
  // BARE storage key `avatars/<id>/profile.jpg` that POST /api/user/avatar
  // writes — and this list is rendered straight into an <img src> by
  // components/org/OrgTeamCard.tsx. A bare key in a `src` resolves against the
  // CURRENT ROUTE, so it 404s and paints a broken-image glyph.
  //
  // That is the owner's 2026-08-24 report: their OWN avatar rendered in the
  // sidebar footer (GET /api/user/profile rewrites the key to
  // /api/user/avatar) and showed a torn-page icon in the member list on the
  // same page load, while members with no picture beside them showed clean
  // letters. /api/user/avatar cannot serve the general case — it reads the
  // SESSION user and takes no id, so it only ever serves the viewer their own
  // face. Signing the stored path is what works for everyone else.
  return Promise.all([
    ...(owner
      ? [
          (async () => ({
            id: owner.id,
            name: owner.name,
            email: owner.email,
            image: await resolveDisplayImage(owner.image),
            role: "OWNER" as const,
            isOwner: true,
            emailOnCreatorAlerts: owner.emailOnCreatorAlerts,
          }))(),
        ]
      : []),
    ...members.map(async (m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      image: await resolveDisplayImage(m.user.image),
      role: m.role,
      isOwner: false,
      emailOnCreatorAlerts: m.emailOnCreatorAlerts,
    })),
  ]);
}

/** Default creator-alert digest opt-in for a newly invited staff role. */
export function defaultEmailOnCreatorAlertsForRole(role: string): boolean {
  return role !== "EDITOR" && role !== "HEAD_EDITOR";
}

/** The acting user's true BrandTeamMember.role (org account → OWNER). */
export async function resolveViewerMembershipRole(
  orgId: string,
  userId: string,
): Promise<string> {
  if (userId === orgId) return "OWNER";
  const member = await prisma.brandTeamMember.findFirst({
    where: { brandId: orgId, userId },
    select: { role: true },
  });
  return member?.role ?? "MANAGER";
}

async function canManageMemberAlertPrefs(
  orgId: string,
  actingUserId: string,
  targetUserId: string,
): Promise<boolean> {
  if (actingUserId === orgId) return true;
  const actingMember = await prisma.brandTeamMember.findFirst({
    where: { brandId: orgId, userId: actingUserId },
    select: { role: true },
  });
  if (actingMember?.role === "OWNER" || actingMember?.role === "MANAGER") {
    return true;
  }
  return actingUserId === targetUserId;
}

export type ChangeRoleResult =
  | { status: "not-found" }
  /**
   * The member already holds a CONFINED-workspace staff seat (VA/EDITOR/
   * HEAD_EDITOR) in a DIFFERENT org and this change would promote them into a
   * second such seat. Refused for the same reason the invite door refuses it
   * (lib/team/seat-conflict.ts) — otherwise the invite guard is trivially
   * bypassed by inviting as MANAGER then promoting.
   */
  | { status: "cross-org-staff" }
  | { status: "updated"; member: TeamMemberSummary };

type TeamRole = "OWNER" | "MANAGER" | "EDITOR" | "HEAD_EDITOR" | "VA";

function isEditorRole(role: string): boolean {
  return role === "EDITOR" || role === "HEAD_EDITOR";
}

/**
 * A VA seat's VaAssignment rows (which creators they manage) outlive a role
 * change or removal today with NO cleanup path at all — unlike EDITOR, which
 * detaches its claimed pool tasks below. `VaAssignment.creatorUserId` is
 * globally UNIQUE (one VA per creator), so an orphaned row doesn't just look
 * stale: it permanently blocks reassigning that creator to a new VA (the
 * assign route 409s "already assigned to another VA" against a VA who no
 * longer holds a seat). Jomar/Discord, 2026-08-10: "when i turn off VAs it
 * doesnt disappear."
 */
async function detachVaFromOrg(
  client: Prisma.TransactionClient,
  vaUserId: string,
) {
  await client.vaAssignment.deleteMany({ where: { vaUserId } });
}

/**
 * Apply the role write — including the ownership-transfer demotion when promoting
 * to OWNER. Runs on either the base client or a transaction client so the caller
 * can compose it with an editor-detach in ONE transaction (DE1: an editor whose
 * role is changed away from EDITOR/HEAD_EDITOR must detach their pool tasks
 * atomically with the role change).
 */
async function applyRoleUpdate(
  client: Prisma.TransactionClient,
  orgId: string,
  memberId: string,
  role: TeamRole,
) {
  if (role === "OWNER") {
    const currentOwnerMember = await client.brandTeamMember.findFirst({
      where: { brandId: orgId, role: "OWNER" },
      select: { id: true },
    });
    if (currentOwnerMember && currentOwnerMember.id !== memberId) {
      await client.brandTeamMember.update({
        where: { id: currentOwnerMember.id },
        data: { role: "MANAGER" },
      });
    }
  }

  return client.brandTeamMember.update({
    where: { id: memberId },
    data: {
      role,
      ...(isEditorRole(role) ? { emailOnCreatorAlerts: false } : {}),
    },
    include: {
      user: { select: { name: true, email: true, image: true } },
    },
  });
}

/**
 * Change a member's role. Promoting to OWNER demotes any current
 * BrandTeamMember OWNER to MANAGER (single transferable ownership seat among
 * memberships — the org account itself always remains an owner).
 *
 * EDITOR and VA are plain staff roles (video-editor / virtual-assistant seats);
 * assigning them is a straight `update` — only the OWNER branch runs the
 * ownership-transfer demotion.
 *
 * DE1: changing an EDITOR / HEAD_EDITOR seat to any NON-editor role is a
 * DEPARTURE from the editor pool exactly like a removal — the member keeps their
 * seat but loses editor access. Any pool task they still hold (CLAIMED) would be
 * stranded (invisible to the pool read, un-nudgeable). So this path detaches
 * those tasks back into the org pool ATOMICALLY with the role change. This and
 * `removeTeamMember` are the only two runtime paths that revoke an editor seat;
 * org/account deletion instead cascades the EditTask rows via Prisma relations,
 * and a claiming user's OWN deletion is recovered by the stale-sweep's
 * null-editor reopen (EditTask.editor FK onDelete: SetNull).
 */
export async function changeTeamRole(
  orgId: string,
  memberId: string,
  role: TeamRole,
): Promise<ChangeRoleResult> {
  const member = await prisma.brandTeamMember.findUnique({
    where: { id: memberId },
    select: { brandId: true, userId: true, role: true },
  });
  if (!member || member.brandId !== orgId) {
    return { status: "not-found" };
  }

  // Cross-org confined-workspace guard (mirrors the invite door): promoting a
  // member INTO a VA seat must refuse when they already hold a confined seat in
  // another org — else the invite guard is bypassed by inviting as MANAGER then
  // promoting here. Promoting into EDITOR/HEAD_EDITOR is NOT blocked by another
  // org's editor seat any more (multi-seat), only by a VA seat. Scoped `brandId != orgId`, so re-asserting
  // the member's EXISTING same-org confined role is unaffected; MANAGER/OWNER
  // targets are not confined and never blocked.
  if (isConfinedStaffRole(role)) {
    const conflictingRole = await findCrossOrgConfinedSeat(
      orgId,
      member.userId,
      role,
    );
    if (conflictingRole) {
      return { status: "cross-org-staff" };
    }
  }

  // NO REMINDER CLEANUP ON DEMOTION — REMOVED 2026-08-09, DELIBERATELY.
  //
  // Demoting OWNER/MANAGER → a staff role used to delete every CreatorReminder
  // that user had written for this org. The
  // justification was that reminders were PRIVATE TO THEIR AUTHOR, so after the
  // demotion the rows were unreachable by them and had never been reachable by
  // anyone else — invisible, undeletable notes about named students.
  //
  // That justification is GONE. Reminders are org-visible now (owner,
  // 2026-08-09: "it should just show the reminder to whoever is logged in"), so
  // a demoted manager's reminders stay on every remaining manager's dashboard,
  // still attributed to them, and the work still gets done. Deleting them would
  // now be silent loss of the ORG's data because one person's role changed.
  //
  // A VA DEMOTION IS THE ONE EXCEPTION, AND IT IS NOT REMINDER CLEANUP: moving
  // a member OUT of the VA seat must free the creators that seat managed, or
  // `VaAssignment.creatorUserId` (globally UNIQUE) permanently blocks
  // reassigning them. See {@link detachVaFromOrg}. The editor-pool sibling that
  // used to sit here went with the Ultra editor pool in #1376.
  const detachingVa = member.role === "VA" && role !== "VA";
  const updated = detachingVa
    ? await prisma.$transaction(async (tx) => {
        const u = await applyRoleUpdate(tx, orgId, memberId, role);
        await detachVaFromOrg(tx, member.userId);
        return u;
      })
    : await applyRoleUpdate(prisma, orgId, memberId, role);

  // PROMOTING into a confined seat traps an existing CREATOR behind the
  // middleware /va|/editor confinement exactly as the invite door does — this
  // is the third minting path and runs the same preservation. Demotions
  // (MANAGER/OWNER targets) are not confined, so this is a no-op for them; the
  // flag is deliberately never un-set, since it only ADDS creator surfaces.
  await preserveCreatorAccess(prisma, member.userId, role);

  return {
    status: "updated",
    member: {
      id: updated.id,
      userId: updated.userId,
      name: updated.user.name,
      email: updated.user.email,
      image: await resolveDisplayImage(updated.user.image),
      role: updated.role,
    },
  };
}

export type SetAlertEmailPrefResult =
  | { status: "not-found" }
  | { status: "forbidden" }
  | {
      status: "updated";
      member: TeamMemberSummary & { emailOnCreatorAlerts: boolean };
    };

/**
 * Flip a membership row's "Creator alert emails" toggle
 * (BrandTeamMember.emailOnCreatorAlerts — the per-org digest opt-out).
 *
 * Permission rule: the org account or a membership-row OWNER/MANAGER may
 * flip ANY member's toggle; other staff may flip only their OWN row. Uses
 * the raw BrandTeamMember.role (not the collapsed session teamRole) so a
 * VA/EDITOR cannot inherit manager powers. Cross-org membership ids read as
 * not-found.
 */
export async function setTeamMemberAlertEmailPref(
  orgId: string,
  memberId: string,
  actingUserId: string,
  enabled: boolean,
): Promise<SetAlertEmailPrefResult> {
  const member = await prisma.brandTeamMember.findUnique({
    where: { id: memberId },
    select: { brandId: true, userId: true },
  });
  if (!member || member.brandId !== orgId) {
    return { status: "not-found" };
  }
  if (!(await canManageMemberAlertPrefs(orgId, actingUserId, member.userId))) {
    return { status: "forbidden" };
  }

  const updated = await prisma.brandTeamMember.update({
    where: { id: memberId },
    data: { emailOnCreatorAlerts: enabled },
    include: {
      user: { select: { name: true, email: true, image: true } },
    },
  });

  return {
    status: "updated",
    member: {
      id: updated.id,
      userId: updated.userId,
      name: updated.user.name,
      email: updated.user.email,
      image: await resolveDisplayImage(updated.user.image),
      role: updated.role,
      emailOnCreatorAlerts: updated.emailOnCreatorAlerts,
    },
  };
}

export type RemoveMemberResult =
  | { status: "not-found" }
  | { status: "self" }
  | { status: "removed" };

/**
 * Remove a membership row. The acting user may not remove themself (an owner
 * locking themself out by accident); the row must belong to the caller's org.
 * Removing a coaching-only account's last membership leaves the User row
 * intact — the account simply has no workspace until re-invited.
 *
 * DE1: removing an EDITOR / HEAD_EDITOR seat first detaches any pool task that
 * editor still holds (CLAIMED) back into the org pool — atomically with the seat
 * delete — so a departed editor's claimed edits are never stranded (invisible to
 * the pool, nudged at a user who has left). This is the ONLY editor-seat removal
 * path in the app (both the brand and community team routes call it; org/account
 * deletion cascades the rows via Prisma relations rather than deleting one seat).
 */
export async function removeTeamMember(
  orgId: string,
  memberId: string,
  actingUserId: string,
): Promise<RemoveMemberResult> {
  const member = await prisma.brandTeamMember.findUnique({
    where: { id: memberId },
    select: { brandId: true, userId: true, role: true },
  });
  if (!member || member.brandId !== orgId) {
    return { status: "not-found" };
  }
  if (member.userId === actingUserId) {
    return { status: "self" };
  }

  const isVaSeat = member.role === "VA";
  await prisma.$transaction(async (tx) => {
    await tx.brandTeamMember.delete({ where: { id: memberId } });
    // Removing the seat outright is the same case as demoting out of it: the
    // creators it managed must be freed, or they stay stuck to a VA who no
    // longer holds a seat (Jomar/Discord, 2026-08-10).
    if (isVaSeat) {
      await detachVaFromOrg(tx, member.userId);
    }
    // NO REMINDER CLEANUP — see the matching note in changeTeamRole. A
    // per-creator reminder is the ORG's since 2026-08-09, not its author's, so a
    // departing team member leaves it behind exactly as they leave behind a
    // progress-log entry they wrote. Nothing here is invisible any more, so
    // there is nothing to garbage-collect.
  });
  return { status: "removed" };
}
