/**
 * Ingredient upload for the creator edit-request page (owner spec Q12.5).
 *
 *   POST   /api/editing/requests/upload-url
 *          { filename, contentType, sizeBytes, existingCount?, existingBytes? }
 *          → { uploadUrl, storagePath, filename, kind, contentType, contentLength }
 *
 *   DELETE /api/editing/requests/upload-url
 *          { storagePaths: [...] } → { deleted }
 *          Called when the creator takes a staged file back out of the tray, so
 *          abandoned bytes are removed at the moment of abandonment rather than
 *          waiting for the TTL sweep.
 *
 * ═══ THE OBJECT KEY IS NEVER READ FROM THE REQUEST ═════════════════════════
 * The prefix is `edit-requests/{session userId}/`, derived server-side. The
 * domain layer's `isOwnedEditRequestAssetPath` exists because a client-supplied
 * path could otherwise name ANOTHER USER'S stored object and have it attached
 * to a request and handed to an editor. This route closes that at the source:
 * the client never supplies a key at all, it receives one.
 *
 * ═══ THE SIZE CAP IS IN THE SIGNATURE, NOT JUST IN A CHECK ═════════════════
 * `sizeBytes` here is a client claim, and a claim alone secures nothing — a
 * cross-review found exactly that hole in the Resources-library uploader, where
 * a URL minted for a 1-byte file happily accepts a 2 GB body. The declared size
 * is therefore signed into the presigned PUT (`Content-Length` is inside
 * `X-Amz-SignedHeaders`), so S3 refuses any body of a different length, and the
 * stored object is STILL re-read with `headObject` at submit time. Constrain at
 * signing time AND verify after.
 *
 * ⚠️ Nothing this route accepts ever reaches the database. `contentType` and
 * `sizeBytes` are used to bound and to sign; the values recorded on
 * `EditRequestAsset` come from `HeadObject` in
 * `lib/editor/ingredient-storage.ts`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { isEditRequestEligiblePlan } from "@/lib/editor/requests";
import {
  createIngredientUploadTarget,
  discardIngredientObjects,
} from "@/lib/editor/ingredient-storage";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
} from "@/lib/editor/ingredients";

const presignSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(127),
  sizeBytes: z.number().int().positive(),
  /** How many ingredients the client already staged for this request. Advisory
   *  — the authoritative count cap is re-applied over the ACTUAL key list at
   *  submit time, where it cannot be under-reported. */
  existingCount: z.number().int().min(0).max(MAX_INGREDIENTS_PER_REQUEST).default(0),
  existingBytes: z.number().int().min(0).max(MAX_INGREDIENT_TOTAL_BYTES).default(0),
});

const discardSchema = z.object({
  storagePaths: z.array(z.string().trim().min(1).max(1024)).min(1).max(50),
});

async function postHandler(req: NextRequest) {
  const { userId, plan, error } = await requireCreatorWithPlan();
  if (error) return error;

  // ── THE PLAN GATE, BEFORE ANY WORK. ─────────────────────────────────────
  // Same gate the domain layer applies at submit. Enforcing it here too means
  // an ineligible creator cannot use this endpoint as free S3 storage, and —
  // Q8 — a LITE user is turned away here without a credit module being entered.
  if (!isEditRequestEligiblePlan(plan)) {
    return NextResponse.json(
      {
        error:
          "Editing requests are available on the Pro and Max plans.",
        reason: "PLAN_NOT_ELIGIBLE",
        // A plan change fixes this, so the client gets its "Choose a plan"
        // button (owner, 2026-09-04: *"Editing is only included in the Pro
        // and Max plans"*). Read by `planRefusalAction`.
        upgradeRequired: true,
      },
      { status: 403 },
    );
  }

  // The Resources-library presign route has NO rate limit. This one does:
  // minting signed URLs is cheap for us and expensive for the bucket.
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
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const parsed = discardSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // `creatorUserId` is passed so `discardIngredientObjects` re-asserts
  // ownership per key and silently drops anything outside this creator's
  // prefix — a delete endpoint that took the client's word for which keys to
  // remove would be an arbitrary-object-deletion primitive.
  const { deleted } = await discardIngredientObjects(
    parsed.data.storagePaths,
    "creator removed a staged ingredient",
    userId!,
  );

  return NextResponse.json({ deleted });
}

export const POST = routeHandler(
  "editing/requests/upload-url POST",
  postHandler,
);
export const DELETE = routeHandler(
  "editing/requests/upload-url DELETE",
  deleteHandler,
);
