import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendVerificationEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  name: z.string().min(1).optional(),
  role: z.enum(["CREATOR", "BRAND"]).optional().default("CREATOR"),
  // Brand-specific fields (only required when role === "BRAND")
  brandName: z.string().min(1).optional(),
  brandRole: z.string().min(1).optional(),
  brandCompanySize: z.string().optional(),
  brandSeats: z.number().int().min(1).optional(),
});

export async function POST(req: NextRequest) {
  const rl = await checkRateLimit(`register:${getClientIp(req)}`, { maxRequests: 5, windowSec: 60, failClosed: true });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: `Too many requests. Try again in ${rl.retryAfterSec} seconds.` },
      { status: 429 }
    );
  }

  try {
    const body = await req.json();
    const parsed = registerSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { email, password, name, role, brandName, brandRole, brandCompanySize, brandSeats } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing && existing.emailVerified) {
      return NextResponse.json(
        { error: "Email already registered" },
        { status: 409 }
      );
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const verificationCode = randomInt(100000, 1000000).toString();
    const verificationExpiry = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    if (existing && !existing.emailVerified) {
      // Re-registration before verifying: keep role + brand fields in sync with
      // the latest submission so the client redirect (creator vs brand) matches.
      await prisma.user.update({
        where: { email },
        data: {
          passwordHash,
          name,
          role,
          verificationCode,
          verificationExpiry,
          ...(role === "BRAND"
            ? {
                brandName: brandName || name,
                brandRole: brandRole,
                brandCompanySize: brandCompanySize,
                brandSeats: brandSeats ?? 1,
              }
            : {}),
        },
      });
    } else {
      await prisma.user.create({
        data: {
          email,
          passwordHash,
          name,
          role,
          verificationCode,
          verificationExpiry,
          plan: "MAX",
          trialEndsAt: new Date(Date.now() + TRIAL_DURATION_MS),
          ...(role === "BRAND" ? {
            brandName: brandName || name,
            brandRole: brandRole,
            brandCompanySize: brandCompanySize,
            brandSeats: brandSeats ?? 1,
          } : {}),
        },
      });
    }

    try {
      await sendVerificationEmail(email, verificationCode);
    } catch (emailErr) {
      console.error("[register] Failed to send verification email:", emailErr);
    }

    return NextResponse.json({ message: "Verification code sent" }, { status: 200 });
  } catch (err) {
    console.error("[register]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
