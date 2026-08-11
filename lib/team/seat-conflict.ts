/**
 * Cross-org "confined workspace" staff-seat guard — the SINGLE source of truth
 * for the predicate both staff doors share (invite in lib/team/provision.ts,
 * role change in lib/team/manage.ts).
 *
 * VA, EDITOR and HEAD_EDITOR are all "confined workspace" staff roles: each
 * confines the account to ONE workspace (/va or /editor) via middleware, AND
 * resolves the acting org from that account's OLDEST such BrandTeamMember seat.
 * `resolveVaCreatorIds` (lib/va/auth.ts) and `requireEditor` (lib/editor/auth.ts)
 * BOTH `findFirst({ orderBy: { invitedAt: "asc" } })` — the oldest seat wins and
 * every other seat of that kind is silently unreachable. So a SECOND confined
 * seat in a DIFFERENT org is an operational trap: the org that granted it
 * believes the account is managing its creators, but the account can never see
 * that org's work (its workspace resolves to the oldest org) and the second slot
 * is burned. This is NOT a tenancy breach — the workspace resolvers still
 * intersect against a single org's membership, so no cross-org read/write leaks;
 * it is a silent product failure that this guard refuses to create.
 *
 * MANAGER is deliberately EXCLUDED: a manager is not workspace-confined and is
 * resolved per-request from the acting org, so a user may manage many orgs with
 * no such conflict. The guard therefore fires ONLY for confined target roles.
 *
 * NOTE (follow-up, out of scope for this change): two OTHER paths carry their
 * own inline copies of this cross-org VA/editor check — the Ultra VA-invite
 * accept route (app/api/ultra/va-invites/[token]/accept/route.ts) and the admin
 * Ultra-staff route. A later PR could route all four through this helper.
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
 * Single source of the cross-org confined-seat predicate. `brandId: { not:
 * orgId }` is load-bearing: a seat in THIS org is never a conflict, so an
 * idempotent same-org re-invite / same-org role swap is allowed — the guard
 * blocks only a SECOND org's confined seat. The role `in` filter excludes
 * MANAGER (not workspace-confined). Runs on whichever client the caller passes.
 */
async function queryCrossOrgConfinedSeat(
  client: PrismaLike,
  orgId: string,
  userId: string,
): Promise<ConfinedStaffRole | null> {
  const seat = await client.brandTeamMember.findFirst({
    where: {
      userId,
      role: { in: [...CONFINED_STAFF_ROLES] },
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
 * Does `userId` already hold a confined-workspace staff seat (VA/EDITOR/
 * HEAD_EDITOR) in an org OTHER than `orgId`? Returns the conflicting seat's
 * role when so (informative for callers/logging), else null. Reads on the base
 * Prisma singleton — use {@link findCrossOrgConfinedSeatTx} inside a
 * transaction.
 */
export async function findCrossOrgConfinedSeat(
  orgId: string,
  userId: string,
): Promise<ConfinedStaffRole | null> {
  return queryCrossOrgConfinedSeat(prisma, orgId, userId);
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
): Promise<ConfinedStaffRole | null> {
  return queryCrossOrgConfinedSeat(tx, orgId, userId);
}
