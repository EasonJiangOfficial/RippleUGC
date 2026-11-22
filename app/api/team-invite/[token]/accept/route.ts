/**
 * POST /api/team-invite/[token]/accept — PUBLIC. Consume a shareable
 * staff-invite link: the caller becomes a member of the org with the role
 * ENCODED IN THE TOKEN (never from the client body).
 *
 * Two paths:
 *   - LOGGED IN  → the session user is the joiner (any body creds ignored).
 *                  If they are the org OWNER → 400. The membership attaches and
 *                  ONE invite use is consumed here, under a guarded increment.
 *   - LOGGED OUT → require {name, email, password}. This path NEVER attaches
 *                  membership and NEVER consumes a use — it only PROVISIONS an
 *                  account so the person can sign in and then join. Crucially it
 *                  is NON-ENUMERATING: whether the email is brand-new or already
 *                  registered, the response is byte-for-byte identical
 *                  (`{ pendingVerification: true, email, message }`). A holder of
 *                  a valid link therefore cannot probe which emails have accounts.
 *
 * WHY the logged-out path does not join directly (security posture):
 *   1. Non-enumeration (Codex HIGH): if a new email got a "joined" response and
 *      an existing email got a "log in" response, the shapes would differ and
 *      leak account existence. Returning the SAME pending-verification outcome
 *      for both closes the oracle.
 *   2. Unproven ownership (Codex HIGH): the typed email is unproven, so a new
 *      account is created with `emailVerified: false` + a verification code is
 *      emailed — EXACTLY the posture of /api/auth/register (which also creates
 *      unverified accounts and mails a 6-digit code). We never mint a
 *      verified-email account for an address the registrant may not own, and we
 *      never silently attach an existing account to the org.
 *   The actual join happens on the LOGGED-IN path once the person has verified
 *   their email and signed in (the accept page walks them through verify → sign
 *   in → join without leaving the page). This also means a use is only ever
 *   spent by a real authenticated join, not by probing arbitrary emails.
 *
 * The token is re-validated (revoked/expired/maxUses) INSIDE the transaction,
 * and on the logged-in join useCount is incremented under a `useCount < maxUses`
 * guard so a reusable link can never be spent past its cap under concurrency.
 * MONEY-FREE: the flow only grants a BrandTeamMember staff seat.
 */
import { NextRequest, NextResponse, after } from "next/server";
import bcrypt from "bcryptjs";
import { randomInt } from "crypto";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isShutDown, shutdownResponse } from "@/lib/shutdown";
import { sendVerificationEmail } from "@/lib/notifications";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { teamInviteState } from "@/lib/team/invite-link";
import {
  findCrossOrgConfinedSeatTx,
  isConfinedStaffRole,
  preserveCreatorAccess,
} from "@/lib/team/seat-conflict";

/** Same bcrypt cost as register + provision.ts — keep in lockstep. */
const BCRYPT_COST = 12;

/** Verification-code lifetime — mirrors /api/auth/register (15 minutes). */
const VERIFICATION_TTL_MS = 15 * 60 * 1000;

/**
 * One uniform, non-enumerating message for the logged-out path. It must read
 * sensibly whether the account was just created (needs email verification) OR
 * already existed (just needs to sign in), because the caller must not be able
 * to tell which case they hit.
 */
const PENDING_VERIFICATION_MESSAGE =
  "Almost there. If this is a new account, check your email for a 6-digit code " +
  "to verify it, then finish joining. If you already have an account, just sign in.";

const credsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().trim().min(1).max(100).optional(),
});

