/**
 * lib/editor/requests.ts — THE EDITING MARKETPLACE REQUEST LIFECYCLE
 * (owner spec Q12/Q13/Q14/Q15).
 *
 * ═══ WHAT THIS IS, AND WHY IT IS NOT `EditTask` ════════════════════════════
 * `EditTask.scheduledPostId` is `@unique` — an EditTask is 1:1 with an EXISTING
 * planner row, and that uniqueness IS its idempotency key. Q12.5 moved the
 * request flow OFF the post planner ("Make this a separate page... It should not
 * be a part of the post planner") and Q12.6 creates the `ScheduledPost` only
 * LATER, when the creator presses "Add to Post Planner" on the delivered video.
 * At request time there is therefore no planner row to be 1:1 with, and nothing
 * modelled an ingredient bundle. Hence a new entity — with the claim
 * compare-and-set COPIED VERBATIM from `acceptEditTask` (lib/editor/pool.ts),
 * which is already correct and is the in-repo precedent Q12.2 asks for.
 *
 * `EditTask` is left completely untouched and keeps serving the ULTRA
 * planner-row / Drive READY flow.
 *
 * ═══ EVERY TRANSITION IS AN ATOMIC COMPARE-AND-SET ═════════════════════════
 * Q12.2: "Whoever takes it first gets their request." Every state change here is
 * a single `updateMany` whose `where` contains the FULL expected prior state
 * (status + ownership + scope). The loser of a race matches 0 rows and is told
 * so — never a read-then-write, which is what makes two simultaneous claims
 * impossible rather than merely unlikely.
 *
 * ═══ MONEY ═════════════════════════════════════════════════════════════════
 * 2026-10-23: Pro and Max INCLUDE an admin-set number of edits per billing
 * period (lib/editor/monthly-edit-budget.ts). Only the videos OVER it are
 * charged, 4 credits each (`EDIT`), from purchased credits, at REQUEST
 * SUBMISSION, in the SAME transaction that creates the request — so "charged"
 * and "requested" commit together and a crash between them cannot bill for a
 * request that was never created. The trial and admins are never charged.
 *
 * ⚠️ LITE NEVER REACHES A CREDIT CHECK. LITE is refused by the PLAN GATE below,
 * before any credit code is entered at all — a strictly earlier and stronger
 * guarantee than relying on `debitCredits`' own not-metered branch. (That branch
 * is still correct and still first; this gate means we never even get there.)
 *
 * Editor pay is RECORDED ONLY and money is OFF — see lib/editor/earnings.ts.
 *
 * lib-only + WORKER-SAFE: Prisma only, plus lib/credits and
 * lib/notification-service (both verified worker-safe). The Q14 sweep runs in the
 * Railway worker and calls straight into this module, so it must never import
 * next/*, next-auth, or lib/plan.ts. That is why every entrypoint takes the
 * caller's already-resolved EFFECTIVE plan as an argument rather than reading
 * `User.plan` itself.
 */
import { createHash } from "node:crypto";
import { Prisma, type Plan } from "@prisma/client";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";
import { headObject } from "@/lib/storage";
import { debitCreditsInTx, refundCredits, CREDIT_TX_OPTIONS } from "@/lib/credits";
import {
  editRequestScopeWhere,
  resolveEditorScope,
  type EditorScope,
} from "@/lib/editor/scope";
import {
  EDITOR_FORFEIT_REASON,
  forfeitEditorEarningInTx,
  recordEditorEarningInTx,
} from "@/lib/editor/earnings";
// PURE leaf (a type import only) — see `isLateClaim`. The creator's page and
// this module must decide "is it overdue" with the SAME function.
import { isEditRequestLate } from "@/lib/editor/creator-request-state-meta";
import { EDIT_REQUEST_OPEN_STATUSES } from "@/lib/posts/editor-hold";
// ⚠️ A PURE LEAF (no Prisma, no next/*): the NAMED rail's deadline columns, so
// a POOL delivery can stop the named rail's clocks with the same function the
// named rail's own FINISH uses. See `attachDeliveredCutInTx`.
import { lockLegacyEditorPost, EDIT_TRANSPORT_REFUSAL } from "@/lib/editor/locked-post";
import { finishDeadlinePatch } from "@/lib/editor/deadlines";
import {
  notifyCreatorRequestCancelled,
  notifyCreatorRequestClaimed,
  notifyCreatorRequestDelivered,
  notifyCreatorRequestReturnedToPool,
  notifyEditorClaimConfirmed,
  // Imported as well as re-exported below: the creator's late-choice paths both
  // have to tell the editor who lost the job (and the pay attached to it).
  notifyEditorClaimReturned,
  notifyEditorsRequestAvailable,
} from "@/lib/editor/notifications";
import {
  EDIT_REQUEST_ISSUE_KIND,
  RELEASE_REFUSAL,
  validateIssueReason,
  type ReleaseRefusal,
} from "@/lib/editor/issue-reasons";
// WORKER-SAFE: lib/alerts/record.ts is Prisma + crypto + the Redis throttle, and
// is already called from worker-side lib code (lib/editor/stale-nudge.ts).
import { alertEditorRevisionEscalated } from "@/lib/alerts/editor-releases";
import { AUTO_EDIT_STAGE, initialAutoEditStage } from "@/lib/editor/auto-edit";
import {
  EDITOR_MAX_ACTIVE_CLAIMS,
  acquireEditorClaimLock,
  countActiveClaims,
} from "@/lib/editor/capacity";
import {
  EDITOR_ONBOARDING_BLOCKS_CLAIMING,
  editorOnboardingRefusalMessage,
  getEditorOnboardingRoadmap,
  isEditorOnboardingComplete,
} from "@/lib/editor/onboarding";
import {
  findRestrictingEditorOrg,
  orgRestrictsOutsideWorkMessage,
} from "@/lib/editor/outside-work";
import {
  acquireTrialSubsidyLock,
  assertTrialEditBudget,
} from "@/lib/editor/trial-subsidy";
import { remainingMonthlyEdits } from "@/lib/editor/monthly-edit-budget";
import {
  MONTHLY_EDIT_LIMIT_MESSAGE,
  MONTHLY_EDITING_PAUSED_MESSAGE,
  paidEditUnits,
} from "@/lib/editor/ingredients";
import { isCreditExemptUser } from "@/lib/credits/plans";
// Imported as well as re-exported below: `export … from` publishes a binding
// without introducing one, and both windows are USED in this file.
import {
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
} from "@/lib/editor/windows";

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
  /** Q14 timer 1: nobody claimed it inside the window. */
  CLAIM_TIMEOUT: "CLAIM_TIMEOUT",
  /** Q14 timer 2: claimed, returned to the pool, then went stale again. */
  DELIVERY_TIMEOUT: "DELIVERY_TIMEOUT",
  /** The creator withdrew it while it was still unclaimed. */
  CREATOR: "CREATOR",
} as const;

/**
 * ═══ THE PLAN GATE (spec Q12.1 + Q5) ═══════════════════════════════════════
 * "Stop getting it to only Ultra and allow it for Pro and Max users."
 *
 * PRO + MAX + ULTRA. Rationale for each:
 *   PRO/MAX — the owner's instruction.
 *   ULTRA   — kept so the enum value and the existing (0-user) ULTRA pool keep
 *             working. Q5 folds ULTRA into MAX but explicitly defers the
 *             CUSTOMER migration to a later unit; dropping ULTRA here would
 *             perform half of that migration early and invisibly.
 *   LITE    — DELIBERATELY ABSENT. Owner: "Do not include LITE." LITE is also
 *             outside the credit system entirely (Q8), so admitting it would be
 *             the one way a LITE user could reach a credit check.
 *   FREE/ADMIN — not paid creator tiers for this feature.
 *
 * ⚠️ THIS MUST BE APPLIED TO THE **EFFECTIVE** PLAN, NEVER THE STORED COLUMN.
 * This list once contained ULTRA, and could be used as a raw DB predicate
 * BECAUSE of that: ULTRA was operator-granted and never trial-resolved, so
 * stored ≡ effective held for it. That equivalence NEVER held for PRO and MAX —
 * 135 of production's 140 MAX rows are trial-created, and a lapsed trial's
 * stored plan stays `MAX` while `effectivePlan` collapses it to `FREE`
 * (lib/plan.ts). Now that ULTRA is gone (spec Q17) the list is PRO+MAX only, so
 * the raw-column reading is simply never safe: a raw predicate here would hand
 * the marketplace to expired trials. Every caller resolves `effectivePlan(user)`
 * first; `poolEligibleCreatorPreFilter` below exists to make the DB half of that
 * safe as well.
 */
// ADMIN is here so the owner's own account can use the marketplace it runs
// (owner: "as an admin I should get access too"). Before this, the sidebar
// offered Editing — its `proOnly` flag maps to hasProAccess, which INCLUDES
// ADMIN — and the page then refused with "Editing requests are a Pro and Max
// feature". The nav and the gate now agree.
//
// Admins are outside the credit system (CREDIT_METERED_PLANS is PRO/MAX), so
// an admin request is placed without a charge, matching every other admin
// action. Access ≠ billing.
export const EDIT_REQUEST_ELIGIBLE_PLANS = ["PRO", "MAX", "ADMIN"] as const;

export type EditRequestEligiblePlan =
  (typeof EDIT_REQUEST_ELIGIBLE_PLANS)[number];

/** THE gate. Pass an EFFECTIVE plan. */
export function isEditRequestEligiblePlan(
  plan: Plan | string | null | undefined,
): plan is EditRequestEligiblePlan {
  if (!plan) return false;
  return (EDIT_REQUEST_ELIGIBLE_PLANS as readonly string[]).includes(plan);
}

/**
 * A DB pre-filter for the eligible-creator population — a SUPERSET, never the
 * authority.
 *
 * Stored plan is a superset of effective plan for these tiers (a trialing user
 * stores MAX; a lapsed one still stores MAX but resolves to FREE), so this
 * narrows an index scan cheaply and the caller MUST then re-apply
 * `isEditRequestEligiblePlan(effectivePlan(row.user))` in JS. Named
 * "PreFilter" so no future caller mistakes it for the gate.
 */
export const poolEligibleCreatorPreFilter: Prisma.UserWhereInput = {
  plan: { in: [...EDIT_REQUEST_ELIGIBLE_PLANS] },
};

/**
 * ═══ THE Q14 TIMERS — DECLARED IN A LEAF, RE-EXPORTED HERE ════════════════
 * ⚠️⚠️ BOTH VALUES ARE PROPOSED DEFAULTS AND ARE **NOT OWNER-CONFIRMED**.
 *
 * They MOVED to `lib/editor/windows.ts` on 2026-08-08 and are re-exported from
 * here so every existing importer is untouched — the same shape as the
 * `lib/editor/capacity.ts` re-export below, and for the same class of reason.
 * The move was forced by copy: the composer (a client component) and
 * `lib/posts/edit-gates.ts` (pure, worker-importable) both have to TELL a
 * creator how long an edit takes, and neither can import this module, which
 * pulls in the Prisma client. They were restating the duration as prose, and
 * that prose had drifted — read `lib/editor/windows.ts` for the 24h-vs-72h
 * discrepancy that found.
 */
export {
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_DELIVERY_WINDOW_MS,
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
} from "@/lib/editor/windows";

/**
 * ═══ "MAY THEY?" vs "IS IT EVEN SHOWN?" — TWO PREDICATES, RE-EXPORTED TOGETHER
 * `isEditRequestEligiblePlan` above is THE AUTHORITY: PRO/MAX/ADMIN may raise a
 * request, everything else is refused, and the server enforces it on every
 * submit. `isEditingSurfaceHiddenForPlan` answers a PRESENTATION question that
 * has a different answer for FREE — the owner asked for LITE's editing step to
 * be omitted from the flow entirely (2026-08-08), while a lapsed trial must keep
 * the refusal that explains what happened. Declared in a LEAF module because the
 * planner slideout and the composer's step machine are client code and cannot
 * import this file (it pulls Prisma); re-exported here so both rules are found
 * in one place.
 */
export {
  EDITING_SURFACE_HIDDEN_PLANS,
  isEditingSurfaceHiddenForPlan,
  type EditingSurfaceHiddenPlan,
} from "@/lib/editor/editing-surface";

/**
 * ⚠️⚠️ RETIRED 2026-08-15 — IT NO LONGER GATES ANYTHING. READ THIS BEFORE
 * REUSING IT.
 *
 * It used to be the AUTOMATIC sweep's bound: an abandoned job was re-offered
 * once (`reclaimCount < EDIT_REQUEST_MAX_RECLAIMS`) and cancelled + refunded on
 * the second miss. The owner has since taken that decision away from the sweep
 * — past the deadline the CREATOR chooses (`repoolLateEditRequest` /
 * `refundLateEditRequest`) — so nothing compares `reclaimCount` to this number
 * any more, and a creator may re-pool one job as many times as they like.
 *
 * ⚠️ THAT IS NOT UNBOUNDED WORK. Each re-pool arms a FRESH claim window, so
 * timer 1 cancels and refunds the job if nobody takes it; the creator has
 * already been charged exactly once; and their own patience is the only other
 * limit. A cap here would instead force a creator who has had two unlucky
 * editors to accept a refund they never asked for.
 *
 * ⚠️ IT IS KEPT, NOT DELETED, BECAUSE ITS DISAPPEARANCE HAD A CONSUMER NOBODY
 * WOULD THINK TO LOOK FOR. Two dedupe keys — the in-app
 * `edit-request-returned-to-pool:<id>` and the outbox
 * `creator-request-returned:<id>` — were REQUEST-scoped precisely because this
 * cap guaranteed at most one return-to-pool event per request, and both said so
 * in a comment. With the cap gone, a second re-pool would have been silently
 * deduped into nothing and the creator told nothing about a decision they had
 * just made. Both keys now carry `reclaimCount`. Anyone reintroducing a cap —
 * or reading this constant as though it still applied — needs to know that.
 *
 * `EditRequest.reclaimCount` itself is very much alive: `repoolLateEditRequest`
 * increments it, and it is the honest count of how many editors have had a go.
 */
export const EDIT_REQUEST_MAX_RECLAIMS = 1;

/**
 * ═══ THE ACTIVE-JOB CAP (owner, 2026-09-23) ════════════════════════════════
 * Active editor jobs share the six-job capacity limit.
 *
 * Re-exported, NOT re-declared. The constant, the "what counts as active"
 * predicate, the count and the advisory lock all live in lib/editor/capacity.ts
 * — a LEAF module — because this file already imports lib/editor/notifications.ts
 * and notifications needs the cap too. Declaring it here and importing it back
 * would close a module cycle around a `const`, which is the flavour that
 * resolves to `undefined` in exactly one bundler configuration and nowhere else.
 * Read that file for the derivation of "active" and the TOCTOU argument.
 */
export {
  EDITOR_MAX_ACTIVE_CLAIMS,
  acquireEditorClaimLock,
  activeClaimWhere,
  countActiveClaims,
  editorClaimLockKey,
  toCapacity,
} from "@/lib/editor/capacity";
export type { EditorCapacity } from "@/lib/editor/capacity";

/** Credit ledger reference type for an edit request. */
export const EDIT_REQUEST_REF_TYPE = "EDIT_REQUEST";

/**
 * ═══ INGREDIENT STORAGE-PATH OWNERSHIP GUARD ═══════════════════════════════
 * Ingredient rows carry a `storagePath`, and the submit payload is CLIENT-SUPPLIED.
 * Without this guard a creator could name ANY object in the bucket — including
 * another user's video — and have it attached to their request and handed to an
 * editor. That is the exact class of defect the Resources-library rewrite fixed
 * (`lib/org/resources.ts`: server-derived keys, `..` rejection) and that
 * `app/api/videos/presign/route.ts` still exhibits.
 *
 * Every ingredient path MUST live under this creator's own prefix. The prefix is
 * derived from the SESSION user id server-side, so it cannot be spoofed by the
 * payload.
 *
 * ⚠️ THIS IS A NECESSARY BUT NOT COMPLETE GUARD. It proves OWNERSHIP of the key
 * namespace; it does NOT re-verify that the bytes exist, nor that the declared
 * `contentType`/`sizeBytes` match the stored object. The full pattern
 * (`headObject` re-verify + MIME allowlist + size cap + delete-on-failure) needs a
 * presign route, which belongs to the ingredient-upload unit and does not exist
 * yet — see the unit report. Until it lands, `contentType`/`sizeBytes` on
 * EditRequestAsset are CLIENT CLAIMS and must not be trusted for billing,
 * quota, or transcoding decisions.
 */
export const EDIT_REQUEST_ASSET_PREFIX = "edit-requests";

export function editRequestAssetPrefix(creatorUserId: string): string {
  return `${EDIT_REQUEST_ASSET_PREFIX}/${creatorUserId}/`;
}

/**
 * True iff `storagePath` is inside this creator's own ingredient namespace and
 * contains no traversal. Rejects `..` anywhere, a leading `/`, and backslashes
 * (which some storage layers normalise into separators).
 */
export function isOwnedEditRequestAssetPath(
  storagePath: string,
  creatorUserId: string | null,
): boolean {
  // FAIL CLOSED on a detached request (creator deleted, `onDelete: SetNull`).
  // Ownership is "this key sits under THIS creator's prefix", and with no
  // creator there is no prefix to be inside of. Answering false is the only
  // honest answer; building a literal "edit-requests/null/" prefix and
  // comparing against it would be inventing an owner. The caller renders the
  // asset as BAD_PATH / unavailable rather than presigning it.
  if (!creatorUserId) return false;
  return isInsideOwnedPrefix(storagePath, editRequestAssetPrefix(creatorUserId));
}

/**
 * ═══ THE COMPOSER'S NAMESPACE — A SECOND PREFIX, NOT A SECOND RULE ══
 * `PostEditAsset.storagePath` is minted as `{userId}/edit-assets/{id}.{ext}` by
 * `app/api/posts/[id]/edit-assets/route.ts` — a DIFFERENT prefix from the
 * standalone /editing flow's `edit-requests/{userId}/`. Both are server-derived,
 * and both must be re-asserted before a key is presigned: `lib/editor/asset-bundle.ts`
 * now signs rows from BOTH tables, and a guard that only understood one of them
 * would have to be SKIPPED for the other — which is how "re-assert the namespace
 * before signing" quietly becomes "sometimes".
 */
export function postEditAssetPrefix(creatorUserId: string): string {
  return `${creatorUserId}/edit-assets/`;
}

export function isOwnedPostEditAssetPath(
  storagePath: string,
  creatorUserId: string | null,
): boolean {
  // Fail closed on a detached request, exactly as above.
  if (!creatorUserId) return false;
  return isInsideOwnedPrefix(storagePath, postEditAssetPrefix(creatorUserId));
}

/** Rejects `..` anywhere, a leading `/`, backslashes (which some storage layers
 *  normalise into separators), NULs, and anything not strictly INSIDE `prefix`. */
