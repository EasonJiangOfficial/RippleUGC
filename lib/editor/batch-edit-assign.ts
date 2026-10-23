/**
 * lib/editor/batch-edit-assign.ts — SEND ONE BATCH-PLANNED CLIP TO THE EDITORS.
 *
 * Owner, 2026-08: *"is batch planning and uploading clips and assigning vids
 * for auto editing built"* — one flow, three legs. Legs 1 and 2 (batch plan +
 * batch clip upload) shipped in 984121e5; this is the seam that joins leg 3.
 *
 * ═══ IT IS A THIN WRAPPER, AND THAT IS THE WHOLE DESIGN ════════════════════
 * `createEditRequest` is described in its own docblock as "the only authority"
 * — it owns the plan gate, the reference-video precondition, the material
 * precondition, the trial-subsidy cap under an advisory lock, and the 4-credit
 * debit INSIDE the transaction that creates the row. None of that is
 * re-implemented, re-ordered, or bypassed here. This module exists to solve the
 * ONE thing a batch-planned clip cannot satisfy on its own, and then it calls
 * that function unchanged:
 *
 *   ⛳ THE MATERIAL PROBLEM. `createEditRequest` refuses `autoEdit: true` with
 *      an empty ingredient bundle (owner, 2026-08-08: *"for autoediting
 *      material is required not optional"*), and an ingredient must live under
 *      `edit-requests/<creatorUserId>/…` — the namespace
 *      `isOwnedEditRequestAssetPath` guards. A batch clip is NOT there: it went
 *      through the shared video uploader (or the Drive importer) and is a
 *      `Video` row at `<userId>/<videoId>.<ext>`.
 *
 *      The browser cannot close that gap. Staging the clip a SECOND time as an
 *      ingredient doubles the transfer for an upload, and is flatly impossible
 *      for a Drive-sourced clip — those bytes never touch the browser at all.
 *
 *      So the copy happens server-side, with `copyStorageObject`, which is a
 *      CopyObject inside one bucket: no egress, no download, and it works
 *      identically for both of the batch's two sources. The copied key is then
 *      handed to the EXISTING `verifyIngredientObjects`, so the MIME allowlist,
 *      the size cap, the HeadObject re-derivation of every stored field and the
 *      delete-on-rejection all apply exactly as they do to a hand-uploaded
 *      ingredient — and because the copy lands under `edit-requests/`, the
 *      existing `sweepOrphanEditRequestIngredients` reclaims it if the request
 *      is never created.
 *
 * ⚠️ THE ORIGINAL VIDEO OBJECT IS NEVER TOUCHED. Every delete path below is
 * fed ONLY the copy's key, which lives under this creator's ingredient prefix
 * and is re-checked by `discardIngredientObjects` before anything is removed.
 * A failed assignment must never cost a creator the clip their planner row
 * points at.
 *
 * ═══ ⛳ TWO DOORS SINCE 2026-08-12, AND THE SECOND ONE HAS NO COPY ═════════
 * Owner: *"it should be upload your material and the user uplaods images,
 * sounds, vids whatever adn then theres a organzing tool that assigns clips to
 * certain videos"*. The bulk organiser uploads material as INGREDIENTS in the
 * browser — through the same presign handshake the single-post flow uses — so
 * by the time this module runs those bytes are ALREADY under
 * `edit-requests/<creatorUserId>/…`.
 *
 *   `videoId`    → the 2026-08 door. A `Video` row outside the ingredient
 *                  namespace, so it is COPIED in first.
 *   `assetPaths` → the organiser's door. Already in the namespace: no copy, no
 *                  `Video` row to read, nothing to clean up on refusal that the
 *                  creator did not upload themselves.
 *
 * ⚠️ AND THAT LAST CLAUSE IS WHY THE DISCARD IS CONDITIONAL. On the `videoId`
 * door a refusal must delete the copy — it is bytes THIS function created and
 * nothing else references them. On the `assetPaths` door it must NOT: those are
 * the creator's own staged uploads, still sitting in their tray, and a refused
 * group must be re-assignable rather than silently emptied. The orphan sweep
 * (`sweepOrphanEditRequestIngredients`) reclaims them if the batch is abandoned.
 */
import { createId } from "@paralleldrive/cuid2";
import type { Plan } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { copyStorageObject } from "@/lib/storage";
import { createEditRequest, editRequestAssetPrefix } from "@/lib/editor/requests";
import { sanitizeIngredientFilename } from "@/lib/editor/ingredients";
import {
  discardIngredientObjects,
  verifyIngredientObjects,
} from "@/lib/editor/ingredient-storage";

