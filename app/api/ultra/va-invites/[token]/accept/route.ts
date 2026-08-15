/**
 * POST /api/ultra/va-invites/[token]/accept — VA accepts a creator invite.
 *
 * Relocated from /api/va/invites/[token]/accept (Inc 9). Serializable
 * transaction: validate token/email/org/cap, create VaAssignment, and mark
 * the invite accepted exactly once. Two hardening changes vs the old route:
 *
 *  - Lookup is by SHA-256 digest of the URL token (raw tokens never stored).
 *  - Atomic org-attach precondition: if the creator has no brandId yet, the
 *    accept fails 409 BEFORE the VaAssignment is created or the invite is
 *    consumed — so the invite stays retryable once an admin assigns the org.
 *  - Atomic seat provisioning: the BrandTeamMember /va seat is created INSIDE
 *    the same serializable transaction as the VaAssignment + invite claim (via
 *    attachTeamMemberTx). If the org vanished between assignment and accept, or
 *    the seat insert fails, the WHOLE tx rolls back — the invite stays
 *    UNCONSUMED and no VaAssignment is left behind, so the VA is never stranded
 *    outside /va (requireVa needs that BrandTeamMember seat). Only the
 *    "you've been added" email stays a post-commit best-effort side effect.
 *    (Previously the seat attach was best-effort AFTER consumption, which could
 *    permanently lock the VA out of /va on any failure or goneness.)
 */
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  EFFECTIVE_PLAN_SELECT,
  isProTierFeatureEligible,
  type EffectivePlanUser,
} from "@/lib/plan";
import {
  MANAGED_CREATOR_SELECT,
  isVaManagedCreator,
} from "@/lib/va/managed-creator";
import { resolveVaMaxCreators } from "@/lib/va/auth";
import {
  attachTeamMemberTx,
  notifyTeamMemberAdded,
  type TeamOrgKind,
} from "@/lib/team/provision";
import {
  findCrossOrgConfinedSeatTx,
  type ConfinedStaffRole,
} from "@/lib/team/seat-conflict";
import { hashInviteToken } from "@/lib/va/invite-token";

class AcceptError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 410,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Retryable-contention Prisma codes: P2002 (unique-constraint race — two VAs
 * racing the same creator / the same seat) and P2034 (Serializable isolation
 * write conflict). Duck-typed on `code` (the repo convention — see
 * app/api/brand/creators/[id]/matching/_prisma-errors.ts) so it works across
 * Prisma client instances and under unit-test mocks alike.
 */
function isRetryablePrismaError(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002" || code === "P2034";
}

/**
 * The invited account already holds a NON-VA staff seat in the creator's org.
 * Shared by both attach call sites; the accept fails 409 BEFORE the invite is
 * consumed (the AcceptError aborts + rolls back the tx), so the link stays
 * retryable once an admin resolves the seat. See attachTeamMemberTx —
 * requireVa authorizes off a role:"VA" BrandTeamMember row, so completing the
 * accept with e.g. a MANAGER seat would leave the VA assigned-but-locked-out
 * of /va, and rewriting the role would silently downgrade/strip their
 * existing access.
 */
function roleConflictError(existingRole: string): AcceptError {
  return new AcceptError(
    409,
    `Your account already holds a different staff role (${existingRole}) in this creator's organization. Ask the admin to resolve your seat, then retry this invite link.`,
  );
}

/**
 * The acting account already holds a confined-workspace staff seat (VA / EDITOR
 * / HEAD_EDITOR) in a DIFFERENT org — surfaced by the shared
 * findCrossOrgConfinedSeat predicate (lib/team/seat-conflict.ts), which is
 * invisible to attachTeamMemberTx's same-org (brandId_userId) role-conflict
 * guard. Distinct, role-specific 409 remediation copy — an editor and a VA need
 * different instructions — and both fail closed BEFORE the invite is consumed,
 * so the link stays retryable once an admin resolves the other seat.
 */
