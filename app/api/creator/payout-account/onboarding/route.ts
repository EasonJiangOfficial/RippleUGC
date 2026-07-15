import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
// Merge (go-live × cross-border): the enable gate is now the DB-backed admin toggle
// `getStripeConnectEnabled` (this branch), replacing the static STRIPE_CONNECT_ENABLED
// feature flag; #835's zod body schema + country allowlist are retained below.
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isCreatorCapable } from "@/lib/creator/capability";
import {
  createAccountLink,
  createExpressAccount,
} from "@/lib/stripe/connect";
import { connectedPayoutAccountDataFromStripe } from "@/lib/stripe/connect-account";
import {
  DEFAULT_PAYOUT_COUNTRY,
  isSupportedPayoutCountry,
  SUPPORTED_PAYOUT_COUNTRIES,
  type SupportedPayoutCountry,
} from "@/lib/stripe/supported-countries";

// Optional `country` in the POST body. Absent = historical behavior (US). The
// value is normalized (trim + uppercase) before the allowlist check so lenient
// client casing ("ca") still maps to a valid ISO code.
const onboardingBodySchema = z
  .object({
    country: z.string().trim().min(1).max(2).optional(),
  })
  .strict();

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

function onboardingUrls(req: NextRequest) {
  const refreshUrl = new URL("/settings", req.nextUrl.origin);
  refreshUrl.searchParams.set("stripe_connect", "refresh");

  const returnUrl = new URL("/settings", req.nextUrl.origin);
  returnUrl.searchParams.set("stripe_connect", "return");

  return {
    refreshUrl: refreshUrl.toString(),
    returnUrl: returnUrl.toString(),
  };
}

export async function POST(req: NextRequest) {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { userId, error } = await requireSession();
  if (error) return error;

  // Creating a payout account is an IRREVERSIBLE Stripe mutation whose chosen
  // country is immutable — block admin act-as, exactly like billing/deletion/
  // referral-withdraw. An admin acting as creator B must not create B's account.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). The Express
  // account is created + linked to the SESSION user's OWN connectedPayoutAccount
  // (where: { userId }), so a dual-account creator only onboards THEIR OWN creator
  // payout identity. A dedicated VA / non-enabled BRAND stays 403.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      email: true,
      role: true,
      isCreatorEnabled: true,
      payoutAccountCountryIntent: true,
    },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!isCreatorCapable(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Validate the requested payout country at the API boundary BEFORE any Stripe
  // call. Absent = no change (defaults to US on create). An unsupported code is a
  // 400 and never reaches Stripe.
  //
  // F1: ONLY a genuinely EMPTY body maps to {} (the US-default back-compat path).
  // A non-empty body that is malformed JSON or a non-object (incl. top-level
  // `null`) is a 400 — a truncated `{"country":"CA"` must NOT silently create a
  // US account that then locks the creator out of CA.
  const rawText = await req.text();
  let requestBody: unknown = {};
  if (rawText.trim() !== "") {
    try {
      requestBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Invalid request body" },
        { status: 400 },
      );
    }
  }
  const parsed = onboardingBodySchema.safeParse(requestBody);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const normalizedCountry = parsed.data.country?.toUpperCase();
  let requestedCountry: SupportedPayoutCountry | undefined;
  if (normalizedCountry !== undefined) {
    if (!isSupportedPayoutCountry(normalizedCountry)) {
      return NextResponse.json(
        {
          error: `Unsupported payout country. Choose one of: ${Object.keys(
            SUPPORTED_PAYOUT_COUNTRIES,
          ).join(", ")}.`,
        },
        { status: 400 },
      );
    }
    requestedCountry = normalizedCountry;
  }

  const existing = await prisma.connectedPayoutAccount.findUnique({
    where: { userId: userId! },
    select: { stripeAccountId: true, country: true },
  });

  // The persisted creation-intent (F4), ignored if it somehow holds an invalid
  // value (defensive — we only ever write validated codes).
  const intentCountry = isSupportedPayoutCountry(user.payoutAccountCountryIntent)
    ? user.payoutAccountCountryIntent
    : undefined;

  // Country is IMMUTABLE. The lock is the CREATED account's country if one
  // exists, else the persisted creation-intent — so a different-country retry is
  // rejected even when a prior DB-write failure left NO account row (F4). Stripe
  // can't change an account's country; account re-creation is out of scope.
  const lockedCountry = existing?.country ?? intentCountry ?? null;
  if (
    requestedCountry !== undefined &&
    lockedCountry !== null &&
    lockedCountry !== requestedCountry
  ) {
    return NextResponse.json(
      {
        error: `Your payout account is already set up for ${lockedCountry}. The payout country can't be changed after setup — please contact support if you need to change it.`,
      },
      { status: 409 },
    );
  }

  let stripeAccountId = existing?.stripeAccountId ?? null;
  if (!stripeAccountId) {
    // F4 state machine — country durable BEFORE the Stripe call:
    //   1. Resolve countryToCreate = request ?? stored intent ?? US.
    //   2. Persist the intent (if not already equal) — so a crash/DB-failure
    //      AFTER accounts.create can only ever be retried under the SAME country
    //      (a different-country retry 409s at the lock above, even pre-Stripe).
    //      If this write fails, we never call Stripe → no orphan.
    //   3. accounts.create (idempotency-keyed) → attach the row.
    const countryToCreate =
      requestedCountry ?? intentCountry ?? DEFAULT_PAYOUT_COUNTRY;
    if (user.payoutAccountCountryIntent !== countryToCreate) {
      await prisma.user.update({
        where: { id: userId! },
        data: { payoutAccountCountryIntent: countryToCreate },
      });
    }
    const account = await createExpressAccount({
      email: user.email,
      country: countryToCreate,
      metadata: { userId: userId! },
      idempotencyKey: `connect-account:${userId!}`,
    });
    stripeAccountId = account.id;

    try {
      await prisma.connectedPayoutAccount.create({
        data: {
          userId: userId!,
          stripeAccountId,
          ...connectedPayoutAccountDataFromStripe(account),
        },
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      const winner = await prisma.connectedPayoutAccount.findUnique({
        where: { userId: userId! },
        select: { stripeAccountId: true },
      });
      if (!winner) throw err;
      stripeAccountId = winner.stripeAccountId;
    }
  }

  const link = await createAccountLink(stripeAccountId, onboardingUrls(req));
  return NextResponse.json({ url: link.url });
}
