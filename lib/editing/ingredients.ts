/**
 * lib/editing/ingredients.ts - INGREDIENT RULES + THE ONE SUBMIT PREDICATE.
 *
 * PURE ON PURPOSE. No Prisma, no S3, no `next/*`, no React, so the browser and
 * the route handlers import the SAME function. The predicate that enables the
 * Submit button and the predicate the server enforces must not be two
 * implementations of one rule.
 *
 * PORTED FROM V2 `lib/editor/ingredients.ts`. What was cut, and why:
 *   - `PLAN_NOT_ELIGIBLE` / `planEligible`. V2 gated editing on PRO/MAX/ULTRA
 *     and hid it from LITE. There is no LITE plan on main, and main already
 *     owns the real predicate: an ASSIGNED EDITOR
 *     (`canSeeAutoEditingUi`, `resolveSendClipsAccess`). Replaced by
 *     `NO_ASSIGNED_EDITOR`.
 *   - `INSUFFICIENT_CREDITS` / `creditMetered` / `balanceCredits` /
 *     `requiredCredits` / `shortfallCredits`. Credits do not exist on main.
 *   - `TRIAL_EDIT_LIMIT` / `trialEditsRemaining`. That was the bound on
 *     Ripple's SUBSIDY of a paid human editor for a $0-revenue trial account,
 *     which is editor-pay accounting. Cut with the rest of the money.
 *
 * What survived is every rule that is about the WORK rather than the money.
 */

/** Ingredient categories. Mirrors `EditRequestAsset.kind`. */
export const INGREDIENT_KINDS = ["IMAGE", "VIDEO", "AUDIO"] as const;

export type IngredientKind = (typeof INGREDIENT_KINDS)[number];

/**
 * THE MIME ALLOWLIST.
 *
 * An allowlist, never a denylist, and never a `startsWith("image/")` prefix
 * test: `image/svg+xml` is a scriptable document that happens to start with
 * `image/`, and handing one to an editor's browser is stored XSS. It is
 * deliberately absent below.
 */
export const INGREDIENT_MIME_KINDS: Readonly<Record<string, IngredientKind>> =
  Object.freeze({
    // Images
    "image/jpeg": "IMAGE",
    "image/png": "IMAGE",
    "image/webp": "IMAGE",
    "image/gif": "IMAGE",
    "image/avif": "IMAGE",
    "image/heic": "IMAGE",
    "image/heif": "IMAGE",
    // Video
    "video/mp4": "VIDEO",
    "video/quicktime": "VIDEO",
    "video/webm": "VIDEO",
    "video/x-msvideo": "VIDEO",
    "video/x-matroska": "VIDEO",
    // Sound effects / music beds
    "audio/mpeg": "AUDIO",
    "audio/mp4": "AUDIO",
    "audio/aac": "AUDIO",
    "audio/wav": "AUDIO",
    "audio/x-wav": "AUDIO",
    "audio/ogg": "AUDIO",
    "audio/webm": "AUDIO",
    "audio/flac": "AUDIO",
  });

/** The `accept` attribute for a file input. Derived, so picker and server
 *  allowlist cannot drift. */
export const INGREDIENT_ACCEPT_ATTRIBUTE =
  Object.keys(INGREDIENT_MIME_KINDS).join(",");

/**
 * PER-FILE SIZE CAP, by kind. VIDEO's 500 MB is the figure both existing
 * upload paths on main already use (`app/api/videos/presign/route.ts`), so an
 * ingredient video and a post video share one limit rather than two that drift.
 */
export const MAX_INGREDIENT_BYTES: Readonly<Record<IngredientKind, number>> =
  Object.freeze({
    IMAGE: 25 * 1024 * 1024,
    VIDEO: 500 * 1024 * 1024,
    AUDIO: 50 * 1024 * 1024,
  });

/** PER-REQUEST FILE-COUNT CAP. A working ceiling: an edit brief is a handful
 *  of clips plus a couple of stills and a sound effect. It exists so a scripted
 *  client cannot attach ten thousand rows to one request. */
export const MAX_INGREDIENTS_PER_REQUEST = 10;

/** PER-REQUEST TOTAL BYTES. Without it, ten files each individually under the
 *  500 MB video cap total 5 GB for one request. */
export const MAX_INGREDIENT_TOTAL_BYTES = 1024 * 1024 * 1024;

/** Longest stored filename (display only, the KEY is server-derived). */
export const MAX_INGREDIENT_FILENAME_LENGTH = 120;

/** Look up a kind, or `null` if the MIME type is not allowlisted. */
export function ingredientKindFromMime(
  contentType: string | null | undefined,
): IngredientKind | null {
  if (!contentType) return null;
  // Strip any `; charset=...` parameter and normalise case before the lookup.
  // Browsers do send `audio/webm;codecs=opus`, and an exact-match allowlist
  // that ignored that would reject a legitimate recording.
  const bare = contentType.split(";")[0]!.trim().toLowerCase();
  return INGREDIENT_MIME_KINDS[bare] ?? null;
}

