/**
 * EDITOR → ORG APPLICATIONS. The PULL direction of staffing an editing team.
 *
 * `TeamInvite` is push-only: an org mints a link and hands it to someone it has
 * already found. This module is the other half — an editor asks to join, and the
 * org accepts or declines. It is the ONLY writer of `EditorOrgApplication`.
 *
 * ═══ NOTHING HERE IS OPEN BY DEFAULT ═══════════════════════════════════════
 * `User.openToEditorApplications` is `false` for every row on deploy day, which
 * is EXACTLY today's behaviour: no org accepts applications until it opts in.
 * An org that never touches the toggle is never listed to an editor and can
 * never receive a row. Do not flip that default.
 *
 * ═══ A DECLINE IS NOT A BAN ════════════════════════════════════════════════
 * The uniqueness constraint is PARTIAL — `UNIQUE (brandId, editorUserId) WHERE
 * status = 'PENDING'` (prisma/migrations/20260820180000_…/migration.sql). V2
 * used a PLAIN unique, which turns one decline into a permanent bar on that
 * editor ever applying to that org again. So this module NEVER refuses on the
 * existence of a past application; it refuses only on an OPEN one, and it lets
 * the index be the referee (P2002 → "you have already applied"). The reapply
 * path is pinned by lib/editor/__tests__/org-applications.test.ts, which also
 * asserts the `WHERE status = 'PENDING'` clause is still in the migration.
 *
 * ═══ `editorsExclusive`: DISCLOSED, NEVER ENFORCED HERE ═════════════════════
 * lib/editor/exclusivity.ts is CLAIM/ASSIGN-DOOR ONLY and says so at length. An
 * application is neither, so this module reads the flag for exactly one purpose:
 * to hand the editor `editorExclusivityNotice(orgName)` BEFORE they apply. That
 * mirrors the push direction, where /api/team-invite/[token] returns the same
 * notice before the editor accepts. Blocking an application on the flag would be
 * a new door the owner never asked for.
 *
 * ⛔ NO MONEY. A seat is all an acceptance grants. There is no rate, no payout
 * and no balance anywhere on this path.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { editorExclusivityNotice } from "@/lib/editor/exclusivity";
import {
  CROSS_ORG_STAFF_ERROR,
  findCrossOrgConfinedSeatTx,
} from "@/lib/team/seat-conflict";

/** Plain strings, matching `EditorProfile.status`'s convention. */
export const EDITOR_ORG_APPLICATION_PENDING = "PENDING";
export const EDITOR_ORG_APPLICATION_ACCEPTED = "ACCEPTED";
export const EDITOR_ORG_APPLICATION_DECLINED = "DECLINED";

/** The seat an acceptance grants. Never HEAD_EDITOR — that is promotion, not entry. */
const GRANTED_SEAT_ROLE = "EDITOR";

/** Pitch length. Mirrors the column's `@db.VarChar(1000)` so zod fails before Postgres does. */
export const EDITOR_ORG_APPLICATION_NOTE_MAX = 1000;

/** Org display name, resolved the same way lib/editor/exclusivity.ts resolves it. */
function orgName(org: { brandName: string | null; name: string | null }): string {
  return org.brandName ?? org.name ?? "This organization";
}

export interface EditorOrgListing {
  id: string;
  name: string;
  orgKind: string;
  /** False when the org has closed applications since this editor applied. */
  openToApplications: boolean;
  /** Set only when the org is exclusive. Shown BEFORE applying, never a refusal. */
  exclusivityNotice: string | null;
  /** This editor's most recent application to this org, if any. */
  application: {
    id: string;
    status: string;
    createdAt: Date;
    decidedAt: Date | null;
  } | null;
}

/**
 * Orgs this editor can see: every org open to applications, PLUS every org they
 * have already applied to (so a pending or declined application does not vanish
 * from their list the moment the org closes its door).
 *
 * Excluded: the Ripple platform org (every approved editor is seated there
 * already — see lib/editor/provisioning.ts) and any org the editor already
 * staffs in any role.
 */