export interface BatchEditAssignInput {
  readonly creatorUserId: string;
  /** The creator's **EFFECTIVE** plan, resolved by the caller. */
  readonly plan: Plan;
  /**
   * The `Video` row this batch item planned — the AUTO-EDIT-OFF-shaped door,
   * where the clip lives outside the ingredient namespace and is copied in.
   * Ownership is re-proven here. Mutually exclusive with `assetPaths`.
   */
  readonly videoId?: string;
  /**
   * ⛳ THE ORGANISER'S DOOR: the material this VIDEO GROUP was given, already
   * uploaded to `edit-requests/<creatorUserId>/…` by the browser. Verified, not
   * copied. `verifyIngredientObjects` re-asserts the prefix per key, so a
   * hand-built request naming another creator's object is refused before any
   * I/O — see its ownership guard.
   */
  readonly assetPaths?: readonly string[];
  /** The batch's ONE reference link (Q12.3 — required, NOT NULL in the DB). */
  readonly referenceVideoId: string;
  readonly brandId: string | null;
  readonly campaignId: string | null;
  /** The planner row just minted, so the delivered cut comes back onto it. */
  readonly scheduledPostId: string;
  /** The row's caption, carried into the brief so the editor has the context. */
  readonly caption: string | null;
  /** The batch's ONE brief for the editors. Optional — material is the rule. */
  readonly notes?: string | null;
  /**
   * The `/auto-edit` deliveries page's batch-folder id — one shared id for
   * every item `POST /api/posts/batch-plan` sends to the editors in ONE call,
   * minted by that route ONLY when it is sending more than one (see
   * `EditRequest.batchGroupId`). `null` for a call that sent exactly one.
   */
  readonly batchGroupId?: string | null;
}

export type BatchEditAssignResult =
  | { readonly ok: true; readonly editRequestId: string }
  | { readonly ok: false; readonly message: string };

/**
 * Copy one batch clip into the creator's ingredient namespace and raise its
 * edit request.
 *
 * NEVER THROWS — and as of 2026-08 that is TRUE rather than merely stated.
 *
 * Codex (gpt-5.6, HIGH) found the claim was false: `verifyIngredientObjects`
 * and `createEditRequest` were both unguarded, so a storage transport error or
 * a Prisma failure escaped into `POST /api/posts/batch-plan`'s per-item catch —
 * which reported the item as retryable `ROW_FAILED`, a code that ASSERTS no row
 * exists, for a row that had already committed. The retry then bought a second
 * planner row and a second 4-credit `EDIT`.
 *
 * A throw here would also unwind the surrounding batch loop and take the other
 * nineteen rows with it. Every path returns a sentence the creator can read on
 * that row.
 */
