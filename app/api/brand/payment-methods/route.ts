/**
 * GET  /api/brand/payment-methods — list all payment methods for the brand
 * POST /api/brand/payment-methods — add a new payment method
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";

const PAYMENT_TYPES = ["PAYPAL", "WISE", "GUSTO", "WIRE"] as const;

const createPaymentMethodSchema = z.object({
  type: z.enum(PAYMENT_TYPES),
  config: z.record(z.unknown()),
  isDefault: z.boolean().optional(),
});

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

  const paymentMethods = await prisma.paymentMethod.findMany({
    where: { brandId: userId! },
    select: {
      id: true,
      type: true,
      isDefault: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ paymentMethods });
}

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

  const body = await req.json();
  const parsed = createPaymentMethodSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request body.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { type, config, isDefault } = parsed.data;
  const encryptedConfig = encrypt(JSON.stringify(config));

  // If this method should be the default, unset any existing default first
  if (isDefault) {
    await prisma.paymentMethod.updateMany({
      where: { brandId: userId!, isDefault: true },
      data: { isDefault: false },
    });
  }

  const created = await prisma.paymentMethod.create({
    data: {
      brandId: userId!,
      type,
      config: encryptedConfig,
      isDefault: isDefault ?? false,
    },
    select: {
      id: true,
      type: true,
      isDefault: true,
      createdAt: true,
    },
  });

  return NextResponse.json({ paymentMethod: created }, { status: 201 });
}
