/**
 * GET  /api/creator/brand-payout-info             — list all payout infos for the creator
 * GET  /api/creator/brand-payout-info?brandId=X   — filter by brand
 * POST /api/creator/brand-payout-info             — upsert payout info for (creator, brand)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encrypt";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  fingerprintDestination,
  recordPayoutInfoChange,
} from "@/lib/payout/creator-payout-info-audit";
import {
  DEFAULT_PAYOUT_CURRENCY,
  classifyPayoutCurrency,
  isBlankPayoutCurrency,
} from "@/lib/payout/payout-currencies";
import { brandAcceptsPayoutMethod } from "@/lib/payout/creator-payout-methods";

// ─── Shared types ──────────────────────────────────────────────────────────

type PayoutDetails = {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
  /**
   * The DELIVERY currency the creator wants their Wise payouts in (uppercase
   * ISO-4217). Optional and ABSENT BY DEFAULT: omitted ⇒ USD ⇒ the exact
   * pre-multi-currency send path.
   *
   * Stored inside the already-encrypted `CreatorPayoutInfo.details` JSON blob
   * rather than as a new column — the blob is a free-form encrypted document, so
   * an added optional key is purely additive: no migration, and every existing
   * blob (which has no such key) decrypts and round-trips byte-for-byte
   * unchanged. It is NOT a payout secret, but it lives beside `wiseEmail`
   * because it is part of the same destination record and inherits its
   * AES-256-GCM protection for free.
   */
  wisePayoutCurrency?: string;
};

const WISE_LINK_REGEX = /^https:\/\/wise\.com\/pay\/me\/[A-Za-z0-9._-]+\/?$/;

const detailsSchema = z
  .object({
    paypalEmail: z.string().email().optional(),
    wiseEmail: z.string().email().optional(),
    wisePaymentLink: z
      .string()
      .regex(WISE_LINK_REGEX, "Must be a valid wise.com/pay/me link")
      .optional(),
    /**
     * The schema is `.strict()`, so this key MUST be declared here or the whole
     * request 400s on an unknown key and the UI field becomes impossible to
     * submit. Shape only (a string) — the real decision (is this a currency Wise
     * can pay to an EMAIL recipient?) is made by `classifyPayoutCurrency` in the
     * superRefine below, so one table governs both the API and the form.
     */
    wisePayoutCurrency: z.string().optional(),
  })
  .strict();

const postSchema = z
  .object({
    brandId: z.string().min(1),
    method: z.enum(["PAYPAL", "WISE"]),
    details: detailsSchema,
  })
  .superRefine((val, ctx) => {
    if (val.method === "PAYPAL") {
      if (!val.details.paypalEmail) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["details", "paypalEmail"],
          message: "PayPal requires a valid email",
        });
      }
    } else if (val.method === "WISE") {
      const hasEmail = Boolean(val.details.wiseEmail);
      const hasLink = Boolean(val.details.wisePaymentLink);
      if (!hasEmail && !hasLink) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["details"],
          message: "Wise requires an email or a payment link",
        });
      }
      // The currency is OPTIONAL — absent means USD, which is what every
      // pre-existing creator sends and must keep sending. Only a currency that
      // was actually SUPPLIED is validated, and it is refused here (at save)
      // rather than stored to fail at payout time: a creator who picks a
      // corridor Wise only pays against an IBAN/sort code/IFSC must find out
      // now, while they can still choose USD, not weeks later via a FAILED
      // payout. The send-time account-requirements probe remains the authority
      // (lib/payout/wise-payouts.ts) — this check can only be stricter.
      if (!isBlankPayoutCurrency(val.details.wisePayoutCurrency)) {
        const verdict = classifyPayoutCurrency(val.details.wisePayoutCurrency);
        if (!verdict.ok) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["details", "wisePayoutCurrency"],
            message: verdict.message,
          });
        }
      }
    }
  });

// ─── Helpers ───────────────────────────────────────────────────────────────

function sanitizeDetails(method: "PAYPAL" | "WISE", input: PayoutDetails): PayoutDetails {
  if (method === "PAYPAL") {
    return { paypalEmail: input.paypalEmail };
  }
  // WISE — only keep wise fields, strip undefined
  const out: PayoutDetails = {};
  if (input.wiseEmail) out.wiseEmail = input.wiseEmail;
  if (input.wisePaymentLink) out.wisePaymentLink = input.wisePaymentLink;
  // Persist the delivery currency ONLY when it is a real, accepted, NON-USD
  // choice. USD is the default, so storing it would be pure noise — and worse,
  // it would mutate the stored blob of every existing creator the first time
  // they re-save anything, purely as a side effect of this feature shipping.
  // Dropping it HERE (server-side) rather than trusting the client to omit it
  // means the "an existing USD creator's blob is byte-identical" invariant holds
  // no matter what any caller sends. A currency that reaches this point has
  // already been accepted by `classifyPayoutCurrency` in the schema above; we
  // re-run it rather than re-deriving the normalization, so what we store is
  // always the canonical uppercase code.
  if (!isBlankPayoutCurrency(input.wisePayoutCurrency)) {
    const verdict = classifyPayoutCurrency(input.wisePayoutCurrency);
    if (verdict.ok && verdict.code !== DEFAULT_PAYOUT_CURRENCY) {
      out.wisePayoutCurrency = verdict.code;
    }
  }
  return out;
}

