/**
 * Cross-org "confined workspace" staff-seat guard — the SINGLE source of truth
 * for the predicate both staff doors share (invite in lib/team/provision.ts,
 * role change in lib/team/manage.ts).
 *
 * VA, EDITOR and HEAD_EDITOR all confine the account to ONE workspace (/va or
 * /editor) via middleware. The guard exists because a resolver that picks a
 * SINGLE acting org out of many seats silently buries every other seat: the org
 * that granted it believes the account is managing its creators, but the
 * account can never see that org's work. That was never a tenancy breach — the
 * resolvers still intersect against one org's membership — but it is a silent
 * product failure, so the guard refused to create it.
 *
 * ⚠️ EDITOR SEATS NO LONGER TRAP (2026-08-18). Owner: "Editors should be able
 * to have a platform pool seat and a brand seat and Community seat. It's not
 * that any seat loses. They can co-exist." `requireEditor` (lib/editor/auth.ts)
 * is now MULTI-SEAT — it returns `brandIds` (every seat) and the union of
 * assigned students across them, and the pool queue / claim / submit doors are
 * scoped to that set. So the premise behind blocking a second EDITOR seat is
 * gone, and this guard no longer blocks one.
 *
 * `resolveVaCreatorIds` (lib/va/auth.ts) is STILL single-seat
 * (`findFirst({ orderBy: { invitedAt: "asc" } })`), so a VA seat still traps.
 * The predicate is therefore ROLE-AWARE: a second seat is refused if EITHER
 * side of the pair is VA, and allowed for editor+editor. Widening it to editors
 * before `resolveVaCreatorIds` is multi-seat too would re-create exactly the
 * silent burial this guard was written to prevent.
 *
 * Note this is a SEAT guard, not a work guard: which orgs' work a multi-seat
 * editor may take on is a separate, org-configurable question — see
 * `User.editorsExclusive` and lib/editor/exclusivity.ts.
 *
 * MANAGER is deliberately EXCLUDED: a manager is not workspace-confined and is
 * resolved per-request from the acting org, so a user may manage many orgs with
 * no such conflict. The guard therefore fires ONLY for confined target roles.
 *
 * NOTE (follow-up, out of scope for this change): other paths may carry their
 * own inline copies of this cross-org VA/editor check. A later PR could route
 * them all through this helper.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** BrandTeamMember roles that confine an account to one workspace + one org. */
export const CONFINED_STAFF_ROLES = ["VA", "EDITOR", "HEAD_EDITOR"] as const;

export type ConfinedStaffRole = (typeof CONFINED_STAFF_ROLES)[number];

/**
 * The confined roles whose PLATFORM-ORG seat is the general Ripple pool rather
 * than a rival team, and is therefore exempt from the cross-org refusal.
 *
 * ⚠️ EDITORS ONLY, and VA's absence is load-bearing — see the NOT block in
 * `queryCrossOrgConfinedSeat`.
 */
const PLATFORM_POOL_EXEMPT_ROLES = ["EDITOR", "HEAD_EDITOR"] as const;

/** True when `role` confines an account to one workspace (VA/EDITOR/HEAD_EDITOR). */
export function isConfinedStaffRole(role: string): role is ConfinedStaffRole {
  return (CONFINED_STAFF_ROLES as readonly string[]).includes(role);
}

/**
 * Human-facing 409 copy for both doors. Names the constraint ("staffs another
 * Ripple team") without disclosing WHICH org (the inviter already knows the
 * email; the other org's identity is not revealed) and points at the fix.
 */
export const CROSS_ORG_STAFF_ERROR =
  "This account already staffs another Ripple team and can hold only one VA or editor workspace. Ask an admin to resolve their seats first.";

/**
 * Either the Prisma singleton or an interactive-transaction client — so the
 * SAME cross-org predicate serves a standalone check (base client) and an
 * in-transaction check that must read/roll-back atomically with a caller's
 * other writes (mirrors lib/publish-guard.ts's `PrismaLike`).
 */
type PrismaLike = PrismaClient | Prisma.TransactionClient;

/**
 * Roles whose EXISTING seat in another org conflicts with granting `targetRole`.
 *
 * - Granting VA → any confined seat elsewhere conflicts (VA/editor confinement
 *   collide in middleware, and `resolveVaCreatorIds` buries the second VA org).
 * - Granting EDITOR/HEAD_EDITOR → only an existing VA seat conflicts. A second
 *   EDITOR/HEAD_EDITOR seat is now fully supported (multi-seat requireEditor).
 */
function conflictingRolesFor(
  targetRole: ConfinedStaffRole,
): ConfinedStaffRole[] {
  return targetRole === "VA" ? [...CONFINED_STAFF_ROLES] : ["VA"];
}

/**
 * Single source of the cross-org confined-seat predicate. `brandId: { not:
 * orgId }` is load-bearing: a seat in THIS org is never a conflict, so an
 * idempotent same-org re-invite / same-org role swap is allowed — the guard
 * blocks only a SECOND org's confined seat. The role filter comes from
 * `conflictingRolesFor` and always excludes MANAGER (not workspace-confined).
 * Runs on whichever client the caller passes.
 */
