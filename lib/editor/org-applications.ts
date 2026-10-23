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
import {
  teamInviteState,
  extractInviteToken,
  claimTeamInviteUse,
  TeamInviteExhaustedError,
} from "@/lib/team/invite-link";

/** Plain strings, matching `EditorProfile.status`'s convention. */
export const EDITOR_ORG_APPLICATION_PENDING = "PENDING";
export const EDITOR_ORG_APPLICATION_ACCEPTED = "ACCEPTED";
export const EDITOR_ORG_APPLICATION_DECLINED = "DECLINED";

/** The seat an acceptance grants. Never HEAD_EDITOR — that is promotion, not entry. */
const GRANTED_SEAT_ROLE = "EDITOR";

/** Pitch length. Mirrors the column's `@db.VarChar(1000)` so zod fails before Postgres does. */
export const EDITOR_ORG_APPLICATION_NOTE_MAX = 1000;

/**
 * The `EditorOrgApplication.status` values, as a type.
 *
 * V2 modelled this as a Prisma ENUM (`EditorOrgApplicationStatus`); the merged
 * schema keeps production's plain `String` column with the same four values
 * (see the model's docblock). The union below is that column's contract, so
 * V2's ported surfaces keep a real type without the schema change.
 */
export type EditorOrgApplicationStatusValue =
  | "PENDING"
  | "ACCEPTED"
  | "DECLINED"
  | "WITHDRAWN";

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
  myApplicationStatus: EditorOrgApplicationStatusValue | null;
  /** Default true. False = a seat here costs new outside marketplace claims. */
  editorsMayWorkOutside: boolean;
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
    select: {
      id: true,
      name: true,
      brandName: true,
      brandLogo: true,
      orgType: true,
      editorsMayWorkOutside: true,
    },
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
          where: { brandId: { in: ids }, editorUserId },
          select: { brandId: true, status: true },
        });
  const statusByOrg = new Map(myApps.map((a) => [a.brandId, a.status]));

  return {
    orgs: page_.map((r) => ({
      id: r.id,
      name: r.brandName || r.name || "Untitled org",
      logo: r.brandLogo,
      orgType: r.orgType,
      myApplicationStatus:
        (statusByOrg.get(r.id) as EditorOrgApplicationStatusValue | undefined) ??
        null,
      editorsMayWorkOutside: r.editorsMayWorkOutside,
    })),
    hasMore,
  };
}

export interface OrgApplicationSummary {
  id: string;
  brandId: string;
  status: EditorOrgApplicationStatusValue;
  note: string | null;
  createdAt: string;
}