function isInsideOwnedPrefix(storagePath: string, prefix: string): boolean {
  if (!storagePath || storagePath.startsWith("/")) return false;
  if (storagePath.includes("..") || storagePath.includes("\\")) return false;
  if (storagePath.includes("\u0000")) return false;
  if (!storagePath.startsWith(prefix)) return false;
  // Must name something INSIDE the prefix, not the prefix itself.
  return storagePath.length > prefix.length;
}

/**
 * ═══ THE DELIVERED CUT'S STORAGE NAMESPACE ═════════════════════════════════
 * The editor's `assetPath` is CLIENT-SUPPLIED, and it is not inert data: on the
 * creator's "Add to Post Planner" press it becomes `Video.storagePath` for a row
 * owned by the CREATOR (lib/editor/creator-requests.ts:499). So an unguarded
 * path would let any editor name ANY object in the bucket — another creator's
 * private upload, an unpublished cut — and have the platform mint a Video row
 * pointing at it and hand a signed download to someone else. That is the exact
 * defect class `isOwnedEditRequestAssetPath` closes on the ingredient side, and
 * it was open on this side.
 *
 * The namespace is bound to the REQUEST, not to the editor: the request already
 * encodes who may deliver it (the claim CAS checks `editorUserId`), and keying by
 * request means a re-delivery after a Q14 return-to-pool cannot collide with the
 * previous editor's abandoned upload.
 */
export const EDIT_DELIVERY_PREFIX = "edit-deliveries";

/**
 * A delivered cut is a video. Deliberately NARROWER than the ingredient
 * allowlist: an editor delivers a finished render, never a still or a music bed,
 * and a short list is one fewer thing that can be smuggled into a creator's
 * library. Enforced at BOTH ends — bound into the presigned PUT, and re-checked
 * against the object's real `ContentType` before the row flips to DELIVERED.
 */
export const DELIVERY_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
]);

/** 4 GB. Generous for a finished vertical cut, finite for the bucket. */
export const MAX_DELIVERY_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * The delivered object's REAL type and size, read from storage.
 *
 * ⚠️ THE MINT USED TO INVENT BOTH. `attachDeliveredCutInTx` hardcoded
 * `video/mp4` / 0 bytes, so a `.mov` or `.webm` cut became an mp4-labelled row
 * of size zero and `GET /api/videos/[id]/stream` — which sets `Content-Type`
 * straight from `Video.mimeType` — then served a non-mp4 file labelled mp4.
 * The truth was never unavailable: `headObject` is the same call the deliver
 * route already makes to validate the upload. This asks for it once more, in
 * the one place the row is written, so EVERY caller of `deliverEditRequest`
 * gets the real values rather than whichever caller remembered to pass them.
 *
 * ⚠️ AND IT IS NOT A CONTENT-TYPE REWRITE. Recording what the object actually
 * is fixes the ROW; it does not re-encode anything. A black player is an H.265
 * payload, which no header can fix — see the HEVC note in CLAUDE.md's history.
 */
const DELIVERY_MIME_BY_EXT: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
};

/**
 * `Video.mimeType` is NOT NULL, so there has to be a last resort. It is only
 * ever reached when storage reports no usable type AND the key carries no
 * known extension — which the presigned PUT (which binds the content type) and
 * the deliver route's `DELIVERY_CONTENT_TYPES` check together make rare.
 */
const DELIVERY_MIME_LAST_RESORT = "video/mp4";

/** The delivered file's MIME: what storage reports, else what the extension
 *  says, else the last resort. Never a hardcode that ignores both. */
export function deliveredCutMimeType(
  assetPath: string,
  storedContentType: string | null | undefined,
): string {
  const stored = (storedContentType ?? "").toLowerCase().split(";")[0].trim();
  if (stored && DELIVERY_CONTENT_TYPES.has(stored)) return stored;
  const ext = (assetPath.split(".").pop() ?? "").toLowerCase();
  return DELIVERY_MIME_BY_EXT[ext] ?? DELIVERY_MIME_LAST_RESORT;
}

export function editDeliveryPrefix(editRequestId: string): string {
  return `${EDIT_DELIVERY_PREFIX}/${editRequestId}/`;
}

/**
 * True iff `storagePath` is inside THIS request's delivery namespace and
 * contains no traversal. Same rejections as the ingredient guard: `..` anywhere,
 * a leading `/`, backslashes (normalised into separators by some storage
 * layers), and NULs.
 */
export function isOwnedEditDeliveryPath(
  storagePath: string,
  editRequestId: string,
): boolean {
  if (!storagePath || storagePath.startsWith("/")) return false;
  if (storagePath.includes("..") || storagePath.includes("\\")) return false;
  if (storagePath.includes("\u0000")) return false;
  const prefix = editDeliveryPrefix(editRequestId);
  if (!storagePath.startsWith(prefix)) return false;
  return storagePath.length > prefix.length;
}

/** The debit idempotency key. Derived from the request id — one charge per
 *  request, never per ingredient file and never per retry. */
export function editRequestChargeKey(editRequestId: string): string {
  return `edit-request-charge:${editRequestId}`;
}

/**
 * Client-supplied submit key. A UUID (or any 8–128 char token in this
 * alphabet) from the browser so a double-click / retried POST reuses the
 * SAME request id and therefore the SAME debit key.
 */
export const EDIT_REQUEST_CLIENT_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function normalizeEditRequestClientKey(
  raw: string | null | undefined,
): string | null {
  const key = raw?.trim() ?? "";
  return EDIT_REQUEST_CLIENT_KEY_RE.test(key) ? key : null;
}

/** Stable EditRequest.id for a (creator, clientKey) pair. */
export function editRequestIdFromClientKey(
  creatorUserId: string,
  clientKey: string,
): string {
  const digest = createHash("sha256")
    .update(creatorUserId)
    .update("\0")
    .update(clientKey)
    .digest("hex")
    .slice(0, 24);
  return `er_${digest}`;
}

/**
 * The refund idempotency key. STABLE across sweep retries on purpose: the sweep
 * WILL re-run, and a stable key means `refundCredits`' key guard catches the
 * replay. Its per-reference ledger bound is the second, independent guard that
 * holds even if a future caller re-derives a different key.
 */
