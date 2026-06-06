import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendVerificationEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

const registerSchema = z.object({
  // Canonicalize the email at the validation boundary: trim + lowercase BEFORE
  // `.email()` so a padded/mixed-case address (`  Foo@Bar.COM `) is normalised
  // to `foo@bar.com` rather than rejected for the stray whitespace, and so the
  // unique-constraint/lookup key is always the canonical form. The column is
  // plain `String @unique` (case-sensitive, not citext), so without this
  // `Foo@x.com` and `foo@x.com` would create two distinct User rows and split
  // the login/suppression/entitlement lookups. Zod applies `.trim()` /
  // `.toLowerCase()` transforms before the `.email()` check.
  email: z.string().trim().toLowerCase().email(),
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

    // `email` is already trim+lowercased by the schema transform above, so it
    // is the canonical form for the lookup, the create/update write and the
    // verification-email send below. This keeps register's write boundary
    // aligned with the lowercased suppression/login/entitlement lookups
    // elsewhere (see lib/email/outbox.ts normaliseEmail and the
    // email-suppression post-mortem) and prevents case-variant duplicate rows.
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

    // Role/plan/trial + brand fields that define a fresh (re-)registration.
    // Shared between the create and unverified-update branches so that
    // re-registering over an UNVERIFIED account fully re-applies the chosen
    // role/plan instead of leaving the original ones stale. Previously the
    // update branch only rewrote passwordHash/name/verificationCode, so e.g.
    // re-registering CREATOR over an unverified BRAND left role=BRAND and a
    // stale trial — a deterministic desync independent of any attacker.
    // (The account is still unverified, so no verified user is affected; the
    // verification code is only emailed to the real address owner.)
    const registrationDefaults = {
      role,
      plan: "MAX" as const,
      trialEndsAt: new Date(Date.now() + TRIAL_DURATION_MS),
      // Always (re)set brand fields so switching role away from BRAND clears
      // them and switching to BRAND populates them consistently.
      brandName: role === "BRAND" ? brandName || name : null,
      brandRole: role === "BRAND" ? (brandRole ?? null) : null,
      brandCompanySize: role === "BRAND" ? (brandCompanySize ?? null) : null,
      // brandSeats is a non-nullable Int (@default(1)); reset to the default
      // for non-BRAND so re-registration as CREATOR doesn't keep a stale seat
      // count from a prior BRAND attempt.
      brandSeats: role === "BRAND" ? (brandSeats ?? 1) : 1,
    };

    if (existing && !existing.emailVerified) {
      await prisma.user.update({
        where: { email },
        data: {
          passwordHash,
          name,
          verificationCode,
          verificationExpiry,
          ...registrationDefaults,
        },
      });
    } else {
      await prisma.user.create({
        data: {
          email,
          passwordHash,
          name,
          verificationCode,
          verificationExpiry,
          ...registrationDefaults,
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