export async function assignBatchEditRequest(
  input: BatchEditAssignInput,
): Promise<BatchEditAssignResult> {
  /**
   * The keys to hand the editor, and which of them THIS FUNCTION minted.
   *
   * ⚠️ THE SECOND HALF IS NOT BOOKKEEPING, IT IS THE DELETE GUARD. Only bytes
   * we copied here may be discarded on refusal; the organiser's material is the
   * creator's own staged upload and deleting it would empty their tray to
   * resolve a refusal they can otherwise fix in one drag.
   */
  let paths: readonly string[];
  let ourCopies: readonly string[] = [];

  if (input.assetPaths && input.assetPaths.length > 0) {
    // ⛳ THE ORGANISER'S DOOR. Already under `edit-requests/<creator>/…`, so
    // there is nothing to read and nothing to copy — `verifyIngredientObjects`
    // below re-asserts ownership per key before any I/O.
    paths = input.assetPaths;
  } else {
    if (!input.videoId) {
      // Neither door. Only reachable from a caller that forgot to pass either,
      // and the route refuses this shape first (`AUTO_EDIT_WITHOUT_MATERIAL`).
      return {
        ok: false,
        message:
          "There was no material to hand the editors. Send this from the planner row.",
      };
    }
    // ── The clip, re-proven as THIS creator's. ─────────────────────────────
    // The caller already filtered on ownership; this is the read that gets the
    // storage key, and keeping the `userId` term in it means a future caller that
    // forgets to filter still cannot copy someone else's object.
    let video: { storagePath: string | null } | null = null;
    try {
      video = await prisma.video.findFirst({
        where: { id: input.videoId, userId: input.creatorUserId },
        select: { storagePath: true },
      });
    } catch (err) {
      console.error("[batch-edit-assign] video read failed:", input.videoId, err);
      return { ok: false, message: "Couldn't read this clip. Send it from the planner row instead." };
    }

    const source = video?.storagePath?.trim();
    if (!source) {
      // A Video row with no stored object — a Drive import that failed after the
      // row was minted, or a presigned upload that never completed.
      return {
        ok: false,
        message:
          "This clip isn't in storage yet, so there was nothing to hand the editor. Send it from the planner row once it finishes.",
      };
    }

    // ── The copy. Server-side, inside the bucket, into the guarded namespace. ──
    const filename = sanitizeIngredientFilename(source.split("/").pop() ?? "clip.mp4");
    const destination = `${editRequestAssetPrefix(input.creatorUserId)}${createId()}/${filename}`;
    try {
      await copyStorageObject(source, destination);
    } catch (err) {
      console.error("[batch-edit-assign] copy failed:", input.videoId, err);
      return {
        ok: false,
        message: "Couldn't hand this clip to the editors. Send it from the planner row.",
      };
    }
    paths = [destination];
    ourCopies = [destination];
  }

  // ── The EXISTING verification. Every recorded field comes from HeadObject. ──
  // GUARDED, because the docblock's "NEVER THROWS" was false: this makes a
  // HeadObject call per key and the storage client throws on a transport error.
  // Nothing has been charged at this point, so a throw is an ordinary refusal.
  let verified: Awaited<ReturnType<typeof verifyIngredientObjects>>;
  try {
    verified = await verifyIngredientObjects(input.creatorUserId, paths);
  } catch (err) {
    console.error("[batch-edit-assign] ingredient verification failed:", input.videoId, err);
    await discardIngredientObjects(
      ourCopies,
      "batch edit assign verification threw",
      input.creatorUserId,
    ).catch(() => {});
    return {
      ok: false,
      message: "Couldn't hand this clip to the editors. Send it from the planner row.",
    };
  }
  if (!verified.ok) {
    // `verifyIngredientObjects` already deleted the copy for the MIME and size
    // refusals; this covers the ones it leaves behind (a HeadObject that came
    // back empty). Deleting twice is a no-op, leaking is not.
    await discardIngredientObjects(ourCopies, `batch edit assign refused (${verified.reason})`, input.creatorUserId);
    return { ok: false, message: verified.message };
  }

  // ⚠️ THE ONE CALL THAT SPENDS MONEY, AND THE ONE WHOSE THROW IS AMBIGUOUS.
  // `createEditRequest` debits 4 EDIT credits INSIDE the transaction that
  // creates the row, so a rejection here can mean either "nothing happened" or
  // "it committed and the ack was lost". Guessing "nothing happened" is how the
  // creator pays twice: the recovery is the planner row's own "Send this to an
  // editor", which would raise a SECOND request for the same clip.
  //
  // So the ambiguity is RESOLVED rather than assumed — the row we just created
  // is the link target, so asking whether an `EditRequest` points at it answers
  // the question the exception could not.
  let result: Awaited<ReturnType<typeof createEditRequest>>;
  try {
    result = await createEditRequest({
    creatorUserId: input.creatorUserId,
    plan: input.plan,
    referenceVideoId: input.referenceVideoId,
    // NULL, and deliberately: the batch's reference is a link the creator
    // pasted, not a row in `TrendVideo` / `PublicCreatorVideo`. The editor
    // board renders a bare `referenceVideoId` as a hyperlink when it is a URL
    // (components/editor/EditorMarketplaceBoard.tsx), which is exactly this
    // shape.
    referenceVideoType: null,
    referenceVideoSnapshot: null,
    brandId: input.brandId,
    campaignId: input.campaignId,
    caption: input.caption,
    // The batch's ONE brief. Owner, 2026-08-12: the organiser exists so the
    // editor knows which clips belong to which video — the notes say what to do
    // with them. Optional; `EditRequest.notes` already reaches the editor board.
    notes: input.notes ?? null,
    assets: verified.assets,
    scheduledPostId: input.scheduledPostId,
    batchGroupId: input.batchGroupId ?? null,
    // The owner's "auto editing" — the HUMAN editing service. TRUE is what puts
    // the row under the publish gates (lib/posts/edit-gates.ts), which is the
    // whole point of assigning a clip rather than merely planning it.
      autoEdit: true,
    });
  } catch (err) {
    console.error("[batch-edit-assign] createEditRequest threw:", input.videoId, err);
    // Did it commit? `scheduledPostId` is this request's link column and the
    // post was minted moments ago by this same batch item, so anything pointing
    // at it IS the request this call raised — and its 4 credits are spent.
    const committed = await prisma.editRequest
      .findFirst({
        where: { scheduledPostId: input.scheduledPostId },
        select: { id: true },
      })
      .catch(() => null);
    if (committed) return { ok: true, editRequestId: committed.id };

    await discardIngredientObjects(
      ourCopies,
      "batch edit assign threw with no request committed",
      input.creatorUserId,
    ).catch(() => {});
    return {
      ok: false,
      message: "Couldn't hand this clip to the editors. Send it from the planner row.",
    };
  }

  if (!result.ok) {
    // Refused AFTER the copy, so its bytes now reference nothing. Same
    // discard-on-refusal the submit route performs, for the same reason.
    // `ourCopies` is EMPTY on the organiser's door — see the header: that
    // material is the creator's own staged upload and a refused group must
    // stay re-assignable, not be emptied for them.
    await discardIngredientObjects(ourCopies, `batch edit assign refused (${result.reason})`, input.creatorUserId);
    return { ok: false, message: result.message };
  }

  return { ok: true, editRequestId: result.editRequestId };
}
