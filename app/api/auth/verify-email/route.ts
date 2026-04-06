import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import crypto from "crypto";

const verifySchema = z.object({
  email: z.string().email(),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = verifySchema.safeParse(body);

    const rlEmail = parsed.success ? parsed.data.email : undefined;
    const rlKey = `verify-email:${rlEmail || getClientIp(req)}`;
    const rl = await checkRateLimit(rlKey, { maxRequests: 5, windowSec: 60, failClosed: true });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
        { status: 429 }
      );
    }

    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    const { email, code } = parsed.data;

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.verificationCode || !user.verificationExpiry) {
      return NextResponse.json({ error: "No pending verification" }, { status: 400 });
    }

    if (new Date() > user.verificationExpiry) {
      return NextResponse.json({ error: "Code expired. Please sign up again." }, { status: 400 });
    }

    const storedCode = user.verificationCode || "";
    const submittedCode = code || "";
    if (storedCode.length !== submittedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(storedCode), Buffer.from(submittedCode))) {
      return NextResponse.json({ error: "Incorrect code" }, { status: 400 });
    }

    await prisma.user.update({
      where: { email },
      data: { emailVerified: true, verificationCode: null, verificationExpiry: null },
    });

    return NextResponse.json({ message: "Email verified" }, { status: 200 });
  } catch (err) {
    console.error("[verify-email]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
