/**
 * lib/editor/ingredients.ts — INGREDIENT RULES + THE ONE SUBMIT PREDICATE.
 *
 * ═══ THIS MODULE IS PURE ON PURPOSE ════════════════════════════════════════
 * No Prisma, no S3, no `next/*`, no React. It is imported by BOTH the browser
 * bundle (`components/editing/PostEditRequestPanel.tsx`) and the server routes
 * (`app/api/creator/edit-requests/**`), and that shared import IS the point:
 *
 *   THE PREDICATE THAT ENABLES THE SUBMIT BUTTON AND THE PREDICATE THE SERVER
 *   ENFORCES MUST BE THE SAME FUNCTION.
 *
 * A cross-review of this repo found the opposite shape shipped elsewhere:
 * `app/api/community/courses/lessons/[id]/finish/route.ts:55` decides
 * "finishable" with a content check that omits attachments, while the UI
 * enables Finish for attachment-only lessons — so the button always 404s. Two
 * implementations of one rule cannot be kept in agreement by review. One
 * function can. Hence `evaluateEditRequestReadiness` below, and hence the
 * no-dependency rule that keeps it importable from both sides.
 *
 * ═══ EVERY LIMIT IN HERE IS UNCONFIRMED ════════════════════════════════════
 * Owner spec Q12's "Still unanswered — ASK before building these parts" list
 * ends with: "6. Ingredient limits: size, count, allowed types, storage
 * accounting?" — NOT ANSWERED. Every constant below is this unit's proposal,
 * chosen to match in-repo precedent where one exists, and every one is flagged
 * ⚠️ UNCONFIRMED at its declaration. They are named module constants precisely
 * so confirming or changing them is a one-line edit, never a hunt.
 */

/** Ingredient categories. Mirrors `EditRequestAsset.kind` (a free String in the
 *  schema, CHECK-constrained to these three in the migration). */
export const INGREDIENT_KINDS = ["IMAGE", "VIDEO", "AUDIO"] as const;

export type IngredientKind = (typeof INGREDIENT_KINDS)[number];

/**
 * THE MIME ALLOWLIST — Q12.5's "images, videos, sound effects".
 *
 * An allowlist, never a denylist, and never a `startsWith("image/")` prefix
 * test: `image/svg+xml` is a scriptable document that happens to start with
 * `image/`, and handing one to an editor's browser is stored XSS. It is
 * deliberately absent below.
 *
 * ⚠️ UNCONFIRMED (Q12 open question 6, "allowed types"). The IMAGE and VIDEO
 * rows follow existing repo allowlists (`lib/org/resources.ts`,
 * `app/api/videos/presign/route.ts`). AUDIO is genuinely new — no MIME
 * allowlist in this repo covered sound effects before this unit, because
 * nothing accepted them.
 */
export const INGREDIENT_MIME_KINDS: Readonly<Record<string, IngredientKind>> =
  Object.freeze({
    // ── Images ──
    "image/jpeg": "IMAGE",
    "image/png": "IMAGE",
    "image/webp": "IMAGE",
    "image/gif": "IMAGE",
    "image/avif": "IMAGE",
    "image/heic": "IMAGE",
    "image/heif": "IMAGE",
    // ── Video ──
    "video/mp4": "VIDEO",
    "video/quicktime": "VIDEO",
    "video/webm": "VIDEO",
    "video/x-msvideo": "VIDEO",
    "video/x-matroska": "VIDEO",
    // ── Sound effects / music beds ──
    "audio/mpeg": "AUDIO",
    "audio/mp4": "AUDIO",
    "audio/aac": "AUDIO",
    "audio/wav": "AUDIO",
    "audio/x-wav": "AUDIO",
    "audio/ogg": "AUDIO",
    "audio/webm": "AUDIO",
    "audio/flac": "AUDIO",
  });

/** The `accept` attribute for the file input — derived, never hand-listed, so
 *  the picker and the server allowlist cannot drift. */
