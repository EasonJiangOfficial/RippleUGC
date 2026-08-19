/**
 * lib/editing/ingredient-storage.ts - THE INGREDIENT UPLOAD SURFACE (S3 side).
 *
 * Server-only. It imports `lib/storage` (the AWS SDK), so it must never be
 * pulled into a client bundle. The pure rules live in `./ingredients.ts`, which
 * is the module a page imports.
 *
 * ==== WHOSE PATTERN THIS DELIBERATELY DOES NOT COPY =========================
 * Main has two presigned-upload precedents and neither is safe to copy whole:
 *
 *   AVOID `app/api/videos/presign/route.ts`. It trusts the client's
 *   `contentType` / `sizeBytes`, writes them into a `Video` row BEFORE the
 *   bytes exist, and never re-verifies. A failed upload leaves a row pointing
 *   at absent bytes.
 *
 *   `lib/org/resources.ts` has the right SHAPE (server-derived key, then a
 *   `headObject` re-verify that re-derives kind and size from the stored
 *   object). That shape is copied. Three of its behaviours are NOT:
 *     1. ITS SIZE CAP IS BYPASSABLE. The validated `sizeBytes` never enters the
 *        signed operation, so a URL minted for a 1-byte file accepts a 2 GB
 *        body. Here the size is BOUND INTO THE SIGNATURE
 *        (`createSignedUploadUrl(key, type, exactBytes)`), so S3 refuses a
 *        mismatched body outright, and the `headObject` re-verify still runs.
 *        Constrain at signing time AND verify after; neither alone.
 *     2. ITS CONFIRMATION IS REPLAYABLE. There is no separate confirm step
 *        here: ingredient rows are created only inside `createEditRequest`, and
 *        `verifyIngredientObjects` DEDUPES BY KEY first, so one object can
 *        never become two `EditRequestAsset` rows.
 *     3. ITS RATE LIMIT IS ABSENT. The presign route here has one.
 *
 * ==== CUT FROM V2 ===========================================================
 * `sweepOrphanEditRequestIngredients` is NOT ported. It needs
 * `listStorageObjects`, which does not exist in main's `lib/storage`, and there
 * is no worker cron in this unit to register it on. The consequence is honest
 * and bounded: bytes staged for a request that is never submitted are NOT
 * swept. The two synchronous deletes below still run (a rejected upload, and a
 * file the creator takes back out of the tray), so the leak is only the
 * upload-and-walk-away case. Add the sweep with the storage helper when a cron
 * lane owns it.
 */
import { createId } from "@paralleldrive/cuid2";
import {
  createSignedUploadUrl,
  deleteStorageObjects,
  headObject,
} from "@/lib/storage";
import {
  EDIT_REQUEST_ASSET_PREFIX,
  editRequestAssetPrefix,
  isOwnedEditRequestAssetPath,
} from "@/lib/editing/requests";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
  admitIngredientUpload,
  formatBytes,
  ingredientKindFromMime,
  maxIngredientBytesForKind,
  sanitizeIngredientFilename,
  type IngredientKind,
} from "@/lib/editing/ingredients";

// ===========================================================================
// STEP 1 - MINT A LENGTH-BOUND, TYPE-BOUND, OWNER-BOUND UPLOAD TARGET
// ===========================================================================

export type IngredientUploadTarget = {
  ok: true;
  uploadUrl: string;
  storagePath: string;
  filename: string;
  kind: IngredientKind;
  contentType: string;
  /** Echoed back so the client PUTs EXACTLY this many bytes. Anything else is
   *  refused by S3 because the length is inside the signature. */
  contentLength: number;
};

export type IngredientUploadTargetResult =
  | IngredientUploadTarget
  | { ok: false; status: 400 | 413 | 415; reason: string; message: string };

