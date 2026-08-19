/**
 * lib/editing/requests.ts - THE EDIT-REQUEST DOMAIN LAYER.
 *
 * "Auto editing" is the HUMAN editing loop, in the owner's words: the editor
 * gets the video, edits it, and gives it back to the creator. This module owns
 * the three creator-driven transitions of that loop:
 *
 *   createEditRequest          - send a brief plus material to my editor.
 *   requestEditRevision        - reject the delivered cut and ask for a remake.
 *   cancelEditRequestByCreator - withdraw a request the editor has not
 *                                delivered on.
 *
 * ==== PORTED FROM V2 `lib/editor/requests.ts` (2567 lines). WHAT WAS CUT ====
 * V2's module is mostly a MARKETPLACE: a global pool any approved editor may
 * claim from, a 4-credit debit per request, editor earnings, refunds, a trial
 * subsidy ledger, and an admin escalation queue. None of that crosses.
 *
 *   - THE CREDIT DEBIT. `debitCreditsInTx`, `editRequestChargeKey`,
 *     `EDIT_REQUEST_REF_TYPE`, `creditsCharged`, `CREDIT_TX_OPTIONS`. There are
 *     no credits on main and the schema port dropped the column.
 *   - THE REFUND PATH. `refundEditRequestCredits`, `editRequestRefundKey`,
 *     `refundedAt`. Nothing was charged, so nothing is refunded. `withdraw`
 *     therefore returns no `refundedCredits`.
 *   - THE TRIAL SUBSIDY. `assertTrialEditBudget`, `acquireTrialSubsidyLock`,
 *     `trialSubsidised`. That was the bound on Ripple paying a human editor
 *     `EDITOR_PAY_RATE_CENTS_V3` for a $0-revenue account. Editor pay is
 *     marketplace accounting.
 *   - THE POOL. `claimEditRequest`, `releaseEditRequestByEditor`,
 *     `repoolLateEditRequest`, `refundLateEditRequest`,
 *     `escalateEditRequestByEditor`, `EDITOR_MAX_ACTIVE_CLAIMS`, the capacity
 *     lock. On main the editor is the ASSIGNED editor (`EditorAssignment`), so
 *     there is nothing to claim from and nothing to re-pool into. See
 *     "STATUS ON MAIN" below.
 *   - THE PLAN GATE. `isEditRequestEligiblePlan`, `EDIT_REQUEST_ELIGIBLE_PLANS`,
 *     `isEditingSurfaceHiddenForPlan` and every LITE branch. Main's gate is
 *     `resolveSendClipsAccess` / `canSeeAutoEditingUi`: an assigned editor.
 *   - THE DISCORD GATE. V2 required marketplace editors and creators to share a
 *     Discord server. An assigned editor is already a colleague.
 *   - `deliverEditRequest`. That is the EDITOR side and belongs to the editor
 *     route unit, not to this creator-facing one.
 *
 * ==== STATUS ON MAIN ========================================================
 * The schema keeps V2's four-state string (AVAILABLE | CLAIMED | DELIVERED |
 * CANCELLED) and a DB CHECK bounds it, so this module does not narrow it. But
 * on main a fresh request stays AVAILABLE with `editorUserId` NULL, because
 * WHO edits it is not stored per-row: it is `EditorAssignment`, read at query
 * time, exactly as main's existing editor workspace already scopes itself
 * (`requireEditor().creatorUserIds`). Stamping an editor id at create would be
 * a second copy of a fact `EditorAssignment` already owns, and the two drift
 * the moment a creator is reassigned.
 *
 * That is also why `cancelEditRequestByCreator` gates on AVAILABLE rather than
 * on "unclaimed": on main AVAILABLE means "the editor has not delivered", which
 * is the state a withdrawal is safe in.
 */