export function editRequestRefundKey(editRequestId: string): string {
  return `edit-request-refund:${editRequestId}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATE
// ═══════════════════════════════════════════════════════════════════════════

export interface CreateEditRequestInput {
  creatorUserId: string;
  /** The creator's **EFFECTIVE** plan (`effectivePlan(user)`), never `user.plan`. */
  plan: Plan;
  /** REQUIRED (Q12.3). A blank/whitespace value is refused. */
  referenceVideoId: string | null | undefined;
  referenceVideoType?: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceVideoSnapshot?: Prisma.InputJsonValue | null;
  brandId?: string | null;
  campaignId?: string | null;
  title?: string | null;
  caption?: string | null;
  notes?: string | null;
  /**
   * The ingredient bundle.
   *
   * ⚠️ MAY BE EMPTY ONLY WHEN `autoEdit` IS OFF. Until 2026-08-08 an empty
   * bundle was unconditionally fine — "the reference video is the hard
   * requirement, ingredients are not (a creator may want a re-cut of footage
   * already in Drive)" — and that is still true of a request with the editor
   * toggle off. It is NOT true with it on; see `autoEdit` below.
   */
  assets?: ReadonlyArray<{
    kind: "IMAGE" | "VIDEO" | "AUDIO";
    storagePath: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }>;
  /**
   * The planner row this request was raised FROM — the New-video composer's
   * Plan path only, where the `ScheduledPost` already exists.
   *
   * ⚠️ THE CALLER MUST HAVE PROVEN THIS ROW BELONGS TO `creatorUserId`. This
   * module is worker-safe and holds no session, so it cannot check ownership
   * itself without a read it has no business doing; the route
   * (`app/api/editing/requests/route.ts`) proves it and this field is trusted
   * thereafter. `null`/omitted for the /editing flow, where Q12.6 mints the
   * planner row LATER from the delivered video.
   */
  scheduledPostId?: string | null;
  /** Ordered, owned planner rows for a paid multi-output submission. */
  plannedPostIds?: readonly string[] | null;
  ingredientGroups?: ReadonlyArray<readonly string[]> | null;
  /**
   * ⚠️ TWO CONCEPTS WEAR THIS NAME. READ BOTH BEFORE CHANGING ANYTHING.
   *
   *   (1) THE OWNER'S "AUTO-EDITING" — the HUMAN editing service, 2026-08-08:
   *       *"auto editing is human editing im not sure why youre confused,
   *       thats what the feature is called, the creator is not editing, but the
   *       editor is doing it for them"*. It is "auto" from the creator's side.
   *       This is what the composer's toggle means, and it is REAL: it is what
   *       puts the post under the publish gates (lib/posts/edit-gates.ts keys
   *       `LIVE_AUTO_EDIT_REQUEST` on `autoEdit: true`).
   *   (2) `lib/editor/auto-edit.ts`'s automated PRE-pass — a machine stage with
   *       NO ENGINE anywhere in this repository. `autoEditStage` is its
   *       advisory column and it is CHECK-constrained against this flag.
   *
   * They share one column, so this lane did NOT rename it (a rename is a
   * migration plus every reader). The composer keeps writing `true` here
   * because meaning (1) is load-bearing for the publish hold.
   *
   * ⚠️ OMITTED MEANS OFF. `initialAutoEditStage` maps anything that is not an
   * explicit `true` to a null stage, so every existing caller — and every
   * future one that forgets this field — creates a request with no stage.
   *
   * ⚠️ AND IT NOW REQUIRES MATERIAL. Owner, 2026-08-08: *"for autoediting
   * material is required not optional"*. `true` with an empty `assets` bundle
   * is refused BEFORE the debit — see step (2c) of `createEditRequest`.
   */
  autoEdit?: boolean | null;
  /**
   * The `/auto-edit` deliveries page's batch-folder id. Set ONLY by
   * `assignBatchEditRequest` when a `POST /api/posts/batch-plan` call sent
   * MORE THAN ONE video to the editors — see `EditRequest.batchGroupId`'s doc
   * comment in schema.prisma. `null`/omitted for every other caller, which is
   * every request raised one at a time.
   */
  batchGroupId?: string | null;
  /** Finished cuts purchased under this one claim and deadline. */
  videoCount?: number;
  /**
   * Browser-minted submit key. Same key + same creator = the same request
   * and ONE 4-credit debit. Omitted means every call is a new charge.
   */
  clientKey?: string | null;
  /** HTTP intake rechecks staged objects under the creation/cleanup lock. */
  revalidateAssets?: () => Promise<boolean>;
}

export type CreateEditRequestResult =
  | { ok: true; editRequestId: string; creditsCharged: number; duplicate: boolean }
  | {
      ok: false;
      status: 400 | 402 | 403 | 409;
      /** NO_REFERENCE_VIDEO — Q12.3's server-side precondition.
       *  PLAN_NOT_ELIGIBLE — LITE/FREE/ADMIN (and expired trials).
       *  TRIAL_EDIT_LIMIT — the free trial's SUBSIDISED edits are spent. A
       *    DIFFERENT refusal from INSUFFICIENT_CREDITS on purpose: the creator
       *    may well have credits (they roll over, and the nightly driver tops
       *    metered accounts up), and telling them to buy more would be a lie
       *    that also sells them something that would not unblock them. The
       *    action is "choose a plan", not "buy credits".
       *  INSUFFICIENT_CREDITS / CREDITS_HALTED / ACCOUNT_FROZEN — from the engine. */
      reason:
        | "PUBLISHING_TRANSPORT_OWNED"
        | "NO_REFERENCE_VIDEO"
        | "INVALID_ASSET_PATH"
        | "INVALID_VIDEO_COUNT"
        /** `autoEdit: true` with an empty ingredient bundle (owner, 2026-08-08). */
        | "AUTO_EDIT_WITHOUT_MATERIAL"
        /**
         * The `clientKey` resolves to a request of THIS creator's that is no
         * longer live (DELIVERED, or CANCELLED where the caller did not mint a
         * fresh key). Reporting that as a duplicate is what made a press that
         * changed nothing render as "sent" — see `resolveClientKeyCollision`.
         */
        | "REQUEST_ALREADY_FINISHED"
        | "PLAN_NOT_ELIGIBLE"
        /**
         * `User.autoEditingEnabled` is FALSE — the creator's own switch
         * (owner, 2026-08-18: *"have auto editing as a toggle thats on by
         * defualt, if they turn it off uploading clips disapears"*).
         *
         * editing-intake-02: /editing redirected them to /posts/create and
         * `GET /api/creator/editing-queue` answered `visible: false`, while
         * every SUBMIT door still created the request, debited 4 credits and
         * fanned it out to seven editors — a paid job with no page to follow
         * it on. NOT `PLAN_NOT_ELIGIBLE`: no upgrade fixes it, the creator
         * turns the switch back on in Settings.
         */
        | "EDITING_DISABLED"
        | "TRIAL_EDIT_LIMIT"
        /** The month's included edits are used and the purchased credits do
         *  not cover the videos over the limit (402). */
        | "MONTHLY_EDIT_LIMIT"
        | "INSUFFICIENT_CREDITS"
        | "CREDITS_HALTED"
        | "ACCOUNT_FROZEN"
        /** A named editor already holds this post (a job clock is set). */
        | "POST_WITH_NAMED_EDITOR";
      message: string;
      requiredCredits?: number;
      balanceCredits?: number;
      shortfallCredits?: number;
    };

/**
 * ⛔ ONE POST, ONE EDITOR JOB. A named HAND_OFF stamps `editClaimDueAt` on the
 * post; a pool send on top of it would be a second, PAID job. The intake
 * refuses it after the row lock (no debit yet, so a return is safe), and its
 * post write is guarded on "no clock" as well: a miss THROWS so the debit four
 * statements up rolls back, and the throw is turned into this refusal OUTSIDE
 * the transaction.
 */
const NAMED_JOB_FREE = Object.freeze({ editClaimDueAt: null, editDeliveryDueAt: null });
const POST_WITH_NAMED_EDITOR_MESSAGE = "This post is already with your editor.";
class PostWithNamedEditorError extends Error {
  constructor() { super(POST_WITH_NAMED_EDITOR_MESSAGE); }
}
function postWithNamedEditorRefusal(): CreateEditRequestResult {
  return { ok: false, status: 409, reason: "POST_WITH_NAMED_EDITOR", message: POST_WITH_NAMED_EDITOR_MESSAGE };
}

/**
 * Submit one edit request: charge 4 credits and create the request + its
 * ingredient rows, ATOMICALLY.
 *
 * ORDER OF CHECKS IS LOAD-BEARING:
 *   1. PLAN GATE first — so a LITE user is refused before any credit module is
 *      entered. (Q8: a credit check must NEVER run for a LITE user.)
 *   2. REFERENCE VIDEO second (Q12.3) — refused before money moves, so a
 *      malformed request can never charge and then fail.
 *   2a. AN EDITOR JOB NEEDS MATERIAL (owner, 2026-08-08) — same reason: the
 *      charge happens at submit, so an empty job must never reach it.
 *   2d. THE DISCORD GATE — LAST of the pre-checks because it is the only one
 *      that makes a network call, and it is THE authority for every door into
 *      this module. It blocks on a DEFINITIVE refusal only; an outage must
 *      never stop a creator sending work to an editor. See step (2d).
 *   3. Only then the debit, inside the creating transaction.
 *
 * The id is minted up-front so the debit's idempotency key and reference can be
 * derived from it inside the same transaction. When the caller sends a
 * `clientKey`, that id is DETERMINISTIC for (creator, key) so a double-click
 * reuses the same debit key and cannot charge 4 credits twice.
 */
/**
 * The two statuses that mean "this request is still out with the editors".
 * Deliberately the same pair `components/posts/use-awaiting-editor.ts` calls
 * LIVE: the server's idea of "your job is in flight" and the card the creator
 * is looking at must not be able to disagree.
 */
const LIVE_EDIT_REQUEST_STATUSES: ReadonlySet<string> = new Set(
  // ⛳ THE SHARED CONSTANT — see the same note in use-awaiting-editor.ts. This
  // pair is now what `editorHoldReason` holds a post on, so a local copy here
  // could drift into "the server thinks the job is finished while the publish
  // path thinks it is live".
  EDIT_REQUEST_OPEN_STATUSES,
);

/**
 * ═══ A `clientKey` COLLISION IS ONLY A DUPLICATE WHILE THE REQUEST IS LIVE ══
 *
 * `editRequestIdFromClientKey` is a HASH, so a key that has been used once
 * resolves to that same row FOREVER. The duplicate short-circuit below then
 * answered `ok: true, duplicate: true` no matter what had since happened to it,
 * and that is how a real creator was told "Clips sent to Ripple editors" four
 * times over a request that had already been DELIVERED hours earlier: no row
 * was created, no credits moved, and the client saw `res.ok` and toasted.
 *
 * A response that changed nothing must never render as success. So:
 *
 *   · AVAILABLE / CLAIMED — a genuine double press (two tabs, a retry, two
 *     clicks a frame apart). ONE request and ONE 4-credit debit, reported as a
 *     duplicate exactly as before. That property is the whole reason the
 *     deterministic key exists and it is UNCHANGED.
 *   · DELIVERED / CANCELLED — the key points at finished work. REFUSE, with the
 *     sentence that names the next real action, and let the caller's UI show it.
 *
 * ⚠️ WHY DELIVERED IS A REFUSAL AND NOT A FRESH KEY. A delivered cut already
 * has a way back to the editor: `requestEditRevision` (DELIVERED → CLAIMED,
 * below) returns it to the SAME editor with the creator's feedback, inside the
 * request they already paid 4 credits for. Opening a new key would charge a
 * SECOND 4 credits for the re-cut the revision loop does for free, on a press
 * the creator makes believing nothing happened. Refusing is reversible; a
 * surprise debit is not.
 *
 * ponytail: if paid re-cuts of a finished post are ever wanted, the smaller
 * change is to advance the pool branch's key on DELIVERED the way it already
 * advances on CANCELLED (app/api/posts/[id]/route.ts) — the charge then falls
 * out of the normal create path. That is a pricing decision, not this one.
 *
 * Returns `null` when the row belongs to a DIFFERENT creator, which is not a
 * collision this creator may be told anything about.
 */
export function resolveClientKeyCollision(
  existing: {
    readonly id: string;
    /** `null` on a request whose creator deleted their account. The guard below
     *  compares it against the LIVE caller's id, so `null !== creatorUserId` and
     *  a detached row is treated as somebody else's — which is the correct and
     *  already-implemented behaviour, not a new branch. */
    readonly creatorUserId: string | null;
    readonly creditsCharged: number;
    readonly status: string;
  } | null,
  creatorUserId: string,
): CreateEditRequestResult | null {
  if (!existing || existing.creatorUserId !== creatorUserId) return null;
  if (LIVE_EDIT_REQUEST_STATUSES.has(existing.status)) {
    return {
      ok: true,
      editRequestId: existing.id,
      creditsCharged: existing.creditsCharged,
      duplicate: true,
    };
  }
  return {
    ok: false,
    // 409, not 400: nothing about the request is malformed and retrying it
    // unchanged will never work. It conflicts with work that already exists.
    status: 409,
    reason: "REQUEST_ALREADY_FINISHED",
    message:
      existing.status === EDIT_REQUEST_STATUS.DELIVERED
        ? "These clips have already been edited and the cut is back. Ask for changes on the delivered video instead of sending them again."
        : "That edit request is closed. Start a new one to send these clips again.",
  };
}

/**
 * ═══ A DUPLICATE SUBMIT CARRIES CLIPS TOO — editing-intake-05 ══════════════
 *
 * `resolveClientKeyCollision`'s LIVE arm answers `ok:true, duplicate:true`
 * with the ORIGINAL request id and never looks at the ingredients the retry
 * brought with it. The composer keeps `editSubmitKeyRef` until a SUCCESS
 * (NewVideoComposer.tsx), so "press send, lose the response, add one more
 * clip, press again" is a real sequence — and the new object then sat in the
 * bucket with no `EditRequestAsset` row until the 24h TTL sweep binned it,
 * after a response that said "Your material is with the editors."
 *
 * THE INVARIANT: after a response that says SENT, every clip the creator
 * handed over is on the job. So the late ones are ATTACHED rather than
 * discarded — discarding is the other lawful answer, and it is the wrong one
 * here, because the paths the retry carries include the ones already on the
 * request (the tray re-sends the whole bundle) and deleting those would gut
 * the live job an editor may already be holding.
 *
 * Idempotent by storagePath, so a third press attaches nothing.
 *
 * ⚠️ Ownership was proven by step (2b) above, which runs BEFORE either
 * collision arm — this never signs or stores a path that was not already
 * verified as this creator's.
 *
 * Creation, duplicate append and staged-byte cleanup now share the creator's
 * advisory lock. Re-read the live request and paths under that lock so two
 * retries cannot append duplicate asset rows or race a refusal's cleanup.
 */
async function attachIngredientsOnDuplicate(
  result: CreateEditRequestResult,
  input: CreateEditRequestInput,
): Promise<CreateEditRequestResult> {
  if (!result.ok || !result.duplicate) return result;
  const carried = input.assets ?? [];
  if (carried.length === 0) return result;

  return prisma.$transaction(async (tx) => {
    const linked = await tx.editRequest.findUnique({ where: { id: result.editRequestId }, select: { scheduledPostId: true, creatorUserId: true } });
    if (linked?.scheduledPostId && !await lockLegacyEditorPost(tx, linked.scheduledPostId, input.creatorUserId)) {
      return { ok: false as const, status: 409 as const, reason: "PUBLISHING_TRANSPORT_OWNED" as const, message: EDIT_TRANSPORT_REFUSAL };
    }
    // Same lock as creation and staged-byte cleanup. A concurrent retry cannot
    // attach bytes while a refusal is deciding which paths are still orphans.
    await acquireTrialSubsidyLock(tx, input.creatorUserId);
    await tx.$queryRaw`SELECT "id" FROM "EditRequest" WHERE "id" = ${result.editRequestId} FOR UPDATE`;
    const current = await tx.editRequest.findUnique({ where: { id: result.editRequestId } });
    if (current && current.scheduledPostId !== linked?.scheduledPostId) return {
      ok: false as const, status: 409 as const, reason: "PUBLISHING_TRANSPORT_OWNED" as const, message: EDIT_TRANSPORT_REFUSAL,
    };
    const collision = resolveClientKeyCollision(current, input.creatorUserId);
    if (!collision || !collision.ok) return collision ?? {
      ok: false as const, status: 409 as const, reason: "REQUEST_ALREADY_FINISHED" as const,
      message: "That edit request is no longer available. Start a new request.",
    };
    const existing = await tx.editRequestAsset.findMany({
      where: { editRequestId: result.editRequestId }, select: { storagePath: true },
    });
    const already = new Set(existing.map((a) => a.storagePath));
    const missing = carried.filter((a) => !already.has(a.storagePath));
    if (missing.length && input.revalidateAssets && !await input.revalidateAssets()) return {
      ok: false as const, status: 409 as const, reason: "INVALID_ASSET_PATH" as const,
      message: "Your uploads could not be confirmed. Re-upload any missing files before retrying.",
    };
    if (missing.length) await tx.editRequestAsset.createMany({
      data: missing.map((a) => ({ ...a, editRequestId: result.editRequestId })), skipDuplicates: true,
    });
    return result;
  });
}

/** A previous paid link may be replaced only after its refund has finished. */
export function canReuseCancelledBatchLink(request: {
  status: string;
  creditsCharged: number;
  refundedAt: Date | null;
}): boolean {
  return request.status === EDIT_REQUEST_STATUS.CANCELLED &&
    (request.creditsCharged === 0 || request.refundedAt !== null);
}

export async function createEditRequest(
  input: CreateEditRequestInput,
): Promise<CreateEditRequestResult> {
  const videoCount = input.videoCount ?? 1;
  if (!Number.isInteger(videoCount) || videoCount < 1 || videoCount > 20) {
    return { ok: false, status: 400, reason: "INVALID_VIDEO_COUNT",
      message: "Choose between 1 and 20 finished videos." };
  }
  if (input.plannedPostIds && (input.plannedPostIds.length !== videoCount ||
      new Set(input.plannedPostIds).size !== videoCount ||
      input.plannedPostIds[0] !== input.scheduledPostId)) {
    return { ok: false, status: 400, reason: "INVALID_VIDEO_COUNT",
      message: "Choose one distinct planner post for each finished video." };
  }
  if (Boolean(input.plannedPostIds) !== Boolean(input.ingredientGroups) ||
      (input.ingredientGroups && (input.ingredientGroups.length !== videoCount ||
        new Set(input.ingredientGroups.flat()).size !== input.ingredientGroups.flat().length ||
        JSON.stringify(input.ingredientGroups.flat().slice().sort()) !==
          JSON.stringify((input.assets ?? []).map(asset => asset.storagePath).sort())))) {
    return { ok: false, status: 400, reason: "INVALID_VIDEO_COUNT",
      message: "Assign every source file to exactly one finished video." };
  }
  // ── (1) PLAN GATE — BEFORE ANY CREDIT CODE IS ENTERED. ──────────────────
  if (!isEditRequestEligiblePlan(input.plan)) {
    return {
      ok: false,
      status: 403,
      reason: "PLAN_NOT_ELIGIBLE",
      message:
        "Editing requests are available on the Pro and Max plans. " +
        "Upgrade to send a video to the editor pool.",
    };
  }

  // ── (2) THE REFERENCE VIDEO IS REQUIRED (Q12.3), SERVER-SIDE. ───────────
  // The DB also enforces it (NOT NULL + a non-blank CHECK) — this is the
  // friendly half, that one is the last line of defence.
  const referenceVideoId = (input.referenceVideoId ?? "").trim();
  if (!referenceVideoId) {
    return {
      ok: false,
      status: 400,
      reason: "NO_REFERENCE_VIDEO",
      message:
        "Attach a reference video before sending this request to the editors.",
    };
  }

  // ── (2a) AN EDITOR JOB NEEDS SOMETHING TO EDIT (owner, 2026-08-08). ─────
  // *"for autoediting material is required not optional"*.
  //
  // BEFORE THE DEBIT, deliberately: the 4 credits are charged at submit, so
  // accepting this shape would charge a creator for a job an editor opens and
  // finds empty. `evaluateEditRequestReadiness` refuses it one layer up (and
  // refuses the mirror shape, material with the toggle off, which only a stale
  // browser tab can still produce) — this is the authority, and it is the half
  // the owner stated in words.
  //
  // ⚠️ THE MIRROR IS DELIBERATELY *NOT* ENFORCED HERE. A request carrying
  // material with `autoEdit` off is the shape every pre-2026-08-08 row already
  // has, and this module is the ingestion point for those; refusing it would
  // make an existing, persisted shape unconstructible. The only path a BROWSER
  // can reach is `POST /api/editing/requests`, which does refuse it.
  if (input.autoEdit === true && (input.assets?.length ?? 0) === 0) {
    return {
      ok: false,
      status: 400,
      reason: "AUTO_EDIT_WITHOUT_MATERIAL",
      message:
        "Add at least one clip, photo or sound effect: an editor needs material to cut from.",
    };
  }

  // ── (2b) INGREDIENT OWNERSHIP — reject any path outside this creator's own
  // namespace, BEFORE money moves. A client-named key could otherwise point at
  // another user's object and hand it to an editor.
  for (const asset of input.assets ?? []) {
    if (!isOwnedEditRequestAssetPath(asset.storagePath, input.creatorUserId)) {
      return {
        ok: false,
        status: 400,
        reason: "INVALID_ASSET_PATH",
        message:
          "One of the uploaded files could not be verified. Re-upload your ingredients and try again.",
      };
    }
  }

  // ── (2d) THERE IS NO DISCORD GATE ON THIS PATH. ────────────────────────
  //
  // Owner, 2026-08-29: *"auto editing shoudlnt need discord connection"* —
  // deliberately superseding their own 2026-08-14 ruling (*"for autoediting the
  // user must be in the discord server, add a check to see if theyre in
  // there"*), which this step used to enforce with a 403 and its own refusal
  // reason. A creator with NO Discord link creates edit requests normally.
  //
  // ⛔ Do not re-add it, here or in a caller. `lib/discord/auto-edit-gate.ts`
  // carries both rulings; the surviving Discord check is the composer's
  // OPTIONAL nudge. This has NO bearing on `lib/editor/onboarding.ts`, where
  // Discord still gates an editor's PAYOUT by a separate live ruling.
  const clientKey = normalizeEditRequestClientKey(input.clientKey);
  const editRequestId = clientKey
    ? editRequestIdFromClientKey(input.creatorUserId, clientKey)
    : createId();
  const now = new Date();
  const claimDeadlineAt = new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS);

  if (clientKey) {
    const existing = await prisma.editRequest.findUnique({
      where: { id: editRequestId },
      select: {
        id: true,
        creatorUserId: true,
        creditsCharged: true,
        videoCount: true,
        status: true,
      },
    });
    if (existing?.creatorUserId === input.creatorUserId && existing.videoCount !== videoCount) {
      return { ok: false, status: 409, reason: "REQUEST_ALREADY_FINISHED",
        message: "This submission key already belongs to a request with a different video count." };
    }
    const collision = resolveClientKeyCollision(existing, input.creatorUserId);
    if (collision) return attachIngredientsOnDuplicate(collision, input);
  }

  let outcome: CreateEditRequestResult;
  try {
  outcome = await prisma.$transaction<CreateEditRequestResult>(
    async (tx) => {
      // Post precedes the creator advisory/credit locks and every child write.
      if (input.plannedPostIds) {
        // Lock all originals in one stable order before reading a prior paid
        // link. Concurrent recreates see the winner, and overlapping batches
        // cannot deadlock by choosing different first output cards.
        for (const postId of [...input.plannedPostIds].sort()) {
          if (!await lockLegacyEditorPost(tx, postId, input.creatorUserId)) {
            return { ok: false, status: 409, reason: "PUBLISHING_TRANSPORT_OWNED", message: EDIT_TRANSPORT_REFUSAL };
          }
        }
        const ownedPosts = await tx.scheduledPost.findMany({
          where: { id: { in: [...input.plannedPostIds] }, userId: input.creatorUserId },
          select: { id: true, referenceVideoId: true, videoId: true, publishJobId: true, batchEditRequestId: true,
            editClaimDueAt: true, editDeliveryDueAt: true,
            _count: { select: { targets: true } },
            editAssets: { where: { uploadedAt: { not: null } }, select: { id: true }, take: 1 } },
        });
        if (ownedPosts.length !== input.plannedPostIds.length ||
            ownedPosts.some((post) => !post.referenceVideoId || post.editAssets.length === 0 ||
              post.videoId !== null || post.publishJobId !== null || post._count.targets !== 0)) {
          return { ok: false, status: 409, reason: "INVALID_VIDEO_COUNT",
            message: "Each source post must have its reference and clips, with no scheduled video or publish job, before editing starts." };
        }
        // Read after the row locks above: a named hand-off that committed
        // first is visible here, and nothing has been charged yet.
        if (ownedPosts.some((post) => post.editClaimDueAt || post.editDeliveryDueAt)) {
          return postWithNamedEditorRefusal();
        }
        const priorIds = [...new Set(ownedPosts.map((post) => post.batchEditRequestId).filter((id): id is string => id !== null))];
        if (priorIds.length) {
          const prior = await tx.editRequest.findMany({
            where: { id: { in: priorIds }, creatorUserId: input.creatorUserId },
            select: { id: true, status: true, creditsCharged: true, refundedAt: true },
          });
          // A cancelled, fully refunded request is historical evidence, not an
          // active hold. Never replace an active/delivered or unrefunded link.
          if (prior.length !== priorIds.length || prior.some((request) => !canReuseCancelledBatchLink(request))) {
            return { ok: false, status: 409, reason: "INVALID_VIDEO_COUNT",
              message: "A source post is still linked to an editing job. Finish or refund that job before retrying." };
          }
        }
      } else if (input.scheduledPostId) {
        if (!await lockLegacyEditorPost(tx, input.scheduledPostId, input.creatorUserId)) {
          return { ok: false, status: 409, reason: "PUBLISHING_TRANSPORT_OWNED", message: EDIT_TRANSPORT_REFUSAL };
        }
        // Read after the row lock: a named hand-off that committed first is
        // visible here, and nothing has been charged yet, so returning is safe.
        const clocks = await tx.scheduledPost.findUnique({
          where: { id: input.scheduledPostId },
          select: { editClaimDueAt: true, editDeliveryDueAt: true, referenceVideoId: true },
        });
        // HAND_OFF supplies the post's reference. A detach can commit between
        // the route's first read and this row lock; reject before any debit.
        if (input.clientKey?.startsWith("post-handoff:") &&
            (!clocks?.referenceVideoId?.trim() || clocks.referenceVideoId.trim() !== referenceVideoId)) {
          return { ok: false, status: 409, reason: "NO_REFERENCE_VIDEO",
            message: "Add a reference video before sending clips to an editor." };
        }
        if (clocks?.editClaimDueAt || clocks?.editDeliveryDueAt) return postWithNamedEditorRefusal();
      }
      // ── (3) THE FREE TRIAL'S SUBSIDISED-EDIT CAP. ───────────────────────
      //
      // Owner, 2026-08-08: posting and warm-up are covered by the partnership,
      // "auto-editing is not. I'm going to have to subsidize that." A DELIVERED
      // edit accrues real cash to a human editor, so a $0-revenue trial account
      // is the one kind of account that can put money on Ripple's books. This
      // is the bound on how much.
      //
      // ⚠️ IT IS NOT THE CREDIT GATE, AND THE CREDIT GATE CANNOT REPLACE IT.
      // As of 2026-08-13 there is no credit gate here to replace it WITH: the
      // owner took the trial off credits entirely, so a trialing account is not
      // metered and `debitCreditsInTx` returns NOT_CREDIT_METERED for it. This
      // count-based cap is now the ONLY thing bounding Ripple's editor spend on
      // an unpaid account.
      //
      // It was already the only real one. The old `TRIAL_GRANT_CREDITS` (30)
      // was never a cap on edits: credits were fungible (30 bought SEVEN edits
      // at 4 apiece if the creator never posted), they ROLL OVER, the nightly
      // cycle driver topped metered accounts up, and both Q14 timeout sweeps
      // refund spend so it could be re-spent. The bound has to be counted in
      // EDITS. See lib/editor/trial-subsidy.ts.
      //
      // ORDER IS LOAD-BEARING, THREE TIMES OVER:
      //   · the LOCK is the FIRST statement in the transaction, before the read
      //     it protects — a lock taken after its read is as good as no lock;
      //   · the check is BEFORE the debit, because this function RETURNS
      //     refusals rather than throwing and a return COMMITS. Checking after
      //     the charge would refuse the request and keep the creator's 4
      //     credits;
      //   · the trial columns are read in THIS transaction, so the trial state
      //     and the count come from one snapshot.
      await acquireTrialSubsidyLock(tx, input.creatorUserId);
      if (clientKey) {
        const existing = await tx.editRequest.findUnique({
          where: { id: editRequestId },
          select: {
            id: true,
            creatorUserId: true,
            creditsCharged: true,
            videoCount: true,
            status: true,
          },
        });
        if (existing?.creatorUserId === input.creatorUserId && existing.videoCount !== videoCount) {
          return { ok: false, status: 409, reason: "REQUEST_ALREADY_FINISHED",
            message: "This submission key already belongs to a request with a different video count." };
        }
        // Returning COMMITS (see the note above), and that is safe on both
        // arms: the only statement so far is the advisory lock, and neither a
        // duplicate nor a refusal has written anything to commit.
        const collision = resolveClientKeyCollision(
          existing,
          input.creatorUserId,
        );
        if (collision) return collision;
      }
      const creator = await tx.user.findUnique({
        where: { id: input.creatorUserId },
        // ⚠️ `plan` AND `autoEditingEnabled` ARE LOAD-BEARING IN THIS SELECT,
        // and each one closes a finding of its own. A `select` is not a
        // detail here; it is the gate.
        //
        //  · `plan` — editing-intake-04. `isTrialFunded` (lib/trial-gate.ts)
        //    exempts `user.plan === "ADMIN"` on an OPTIONAL field, so omitting
        //    it made every ADMIN row carrying a `trialEndsAt` a TRIAL inside
        //    this transaction: the gate on screen said unlimited
        //    (`remainingTrialEdits` DOES select `plan`), the sixth submit was
        //    refused with the trial sentence, and five rows were stamped
        //    `trialSubsidised` on an account funding nothing. The display and
        //    the in-transaction cap must come from one predicate; that means
        //    one SELECT.
        //  · `autoEditingEnabled` — editing-intake-02, checked below.
        select: {
          stripeSubscriptionId: true,
          creatorTrialAcceptedAt: true, creatorTrialCompletedAt: true, trialEndsAt: true,
          plan: true,
          autoEditingEnabled: true,
          //  · `adminRole` / `createdAt` — step (4): a full admin is never
          //    limited, and `createdAt` anchors the billing period the monthly
          //    edits are counted in.
          adminRole: true,
          createdAt: true,
        },
      });

      // ── (3a) THE CREATOR'S OWN AUTO-EDITING SWITCH. ────────────────────
      //
      // editing-intake-02. `/editing` (app/editing/require-editing-access.ts)
      // and `GET /api/creator/editing-queue` both honour this flag; no submit
      // door did. HERE, at the ONE choke point every charged door routes
      // through — the standalone POST, the composer's `ripple:pool` HAND_OFF
      // and `lib/editor/batch-edit-assign.ts` all reach this function — so a
      // guard per caller is not needed and a future fourth door inherits it.
      //
      // ⚠️ BEFORE THE DEBIT, for the same reason the trial cap is: this
      // function RETURNS refusals rather than throwing, and a return COMMITS.
      // Refusing after the charge would take the 4 credits and create nothing.
      //
      // A missing row, or a `null` column on an unmigrated account, reads as
      // ON — the same fail-safe direction `require-editing-access.ts` takes
      // (`!== false`), so nobody is locked out by an absent value.
      if (creator?.autoEditingEnabled === false) {
        return {
          ok: false as const,
          status: 403 as const,
          reason: "EDITING_DISABLED" as const,
          message:
            "Auto editing is switched off for your account. " +
            "Turn it back on in Settings to send videos to the editors.",
        };
      }

      const budget = await assertTrialEditBudget(
        tx,
        input.creatorUserId,
        creator,
        now,
        videoCount,
      );
      if (!budget.allowed) {
        return {
          ok: false as const,
          // 403, matching PLAN_NOT_ELIGIBLE: this is an ENTITLEMENT refusal,
          // not a payment one. A 402 would push the client into the
          // buy-top-ups upsell, and buying credits does not unblock it.
          status: 403 as const,
          reason: "TRIAL_EDIT_LIMIT" as const,
          message: budget.message,
        };
      }

      if (input.revalidateAssets && !await input.revalidateAssets()) return {
        ok: false as const, status: 409 as const, reason: "INVALID_ASSET_PATH" as const,
        message: "Your uploads could not be confirmed. Re-upload any missing files before retrying.",
      };

      // ── (4) CHARGE ONLY WHAT THE PLAN DOES NOT INCLUDE (2026-10-23). ────
      // Owner: *"Just offer editing services for Pro and Max. Don't offer any
      // credits."* / *"I want the credit packs live so people can buy editing
      // if they want"*.
      //
      //   · TRIAL (`budget.subsidised`) — never debited. The trial grant is
      //     gone, so a debit here would refuse every trial edit; the five-edit
      //     cap above is the trial's whole bound.
      //   · ADMIN plan / full admin — no limit and no debit.
      //   · PRO / MAX — the month's included edits are free; only the videos
      //     over them are debited, from purchased credits.
      //
      // ⚠️ THE COUNT IS READ HERE, UNDER THE ADVISORY LOCK TAKEN ABOVE, so two
      // submits at limit - 1 serialise and exactly one gets the last free edit.
      let creditsCharged = 0;
      const exempt =
        budget.subsidised || input.plan === "ADMIN" || isCreditExemptUser(creator ?? {});
      if (!exempt) {
        const included = creator
          ? await remainingMonthlyEdits(
              tx,
              { id: input.creatorUserId, createdAt: creator.createdAt, adminRole: creator.adminRole },
              input.plan,
              now,
            )
          : 0;
        // Limit 0 = editing paused: refused before any debit, and not a 402,
        // so no client offers a pack that would not unblock it.
        if (included === "PAUSED") {
          return {
            ok: false as const,
            status: 403 as const,
            reason: "EDITING_DISABLED" as const,
            message: MONTHLY_EDITING_PAUSED_MESSAGE,
          };
        }
        const paidUnits = paidEditUnits(videoCount, included);
        if (paidUnits > 0) {
          const debit = await debitCreditsInTx(tx, {
            userId: input.creatorUserId,
            plan: input.plan,
            action: "EDIT",
            unitCount: paidUnits,
            refType: EDIT_REQUEST_REF_TYPE,
            refId: editRequestId,
            idempotencyKey: editRequestChargeKey(editRequestId),
            memo: "Edit request submitted",
          });

          if (!debit.ok) {
            // A refusal must NOT create the request. Returning (rather than
            // throwing) leaves nothing written because no write has happened yet.
            const overLimit = debit.reason === "INSUFFICIENT_CREDITS";
            return {
              ok: false as const,
              status: 402 as const,
              reason: overLimit ? ("MONTHLY_EDIT_LIMIT" as const) : debit.reason,
              message: overLimit ? MONTHLY_EDIT_LIMIT_MESSAGE : debit.message,
              requiredCredits: debit.requiredCredits,
              balanceCredits: debit.balanceCredits,
              shortfallCredits: debit.shortfallCredits,
            };
          }
          creditsCharged = debit.metered ? debit.chargedCredits : 0;
        }
      }

      try {
      await tx.editRequest.create({
        data: {
          id: editRequestId,
          creatorUserId: input.creatorUserId,
          brandId: input.brandId ?? null,
          campaignId: input.campaignId ?? null,
          referenceVideoId,
          referenceVideoType: input.referenceVideoType ?? null,
          referenceVideoSnapshot:
            input.referenceVideoSnapshot ?? undefined,
          title: input.title ?? null,
          caption: input.caption ?? null,
          notes: input.notes ?? null,
          // The planner row this was raised from (composer Plan path), or null
          // for the /editing flow where Q12.6 mints one later.
          scheduledPostId: input.scheduledPostId ?? null,
          plannedPostIds: input.plannedPostIds ? [...input.plannedPostIds] : undefined,
          ingredientGroups: input.ingredientGroups ? input.ingredientGroups.map(group => [...group]) : undefined,
          // ── THE AUTO-EDIT PAIR. Derived TOGETHER from one input, by the one
          // function that owns the mapping, so `autoEdit=false` with a stage
          // (an automated pass queued over footage nobody consented to) is not
          // expressible here. The DB CHECK
          // `EditRequest_autoEdit_stage_coherent` is the second, independent
          // guard for a path that never comes through this module.
          //
          // ⚠️ status is STILL `AVAILABLE` even when autoEdit is true. The
          // request goes into the human pool exactly as it always did, so both
          // Q14 sweeps still reach it. There is no automated editing engine in
          // this repo; a request parked out of the pool waiting for one would
          // sit forever with the creator's 4 credits spent.
          autoEdit: input.autoEdit === true,
          autoEditStage: initialAutoEditStage(input.autoEdit),
          // ── THE SUBSIDY STAMP. Written from the SAME verdict that enforced
          // the cap four statements up, so the stamp and the bound can never
          // disagree about who is trial-funded. Written ONCE, never updated:
          // "was this creator on Ripple's money when they were charged" is a
          // fact about a moment, and every column a later join could read
          // (`User.trialEndsAt`) is nulled by the trial-recycle guard, nulled
          // by `deactivatePro`, and overwritten by trial-restore. See
          // lib/editor/trial-subsidy.ts#summariseTrialSubsidy.
          trialSubsidised: budget.subsidised,
          status: EDIT_REQUEST_STATUS.AVAILABLE,
          creditsCharged,
          videoCount,
          claimDeadlineAt,
          batchGroupId: input.batchGroupId ?? null,
          ...(input.assets && input.assets.length > 0
            ? { assets: { create: input.assets.map((a) => ({ ...a })) } }
            : {}),
        },
        select: { id: true },
      });
      } catch (err) {
        const code =
          typeof err === "object" && err !== null
            ? (err as { code?: string }).code
            : undefined;
        if (clientKey && code === "P2002") {
          const raced = await tx.editRequest.findUnique({
            where: { id: editRequestId },
            select: {
              id: true,
              creatorUserId: true,
              creditsCharged: true,
              status: true,
            },
          });
          const collision = resolveClientKeyCollision(
            raced,
            input.creatorUserId,
          );
          // ⚠️ ONLY THE LIVE ARM MAY RETURN FROM HERE. A return COMMITS, and
          // the debit is four statements up: answering a REFUSAL at this point
          // would take the creator's 4 credits and create nothing. A row that
          // lost this race was created moments ago and is therefore AVAILABLE,
          // so the refusal arm is unreachable in practice; falling through to
          // `throw err` rolls the debit back if it ever is reached.
          if (collision && collision.ok) return collision;
        }
        throw err;
      }

      // Set the board default exactly once, in the same transaction as intake.
      // Duplicate submissions return above and preserve the creator's later move.
      if (input.plannedPostIds) {
        const linked = await tx.scheduledPost.updateMany({
          where: { id: { in: [...input.plannedPostIds] }, userId: input.creatorUserId, ...NAMED_JOB_FREE },
          data: { creativePhase: "EDITING", batchEditRequestId: editRequestId },
        });
        if (linked.count !== input.plannedPostIds.length) {
          throw new Error("A planner post disappeared while submitting the batch.");
        }
      } else if (input.scheduledPostId) {
        // The pool keeps its note on EditRequest.notes, so a NAMED hand-off
        // note left on the row from an earlier round is stale and must not
        // reach an editor surface. Cleared HERE, inside the debit's
        // transaction, and not in the PATCH route: a refused or rolled-back
        // send then changes nothing, and the route's pool branch performs no
        // ScheduledPost write before its promotion charge
        // (lib/scheduling/__tests__/promotion-seam-call-site.test.ts).
        const linked = await tx.scheduledPost.updateMany({
          where: { id: input.scheduledPostId, userId: input.creatorUserId, ...NAMED_JOB_FREE },
          data: { creativePhase: "EDITING", editorHandOffNote: null },
        });
        // A THROW, never a return: a return COMMITS the debit above.
        if (linked.count !== 1) throw new PostWithNamedEditorError();
      }

      return { ok: true as const, editRequestId, creditsCharged, duplicate: false };
    },
    CREDIT_TX_OPTIONS,
  );
  } catch (err) {
    // The transaction rolled back (debit included); answer the refusal.
    if (err instanceof PostWithNamedEditorError) return postWithNamedEditorRefusal();
    throw err;
  }

  // Fan out to every editor in scope (Q12.4).
  //
  // OUTSIDE the transaction, which has already COMMITTED by this line — so
  // there is no longer a transaction for a notification failure to roll back.
  // The fan-out is bounded (recipient cap + concurrency cap + wall-clock
  // deadline) and never throws; see lib/editor/notifications.ts. The `.catch`
  // is belt-and-braces against a future refactor reintroducing a throwing path.
  if (outcome.ok && !outcome.duplicate) {
    await notifyEditorsRequestAvailable(
      editRequestId,
      input.brandId ?? null,
      input.title ?? input.caption ?? "New edit request",
    ).catch(() => undefined);
  }

  // editing-intake-05 — the OTHER duplicate arm (the in-transaction collision
  // and the P2002 race), so both doors leave the same guarantee behind.
  return attachIngredientsOnDuplicate(outcome, input);
}

// ═══════════════════════════════════════════════════════════════════════════
// CLAIM — the first-to-claim race (Q12.2)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A refusal reason the CLIENT can act on, not just render.
 *
 * `AT_CAPACITY` exists because a cap refusal and a lost race are different
 * events that used to be indistinguishable: both would have been a 4xx with a
 * sentence in it. The board disables the Accept control on the former and shows
 * a neutral "someone got there first" on the latter, so it needs the machine
 * form, not the prose.
 */
export const CLAIM_REFUSAL = {
  /** Not a marketplace editor, or switched off. */
  NOT_ELIGIBLE: "NOT_ELIGIBLE",
  /** No such request, or out of this editor's scope (deliberately the same). */
  NOT_FOUND: "NOT_FOUND",
  /**
   * Another editor won the compare-and-set. A NORMAL outcome in a pool.
   *
   * ⚠️ MEANS WHAT IT SAYS, SINCE 2026-09-06. This used to be the answer for
   * EVERY in-scope row that was not AVAILABLE, so an editor clicking Accept on
   * a job the CREATOR had withdrawn was told "Another editor already claimed
   * this request." That is not a vague message, it is a false statement about a
   * third party, and it sends the editor looking for a colleague who does not
   * exist. The three reasons below split it up; this one now fires only when
   * the row really is CLAIMED by somebody else.
   */
  ALREADY_CLAIMED: "ALREADY_CLAIMED",
  /**
   * The creator withdrew it, or the 24h no-claim sweep cancelled it. Nobody
   * claimed anything — the job is simply gone, and the board should drop the
   * row rather than offer a retry.
   */
  WITHDRAWN: "WITHDRAWN",
  /** A cut is already in. The row is finished from the pool's point of view. */
  ALREADY_DELIVERED: "ALREADY_DELIVERED",
  /**
   * This editor already holds it — a double-click, or a stale board. Distinct
   * from ALREADY_CLAIMED because the action is "open it", not "find another
   * job", and telling someone another editor took the job they are holding is
   * the most confusing sentence of the set.
   */
  ALREADY_YOURS: "ALREADY_YOURS",
  /** The editor is already holding EDITOR_MAX_ACTIVE_CLAIMS jobs. */
  AT_CAPACITY: "AT_CAPACITY",
  /**
   * Owner, 2026-08-14: Discord + PayPal + a signed tax form come "before
   * they're able to accept jobs". `lib/editor/onboarding.ts` is the one
   * predicate; see `EDITOR_ONBOARDING_BLOCKS_CLAIMING` there for the on/off
   * switch.
   */
  NOT_ONBOARDED: "NOT_ONBOARDED",
  /**
   * The editor holds a seat on an org that turned OFF outside work, and this
   * job is not that org's. 403. The message names the org as the actor.
   */
  ORG_RESTRICTS_OUTSIDE: "ORG_RESTRICTS_OUTSIDE",
} as const;

export type ClaimRefusal = (typeof CLAIM_REFUSAL)[keyof typeof CLAIM_REFUSAL];

export type ClaimEditRequestResult =
  | {
      ok: true;
      editRequestId: string;
      /** `null` on a detached request (creator deleted). Unreachable via this
       *  path in practice: a claim requires status AVAILABLE, which is an
       *  OUTSTANDING status and therefore blocks the account delete. Declared
       *  honestly anyway so the guard stays visible if that rule ever changes. */
      creatorUserId: string | null;
      /** Including the one just claimed. Feeds the confirmation email + board. */
      activeClaims: number;
    }
  | {
      ok: false;
      /**
       * ⚠️ 429 IS THE CAP, AND IT IS NOT 409 ON PURPOSE. The board already
       * treats 409 as "you lost the race — normal, try another row"; reusing it
       * for the cap would make a hard refusal look like bad luck and would keep
       * the Accept control enabled. 429 ("too many") is the one status whose
       * plain meaning is "you have too many of these open", and no other branch
       * of this function returns it.
       */
      status: 403 | 404 | 409 | 429;
      reason: ClaimRefusal;
      message: string;
      /** Present on AT_CAPACITY so the client can say "6 of 6" without guessing. */
      activeClaims?: number;
      maxActiveClaims?: number;
    };

/**
 * CLAIM — atomic, and the CAS is copied verbatim from `acceptEditTask`
 * (lib/editor/pool.ts:255-267): a single `updateMany` guarded on the full prior
 * state, so the loser of a concurrent claim matches 0 rows and gets a 409.
 *
 * The ONE generalisation: the old `brandId` term becomes the SCOPE term from
 * lib/editor/scope.ts, folded into the SAME predicate. A brand-scoped editor
 * claiming an out-of-scope request matches 0 rows in one statement — no separate
 * read-then-check window, and no cross-org existence leak (it 404s, exactly as
 * `acceptEditTask` does).
 *
 * ═══ THE SIX-JOB CAP, AND WHY THE CAS ALONE CANNOT ENFORCE IT ═══════════════
 * Owner, 2026-09-24: allow up to six active editor jobs.
 *
 * The existing CAS makes it impossible for TWO EDITORS to claim ONE REQUEST. It
 * says nothing about ONE EDITOR claiming TWO REQUESTS at the same instant, and
 * that is exactly the shape a cap has to survive: two tabs, two rows, both
 * count 5, both pass, the editor ends at 7. Row-level locking does not help —
 * the two statements touch DIFFERENT rows and never conflict, and under
 * Postgres's default READ COMMITTED each `count` sees a snapshot taken before
 * the other transaction committed.
 *
 * So the count is taken UNDER A TRANSACTION-SCOPED ADVISORY LOCK KEYED ON THE
 * EDITOR (`pg_advisory_xact_lock`), acquired as the FIRST statement in the
 * transaction. Concurrent claims by the SAME editor serialise behind it and the
 * second one re-reads a count that already includes the first; claims by
 * DIFFERENT editors hash to different keys and never block each other, so the
 * marketplace's whole point — a fast, contended, first-to-claim pool — is
 * untouched. The lock releases at COMMIT/ROLLBACK, so a failed claim cannot
 * strand it. This is the same idiom lib/ultra/schedule-context.ts uses to stop
 * two dispatches picking one grid slot and lib/campaign-archive.ts uses to stop
 * two activations over-restoring one headroom.
 *
 * ⚠️ THE LOCK IS BEST-EFFORT ONLY IN THE SENSE THAT A CLIENT WITHOUT
 * `$executeRaw` SKIPS IT (the lighter unit mocks), matching the in-repo
 * precedent. On real Postgres it is the primary and only guard — there is no
 * unique-index backstop available for "at most N rows", so do NOT delete the
 * lock on the theory that the count is enough. `lib/editor/__tests__/claim-cap.test.ts`
 * asserts the lock is taken, with the editor-scoped key, BEFORE the count.
 *
 * ═══ THE CAP IS CHECKED BEFORE THE CAS, NOT AFTER ══════════════════════════
 * Checking after would mean claiming the row and then rolling back — which
 * works, but burns a CAS the losing editor of a genuine race would otherwise
 * have won, and turns a refusal into a phantom claim visible to any concurrent
 * reader mid-transaction. Refuse first; touch nothing.
 */
export async function claimEditRequest(
  editRequestId: string,
  editorUserId: string,
  actingBrandId: string | null,
): Promise<ClaimEditRequestResult> {
  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  if (!scopeWhere) {
    // Unprovisioned / inactive / brand editor with no org → reaches nothing.
    // 403 (not 404): the editor's own entitlement is the problem, and telling
    // them so leaks nothing about which requests exist.
    return {
      ok: false,
      status: 403,
      reason: CLAIM_REFUSAL.NOT_ELIGIBLE,
      message:
        "Your editor account is not active in the Ripple editing marketplace.",
    };
  }

  // ⚠️ THE ONBOARDING GATE — BEFORE the transaction, and OUTSIDE the lock: a
  // refusal here touches nothing, exactly like the scope check above. See
  // `lib/editor/onboarding.ts` for the flag and the three-step composition
  // (Discord, PayPal destination, signed tax form). A client-side hidden
  // button is NOT this gate — this is the one that actually refuses.
  if (EDITOR_ONBOARDING_BLOCKS_CLAIMING) {
    const onboarding = await getEditorOnboardingRoadmap(editorUserId);
    if (!isEditorOnboardingComplete(onboarding)) {
      return {
        ok: false,
        status: 403,
        reason: CLAIM_REFUSAL.NOT_ONBOARDED,
        message: editorOnboardingRefusalMessage(onboarding),
      };
    }
  }

  // ⚠️ ORG OUTSIDE-WORK GATE — AFTER eligibility/onboarding, BEFORE the cap.
  // CLAIM ONLY. Deliver / release / escalate / payout must never read this
  // flag: in-flight work finishes. A restricted editor with a free slot must
  // get ORG_RESTRICTS_OUTSIDE, not AT_CAPACITY.
  const target = await prisma.editRequest.findUnique({
    where: { id: editRequestId },
    select: { brandId: true, scheduledPostId: true },
  });
  if (target) {
    const restricting = await findRestrictingEditorOrg(
      editorUserId,
      target.brandId,
    );
    if (restricting) {
      return {
        ok: false,
        status: 403,
        reason: CLAIM_REFUSAL.ORG_RESTRICTS_OUTSIDE,
        message: orgRestrictsOutsideWorkMessage(restricting.orgName),
      };
    }
  }

  const now = new Date();
  const result = await prisma.$transaction<ClaimEditRequestResult>(async (tx) => {
    // ── 1. SERIALISE THIS EDITOR'S CONCURRENT CLAIMS. FIRST STATEMENT. ────
    // Everything after this point — the count AND the CAS — happens with every
    // other in-flight claim by the SAME editor queued behind us. A different
    // editor hashes to a different key and is not delayed at all. Released
    // automatically at COMMIT/ROLLBACK.
    await acquireEditorClaimLock(tx, editorUserId);

    // A retry of this editor's existing claim is not a request for a second
    // slot. Preserve the established ALREADY_YOURS result before the cap gate.
    const alreadyMine = await tx.editRequest.findFirst({
      where: { id: editRequestId, status: EDIT_REQUEST_STATUS.CLAIMED, editorUserId, ...scopeWhere },
      select: { id: true },
    });
    if (alreadyMine) {
      return { ok: false, status: 409, reason: CLAIM_REFUSAL.ALREADY_YOURS, message: "You are already working on this job." };
    }

    // ── 2. THE CAP, READ INSIDE THE LOCK. ────────────────────────────────
    // Because the lock is held, this count already includes any claim a
    // concurrent request by this editor committed — which is the whole reason
    // the lock exists. Outside it, two tabs both read 5 and the editor ends
    // at 7.
    const activeClaims = await countActiveClaims(editorUserId, tx, target?.scheduledPostId ?? undefined);
    if (activeClaims >= EDITOR_MAX_ACTIVE_CLAIMS) {
      const totalActiveClaims = await countActiveClaims(editorUserId, tx);
      return {
        ok: false,
        status: 429,
        reason: CLAIM_REFUSAL.AT_CAPACITY,
        message: `You're already working on ${totalActiveClaims} ${totalActiveClaims === 1 ? "job" : "jobs"}. Deliver one before claiming another: the limit is ${EDITOR_MAX_ACTIVE_CLAIMS}.`,
        activeClaims: totalActiveClaims,
        maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
      };
    }

    // ── 3. THE RACE, UNCHANGED. ──────────────────────────────────────────
    const claim = await tx.editRequest.updateMany({
      where: {
        id: editRequestId,
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        editorUserId: null,
        ...scopeWhere,
      },
      data: {
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId,
        claimedAt: now,
        deliveryDeadlineAt: new Date(
          now.getTime() + EDIT_REQUEST_DELIVERY_WINDOW_MS,
        ),
      },
    });

    if (claim.count > 0) {
      // ── A HUMAN TOOK IT, SO THE AUTOMATED PASS IS MOOT. ─────────────────
      // A SEPARATE, NARROWER statement rather than another key in the CAS's
      // `data`: the claim predicate above is copied verbatim from
      // `acceptEditTask` and is the thing that makes two simultaneous claims
      // impossible — widening it is how that guarantee gets accidentally
      // weakened. This one is guarded on `autoEditStage: PENDING`, so it is a
      // no-op for the overwhelming majority of requests (stage null, the
      // toggle off) and for one already RUNNING — which the transition table
      // deliberately does NOT allow to be skipped, because a human claiming
      // mid-run must not erase the fact that a pass was running.
      //
      // Inside the same transaction as the claim, so "claimed" and
      // "superseded" commit together.
      await tx.editRequest.updateMany({
        where: { id: editRequestId, autoEditStage: AUTO_EDIT_STAGE.PENDING },
        data: { autoEditStage: AUTO_EDIT_STAGE.SKIPPED },
      });
    }

    if (claim.count === 0) {
      // Distinguish "already taken" from "not yours / gone" WITHOUT leaking
      // out-of-scope existence: the probe is scope-bounded, so an out-of-scope
      // id is indistinguishable from a missing one.
      //
      // ⛳ AND SAY WHICH (2026-09-06). The probe used to select `{ id: true }`
      // only, so every in-scope row that was not AVAILABLE came back as
      // "Another editor already claimed this request." Measured on the lane: a
      // creator withdrew qa-ea-m-1 (DELETE, refunded 4 credits) and the next
      // editor to click Accept was told a colleague had taken it. Nobody had.
      // A refusal that names a third party who does not exist is worse than a
      // vague one — the editor goes looking for them.
      //
      // The status is already in the row we are fetching; reading it costs
      // nothing and turns one wrong sentence into four true ones.
      const existing = await tx.editRequest.findFirst({
        where: { id: editRequestId, ...scopeWhere },
        select: { id: true, status: true, editorUserId: true },
      });
      if (!existing) {
        return {
          ok: false,
          status: 404,
          reason: CLAIM_REFUSAL.NOT_FOUND,
          message: "Request not found.",
        };
      }
      if (existing.status === EDIT_REQUEST_STATUS.CANCELLED) {
        return {
          ok: false,
          status: 409,
          reason: CLAIM_REFUSAL.WITHDRAWN,
          message: "This job was withdrawn and is no longer available.",
        };
      }
      if (existing.status === EDIT_REQUEST_STATUS.DELIVERED) {
        return {
          ok: false,
          status: 409,
          reason: CLAIM_REFUSAL.ALREADY_DELIVERED,
          message: "This job has already been delivered.",
        };
      }
      if (existing.editorUserId === editorUserId) {
        // A double-click, or a board that has not refreshed. They already have
        // it; the useful instruction is to open it, not to look elsewhere.
        return {
          ok: false,
          status: 409,
          reason: CLAIM_REFUSAL.ALREADY_YOURS,
          message: "You are already working on this job.",
        };
      }
      return {
        ok: false,
        status: 409,
        reason: CLAIM_REFUSAL.ALREADY_CLAIMED,
        message: "Another editor already claimed this request.",
      };
    }

    // ── 4. THE PAY. Owner, 2026-08-15: "paid on request not on delivery". ──
    //
    // ⚠️ THIS IS THE MINT, AND IT MOVED HERE FROM `deliverEditRequest`. A CLAIM
    // now owes the editor money, whether or not a cut is ever handed in and
    // whether or not the creator approves it. See
    // `recordEditorEarningInTx`'s docblock for why "on request" is not
    // physically reachable and the claim is the earliest instant that is.
    //
    // INSIDE the claim transaction, AFTER the CAS won: only the editor who
    // actually matched 1 row reaches this line, so a lost race mints nothing.
    // "Claimed" and "earned" therefore commit together — a crash between them
    // cannot leave a claimed job that owes nothing.
    //
    // Idempotent by the partial unique (`WHERE forfeitedAt IS NULL`), so a
    // retried claim is a no-op and a job whose PREVIOUS editor forfeited mints
    // a fresh accrual for the new one rather than silently paying them nothing.
    await recordEditorEarningInTx(tx, { editorUserId, editRequestId });

    const row = await tx.editRequest.findUnique({
      where: { id: editRequestId },
      select: { creatorUserId: true },
    });
    if (!row) {
      return {
        ok: false,
        status: 404,
        reason: CLAIM_REFUSAL.NOT_FOUND,
        message: "Request not found.",
      };
    }
    return {
      ok: true,
      editRequestId,
      creatorUserId: row.creatorUserId,
      // +1 for the one we just took. Counted arithmetically rather than
      // re-queried: we hold the lock, so no other claim by this editor can have
      // landed in between, and a second COUNT(*) on the claim path is pure cost.
      activeClaims: activeClaims + 1,
    };
  });

  // Q12.4 — CLAIM CONFIRMATION to the winner, after the CAS has committed.
  // Only the editor who actually matched 1 row gets this: the loser of the race
  // took the `claim.count === 0` branch above and never reaches here, so the
  // confirmation can never tell two editors the same job is theirs.
  if (result.ok) {
    await notifyEditorClaimConfirmed(editRequestId, editorUserId, {
      activeClaims: result.activeClaims,
    }).catch(() => undefined);
    // Owner, 2026-08-08: "implement notifications for each step". The CREATOR
    // heard nothing between paying for a request and its delivery — up to 24h
    // of claim window plus the delivery window with no signal at all. Best-effort
    // and outside the transaction, exactly like every other notification here.
    await notifyCreatorRequestClaimed(editRequestId).catch(() => undefined);
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// DELIVER
// ═══════════════════════════════════════════════════════════════════════════

export type DeliverEditRequestResult =
  | { ok: true; editRequestId: string; earningRecorded: boolean }
  | { ok: false; status: 400 | 403 | 404 | 409; message: string };

/**
 * DELIVER — the editor hands the finished cut back. Same CAS shape, guarded on
 * (id, status=CLAIMED, editorUserId=MINE, in-scope): a request claimed by
 * someone else matches 0 rows.
 *
 * ⚠️ DELIVERY NO LONGER PAYS. The accrual is minted at CLAIM (owner,
 * 2026-08-15) and this function's `recordEditorEarningInTx` call is now a
 * backstop that normally does nothing — see the call site.
 */
/**
 * ═══ THE POOL DELIVERY BECOMES THE POST'S FINAL VIDEO, IN THE SAME TX ══════
 *
 * Owner, 2026-08-28, verbatim: *"This post on the creator's side was the one
 * that the editor delivered already. Why is it not attached to this row on the
 * creator's side once it was delivered? … It should be attached as the final
 * video"*.
 *
 * Before this, `deliverEditRequest` stamped `deliveredAssetPath` on the REQUEST
 * and stopped. Nothing anywhere wrote `ScheduledPost.editedVideoId` from a pool
 * delivery, so the creator's planner row stayed on `NOT_STARTED` and the post's
 * "Final video" section rendered an empty uploader for a cut that was already
 * sitting in storage. "Delivered" and "attached" being separable IS the bug, so
 * this runs INSIDE the delivery transaction — not in a sweep, not behind a
 * button the creator has to find.
 *
 * ⚠️ ONLY FOR A REQUEST THAT ALREADY HAS A PLANNER ROW. `scheduledPostId` is
 * non-null exactly when the composer's Plan path raised the request, i.e. the
 * post exists and is the thing the creator is looking at. A request raised from
 * /editing has NO post yet and cannot get one here: creating it needs a UGC Deal
 * the creator must pick, which is `addDeliveredEditToPlanner`'s whole job. That
 * path is unchanged.
 *
 * ═══ IT WRITES WHAT THE NAMED-EDITOR RAIL WRITES ═══════════════════════════
 * `POST /api/editor/videos/[id]` (FINISH) sets `editedVideoId` +
 * `editorDeliveredAt` and lands the row on `creativePhase: FEEDBACK` /
 * `editorState: DONE` via `planEditorTransition`. Two rails ending in two
 * different phases for one real-world event is the inconsistency the owner is
 * complaining about, so this writes the same columns to the same values.
 *
 * It does NOT touch `videoId`. That column is the creator ACCEPTING the cut
 * ("Use this video"), which `hasUnacceptedEdit` reads to hold the post — auto
 * accepting would publish a cut nobody has watched.
 *
 * ⚠️ AND IT WRITES `editedByUserId`, WHICH IT USED NOT TO. That column is the
 * ONLY record on the post of WHO cut it, and three surfaces read it:
 * `lib/editor/analytics.ts` (the editor's own "videos edited" count),
 * `lib/editor/leader-overview.ts` and `lib/editor/creator-roster.ts` (the admin
 * and roster boards). Leaving it null on the pool rail made an editor's
 * dashboard say "Videos edited 0" beside a correct "$35 earned", showed
 * `editor: null` on the admin board, and — worst of the three — left whatever
 * the NAMED rail had last written in place, so a pool cut was credited to the
 * creator's assigned editor rather than the pool editor who actually made it.
 * The named rail (`planEditorTransition`) has always stamped it at START; this
 * stamps it at DELIVERY because the pool rail has no START.
 *
 * ═══ IDEMPOTENT, WITHOUT A CATCH ═══════════════════════════════════════════
 * `Video.storagePath` is `@unique`, so the mint is `createMany({ skipDuplicates
 * })` — ON CONFLICT DO NOTHING, which cannot raise and therefore cannot abort
 * this transaction (see __tests__/no-silent-unique-swallow-in-transaction.test.ts
 * and the 2026-08-27 25P02 incident it pins). The redelivery case is already
 * unreachable one level up: the status flip is a compare-and-set on CLAIMED, so
 * a second delivery of the same request writes nothing at all.
 */
async function attachDeliveredCutInTx(
  tx: Prisma.TransactionClient,
  args: {
    editRequestId: string;
    assetPath: string;
    deliveryIndex: number;
    now: Date;
    /** Who cut it — stamped on the post as `editedByUserId`. */
    editorUserId: string;
    /** The delivered object's REAL type/size, read from storage by the caller
     *  (`deliverEditRequest`). Null only when the HEAD could not be read. */
    contentType: string | null;
    contentLength: number | null;
  },
): Promise<void> {
  const request = await tx.editRequest.findUnique({
    where: { id: args.editRequestId },
    select: { creatorUserId: true, scheduledPostId: true, plannedPostIds: true },
  });
  const planned = Array.isArray(request?.plannedPostIds) ? request.plannedPostIds : null;
  const targetPostId = planned
    ? (typeof planned[args.deliveryIndex] === "string" ? planned[args.deliveryIndex] as string : null)
    : args.deliveryIndex === 0 ? request?.scheduledPostId : null;
  // No planner row to link, or no creator to own the Video we would mint.
  //
  // ⚠️ THE CREATOR ARM IS THE SHARP ONE. `Video.userId` is NOT NULL, so a
  // detached request would abort `createMany` INSIDE the delivery transaction
  // and roll the whole delivery back — the editor's finished cut would be
  // refused with no useful error. Unreachable in practice (delivery requires
  // status CLAIMED, which is OUTSTANDING and blocks the account delete), but
  // returning early is the difference between "nothing to link" and "the
  // delivery exploded".
  if (!targetPostId || !request?.creatorUserId) return;

  await tx.video.createMany({
    data: [
      {
        userId: request.creatorUserId,
        filename: args.assetPath.split("/").pop() || "edited-video",
        storagePath: args.assetPath,
        // ⛳ THE REAL TYPE AND SIZE, FROM STORAGE — not a placeholder. These
        // come from `headObject` on the delivered key (see
        // `deliveredCutMimeType`), which is the object itself talking, not a
        // client claim. A `.mov`/`.webm` cut used to be minted as a
        // "video/mp4" row of size 0, and the stream route reads `mimeType`
        // verbatim for its `Content-Type`.
        sizeBytes: BigInt(Math.max(0, Math.trunc(args.contentLength ?? 0))),
        mimeType: deliveredCutMimeType(args.assetPath, args.contentType),
      },
    ],
    skipDuplicates: true,
  });
  const video = await tx.video.findUnique({
    where: { storagePath: args.assetPath },
    select: { id: true },
  });
  if (!video) return;

  // Scoped on `userId` as well as the id: `EditRequest.scheduledPostId` is
  // SetNull-on-delete, so it can name a row that has moved on or gone.
  await tx.scheduledPost.updateMany({
    where: { id: targetPostId, userId: request.creatorUserId },
    data: {
      editedVideoId: video.id,
      editorDeliveredAt: args.now,
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      editDoneAt: args.now,
      // Credit the POOL editor who delivered, never whoever the named rail
      // last stamped here. See the docblock.
      editedByUserId: args.editorUserId,
      // ═══ AND THE CLOCKS STOP — editing-assignment-12 ═════════════════════
      //
      // ⚠️ THE TWO RAILS SHARE ONE POST, AND ONLY ONE OF THEM WAS STOPPING THE
      // TIMER. `editClaimDueAt` / `editDeliveryDueAt` are NAMED-rail columns
      // (lib/editor/deadlines.ts), armed by the composer's named HAND_OFF. A
      // post could carry both: a pool request raised first and a named
      // hand-off after it (both doors now refuse the other while it is open,
      // but rows from before that guard exist). When the POOL editor then
      // delivered, this write moved the row to FEEDBACK/DONE with the cut
      // attached and left `editClaimDueAt` running — so 24h later
      // `runEditDeadlineSweep` wrote a CLAIM_TIMEOUT escalation against an
      // editor and told the creator *"Your editor has not started X within 24
      // hours"* about a video they were looking at, on a card that already read
      // DELIVERED beside "23H 58M LEFT TO CLAIM".
      //
      // `finishDeadlinePatch()` is the SAME function the named rail's own
      // FINISH applies, and it is the one function that clears both clocks on
      // both paths (the other is the creator's pull-back,
      // app/api/creator/editing-queue/[id]/withdraw/route.ts). The sweep's
      // `overdueDeadlineWhere` reads only the clocks and the missed marker — no
      // phase, no `editedVideoId` — so stopping the clock is the ONLY thing
      // that can stop the escalation.
      ...finishDeadlinePatch(),
    },
  });
}

export async function deliverEditRequest(
  editRequestId: string,
  editorUserId: string,
  actingBrandId: string | null,
  delivery: { assetPath?: string; assetPaths?: string[]; note?: string | null },
): Promise<DeliverEditRequestResult> {
  const assetPaths = delivery.assetPaths?.map((path) => path.trim()) ?? [delivery.assetPath?.trim() ?? ""];
  const assetPath = assetPaths[0];
  if (!assetPath || assetPaths.length > 20 || new Set(assetPaths).size !== assetPaths.length) {
    return {
      ok: false,
      status: 400,
      message: "Attach each finished video once before marking this request delivered.",
    };
  }

  // ── DELIVERY PATH OWNERSHIP, BEFORE THE ROW IS EVER TOUCHED. ─────────────
  // The path is client-supplied and later becomes `Video.storagePath` on a row
  // owned by the CREATOR. Anything outside this request's own namespace is
  // refused — see `isOwnedEditDeliveryPath`. The presign route mints keys inside
  // this prefix server-side, so a legitimate editor never sees this branch.
  if (!assetPaths.every((path) => isOwnedEditDeliveryPath(path, editRequestId))) {
    return {
      ok: false,
      status: 400,
      message:
        "That file could not be verified. Re-upload the finished cut and try again.",
    };
  }

  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  if (!scopeWhere) {
    return {
      ok: false,
      status: 403,
      message:
        "Your editor account is not active in the Ripple editing marketplace.",
    };
  }

  // ── What was actually delivered, before the transaction opens. ───────────
  // Read HERE rather than taken from the caller so every entry point into this
  // function mints a truthful `Video` row, and best-effort so a transient S3
  // blip degrades the row's metadata instead of refusing a finished cut. The
  // path has already passed `isOwnedEditDeliveryPath`, so this cannot be aimed
  // at an object outside the request's own prefix. Deliberately OUTSIDE the
  // transaction: a network round-trip inside one holds row locks for its
  // duration.
  const heads = await Promise.all(assetPaths.map((path) => headObject(path).catch(() => null)));

  const now = new Date();
  const result = await prisma.$transaction<DeliverEditRequestResult>(
    async (tx) => {
      const linked = await tx.editRequest.findFirst({
        where: { id: editRequestId, editorUserId, ...scopeWhere },
        select: { scheduledPostId: true, creatorUserId: true, videoCount: true, plannedPostIds: true },
      });
      if (linked && assetPaths.length !== linked.videoCount) {
        return { ok: false, status: 400, message: `Attach exactly ${linked.videoCount} finished videos.` };
      }
      if (linked?.scheduledPostId && !await lockLegacyEditorPost(tx, linked.scheduledPostId, linked.creatorUserId)) {
        return { ok: false, status: 409, message: EDIT_TRANSPORT_REFUSAL };
      }
      if (linked && Array.isArray(linked.plannedPostIds)) {
        for (const postId of linked.plannedPostIds.filter((id): id is string => typeof id === "string").sort()) {
          if (postId !== linked.scheduledPostId && !await lockLegacyEditorPost(tx, postId, linked.creatorUserId)) {
            return { ok: false, status: 409, message: EDIT_TRANSPORT_REFUSAL };
          }
        }
      }
      const flip = await tx.editRequest.updateMany({
        where: {
          id: editRequestId,
          scheduledPostId: linked?.scheduledPostId ?? null,
          ...(linked ? { creatorUserId: linked.creatorUserId } : {}),
          status: EDIT_REQUEST_STATUS.CLAIMED,
          editorUserId,
          ...scopeWhere,
        },
        data: {
          status: EDIT_REQUEST_STATUS.DELIVERED,
          deliveredAt: now,
          deliveredAssetPath: assetPath,
          deliveredVideoCount: assetPaths.length,
          deliveryNote: delivery.note ?? null,
          // The delivery timer is spent.
          deliveryDeadlineAt: null,
        },
      });

      if (flip.count === 0) {
        const row = await tx.editRequest.findFirst({
          where: { id: editRequestId, ...scopeWhere },
          select: { editorUserId: true, status: true },
        });
        if (!row) return { ok: false, status: 404, message: "Request not found." };
        if (row.editorUserId && row.editorUserId !== editorUserId) {
          return {
            ok: false,
            status: 403,
            message: "This request is claimed by another editor.",
          };
        }
        return {
          ok: false,
          status: 409,
          message: `This request is ${row.status.toLowerCase()} and cannot be delivered.`,
        };
      }

      await tx.editRequestDelivery.deleteMany({ where: { editRequestId } });
      await tx.editRequestDelivery.createMany({
        data: assetPaths.map((path, index) => ({ editRequestId, index, assetPath: path, deliveredAt: now })),
      });

      // The cut is now the post's final video — see `attachDeliveredCutInTx`.
      // Inside THIS transaction, deliberately: a delivery that commits without
      // its attachment is precisely the bug being fixed.
      for (const [deliveryIndex, path] of assetPaths.entries()) {
        await attachDeliveredCutInTx(tx, {
          editRequestId,
          assetPath: path,
          deliveryIndex,
          now,
          editorUserId,
          contentType: heads[deliveryIndex]?.contentType ?? null,
          contentLength: heads[deliveryIndex]?.contentLength ?? null,
        });
      }

      // ⚠️ NOT THE PAY POINT ANY MORE — A BACKSTOP, AND DELIBERATELY KEPT.
      //
      // The editor was paid at CLAIM (owner, 2026-08-15), so in the normal case
      // this call finds the live accrual, hits the partial unique and returns
      // `created: false`. It is retained rather than deleted because it is the
      // one thing that repairs the only shape that could otherwise deliver a job
      // for free: a request whose accrual was forfeited (a late re-pool, say)
      // and which the ORIGINAL editor still manages to deliver before the
      // re-pool lands. Removing it would trade a harmless no-op for an unpaid
      // delivery, which is the wrong side of that trade.
      //
      // `earningRecorded` therefore now means "this delivery was the thing that
      // created the accrual" — normally FALSE, and false is the healthy answer.
      const earning = await recordEditorEarningInTx(tx, {
        editorUserId,
        editRequestId,
      });

      return { ok: true, editRequestId, earningRecorded: earning.created };
    },
  );

  if (result.ok) {
    // Q12.4's missing half: there was NO creator-facing "your edit is done"
    // notification anywhere in the repo. Best-effort, outside the transaction.
    await notifyCreatorRequestDelivered(editRequestId).catch(() => {});
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR RELEASE — HANDING A CLAIMED JOB BACK TO THE POOL
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⚠️ THE CODES THEMSELVES LIVE IN `lib/editor/issue-reasons.ts`, THE LEAF WITH
 * NO IMPORTS — the release dialog is a client component and cannot import this
 * module (Prisma). Re-exported here so every existing
 * `import { RELEASE_REFUSAL } from "@/lib/editor/requests"` keeps resolving,
 * and so the board compares against the SAME object the server returns instead
 * of a string literal that can drift (it did: the client sat on the pre-rename
 * `ALREADY_EARNED` and silently disabled escalate mode).
 */
export { RELEASE_REFUSAL } from "@/lib/editor/issue-reasons";
export type { ReleaseRefusal } from "@/lib/editor/issue-reasons";

export type ReleaseEditRequestResult =
  | {
      ok: true;
      editRequestId: string;
      /** AFTER the release — the freed slot, so the client can say "5 of 6". */
      activeClaims: number;
      maxActiveClaims: number;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      reason: ReleaseRefusal;
      message: string;
    };

/**
 * RELEASE — the editor hands a CLAIMED job back to the pool, with a REQUIRED
 * reason.
 *
 * ═══ WHY THIS HAD TO EXIST BEFORE THE STAT THE OWNER ASKED FOR ═════════════
 * Owner, 2026-08-15: *"a stat on editors dashboard that should be tracked are
 * canceled jobs, if theres an editor thats cancelling a lot of jobs I should get
 * notified"*. Before this function there was NO editor-side cancel, decline or
 * release path anywhere in the repo — `lib/editor/request-sweep.ts`'s own header
 * says so of the older pool, and it was equally true here. The only exit for an
 * editor who could not do a job was to GHOST it and wait out the delivery
 * window for the
 * abandoned-claim sweep. So "an editor who cancels a lot" was not a measurable
 * event, because cancelling was not an action an editor could take. Tracking a
 * stat for an action nobody can perform is theatre; this is the action.
 *
 * ═══ ⚠️ THE MONEY DECISION, REVERSED 2026-08-15: RELEASE IS NOW ALLOWED ════
 * Owner, 2026-08-15: pay moves to the CLAIM, and *"the first editor loses the
 * payment"* in every non-delivery case — voluntary release included.
 *
 * THIS REPLACES A BLANKET REFUSAL, and the refusal has to go rather than merely
 * being relaxed. Under pay-on-delivery an accrual on a CLAIMED row meant "this
 * was delivered once and sent back for changes", which was rare; refusing to
 * re-pool it was correct, because `EditorEarning.editRequestId` was `@unique`
 * and the next editor would have delivered for nothing. Under pay-on-CLAIM
 * EVERY claimed job carries an accrual, so the same predicate would refuse
 * EVERY release — turning the owner's "voluntary release is allowed" into
 * "voluntary release is impossible".
 *
 * So the two things that made the refusal necessary were BOTH fixed, and the
 * release now succeeds by making the double-pay unrepresentable rather than
 * unreachable:
 *   1. THE UNIQUE WAS NARROWED. `EditorEarning_editRequestId_live_key` is now a
 *      PARTIAL unique (`WHERE forfeitedAt IS NULL`), so a request may carry many
 *      accruals but AT MOST ONE LIVE ONE. The replacement editor's claim mints a
 *      real, payable accrual instead of colliding.
 *   2. THE ACCRUAL IS FORFEITED, NOT DELETED. `forfeitEditorEarningInTx` flips
 *      it to FORFEITED with a reason, a timestamp and an actor. The row and its
 *      history survive, the FK stays `onDelete: Restrict`, and nothing here
 *      erases a debt.
 * Both happen in the SAME transaction as the transition, so there is no instant
 * at which the job is back in the pool with the old editor still holding money.
 *
 * ⛔ THE ONE CASE STILL REFUSED: a **PAID** accrual. If the cash has already
 * left, it cannot be forfeited (`forfeitEditorEarningInTx` is a CAS on
 * `status: RECORDED`, and `EditorEarning_forfeit_never_paid` enforces it in the
 * database), so re-pooling would strand the next editor at zero — the original
 * defect, exactly. Hence `ALREADY_PAID_OUT`. It is UNREACHABLE today: no payout
 * rail can run while `EDITOR_PAYOUT_ENABLED` is off, so no row can be PAID. It
 * is written now because the alternative is discovering it the week payouts are
 * switched on.
 *
 * `escalateEditRequestByEditor` below is UNCHANGED and still matters: it is the
 * right exit for an unreasonable revision request, and unlike a release it costs
 * the editor nothing. It is simply no longer the ONLY exit.
 *
 * ═══ THE TRANSITION IS THE SWEEP'S, DELIBERATELY ═══════════════════════════
 * The state change is the SAME compare-and-set `sweepAbandonedClaims` uses to
 * return an abandoned job to the pool (lib/editor/request-sweep.ts): back to
 * AVAILABLE, `editorUserId` and `claimedAt` nulled, the delivery timer spent and
 * a FRESH claim window armed so timer 1 governs the re-offered request. Copying
 * the transition rather than inventing one is what stops a released job ending
 * up in a state the sweep does not recognise.
 *
 * ⚠️ `reclaimCount` IS DELIBERATELY NOT INCREMENTED. That column counts how many
 * times the ABANDON SWEEP has re-offered a job, and it is what the sweep spends
 * to decide "no chances left ⇒ cancel + refund". A voluntary hand-back with a
 * stated reason is the OPPOSITE of an abandonment, and burning the creator's one
 * automatic second chance because an editor did the honest thing would punish
 * the creator for the editor's honesty. The job is still bounded: the fresh
 * `claimDeadlineAt` re-arms timer 1, which cancels and refunds it if nobody
 * re-claims it.
 *
 * ═══ THE CREATOR'S CREDITS ARE NOT TOUCHED, AND THAT IS THE POINT ══════════
 * No refund, no second charge. The request is going back to the pool to be done
 * by someone else, so the 4 credits stay spent against the SAME
 * `editRequestChargeKey(editRequestId)`; if it is never re-claimed, timer 1's
 * existing, idempotent refund path gives them back exactly once.
 *
 * The concurrency slot frees itself: `activeClaimWhere` is
 * `{ editorUserId, status: CLAIMED }` and this clears both.
 */
export async function releaseEditRequestByEditor(
  editRequestId: string,
  editorUserId: string,
  actingBrandId: string | null,
  reason: { reasonCode?: string | null; reasonNote?: string | null },
): Promise<ReleaseEditRequestResult> {
  // ── THE REASON IS REQUIRED, AND CHECKED BEFORE ANYTHING IS TOUCHED. ──────
  // A release with no reason is the ghosting this function exists to replace.
  const validated = validateIssueReason(
    EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
    reason.reasonCode,
    reason.reasonNote,
    { required: true },
  );
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      reason: RELEASE_REFUSAL.BAD_REASON,
      message: validated.message ?? "Pick a reason before continuing.",
    };
  }

  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  if (!scopeWhere) {
    return {
      ok: false,
      status: 403,
      reason: RELEASE_REFUSAL.NOT_ELIGIBLE,
      message:
        "Your editor account is not active in the Ripple editing marketplace.",
    };
  }

  const now = new Date();
  const result = await prisma.$transaction<
    ReleaseEditRequestResult & {
      creatorUserId?: string | null;
      label?: string;
      brandId?: string | null;
    }
  >(async (tx) => {
    const row = await tx.editRequest.findFirst({
      where: { id: editRequestId, ...scopeWhere },
      select: {
        status: true,
        editorUserId: true,
        creatorUserId: true,
        brandId: true,
        title: true,
        caption: true,
      },
    });

    // ⚠️ THE MONEY CHECK, inside the SAME transaction as the CAS below, so an
    // accrual cannot change state between the two. A separate `findFirst`
    // rather than a relation `select` on the read above: this is the one fact
    // that decides the whole refusal, and a relation select that silently
    // resolved to `undefined` would turn the refusal off without failing
    // anything.
    //
    // `findFirst`, not `findUnique`: `editRequestId` is no longer a plain
    // unique — a request may carry several accruals, at most one of them live.
    const paidOut = await tx.editorEarning.findFirst({
      where: { editRequestId, status: "PAID" },
      select: { id: true },
    });

    if (!row) {
      return {
        ok: false,
        status: 404,
        reason: RELEASE_REFUSAL.NOT_FOUND,
        message: "Request not found.",
      };
    }
    if (row.editorUserId && row.editorUserId !== editorUserId) {
      return {
        ok: false,
        status: 403,
        reason: RELEASE_REFUSAL.NOT_YOURS,
        message: "This request is claimed by another editor.",
      };
    }
    if (row.status !== EDIT_REQUEST_STATUS.CLAIMED) {
      return {
        ok: false,
        status: 409,
        reason: RELEASE_REFUSAL.NOT_CLAIMED,
        message: `This request is ${row.status.toLowerCase()} and cannot be handed back.`,
      };
    }
    if (paidOut) {
      // See the docblock. The cash has left; it cannot be forfeited, so
      // re-pooling would strand the next editor at zero. Unreachable while
      // payouts are off.
      return {
        ok: false,
        status: 409,
        reason: RELEASE_REFUSAL.ALREADY_PAID_OUT,
        message:
          "This job has already been paid out, so it can't go back to the pool — " +
          "another editor would end up working on it for nothing. Finish it, or " +
          "flag the request if what's being asked is unreasonable.",
      };
    }

    // ── THE TRANSITION, COPIED FROM sweepAbandonedClaims. ──────────────────
    const released = await tx.editRequest.updateMany({
      where: {
        id: editRequestId,
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId,
      },
      data: {
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        editorUserId: null,
        claimedAt: null,
        deliveryDeadlineAt: null,
        // Fresh claim window: timer 1 now governs the re-offered request and is
        // what eventually cancels + refunds it if nobody takes it.
        claimDeadlineAt: new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS),
      },
    });
    if (released.count === 0) {
      // The sweep, a delivery or a concurrent release won between the read and
      // the write.
      return {
        ok: false,
        status: 409,
        reason: RELEASE_REFUSAL.NOT_CLAIMED,
        message: "This job has already moved on. Reload and try again.",
      };
    }

    // ── THE FORFEIT. Owner: the editor loses the pay on a voluntary release. ─
    //
    // ⚠️ AFTER THE CAS, NOT BEFORE, AND THE ORDER IS LOAD-BEARING. This function
    // RETURNS refusals rather than throwing, and a `return` inside a Prisma
    // interactive transaction COMMITS. Forfeiting first would mean a release
    // that LOST the compare-and-set above still committed the loss of the
    // editor's money while the job stayed exactly where it was — money taken for
    // nothing, and invisible. Past this line the CAS matched 1 row, so we own
    // the transition and every remaining statement commits with it.
    //
    // `forfeited: false` is NOT a failure here: an editor may hold a claim from
    // before this model shipped, and re-pooling a job nobody is owed for is
    // exactly right.
    await forfeitEditorEarningInTx(tx, {
      editRequestId,
      reason: EDITOR_FORFEIT_REASON.VOLUNTARY_RELEASE,
      // WHOSE ACTION: the editor's own. The one forfeit reason where the person
      // who loses the money is the person who caused it.
      actorUserId: editorUserId,
      now,
    });

    // The reason, in the SAME transaction as the transition — a released job
    // with no recorded reason is the state this whole feature exists to prevent.
    await tx.editRequestIssue.create({
      data: {
        editRequestId,
        kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
        actorUserId: editorUserId,
        reasonCode: (reason.reasonCode ?? "").trim(),
        reasonNote: validated.note,
      },
    });

    const activeClaims = await countActiveClaims(editorUserId, tx);
    return {
      ok: true,
      editRequestId,
      activeClaims,
      maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
      creatorUserId: row.creatorUserId,
      brandId: row.brandId,
      label: row.title || row.caption || "Edit request re-opened",
    };
  });

  if (result.ok) {
    // Best-effort, outside the transaction, exactly like every other
    // notification here — and the SAME pair the sweep sends when it returns a
    // job to the pool, so a released job is announced identically however it got
    // back there.
    await notifyEditorsRequestAvailable(
      editRequestId,
      result.brandId ?? null,
      result.label ?? "Edit request re-opened",
    ).catch(() => {});
    // ⚠️ AN `if`, NOT `?? ""`. The old fallback was written for `undefined` and
    // would now also swallow a real null, notifying the empty-string user id —
    // an FK error caught by `.catch()` and reported as nothing at all. A
    // detached request has no creator to tell, and that is a deliberate skip.
    // Same shape as the admin escalation path in lib/editor/admin-queue.ts.
    if (result.creatorUserId) {
      // ⚠️ THE CAUSE AND THE EVENT, NOT JUST THE ID — editing-assignment-02/03.
      // Without the cause the creator was told this editor "didn't deliver in
      // time" about a job handed back twenty seconds after it was claimed;
      // without the event the SECOND hand-back on one request derived the same
      // dedupe key as the first and was dropped in silence.
      await notifyCreatorRequestReturnedToPool(
        editRequestId,
        result.creatorUserId,
        {
          cause: "EDITOR_RELEASE",
          actorUserId: editorUserId,
          eventStamp: now.getTime(),
        },
      ).catch(() => {});
    }
    // ⛳ THE RELEASING EDITOR IS TOLD THEY LOST THE PAY (2026-08-15).
    await notifyEditorClaimReturned(
      editRequestId,
      editorUserId,
      result.label ?? "an edit request",
      {
        cancelled: false,
        reclaimStamp: Date.now(),
        cause: "VOLUNTARY",
      },
    ).catch(() => undefined);
  }

  return result;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE CREATOR'S LATE CHOICE — PAST THE DEADLINE, THEY DECIDE
// ═══════════════════════════════════════════════════════════════════════════

export const LATE_DECISION_REFUSAL = {
  /** No such request, or not this creator's (deliberately the same answer). */
  NOT_FOUND: "NOT_FOUND",
  /**
   * The job is not CLAIMED-and-overdue. Covers "still inside its window",
   * "already delivered", "already cancelled" and "already back in the pool" —
   * all of which mean the same thing to the caller: there is no late job here
   * to decide about.
   */
  NOT_LATE: "NOT_LATE",
  /**
   * The accrual has already been PAID OUT, so it cannot be forfeited and the job
   * cannot be re-pooled. RE-POOL ONLY — see `refundLateEditRequest`, which is
   * deliberately still allowed in this case.
   */
  ALREADY_PAID_OUT: "ALREADY_PAID_OUT",
} as const;

export type LateDecisionRefusal =
  (typeof LATE_DECISION_REFUSAL)[keyof typeof LATE_DECISION_REFUSAL];

export type RepoolLateResult =
  | { ok: true; editRequestId: string }
  | { ok: false; status: 403 | 404 | 409; reason: LateDecisionRefusal; message: string };

export type RefundLateResult =
  | { ok: true; editRequestId: string; refundedCredits: number }
  | { ok: false; status: 403 | 404 | 409; reason: LateDecisionRefusal; message: string };

/**
 * ═══ WHY THESE TWO FUNCTIONS EXIST, AND WHAT THEY REPLACE ══════════════════
 * Owner, 2026-08-15: past the 24-hour deadline the CREATOR chooses — refund and
 * cancel, or re-pool for another editor.
 *
 * That is a genuine reversal of the previous design. `sweepAbandonedClaims` used
 * to make this decision AUTOMATICALLY and on its own schedule: re-pool once
 * (`reclaimCount < EDIT_REQUEST_MAX_RECLAIMS`), then cancel + refund on the
 * second miss. The creator was never asked. Now they are, and the sweep's
 * abandoned pass steps back to being their BACKSTOP rather than their proxy —
 * see lib/editor/request-sweep.ts.
 *
 * ═══ ⚠️ LATENESS IS DERIVED, NOT STORED — NO NEW STATE ═════════════════════
 * "Late" is exactly `status = CLAIMED AND deliveryDeadlineAt <= now`, which the
 * database can already answer from an existing column. There is deliberately NO
 * new status, NO `awaitingCreatorDecision` flag and NO extra timestamp:
 *   · a new status would have to be added to `EditRequest`'s CHECK and taught to
 *     every reader of `creatorRequestState`, the planner's edit gates and the
 *     admin surfaces — for a fact all of them can compute;
 *   · a stored flag would need a sweep to set it, which is a second clock that
 *     can disagree with the deadline it is derived from.
 * The creator-facing surface asks the same question the same way.
 *
 * ═══ ⚠️ THE DEADLINE PASSING IS **NOT** ITSELF A FORFEITURE ════════════════
 * Nothing happens to the editor's money when the clock strikes. The forfeit is
 * caused by the creator's CHOICE (or, eventually, by the grace expiring). So an
 * editor who is six hours late but still delivers before the creator acts KEEPS
 * the pay — which is both fair and the only reading that does not punish an
 * editor for the creator being asleep. It also means these two functions are the
 * ONLY things that can take money on this path, so there is exactly one place to
 * audit.
 */

/**
 * CHOICE 1 — RE-POOL. Hand the job to a different editor, keep the credits spent.
 *
 * The late editor forfeits (`LATE_REPOOL`) and the job goes back to AVAILABLE
 * with a FRESH claim window, so timer 1 governs it exactly as it governs a new
 * request and cancels + refunds if nobody takes it.
 *
 * `reclaimCount` IS incremented here — unlike a voluntary release, which
 * deliberately does not. It is the honest count of "how many editors have had a
 * go at this", and the creator asking for another attempt is the event it was
 * created to record. It no longer GATES anything (the cap it fed belonged to the
 * automatic sweep, which no longer re-pools), so it cannot cost the creator a
 * chance they were not spending on purpose.
 */
export async function repoolLateEditRequest(
  editRequestId: string,
  creatorUserId: string,
  now: Date = new Date(),
): Promise<RepoolLateResult> {
  const result = await prisma.$transaction<
    RepoolLateResult & { brandId?: string | null; label?: string; loserUserId?: string | null }
  >(async (tx) => {
    // The IDOR guard is the `creatorUserId` term: naming someone else's request
    // id must not reveal that it exists, let alone move it.
    const row = await tx.editRequest.findFirst({
      where: { id: editRequestId, creatorUserId },
      select: {
        status: true,
        editorUserId: true,
        deliveryDeadlineAt: true,
        brandId: true,
        title: true,
        caption: true,
        reclaimCount: true,
      },
    });
    if (!row) {
      return {
        ok: false,
        status: 404,
        reason: LATE_DECISION_REFUSAL.NOT_FOUND,
        message: "Request not found.",
      };
    }
    if (!isLateClaim(row, now)) {
      return {
        ok: false,
        status: 409,
        reason: LATE_DECISION_REFUSAL.NOT_LATE,
        message: lateRefusalMessage(row.status),
      };
    }

    // ⛔ PAID money cannot be forfeited, so it cannot be re-pooled either — the
    // replacement editor would work for nothing. Unreachable while payouts are
    // off. REFUND stays available to the creator in this state.
    const paidOut = await tx.editorEarning.findFirst({
      where: { editRequestId, status: "PAID" },
      select: { id: true },
    });
    if (paidOut) {
      return {
        ok: false,
        status: 409,
        reason: LATE_DECISION_REFUSAL.ALREADY_PAID_OUT,
        message:
          "This job has already been paid out, so it can't be handed to another " +
          "editor. Cancel it for a refund instead, and we'll look into it.",
      };
    }

    // THE TRANSITION FIRST — see the ordering note in `releaseEditRequestByEditor`.
    // A `return` inside a Prisma transaction COMMITS, so forfeiting before a CAS
    // that might lose would take the editor's money and move nothing.
    const repooled = await tx.editRequest.updateMany({
      where: {
        id: editRequestId,
        creatorUserId,
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId: row.editorUserId,
        reclaimCount: row.reclaimCount,
        deliveryDeadlineAt: { lte: now },
      },
      data: {
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        editorUserId: null,
        claimedAt: null,
        deliveryDeadlineAt: null,
        reclaimCount: row.reclaimCount + 1,
        claimDeadlineAt: new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS),
      },
    });
    if (repooled.count === 0) {
      // The editor delivered, or the sweep got there, between the read and the
      // write. Their delivery wins — see "the deadline is not a forfeiture".
      return {
        ok: false,
        status: 409,
        reason: LATE_DECISION_REFUSAL.NOT_LATE,
        message: "This job has already moved on. Reload and try again.",
      };
    }

    const lost = await forfeitEditorEarningInTx(tx, {
      editRequestId,
      reason: EDITOR_FORFEIT_REASON.LATE_REPOOL,
      // WHOSE ACTION: the creator's. They chose this over a refund.
      actorUserId: creatorUserId,
      now,
    });

    return {
      ok: true,
      editRequestId,
      brandId: row.brandId,
      label: row.title || row.caption || "Edit request re-opened",
      loserUserId: lost.editorUserId,
    };
  });

  if (result.ok) {
    // The SAME pair the sweep and the voluntary release send, so a re-opened job
    // is announced identically however it got back to the pool.
    await notifyEditorsRequestAvailable(
      editRequestId,
      result.brandId ?? null,
      result.label ?? "Edit request re-opened",
    ).catch(() => {});
    // ⚠️ DELIBERATELY THE PLAIN CALL — editing-assignment-02/03 do NOT reach
    // this path, and it is the one path that was already correct on both
    // counts. The COPY ("the editor didn't deliver in time") is TRUE here:
    // `repoolLateEditRequest` refuses unless the delivery deadline has passed,
    // so a missed deadline is exactly what happened. And the KEY already
    // discriminates: this is the one caller that BUMPS `reclaimCount`, so a
    // creator who re-pools the same job twice gets `…:1` then `…:2` and both
    // messages land (pinned by marketplace-notifications.test.ts). The two
    // callers that needed the new arguments are the ones that leave
    // `reclaimCount` alone — the editor's voluntary release and the admin
    // repool — and they pass them.
    await notifyCreatorRequestReturnedToPool(editRequestId, creatorUserId).catch(
      () => {},
    );
    // ⚠️ AND THE EDITOR WHO LOST IT. Losing a claim AND the pay attached to it
    // with no message at all is the silence the sweep was already criticised
    // for; it is worse when money is involved. `reclaimStamp` keys the notify
    // per claim-and-lose cycle so a re-claim + second loss is not deduped away.
    if (result.loserUserId) {
      await notifyEditorClaimReturned(
        editRequestId,
        result.loserUserId,
        result.label ?? "an edit request",
        {
          cancelled: false,
          reclaimStamp: now.getTime(),
          cause: "CREATOR_REPOOL",
        },
      ).catch(() => {});
    }
  }
  return result;
}

