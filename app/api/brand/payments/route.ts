/**
 * GET  /api/brand/payments — list all payments for the brand with summary
 * POST /api/brand/payments — create a new pending payment
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

const PAYMENT_METHODS = ["PAYPAL", "WISE", "GUSTO", "WIRE"] as const;

const createPaymentSchema = z.object({
  creatorId: z.string().min(1, "creatorId is required"),
  campaignId: z.string().min(1, "campaignId is required"),
  amount: z.number().positive("Amount must be positive"),
  currency: z.string().min(1).max(10).default("USD"),
  method: z.enum(PAYMENT_METHODS),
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

  const summary = payments.reduce(
    (acc, p) => {
      if (p.status === "CONFIRMED" || p.status === "SENT") {
        return { ...acc, totalPaid: acc.totalPaid + p.amount };
      }
      if (p.status === "PENDING" || p.status === "APPROVED") {
        return { ...acc, totalPending: acc.totalPending + p.amount };
      }
      if (p.status === "FAILED") {
        return { ...acc, totalFailed: acc.totalFailed + p.amount };
      }
      return acc;
    },
    { totalPaid: 0, totalPending: 0, totalFailed: 0 }
  );

  return NextResponse.json({ payments, summary });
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

  const { creatorId, campaignId, amount, currency, method } = parsed.data;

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

  // Verify the creator exists
  const creator = await prisma.user.findUnique({
    where: { id: creatorId },
    select: { id: true },
  });

  if (!creator) {
    return NextResponse.json(
      { error: "Creator not found." },
      { status: 404 }
    );
  }

  const payment = await prisma.payment.create({
    data: {
      brandId: userId!,
      creatorId,
      campaignId,
      amount,
      currency,
      method,
      status: "PENDING",
    },
    include: {
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
    },
  });

  return NextResponse.json({ payment }, { status: 201 });
}
