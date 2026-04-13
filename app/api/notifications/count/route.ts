import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const unread = await prisma.notification.count({
    where: { userId: userId!, read: false },
  });

  return NextResponse.json({ unread });
}
