/**
 * lib/editor/org-applications.ts — EDITOR-INITIATED "apply to join an org",
 * the mirror of lib/team/invite-link.ts's org-initiated shareable link.
 *
 * An editor browses orgs that opted in (`User.openToEditorApplications`),
 * applies with a short message, and an org owner/manager accepts or declines.
 * This is a SECOND DOOR onto the exact same membership grant the token-invite
 * accept route uses (app/api/team-invite/[token]/accept/route.ts) — not a
 * parallel authorization scheme:
 *
 *   - The org-side decision is gated by `canManageTeamInvites` /
 *     `requireTeamInviteManager` (lib/team/invite-link-http.ts) — the SAME
 *     raw-role re-check ("true OWNER or MANAGER on THIS org") the invite-link
 *     create/revoke routes use. An editor can never accept their own
 *     application: they hold no BrandTeamMember row on the target org yet (or
 *     they'd already be a member and the apply route would have refused), and
 *     the org account itself is a different user id.
 *   - Acceptance performs the SAME write the token-invite accept route does:
 *     `tx.brandTeamMember.create({ data: { brandId, userId, role: "EDITOR" } })`,
 *     PLUS the cross-org confined-seat guard (lib/team/seat-conflict.ts) the
 *     token route does not call — added here because a second real-org EDITOR
 *     seat is exactly the silent-product-failure that guard exists to refuse,
 *     and this is a net-new door so there is no legacy behavior to preserve.
 *   - `role: "EDITOR"` is HARD-SET, never taken from the editor or derived
 *     from the application — an applicant cannot request HEAD_EDITOR.
 *
 * Nothing here ever writes BrandTeamMember on the APPLY side — only on
 * ACCEPT, and only after the org-manager gate above. An editor applying can
 * therefore never self-grant membership; the row this module creates on
 * apply is an EditorOrgApplication (a request), not a seat.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma, EditorOrgApplicationStatus } from "@prisma/client";
import {
  findCrossOrgConfinedSeatTx,
  CROSS_ORG_STAFF_ERROR,
} from "@/lib/team/seat-conflict";

/** A mapped HTTP failure raised from inside this module. Mirrors the
 * lib/community/opportunities/errors.ts OpportunityHttpError convention. */
export class OrgApplicationHttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.name = "OrgApplicationHttpError";
    this.status = status;
    this.code = code;
  }
}
export function isOrgApplicationHttpError(
  err: unknown,
): err is OrgApplicationHttpError {
  return err instanceof OrgApplicationHttpError;
}
const notFound = (code = "not_found") => new OrgApplicationHttpError(404, code);
const conflict = (code: string) => new OrgApplicationHttpError(409, code);

export interface OpenOrgSummary {
  id: string;
  name: string;
  logo: string | null;
  orgType: string;
  /** null = the editor has never applied here. */
  myApplicationStatus: EditorOrgApplicationStatus | null;
}

const PAGE_LIMIT_DEFAULT = 20;
const PAGE_LIMIT_MAX = 50;

/**
 * Browse orgs open to editor applications, excluding any org the editor
 * already staffs. Simple offset pagination — the directory is bounded to
 * orgs that opted in, an intentionally small list, so a cursor/keyset scheme
 * (as the much larger Community Opportunities board needs) is unwarranted
 * here.
 */
export async function listOpenOrgsForEditor(
  editorUserId: string,
  opts: { page?: number; limit?: number } = {},
): Promise<{ orgs: OpenOrgSummary[]; hasMore: boolean }> {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(PAGE_LIMIT_MAX, Math.max(1, opts.limit ?? PAGE_LIMIT_DEFAULT));

  const rows = await prisma.user.findMany({
    where: {
      role: "BRAND",
      isPlatformOrg: false,
      openToEditorApplications: true,
      brandTeam: { none: { userId: editorUserId } },
    },
    select: { id: true, name: true, brandName: true, brandLogo: true, orgType: true },
    orderBy: [{ brandName: "asc" }, { id: "asc" }],
    skip: (page - 1) * limit,
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const page_ = rows.slice(0, limit);
  const ids = page_.map((r) => r.id);

  const myApps =
    ids.length === 0
      ? []
      : await prisma.editorOrgApplication.findMany({
          where: { orgId: { in: ids }, editorUserId },
          select: { orgId: true, status: true },
        });
  const statusByOrg = new Map(myApps.map((a) => [a.orgId, a.status]));

  return {
    orgs: page_.map((r) => ({
      id: r.id,
      name: r.brandName || r.name || "Untitled org",
      logo: r.brandLogo,
      orgType: r.orgType,
      myApplicationStatus: statusByOrg.get(r.id) ?? null,
    })),
    hasMore,
  };
}

export interface OrgApplicationSummary {
  id: string;
  orgId: string;
  status: EditorOrgApplicationStatus;
  message: string | null;
  createdAt: string;
}

function toSummary(row: {
  id: string;
  orgId: string;
  status: EditorOrgApplicationStatus;
  message: string | null;
  createdAt: Date;
}): OrgApplicationSummary {
  return {
    id: row.id,
    orgId: row.orgId,
    status: row.status,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * An editor applies to `orgId` with an optional short message.
 *
 * Refuses (404 `org_not_found`) a missing org, a non-BRAND user id, and the
 * Ripple platform org — deliberately the SAME code for "no such org" and "org
 * exists but isn't accepting applications" so this endpoint cannot be used to
 * probe which orgs exist but have `openToEditorApplications: false` (the
 * browse list already only shows opted-in orgs).
 *
 * A PENDING application is idempotent-refused (409 `already_applied`); a
 * DECLINED one may NOT be resubmitted (409 `already_applied`) — the
 * one-row-ever convention CommunityOpportunityApplication already
 * established for exactly this shape.
 */
export async function applyToOrg(
  editorUserId: string,
  orgId: string,
  message: string | null,
): Promise<OrgApplicationSummary> {
  const org = await prisma.user.findUnique({
    where: { id: orgId },
    select: { role: true, isPlatformOrg: true, openToEditorApplications: true },
  });
  if (!org || org.role !== "BRAND" || org.isPlatformOrg || !org.openToEditorApplications) {
    throw notFound("org_not_found");
  }

  const existingSeat = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId: orgId, userId: editorUserId } },
    select: { id: true },
  });
  if (existingSeat) throw conflict("already_member");

  try {
    const created = await prisma.editorOrgApplication.create({
      data: { orgId, editorUserId, message },
      select: { id: true, orgId: true, status: true, message: true, createdAt: true },
    });
    return toSummary(created);
  } catch (err) {
    // P2002 on the (orgId, editorUserId) unique — a row already exists
    // (PENDING, ACCEPTED, or DECLINED). All three are terminal for this
    // endpoint: PENDING/ACCEPTED are already-in-flight-or-done, DECLINED is
    // not reapplyable.
    if (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: string }).code === "P2002"
    ) {
      throw conflict("already_applied");
    }
    throw err;
  }
}

