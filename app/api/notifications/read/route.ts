import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const id = typeof body.id === "string" ? body.id : undefined;

  if (id) {
    await prisma.notification.updateMany({
      where: { id, userId: userId! },
      data: { read: true },
    });
  } else {
    await prisma.notification.updateMany({
      where: { userId: userId!, read: false },
      data: { read: true },
    });
  }

  return NextResponse.json({ ok: true });
}
