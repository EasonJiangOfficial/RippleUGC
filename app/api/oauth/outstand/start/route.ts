/**
 * GET /api/oauth/outstand/start?network=<instagram|tiktok|youtube|facebook>
 *
 * Mints the single-use signed state (httpOnly cookie), then redirects the
 * creator to Outstand's hosted connect page. The Post-For-Me start routes are
 * untouched and keep working — this is a second connect path, not a swap.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  OUTSTAND_STATE_COOKIE,
  OUTSTAND_STATE_TTL_SECONDS,
  createOutstandState,
  getOutstandConnectUrl,
  toOutstandNetwork,
} from "@/lib/oauth-outstand";
import {
  OAUTH_TRANSPORT_PARAM,
  normalizeTransport,
  setOAuthTransportCookie,
} from "@/lib/oauth-transport";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { searchParams } = new URL(req.url);

  // Off-list network → refused before anything is minted or any call is made.
  const network = toOutstandNetwork(searchParams.get("network"));
  if (!network) {
    return NextResponse.json(
      { error: "Unsupported network" },
      { status: 400 },
    );
  }

  // Ownership-validated here so the state can never carry a foreign campaign.
  const campaignIdRaw = searchParams.get("campaignId");
  let campaignId: string | null = null;
  if (campaignIdRaw) {
    const camp = await prisma.campaign.findFirst({
      where: { id: campaignIdRaw, userId: userId! },
      select: { id: true },
    });
    campaignId = camp?.id ?? null;
  }

  const origin = process.env.NEXTAUTH_URL?.replace(/\/+$/, "") ?? new URL(req.url).origin;

  let authorizeUrl: string;
  try {
    authorizeUrl = await getOutstandConnectUrl(
      network,
      `${origin}/api/oauth/outstand/callback`,
    );
  } catch (err) {
    console.error(
      "[outstand/start] could not resolve the connect URL:",
      err instanceof Error ? err.message : err,
    );
    const sep = ACCOUNTS_SURFACE_PATH.includes("?") ? "&" : "?";
    return NextResponse.redirect(
      `${origin}${ACCOUNTS_SURFACE_PATH}${sep}error=outstand_unavailable`,
    );
  }

  const res = NextResponse.redirect(authorizeUrl);
  res.cookies.set(
    OUTSTAND_STATE_COOKIE,
    createOutstandState({ userId: userId!, network, campaignId }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: OUTSTAND_STATE_TTL_SECONDS,
    },
  );
  setOAuthTransportCookie(
    res,
    normalizeTransport(searchParams.get(OAUTH_TRANSPORT_PARAM)),
  );
  return res;
}