/** Where a freshly-joined member should land, by their granted role. */
function redirectForRole(role: string, orgType: string): string {
  if (role === "EDITOR" || role === "HEAD_EDITOR") return "/editor";
  if (role === "VA") return "/va";
  return orgType === COMMUNITY_ORG_TYPE
    ? "/community/dashboard"
    : "/brand/dashboard";
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
  // Shutdown mode (lib/shutdown.ts): accepting an invite creates or joins an
  // account, so it is refused like signup.
  if (await isShutDown()) return shutdownResponse();
  const { token } = await ctx.params;
  if (!token || token.length < 8) {
    return NextResponse.json({ error: "Invite not found" }, { status: 404 });
  }

  const session = await getServerSession(authOptions);
  const sessionUser = session?.user as
    | { id?: string; email?: string }
    | undefined;
  const loggedInUserId = sessionUser?.id ?? null;

  // Parse creds only for the logged-out path.
  let creds: z.infer<typeof credsSchema> | null = null;
  if (!loggedInUserId) {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const parsed = credsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid input" },
        { status: 400 },
      );
    }
    creds = parsed.data;
  }

  // Pre-compute the (potential) password hash + verification code OUTSIDE the
  // transaction for the logged-out path. Two reasons:
  //   - bcrypt is ~expensive; doing it while holding an open DB transaction
  //     would pin a connection for the whole hash.
  //   - We hash unconditionally (before we know if the email exists), so the
  //     brand-new and already-registered branches do the SAME up-front work —
  //     this keeps the response-time profile from becoming a coarse
  //     existence oracle on top of the identical response body.
  let preHash: string | null = null;
  let preVerificationCode: string | null = null;
  if (!loggedInUserId && creds) {
    preHash = await bcrypt.hash(creds.password, BCRYPT_COST);
    preVerificationCode = randomInt(100000, 1000000).toString();
  }

  try {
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
          brand: { select: { orgType: true } },
        },
      });

      if (!invite) {
        return { kind: "not-found" as const };
      }

      const state = teamInviteState(invite);
      if (state !== "valid") {
        return { kind: "invalid" as const, state };
      }

      const orgType = invite.brand.orgType ?? "BRAND";
      const redirectTo = redirectForRole(invite.role, orgType);

      // ── LOGGED-OUT: provision only, never join, never leak existence ─────
      if (!loggedInUserId) {
        const email = creds!.email;
        const existing = await tx.user.findUnique({
          where: { email },
          select: { id: true },
        });

        // Only a BRAND-NEW email results in an account being created. An
        // existing email is a deliberate no-op: we neither reveal it, nor
        // touch its record, nor attach it to the org (silently attaching a
        // stranger's account to the inviter's org would be an account-takeover
        // vector). Either way the RESPONSE below is identical.
        let verificationCodeToSend: string | null = null;
        if (!existing) {
          const displayName = creds!.name || email.split("@")[0] || email;
          await tx.user.create({
            data: {
              email,
              name: displayName,
              passwordHash: preHash!,
              // Ownership of this address is UNPROVEN (anyone with the link can
              // type any email), so we do NOT assert a verified email. This
              // mirrors /api/auth/register, which likewise creates the account
              // unverified and emails a code the real owner must enter. The
              // credentials login gate (verifyCredentials) blocks sign-in until
              // the code is entered, so an unowned address cannot be used.
              emailVerified: false,
              verificationCode: preVerificationCode!,
              verificationExpiry: new Date(Date.now() + VERIFICATION_TTL_MS),
              onboardingCompleted: true,
              isCoachingAccount: true,
              // Deliberately NO plan/trial fields: FREE default, null trial —
              // the trial gate never fires, no plan tier consumed.
            },
          });
          verificationCodeToSend = preVerificationCode!;
        }

        return {
          kind: "pending-verification" as const,
          email,
          verificationCodeToSend,
        };
      }

      // ── LOGGED-IN: the session user joins; ONE use consumed under guard ──
      if (loggedInUserId === invite.brandId) {
        return { kind: "already-owner" as const };
      }
      const joinerId = loggedInUserId;

      const existingMember = await tx.brandTeamMember.findUnique({
        where: {
          brandId_userId: { brandId: invite.brandId, userId: joinerId },
        },
        select: { id: true, role: true },
      });

      // Already on this team: idempotent success reporting the seat they
      // ALREADY hold (an owner/manager opening an editor link must not be sent
      // to /editor). No use consumed, role untouched (no silent downgrade).
      if (existingMember) {
        return {
          kind: "already-member" as const,
          role: existingMember.role,
          redirectTo: redirectForRole(existingMember.role, orgType),
        };
      }

      {
        // Cross-org confined-workspace guard — the SAME predicate POST
        // /api/brand/team runs (lib/team/seat-conflict.ts), which this door
        // simply never called. Without it a link hands an existing editor a VA
        // seat that middleware makes unreachable forever, and the roster shows
        // an active VA who can never open the workspace. Refused BEFORE the
        // create and BEFORE the use-count claim, so a blocked join costs the
        // link nothing.
        if (isConfinedStaffRole(invite.role)) {
          const conflictingRole = await findCrossOrgConfinedSeatTx(
            tx,
            invite.brandId,
            joinerId,
            invite.role,
          );
          if (conflictingRole) {
            return { kind: "cross-org-staff" as const };
          }
        }

        await tx.brandTeamMember.create({
          data: {
            brandId: invite.brandId,
            userId: joinerId,
            role: invite.role,
          },
        });

        // A confined seat would otherwise lock an existing CREATOR out of their
        // own account (dashboard/posts/campaigns/finances/billing/settings) via
        // the middleware confinement. Same moment, same reason as the invite
        // door — see preserveCreatorAccess. Inside THIS transaction, so it rolls
        // back with the seat if the use-count claim below loses its race.
        await preserveCreatorAccess(tx, joinerId, invite.role);

        // Consume ONE use, guarded so we can't exceed maxUses under
        // concurrency AND so a revoke landing between the validity check above
        // and this write still wins. The WHERE re-asserts EVERY validity
        // condition; count===0 means the token is no longer spendable → roll
        // the whole transaction back (membership included).
        if (invite.maxUses != null) {
          const claim = await tx.teamInvite.updateMany({
            where: {
              id: invite.id,
              revokedAt: null,
              useCount: { lt: invite.maxUses },
              // Re-assert expiry too (the unlimited branch already does) — an
              // expiry landing between the validity check and this write must
              // NOT let a capped-link join slip through.
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            data: { useCount: { increment: 1 } },
          });
          if (claim.count === 0) {
            throw new InviteExhaustedError();
          }
          // Auto-revoke once the cap is reached.
          if (invite.useCount + 1 >= invite.maxUses) {
            await tx.teamInvite.update({
              where: { id: invite.id },
              data: { revokedAt: new Date() },
            });
          }
        } else {
          // Unlimited link: still re-assert revoked/expiry atomically so a
          // concurrent revoke between the check and the write can't slip a
          // join through. count===0 → token was revoked/expired concurrently.
          const claim = await tx.teamInvite.updateMany({
            where: {
              id: invite.id,
              revokedAt: null,
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            data: { useCount: { increment: 1 } },
          });
          if (claim.count === 0) {
            throw new InviteExhaustedError();
          }
        }
      }
      return {
        kind: "joined" as const,
        redirectTo,
        role: invite.role,
      };
    });

    // Send the verification email AFTER the response is sent (Next `after`), so
    // the response latency is IDENTICAL whether the email was brand-new (a code
    // to send) or already-registered (nothing to send). Awaiting a live
    // Resend/SES call in-band ONLY on the new-account path would otherwise open
    // a ~hundreds-of-ms timing oracle (Codex). `after` still guarantees the send
    // runs post-response; failures are non-fatal (the code can be re-sent via
    // the normal resend-verification flow) and never surface to the caller.
    if (result.kind === "pending-verification" && result.verificationCodeToSend) {
      const emailToVerify = result.email;
      const codeToSend = result.verificationCodeToSend;
      after(async () => {
        try {
          await sendVerificationEmail(emailToVerify, codeToSend);
        } catch (emailErr) {
          console.error("[team-invite/accept] verification email failed", emailErr);
        }
      });
    }

    switch (result.kind) {
      case "not-found":
        return NextResponse.json(
          { error: "Invite not found" },
          { status: 404 },
        );
      case "invalid":
        return NextResponse.json(
          {
            error: "This invite link is no longer valid.",
            reason: result.state,
          },
          { status: 410 },
        );
      case "already-owner":
        return NextResponse.json(
          { error: "You already own this organization." },
          { status: 400 },
        );
      case "cross-org-staff":
        // 409, matching POST /api/brand/team's answer to the identical grant.
        // Names the constraint without naming the other org.
        return NextResponse.json(
          {
            error:
              "Your account already staffs another Ripple team and can hold only one VA or editor workspace. Ask an admin to resolve your seats first.",
            reason: "cross-org-staff",
          },
          { status: 409 },
        );
      case "pending-verification":
        // 200, UNIFORM for both brand-new and already-registered emails: the
        // caller cannot tell which case occurred (non-enumerating). The page
        // shows a "enter your code / or sign in" step from here.
        return NextResponse.json({
          pendingVerification: true,
          email: result.email,
          message: PENDING_VERIFICATION_MESSAGE,
        });
      case "already-member":
        return NextResponse.json({
          success: true,
          alreadyMember: true,
          role: result.role,
          redirectTo: result.redirectTo,
        });
      case "joined":
        return NextResponse.json({
          success: true,
          role: result.role,
          redirectTo: result.redirectTo,
        });
    }
  } catch (err) {
    if (err instanceof InviteExhaustedError) {
      return NextResponse.json(
        { error: "This invite link is no longer valid.", reason: "exhausted" },
        { status: 410 },
      );
    }
    // Two accepts for the same user at once (a double click, two tabs): the
    // loser hits the brandId_userId unique key. Its transaction rolled back,
    // so no use was consumed; the person is on the team.
    if ((err as { code?: string } | null)?.code === "P2002") {
      return NextResponse.json(
        { error: "You're already on this team. Refresh the page.", reason: "already-member" },
        { status: 409 },
      );
    }
    console.error("[team-invite/accept]", err);
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 },
    );
  }
}

/** Sentinel: lost the maxUses race — rolls back the transaction. */
class InviteExhaustedError extends Error {
  constructor() {
    super("Invite exhausted");
    this.name = "InviteExhaustedError";
  }
}
