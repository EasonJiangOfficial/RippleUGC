import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    include: {
      campaign: { select: { name: true, color: true } },
      entries: {
        include: {
          creator: { select: { name: true, image: true } },
        },
        orderBy: { totalPay: "desc" },
      },
    },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  if (payCycle.brandId !== userId!) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  // Serialize Decimal money columns to plain numbers (audit P1-8) — a raw
  // Prisma.Decimal JSON-stringifies to a quoted string and breaks the client.
  return NextResponse.json({
    ...payCycle,
    totalAmount: toNum(payCycle.totalAmount),
    entries: payCycle.entries.map((e) => ({
      ...e,
      basePay: toNum(e.basePay),
      bonusPay: toNum(e.bonusPay),
      totalPay: toNum(e.totalPay),
    })),
  });
}
