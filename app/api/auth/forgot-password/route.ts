import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendPasswordResetEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";

const schema = z.object({ email: z.string().email() });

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

    await prisma.user.update({
      where: { email },
      data: { verificationCode: resetCode, verificationExpiry: resetExpiry },
    });

    try {
      await sendPasswordResetEmail(email, resetCode);
    } catch (sendErr) {
      // The whole provider chain failed (sendEmailNow throws only after
      // retry + fallback). Tell the user to retry rather than pretending a
      // code is coming. Generic wording; only reachable during a provider
      // outage/rate-limit, so it isn't a practical enumeration oracle (an
      // attacker can't trigger provider failures on demand).
      console.error(
        "[forgot-password] failed to send reset code:",
        sendErr instanceof Error ? sendErr.message : sendErr,
      );
      return NextResponse.json(
        { error: "Could not send the code right now. Please try again." },
        { status: 502 },
      );
    }

    return NextResponse.json({ message: "If that email exists, a code was sent" }, { status: 200 });
  } catch (err) {
    console.error("[forgot-password]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
