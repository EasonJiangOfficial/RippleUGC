import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { getStripe } from "@/lib/stripe";

const invoiceSchema = z.object({
  brandId: z.string().min(1),
  description: z.string().max(500).optional(),
});

/**
 * POST /api/admin/brand-billing/invoice — create and send a Stripe invoice
 */
export async function POST(req: NextRequest) {
  const { error } = await requireAdmin("invoices.send");
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = invoiceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { brandId, description } = parsed.data;

  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: {
      id: true,
      email: true,
      brandName: true,
      stripeCustomerId: true,
      role: true,
    },
  });

  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json(
      { error: "Brand not found" },
      { status: 404 },
    );
  }

  const seatCount = await prisma.brandMembership.count({
    where: { brandId },
  });

  const settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { brandSeatPriceUsd: true },
  });

  const pricePerSeat = toNum(settings?.brandSeatPriceUsd);
  const amountCents = Math.round(seatCount * pricePerSeat * 100);

  if (amountCents <= 0) {
    return NextResponse.json(
      { error: "Invoice amount must be greater than zero" },
      { status: 400 },
    );
  }

  const stripe = getStripe();
  let customerId = brand.stripeCustomerId;

  if (!customerId) {
    const customer = await stripe.customers.create({
      email: brand.email,
      name: brand.brandName ?? undefined,
      metadata: { brandId: brand.id },
    });
    customerId = customer.id;

    await prisma.user.update({
      where: { id: brandId },
      data: { stripeCustomerId: customerId },
    });
  }

  const invoiceDescription =
    description ??
    `Brand seats: ${seatCount} x $${pricePerSeat.toFixed(2)}/seat`;

  const invoice = await stripe.invoices.create({
    customer: customerId,
    collection_method: "send_invoice",
    days_until_due: 30,
  });

  await stripe.invoiceItems.create({
    customer: customerId,
    invoice: invoice.id,
    amount: amountCents,
    currency: "usd",
    description: invoiceDescription,
  });

  const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
  await stripe.invoices.sendInvoice(finalized.id);

  return NextResponse.json({
    invoiceId: finalized.id,
    amountCents,
    seatCount,
    pricePerSeat,
    status: finalized.status,
  });
}