import { createHash } from "node:crypto";
import { createId } from "@paralleldrive/cuid2";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { EDITOR_HOLD_PHASE } from "@/lib/posts/editor-hold";
import {
  editRequestBlockerMessage,
  ingredientKindFromMime,
  MAX_INGREDIENT_TOTAL_BYTES,
} from "@/lib/editing/ingredients";

/** The request lifecycle. CHECK-constrained in the DB to exactly these four. */
export const EDIT_REQUEST_STATUS = {
  AVAILABLE: "AVAILABLE",
  CLAIMED: "CLAIMED",
  DELIVERED: "DELIVERED",
  CANCELLED: "CANCELLED",
} as const;

export type EditRequestStatus =
  (typeof EDIT_REQUEST_STATUS)[keyof typeof EDIT_REQUEST_STATUS];

/** Why a request was cancelled. Drives the creator-facing copy. */
export const EDIT_REQUEST_CANCEL_REASON = {
  /** Nobody picked it up inside the window. */
  CLAIM_TIMEOUT: "CLAIM_TIMEOUT",
  /** Picked up, then went stale without a delivery. */
  DELIVERY_TIMEOUT: "DELIVERY_TIMEOUT",
  /** The creator withdrew it. */
  CREATOR: "CREATOR",
} as const;

/**
 * How long an editor has to pick a request up, and how long to deliver once
 * they have. `claimDeadlineAt` is NOT NULL in the schema, so one of these is
 * always written.
 *
 * Owner, on the delivery window: "editors should only take 24 hours to get a
 * vid back to you". Nothing on main SWEEPS these yet - there is no cron in this
 * unit - so today they are the honest stored deadline a queue view can sort and
 * badge on, not an enforcement mechanism. A sweep can be added against the
 * `[status, claimDeadlineAt]` / `[status, deliveryDeadlineAt]` indexes the
 * schema port already carries.
 */
export const EDIT_REQUEST_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
export const EDIT_REQUEST_DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

// ===========================================================================
// STORAGE PATHS
// ===========================================================================

/**
 * ⚠️ THE INGREDIENT PREFIX GUARD IS GONE, AND ITS JOB IS DONE BETTER.
 *
 * `EDIT_REQUEST_ASSET_PREFIX` / `isOwnedEditRequestAssetPath` existed because
 * the submit payload named RAW STORAGE KEYS, so a creator could otherwise
 * attach another user's object to a request and have it handed to an editor.
 * The submit contract no longer carries storage keys at all: it carries `Video`
 * row ids, and `resolveOwnedVideoAssets` below proves ownership with
 * `userId` in the `where` clause. A row that is not this creator's own matches
 * nothing, which is a stronger statement than any string test on a path.
 *
 * The DELIVERY side lost its prefix guard for the same reason: the editor
 * delivers a `Video` id, and the stored `deliveredAssetPath` is that row's
 * server-owned `storagePath`, never a client string.
 */

/** How long a signed ingredient/delivery URL lives. Long enough to start a
 *  download of a large cut, short enough that a leaked URL expires. */
export const EDIT_REQUEST_ASSET_URL_TTL_SECONDS = 15 * 60;

// ===========================================================================
// SUBMIT
// ===========================================================================

