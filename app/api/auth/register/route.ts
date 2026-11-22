import { newCreatorTrialOfferData } from "@/lib/plan/creator-trial-offer-date";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { sendVerificationEmail } from "@/lib/notifications";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import { randomInt } from "crypto";
import { attributeSignup } from "@/lib/referral/attribution";
import { hashIp, readReferralCodeFromRequest } from "@/lib/referral/cookie";
import { SOLD_TIERS } from "@/lib/pricing-display";
import { isShutDown, shutdownResponse } from "@/lib/shutdown";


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
  // The tier the visitor clicked on a pricing card ("Choose Lite"). It is an
  // INTENT, not an entitlement: it is validated against the real sold-tier list
  // and echoed back so the client can route to that tier's checkout, and it is
  // deliberately NOT written to `user.plan` (see registrationDefaults below).
  // Anything else — an unknown tier, "FREE", a path — is coerced to null rather
  // than 400ing, because a junk `?plan=` on a landing link must not block a
  // signup. Lower-cased first so the landing card keys ("lite") and the
  // checkout ids ("LITE") both resolve.
  plan: z
    .string()
    .trim()
    .toLowerCase()
    .transform((s) =>
      (SOLD_TIERS as readonly string[]).includes(s) ? s : null,
    )
    .nullish()
    .default(null),
  // Brand-specific fields (only required when role === "BRAND")
  brandName: z.string().min(1).optional(),
  brandRole: z.string().min(1).optional(),
  brandCompanySize: z.string().optional(),
  brandSeats: z.number().int().min(1).optional(),
});

export async function POST(req: NextRequest) {
  // Shutdown mode (lib/shutdown.ts): no new accounts.
  if (await isShutDown()) return shutdownResponse();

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
      // `error` MUST be a string. The register page does `new Error(data.error)`
      // and renders `err.message`, so handing back the raw `fieldErrors` OBJECT
      // printed the literal "[object Object]" at the first form in the product,
      // for the most ordinary mistake there is (a password under 8 chars).
      // The structured map still ships, under its own key, for callers that
      // want per-field highlighting.
      const fieldErrors = parsed.error.flatten().fieldErrors;
      const message =
        Object.values(fieldErrors)
          .flat()
          .find((m): m is string => typeof m === "string" && m.length > 0) ??
        "Please check the details you entered and try again.";
      return NextResponse.json({ error: message, fieldErrors }, { status: 400 });
    }

    // `email` is already trim+lowercased by the schema transform above, so it
    // is the canonical form for the lookup, the create/update write and the
    // verification-email send below. This keeps register's write boundary
    // aligned with the lowercased suppression/login/entitlement lookups
    // elsewhere (see lib/email/outbox.ts normaliseEmail and the
    // email-suppression post-mortem) and prevents case-variant duplicate rows.
    const { email, password, name, role, plan: selectedTier } = parsed.data;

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

    // Signup enrolls the offer only. The explicit Decide claim starts the
    // MAX clock and funds credits atomically; selectedTier is only a destination.
    const registrationDefaults = {
      role,
      plan: "FREE" as const,
      trialEndsAt: null,
      // Public registration is creator-only (brand accounts are admin-provisioned),
      // so new creator rows have no brand organization fields.
      brandName: null,
      brandRole: null,
      brandCompanySize: null,
      brandSeats: 1,
    };

    let userId: string;
    if (existing && !existing.emailVerified) {
      // An unverified address proves no ownership. Retry only sends a new
      // verification code; preserve credentials and any existing entitlements.
      const updated = await prisma.user.update({
        where: { email },
        data: {
          verificationCode,
          verificationExpiry,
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
          ...newCreatorTrialOfferData(),
        },
      });
      userId = created.id;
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

    // `plan` is the SERVER-VALIDATED tier (or null). The client routes off this
    // value, never off its own copy of the query param.
    return NextResponse.json(
      { message: "Verification code sent", plan: selectedTier ?? null },
      { status: 200 },
    );
  } catch (err) {
    console.error("[register]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
