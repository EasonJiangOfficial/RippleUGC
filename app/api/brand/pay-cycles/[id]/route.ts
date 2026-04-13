import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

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

  return NextResponse.json(payCycle);
}
