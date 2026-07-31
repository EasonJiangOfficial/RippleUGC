/**
 * POST /api/editor/requests/[id]/upload-url — a presigned PUT for the FINISHED
 * CUT (owner spec Q12.4, the delivery half).
 *
 * ═══ THE KEY IS NEVER READ FROM THE REQUEST ════════════════════════════════
 * The client sends a filename, a content type and a size; it receives a key.
 * That key is `edit-deliveries/{editRequestId}/{fresh cuid}/{sanitized name}`,
 * derived entirely from the URL parameter and the session.
 *
 * This is not defence-in-depth for its own sake. The delivered path becomes
 * `Video.storagePath` on a row owned by the CREATOR when they press "Add to Post
 * Planner" (lib/editor/creator-requests.ts) — so a client-chosen key would let a
 * claiming editor name any object in the bucket, including another creator's
 * private upload, and have the platform hand a signed download of it to someone
 * else. `isOwnedEditDeliveryPath` refuses that at the domain layer; this route
 * makes it unreachable at the source by never accepting a key at all.
 *
 * ═══ AUTHORIZATION IS THE CLAIM, NOT THE SEAT ══════════════════════════════
 * `requireEditor` proves an editor seat. It does NOT prove this editor holds
 * THIS job. The presign is therefore gated on the same predicate the delivery
 * CAS uses — (id, status=CLAIMED, editorUserId=ME, in scope) — so an editor who
 * lost the race cannot mint an upload target for the winner's request, and an
 * out-of-scope id 404s rather than confirming it exists.
 *
 * ═══ THE SIZE CAP IS IN THE SIGNATURE, NOT ONLY IN A CHECK ═════════════════
 * The same lesson `lib/editor/ingredient-storage.ts` records: a validated
 * `sizeBytes` that never enters the signed operation secures nothing, because a
 * URL minted for a 1-byte file will happily accept a 2 GB body. The declared
 * length and type are bound into the signature, and the stored object is STILL
 * re-read with `headObject` at deliver time.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createId } from "@paralleldrive/cuid2";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { createSignedUploadUrl } from "@/lib/storage";
import { requireEditor } from "@/lib/editor/auth";
import { sanitizeIngredientFilename } from "@/lib/editor/ingredients";
import {
  DELIVERY_CONTENT_TYPES,
  EDIT_REQUEST_STATUS,
  MAX_DELIVERY_BYTES,
  editDeliveryPrefix,
  isOwnedEditDeliveryPath,
} from "@/lib/editor/requests";
import { editRequestScopeWhere, resolveEditorScope } from "@/lib/editor/scope";

const bodySchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});

type Params = { params: Promise<{ id: string }> };

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const rl = await checkRateLimit(`edit-delivery-presign:${userId}`, {
    maxRequests: 20,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const contentType = parsed.data.contentType.toLowerCase().split(";")[0].trim();
  if (!DELIVERY_CONTENT_TYPES.has(contentType)) {
    return NextResponse.json(
      {
        error:
          "Deliver a video file (MP4, MOV or WebM). Other file types are not accepted.",
      },
      { status: 415 },
    );
  }
  if (parsed.data.sizeBytes > MAX_DELIVERY_BYTES) {
    return NextResponse.json(
      { error: "That file is too large to deliver. Export a smaller render." },
      { status: 413 },
    );
  }

  const { id } = await params;

  // ── THE CLAIM IS THE AUTHORIZATION. Same predicate as the delivery CAS. ──
  const scope = await resolveEditorScope(userId!, brandId);
  const scopeWhere = editRequestScopeWhere(scope);
  if (!scopeWhere) {
    return NextResponse.json(
      {
        error:
          "Your editor account is not active in the Ripple editing marketplace.",
      },
      { status: 403 },
    );
  }
  const held = await prisma.editRequest.findFirst({
    where: {
      id,
      status: EDIT_REQUEST_STATUS.CLAIMED,
      editorUserId: userId!,
      ...scopeWhere,
    },
    select: { id: true },
  });
  if (!held) {
    // 404, not 403: an out-of-scope or another editor's id must be
    // indistinguishable from a missing one, exactly as the claim path is.
    return NextResponse.json(
      { error: "That job is not yours to deliver." },
      { status: 404 },
    );
  }

  const filename = sanitizeIngredientFilename(parsed.data.filename);
  const storagePath = `${editDeliveryPrefix(id)}${createId()}/${filename}`;

  // Our own key, run back through the domain guard that will judge it at
  // deliver time — so a key this route hands out is always a key the deliver
  // step accepts, and an upload can never succeed against a path that is then
  // rejected.
  if (!isOwnedEditDeliveryPath(storagePath, id)) {
    return NextResponse.json(
      { error: "That filename could not be used. Rename the file and try again." },
      { status: 400 },
    );
  }

  const uploadUrl = await createSignedUploadUrl(
    storagePath,
    contentType,
    parsed.data.sizeBytes,
  );

  return NextResponse.json({
    uploadUrl,
    storagePath,
    filename,
    contentType,
    contentLength: parsed.data.sizeBytes,
  });
}

export const POST = withJsonErrorBoundary(
  "editor/requests/[id]/upload-url POST",
  postHandler,
);
