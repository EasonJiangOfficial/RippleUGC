/**
 * lib/editor/ingredient-storage.ts — THE INGREDIENT UPLOAD SURFACE (S3 side).
 *
 * Server-only. Imports `lib/storage` (the AWS SDK) so it must NEVER be pulled
 * into a client bundle — the pure rules live in `./ingredients.ts`, which is
 * the module the page imports.
 *
 * ═══ WHAT THIS FIXES, AND WHOSE PATTERN IT DELIBERATELY DOES NOT COPY ══════
 * There are two presigned-upload precedents in this repo. Neither is safe to
 * copy wholesale, and a cross-review on 2026-07-30 confirmed real defects in
 * the newer one:
 *
 *   ❌ `app/api/videos/presign/route.ts` — AVOID. It trusts the client's
 *      `contentType`/`sizeBytes`, writes them straight into a `Video` row
 *      BEFORE the bytes exist, and never re-verifies. A failed upload leaves a
 *      DB row pointing at absent bytes, and the recorded MIME/size are whatever
 *      the client said.
 *
 *   ⚠️ `lib/org/resources.ts` — its SHAPE is right (server-derived key, then a
 *      `headObject` re-verify that re-derives kind and size from the stored
 *      object and DELETES anything that fails). That shape is copied here. But
 *      three specific behaviours are NOT copied, because they are the defects:
 *
 *      1. ITS SIZE CAP IS BYPASSABLE. The validated `sizeBytes` never enters
 *         the signed operation, so a URL minted for a 1-byte file accepts a
 *         2 GB body. Here the size is BOUND INTO THE SIGNATURE
 *         (`createSignedUploadUrl(key, type, exactBytes)`), so S3 refuses a
 *         mismatched body outright — and the `headObject` re-verify still runs
 *         afterwards. Constrain at signing time AND verify after; neither alone.
 *      2. ITS CONFIRMATION IS REPLAYABLE. `createFileResourceFromUpload`
 *         neither consumes a claim nor checks for an existing row, and
 *         `storagePath` is not unique — so a retried confirm creates a SECOND
 *         row pointing at the SAME object, and deleting either one breaks the
 *         other. There is no separate confirm step here at all: ingredient rows
 *         are created only inside `createEditRequest`'s transaction, and
 *         `verifyIngredientObjects` DEDUPES BY KEY first, so one object can
 *         never become two `EditRequestAsset` rows.
 *      3. ITS RATE LIMIT IS ABSENT. `POST /api/org/resources/upload-url` has
 *         none. The ingredient presign route has one.
 *
 * ═══ ORPHANED BYTES — THE DELIBERATE CHOICE ════════════════════════════════
 * An ingredient uploaded for a request that is never submitted references
 * nothing. Three mitigations, in order of how much they actually cover:
 *
 *   1. REJECTED BYTES ARE DELETED SYNCHRONOUSLY. Anything that fails the
 *      re-verify is removed before the refusal returns (`verifyIngredientObjects`).
 *   2. REMOVED-BY-THE-CREATOR BYTES ARE DELETED SYNCHRONOUSLY. Taking a file
 *      back out of the tray on the page calls `DELETE .../upload-url`, which
 *      calls `discardIngredientObjects`.
 *   3. ABANDONED BYTES ARE SWEPT. `sweepOrphanEditRequestIngredients` deletes
 *      staged objects older than `INGREDIENT_STAGING_TTL_MS` that no
 *      `EditRequestAsset` row references. It is registered on the same worker
 *      cron as the Q14 timeout sweep.
 *
 * The residual is bounded to `INGREDIENT_STAGING_TTL_MS` of storage for a user
 * who uploads and walks away — which is a real cost, not a hidden one.
 */
import { createId } from "@paralleldrive/cuid2";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { acquireTrialSubsidyLock } from "@/lib/editor/trial-subsidy";
import {
  createSignedUploadUrl,
  deleteStorageObjects,
  headObject,
  listStorageObjects,
} from "@/lib/storage";
import {
  editRequestAssetPrefix,
  isOwnedEditRequestAssetPath,
} from "@/lib/editor/requests";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  MAX_INGREDIENT_TOTAL_BYTES,
  admitIngredientUpload,
  formatBytes,
  ingredientKindFromMime,
  maxIngredientBytesForKind,
  sanitizeIngredientFilename,
  type IngredientKind,
} from "@/lib/editor/ingredients";

