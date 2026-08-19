/**
 * Org-level editor exclusivity — the SINGLE place the `User.editorsExclusive`
 * flag is read.
 *
 * Owner, 2026-08-18: "Editors should be able to edit for anyone using ripple
 * and be assigned to students by making an organization a must. The
 * organization sets it so that editors cannot edit for other people outside of
 * the organization."
 *
 * By DEFAULT nothing here fires: `editorsExclusive` defaults to false, so an
 * editor may take on work anywhere on Ripple. An org switches it on to say its
 * editors do not take on NEW work outside it.
 *
 * ⛔ CLAIM/ASSIGN DOORS ONLY. Owner's standing ruling: work already in flight
 * FINISHES. When an org flips the flag on, every CLAIMED task and every
 * existing assignment runs to completion and is paid — only NEW work is
 * refused. So this module is called from exactly two places:
 *
 *   - `acceptEditTask`        (lib/editor/pool.ts)      — AVAILABLE → CLAIMED
 *   - `assignEditorToStudent` (lib/editor/assignments.ts) — new EditorAssignment
 *
 * and is called from NOWHERE on a delivery path: not `submitEditTask`, not the
 * FINISH/PAUSE/RESUME transitions, not `voidPoolTaskForCancelledPost`, not
 * `reopenEditTaskForRevision`, not `detachEditorFromOrg`, not `unassignEditor`,
 * and not any payout. Reading it on any of those would make an in-flight job
 * unfinishable and cost the editor money they already earned. Pinned by
 * lib/editor/__tests__/exclusivity.test.ts, which greps the delivery modules
 * for an import of this file.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * Either the Prisma singleton or an interactive-transaction client, so the same
 * predicate serves a standalone check and an in-transaction one that must roll
 * back atomically with the caller's writes (mirrors lib/team/seat-conflict.ts).
 */
type PrismaLike = PrismaClient | Prisma.TransactionClient;

export interface ExclusiveOrg {
  id: string;
  name: string;
}

/** Human-facing copy. Names the org, which the editor already knows they joined. */
export function editorExclusivityError(orgName: string): string {
  return `${orgName} only lets its editors work on its own creators. You can finish anything you have already started, but you cannot take on new work outside ${orgName}.`;
}

/** Copy shown to an editor BEFORE they accept an invite from an exclusive org. */
export function editorExclusivityNotice(orgName: string): string {
  return `${orgName} is an exclusive editing team. If you join, you can only take on new editing work for ${orgName} creators. Any work you have already started elsewhere stays yours to finish.`;
}

/**
 * Every org this editor holds a seat in that has exclusivity switched ON.
 *
 * Reads the seat rows, not the flag alone, so an org can only ever restrict an
 * editor it actually employs. Ordered oldest-seat-first for a deterministic
 * message when (rarely) more than one applies.
 */
export async function findExclusiveEditorOrgs(
  client: PrismaLike,
  editorUserId: string,
): Promise<ExclusiveOrg[]> {
  const seats = await client.brandTeamMember.findMany({
    where: {
      userId: editorUserId,
      role: { in: ["EDITOR", "HEAD_EDITOR"] },
      brand: { editorsExclusive: true },
    },
    orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
    select: {
      brandId: true,
      brand: { select: { brandName: true, name: true } },
    },
  });
  return seats.map((seat) => ({
    id: seat.brandId,
    name: seat.brand.brandName ?? seat.brand.name ?? "Your organization",
  }));
}

/**
 * May this editor take on NEW work for `targetBrandId`?
 *
 * Returns `null` when allowed, else the org whose exclusivity blocks it.
 *
 * Rule: allowed iff EVERY exclusive org the editor sits in IS the target org.
 * - No exclusive seat (the default for every org today) → always allowed.
 * - One exclusive seat → only that org's work.
 * - Two exclusive seats → each forbids the other, so no new work anywhere. That
 *   is the fail-closed reading and it is deliberate: two orgs have both said
 *   "our editors work only for us", and silently picking a winner would break
 *   one org's promise. It is resolved by an admin removing a seat, not here.
 *
 * `targetBrandId` may be null (an Ultra pool task carries no org). Null is
 * OUTSIDE every org, so an exclusive editor is refused — a task belonging to no
 * org is exactly the "editing for other people" the setting rules out.
 */
export async function findBlockingExclusiveOrg(
  client: PrismaLike,
  editorUserId: string,
  targetBrandId: string | null,
): Promise<ExclusiveOrg | null> {
  const exclusiveOrgs = await findExclusiveEditorOrgs(client, editorUserId);
  return exclusiveOrgs.find((org) => org.id !== targetBrandId) ?? null;
}
