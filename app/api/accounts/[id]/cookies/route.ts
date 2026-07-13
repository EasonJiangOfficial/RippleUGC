/**
 * POST   /api/accounts/[id]/cookies — save browser cookies for engagement bot
 * GET    /api/accounts/[id]/cookies — check cookie status (linked, expiry)
 * DELETE /api/accounts/[id]/cookies — clear stored cookies
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { encrypt, decrypt } from "@/lib/encrypt";
import { z } from "zod";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const COOKIE_LIFETIME: Record<string, number> = {
  INSTAGRAM: 90, // days
  TIKTOK: 30,
};

const cookieSchema = z.object({
  cookies: z.array(
    z.object({
      name: z.string().max(255),
      value: z.string().max(4096),
      domain: z.string().max(255),
      path: z.string().max(255).default("/"),
      httpOnly: z.boolean().optional(),
      secure: z.boolean().optional(),
      sameSite: z.enum(["Strict", "Lax", "None"]).optional(),
    })
  ).min(1, "At least one cookie is required").max(100, "Maximum 100 cookies allowed"),
});

type RouteParams = { params: Promise<{ id: string }> };

// ─── GET: check cookie status ───────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
    select: {
      id: true,
      platform: true,
      browserCookies: true,
      cookieLinkedAt: true,
      cookieExpiresAt: true,
    },
  });

  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const hasLinkedCookies = !!account.browserCookies;
  const isExpired = account.cookieExpiresAt
    ? new Date() > account.cookieExpiresAt
    : false;
  const daysUntilExpiry = account.cookieExpiresAt
    ? Math.ceil(
        (account.cookieExpiresAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
      )
    : null;

  return NextResponse.json({
    linked: hasLinkedCookies,
    expired: isExpired,
    linkedAt: account.cookieLinkedAt,
    expiresAt: account.cookieExpiresAt,
    daysUntilExpiry: hasLinkedCookies ? daysUntilExpiry : null,
  });
}

// ─── POST: save cookies ─────────────────────────────────────────────────────

async function postHandler(
  req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const raw = await req.json().catch(() => null);
  if (!raw) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = cookieSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid cookies format", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { cookies } = parsed.data;

  // Encrypt the cookies JSON before storing
  const encryptedCookies = encrypt(JSON.stringify(cookies));

  const lifetimeDays = COOKIE_LIFETIME[account.platform] ?? 90;
  const expiresAt = new Date(
    Date.now() + lifetimeDays * 24 * 60 * 60 * 1000
  );

  await prisma.connectedAccount.update({
    where: { id },
    data: {
      browserCookies: encryptedCookies,
      cookieLinkedAt: new Date(),
      cookieExpiresAt: expiresAt,
    },
  });

  return NextResponse.json({
    success: true,
    cookieCount: cookies.length,
    expiresAt,
    daysUntilExpiry: lifetimeDays,
  });
}

// ─── DELETE: clear cookies ──────────────────────────────────────────────────

async function deleteHandler(
  _req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.connectedAccount.update({
    where: { id },
    data: {
      browserCookies: null,
      cookieLinkedAt: null,
      cookieExpiresAt: null,
    },
  });

  return NextResponse.json({ success: true });
}

export const POST = withJsonErrorBoundary("accounts/[id]/cookies POST", postHandler);
export const DELETE = withJsonErrorBoundary("accounts/[id]/cookies DELETE", deleteHandler);