/**
 * Mint a presigned PUT for ONE ingredient.
 *
 * THE KEY IS SERVER-DERIVED AND NEVER CLIENT-SUPPLIED:
 *   `edit-requests/{sessionUserId}/{fresh cuid}/{sanitized filename}`
 *
 * `creatorUserId` comes from the caller's already-resolved session, so the
 * whole class of defect `isOwnedEditRequestAssetPath` exists to stop (a client
 * naming another user's object and having it handed to an editor) is
 * unreachable: the prefix is never read from the payload. The fresh cuid per
 * upload means a re-upload can never collide with, or silently overwrite, an
 * earlier one.
 *
 * The minted key is then run BACK THROUGH the domain layer's own guard before
 * it is returned. That guarantees every key this route hands out is a key
 * `createEditRequest` will accept, so an upload can never succeed against a
 * path the submit step then rejects.
 */
export async function createIngredientUploadTarget(args: {
  creatorUserId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  existingCount: number;
  existingBytes: number;
}): Promise<IngredientUploadTargetResult> {
  const admission = admitIngredientUpload({
    contentType: args.contentType,
    sizeBytes: args.sizeBytes,
    existingCount: args.existingCount,
    existingBytes: args.existingBytes,
  });
  if (!admission.ok) return admission;

  const filename = sanitizeIngredientFilename(args.filename);
  const storagePath = `${editRequestAssetPrefix(args.creatorUserId)}${createId()}/${filename}`;

  if (!isOwnedEditRequestAssetPath(storagePath, args.creatorUserId)) {
    return {
      ok: false,
      status: 400,
      reason: "INVALID_ASSET_PATH",
      message: "That filename could not be used. Rename the file and try again.",
    };
  }

  const uploadUrl = await createSignedUploadUrl(
    storagePath,
    admission.contentType,
    args.sizeBytes,
  );

  return {
    ok: true,
    uploadUrl,
    storagePath,
    filename,
    kind: admission.kind,
    contentType: admission.contentType,
    contentLength: args.sizeBytes,
  };
}

// ===========================================================================
// STEP 2 - RE-VERIFY WHAT S3 ACTUALLY HOLDS
// ===========================================================================

export interface VerifiedIngredient {
  kind: IngredientKind;
  storagePath: string;
  filename: string;
  /** From `HeadObject.ContentType`, never the client's claim. */
  contentType: string;
  /** From `HeadObject.ContentLength`, never the client's claim. */
  sizeBytes: number;
}

export type IngredientVerificationResult =
  | { ok: true; assets: VerifiedIngredient[]; totalBytes: number }
  | {
      ok: false;
      status: 400 | 404 | 413 | 415;
      reason:
        | "INVALID_ASSET_PATH"
        | "UPLOAD_NOT_FOUND"
        | "UNSUPPORTED_TYPE"
        | "FILE_TOO_LARGE"
        | "REQUEST_TOO_LARGE"
        | "TOO_MANY_INGREDIENTS";
      message: string;
    };

/**
 * Re-derive every recorded ingredient field from the STORED OBJECT.
 *
 * After this function `kind`, `contentType` and `sizeBytes` all come from
 * `HeadObject`, and `filename` comes from the server-derived KEY. Nothing the
 * client sent about a file reaches the database.
 *
 * AN OWNERSHIP FAILURE MUST NEVER TRIGGER A DELETE. If the payload names a path
 * outside this creator's prefix we refuse WITHOUT touching S3: deleting it
 * would turn a validation guard into an arbitrary-object-deletion primitive
 * aimed at exactly the victim the guard exists to protect. Only paths already
 * PROVEN to belong to this creator are ever deleted.
 */