export async function listOrgsForEditor(
  editorUserId: string,
): Promise<EditorOrgListing[]> {
  const orgs = await prisma.user.findMany({
    where: {
      role: "BRAND",
      isPlatformOrg: false,
      OR: [
        { openToEditorApplications: true },
        { editorOrgApplicantsSeen: { some: { editorUserId } } },
      ],
      // Already staff here in ANY role: there is nothing to apply for.
      brandTeam: { none: { userId: editorUserId } },
    },
    orderBy: [{ brandName: "asc" }, { name: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      brandName: true,
      orgType: true,
      openToEditorApplications: true,
      editorsExclusive: true,
      editorOrgApplicantsSeen: {
        where: { editorUserId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { id: true, status: true, createdAt: true, decidedAt: true },
      },
    },
  });

  return orgs.map((org) => ({
    id: org.id,
    name: orgName(org),
    orgKind: org.orgType,
    openToApplications: org.openToEditorApplications,
    exclusivityNotice: org.editorsExclusive
      ? editorExclusivityNotice(orgName(org))
      : null,
    application: org.editorOrgApplicantsSeen[0] ?? null,
  }));
}

export type ApplyResult =
  | { ok: true; applicationId: string }
  | { ok: false; status: 400 | 404 | 409; message: string };

/**
 * Apply to join `brandId` as an editor.
 *
 * Refuses when: the org does not exist / is not open / is the platform org, the
 * editor already staffs it, or the editor already has an OPEN application there.
 * That last one is decided by the PARTIAL unique index, not by a read — a
 * double-click races the read but cannot race the constraint.
 */
export async function applyToOrg(params: {
  editorUserId: string;
  brandId: string;
  note?: string | null;
}): Promise<ApplyResult> {
  const { editorUserId, brandId, note } = params;

  if (editorUserId === brandId) {
    return { ok: false, status: 400, message: "You cannot apply to your own organization." };
  }

  const org = await prisma.user.findFirst({
    where: { id: brandId, role: "BRAND", isPlatformOrg: false },
    select: {
      openToEditorApplications: true,
      brandTeam: { where: { userId: editorUserId }, take: 1, select: { id: true } },
    },
  });

  // 404 for both "no such org" and "not open": an org that has not opted in is
  // not discoverable, so saying "that org exists but said no" would tell an
  // editor something the org chose not to publish.
  if (!org || !org.openToEditorApplications) {
    return { ok: false, status: 404, message: "This organization is not accepting editor applications." };
  }
  if (org.brandTeam.length > 0) {
    return { ok: false, status: 409, message: "You are already on this team." };
  }

  try {
    const created = await prisma.editorOrgApplication.create({
      data: {
        brandId,
        editorUserId,
        status: EDITOR_ORG_APPLICATION_PENDING,
        note: note?.trim() ? note.trim() : null,
      },
      select: { id: true },
    });
    return { ok: true, applicationId: created.id };
  } catch (err) {
    if (isUniqueViolation(err)) {
      return {
        ok: false,
        status: 409,
        message: "You have already applied to this organization. They will be in touch.",
      };
    }
    throw err;
  }
}

/** P2002 without importing the Prisma namespace at runtime (keeps this unit-testable). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export interface PendingApplication {
  id: string;
  note: string | null;
  createdAt: Date;
  editor: {
    id: string;
    name: string | null;
    email: string | null;
    image: string | null;
  };
}

/** The org's applicant inbox: OPEN applications only, newest first. */
export async function listPendingApplications(
  brandId: string,
): Promise<PendingApplication[]> {
  const rows = await prisma.editorOrgApplication.findMany({
    where: { brandId, status: EDITOR_ORG_APPLICATION_PENDING },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: {
      id: true,
      note: true,
      createdAt: true,
      editor: { select: { id: true, name: true, email: true, image: true } },
    },
  });
  return rows;
}

export type DecisionResult =
  | { ok: true; status: string; seatCreated: boolean }
  | { ok: false; status: 404 | 409; message: string };

/**
 * Accept or decline one application.
 *
 * `brandId` is ALWAYS the session-resolved org — never a client field — so the
 * `where` below is the whole tenant fence: org A can never decide org B's row.
 *
 * ACCEPT mints the `EDITOR` seat inside the SAME transaction that closes the
 * application, so there is no state where an accepted applicant holds no seat.
 * The cross-org staff guard (lib/team/seat-conflict.ts) runs first on the
 * transaction client: granting EDITOR conflicts only with an existing VA seat
 * elsewhere, and that pairing traps the account in one workspace.
 */
export async function decideApplication(params: {
  brandId: string;
  applicationId: string;
  decidedByUserId: string;
  accept: boolean;
}): Promise<DecisionResult> {
  const { brandId, applicationId, decidedByUserId, accept } = params;
  const nextStatus = accept
    ? EDITOR_ORG_APPLICATION_ACCEPTED
    : EDITOR_ORG_APPLICATION_DECLINED;

  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const application = await tx.editorOrgApplication.findFirst({
      where: { id: applicationId, brandId },
      select: { editorUserId: true, status: true },
    });
    if (!application) {
      return { ok: false as const, status: 404 as const, message: "Application not found." };
    }
    if (application.status !== EDITOR_ORG_APPLICATION_PENDING) {
      return {
        ok: false as const,
        status: 409 as const,
        message: "This application has already been decided.",
      };
    }

    if (accept) {
      const conflict = await findCrossOrgConfinedSeatTx(
        tx,
        brandId,
        application.editorUserId,
        GRANTED_SEAT_ROLE,
      );
      if (conflict) {
        return { ok: false as const, status: 409 as const, message: CROSS_ORG_STAFF_ERROR };
      }
    }

    // Guarded write: PENDING is re-asserted, so two managers clicking at once
    // produce exactly one decision and the loser gets the 409 above on retry.
    const claimed = await tx.editorOrgApplication.updateMany({
      where: { id: applicationId, brandId, status: EDITOR_ORG_APPLICATION_PENDING },
      data: { status: nextStatus, decidedAt: new Date(), decidedByUserId },
    });
    if (claimed.count === 0) {
      return {
        ok: false as const,
        status: 409 as const,
        message: "This application has already been decided.",
      };
    }

    let seatCreated = false;
    if (accept) {
      // An existing seat is left EXACTLY as it is — upserting a role here could
      // silently demote a HEAD_EDITOR back to EDITOR.
      const existing = await tx.brandTeamMember.findUnique({
        where: { brandId_userId: { brandId, userId: application.editorUserId } },
        select: { id: true },
      });
      if (!existing) {
        await tx.brandTeamMember.create({
          data: { brandId, userId: application.editorUserId, role: GRANTED_SEAT_ROLE },
        });
        seatCreated = true;
      }
    }

    return { ok: true as const, status: nextStatus, seatCreated };
  });
}