/**
 * CHOICE 2 — REFUND AND CANCEL. The creator gives up on the job and takes their
 * credits back; the late editor forfeits (`LATE_REFUND`).
 *
 * ⚠️ ALLOWED EVEN WHEN THE ACCRUAL IS **PAID**, unlike the re-pool above, and
 * the asymmetry is the point. Re-pooling a paid job strands a SECOND editor at
 * zero, which is a new victim. Refunding one does not: nobody else will ever
 * work on it, so the paid accrual can simply stay PAID and Ripple absorbs having
 * paid for a video it also refunded. That is a business loss, honestly recorded,
 * rather than a broken invariant — and refusing here would trap the creator's
 * credits in a job that is never going to be delivered.
 *
 * ⚠️ `cancelEditRequestByCreator` is NOT this function and cannot be widened
 * into it. That one is AVAILABLE-only by design ("once an editor is working,
 * withdrawing would mean cancelling paid-for labour"), takes no forfeit and has
 * no lateness test. This one is the owner's new, narrower exception: a CLAIMED
 * job may be cancelled by its creator, but ONLY after the editor has missed the
 * deadline, and the editor loses the pay when they do.
 */
export async function refundLateEditRequest(
  editRequestId: string,
  creatorUserId: string,
  now: Date = new Date(),
): Promise<RefundLateResult> {
  const result = await prisma.$transaction<
    RefundLateResult & { label?: string; loserUserId?: string | null }
  >(async (tx) => {
    const row = await tx.editRequest.findFirst({
      where: { id: editRequestId, creatorUserId },
      select: {
        status: true,
        editorUserId: true,
        deliveryDeadlineAt: true,
        title: true,
        caption: true,
      },
    });
    if (!row) {
      return {
        ok: false,
        status: 404,
        reason: LATE_DECISION_REFUSAL.NOT_FOUND,
        message: "Request not found.",
        refundedCredits: 0,
      };
    }
    if (!isLateClaim(row, now)) {
      return {
        ok: false,
        status: 409,
        reason: LATE_DECISION_REFUSAL.NOT_LATE,
        message: lateRefusalMessage(row.status),
        refundedCredits: 0,
      };
    }

    const cancelled = await tx.editRequest.updateMany({
      where: {
        id: editRequestId,
        creatorUserId,
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId: row.editorUserId,
        deliveryDeadlineAt: { lte: now },
      },
      data: {
        status: EDIT_REQUEST_STATUS.CANCELLED,
        cancelledAt: now,
        // The SAME reason the sweep's own late-cancel uses, so the creator's
        // "Refunded: editor didn't deliver" state renders identically whether
        // they pressed the button or the grace expired. A separate reason code
        // would split one story into two for no one's benefit.
        cancelReason: EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT,
        deliveryDeadlineAt: null,
        // editorUserId is deliberately RETAINED: it records who missed it.
      },
    });
    if (cancelled.count === 0) {
      return {
        ok: false,
        status: 409,
        reason: LATE_DECISION_REFUSAL.NOT_LATE,
        message: "This job has already moved on. Reload and try again.",
        refundedCredits: 0,
      };
    }

    const lost = await forfeitEditorEarningInTx(tx, {
      editRequestId,
      reason: EDITOR_FORFEIT_REASON.LATE_REFUND,
      actorUserId: creatorUserId,
      now,
    });

    return {
      ok: true,
      editRequestId,
      refundedCredits: 0,
      label: row.title || row.caption || "an edit request",
      loserUserId: lost.editorUserId,
    };
  });

  if (!result.ok) return result;

  // ⚠️ THE REFUND IS OUTSIDE THE TRANSACTION, matching the sweep. `refundCredits`
  // opens its own and is idempotent three ways (a stable key, a per-reference
  // ledger bound, and the typed NOTHING_TO_REFUND); the CAS above is the fourth
  // layer, because only the call that actually flipped the row reaches this line.
  const refundedCredits = await refundEditRequestCredits(editRequestId, creatorUserId);

  await notifyCreatorRequestCancelled(
    editRequestId,
    creatorUserId,
    refundedCredits,
    EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT,
  ).catch(() => undefined);
  if (result.loserUserId) {
    await notifyEditorClaimReturned(
      editRequestId,
      result.loserUserId,
      result.label ?? "an edit request",
      // `cancelled: true` — this one is not coming back, so "you can claim it
      // again" would be false.
      {
        cancelled: true,
        reclaimStamp: now.getTime(),
        cause: "CREATOR_REFUND",
      },
    ).catch(() => {});
  }

  return { ok: true, editRequestId, refundedCredits };
}

