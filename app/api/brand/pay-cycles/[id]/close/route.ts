import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { closePayCycle } from "@/lib/pay-cycle-service";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: { brandId: true, status: true },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  if (payCycle.brandId !== userId!) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  if (payCycle.status !== "OPEN") {
    return NextResponse.json({ error: "Pay cycle is not open" }, { status: 400 });
  }

  try {
    const closed = await closePayCycle(id);
    return NextResponse.json(closed);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to close pay cycle";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