async function queryCrossOrgConfinedSeat(
  client: PrismaLike,
  orgId: string,
  userId: string,
  targetRole: ConfinedStaffRole,
): Promise<ConfinedStaffRole | null> {
  const seat = await client.brandTeamMember.findFirst({
    where: {
      userId,
      role: { in: conflictingRolesFor(targetRole) },
      brandId: { not: orgId },
      // ⚠️ A PLATFORM-ORG **EDITOR** SEAT IS NOT "ANOTHER RIPPLE TEAM" (owner,
      // 2026-08-11: editors are all in the general Ripple pool and *"can, on
      // the editor side, join a brand or community if they want"*).
      //
      // A general-pool editor's seat lives in the platform org — that is how
      // lib/editor/provisioning.ts gives them one acting org without violating
      // the one-org rule. Without this carve-out, every approved editor would
      // hold a platform seat and the guard would refuse EVERY subsequent brand
      // or community invite, making "join an org" unreachable for exactly the
      // population the owner wants joining orgs.
      //
      // It does not weaken the rule the guard exists to enforce. The trap being
      // prevented is a workspace resolving to the WRONG org; `requireEditor`
      // (lib/editor/auth.ts) deliberately PREFERS a real org seat over the
      // platform one, so the brand that issues this invite is the org the editor
      // actually lands in. A second BRAND seat is still refused, as before.
      //
      // ⛔ AND IT IS NARROWED TO EDITOR ROLES ON PURPOSE. `lib/va/auth.ts`
      // resolves the VA workspace by OLDEST seat and has NO equivalent
      // preference, so exempting a platform **VA** seat would let an Ultra VA
      // take a brand VA seat whose work they could then never see — the precise
      // silent failure this module exists to refuse. A platform VA seat still
      // blocks.
      NOT: {
        AND: [
          { brand: { isPlatformOrg: true } },
          { role: { in: [...PLATFORM_POOL_EXEMPT_ROLES] } },
        ],
      },
    },
    select: { role: true },
  });
  if (!seat) return null;
  return isConfinedStaffRole(seat.role) ? seat.role : null;
}

/**
 * Does `userId` already hold a seat in an org OTHER than `orgId` that conflicts
 * with granting them `targetRole` here? Returns the conflicting seat's role when
 * so (informative for callers/logging), else null. See `conflictingRolesFor`:
 * editor+editor is allowed, anything paired with VA is not. Reads on the base
 * Prisma singleton — use {@link findCrossOrgConfinedSeatTx} inside a
 * transaction.
 */
export async function findCrossOrgConfinedSeat(
  orgId: string,
  userId: string,
  targetRole: ConfinedStaffRole,
): Promise<ConfinedStaffRole | null> {
  return queryCrossOrgConfinedSeat(prisma, orgId, userId, targetRole);
}

/**
 * In-transaction variant of {@link findCrossOrgConfinedSeat}: runs the SAME
 * predicate on the CALLER'S `$transaction` client so the read joins the caller's
 * transaction rather than opening a separate connection. Required by the Ultra
 * VA-invite accept route, where the guard must fail closed and roll back
 * atomically with the VaAssignment / seat / invite-claim writes it precedes.
 */
export async function findCrossOrgConfinedSeatTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  userId: string,
  targetRole: ConfinedStaffRole,
): Promise<ConfinedStaffRole | null> {
  return queryCrossOrgConfinedSeat(tx, orgId, userId, targetRole);
}

/**
 * Keep an EXISTING creator's own account reachable when they take a confined
 * staff seat (VA / EDITOR / HEAD_EDITOR). The SECOND half of every staff-seat
 * grant, run by all three minting doors (invite, invite-link accept, role
 * change) exactly like the cross-org guard above.
 *
 * ⚠️ THIS IS THE SAME MOMENT `lib/editor/provisioning.ts` stamps the flag, and
 * for the same documented reason. middleware.ts confines any account holding a
 * VA or editor seat to /va or /editor UNLESS `isCreatorEnabled` is true — so
 * minting the seat WITHOUT the flag locks an ordinary Ripple creator out of
 * their own dashboard, posts, campaigns, finances, billing and settings the
 * instant an org adds them by email. The victim clicks nothing to cause it, and
 * there is no self-serve exit: `enable-creator` 403s a VA/EDITOR/HEAD_EDITOR
 * seat and nobody can remove their own seat. The flag only ADDS surfaces; it
 * removes nothing.
 *
 * Scope is deliberately narrow — `role === "CREATOR"` ONLY:
 *   - `role === "BRAND"` (an org owner taking a staff seat elsewhere) is NOT
 *     touched: for them the flag IS the creator opt-in
 *     (lib/creator/capability.ts), and setting it here would hand them creator
 *     capability they never asked for.
 *   - `role === "VA"` (a dedicated VA account) is not creator-capable either
 *     way, so the flag would open pages whose APIs still 403.
 *
 * MANAGER is not workspace-confined, so nothing is done for it. Idempotent: a
 * no-op when the flag is already set. Runs on whichever client the caller passes
 * — `PrismaClient` is assignable to `Prisma.TransactionClient` — so a door
 * inside a transaction commits the flag atomically with its seat row.
 */
export async function preserveCreatorAccess(
  client: Prisma.TransactionClient,
  userId: string,
  role: string,
): Promise<void> {
  if (!isConfinedStaffRole(role)) return;
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { role: true, isCreatorEnabled: true },
  });
  if (!user || user.role !== "CREATOR" || user.isCreatorEnabled === true) {
    return;
  }
  await client.user.update({
    where: { id: userId },
    data: { isCreatorEnabled: true },
  });
}