/** Browser-minted submit key, so a double-click creates one request. */
export const EDIT_REQUEST_CLIENT_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function normalizeEditRequestClientKey(
  raw: string | null | undefined,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || !EDIT_REQUEST_CLIENT_KEY_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * A DETERMINISTIC request id derived from the creator and their submit key, so
 * a retried POST collides on the PRIMARY KEY rather than creating a second job.
 *
 * The creator id is part of the input, so one creator's key can never collide
 * with another's, and the id is opaque to the client.
 */
export function editRequestIdFromClientKey(
  creatorUserId: string,
  clientKey: string,
): string {
  // ⚠️ HASHED, NOT TRUNCATED. This used to be
  //     Buffer.from(`${creatorUserId}:${clientKey}`).toString("base64url").slice(0, 40)
  // and a cuid creator id plus the ":" already fills ~35 of those 40 base64
  // characters, so only about FOUR characters of the submit key survived. Two
  // unrelated sends collided on the derived primary key, the second was
  // reported back as `duplicate: true`, the route answered 200, and the form
  // cleared - the creator's second job silently never existed. A digest reads
  // the WHOLE key and is fixed-length by construction.
  const digest = createHash("sha256")
    .update(`${creatorUserId}:${clientKey}`)
    .digest("base64url")
    .slice(0, 40);
  return `er_${digest}`;
}

/**
 * `Video` ids -> `EditRequestAsset` rows, or `null` when any id is not this
 * creator's own. Every recorded field comes from the `Video` row that main's
 * uploader already verified, so nothing here is a client claim.
 */
export async function resolveOwnedVideoAssets(
  creatorUserId: string,
  videoIds: readonly string[],
): Promise<Array<{
  kind: string;
  storagePath: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}> | null> {
  const ids = [...new Set(videoIds.map((v) => v.trim()).filter(Boolean))];
  if (ids.length === 0) return [];

  const rows = await prisma.video.findMany({
    where: { id: { in: ids }, userId: creatorUserId },
    select: {
      id: true,
      filename: true,
      storagePath: true,
      sizeBytes: true,
      mimeType: true,
    },
  });
  // Any id that did not come back is either someone else's or does not exist.
  if (rows.length !== ids.length) return null;

  return rows.map((row) => ({
    kind: ingredientKindFromMime(row.mimeType) ?? "VIDEO",
    storagePath: row.storagePath,
    filename: row.filename,
    contentType: row.mimeType,
    // `Video.sizeBytes` is a BigInt column; `EditRequestAsset.sizeBytes` is an
    // Int. Clamped rather than cast, so an absurd stored value cannot overflow.
    sizeBytes: Number(
      row.sizeBytes > BigInt(Number.MAX_SAFE_INTEGER)
        ? BigInt(Number.MAX_SAFE_INTEGER)
        : row.sizeBytes,
    ),
  }));
}

export interface CreateEditRequestInput {
  creatorUserId: string;
  /** Proven by the caller via `resolveSendClipsAccess`. */
  hasAssignedEditor: boolean;
  referenceVideoId: string;
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoSnapshot?: Prisma.InputJsonValue | null;
  /** Denormalised org, from the chosen campaign. Proven by the caller. */
  brandId?: string | null;
  /** Proven to belong to the creator by the caller. */
  campaignId?: string | null;
  title?: string | null;
  caption?: string | null;
  notes?: string | null;
  /**
   * `Video` row ids from main's one client uploader. Ownership is proven HERE,
   * not by the caller: `resolveOwnedVideoAssets` re-reads them with
   * `userId: creatorUserId` in the `where`.
   */
  videoIds?: readonly string[];
  /** Proven to belong to the creator by the caller, or null. */
  scheduledPostId?: string | null;
  autoEdit: boolean;
  clientKey?: string | null;
}

export type CreateEditRequestResult =
  | { ok: true; editRequestId: string; duplicate: boolean }
  | {
      ok: false;
      status: 400 | 403;
      reason:
        | "NO_ASSIGNED_EDITOR"
        | "NO_REFERENCE_VIDEO"
        | "AUTO_EDIT_WITHOUT_MATERIAL"
        | "INVALID_ASSET_PATH"
        | "REQUEST_TOO_LARGE";
      message: string;
    };

/**
 * Create one edit request plus its ingredient rows, atomically.
 *
 * THIS IS THE AUTHORITY. `evaluateEditRequestReadiness` refuses obviously
 * doomed submissions one layer up, before HEAD calls are spent on S3, but it
 * decides nothing: the checks below run again here because a route is not the
 * only way a request can be created and a predicate a caller can forget to call
 * is not a gate.
 */
export async function createEditRequest(
  input: CreateEditRequestInput,
): Promise<CreateEditRequestResult> {
  // (1) THE EDITOR GATE, first. With no assigned editor the request reaches
  // nobody: there is no pool on main for it to fall back into.
  if (!input.hasAssignedEditor) {
    return {
      ok: false,
      status: 403,
      reason: "NO_ASSIGNED_EDITOR",
      message:
        "You do not have an editor assigned yet, so there is nobody to send this to.",
    };
  }

  // (2) THE REFERENCE VIDEO IS REQUIRED, server-side. The DB enforces it too
  // (NOT NULL plus a non-blank CHECK). This is the friendly half.
  const referenceVideoId = (input.referenceVideoId ?? "").trim();
  if (!referenceVideoId) {
    return {
      ok: false,
      status: 400,
      reason: "NO_REFERENCE_VIDEO",
      message:
        "Attach a reference video before sending this request to your editor.",
    };
  }

  // (2a) AN EDITOR JOB NEEDS SOMETHING TO EDIT.
  //
  // The MIRROR (material with `autoEdit` off) is deliberately NOT enforced
  // here: that is the shape a stale browser tab produces, and the route
  // refuses it. Refusing it in the domain layer as well would make an
  // otherwise-persistable row unconstructible by a future backfill.
  if (input.autoEdit === true && (input.videoIds?.length ?? 0) === 0) {
    return {
      ok: false,
      status: 400,
      reason: "AUTO_EDIT_WITHOUT_MATERIAL",
      message:
        "Add at least one clip, photo or sound effect: an editor needs material to cut from.",
    };
  }

  // (2b) INGREDIENT OWNERSHIP, PROVEN IN THE DATABASE. Every id must resolve to
  // a `Video` row belonging to THIS creator. An id that is not theirs matches
  // nothing and the whole submit is refused rather than quietly dropping a
  // clip: a request missing a clip the creator staged is a request the editor
  // cuts wrong.
  const assets = await resolveOwnedVideoAssets(
    input.creatorUserId,
    input.videoIds ?? [],
  );
  if (assets === null) {
    return {
      ok: false,
      status: 400,
      reason: "INVALID_ASSET_PATH",
      message:
        "One of the clips could not be verified. Re-upload your clips and try again.",
    };
  }

  // (2c) THE TOTAL-BYTES CAP, ENFORCED HERE AND NOWHERE ELSE.
  //
  // `MAX_INGREDIENT_TOTAL_BYTES` was dead: the route passes `ingredientBytes:
  // 0` into `evaluateEditRequestReadiness` (it has only ids at that point, not
  // sizes), and this function never summed them, so ten clips of 500 MB each
  // were accepted. The sizes are known HERE, on the `Video` rows the database
  // just proved belong to this creator, which is the only place the number can
  // be trusted rather than claimed.
  const totalBytes = assets.reduce((sum, a) => sum + a.sizeBytes, 0);
  if (totalBytes > MAX_INGREDIENT_TOTAL_BYTES) {
    return {
      ok: false,
      status: 400,
      reason: "REQUEST_TOO_LARGE",
      message: editRequestBlockerMessage("REQUEST_TOO_LARGE"),
    };
  }

  const clientKey = normalizeEditRequestClientKey(input.clientKey);
  const editRequestId = clientKey
    ? editRequestIdFromClientKey(input.creatorUserId, clientKey)
    : createId();
  const now = new Date();
  const claimDeadlineAt = new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS);

  if (clientKey) {
    const existing = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: { id: true, creatorUserId: true },
    });
    // The `creatorUserId` term matters: the id is derived from the creator, so
    // a mismatch is impossible today, but a replay must never return another
    // account's request id.
    if (existing && existing.creatorUserId === input.creatorUserId) {
      return { ok: true, editRequestId: existing.id, duplicate: true };
    }
  }

  try {
    await prisma.editRequest.create({
      data: {
        id: editRequestId,
        creatorUserId: input.creatorUserId,
        brandId: input.brandId ?? null,
        campaignId: input.campaignId ?? null,
        referenceVideoId,
        referenceVideoType: input.referenceVideoType ?? null,
        ...(input.referenceVideoSnapshot != null
          ? { referenceVideoSnapshot: input.referenceVideoSnapshot }
          : {}),
        title: input.title ?? null,
        caption: input.caption ?? null,
        notes: input.notes ?? null,
        scheduledPostId: input.scheduledPostId ?? null,
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        claimDeadlineAt,
        ...(assets.length > 0 ? { assets: { create: assets } } : {}),
      },
      select: { id: true },
    });
  } catch (err) {
    // The derived-id collision: two submissions with the same client key raced
    // and this one lost. A replay is a success, not a conflict.
    if (
      clientKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const raced = await prisma.editRequest.findUnique({
        where: { id: editRequestId },
        select: { id: true, creatorUserId: true },
      });
      if (raced && raced.creatorUserId === input.creatorUserId) {
        return { ok: true, editRequestId: raced.id, duplicate: true };
      }
    }
    throw err;
  }

  return { ok: true, editRequestId, duplicate: false };
}

