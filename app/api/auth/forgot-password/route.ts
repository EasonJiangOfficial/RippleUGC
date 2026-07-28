import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendPasswordResetEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";

// Trim + lowercase BEFORE `.email()`, same as register's write boundary —
// otherwise a mixed-case address (register now stores `foo@bar.com`) misses
// its own row here and gets the generic "if that email exists" 200,
// silently locking the user out of password reset entirely.
const schema = z.object({ email: z.string().trim().toLowerCase().email() });

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(`forgot-password:${getClientIp(req)}`, { maxRequests: 3, windowSec: 60, failClosed: true });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid email" }, { status: 400 });
    }

    const { email } = parsed.data;
    const user = await prisma.user.findUnique({ where: { email } });

    // Always return success to avoid user enumeration
    if (!user || !user.emailVerified) {
      return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
    }

    const resetCode = randomInt(100000, 1000000).toString();
    const resetExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    // Dedicated passwordReset* columns — never touch verificationCode /
    // verificationExpiry. Sharing those with email-verify let a re-register
    // silently invalidate an in-flight reset (and vice-versa), and either
    // flow's code structurally satisfied the other's check (#15).
    await prisma.user.update({
      where: { email },
      data: { passwordResetCode: resetCode, passwordResetExpiry: resetExpiry },
    });

    try {
      await sendPasswordResetEmail(email, resetCode);
    } catch (sendErr) {
      // The whole provider chain failed (sendEmailNow throws only after
      // retry + fallback). STILL return the same generic 200 below — a
      // distinct error here would only ever fire for existing verified
      // accounts, handing out an enumeration oracle during provider
      // outages (Codex). The user can simply request again; the failure
      // is logged for ops.
      console.error(
        "[forgot-password] failed to send reset code:",
        sendErr instanceof Error ? sendErr.message : sendErr,
      );
    }

    return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
  } catch (err) {
    console.error("[forgot-password]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
