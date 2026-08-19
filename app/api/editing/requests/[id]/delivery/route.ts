/**
 * GET /api/editing/requests/[id]/delivery - a short-lived download link for ONE
 * request's delivered cut.
 *
 * ==== AUTHORIZATION IS DELIBERATELY NARROW =================================
 * A delivered cut is the work PRODUCT, already handed to the creator, and the
 * only principal with any business downloading it is the creator who asked for
 * it. So the scope is `creatorUserId` IN THE QUERY and nothing widens it - not
 * the assigned editor, who has their own copy on the editor side, and not an
 * org admin.
 *
 * Every denial is a 404. A 403 would confirm the id exists to a caller probing
 * at random.
 *
 * It must go through the signed-URL seam, never a bare bucket URL.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { createSignedDownloadUrl } from "@/lib/storage";
import { requireEditingCreator } from "@/lib/editing/session";
import {
  EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
  EDIT_REQUEST_STATUS,
} from "@/lib/editing/requests";

type Params = { params: Promise<{ id: string }> };

async function getHandler(_req: Request, { params }: Params) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const { id } = await params;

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

  // Scoped to `creatorUserId` IN THE QUERY. An id belonging to another creator
  // does not match, and the miss looks identical to a genuine 404.
  const request = await prisma.editRequest.findFirst({
    where: { id, creatorUserId: userId! },
    select: { status: true, deliveredAssetPath: true },
  });

  const notAvailable = () =>
    NextResponse.json({ error: "That delivery isn't available." }, { status: 404 });

  if (!request) return notAvailable();
  if (request.status !== EDIT_REQUEST_STATUS.DELIVERED) return notAvailable();
  if (!request.deliveredAssetPath) return notAvailable();
  // ⚠️ NO PREFIX GUARD, BECAUSE THERE IS NO CLIENT STRING LEFT TO GUARD.
  // `deliveredAssetPath` is written only by `deliverEditRequestByEditor`, from
  // the `storagePath` of a `Video` row re-read with the editor's own `userId`
  // in the `where`. The old `edit-deliveries/{requestId}/` namespace existed to
  // stop an editor naming an arbitrary bucket key in the payload; the payload
  // now names a row id, and the key never leaves the server.

  try {
    const url = await createSignedDownloadUrl(
      request.deliveredAssetPath,
      EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
    );
    return NextResponse.json({
      url,
      expiresInSeconds: EDIT_REQUEST_ASSET_URL_TTL_SECONDS,
    });
  } catch {
    // A missing object, an unset bucket env, a transient S3 failure. Never a
    // 404 (the row and the delivery both genuinely exist), and never a bare URL.
    return NextResponse.json(
      { error: "Couldn't prepare that download. Try again." },
      { status: 502 },
    );
  }
}

export const GET = withJsonErrorBoundary(
  "editing/requests/[id]/delivery GET",
  getHandler,
);
