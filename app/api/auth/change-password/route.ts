/**
 * POST /api/auth/change-password — in-app password change for a signed-in user.
 *
 * Coaching/managed accounts get emailed a random password and previously had
 * to round-trip through forgot-password to pick their own. This gives them a
 * direct path from Settings: current password + new password.
 *
 *  - Session-gated (requireSession) — the email/identity comes from the JWT,
 *    never the body.
 *  - The CURRENT password is verified with the exact same bcrypt.compare the
 *    login path uses (lib/auth/credentials.ts), and the new one is hashed at
 *    the same cost register uses (bcrypt, cost 12) — no parallel crypto.
 *  - Re-authenticating with the current password is what makes this safe on a
 *    hijacked/unattended session — but it also makes the endpoint an online
 *    password oracle for that session's account, so it gets the SAME budget
 *    as the login limiter (10 / 15 min, fail-closed), keyed per user.
 *  - Google-only accounts (passwordHash null — login treats them as
 *    password-less and rejects credentials) get a clear, non-secret message
 *    instead: the user is authenticated, so naming their own sign-in method
 *    leaks nothing.
 *  - Passwords are never logged and never echoed back in any response.
 */
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { checkRateLimit } from "@/lib/rate-limit";
import { logMcpAuth } from "@/lib/mcp/redact";

const schema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  // Same policy as register's password rule — the two must not drift, or a
  // password acceptable at sign-up becomes rejectable here (and vice versa).
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
});

export async function POST(req: NextRequest) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    // GUARDRAIL: changing the password is blocked while an admin is logged in
    // as this account (admin act-as) — see lib/admin/impersonation.ts.
    const guarded = await guardAdminImpersonation();
    if (guarded) return guarded;

    const rl = await checkRateLimit(`change-password:${userId}`, {
      maxRequests: 10,
      windowSec: 900,
      failClosed: true,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const { currentPassword, newPassword } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!user) {
      // Session points at a deleted account — treat as unauthenticated.
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!user.passwordHash) {
      return NextResponse.json(
        { error: "Your account uses Google sign-in, so there's no password to change." },
        { status: 400 }
      );
    }

    const valid = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!valid) {
      return NextResponse.json(
        { error: "Current password is incorrect" },
        { status: 403 }
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash } });
      await tx.mcpGrant.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: "password_change" },
      });
      await tx.mcpToken.deleteMany({ where: { grant: { userId } } });
    });
    logMcpAuth("password_change", { userId });

    return NextResponse.json({ message: "Password updated" }, { status: 200 });
  } catch (err) {
    // `err` is a runtime failure (JSON parse, DB, bcrypt) — never the password.
    console.error("[change-password]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