function safeDecryptDetails(encrypted: string): PayoutDetails {
  try {
    const raw = decrypt(encrypted);
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as PayoutDetails;
  } catch {
    return {};
  }
}

// ─── GET ───────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // S1 (spec §6 invariant 1): an admin acting-AS a creator must never READ that creator's
  // decrypted payout destinations. Fail closed BEFORE any record read / decrypt.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const brandIdParam = req.nextUrl.searchParams.get("brandId");

  const records = await prisma.creatorPayoutInfo.findMany({
    where: {
      creatorId: userId!,
      ...(brandIdParam ? { brandId: brandIdParam } : {}),
    },
    orderBy: { updatedAt: "desc" },
  });

  const brandIds = Array.from(new Set(records.map((r) => r.brandId)));
  const brands = brandIds.length
    ? await prisma.user.findMany({
        where: { id: { in: brandIds } },
        select: { id: true, brandName: true, name: true },
      })
    : [];
  const brandById = new Map(brands.map((b) => [b.id, b]));

  const result = records.map((record) => {
    const brand = brandById.get(record.brandId);
    return {
      brandId: record.brandId,
      brandName: brand?.brandName ?? brand?.name ?? "Brand",
      method: record.method as "PAYPAL" | "WISE",
      details: safeDecryptDetails(record.details),
      updatedAt: record.updatedAt.toISOString(),
    };
  });

  return NextResponse.json(result);
}

// ─── POST ──────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // S1: an admin act-as must never REPLACE a creator's payout destination. Fail closed
  // BEFORE any membership read, decrypt, or write.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { brandId, method, details } = parsed.data;

  // Must be a member of the brand
  const membership = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId: userId! } },
    select: { id: true },
  });
  if (!membership) {
    return NextResponse.json(
      { error: "You are not a member of this brand" },
      { status: 403 }
    );
  }

  // ── The destination must actually be payable by THIS brand ────────────────
  // The settings card already hides a method the brand can't pay, but the UI is
  // not the gate: a stale tab, a direct POST, or a brand that disconnected a
  // provider between the form load and the submit all reach here with a method
  // nobody can send over. Persisting one is not a harmless preference — it puts
  // a real `CreatorPayoutInfo` row on a rail with no way to pay it, and the
  // brand only finds out at "Pay Now", where the PayPal branch then offers a
  // "Connect PayPal" button pointing at a settings page whose PayPal connect row
  // was removed on 2026-07-22.
  //
  // SAME predicate the GET uses to build `acceptedMethods`, so the form and the
  // write can never disagree — and escrow-aware, so an escrow-enabled brand
  // (paid out of Ripple's own PayPal/Wise accounts, connecting nothing itself)
  // keeps both rails instead of being refused for having no integrations.
  if (!(await brandAcceptsPayoutMethod(brandId, method))) {
    return NextResponse.json(
      {
        error:
          method === "PAYPAL"
            ? "This brand can't send PayPal payouts, so it can't pay you that way. Choose another payout method."
            : "This brand can't send Wise payouts, so it can't pay you that way. Choose another payout method.",
        reason: "METHOD_NOT_ACCEPTED",
      },
      { status: 422 },
    );
  }

  const cleanDetails = sanitizeDetails(method, details);
  const encryptedDetails = encrypt(JSON.stringify(cleanDetails));

  // S1 / §6 invariant 2: fingerprint the PRIOR + NEW destination so a redirect is provable
  // and auditable. Read the existing record BEFORE the upsert so we can compare.
  const existing = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: userId!, brandId } },
    select: { method: true, details: true },
  });
  const oldFingerprint = existing
    ? fingerprintDestination(existing.method, safeDecryptDetails(existing.details))
    : null;
  const newFingerprint = fingerprintDestination(method, cleanDetails);

  await prisma.creatorPayoutInfo.upsert({
    where: { creatorId_brandId: { creatorId: userId!, brandId } },
    create: {
      creatorId: userId!,
      brandId,
      method,
      details: encryptedDetails,
    },
    update: {
      method,
      details: encryptedDetails,
    },
  });

  // Only audit + notify when the destination actually CHANGED — an identical re-save is
  // silent. actorType is CREATOR (an admin act-as was already 403'd above), realAdminId null.
  if (oldFingerprint !== newFingerprint) {
    await recordPayoutInfoChange({
      creatorId: userId!,
      brandId,
      actorType: "CREATOR",
      realAdminId: null,
      method,
      oldFingerprint,
      newFingerprint,
    });
  }

  return NextResponse.json({ ok: true });
}
