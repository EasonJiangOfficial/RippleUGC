/**
 * GET  /api/brand/payments — list all payments for the brand with summary
 * POST /api/brand/payments — create a new pending payment
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

const PAYMENT_METHODS = ["PAYPAL", "WISE", "GUSTO", "WIRE"] as const;

// Hard cap so a fat-fingered amount cannot create an absurd Decimal(12,2) row.
const MAX_PAYMENT_AMOUNT = 1_000_000;

// Manually recorded payments can be backdated (the brand records something
// paid out-of-band last week). Allow up to 24h into the future to absorb the
// client/server timezone difference of a date-only string, no further.
const MAX_FUTURE_DATE_MS = 24 * 60 * 60 * 1000;

const createPaymentSchema = z.object({
  creatorId: z.string().min(1, "creatorId is required"),
  campaignId: z.string().min(1, "campaignId is required"),
  amount: z
    .number()
    .positive("Amount must be positive")
    .finite()
    .max(MAX_PAYMENT_AMOUNT, "Amount is too large"),
  currency: z.string().min(1).max(10).default("USD"),
  method: z.enum(PAYMENT_METHODS),
  // Optional free-form note for out-of-band payments. Display-only.
  note: z.string().trim().max(500, "Note must be 500 characters or fewer").optional(),
  // Optional payment date (yyyy-MM-dd or ISO). Stored as the record's
  // createdAt so backdated out-of-band payments sort under their real date.
  date: z
    .string()
    .transform((s) => new Date(s))
    .refine((d) => !Number.isNaN(d.getTime()), { message: "Invalid date" })
    .refine((d) => d.getTime() <= Date.now() + MAX_FUTURE_DATE_MS, {
      message: "Date cannot be in the future",
    })
    .optional(),
});

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

  const payments = await prisma.payment.findMany({
    where: { brandId: userId! },
    orderBy: { createdAt: "desc" },
    include: {
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
    },
  });

  // p.amount is a Decimal money column (audit P1-8). Accumulate the summary
  // totals with Decimal arithmetic — summing the toNum()'d JS floats would
  // reintroduce the rounding drift the migration exists to kill — then
  // serialize each total to a plain number once at the boundary.
  const totals = payments.reduce(
    (acc, p) => {
      if (p.status === "CONFIRMED" || p.status === "SENT") {
        return { ...acc, totalPaid: acc.totalPaid.plus(p.amount) };
      }
      if (p.status === "PENDING" || p.status === "APPROVED") {
        return { ...acc, totalPending: acc.totalPending.plus(p.amount) };
      }
      if (p.status === "FAILED") {
        return { ...acc, totalFailed: acc.totalFailed.plus(p.amount) };
      }
      return acc;
    },
    {
      totalPaid: new Prisma.Decimal(0),
      totalPending: new Prisma.Decimal(0),
      totalFailed: new Prisma.Decimal(0),
    },
  );
  const summary = {
    totalPaid: toNum(totals.totalPaid),
    totalPending: toNum(totals.totalPending),
    totalFailed: toNum(totals.totalFailed),
  };

  const serializedPayments = payments.map((p) => ({
    ...p,
    amount: toNum(p.amount),
  }));

  return NextResponse.json({ payments: serializedPayments, summary });
}

// ─── POST ────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });

  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 }
    );
  }

  // COMMUNITY orgs are metrics-only — no payment creation.
  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { creatorId, campaignId, amount, currency, method, note, date } =
    parsed.data;

  // Verify the campaign belongs to this brand
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, brandId: userId! },
    select: { id: true },
  });

  if (!campaign) {
    return NextResponse.json(
      { error: "Campaign not found or does not belong to your account." },
      { status: 404 }
    );
  }

  // Verify the creator has a relationship with THIS brand: a current
  // membership, or a prior payment from this brand (covers creators who
  // left while still being owed). Blocks recording payments against
  // arbitrary unrelated users (Codex review).
  const [membership, priorPayment] = await Promise.all([
    prisma.brandMembership.findFirst({
      where: { brandId: userId!, creatorId },
      select: { id: true },
    }),
    prisma.payment.findFirst({
      where: { brandId: userId!, creatorId },
      select: { id: true },
    }),
  ]);

  if (!membership && !priorPayment) {
    return NextResponse.json(
      { error: "Creator not found in your program." },
      { status: 404 }
    );
  }

  // Records a payment obligation only — money NEVER moves here. The brand
  // reviews PENDING payments and triggers payouts (or marks them sent for
  // out-of-band transfers) from the Payments tab.
  const payment = await prisma.payment.create({
    data: {
      brandId: userId!,
      creatorId,
      campaignId,
      amount,
      currency,
      method,
      status: "PENDING",
      ...(note ? { note } : {}),
      ...(date ? { createdAt: date } : {}),
    },
    include: {
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
    },
  });

  // Serialize the Decimal `amount` to a plain number (audit P1-8).
  return NextResponse.json(
    { payment: { ...payment, amount: toNum(payment.amount) } },
    { status: 201 },
  );
}