/**
 * THE ONE LATENESS PREDICATE, in the row shape this module's call sites use.
 *
 * ⚠️ A WRAPPER, NOT A SECOND IMPLEMENTATION. The rule itself lives in
 * `lib/editor/creator-request-state-meta.ts` — a PURE leaf — because the
 * creator's page has to ask exactly the same question and cannot import this
 * module (it pulls in the Prisma client). Restating the comparison here is how
 * a page ends up offering a choice the server then refuses, or hiding one it
 * would have accepted.
 */
export function isLateClaim(
  row: { status: string; deliveryDeadlineAt: Date | null },
  now: Date = new Date(),
): boolean {
  return isEditRequestLate(row.status, row.deliveryDeadlineAt, now);
}

/** When the grace expires and the platform decides on the creator's behalf. */
export function lateDecisionExpiresAt(deliveryDeadlineAt: Date): Date {
  return new Date(
    deliveryDeadlineAt.getTime() + EDIT_REQUEST_LATE_DECISION_GRACE_MS,
  );
}

function lateRefusalMessage(status: string): string {
  return status === EDIT_REQUEST_STATUS.CLAIMED
    ? "This editor still has time on the clock. You can choose once the deadline passes."
    : `This request is ${status.toLowerCase()} — there is nothing to decide.`;
}