/** The per-file cap for a kind. */
export function maxIngredientBytesForKind(kind: IngredientKind): number {
  return MAX_INGREDIENT_BYTES[kind];
}

/**
 * Make a client filename safe to embed in a storage key AND to store.
 *
 * The constraints are not cosmetic: `isOwnedEditRequestAssetPath` REFUSES any
 * path containing `..`, `\`, or a SPACE, so a name that survived unsanitised
 * would mint a key the domain layer then rejects at submit time. That is an
 * upload that succeeds and a request that cannot be sent.
 */
export function sanitizeIngredientFilename(raw: string): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    // Anything outside this set, spaces included, becomes a dash.
    .replace(/[^A-Za-z0-9._-]/g, "-")
    // `..` is a traversal token to the domain guard even mid-name.
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    // A leading dot would make the object hidden; a leading dash is hostile to
    // CLIs that later handle these files.
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "")
    .slice(0, MAX_INGREDIENT_FILENAME_LENGTH);
  return cleaned.length > 0 ? cleaned : "ingredient";
}

// ===========================================================================
// UPLOAD ADMISSION
// ===========================================================================

export type IngredientUploadRefusal =
  | { ok: false; status: 415; reason: "UNSUPPORTED_TYPE"; message: string }
  | { ok: false; status: 413; reason: "FILE_TOO_LARGE"; message: string }
  | { ok: false; status: 413; reason: "REQUEST_TOO_LARGE"; message: string }
  | { ok: false; status: 400; reason: "TOO_MANY_INGREDIENTS"; message: string };

export type IngredientUploadAdmission =
  | { ok: true; kind: IngredientKind; contentType: string }
  | IngredientUploadRefusal;

/**
 * Decide whether one more file may be uploaded into a request being assembled.
 *
 * `sizeBytes` here is a CLIENT CLAIM and this function knows it. It is used for
 * exactly two things: refusing an obviously-oversized upload BEFORE a URL is
 * minted for it, and computing the exact `Content-Length` that
 * `createIngredientUploadTarget` then BINDS INTO THE SIGNATURE. The stored
 * object's real size is re-read with `headObject` at submit time and that
 * value, never this one, is what reaches the database.
 */