function crossOrgConfinedSeatError(role: ConfinedStaffRole): AcceptError {
  if (role === "VA") {
    return new AcceptError(
      409,
      "You're already a VA on another Ripple team and can manage only one team's creators. Ask the admin to resolve your seats, then retry this invite link.",
    );
  }
  return new AcceptError(
    409,
    "Your account is an editor on another Ripple team and cannot also be a VA. Ask the admin to resolve your seats, then retry this invite link.",
  );
}

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  const { userId, session, error } = await requireSession();
  if (error) return error;

  const { token } = await ctx.params;
  const sessionUser = session?.user as { role?: string; email?: string };
  if (sessionUser?.role === "BRAND") {
    return NextResponse.json(
      { error: "Brand accounts cannot accept VA invites" },
      { status: 403 },
    );
  }

  const userEmail = (sessionUser?.email ?? "").trim().toLowerCase();
  if (!userEmail) {
    return NextResponse.json({ error: "Email required" }, { status: 400 });
  }

  interface AcceptOutcome {
    creatorName: string | null;
    /** True only when a NEW BrandTeamMember seat was created this accept. */
    seatCreated: boolean;
    orgId: string;
    orgName: string;
    orgKind: TeamOrgKind;
    to: string;
  }

  let outcome: AcceptOutcome;

  try {
    outcome = await prisma.$transaction(
      async (tx) => {
        const invite = await tx.vaInvite.findUnique({
          where: { tokenHash: hashInviteToken(token) },
          include: {
            creator: {
              select: {
                id: true,
                brandId: true,
                name: true,
                ...EFFECTIVE_PLAN_SELECT,
              },
            },
          },
        });
        if (!invite) throw new AcceptError(404, "Invite not found");
        if (invite.acceptedAt) throw new AcceptError(410, "Invite already accepted");
        if (invite.expiresAt < new Date()) throw new AcceptError(410, "Invite has expired");
        // ENTITLEMENT re-check at ACCEPT time — resolved, not the raw column
        // (spec Q17). An invite sent while the creator was paying must not still
        // land a VA on them after their plan lapsed.
        //
        // isProTierFeatureEligible, NOT a raw isProTierPlan(effectivePlan(...))
        // check (2026-08-15 fix): effectivePlan resolves an ACTIVE trial to MAX,
        // so the raw check let a free-trial creator's invite be ACCEPTED — the
        // moment the VaAssignment is actually created. See that predicate's
        // docblock (lib/plan-entitlement.ts) for the full incident.
        if (!isProTierFeatureEligible(invite.creator as EffectivePlanUser)) {
          throw new AcceptError(
            410,
            "Creator is no longer on a plan that includes a VA",
          );
        }
        if (userEmail !== invite.vaEmail.toLowerCase()) {
          throw new AcceptError(
            403,
            "This invite was sent to a different email. Log in with the invited email to accept.",
          );
        }
        // Atomic org-attach precondition (409 BEFORE consuming the invite):
        // without a brand org there is no BrandTeamMember seat to provision,
        // and a consumed invite would strand the VA outside /va forever. The
        // invite stays pending and this accept can simply be retried later.
        if (!invite.creator.brandId) {
          throw new AcceptError(
            409,
            "This creator has no brand organization assigned yet. Ask the admin to assign one, then retry this invite link.",
          );
        }

        // Re-verify the org IN-TX — it backs the BrandTeamMember FK. If it
        // vanished between assignment and accept, fail atomically so the invite
        // stays UNCONSUMED and retryable once an admin reassigns one.
        const org = await tx.user.findUnique({
          where: { id: invite.creator.brandId },
          select: { brandName: true, name: true, orgType: true },
        });
        if (!org) {
          throw new AcceptError(
            409,
            "This creator's brand organization is no longer available. Ask the admin to reassign one, then retry this invite link.",
          );
        }
        const orgId = invite.creator.brandId;
        const orgName = org.brandName ?? org.name ?? "Ripple Ultra";
        const orgKind: TeamOrgKind =
          org.orgType === "COMMUNITY" ? "COMMUNITY" : "BRAND";

        // ─── Acting-user preconditions (hoisted ABOVE the existingForCreator
        // branch) ─────────────────────────────────────────────────────────────
        // These are preconditions on the ACTING USER, independent of assignment
        // state, so they MUST run on EVERY branch — including the self-heal path,
        // whose attach+claim would otherwise consume the invite before any of
        // them ran. They fire BEFORE the first write and the invite claim, so a
        // thrown AcceptError rolls the whole serializable tx back and the invite
        // stays UNCONSUMED and retryable (the "409-before-consume" invariant the
        // comments below and at the primary claim depend on).

        // Cross-org confined-seat fail-close: a VA/EDITOR/HEAD_EDITOR seat this
        // account already holds in a DIFFERENT Ultra org is invisible to
        // attachTeamMemberTx's role-conflict guard (keyed brandId_userId on THIS
        // org). Accepting anyway would mint a SECOND confined identity:
        // loadTeamMembershipClaims puts BOTH seats on the JWT, the middleware
        // editor gate wins on /va and bounces the account to /editor forever, and
        // resolveVaCreatorIds (lib/va/auth.ts) resolves only the OLDEST VA org so
        // a second VA org's work is invisible — either way the single VA slot is
        // burned. Routed through the shared findCrossOrgConfinedSeat predicate
        // (lib/team/seat-conflict.ts); the tx variant so the read joins THIS
        // serializable transaction rather than a separate connection.
        const crossOrgSeat = await findCrossOrgConfinedSeatTx(tx, orgId, userId!);
        if (crossOrgSeat) {
          throw crossOrgConfinedSeatError(crossOrgSeat);
        }

        // (VA-1) A MANAGED creator must not become a VA: sessionIsVa()
        // (lib/va/session.ts) would then hard-confine THIS account to /va via
        // middleware, locking them out of their own dashboard. Read the acting
        // user IN-TX and fail closed BEFORE any write.
        //
        // MEMBERSHIP, not plan (spec Q17 deleted the ULTRA tier this tested).
        // Deliberately NOT widened to PRO/MAX: that would forbid every paying
        // creator from ever acting as someone else's VA, which is a restriction
        // nobody asked for. The hazard is specific to a creator who is THEMSELVES
        // being fulfilled. See lib/va/managed-creator.ts.
        const acceptor = await tx.user.findUnique({
          where: { id: userId! },
          select: MANAGED_CREATOR_SELECT,
        });
        if (isVaManagedCreator(acceptor)) {
          throw new AcceptError(
            409,
            "You're a managed creator: your account can't also be a VA, or you'd lose access to your own dashboard. Have someone else accept this invite.",
          );
        }

        const existingForCreator = await tx.vaAssignment.findUnique({
          where: { creatorUserId: invite.creatorUserId },
          select: { vaUserId: true },
        });
        if (existingForCreator) {
          if (existingForCreator.vaUserId === userId) {
            // SAME VA + an existing assignment while the invite is STILL
            // unconsumed (invite.acceptedAt was null above, else a 410 already
            // fired) — i.e. an admin pre-assigned this VA before the invite was
            // accepted. Create no new assignment, but SELF-HEAL the /va seat if
            // it went missing (a different-role seat cannot be healed — fail
            // closed 409), then CONSUME the invite: without the claim it stays
            // acceptedAt:null — still listed, revocable, and token-valid until
            // expiry despite this successful accept.
            const seat = await attachTeamMemberTx(tx, {
              orgId,
              userId: userId!,
              role: "VA",
            });
            if (seat.status === "role-conflict") {
              throw roleConflictError(seat.existingRole);
            }
            // Atomic acceptedAt claim (guarded acceptedAt:null) — runs AFTER the
            // 409 role-conflict guard (409-before-consume) and inside the same
            // serializable tx, mirroring the primary claim below.
            const claim = await tx.vaInvite.updateMany({
              where: { id: invite.id, acceptedAt: null },
              data: { acceptedAt: new Date() },
            });
            if (claim.count === 0) {
              throw new AcceptError(409, "Invite was already accepted");
            }
            return {
              creatorName: invite.creator.name,
              seatCreated: seat.status === "added",
              orgId,
              orgName,
              orgKind,
              to: userEmail,
            };
          }
          throw new AcceptError(409, "This creator already has a VA assigned");
        }

        // Per-VA cap: honor THIS VA's configurable maxCreators (VaProfile), not
        // the constant. Loaded IN-TX alongside the count so a concurrent accept
        // can't exceed it. A VA accepting their first invite has no profile row
        // yet — resolveVaMaxCreators(null) falls back to the default cap.
        const acceptorProfile = await tx.vaProfile.findUnique({
          where: { vaUserId: userId! },
          select: { maxCreators: true },
        });
        const cap = resolveVaMaxCreators(acceptorProfile);
        const vaCount = await tx.vaAssignment.count({ where: { vaUserId: userId! } });
        if (vaCount >= cap) {
          throw new AcceptError(
            409,
            `A VA can manage at most ${cap} creators`,
          );
        }

        await tx.vaAssignment.create({
          data: { vaUserId: userId!, creatorUserId: invite.creatorUserId },
        });

        // Provision the /va seat IN THE SAME TX: a failure (org FK gone, insert
        // race) rolls back the VaAssignment AND the invite claim below, so the
        // VA is never left assigned-but-seatless with a burned invite. A
        // different-role seat (e.g. MANAGER) can't grant /va — fail closed
        // BEFORE the claim below so the invite stays unconsumed (the thrown
        // AcceptError also rolls back the VaAssignment above).
        const seat = await attachTeamMemberTx(tx, {
          orgId,
          userId: userId!,
          role: "VA",
        });
        if (seat.status === "role-conflict") {
          throw roleConflictError(seat.existingRole);
        }

        const claim = await tx.vaInvite.updateMany({
          where: { id: invite.id, acceptedAt: null },
          data: { acceptedAt: new Date() },
        });
        if (claim.count === 0) {
          throw new AcceptError(409, "Invite was already accepted");
        }

        return {
          creatorName: invite.creator.name,
          seatCreated: seat.status === "added",
          orgId,
          orgName,
          orgKind,
          to: userEmail,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    if (e instanceof AcceptError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    // Retryable contention ONLY (P2002 unique race / P2034 serialization
    // conflict) maps to 409 "try again". Everything else — a real DB outage,
    // a bug — is NOT retryable-by-the-user: log it and 500 per the
    // surrounding routes' conventions instead of telling the VA to retry
    // into an outage. Either way the tx rolled back: nothing was consumed.
    if (isRetryablePrismaError(e)) {
      return NextResponse.json(
        { error: "That assignment changed, please try again" },
        { status: 409 },
      );
    }
    console.error("[va-invite-accept] unexpected failure:", e);
    return NextResponse.json(
      { error: "Something went wrong accepting this invite" },
      { status: 500 },
    );
  }

  // Post-commit best-effort: tell the VA they were added. ONLY when a NEW seat
  // was created (never on an idempotent re-accept where the seat already
  // existed). Never throws — a delivery hiccup must not fail a committed accept.
  if (outcome.seatCreated) {
    await notifyTeamMemberAdded({
      to: outcome.to,
      orgId: outcome.orgId,
      orgName: outcome.orgName,
      orgKind: outcome.orgKind,
    });
  }

  return NextResponse.json({
    success: true,
    redirectTo: "/va",
    creatorName: outcome.creatorName,
  });
}