/**
 * How long a staged-but-unsubmitted ingredient survives before the sweep
 * deletes it. ⚠️ UNCONFIRMED — Q12 open question 6 ("storage accounting") is
 * unanswered. 24h is generous enough that a creator can assemble a request
 * across a session break and short enough that abandoned bytes do not
 * accumulate indefinitely.
 */
export const INGREDIENT_STAGING_TTL_MS = 24 * 60 * 60 * 1000;

/** Bound on how many keys one sweep pass will consider. */
export const INGREDIENT_SWEEP_MAX_KEYS = 1000;

// ═══════════════════════════════════════════════════════════════════════════
// STEP 1 — MINT A LENGTH-BOUND, TYPE-BOUND, OWNER-BOUND UPLOAD TARGET
// ═══════════════════════════════════════════════════════════════════════════

export type IngredientUploadTarget = {
  ok: true;
  uploadUrl: string;
  storagePath: string;
  filename: string;
  kind: IngredientKind;
  contentType: string;
  /** Echoed back so the client PUTs EXACTLY this many bytes — anything else is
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
 * `sessionUserId` comes from the caller's already-resolved session — the whole
 * class of defect that `isOwnedEditRequestAssetPath` exists to stop (a client
 * naming another user's object and having it handed to an editor) is
 * unreachable when the prefix is never read from the payload. The fresh cuid
 * per upload means a re-upload can never collide with, or silently overwrite,
 * an earlier one.
 *
 * The minted key is then run BACK THROUGH the domain layer's own guard before
 * it is returned. That is not paranoia about our own string interpolation: it
 * guarantees that every key this route hands out is a key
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

  // The domain layer's guard, applied to OUR OWN key. See the docblock.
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

// ═══════════════════════════════════════════════════════════════════════════
// STEP 2 — RE-VERIFY WHAT S3 ACTUALLY HOLDS
// ═══════════════════════════════════════════════════════════════════════════

export interface VerifiedIngredient {
  kind: IngredientKind;
  storagePath: string;
  filename: string;
  /** From `HeadObject.ContentType` — never the client's claim. */
  contentType: string;
  /** From `HeadObject.ContentLength` — never the client's claim. */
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
 * This is the gap the domain layer documents and could not close on its own
 * (lib/editor/requests.ts: "`contentType`/`sizeBytes` on EditRequestAsset are
 * CLIENT CLAIMS and must not be trusted for billing, quota, or transcoding
 * decisions... The full pattern needs a presign route"). After this function,
 * they are not claims: `kind`, `contentType` and `sizeBytes` all come from
 * `HeadObject`, and `filename` comes from the server-derived KEY.
 *
 * ⚠️ AN OWNERSHIP FAILURE MUST NEVER TRIGGER A DELETE. If the payload names a
 * path outside this creator's prefix we refuse WITHOUT touching S3 — deleting
 * it would turn a validation guard into an arbitrary-object-deletion primitive
 * aimed at exactly the victim the guard exists to protect. Only paths we have
 * already PROVEN belong to this creator are ever deleted.
 */
export async function verifyIngredientObjects(
  creatorUserId: string,
  storagePaths: readonly string[],
): Promise<IngredientVerificationResult> {
  // DEDUPE FIRST. Two identical keys in one payload would otherwise become two
  // `EditRequestAsset` rows for ONE object — the duplicate-row class that makes
  // the Resources library's confirm step unsafe to replay. Order is preserved.
  const paths = [...new Set(storagePaths)];

  if (paths.length > MAX_INGREDIENTS_PER_REQUEST) {
    return {
      ok: false,
      status: 400,
      reason: "TOO_MANY_INGREDIENTS",
      message: `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`,
    };
  }

  // ── Ownership, before any I/O and before any delete. ──────────────────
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
      // Nothing to delete — there are no bytes.
      return {
        ok: false,
        status: 404,
        reason: "UPLOAD_NOT_FOUND",
        message:
          "One of your ingredients did not finish uploading. Re-add it and try again.",
      };
    }

    // ═══ ⚠️ ONE BAD INGREDIENT, ONE DELETED OBJECT — editing-intake-07 ════
    //
    // These three refusals used to pass `paths` — EVERY key in the bundle — to
    // `discardIngredientObjects`, so a creator who added one `.zip` to nine
    // good clips lost all ten. The composer's tray still listed the nine, so
    // the obvious retry ("remove the zip, press send") came back
    // `UPLOAD_NOT_FOUND` and the whole upload had to be done again.
    //
    // A refusal names ONE file, so it deletes ONE file: the offending
    // `storagePath` only, and the ones that passed stay exactly where the tray
    // says they are. That includes `REQUEST_TOO_LARGE`, where the offender is
    // the object that tipped the running total over — removing it is precisely
    // what brings the bundle back under the ceiling.
    const kind = ingredientKindFromMime(head.contentType);
    if (!kind) {
      await discardIngredientObjects([storagePath], "rejected upload (mime not allowlisted)", creatorUserId);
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
      await discardIngredientObjects([storagePath], "rejected upload (too large)", creatorUserId);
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
      await discardIngredientObjects([storagePath], "rejected upload (request too large)", creatorUserId);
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
      filename: sanitizeIngredientFilename(storagePath.split("/").pop() ?? "ingredient"),
      contentType: head.contentType ?? "application/octet-stream",
      sizeBytes,
    });
  }

  return { ok: true, assets, totalBytes };
}