export interface OrgApplicationRow extends OrgApplicationSummary {
  editor: { id: string; name: string | null; email: string; image: string | null };
}

/**
 * List an org's applications, default PENDING (the "needs your review"
 * queue). Oldest first — a FIFO worklist, same ordering convention as the
 * team-invite panel's queue reads.
 */
export async function listOrgApplications(
  orgId: string,
  status: EditorOrgApplicationStatus | "all" = "PENDING",
): Promise<OrgApplicationRow[]> {
  const where: Prisma.EditorOrgApplicationWhereInput = {
    orgId,
    ...(status === "all" ? {} : { status }),
  };
  const rows = await prisma.editorOrgApplication.findMany({
    where,
    select: {
      id: true,
      orgId: true,
      status: true,
      message: true,
      createdAt: true,
      editor: { select: { id: true, name: true, email: true, image: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ ...toSummary(r), editor: r.editor }));
}

/**
 * Accept or decline application `id` on behalf of `orgId`, acted by
 * `actingUserId` (already verified as a true OWNER/MANAGER by the caller —
 * see `requireTeamInviteManager`). Scoped by `orgId` so a foreign
 * application id is a 404, never a cross-org write (IDOR guard, same
 * convention as `revokeTeamInvite`).
 *
 * The PENDING -> {ACCEPTED,DECLINED} transition is a single atomic
 * `updateMany` gated on `status: "PENDING"`, so two concurrent decisions on
 * the same application can never both "win" (the loser's `count === 0`
 * surfaces as 409 `already_decided`).
 */
export async function decideOrgApplication(
  orgId: string,
  actingUserId: string,
  applicationId: string,
  decision: "accept" | "decline",
): Promise<{ status: "ACCEPTED" | "DECLINED" }> {
  const existing = await prisma.editorOrgApplication.findFirst({
    where: { id: applicationId, orgId },
    select: { id: true, status: true, editorUserId: true },
  });
  if (!existing) throw notFound("application_not_found");
  if (existing.status !== "PENDING") throw conflict("already_decided");

  const newStatus = decision === "accept" ? "ACCEPTED" : "DECLINED";

  await prisma.$transaction(async (tx) => {
    const flipped = await tx.editorOrgApplication.updateMany({
      where: { id: applicationId, orgId, status: "PENDING" },
      data: { status: newStatus, decidedAt: new Date(), decidedByUserId: actingUserId },
    });
    if (flipped.count === 0) throw conflict("already_decided");

    if (decision !== "accept") return;

    // Idempotent: if the editor is somehow already a member (stale data,
    // a race with a separate invite accept), grant nothing new — mirrors
    // the token-invite accept route's "already a member" no-op.
    const alreadyMember = await tx.brandTeamMember.findUnique({
      where: { brandId_userId: { brandId: orgId, userId: existing.editorUserId } },
      select: { id: true },
    });
    if (alreadyMember) return;

    // The cross-org confined-workspace guard the token-invite accept route
    // does not call (see module docblock) — refusing here rolls back the
    // ACCEPTED flip too, so a refused accept leaves the application PENDING
    // again... except it does NOT roll back to PENDING; the transaction
    // aborts entirely, so the updateMany above is undone and status reverts
    // to PENDING atomically. The org can retry once the editor resolves
    // their other seat.
    const conflictSeat = await findCrossOrgConfinedSeatTx(tx, orgId, existing.editorUserId);
    if (conflictSeat) {
      throw new OrgApplicationHttpError(409, "cross_org_staff_conflict");
    }

    await tx.brandTeamMember.create({
      data: { brandId: orgId, userId: existing.editorUserId, role: "EDITOR" },
    });
  });

  return { status: newStatus };
}

export { CROSS_ORG_STAFF_ERROR };
