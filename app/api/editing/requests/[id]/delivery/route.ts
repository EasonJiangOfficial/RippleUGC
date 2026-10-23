/**
 * GET /api/editing/requests/[id]/delivery — a short-lived download link for
 * ONE request's delivered cut. The `/auto-edit` deliveries page's per-item
 * "Download" action.
 *
 * ═══ WHY THIS DID NOT EXIST BEFORE THIS UNIT ═══════════════════════════════
 * `lib/editor/asset-bundle.ts` signs a request's INGREDIENT assets (the raw
 * material the creator sent IN) for the editor who claimed it. Nothing signed
 * the DELIVERED cut (what came back OUT) for the creator — `PostEditRequestPanel`
 * never rendered a download, only a status. The deliveries page is the first
 * surface a creator can download their own finished video from, and it must go
 * through the same signed-URL seam as everything else in this feature — never a
 * bare bucket URL (this repo has been bitten by exactly that before).
 *
 * ═══ AUTHORIZATION IS DELIBERATELY NARROWER THAN THE INGREDIENT BUNDLE'S ═══
 * `decideEditRequestAssetAccess` (asset-access.ts) admits three principals —
 * creator, active claim holder, staff — because an editor mid-job needs the raw
 * material. A delivered cut has no such reason to reach an editor: it is the
 * work PRODUCT, already handed to the creator, and the only principal with any
 * business downloading it again is the creator who paid for it (or staff, for
 * support). So this route does NOT import `decideEditRequestAssetAccess` — a
 * narrower, purpose-built check is stated here rather than the wider one being
 * reused and then explained away in comments at the call site.
 *
 * Every denial is a 404, matching the ingredient bundle's convention: a 403
 * would confirm the id exists to a caller probing at random.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { checkRateLimit } from "@/lib/rate-limit";
import { routeHandler } from "@/lib/api/json-boundary";
import { createSignedDownloadUrl } from "@/lib/storage";
import { EDIT_REQUEST_STATUS, isOwnedEditDeliveryPath } from "@/lib/editor/requests";
import { EDIT_REQUEST_ASSET_URL_TTL_SECONDS } from "@/lib/editor/asset-access";
import { currentDeliveryPaths } from "@/lib/editor/delivery-state";

type Params = { params: Promise<{ id: string }> };

async function getHandler(req: Request, { params }: Params) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await params;
  const rawIndex = new URL(req.url).searchParams.get("index") ?? "0";
  const index = Number(rawIndex);
  if (!Number.isInteger(index) || index < 0 || index > 19) {
    return NextResponse.json({ error: "Invalid video index." }, { status: 400 });
  }

  const rl = await checkRateLimit(`edit-request-delivery-download:${userId}`, {
    maxRequests: 60,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  // Scoped to `creatorUserId` IN THE QUERY — an id belonging to another
  // creator does not match, and misses look identical to a genuine 404.
  const request = await prisma.editRequest.findFirst({
    where: { id, creatorUserId: userId! },
    select: { status: true, videoCount: true, deliveredAssetPath: true,
      deliveries: { where: { index }, select: { index: true, assetPath: true } } },
  });

  const NOT_AVAILABLE = NextResponse.json(
    { error: "That delivery isn't available." },
    { status: 404 },
  );

  if (!request) return NOT_AVAILABLE;
  if (request.status !== EDIT_REQUEST_STATUS.DELIVERED) return NOT_AVAILABLE;
  const assetPath = currentDeliveryPaths(request).find((delivery) => delivery.index === index)?.assetPath;
  if (!assetPath) return NOT_AVAILABLE;
  // Re-assert the key namespace before signing — same defence-in-depth as
  // asset-bundle.ts's ingredient re-check: the consequence of this NOT holding
  // is presigning an arbitrary bucket key, which is the worst outcome
  // available in this file. Should always hold; the guard is the price of it
  // always holding.
  if (!isOwnedEditDeliveryPath(assetPath, id)) return NOT_AVAILABLE;

  try {
    const url = await createSignedDownloadUrl(
      assetPath,
      EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
    );
    return NextResponse.json({
      url,
      expiresInSeconds: EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
    });
  } catch {
    // Missing object, unset bucket env, a transient S3 failure — never a 404
    // (the row and the delivery both genuinely exist), and never a bare URL.
    return NextResponse.json(
      { error: "Couldn't prepare that download. Try again." },
      { status: 502 },
    );
  }
}

export const GET = routeHandler(
  "editing/requests/[id]/delivery GET",
  getHandler,
);