// ═══════════════════════════════════════════════════════════════════════════
// CLEANUP
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Delete staged ingredient objects. Never throws — a leaked object is a cost,
 * a thrown error inside a refusal path is a 500 the user cannot act on.
 *
 * ⚠️ CALLERS MUST HAVE ALREADY PROVEN OWNERSHIP of every path. This function
 * re-asserts it anyway (defence in depth) and silently drops anything that
 * fails, so a bug upstream degrades to "we did not clean up" rather than
 * "we deleted someone else's file".
 */
export async function discardIngredientObjects(
  storagePaths: readonly string[],
  reason: string,
  creatorUserId?: string,
  transaction?: Prisma.TransactionClient,
  requestSignal?: AbortSignal,
): Promise<{ deleted: number }> {
  const safe = storagePaths.filter(
    (p) =>
      typeof p === "string" &&
      p.startsWith(`edit-requests/`) &&
      (creatorUserId ? isOwnedEditRequestAssetPath(p, creatorUserId) : true),
  );
  if (safe.length === 0) return { deleted: 0 };
  try {
    const signal = requestSignal ?? AbortSignal.timeout(4_000);
    // Share the creation lock: a lost receipt must never delete a committed
    // job's inputs, including when the retry now fails the credit/trial gate.
    const removeUnreferenced = async (tx: Prisma.TransactionClient) => {
      if (creatorUserId) await acquireTrialSubsidyLock(tx, creatorUserId);
      const referenced = await tx.editRequestAsset.findMany({
        where: { storagePath: { in: safe } }, select: { storagePath: true },
      });
      const keep = new Set(referenced.map(asset => asset.storagePath));
      const unreferenced = safe.filter(path => !keep.has(path));
      if (!unreferenced.length) return { deleted: 0, errors: [] };
      signal.throwIfAborted();
      const deleted = await deleteStorageObjects(unreferenced, signal);
      signal.throwIfAborted();
      return deleted;
    };
    const res = transaction ? await removeUnreferenced(transaction)
      : await prisma.$transaction(removeUnreferenced, { timeout: 20_000 });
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

/**
 * Delete staged ingredients older than the TTL that no `EditRequestAsset` row
 * references — the abandoned-upload half of the orphan story.
 *
 * Worker-safe (Prisma + S3 only, no `next/*`), so it runs on the same cron pass
 * as the Q14 timeout sweep.
 *
 * The reference check is a positive one against the DB: only keys that are
 * BOTH old enough AND unreferenced are deleted, so a slow upload that lands
 * inside a request submitted 23 hours later is never swept out from under it.
 */
export async function sweepOrphanEditRequestIngredients(
  now: Date = new Date(),
): Promise<{ scanned: number; deleted: number }> {
  const cutoff = new Date(now.getTime() - INGREDIENT_STAGING_TTL_MS);

  const objects = await listStorageObjects(
    `${
      // Prefix for EVERY creator's staging area.
      "edit-requests"
    }/`,
    INGREDIENT_SWEEP_MAX_KEYS,
  );

  const stale = objects.filter(
    (o) => o.lastModified !== null && o.lastModified < cutoff,
  );
  if (stale.length === 0) return { scanned: objects.length, deleted: 0 };

  const referenced = await prisma.editRequestAsset.findMany({
    where: { storagePath: { in: stale.map((o) => o.key) } },
    select: { storagePath: true },
  });
  const keep = new Set(referenced.map((r) => r.storagePath));

  const orphans = stale.map((o) => o.key).filter((k) => !keep.has(k));
  if (orphans.length === 0) return { scanned: objects.length, deleted: 0 };

  const { deleted } = await discardIngredientObjects(
    orphans,
    "abandoned staged ingredient (TTL)",
  );
  return { scanned: objects.length, deleted };
}