export async function verifyIngredientObjects(
  creatorUserId: string,
  storagePaths: readonly string[],
): Promise<IngredientVerificationResult> {
  // DEDUPE FIRST. Two identical keys in one payload would otherwise become two
  // `EditRequestAsset` rows for ONE object. Order is preserved.
  const paths = [...new Set(storagePaths)];

  if (paths.length > MAX_INGREDIENTS_PER_REQUEST) {
    return {
      ok: false,
      status: 400,
      reason: "TOO_MANY_INGREDIENTS",
      message: `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`,
    };
  }

  // Ownership, before any I/O and before any delete.
  for (const path of paths) {
    if (!isOwnedEditRequestAssetPath(path, creatorUserId)) {
      return {
        ok: false,
        status: 400,
        reason: "INVALID_ASSET_PATH",
        message:
          "One of the uploaded files could not be verified. Re-upload your ingredients and try again.",
      };
    }
  }

  const assets: VerifiedIngredient[] = [];
  let totalBytes = 0;

  for (const storagePath of paths) {
    const head = await headObject(storagePath);
    if (!head || (head.contentLength ?? 0) <= 0) {
      // Nothing to delete: there are no bytes.
      return {
        ok: false,
        status: 404,
        reason: "UPLOAD_NOT_FOUND",
        message:
          "One of your ingredients did not finish uploading. Re-add it and try again.",
      };
    }

    const kind = ingredientKindFromMime(head.contentType);
    if (!kind) {
      await discardIngredientObjects(
        paths,
        "rejected upload (mime not allowlisted)",
        creatorUserId,
      );
      return {
        ok: false,
        status: 415,
        reason: "UNSUPPORTED_TYPE",
        message:
          "One of your ingredients is not a supported image, video, or sound file.",
      };
    }

    const sizeBytes = head.contentLength ?? 0;
    if (sizeBytes > maxIngredientBytesForKind(kind)) {
      await discardIngredientObjects(
        paths,
        "rejected upload (too large)",
        creatorUserId,
      );
      return {
        ok: false,
        status: 413,
        reason: "FILE_TOO_LARGE",
        message: `${kind.toLowerCase()} ingredients must be under ${formatBytes(
          maxIngredientBytesForKind(kind),
        )}.`,
      };
    }

    totalBytes += sizeBytes;
    if (totalBytes > MAX_INGREDIENT_TOTAL_BYTES) {
      await discardIngredientObjects(
        paths,
        "rejected upload (request too large)",
        creatorUserId,
      );
      return {
        ok: false,
        status: 413,
        reason: "REQUEST_TOO_LARGE",
        message: `All ingredients on one request must total under ${formatBytes(
          MAX_INGREDIENT_TOTAL_BYTES,
        )}.`,
      };
    }

    assets.push({
      kind,
      storagePath,
      // From the KEY we minted, not from anything the client sent now.
      filename: sanitizeIngredientFilename(
        storagePath.split("/").pop() ?? "ingredient",
      ),
      contentType: head.contentType ?? "application/octet-stream",
      sizeBytes,
    });
  }

  return { ok: true, assets, totalBytes };
}

// ===========================================================================
// CLEANUP
// ===========================================================================

/**
 * Delete staged ingredient objects. Never throws: a leaked object is a cost, a
 * thrown error inside a refusal path is a 500 the user cannot act on.
 *
 * CALLERS MUST HAVE ALREADY PROVEN OWNERSHIP of every path. This function
 * re-asserts it anyway and silently drops anything that fails, so a bug
 * upstream degrades to "we did not clean up" rather than "we deleted someone
 * else's file".
 */
export async function discardIngredientObjects(
  storagePaths: readonly string[],
  reason: string,
  creatorUserId?: string,
): Promise<{ deleted: number }> {
  const safe = storagePaths.filter(
    (p) =>
      typeof p === "string" &&
      p.startsWith(`${EDIT_REQUEST_ASSET_PREFIX}/`) &&
      (creatorUserId ? isOwnedEditRequestAssetPath(p, creatorUserId) : true),
  );
  if (safe.length === 0) return { deleted: 0 };
  try {
    const res = await deleteStorageObjects([...safe]);
    if (res.errors.length > 0) {
      console.warn(
        `[edit-request-ingredients] ${reason}: ${res.errors.length} key(s) could not be deleted`,
        res.errors,
      );
    }
    return { deleted: res.deleted };
  } catch (err) {
    console.warn(`[edit-request-ingredients] ${reason}: delete failed`, err);
    return { deleted: 0 };
  }
}