export function admitIngredientUpload(input: {
  contentType: string;
  sizeBytes: number;
  /** Files already staged for this request. */
  existingCount: number;
  /** Bytes already staged for this request. */
  existingBytes: number;
}): IngredientUploadAdmission {
  const kind = ingredientKindFromMime(input.contentType);
  if (!kind) {
    return {
      ok: false,
      status: 415,
      reason: "UNSUPPORTED_TYPE",
      message:
        "That file type is not supported. Add images, videos, or sound effects.",
    };
  }

  if (input.existingCount >= MAX_INGREDIENTS_PER_REQUEST) {
    return {
      ok: false,
      status: 400,
      reason: "TOO_MANY_INGREDIENTS",
      message: `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`,
    };
  }

  if (
    !Number.isInteger(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > maxIngredientBytesForKind(kind)
  ) {
    return {
      ok: false,
      status: 413,
      reason: "FILE_TOO_LARGE",
      message: `${kind.toLowerCase()} ingredients must be under ${formatBytes(
        maxIngredientBytesForKind(kind),
      )}.`,
    };
  }

  if (input.existingBytes + input.sizeBytes > MAX_INGREDIENT_TOTAL_BYTES) {
    return {
      ok: false,
      status: 413,
      reason: "REQUEST_TOO_LARGE",
      message: `All ingredients on one request must total under ${formatBytes(
        MAX_INGREDIENT_TOTAL_BYTES,
      )}.`,
    };
  }

  const bare = input.contentType.split(";")[0]!.trim().toLowerCase();
  return { ok: true, kind, contentType: bare };
}

// ===========================================================================
// THE SUBMIT PREDICATE - ONE FUNCTION, BOTH SIDES
// ===========================================================================

/**
 * Why a request cannot be submitted. ORDERED BY THE ORDER THEY ARE CHECKED,
 * which is load-bearing (see `evaluateEditRequestReadiness`).
 */
export type EditRequestBlocker =
  /** Replaces V2's PLAN_NOT_ELIGIBLE. On main the gate is an assigned editor,
   *  not a plan tier: with no editor a request reaches nobody. */
  | "NO_ASSIGNED_EDITOR"
  | "NO_REFERENCE_VIDEO"
  /** The editor toggle is ON and the tray is empty. */
  | "AUTO_EDIT_WITHOUT_MATERIAL"
  /** Material is staged and the editor toggle is OFF. The other half. */
  | "MATERIAL_WITHOUT_AUTO_EDIT"
  | "TOO_MANY_INGREDIENTS"
  | "REQUEST_TOO_LARGE";

export interface EditRequestReadinessInput {
  /**
   * `resolveSendClipsAccess(userId, brandId).hasAssignedEditor`, resolved by
   * the caller (this module must stay Prisma-free).
   *
   * This is main's own rule, not a new one: `canSeeAutoEditingUi`
   * (lib/editor/send-clips-copy.ts) already says the auto-editing surface is
   * for creators with an assigned editor. V2's plan gate existed because V2
   * had a MARKETPLACE pool that any editor could claim from. There is no pool
   * here, so "who will do this work" has exactly one answer.
   */
  hasAssignedEditor: boolean;
  hasReferenceVideo: boolean;
  ingredientCount: number;
  ingredientBytes: number;
  /**
   * THE EDITOR TOGGLE, `EditRequest.autoEdit`.
   *
   * "Auto editing" is the owner's name for the HUMAN editing service: the
   * editor gets the video, edits it, and gives it back to the creator. It is
   * "auto" from the CREATOR's side, because they do not have to edit.
   *
   * THE PAIRING RUNS BOTH WAYS:
   *   ON with nothing attached  - a job an editor opens and finds empty.
   *   OFF with material staged  - reachable only by staging files and THEN
   *                               flipping the toggle back off. Material handed
   *                               to an editor on a request that does not hold
   *                               the post is the shape the publish holds
   *                               (lib/posts/editor-hold.ts) exist to prevent.
   *
   * REQUIRED, not optional-with-a-default: a defaulted `false` would make every
   * caller that forgot the field silently assert "the creator did not ask for
   * an editor", which is wrong for the surfaces that do ask.
   */
  autoEdit: boolean;
}

export interface EditRequestReadiness {
  canSubmit: boolean;
  blockers: EditRequestBlocker[];
}

/**
 * THE predicate. Called by the page to decide whether Submit is live, and by
 * `POST /api/editing/requests` to decide whether to do any work at all.
 *
 * ORDER IS THE CONTRACT:
 *   1. THE EDITOR. No assigned editor returns IMMEDIATELY with a single
 *      blocker, mirroring `createEditRequest`'s own check order.
 *   2. Then the assembly blockers: reference video, then the material/editor
 *      pairing, then the count and byte caps.
 *
 * This function NEVER reads or writes anything. `canSubmit: true` is permission
 * to ATTEMPT. The server re-runs the real gate inside `createEditRequest`,
 * which is the only authority.
 */
export function evaluateEditRequestReadiness(
  input: EditRequestReadinessInput,
): EditRequestReadiness {
  if (!input.hasAssignedEditor) {
    return { canSubmit: false, blockers: ["NO_ASSIGNED_EDITOR"] };
  }

  const blockers: EditRequestBlocker[] = [];

  if (!input.hasReferenceVideo) blockers.push("NO_REFERENCE_VIDEO");

  // Reported AFTER the reference video because the reference is the harder
  // precondition (NOT NULL in the database), and blockers[0] is what the
  // surfaces render. Telling someone to attach material for a request that can
  // never be persisted would send them to the wrong screen.
  if (input.autoEdit && input.ingredientCount === 0) {
    blockers.push("AUTO_EDIT_WITHOUT_MATERIAL");
  }
  if (!input.autoEdit && input.ingredientCount > 0) {
    blockers.push("MATERIAL_WITHOUT_AUTO_EDIT");
  }

  if (input.ingredientCount > MAX_INGREDIENTS_PER_REQUEST) {
    blockers.push("TOO_MANY_INGREDIENTS");
  }
  if (input.ingredientBytes > MAX_INGREDIENT_TOTAL_BYTES) {
    blockers.push("REQUEST_TOO_LARGE");
  }

  return { canSubmit: blockers.length === 0, blockers };
}

/** The client-facing sentence for a blocker. One place, so the route and the
 *  page cannot word the same refusal two ways. */
export function editRequestBlockerMessage(blocker: EditRequestBlocker): string {
  switch (blocker) {
    case "NO_ASSIGNED_EDITOR":
      return "You do not have an editor assigned yet, so there is nobody to send this to.";
    case "NO_REFERENCE_VIDEO":
      return "Attach a reference video before sending this request to your editor.";
    case "AUTO_EDIT_WITHOUT_MATERIAL":
      return "Add at least one clip, photo or sound effect: an editor needs material to cut from.";
    case "MATERIAL_WITHOUT_AUTO_EDIT":
      return "Turn on editing to send this material, or remove the files first.";
    case "TOO_MANY_INGREDIENTS":
      return `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`;
    case "REQUEST_TOO_LARGE":
      return `All ingredients on one request must total under ${formatBytes(
        MAX_INGREDIENT_TOTAL_BYTES,
      )}.`;
  }
}

/** Human-readable byte size for UI copy and refusal messages. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${Math.round((bytes / (1024 * 1024 * 1024)) * 10) / 10} GB`;
  }
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
