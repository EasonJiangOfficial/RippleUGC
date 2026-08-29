import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  notificationSurfaceWhere,
  parseNotificationSurface,
} from "@/lib/notifications/surface";

async function patchHandler(req: NextRequest) {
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
    // "Mark all read" is scoped to the surface the reader is ON. Without this a
    // creator-side sweep silently reads the owner's admin queue — the same leak
    // as the listing, but destructive: a withdrawal request marked read by
    // someone who never saw it is a money alert lost.
    const surface = parseNotificationSurface(
      new URL(req.url).searchParams.get("surface"),
    );
    await prisma.notification.updateMany({
      where: {
        userId: userId!,
        read: false,
        ...notificationSurfaceWhere(surface),
      },
      data: { read: true },
    });
  }

  return NextResponse.json({ ok: true });
}

export const PATCH = routeHandler("notifications/read PATCH", patchHandler);