// ═══════════════════════════════════════════════════════════════════════════
// EDITOR ESCALATION — "THIS REVISION REQUEST IS UNREASONABLE"
// ═══════════════════════════════════════════════════════════════════════════

export type EscalateEditRequestResult =
  | { ok: true; editRequestId: string }
  | { ok: false; status: 400 | 403 | 404 | 409; message: string };

/**
 * The editor puts an unreasonable revision request in front of the owner.
 *
 * ═══ WHY THIS IS THE EDITOR'S ONLY PROTECTION, BY OWNER RULING ═════════════
 * Owner, 2026-08-15: revisions stay UNLIMITED and FREE — no cap, no paywall
 * after N rounds, no auto top-up — and there is no auto-accept and no delivery
 * timeout for a silent creator, because *"editor got paid anyway"*. The editor's
 * protection is therefore an ESCALATION path: they flag the request and the
 * owner arbitrates.
 *
 * It is also the exit from the one state `releaseEditRequestByEditor` refuses.
 * An editor stuck in a revision round they consider unreasonable cannot hand the
 * job back (they have been paid for it), so without this they would have no move
 * at all except to ghost — which is the behaviour this unit is replacing.
 *
 * ═══ IT CHANGES NO STATE, DELIBERATELY ═════════════════════════════════════
 * The job stays CLAIMED with the same editor, the money stays where it is, and
 * nothing is refunded. Flagging is a REQUEST FOR A HUMAN, not a transition — an
 * editor must not be able to move a job out of their own queue by objecting to
 * it, or "flag" becomes an undocumented second release path around the money
 * check above.
 *
 * The admin surface is the EXISTING alert system (lib/alerts) rather than a new
 * queue: the owner already reviews and resolves alerts there, and a second
 * inbox is a second thing to forget to read.
 */
