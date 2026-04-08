/**
 * GET /api/accounts — list all connected social accounts for the user
 * Optional query param: ?campaignId=xxx to filter by campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import dayjs from "dayjs";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const campaignId = searchParams.get("campaignId");

  const accounts = await prisma.connectedAccount.findMany({
    where: {
      userId: userId!,
      disconnectedAt: null,
      ...(campaignId ? { campaignId } : {}),
    },
    select: {
      id: true,
      platform: true,
      username: true,
      platformUserId: true,
      tokenExpiresAt: true,
      cookieLinkedAt: true,
      cookieExpiresAt: true,
      autoWarmup: true,
      createdAt: true,
      campaignId: true,
      campaign: { select: { id: true, name: true, color: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json(
    accounts.map((a) => ({
      ...a,
      tokenExpired: a.tokenExpiresAt
        ? dayjs(a.tokenExpiresAt).isBefore(dayjs())
        : false,
      tokenExpiresInDays: a.tokenExpiresAt
        ? dayjs(a.tokenExpiresAt).diff(dayjs(), "day")
        : null,
      cookieLinked: !!a.cookieLinkedAt,
      cookieExpired: a.cookieExpiresAt
        ? dayjs(a.cookieExpiresAt).isBefore(dayjs())
        : false,
      cookieExpiresInDays: a.cookieExpiresAt
        ? dayjs(a.cookieExpiresAt).diff(dayjs(), "day")
        : null,
    }))
  );
}