export const INGREDIENT_ACCEPT_ATTRIBUTE =
  Object.keys(INGREDIENT_MIME_KINDS).join(",");

/**
 * PER-FILE SIZE CAP, by kind. ⚠️ ALL THREE UNCONFIRMED (Q12 open question 6).
 *
 * VIDEO's 500 MB is not invented — it is the figure both existing upload paths
 * already use (`MAX_VIDEO_BYTES` in lib/org/resources.ts,
 * `MAX_SIZE` in app/api/videos/presign/route.ts), so an ingredient video and a
 * post video share one limit rather than two that drift.
 * IMAGE's 25 MB and AUDIO's 50 MB are this unit's proposals: a phone photo is
 * ~5 MB and a 3-minute WAV is ~30 MB, so both leave headroom without letting a
 * single mislabelled file consume the whole request budget.
 */
export const MAX_INGREDIENT_BYTES: Readonly<Record<IngredientKind, number>> =
  Object.freeze({
    IMAGE: 25 * 1024 * 1024,
    VIDEO: 500 * 1024 * 1024,
    AUDIO: 50 * 1024 * 1024,
  });

/**
 * PER-REQUEST FILE-COUNT CAP. ⚠️ UNCONFIRMED (Q12 open question 6, "count").
 *
 * 10 is a working ceiling, not a measured one: an edit brief is a handful of
 * clips plus a couple of stills and a sound effect. It exists mainly so a
 * scripted client cannot attach ten thousand rows to one request and turn a
 * 4-credit job into unbounded editor and storage cost.
 */
export const MAX_INGREDIENTS_PER_REQUEST = 10;

/**
 * PER-REQUEST TOTAL BYTES. ⚠️ UNCONFIRMED (Q12 open question 6, "storage
 * accounting").
 *
 * Without this, ten files each individually under the 500 MB video cap total
 * 5 GB for one 4-credit request. 1 GB is the proposal.
 */
export const MAX_INGREDIENT_TOTAL_BYTES = 1024 * 1024 * 1024;

/** Longest stored filename (display only — the KEY is server-derived). */
export const MAX_INGREDIENT_FILENAME_LENGTH = 120;