export async function escalateEditRequestByEditor(
  editRequestId: string,
  editorUserId: string,
  actingBrandId: string | null,
  reason: { reasonCode?: string | null; reasonNote?: string | null },
): Promise<EscalateEditRequestResult> {
  const validated = validateIssueReason(
    EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION,
    reason.reasonCode,
    reason.reasonNote,
    { required: true },
  );
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      message: validated.message ?? "Pick a reason before continuing.",
    };
  }

  const scope = await resolveEditorScope(editorUserId, actingBrandId);
  const scopeWhere = editRequestScopeWhere(scope);
  if (!scopeWhere) {
    return {
      ok: false,
      status: 403,
      message:
        "Your editor account is not active in the Ripple editing marketplace.",
    };
  }

  const row = await prisma.editRequest.findFirst({
    where: { id: editRequestId, ...scopeWhere },
    select: { status: true, editorUserId: true, creatorUserId: true },
  });
  if (!row) return { ok: false, status: 404, message: "Request not found." };
  if (row.editorUserId !== editorUserId) {
    return {
      ok: false,
      status: 403,
      message: "You can only flag a job you're working on.",
    };
  }
  if (row.status !== EDIT_REQUEST_STATUS.CLAIMED) {
    return {
      ok: false,
      status: 409,
      message: `This request is ${row.status.toLowerCase()} — there is nothing to flag.`,
    };
  }

  const reasonCode = (reason.reasonCode ?? "").trim();
  await prisma.editRequestIssue.create({
    data: {
      editRequestId,
      kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION,
      actorUserId: editorUserId,
      reasonCode,
      reasonNote: validated.note,
    },
  });

  // THE ADMIN QUEUE. `recordAlert` never throws (its documented contract), so
  // this cannot undo the row above; and it dedupes per EDIT REQUEST, so an
  // editor pressing the button twice on one job bumps an occurrence count
  // rather than opening a second incident.
  await alertEditorRevisionEscalated({
    editRequestId,
    editorUserId,
    reasonCode,
    reasonNote: validated.note,
  });

  return { ok: true, editRequestId };
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATOR WITHDRAW
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The creator withdraws a request that is still unclaimed, and is refunded.
 *
 * Only from AVAILABLE: once an editor is working, withdrawing would mean
 * cancelling paid-for labour, which is a product decision nobody has made.
 * ⚠️ Flagged in the unit report as under-specified — Q14 covers TIMEOUTS, not
 * voluntary withdrawal, so this exists only because a paid request with no exit
 * is worse. Refund uses the same idempotent path as the sweep.
 */
/**
 * Why this request cannot be withdrawn, in the words of the state it is
 * actually in (editing-assignment-11).
 *
 * Pure and exported for the test beside it: the point of the fix is that each
 * status gets its OWN sentence, and the cheapest way for that to regress is a
 * new status quietly falling into someone else's.
 */
export function withdrawRefusalMessage(status: string): string {
  switch (status) {
    case EDIT_REQUEST_STATUS.CLAIMED:
      return "This request has already been claimed by an editor and can no longer be withdrawn.";
    case EDIT_REQUEST_STATUS.DELIVERED:
      return "The editor has already delivered this cut, so it can no longer be withdrawn. Ask for changes on the delivered video instead.";
    case EDIT_REQUEST_STATUS.CANCELLED:
      return "This request has already been withdrawn.";
    default:
      return "This request can no longer be withdrawn.";
  }
}

export async function cancelEditRequestByCreator(
  editRequestId: string,
  creatorUserId: string,
  reason: { reasonCode?: string | null; reasonNote?: string | null } = {},
): Promise<
  | { ok: true; refundedCredits: number }
  | { ok: false; status: 400 | 404 | 409; message: string }