// ===========================================================================
// WITHDRAW
// ===========================================================================

export type CancelEditRequestResult =
  | { ok: true }
  | { ok: false; status: 404 | 409; message: string };

/**
 * The creator withdraws a request their editor has not delivered on.
 *
 * An atomic compare-and-set on (id, creatorUserId, status=AVAILABLE). The
 * `creatorUserId` term IS the IDOR guard: naming someone else's request id
 * matches zero rows, and the miss is reported as a 404 so the id's existence is
 * never confirmed to a caller probing at random.
 *
 * NO REFUND, because nothing was charged. V2 called `refundEditRequestCredits`
 * here and returned `refundedCredits`; credits do not exist on main.
 */
export async function cancelEditRequestByCreator(
  editRequestId: string,
  creatorUserId: string,
  reason: { reasonCode?: string | null; reasonNote?: string | null } = {},
): Promise<CancelEditRequestResult> {
  const cancelled = await prisma.editRequest.updateMany({
    where: {
      id: editRequestId,
      creatorUserId,
      status: EDIT_REQUEST_STATUS.AVAILABLE,
    },
    data: {
      status: EDIT_REQUEST_STATUS.CANCELLED,
      cancelledAt: new Date(),
      cancelReason: EDIT_REQUEST_CANCEL_REASON.CREATOR,
      deliveryDeadlineAt: null,
    },
  });

  if (cancelled.count === 0) {
    const row = await prisma.editRequest.findFirst({
      where: { id: editRequestId, creatorUserId },
      select: { status: true },
    });
    if (!row) return { ok: false, status: 404, message: "Request not found." };
    return {
      ok: false,
      status: 409,
      message: "This request has already moved on and can no longer be withdrawn.",
    };
  }

  // AFTER the CAS, and only when THIS call flipped the row: `count === 0`
  // returned above, so a second withdraw cannot append a second reason and one
  // request cannot carry three contradictory explanations from three
  // double-clicks.
  const reasonCode = (reason.reasonCode ?? "").trim();
  if (reasonCode) {
    await prisma.editRequestIssue
      .create({
        data: {
          editRequestId,
          kind: "CREATOR_CANCEL",
          actorUserId: creatorUserId,
          reasonCode,
          reasonNote: (reason.reasonNote ?? "").trim() || null,
        },
      })
      // Best-effort. Losing an OPTIONAL reason must never turn a successful
      // withdrawal into an error the creator sees.
      .catch(() => undefined);
  }

  return { ok: true };
}

