import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  notificationSurfaceWhere,
  parseNotificationSurface,
} from "@/lib/notifications/surface";

/**
 * Parse a `limit`/`offset` query param to a finite non-negative integer.
 * Missing → `fallback` (the existing 50/0 defaults). Present but unparseable
 * (e.g. `?limit=abc`) or negative → `null`, a clearly-invalid value the
 * caller must reject with a 400 rather than silently coercing — the old
 * `Math.min(Number("abc"), 100) === NaN` fed straight into Prisma's
 * `take`/`skip` and 500'd.
 */
function parseNonNegativeIntParam(
  raw: string | null,
  fallback: number,
): number | null {
  if (raw === null) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const rawLimit = parseNonNegativeIntParam(searchParams.get("limit"), 50);
  const rawOffset = parseNonNegativeIntParam(searchParams.get("offset"), 0);
  if (rawLimit === null || rawOffset === null) {
    return NextResponse.json(
      { error: "`limit` and `offset` must be non-negative integers" },
      { status: 400 },
    );
  }
  // Existing 100 cap on limit; offset already validated non-negative above.
  const limit = Math.min(rawLimit, 100);
  const offset = rawOffset;

  // Which hat the reader is wearing. One human can be creator, editor AND
  // admin at once, so the recipient id alone is not enough — see
  // lib/notifications/surface.ts. An absent/garbage param reads as "creator",
  // which is the surface that must never show staff rows.
  const surface = parseNotificationSurface(searchParams.get("surface"));

  const notifications = await prisma.notification.findMany({
    where: { userId: userId!, ...notificationSurfaceWhere(surface) },
    orderBy: { createdAt: "desc" },
    take: limit,
    skip: offset,
    select: {
      id: true,
      type: true,
      title: true,
      body: true,
      linkUrl: true,
      read: true,
      createdAt: true,
    },
  });

  return NextResponse.json(notifications);
}
