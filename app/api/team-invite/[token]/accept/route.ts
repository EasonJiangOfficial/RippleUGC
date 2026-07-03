/**
 * POST /api/team-invite/[token]/accept — PUBLIC. Consume a shareable
 * staff-invite link: the caller becomes a member of the org with the role
 * ENCODED IN THE TOKEN (never from the client body).
 *
 * Two paths:
 *   - LOGGED IN  → the session user is the joiner (any body creds ignored).
 *                  If they are the org OWNER → 400.
 *   - LOGGED OUT → require {name, email, password}. If the email already has
 *                  an account, return a non-enumerating "log in and reopen"
 *                  response (never confirm/deny existence). Otherwise
 *                  auto-provision a COACHING account (emailVerified:true, no
 *                  trial/plan, bcrypt-hashed CHOSEN password) — the exact
 *                  account shape lib/team/provision.ts creates, minus the
 *                  emailed random password.
 *
 * The token is re-validated (revoked/expired/maxUses) INSIDE the transaction,
 * and useCount is incremented under a `useCount < maxUses` guard so a reusable
 * link can never be spent past its cap under concurrency. MONEY-FREE: the flow
 * only grants a BrandTeamMember staff seat.
 */
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { teamInviteState } from "@/lib/team/invite-link";

/** Same bcrypt cost as register + provision.ts — keep in lockstep. */
const BCRYPT_COST = 12;

const credsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().trim().min(1).max(100).optional(),
});

/** Where a freshly-joined member should land, by their granted role. */
function redirectForRole(role: string, orgType: string): string {
  if (role === "EDITOR") return "/editor";
  if (role === "VA") return "/va";
  return orgType === COMMUNITY_ORG_TYPE
    ? "/community/dashboard"
    : "/brand/dashboard";
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
) {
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

      // ── Resolve the joiner ────────────────────────────────────────────
      let joinerId: string;
      let createdAccount = false;

      if (loggedInUserId) {
        if (loggedInUserId === invite.brandId) {
          return { kind: "already-owner" as const };
        }
        joinerId = loggedInUserId;
      } else {
        const email = creds!.email;
        const existing = await tx.user.findUnique({
          where: { email },
          select: { id: true },
        });
        if (existing) {
          // Non-enumerating: never confirm/deny; steer them to log in and
          // reopen the link (their existing session then joins with no creds).
          return { kind: "needs-login" as const, email };
        }
        const passwordHash = await bcrypt.hash(creds!.password, BCRYPT_COST);
        const displayName = creds!.name || email.split("@")[0] || email;
        const created = await tx.user.create({
          data: {
            email,
            name: displayName,
            passwordHash,
            // Credentials chosen by the invitee themselves — receiving the
            // link + setting a password IS the verification.
            emailVerified: true,
            onboardingCompleted: true,
            isCoachingAccount: true,
            // Deliberately NO plan/trial fields: FREE default, null trial —
            // the trial gate never fires, no plan tier consumed.
          },
          select: { id: true },
        });
        joinerId = created.id;
        createdAccount = true;
      }

      // ── Attach membership (idempotent; never downgrade an existing role) ─
      const existingMember = await tx.brandTeamMember.findUnique({
        where: {
          brandId_userId: { brandId: invite.brandId, userId: joinerId },
        },
        select: { id: true },
      });

      if (!existingMember) {
        await tx.brandTeamMember.create({
          data: {
            brandId: invite.brandId,
            userId: joinerId,
            role: invite.role,
          },
        });

        // Consume ONE use, guarded so we can't exceed maxUses under
        // concurrency. count===0 means another joiner just took the last
        // slot → roll the whole transaction back (account + membership).
        if (invite.maxUses != null) {
          const claim = await tx.teamInvite.updateMany({
            where: {
              id: invite.id,
              revokedAt: null,
              useCount: { lt: invite.maxUses },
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
          await tx.teamInvite.update({
            where: { id: invite.id },
            data: { useCount: { increment: 1 } },
          });
        }
      }
      // else: already a member — idempotent success, no use consumed, role
      // left untouched (no silent downgrade).

      return {
        kind: "joined" as const,
        redirectTo,
        createdAccount,
        role: invite.role,
      };
    });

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
      case "needs-login":
        // 200 (not 409): uniform, non-enumerating. The page shows a "please
        // log in and reopen this link" state either way.
        return NextResponse.json({
          needsLogin: true,
          email: result.email,
          message:
            "Please log in with this email, then reopen this link to join the team.",
        });
      case "joined":
        return NextResponse.json({
          success: true,
          createdAccount: result.createdAccount,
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