function toSummary(row: {
  id: string;
  brandId: string;
  /** The plain `String` column — narrowed here, at the one boundary. */
  status: string;
  note: string | null;
  createdAt: Date;
}): OrgApplicationSummary {
  return {
    id: row.id,
    brandId: row.brandId,
    status: row.status as EditorOrgApplicationStatusValue,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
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
  brandId: string,
  status: EditorOrgApplicationStatusValue | "all" = "PENDING",
): Promise<OrgApplicationRow[]> {
  const where: Prisma.EditorOrgApplicationWhereInput = {
    brandId,
    ...(status === "all" ? {} : { status }),
  };
  const rows = await prisma.editorOrgApplication.findMany({
    where,
    select: {
      id: true,
      brandId: true,
      status: true,
      note: true,
      createdAt: true,
      editor: { select: { id: true, name: true, email: true, image: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ ...toSummary(r), editor: r.editor }));
}

/**
 * Accept or decline application `id` on behalf of `brandId`, acted by
 * `actingUserId` (already verified as a true OWNER/MANAGER by the caller —
 * see `requireTeamInviteManager`). Scoped by `brandId` so a foreign
 * application id is a 404, never a cross-org write (IDOR guard, same
 * convention as `revokeTeamInvite`).
 *
 * The PENDING -> {ACCEPTED,DECLINED} transition is a single atomic
 * `updateMany` gated on `status: "PENDING"`, so two concurrent decisions on
 * the same application can never both "win" (the loser's `count === 0`
 * surfaces as 409 `already_decided`).
 */
export async function decideOrgApplication(
  brandId: string,
  actingUserId: string,
  applicationId: string,
  decision: "accept" | "decline",
): Promise<{ status: "ACCEPTED" | "DECLINED" }> {
  const existing = await prisma.editorOrgApplication.findFirst({
    where: { id: applicationId, brandId },
    select: { id: true, status: true, editorUserId: true },
  });
  if (!existing) throw notFound("application_not_found");
  if (existing.status !== "PENDING") throw conflict("already_decided");

  const newStatus = decision === "accept" ? "ACCEPTED" : "DECLINED";

  await prisma.$transaction(async (tx) => {
    const flipped = await tx.editorOrgApplication.updateMany({
      where: { id: applicationId, brandId, status: "PENDING" },
      data: { status: newStatus, decidedAt: new Date(), decidedByUserId: actingUserId },
    });
    if (flipped.count === 0) throw conflict("already_decided");

    if (decision !== "accept") return;

    // Idempotent: if the editor is somehow already a member (stale data,
    // a race with a separate invite accept), grant nothing new — mirrors
    // the token-invite accept route's "already a member" no-op.
    const alreadyMember = await tx.brandTeamMember.findUnique({
      where: { brandId_userId: { brandId: brandId, userId: existing.editorUserId } },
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
    const conflictSeat = await findCrossOrgConfinedSeatTx(tx, brandId, existing.editorUserId, "EDITOR");
    if (conflictSeat) {
      throw new OrgApplicationHttpError(409, "cross_org_staff_conflict");
    }

    await tx.brandTeamMember.create({
      data: { brandId: brandId, userId: existing.editorUserId, role: "EDITOR" },
    });
  });

  return { status: newStatus };
}

export interface RedeemedInvite {
  orgName: string;
  role: "EDITOR" | "HEAD_EDITOR";
}

/**
 * THIRD door onto the same BrandTeamMember grant: an editor redeems a team
 * CODE — the token of a TeamInvite link (lib/team/invite-link.ts) — instead
 * of browsing/applying. This is the exact mechanism org owners already use to
 * invite staff (components/team/ShareableInviteLink.tsx generates these,
 * `/api/team-invite/[token]/accept` redeems them for a brand-new registrant);
 * this function just lets an ALREADY-AUTHENTICATED editor spend one directly
 * from the /editor/orgs page, for the case browse-and-apply can't cover: no
 * org has opted into `openToEditorApplications`, or the editor already holds
 * a code and shouldn't have to wait for a manual accept.
 *
 * Reuses, never reimplements:
 *   - `teamInviteState` — the SAME lifecycle check the public accept route
 *     and its metadata GET use.
 *   - `claimTeamInviteUse` — the SAME guarded use-counter compare-and-set the
 *     accept route performs, extracted there so both spend uses identically.
 *   - `findCrossOrgConfinedSeatTx` — the SAME cross-org confined-seat guard
 *     `decideOrgApplication` above calls. The public accept route does NOT
 *     call it (see lib/team/seat-conflict.ts's docblock: that route is a
 *     brand-new registrant's FIRST seat, so there is nothing to conflict
 *     with). Every caller reaching this function already holds a confined
 *     EDITOR/HEAD_EDITOR seat by construction (requireEditor gates the whole
 *     /editor/orgs surface), so a second confined seat here is exactly the
 *     silent "workspace resolves to the wrong org" failure that guard exists
 *     to refuse — skipping it would be a genuine gap, not a shortcut.
 *
 * SECURITY — role is NEVER taken from the caller, and this door additionally
 * NARROWS which TeamInvite rows it will act on: only `role === "EDITOR" |
 * "HEAD_EDITOR"`. A VA or MANAGER link is a valid token but is refused here
 * with the SAME `invalid_code` response as an unknown token — this is an
 * editor-joins-as-editor door, not a general link redeemer, and folding
 * "right token, wrong role" into the same response as "no such token" means a
 * caller can never learn that a valid MANAGER/VA code exists from this
 * endpoint's response shape. (A MANAGER/VA link is still redeemable the
 * normal way at /team-invite/[token] — that pre-existing surface is
 * unchanged.)
 *
 * Distinct, non-leaky refusals: `invalid_code` (unknown token OR right token/
 * wrong role — never distinguished), `code_expired` / `code_revoked` /
 * `code_exhausted` (the token is real and the caller already holds it, so
 * revealing ITS state leaks nothing about which org it belongs to),
 * `already_member`, `cross_org_staff_conflict`.
 */
export async function redeemTeamInviteCode(
  editorUserId: string,
  code: string,
): Promise<RedeemedInvite> {
  const token = extractInviteToken(code);
  if (!token || token.length < 8) throw notFound("invalid_code");

  const result = await prisma.$transaction(async (tx) => {
    const invite = await tx.teamInvite.findUnique({
      where: { token },
      select: {
        id: true,
        role: true,
        brandId: true,
        revokedAt: true,
        expiresAt: true,
        maxUses: true,
        useCount: true,
        brand: { select: { brandName: true, name: true } },
      },
    });
    if (!invite) return { kind: "not-found" as const };

    const state = teamInviteState(invite);
    if (state !== "valid") return { kind: "invalid" as const, state };

    // Right token, wrong role — see docblock: deliberately folded into the
    // SAME response as "not-found" by the caller below.
    if (invite.role !== "EDITOR" && invite.role !== "HEAD_EDITOR") {
      return { kind: "not-found" as const };
    }

    const existingSeat = await tx.brandTeamMember.findUnique({
      where: { brandId_userId: { brandId: invite.brandId, userId: editorUserId } },
      select: { id: true },
    });
    if (existingSeat) return { kind: "already-member" as const };

    const conflictSeat = await findCrossOrgConfinedSeatTx(tx, invite.brandId, editorUserId, "EDITOR");
    if (conflictSeat) return { kind: "cross-org-conflict" as const };

    try {
      await claimTeamInviteUse(tx, invite);
    } catch (err) {
      if (err instanceof TeamInviteExhaustedError) {
        return { kind: "invalid" as const, state: "exhausted" as const };
      }
      throw err;
    }

    await tx.brandTeamMember.create({
      data: { brandId: invite.brandId, userId: editorUserId, role: invite.role },
    });

    return {
      kind: "joined" as const,
      orgName: invite.brand.brandName ?? invite.brand.name ?? "the team",
      role: invite.role as "EDITOR" | "HEAD_EDITOR",
    };
  });

  switch (result.kind) {
    case "not-found":
      throw notFound("invalid_code");
    case "invalid":
      // expired | revoked | exhausted — safe to disclose to a caller who
      // already holds the code (see docblock).
      throw conflict(`code_${result.state}`);
    case "already-member":
      throw conflict("already_member");
    case "cross-org-conflict":
      throw new OrgApplicationHttpError(409, "cross_org_staff_conflict");
    case "joined":
      return { orgName: result.orgName, role: result.role };
  }
}

export { CROSS_ORG_STAFF_ERROR };