// ===========================================================================
// REMAKE
// ===========================================================================

/** The creator's remake note is stored verbatim; this is only a sanity bound. */
export const EDIT_REVISION_NOTE_MAX = 5000;

/** Bound on a withdraw/issue note. */
export const EDIT_REQUEST_ISSUE_NOTE_MAX = 2000;

/**
 * Sentinel that unwinds the revision transaction when the compare-and-set
 * loses. It exists so the rollback and the HTTP status are decided in two
 * different places: inside the transaction a `return` COMMITS, and only a throw
 * discards the revision row already inserted.
 */
class RevisionRaceLost extends Error {
  constructor() {
    super("edit request moved before the revision could be applied");
    this.name = "RevisionRaceLost";
  }
}

export type RequestEditRevisionResult =
  | { ok: true; revisionNumber: number; deliveryDeadlineAt: Date }
  | { ok: false; status: 400 | 404 | 409; message: string };

/**
 * DELIVERED goes back to AVAILABLE, with the creator's feedback recorded and
 * the rejected cut preserved.
 *
 * Owner: "revisions dont cost money for editors so yes unlimited free
 * revisions". There is no maximum round, no counter to exhaust and no branch
 * that refuses a twentieth revision. `revisionNumber` is allocated from
 * `count + 1` purely so the history is ORDERED and addressable.
 *
 * V2 flipped DELIVERED to CLAIMED so the SAME pool editor kept the job. On main
 * the job never left the assigned editor in the first place, so AVAILABLE is
 * the same fact: "your editor owes you a cut". A fresh `deliveryDeadlineAt` is
 * set from the delivery window.
 *
 * ATOMIC, AND CORRECT UNDER A DOUBLE-CLICK. The status flip and the revision
 * insert commit as ONE transaction. The flip is a compare-and-set on
 * `status: DELIVERED` (so only one of two racing calls moves it) AND the insert
 * hits `@@unique([editRequestId, revisionNumber])` (so even if both read the
 * same count, one gets a P2002). Two independent guards, because a double-click
 * producing two round-2 rows would make the history unreadable.
 */
