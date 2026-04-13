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

// ─── Shared types ──────────────────────────────────────────────────────────

type PayoutDetails = {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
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

  const cleanDetails = sanitizeDetails(method, details);
  const encryptedDetails = encrypt(JSON.stringify(cleanDetails));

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

  return NextResponse.json({ ok: true });
}