> {
  // ═══ THE REASON IS OPTIONAL HERE, AND THAT ASYMMETRY IS DELIBERATE ═══════
  // An editor releasing CLAIMED work owes the platform an explanation — that
  // release is the event the owner's alert is built on. A creator withdrawing
  // their OWN still-unclaimed request owes nobody one, and a mandatory field on
  // a cancel button is a dark pattern. It is captured when offered because
  // "nobody picked it up" and "I attached the wrong footage" are different
  // platform problems, but omitting it never blocks the cancel.
  //
  // Validated BEFORE the state change: a malformed reason must not cancel the
  // request and then fail, which would leave the creator refunded with no
  // recorded reason and no way to tell that apart from a plain cancel.
  const validated = validateIssueReason(
    EDIT_REQUEST_ISSUE_KIND.CREATOR_CANCEL,
    reason.reasonCode,
    reason.reasonNote,
    { required: false },
  );
  if (!validated.ok) {
    return { ok: false, status: 400, message: validated.message ?? "Invalid reason." };
  }

  const cancelled = await prisma.editRequest.updateMany({
    where: {
      id: editRequestId,
      creatorUserId,
      status: EDIT_REQUEST_STATUS.AVAILABLE,
      editorUserId: null,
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
    // ═══ THE REFUSAL NAMES THE REAL STATE — editing-assignment-11 ══════════
    //
    // ONE sentence used to cover every non-AVAILABLE status, and it named the
    // wrong one on two of the three. Pressing Withdraw a second time, a frame
    // after a successful 200 + refund, told the creator an editor had the job.
    // On a DELIVERED row it told them the same thing while the finished cut was
    // sitting on the page in front of them, and it hid the action that actually
    // exists there (ask for changes). "A refusal names the real state" is the
    // rule; a refusal that names a state the row is demonstrably not in is a
    // support ticket.
    return {
      ok: false,
      status: 409,
      message: withdrawRefusalMessage(row.status),
    };
  }

  // ⚠️ AFTER the CAS, and ONLY when this call is the one that flipped the row.
  // `cancelled.count === 0` returned above, so a second cancel of the same
  // request cannot append a second reason — the refund is idempotent and the
  // reason trail has to be too, or one request could carry three contradictory
  // explanations from three double-clicks.
  if (validated.note !== null || (reason.reasonCode ?? "").trim()) {
    await prisma.editRequestIssue
      .create({
        data: {
          editRequestId,
          kind: EDIT_REQUEST_ISSUE_KIND.CREATOR_CANCEL,
          actorUserId: creatorUserId,
          reasonCode: (reason.reasonCode ?? "").trim(),
          reasonNote: validated.note,
        },
      })
      // Best-effort: the cancel and the refund have already happened and are
      // correct. Losing an OPTIONAL reason must never turn a successful
      // withdrawal into an error the creator sees.
      .catch(() => undefined);
  }

  const refunded = await refundEditRequestCredits(editRequestId, creatorUserId);

  // ⛳ THE CREATOR IS TOLD THE MONEY CAME BACK (2026-08-15).
  //
  // This was the one refunding path in the module that reached NO transport:
  // 4 credits moved and nothing — no bell row, no email — said so. The HTTP
  // caller gets a toast, but a toast is gone on the next navigation and is not
  // there at all when the withdraw is made from another surface, so the durable
  // record has to exist too.
  //
  // The SAME shape as `refundLateEditRequest` above: refund the ledger first,
  // then ONE `.catch(() => undefined)`-wrapped notify, so a notification
  // failure can never fail — or appear to fail — a refund that has committed.
  // `EDIT_REQUEST_CANCEL_REASON.CREATOR` is the cause the row itself was
  // written with a few lines up, passed through rather than re-derived.
  await notifyCreatorRequestCancelled(
    editRequestId,
    creatorUserId,
    refunded,
    EDIT_REQUEST_CANCEL_REASON.CREATOR,
  ).catch(() => undefined);

  return { ok: true, refundedCredits: refunded };
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATOR REJECTS A DELIVERY AND ASKS FOR A REMAKE
// ═══════════════════════════════════════════════════════════════════════════

/** The creator's remake note is stored verbatim; this is only a sanity bound. */
export const EDIT_REVISION_NOTE_MAX = 5000;

/**
 * Sentinel that unwinds the revision transaction when the compare-and-set
 * loses. It exists so the rollback and the HTTP status can be decided in two
 * different places: inside the transaction a `return` would COMMIT, and only a
 * throw discards the revision row already inserted.
 */
class RevisionRaceLost extends Error {
  constructor() {
    super("edit request moved before the revision could be applied");
    this.name = "RevisionRaceLost";
  }
}

export type RequestEditRevisionResult =
  | {
      ok: true;
      revisionNumber: number;
      editorUserId: string | null;
      deliveryDeadlineAt: Date | null;
    }
  | { ok: false; status: 400 | 404 | 409; message: string };

/**
 * DELIVERED → CLAIMED, with the creator's feedback recorded and the rejected
 * cut preserved.
 *
 * Owner, 2026-08-14: *"revisions dont cost money for editors so yes unlimited
 * free revisions"*.
 *
 * ═══ NO CAP, AND NOTHING HERE PRETENDS THERE IS ONE ════════════════════════
 * There is no maximum round, no counter to exhaust and no branch that refuses a
 * twentieth revision. `revisionNumber` is allocated from `count + 1` purely so
 * the history is ORDERED and addressable, never so it can be compared against a
 * limit.
 *
 * ═══ IT COSTS NOTHING, AND THAT IS ENFORCED BY CODE THAT ALREADY EXISTED ═══
 * This function contains NO credit call and NO earnings call, deliberately:
 *   - the creator cannot be recharged, because the 4-credit debit is keyed by
 *     `editRequestChargeKey(editRequestId)` and was spent at CREATE time;
 *   - the editor cannot be paid twice, because `EditorEarning.editRequestId` is
 *     @unique and `recordEditorEarningInTx` returns `created: false` on the
 *     re-delivery.
 * Both were true before this feature. Adding a "don't charge" branch here would
 * be a third opinion next to two constraints that already decide, and the third
 * opinion is the one that drifts.
 *
 * ═══ THE FLIP GOES BACK TO THE SAME EDITOR, NOT TO THE POOL ════════════════
 * `editorUserId` is left ALONE. Returning the job to the pool would hand round
 * two to someone who never saw round one, and would let a second editor claim a
 * job the first was already (unpaid, per above) on the hook for. A fresh
 * `deliveryDeadlineAt` is set from the SAME window a first claim gets, so the
 * Q14 abandoned-claim sweep governs a remake exactly as it governs a first
 * delivery — an editor who ghosts round two is reclaimed on the existing bound
 * rather than parking the creator's job forever.
 *
 * ═══ ATOMIC, AND CORRECT UNDER A DOUBLE-CLICK ══════════════════════════════
 * The status flip and the revision insert commit as ONE transaction, so a
 * failed insert can never leave a request CLAIMED with no recorded reason. The
 * flip is a compare-and-set on `status: DELIVERED` (so only one of two racing
 * calls can move it) AND the insert hits `@@unique([editRequestId,
 * revisionNumber])` (so even if both somehow read the same count, one gets a
 * P2002). Two independent guards, because a double-click on "Ask for changes"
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
      message: "Tell the editor what to change before asking for a remake.",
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
      // (a) Read the row we are about to reject, scoped to its owner. The
      // `creatorUserId` term is the IDOR guard: naming someone else's request
      // id must not reveal that it exists, let alone reject its delivery.
      const row = await tx.editRequest.findFirst({
        where: { id: editRequestId, creatorUserId },
        select: {
          status: true,
          editorUserId: true,
          deliveredAssetPath: true,
          videoCount: true,
          plannedPostIds: true,
          // The planner row the rejected cut is currently attached to.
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
          message:
            "There is no delivered cut on this job to ask for changes on.",
        };
      }

      // ── (a2) SERIALISE WITH THIS EDITOR'S CLAIM GATE ─────────────────────
      //
      // ⛳ THE CAP'S OWN MODULE PRE-REGISTERED THIS EXACT FUNCTION. Read
      // `lib/editor/capacity.ts`'s DELIVERED paragraph: *"⚠️ If a
      // creator-rejection or redo path is ever added, THIS paragraph is what
      // has to be revisited — a DELIVERED job that can bounce back to the same
      // editor is occupied capacity and would have to count."* This is that
      // path, and it was taking no lock at all.
      //
      // A revision returns to the same editor. Another distinct active job
      // makes this return wait; the delivered cut stays intact for retry.
      //
      // ⛔ THE DEFECT IS THE RACE, AND IT IS REAL. `claimEditRequest` counts
      // active claims INSIDE its transaction under
      // `pg_advisory_xact_lock(editor)`. This function did neither, so a claim
      // and a revision for the same editor could interleave: both read zero,
      // commit, and the editor lands on two. Taking the SAME lock puts the revision in the
      // same queue as the claim, so the claim gate always counts a state that
      // includes any revision that has already committed. It is the advisory
      // lock, so it costs one round trip and releases with the transaction.
      //
      // Taken AFTER the row read on purpose: `row.editorUserId` is the key, and
      // the row itself is protected by the compare-and-set in (d) rather than
      // by this lock. A revision on an unclaimed row (`editorUserId` null) has
      // no editor to serialise against and skips it.
      if (row.editorUserId) {
        await acquireEditorClaimLock(tx, row.editorUserId);
        const activeClaims = await countActiveClaims(row.editorUserId, tx, row.scheduledPostId ?? undefined);
        if (activeClaims >= EDITOR_MAX_ACTIVE_CLAIMS) {
          return {
            ok: false,
            status: 409,
            message: `Your editor has reached their ${EDITOR_MAX_ACTIVE_CLAIMS}-job limit. Ask for changes after they finish an active job.`,
          };
        }
      }

      if (row.scheduledPostId && !await lockLegacyEditorPost(tx, row.scheduledPostId, creatorUserId)) {
        return { ok: false, status: 409, message: EDIT_TRANSPORT_REFUSAL };
      }
      if (Array.isArray(row.plannedPostIds)) {
        for (const postId of row.plannedPostIds.filter((id): id is string => typeof id === "string").sort()) {
          if (postId !== row.scheduledPostId && !await lockLegacyEditorPost(tx, postId, creatorUserId)) {
            return { ok: false, status: 409, message: EDIT_TRANSPORT_REFUSAL };
          }
        }
      }

      // (b) The round number. Counted inside the transaction; the unique index
      // is what actually makes it safe (see the docblock).
      const revisionNumber =
        (await tx.editRequestRevision.count({ where: { editRequestId } })) + 1;

      const priorDeliveries = await tx.editRequestDelivery.findMany({
        where: { editRequestId },
        select: { index: true, assetPath: true },
        orderBy: { index: "asc" },
      });
      const supersededAssetPaths = row.videoCount === 1 && row.deliveredAssetPath
          ? [{ index: 0, assetPath: row.deliveredAssetPath }]
          : priorDeliveries.length > 0
            ? priorDeliveries.map(({ index, assetPath }) => ({ index, assetPath }))
            : row.deliveredAssetPath ? [{ index: 0, assetPath: row.deliveredAssetPath }] : [];

      // (c) Record the feedback FIRST, keeping the cut we are about to unhook.
      await tx.editRequestRevision.create({
        data: {
          editRequestId,
          revisionNumber,
          note: trimmed,
          requestedByUserId: creatorUserId,
          supersededAssetPath: row.deliveredAssetPath,
          supersededAssetPaths,
        },
      });

      // (d) The compare-and-set back to the same editor.
      const deliveryDeadlineAt = new Date(
        now.getTime() + EDIT_REQUEST_DELIVERY_WINDOW_MS,
      );
      const flipped = await tx.editRequest.updateMany({
        where: {
          id: editRequestId,
          creatorUserId,
          scheduledPostId: row.scheduledPostId,
          status: EDIT_REQUEST_STATUS.DELIVERED,
        },
        data: {
          status: EDIT_REQUEST_STATUS.CLAIMED,
          // The rejected cut lives on in the revision row, so clearing these is
          // not a loss — it is what stops the page from offering a download of
          // a video the creator has just rejected.
          deliveredAssetPath: null,
          deliveredVideoCount: 0,
          deliveredAt: null,
          deliveryNote: null,
          deliveryDeadlineAt,
        },
      });
      // ── (d2) THE REJECTED CUT LEAVES THE POST TOO ────────────────────────
      //
      // `deliverEditRequest` attaches the cut to the planner row; a remake has
      // to undo exactly that, or the post keeps advertising a video the creator
      // has just rejected as its final one and the phase keeps saying FEEDBACK
      // for a job that is back with the editor. The named rail's own remake
      // (`footageAction: REQUEST_REVISION`, lib/footage/workflow.ts) nulls
      // `editedVideoId` and rewinds to EDITING / NOT_STARTED; this is the same
      // move on the pool rail.
      //
      // ⚠️ SCOPED TO THE EXACT VIDEO BEING SUPERSEDED. If the creator has
      // already accepted this cut, or a later one is attached, the post is not
      // ours to rewind — the `editedVideoId` term makes that a 0-row no-op
      // rather than a judgement call.
      //
      // NOTHING IS ORPHANED. The `Video` row survives (it is only unhooked),
      // and `supersededAssetPath` on the revision row created in (c) names its
      // storage path forever — so round 2's cut replaces round 1's while round
      // 1 stays addressable.
      // The post check comes FIRST: a request with no planner row (the /editing
      // flow) has nothing to unhook, so it must not pay for a video lookup
      // either.
      const planned = Array.isArray(row.plannedPostIds) ? row.plannedPostIds : null;
      for (const { index, assetPath } of supersededAssetPaths) {
        const postId = planned
          ? (typeof planned[index] === "string" ? planned[index] : null)
          : index === 0 ? row.scheduledPostId : null;
        if (!postId) continue;
        const superseded = await tx.video.findUnique({
          where: { storagePath: assetPath },
          select: { id: true },
        });
        if (!superseded) continue;
        await tx.scheduledPost.updateMany({
          where: { id: postId, userId: creatorUserId, editedVideoId: superseded.id },
          data: {
            editedVideoId: null,
            editorDeliveredAt: null,
            creativePhase: "EDITING",
            editorState: "NOT_STARTED",
            editDoneAt: null,
          },
        });
      }

      if (flipped.count === 0) {
        // ⚠️ THROW, NEVER `return`. Another call won the race between (a) and
        // (d), so the revision row created in (c) must not survive. A `return`
        // here COMMITS the transaction — which would record the creator's
        // feedback against a request that was never sent back, leaving a job
        // DELIVERED with a phantom round in its history. Throwing unwinds the
        // insert; the sentinel is converted to the 409 outside.
        throw new RevisionRaceLost();
      }

      return {
        ok: true,
        revisionNumber,
        editorUserId: row.editorUserId,
        deliveryDeadlineAt,
      };
    });
  } catch (err) {
    // The compare-and-set lost between the read and the write. The revision
    // row was rolled back with the transaction, so this is a clean refusal.
    if (err instanceof RevisionRaceLost) {
      return {
        ok: false,
        status: 409,
        message: "This job has already moved on. Reload and try again.",
      };
    }
    // The @@unique collision: two rejections raced and this one lost. Also a
    // legitimate concurrent-use outcome, not a fault, so it gets a 409 rather
    // than a 500.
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

// ═══════════════════════════════════════════════════════════════════════════
// REFUND (shared by the creator withdraw path and the Q14 sweep)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Give the 4 credits back. IDEMPOTENT BY CONSTRUCTION, THREE WAYS:
 *
 *   1. `refundCredits`' `idempotencyKey` (@unique on the ledger) — catches a
 *      retry that re-derives the SAME key, which `editRequestRefundKey` always
 *      does because it is a pure function of the request id.
 *   2. `refundCredits`' PER-REFERENCE BOUND — Σ REFUND for (refType, refId) can
 *      never exceed Σ |DEBIT| for that same reference, computed from the LEDGER.
 *      This is the guard that holds even if some future caller invents a new key.
 *   3. A creator who was never charged (not credit-metered) yields the typed
 *      `NOTHING_TO_REFUND` refusal, which is NOT an error — the sweep must not
 *      crash on it.
 *
 * ⚠️ `refundedAt` IS LOAD-BEARING — BUT NOT AS THE IDEMPOTENCY GUARD.
 * It is still NOT the thing that stops a double-refund (the three layers above
 * are), and a hand-rolled "refundedAt is null" check would still be the
 * drift-prone design lib/credits/refund.ts warns against. What it IS, since
 * 2026-08-28, is the CURSOR the stranded-refund reclaim sweep reads
 * (`sweepStrandedRefunds`, lib/editor/request-sweep.ts): every cancel path in
 * this module commits the CANCELLED row and THEN refunds, so a worker SIGTERM
 * (or any throw) between the two strands the creator's 4 credits on a row no
 * other sweep will ever look at again. `CANCELLED AND creditsCharged > 0 AND
 * refundedAt IS NULL` is exactly that set, so this stamp is what DRAINS it.
 *
 * Which is why the stamp below is no longer written on the `res.ok` path only.
 * A reference the ledger reports as ALREADY FULLY REFUNDED is settled money —
 * leaving it unstamped would make the reclaim sweep revisit the same row on
 * every tick, forever. `chargedCredits === 0` (never charged, a non-metered
 * creator) is deliberately NOT stamped: `refundedAt` means "the credits went
 * back", and they never left. Those rows carry `creditsCharged = 0` and the
 * sweep's own predicate excludes them.
 */
export async function refundEditRequestCredits(
  editRequestId: string,
  creatorUserId: string,
): Promise<number> {
  const res = await refundCredits({
    userId: creatorUserId,
    refType: EDIT_REQUEST_REF_TYPE,
    refId: editRequestId,
    idempotencyKey: editRequestRefundKey(editRequestId),
    memo: "Edit request cancelled — auto-refund",
  });

  if (!res.ok) {
    // NOTHING_TO_REFUND: never charged (non-metered creator) or already fully
    // refunded. Both are correct end states, not failures.
    //
    // ALREADY FULLY REFUNDED still gets the stamp, because the money IS back
    // and `refundedAt` is the reclaim sweep's cursor — see the docblock. This
    // is the "the refund committed but the stamp below did not" case, and
    // without it that row is re-examined by every future sweep tick.
    if (res.chargedCredits > 0 && res.alreadyRefundedCredits >= res.chargedCredits) {
      await stampEditRequestRefunded(editRequestId);
    }
    return 0;
  }

  await stampEditRequestRefunded(editRequestId);

  return res.refundedCredits;
}

/**
 * Stamp `refundedAt` once. Best-effort: the credits are already back, so a
 * failed stamp must never turn a committed refund into a thrown error — the
 * reclaim sweep re-derives the same conclusion from the ledger next tick.
 */
async function stampEditRequestRefunded(editRequestId: string): Promise<void> {
  await prisma.editRequest
    .updateMany({
      where: { id: editRequestId, refundedAt: null },
      data: { refundedAt: new Date() },
    })
    .catch(() => ({ count: 0 }));
}

// ═══════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS (Q12.4) — implemented in lib/editor/notifications.ts
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Re-exported, NOT re-implemented. The fan-out lives in
 * lib/editor/notifications.ts because it needs three bounds (recipient cap,
 * concurrency cap, wall-clock deadline) that have nothing to do with the request
 * lifecycle, and burying them here made the fan-out look like a one-line
 * `Promise.all` — which is what it used to be, and what made a paid submit
 * O(editors) slow.
 */
export {
  notifyCreatorRequestCancelled,
  notifyCreatorRequestClaimed,
  notifyCreatorRequestDelivered,
  notifyEditorClaimConfirmed,
  notifyEditorClaimReturned,
  notifyEditorsRequestAvailable,
} from "@/lib/editor/notifications";

/** Re-exported so callers need one import for the scope type. */
export type { EditorScope };
