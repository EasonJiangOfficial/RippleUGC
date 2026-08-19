/**
 * Ingredient upload for the creator's edit request.
 *
 *   POST   /api/editing/requests/upload-url
 *          { filename, contentType, sizeBytes, existingCount?, existingBytes? }
 *          -> { uploadUrl, storagePath, filename, kind, contentType,
 *               contentLength }
 *
 *   DELETE /api/editing/requests/upload-url
 *          { storagePaths: [...] } -> { deleted }
 *          Called when the creator takes a staged file back out of the tray, so
 *          abandoned bytes go at the moment of abandonment.
 *
 * ==== THE OBJECT KEY IS NEVER READ FROM THE REQUEST ========================
 * The prefix is `edit-requests/{session userId}/`, derived server-side.
 * `isOwnedEditRequestAssetPath` exists because a client-supplied path could
 * otherwise name ANOTHER USER'S stored object and have it attached to a request
 * and handed to an editor. This route closes that at the source: the client
 * never supplies a key at all, it receives one.
 *
 * ==== THE SIZE CAP IS IN THE SIGNATURE, NOT JUST IN A CHECK ================
 * `sizeBytes` here is a client claim, and a claim alone secures nothing: a URL
 * minted for a 1-byte file otherwise accepts a 2 GB body. The declared size is
 * signed into the presigned PUT, so S3 refuses any body of a different length,
 * and the stored object is STILL re-read with `headObject` at submit time.
 * Constrain at signing time AND verify after.
 *
 * Nothing this route accepts ever reaches the database. `contentType` and
 * `sizeBytes` are used to bound and to sign; the values recorded on
 * `EditRequestAsset` come from `HeadObject`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireEditingCreator, resolveEditingAccess } from "@/lib/editing/session";
import {
  createIngredientUploadTarget,
  discardIngredientObjects,
} from "@/lib/editing/ingredient-storage";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
} from "@/lib/editing/ingredients";

const presignSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(127),
  sizeBytes: z.number().int().positive(),
  /** How many ingredients the client already staged. Advisory: the
   *  authoritative count cap is re-applied over the ACTUAL key list at submit
   *  time, where it cannot be under-reported. */
  existingCount: z.number().int().min(0).max(MAX_INGREDIENTS_PER_REQUEST).default(0),
  existingBytes: z.number().int().min(0).max(MAX_INGREDIENT_TOTAL_BYTES).default(0),
});

const discardSchema = z.object({
  storagePaths: z.array(z.string().trim().min(1).max(1024)).min(1).max(50),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  // THE SAME GATE THE SUBMIT PATH APPLIES, here too. Enforcing it only at
  // submit would let a creator with no assigned editor use this endpoint as
  // free S3 storage. V2 gated on the plan tier here; main's gate is an assigned
  // editor.
  const access = await resolveEditingAccess(userId!);
  if (!access.allowed) {
    return NextResponse.json(
      {
        error:
          "You do not have an editor assigned yet, so there is nobody to send this to.",
        reason: "NO_ASSIGNED_EDITOR",
      },
      { status: 403 },
    );
  }

  // Minting signed URLs is cheap for us and expensive for the bucket.
  const rl = await checkRateLimit(`edit-ingredient-presign:${userId}`, {
    maxRequests: 40,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many upload requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = presignSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const result = await createIngredientUploadTarget({
    creatorUserId: userId!,
    filename: parsed.data.filename,
    contentType: parsed.data.contentType,
    sizeBytes: parsed.data.sizeBytes,
    existingCount: parsed.data.existingCount,
    existingBytes: parsed.data.existingBytes,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status },
    );
  }

  return NextResponse.json({
    uploadUrl: result.uploadUrl,
    storagePath: result.storagePath,
    filename: result.filename,
    kind: result.kind,
    contentType: result.contentType,
    contentLength: result.contentLength,
  });
}

async function deleteHandler(req: NextRequest) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const parsed = discardSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // `creatorUserId` is passed so `discardIngredientObjects` re-asserts
  // ownership PER KEY and silently drops anything outside this creator's
  // prefix. A delete endpoint that took the client's word for which keys to
  // remove would be an arbitrary-object-deletion primitive.
  const { deleted } = await discardIngredientObjects(
    parsed.data.storagePaths,
    "creator removed a staged ingredient",
    userId!,
  );

  return NextResponse.json({ deleted });
}

export const POST = withJsonErrorBoundary(
  "editing/requests/upload-url POST",
  postHandler,
);
export const DELETE = withJsonErrorBoundary(
  "editing/requests/upload-url DELETE",
  deleteHandler,
);