/** Look up a kind, or `null` if the MIME type is not allowlisted. */
export function ingredientKindFromMime(
  contentType: string | null | undefined,
): IngredientKind | null {
  if (!contentType) return null;
  // Strip any `; charset=…` parameter and normalise case before the lookup —
  // browsers do send `audio/webm;codecs=opus`, and an exact-match allowlist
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
 * The constraints are not cosmetic — `isOwnedEditRequestAssetPath`
 * (lib/editor/requests.ts) REFUSES any path containing `..`, `\`, or a SPACE,
 * so a name that survives this function unsanitised would mint a key the
 * domain layer then rejects at submit time: an upload that succeeds and a
 * request that cannot be sent. Every rule below maps to one of those refusals.
 */
export function sanitizeIngredientFilename(raw: string): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    // Anything outside this set — spaces included — becomes a dash.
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

// ═══════════════════════════════════════════════════════════════════════════
// UPLOAD ADMISSION
// ═══════════════════════════════════════════════════════════════════════════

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
 * ⚠️ `sizeBytes` here is a CLIENT CLAIM and this function knows it. It is used
 * for two things and nothing else: refusing an obviously-oversized upload
 * BEFORE we mint a URL for it, and computing the exact `Content-Length` that
 * `createIngredientUploadTarget` then BINDS INTO THE SIGNATURE. The stored
 * object's real size is re-read with `headObject` at submit time and that value
 * — never this one — is what reaches the database.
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

// ═══════════════════════════════════════════════════════════════════════════
// THE SUBMIT PREDICATE — ONE FUNCTION, BOTH SIDES
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ═══ INCLUDED MONTHLY EDITS (owner, 2026-10-23) ════════════════════════════
 * *"Just offer editing services for Pro and Max. Don't offer any credits."* /
 * *"I want the credit packs live so people can buy editing if they want"*.
 *
 * Pro and Max include an admin-set number of edits per billing period
 * (`SiteSettings.proMonthlyEditLimit` / `maxMonthlyEditLimit`). Only the
 * videos OVER that number are paid, from purchased credits. This is the one
 * sentence every surface shows when the creator has no credits for them.
 */
export const MONTHLY_EDIT_LIMIT_MESSAGE =
  "This month's edits are used. Buy a credit pack for more.";

/** A plan's monthly edit limit is 0: editing is paused (Admin > Settings). */
export const MONTHLY_EDITING_PAUSED_MESSAGE = "Editing is paused right now.";

/**
 * How many of `videoCount` videos are over the included monthly edits and must
 * be paid. `null` / `undefined` included edits = no monthly limit applies (an
 * unlimited plan, an admin, a trial, or a caller that does not know) = 0 paid.
 *
 * PURE, so the browser, the routes and `createEditRequest` share one rule.
 */
export function paidEditUnits(
  videoCount: number,
  includedEditsRemaining: number | null | undefined,
): number {
  if (typeof includedEditsRemaining !== "number") return 0;
  return Math.max(0, Math.trunc(videoCount) - Math.max(0, includedEditsRemaining));
}

/**
 * Why a request cannot be submitted. ORDERED BY THE ORDER THEY ARE CHECKED,
 * which is load-bearing — see `evaluateEditRequestReadiness`.
 */
export type EditRequestBlocker =
  | "PLAN_NOT_ELIGIBLE"
  /** An admin set the plan's monthly edit limit to 0. */
  | "EDITING_PAUSED"
  | "TRIAL_EDIT_LIMIT"
  /** The month's included edits are used and the credits for the rest are short. */
  | "MONTHLY_EDIT_LIMIT"
  /**
   * ⚠️ NO LONGER RAISED (2026-10-23) — `MONTHLY_EDIT_LIMIT` replaced it. Kept in
   * the union so a surface that still switches on it compiles until it moves.
   */
  | "INSUFFICIENT_CREDITS"
  | "NO_REFERENCE_VIDEO"
  /** The editor toggle is ON and the tray is empty. See {@link EditRequestReadinessInput.autoEdit}. */
  | "AUTO_EDIT_WITHOUT_MATERIAL"
  /** Material is staged and the editor toggle is OFF. The other half of the pair. */
  | "MATERIAL_WITHOUT_AUTO_EDIT"
  | "TOO_MANY_INGREDIENTS"
  | "REQUEST_TOO_LARGE";

export interface EditRequestReadinessInput {
  /** `isEditRequestEligiblePlan(effectivePlan(user))` — resolved by the caller,
   *  never re-derived here (this module must stay Prisma-free). */
  planEligible: boolean;
  /**
   * `isCreditMeteredPlan(effectivePlan(user))`.
   *
   * ⚠️ Q8: LITE IS NOT CREDIT-METERED AND MUST NEVER SEE A CREDIT CHECK OR AN
   * UPSELL. That is enforced twice below: LITE fails `planEligible` and returns
   * before the credit branch is reached at all, and the credit branch is
   * additionally guarded on this flag. Either guard alone would be sufficient;
   * both are present because the failure mode (showing a LITE user a "buy
   * credits" upsell for a product they are not metered on) is silent.
   */
  creditMetered: boolean;
  balanceCredits: number;
  /** Credits ONE paid video costs (`gate.requiredCredits`), NOT the request total. */
  requiredCredits: number;
  /** Finished videos on this request. Defaults to 1. */
  videoCount?: number;
  /**
   * `gate.monthlyEditsRemaining`: the included edits left this billing period.
   * Only the videos over it are paid (`paidEditUnits`). `null` = no monthly
   * limit applies. ABSENT = not known, so no credit blocker here; the server's
   * own count inside `createEditRequest` is the authority either way.
   */
  monthlyEditsRemaining?: number | null;
  /**
   * `gate.editingPaused`: the plan's monthly edit limit is 0. Absent = not
   * paused; `createEditRequest`'s 403 is the authority either way.
   */
  editingPaused?: boolean;
  /**
   * How many of the FREE TRIAL's subsidised edits this creator has left, or
   * `null` when they are not trial-funded (a paying subscriber, a comped
   * account, an operator-provisioned seat) and the subsidy does not apply.
   *
   * ⚠️ OPTIONAL, AND ABSENT MEANS "NOT KNOWN, DO NOT BLOCK" — the same trade
   * `TrialGateUser.trialPostsUsed` documents in lib/trial-gate.ts. Three
   * call sites build this input (the create route and two client components)
   * and a REQUIRED field would not make an un-migrated one correct, only
   * un-compilable. Absent reads exactly like today's behaviour: no trial
   * blocker here, and the SERVER's own cap inside `createEditRequest` — which
   * is the authority and holds regardless of what any client believes —
   * refuses on submit. Opt a caller in by threading `gate.trialEditsRemaining`.
   *
   * Owner, 2026-08-08: posting and warm-up are covered by the partnership,
   * "auto-editing is not. I'm going to have to subsidize that."
   */
  trialEditsRemaining?: number | null;
  hasReferenceVideo: boolean;
  ingredientCount: number;
  ingredientBytes: number;
  /**
   * ═══ THE EDITOR TOGGLE — `EditRequest.autoEdit` (owner, 2026-08-08) ══════
   *
   * ⚠️ READ THIS BEFORE TOUCHING THE TWO BLOCKERS BELOW. "Auto-editing" is the
   * OWNER'S NAME FOR THE HUMAN EDITING SERVICE, not for a machine:
   *
   *   *"yes material is exclusive to auto edit input, auto editing is human
   *   editing im not sure why youre confused, thats what the feature is called,
   *   the creator is not editing, but the editor is doing it for them"*
   *
   * It is "auto" from the CREATOR'S side — they do not have to edit, someone
   * edits for them. (`lib/editor/auto-edit.ts` uses the same word for an
   * OPTIONAL AUTOMATED PRE-PASS that has no engine in this repository. Two
   * concepts, one column name; the rename is a follow-up lane, not this one.)
   *
   * ═══ THE PAIRING IS THE RULE, AND IT RUNS BOTH WAYS ═════════════════════
   *   *"for autoediting material is required not optional, if the toggle is off
   *   then dont allow user to upload material"*
   *
   * So `autoEdit === true  ⇔  ingredientCount > 0` for anything a creator
   * submits, and BOTH directions are blockers here rather than one being a
   * client-side nicety:
   *
   *   ON with nothing attached  — a paid job an editor cannot start. The 4
   *                               credits are charged at submit, so this is a
   *                               charge for work with no input.
   *   OFF with material staged  — reachable only by staging files and THEN
   *                               flipping the toggle back off. It is refused
   *                               because `autoEdit` is also what puts the post
   *                               under the publish gates (lib/posts/edit-gates.ts):
   *                               material handed to an editor on a request
   *                               that does NOT hold the post is exactly the
   *                               "unreviewed cut reaches Instagram" shape
   *                               those gates exist to prevent.
   *
   * ⚠️ REQUIRED, NOT OPTIONAL-WITH-A-DEFAULT. A defaulted `false` would make
   * every caller that forgot the field silently assert "the creator did not ask
   * for an editor", which is the wrong answer for the two surfaces that DO ask.
   * Every call site states it.
   */
  autoEdit: boolean;
}

export interface EditRequestReadiness {
  canSubmit: boolean;
  blockers: EditRequestBlocker[];
  /** Only ever non-zero for a credit-metered, plan-eligible creator. */
  shortfallCredits: number;
}

/**
 * THE predicate. Called by the page to decide what to render and whether Submit
 * is live, and by `POST /api/creator/edit-requests` to decide whether to do any
 * work at all. Same input shape, same answer, one implementation.
 *
 * ORDER IS THE CONTRACT:
 *   1. PLAN — an ineligible plan returns IMMEDIATELY with a single blocker and
 *      the credit fields untouched. This is what makes "a LITE user never
 *      reaches a credit check" true of the UI as well as of the server, and it
 *      mirrors `createEditRequest`'s own check order exactly
 *      (lib/editor/requests.ts: plan gate, then reference video, then debit).
 *   2. THE FREE TRIAL'S SUBSIDISED-EDIT CAP — before credits, because a
 *      trialing creator who has used all 5 usually still HAS credits, so the
 *      credit branch would say nothing and the page would offer a Submit the
 *      server refuses. See the comment at the check.
 *   3. CREDITS — reported BEFORE the reference-video blocker so the page can put
 *      the buy-top-ups upsell in front of the creator BEFORE they assemble a
 *      request (owner spec Q6: "the block must be visible BEFORE the user
 *      composes a post, not only when they press Schedule").
 *   4. Then the assembly blockers — reference video, then the material/editor
 *      pairing (see `autoEdit` above), then the count and byte caps.
 *
 * This function NEVER charges, reads, or writes anything. A `canSubmit: true`
 * is permission to ATTEMPT — the server still re-runs the real gate inside
 * `createEditRequest`, which owns the atomic charge and is the only authority.
 */
export function evaluateEditRequestReadiness(
  input: EditRequestReadinessInput,
): EditRequestReadiness {
  if (!input.planEligible) {
    return {
      canSubmit: false,
      blockers: ["PLAN_NOT_ELIGIBLE"],
      shortfallCredits: 0,
    };
  }

  // Paused editing outranks everything after it: no edit is sent and none is
  // sold, so neither a credit wall nor an assembly hint can unblock it.
  if (input.editingPaused) {
    return { canSubmit: false, blockers: ["EDITING_PAUSED"], shortfallCredits: 0 };
  }

  const blockers: EditRequestBlocker[] = [];

  // ⚠️ THE TRIAL SUBSIDY CAP IS REPORTED **BEFORE** CREDITS, AND THAT ORDER IS
  // THE WHOLE POINT. A trialing creator who has spent their 5 subsidised edits
  // very often still HAS credits (they roll over, and the nightly cycle driver
  // tops metered accounts up), so the credit branch would report nothing and
  // the page would offer a live Submit that the server then 403s. And when they
  // are ALSO short of credits, leading with the upsell would sell them
  // something that does not unblock them. The honest first sentence is "your
  // trial's edits are used up — choose a plan".
  if (
    typeof input.trialEditsRemaining === "number" &&
    input.trialEditsRemaining <= 0
  ) {
    blockers.push("TRIAL_EDIT_LIMIT");
  }

  // Q8: only a metered plan is ever compared against a balance. And only the
  // videos over the month's included edits cost anything (2026-10-23).
  const paidUnits = input.creditMetered
    ? paidEditUnits(input.videoCount ?? 1, input.monthlyEditsRemaining)
    : 0;
  const shortfall = paidUnits > 0
    ? Math.max(0, paidUnits * input.requiredCredits - input.balanceCredits)
    : 0;
  if (shortfall > 0) blockers.push("MONTHLY_EDIT_LIMIT");

  if (!input.hasReferenceVideo) blockers.push("NO_REFERENCE_VIDEO");

  // ── THE MATERIAL/EDITOR PAIRING (owner, 2026-08-08). ────────────────────
  // Reported AFTER the reference video because the reference is the older and
  // harder precondition (NOT NULL in the database), and blockers[0] is what the
  // surfaces render — telling someone to attach material for a request that can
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

  return {
    canSubmit: blockers.length === 0,
    blockers,
    shortfallCredits: shortfall,
  };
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
