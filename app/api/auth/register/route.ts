import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendVerificationEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";
import { TRIAL_DURATION_MS } from "@/lib/stripe";
import { attributeSignup } from "@/lib/referral/attribution";
import { hashIp, readReferralCodeFromRequest } from "@/lib/referral/cookie";
import { grantTrialCredits } from "@/lib/credits/trial-grant";


// Control chars U+0000..U+001F plus DEL (U+007F). Built via RegExp so only ASCII
// escapes live in the source — no literal control byte (mirrors lib/safe-redirect.ts).
// `name` flows into the public /creators/[slug] <title>/meta/body, so a control
// char (newline/ESC/NUL) in it is an injection/log-forgery vector — reject it.
const NAME_CONTROL_CHARS = new RegExp("[\\u0000-\\u001f\\u007f]");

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
  // `name` is later rendered on the PUBLIC creator profile page, so bound it:
  // trim, cap at a sane 80 chars, and reject any control character. Left optional.
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((s) => !NAME_CONTROL_CHARS.test(s), "Name contains invalid characters")
    .optional(),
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
    const { email, password, name, role } = parsed.data;

    // Public registration is creator-only. Brand & community accounts are
    // provisioned by the team (admin panel), never self-created — reject any
    // direct role=BRAND POST (the public form no longer offers the choice).
    if (role === "BRAND") {
      return NextResponse.json(
        { error: "Brand accounts are set up by our team. Contact sales to get started." },
        { status: 403 },
      );
    }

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
      // Public registration is creator-only (brand accounts are admin-provisioned),
      // so brand fields are always cleared — this also resets any stale brand
      // fields from a prior (now-removed) BRAND attempt on the same unverified email.
      brandName: null,
      brandRole: null,
      brandCompanySize: null,
      brandSeats: 1,
    };

    let userId: string;
    if (existing && !existing.emailVerified) {
      // SECURITY: do NOT touch passwordHash/name here. An unverified row
      // proves nothing about who is POSTing this request — anyone who knows
      // (or guesses) an unverified address could otherwise overwrite its
      // credentials and hijack the account before the real owner ever
      // verifies it. The only thing this branch is allowed to do is
      // re-issue a fresh verification code to the SAME (already-looked-up)
      // address — a mistyped password is fixed via forgot-password instead,
      // which requires proving control of the inbox. role/plan/trial/brand
      // fields are still reset (registrationDefaults) since those aren't
      // credentials and the account is unusable until verified anyway.
      const updated = await prisma.user.update({
        where: { email },
        data: {
          verificationCode,
          verificationExpiry,
          ...registrationDefaults,
        },
      });
      userId = updated.id;
    } else {
      const created = await prisma.user.create({
        data: {
          email,
          passwordHash,
          name,
          verificationCode,
          verificationExpiry,
          ...registrationDefaults,
        },
      });
      userId = created.id;
    }

    // FUND THE TRIAL. `registrationDefaults` above hands out MAX + a 7-day
    // trial; MAX is credit-metered, so without credits the creator's very first
    // post is refused INSUFFICIENT_CREDITS and the "5 free videos" trial is a
    // paywall. Grants exactly 5 posts + 5 edits' worth (lib/credits/trial-grant.ts).
    //
    // Idempotent on the USER ID, which is what makes it safe on the re-register
    // branch above (a repeat POST over an unverified row is a supported flow) and
    // on any retry — credits roll over, so a double grant would never wash out.
    //
    // Best-effort, exactly like the referral + verification-email steps below: the
    // User row is already committed, and failing the whole signup over a credit
    // grant would cost the account. The nightly cycle driver re-grants this
    // creator's allotment on its next tick regardless.
    try {
      await grantTrialCredits(userId);
    } catch (grantErr) {
      console.error("[register] trial credit grant failed:", grantErr);
    }

    const refCode = readReferralCodeFromRequest(req);
    if (refCode) {
      try {
        await attributeSignup(userId, refCode, hashIp(getClientIp(req)));
      } catch (referralErr) {
        console.error("[register] referral attribution failed:", referralErr);
      }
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
