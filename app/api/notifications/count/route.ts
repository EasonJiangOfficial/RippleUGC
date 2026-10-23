import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  notificationSurfaceWhere,
  parseNotificationSurface,
} from "@/lib/notifications/surface";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Same surface scoping as the list route — an unread badge counting rows the
  // panel below it will not show is a bell that never goes quiet.
  const surface = parseNotificationSurface(
    new URL(req.url).searchParams.get("surface"),
  );

  const unread = await prisma.notification.count({
    where: { userId: userId!, read: false, ...notificationSurfaceWhere(surface) },
  });

  return NextResponse.json({ unread });
}