export async function requestEditRevision(
  editRequestId: string,
  creatorUserId: string,
  note: string,
): Promise<RequestEditRevisionResult> {
  const trimmed = (note ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 400,
      message: "Tell your editor what to change before asking for a remake.",
    };
  }
  if (trimmed.length > EDIT_REVISION_NOTE_MAX) {
    return {
      ok: false,
      status: 400,
      message: `Keep your notes under ${EDIT_REVISION_NOTE_MAX} characters.`,
    };
  }

  const now = new Date();

  try {
    return await prisma.$transaction<RequestEditRevisionResult>(async (tx) => {
      // (a) Read the row we are about to reject, SCOPED TO ITS OWNER. The
      // `creatorUserId` term is the IDOR guard: naming someone else's request
      // id must not reveal that it exists, let alone reject its delivery.
      const row = await tx.editRequest.findFirst({
        where: { id: editRequestId, creatorUserId },
        select: {
          status: true,
          deliveredAssetPath: true,
          // Needed to UNHOOK the rejected cut from the planner — see (e).
          scheduledPostId: true,
        },
      });
      if (!row) {
        return { ok: false, status: 404, message: "Request not found." };
      }
      if (row.status !== EDIT_REQUEST_STATUS.DELIVERED) {
        return {
          ok: false,
          status: 409,
          message: "There is no delivered cut on this job to ask for changes on.",
        };
      }

      // (b) The round number. Counted inside the transaction; the unique index
      // is what actually makes it safe.
      const revisionNumber =
        (await tx.editRequestRevision.count({ where: { editRequestId } })) + 1;

      // (c) Record the feedback FIRST, keeping the cut we are about to unhook.
      await tx.editRequestRevision.create({
        data: {
          editRequestId,
          revisionNumber,
          note: trimmed,
          requestedByUserId: creatorUserId,
          supersededAssetPath: row.deliveredAssetPath,
        },
      });

      // (d) The compare-and-set.
      const deliveryDeadlineAt = new Date(
        now.getTime() + EDIT_REQUEST_DELIVERY_WINDOW_MS,
      );
      const flipped = await tx.editRequest.updateMany({
        where: {
          id: editRequestId,
          creatorUserId,
          status: EDIT_REQUEST_STATUS.DELIVERED,
        },
        data: {
          status: EDIT_REQUEST_STATUS.AVAILABLE,
          // The rejected cut lives on in the revision row, so clearing these is
          // not a loss. It is what stops the page offering a download of a
          // video the creator has just rejected.
          deliveredAssetPath: null,
          deliveredAt: null,
          deliveryNote: null,
          deliveryDeadlineAt,
        },
      });
      if (flipped.count === 0) {
        // THROW, NEVER `return`. Another call won the race between (a) and (d),
        // so the revision row created in (c) must not survive. A `return` here
        // COMMITS the transaction, recording feedback against a request that
        // was never sent back.
        throw new RevisionRaceLost();
      }

      // (e) UNHOOK THE REJECTED CUT FROM THE PLANNER.
      //
      // Without this the creator publishes the exact cut they just rejected.
      // The sequence is ordinary: add the delivery to the planner
      // (`editedVideoId = V`, phase FEEDBACK), press "Use this video" so the
      // hold releases and `videoId = V` goes live, then watch it back, dislike
      // it and ask for a remake here. Flipping the EditRequest back to
      // AVAILABLE said nothing to the ScheduledPost, which still carried V and
      // published it at its scheduled time with no warning.
      //
      // Both pointers are cleared, and BOTH `where` clauses pin the exact video
      // id: `videoId` on a composer-raised row holds the creator's OWN raw
      // footage, and clearing that would destroy work this call has no business
      // touching. A row that never adopted this cut matches neither update.
      //
      // THE PHASE GOES BACK TO EDITING, and that half is not tidiness. On a
      // COMPOSER-raised row `videoId` holds the creator's own raw clips and
      // must survive, so clearing `editedVideoId` alone released
      // `hasUnacceptedEdit` and handed the publish path a SCHEDULED row with
      // raw footage in it — the exact defect lib/posts/editor-hold.ts exists to
      // stop, re-opened one step later. `creativePhase: "EDITING"` is reason 1
      // of that hold, and it is the documented way out of reason 2 ("way out 3:
      // REQUEST_REVISION -> back to reason 1"), because a remake IS the row
      // being out at the editor again.
      //
      // `videoId: null` is what stops the publish on a STANDALONE row, which
      // never had raw footage of its own — the publish path requires a non-null
      // `videoId` — so the post reverts to waiting for the next cut. The creator re-adopts the remake through
      // the same "Add to planner" -> "Use this video" pair, and
      // `addDeliveryToPlanner` fills the now-empty `editedVideoId` on THIS same
      // row rather than minting a second one.
      if (row.scheduledPostId && row.deliveredAssetPath) {
        const rejected = await tx.video.findUnique({
          where: { storagePath: row.deliveredAssetPath },
          select: { id: true },
        });
        if (rejected) {
          await tx.scheduledPost.updateMany({
            where: {
              id: row.scheduledPostId,
              userId: creatorUserId,
              editedVideoId: rejected.id,
            },
            data: {
              editedVideoId: null,
              editorDeliveredAt: null,
              creativePhase: EDITOR_HOLD_PHASE,
            },
          });
          await tx.scheduledPost.updateMany({
            where: {
              id: row.scheduledPostId,
              userId: creatorUserId,
              videoId: rejected.id,
            },
            data: { videoId: null, creativePhase: EDITOR_HOLD_PHASE },
          });
        }
      }

      return { ok: true, revisionNumber, deliveryDeadlineAt };
    });
  } catch (err) {
    if (err instanceof RevisionRaceLost) {
      return {
        ok: false,
        status: 409,
        message: "This job has already moved on. Reload and try again.",
      };
    }
    // The @@unique collision: two rejections raced and this one lost. A
    // legitimate concurrent-use outcome, not a fault, so a 409 and not a 500.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return {
        ok: false,
        status: 409,
        message: "You have already asked for changes on this cut.",
      };
    }
    throw err;
  }
}
