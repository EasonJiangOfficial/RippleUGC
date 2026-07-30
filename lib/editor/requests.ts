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
 * 4 credits (`EDIT` at `CREDIT_RATE_VERSION` 1) are charged at REQUEST
 * SUBMISSION, in the SAME transaction that creates the request — so "charged"
 * and "requested" commit together and a crash between them cannot bill for a
 * request that was never created.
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
import type { Plan, Prisma } from "@prisma/client";
import { createId } from "@paralleldrive/cuid2";
import { prisma } from "@/lib/prisma";
import { debitCreditsInTx, refundCredits, CREDIT_TX_OPTIONS } from "@/lib/credits";
import { createNotification } from "@/lib/notification-service";
import {
  editRequestScopeWhere,
  editorsInScopeForRequest,
  resolveEditorScope,
  type EditorScope,
} from "@/lib/editor/scope";
import { recordEditorEarningInTx } from "@/lib/editor/earnings";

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
 * `lib/ultra/managed.ts` documents why `plan === "ULTRA"` was safely usable as a
 * raw DB predicate: ULTRA is operator-granted and never trial-resolved, so
 * stored ≡ effective FOR ULTRA ONLY. **That equivalence breaks the instant PRO
 * and MAX are added**: 135 of 139 production MAX users are trial-created, and a
 * lapsed trial's stored plan stays `MAX` while `effectivePlan` collapses it to
 * `FREE` (lib/plan.ts). A widened raw-column predicate would therefore hand the
 * marketplace to expired trials. Every caller resolves `effectivePlan(user)`
 * first; `poolEligibleCreatorPreFilter` below exists to make the DB half of that
 * safe as well.
 */
export const EDIT_REQUEST_ELIGIBLE_PLANS = ["PRO", "MAX", "ULTRA"] as const;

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
 * ═══ THE Q14 TIMERS ════════════════════════════════════════════════════════
 * ⚠️⚠️ BOTH VALUES ARE PROPOSED DEFAULTS AND ARE **NOT OWNER-CONFIRMED**.
 * Q14 says "auto-refund on timeout, both cases" and specifies NO windows; 24h /
 * 72h are this unit's proposal and are flagged in the unit report as needing an
 * owner decision. They are module constants (not env vars, not literals sprayed
 * across call sites) precisely so confirming them is a one-line change.
 */
export const EDIT_REQUEST_CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;
export const EDIT_REQUEST_DELIVERY_WINDOW_MS = 72 * 60 * 60 * 1000;

/**
 * How many times an abandoned request is returned to the pool before it is
 * cancelled outright.
 *
 * Q14: an abandoned job "returns to the pool first, and if it still goes stale,
 * cancel + refund". `1` implements exactly that — one second chance. Without a
 * cap a request could be re-offered forever and the creator's credits would sit
 * spent indefinitely, which is the failure Q14 exists to prevent.
 */
export const EDIT_REQUEST_MAX_RECLAIMS = 1;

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
  creatorUserId: string,
): boolean {
  if (!storagePath || storagePath.startsWith("/")) return false;
  if (storagePath.includes("..") || storagePath.includes("\\")) return false;
  if (storagePath.includes("\u0000")) return false;
  const prefix = editRequestAssetPrefix(creatorUserId);
  if (!storagePath.startsWith(prefix)) return false;
  // Must name something INSIDE the prefix, not the prefix itself.
  return storagePath.length > prefix.length;
}

/** The debit idempotency key. Derived from the request id — one charge per
 *  request, never per ingredient file and never per retry. */
export function editRequestChargeKey(editRequestId: string): string {
  return `edit-request-charge:${editRequestId}`;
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
  /** The ingredient bundle. May be empty — the reference video is the hard
   *  requirement, ingredients are not (a creator may want a re-cut of footage
   *  already in Drive). */
  assets?: ReadonlyArray<{
    kind: "IMAGE" | "VIDEO" | "AUDIO";
    storagePath: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
  }>;
}

export type CreateEditRequestResult =
  | { ok: true; editRequestId: string; creditsCharged: number }
  | {
      ok: false;
      status: 400 | 402 | 403;
      /** NO_REFERENCE_VIDEO — Q12.3's server-side precondition.
       *  PLAN_NOT_ELIGIBLE — LITE/FREE/ADMIN (and expired trials).
       *  INSUFFICIENT_CREDITS / CREDITS_HALTED / ACCOUNT_FROZEN — from the engine. */
      reason:
        | "NO_REFERENCE_VIDEO"
        | "INVALID_ASSET_PATH"
        | "PLAN_NOT_ELIGIBLE"
        | "INSUFFICIENT_CREDITS"
        | "CREDITS_HALTED"
        | "ACCOUNT_FROZEN";
      message: string;
      requiredCredits?: number;
      balanceCredits?: number;
      shortfallCredits?: number;
    };

/**
 * Submit one edit request: charge 4 credits and create the request + its
 * ingredient rows, ATOMICALLY.
 *
 * ORDER OF CHECKS IS LOAD-BEARING:
 *   1. PLAN GATE first — so a LITE user is refused before any credit module is
 *      entered. (Q8: a credit check must NEVER run for a LITE user.)
 *   2. REFERENCE VIDEO second (Q12.3) — refused before money moves, so a
 *      malformed request can never charge and then fail.
 *   3. Only then the debit, inside the creating transaction.
 *
 * The id is minted up-front so the debit's idempotency key and reference can be
 * derived from it inside the same transaction.
 */
export async function createEditRequest(
  input: CreateEditRequestInput,
): Promise<CreateEditRequestResult> {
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

  const editRequestId = createId();
  const now = new Date();
  const claimDeadlineAt = new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS);

  const outcome = await prisma.$transaction<CreateEditRequestResult>(
    async (tx) => {
      // ── (3) CHARGE, in the SAME transaction as the create. ──────────────
      const debit = await debitCreditsInTx(tx, {
        userId: input.creatorUserId,
        plan: input.plan,
        action: "EDIT",
        unitCount: 1,
        refType: EDIT_REQUEST_REF_TYPE,
        refId: editRequestId,
        idempotencyKey: editRequestChargeKey(editRequestId),
        memo: "Edit request submitted",
      });

      if (!debit.ok) {
        // A refusal must NOT create the request. Returning (rather than
        // throwing) leaves nothing written because no write has happened yet.
        return {
          ok: false as const,
          status: 402 as const,
          reason: debit.reason,
          message: debit.message,
          requiredCredits: debit.requiredCredits,
          balanceCredits: debit.balanceCredits,
          shortfallCredits: debit.shortfallCredits,
        };
      }

      const creditsCharged = debit.metered ? debit.chargedCredits : 0;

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
          status: EDIT_REQUEST_STATUS.AVAILABLE,
          creditsCharged,
          claimDeadlineAt,
          ...(input.assets && input.assets.length > 0
            ? { assets: { create: input.assets.map((a) => ({ ...a })) } }
            : {}),
        },
        select: { id: true },
      });

      return { ok: true as const, editRequestId, creditsCharged };
    },
    CREDIT_TX_OPTIONS,
  );

  // Fan out to every editor in scope (Q12.4). Best-effort, OUTSIDE the
  // transaction — a notification failure must never roll back a paid request.
  if (outcome.ok) {
    await notifyEditorsRequestAvailable(
      editRequestId,
      input.brandId ?? null,
      input.title ?? input.caption ?? "New edit request",
    ).catch(() => {});
  }

  return outcome;
}

// ═══════════════════════════════════════════════════════════════════════════
// CLAIM — the first-to-claim race (Q12.2)
// ═══════════════════════════════════════════════════════════════════════════

export type ClaimEditRequestResult =
  | { ok: true; editRequestId: string; creatorUserId: string }
  | { ok: false; status: 403 | 404 | 409; message: string };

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
      message:
        "Your editor account is not active in the Ripple editing marketplace.",
    };
  }

  const now = new Date();
  return prisma.$transaction<ClaimEditRequestResult>(async (tx) => {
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

    if (claim.count === 0) {
      // Distinguish "already taken" from "not yours / gone" WITHOUT leaking
      // out-of-scope existence: the probe is scope-bounded, so an out-of-scope
      // id is indistinguishable from a missing one.
      const exists = await tx.editRequest.findFirst({
        where: { id: editRequestId, ...scopeWhere },
        select: { id: true },
      });
      return exists
        ? {
            ok: false,
            status: 409,
            message: "Another editor already claimed this request.",
          }
        : { ok: false, status: 404, message: "Request not found." };
    }

    const row = await tx.editRequest.findUnique({
      where: { id: editRequestId },
      select: { creatorUserId: true },
    });
    if (!row) return { ok: false, status: 404, message: "Request not found." };
    return { ok: true, editRequestId, creatorUserId: row.creatorUserId };
  });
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
 * The editor's earning is RECORDED in the SAME transaction (money OFF — see
 * lib/editor/earnings.ts), so "delivered" and "earned" commit together and a
 * retry cannot pay twice (`EditorEarning.editRequestId` is `@unique`).
 */
export async function deliverEditRequest(
  editRequestId: string,
  editorUserId: string,
  actingBrandId: string | null,
  delivery: { assetPath: string; note?: string | null },
): Promise<DeliverEditRequestResult> {
  const assetPath = (delivery.assetPath ?? "").trim();
  if (!assetPath) {
    return {
      ok: false,
      status: 400,
      message: "Attach the finished video before marking this request delivered.",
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

  const now = new Date();
  const result = await prisma.$transaction<DeliverEditRequestResult>(
    async (tx) => {
      const flip = await tx.editRequest.updateMany({
        where: {
          id: editRequestId,
          status: EDIT_REQUEST_STATUS.CLAIMED,
          editorUserId,
          ...scopeWhere,
        },
        data: {
          status: EDIT_REQUEST_STATUS.DELIVERED,
          deliveredAt: now,
          deliveredAssetPath: assetPath,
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

      // RECORD the editor's pay. Money is OFF; this only accrues a row.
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
export async function cancelEditRequestByCreator(
  editRequestId: string,
  creatorUserId: string,
): Promise<{ ok: true; refundedCredits: number } | { ok: false; status: 404 | 409; message: string }> {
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
    return {
      ok: false,
      status: 409,
      message:
        "This request has already been claimed by an editor and can no longer be withdrawn.",
    };
  }

  const refunded = await refundEditRequestCredits(editRequestId, creatorUserId);
  return { ok: true, refundedCredits: refunded };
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
 * We deliberately do NOT hand-roll a "refundedAt is null" check as the guard.
 * `refundedAt` is stamped for diagnostics only; a mutable already-refunded flag
 * is exactly the drift-prone design lib/credits/refund.ts warns against.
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
    return 0;
  }

  // Diagnostic stamp only — see the docblock. Never the idempotency guard.
  await prisma.editRequest
    .updateMany({
      where: { id: editRequestId, refundedAt: null },
      data: { refundedAt: new Date() },
    })
    .catch(() => ({ count: 0 }));

  return res.refundedCredits;
}

// ═══════════════════════════════════════════════════════════════════════════
// NOTIFICATIONS (Q12.4)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Fan out "a new request is available" to every editor in scope — global editors
 * plus the request org's brand editors. Mirrors `notifyPoolEditors`
 * (lib/editor/pool-mint.ts), including the per-(request, editor) dedupeKey so a
 * re-notify can never spam.
 */
export async function notifyEditorsRequestAvailable(
  editRequestId: string,
  brandId: string | null,
  label: string,
): Promise<void> {
  const editorIds = await editorsInScopeForRequest(brandId);
  await Promise.all(
    editorIds.map((userId) =>
      createNotification({
        userId,
        type: "EDITOR_REQUEST_AVAILABLE",
        title: "New edit request available",
        body: truncate(label, 140),
        linkUrl: "/editor/requests",
        dedupeKey: `editor-request-available:${editRequestId}:${userId}`,
      }).catch(() => undefined),
    ),
  );
}

/**
 * "Your edit is done" — the creator-facing half of Q12.4.
 *
 * This did NOT exist anywhere in the repo: every `EDITOR_*` notification type
 * was editor-directed and the pool's submit path sent nothing at all. Q12.4
 * ("the creator... should get notified... when the editing is done") requires it.
 */
export async function notifyCreatorRequestDelivered(
  editRequestId: string,
): Promise<void> {
  const row = await prisma.editRequest.findUnique({
    where: { id: editRequestId },
    select: { creatorUserId: true, title: true, caption: true },
  });
  if (!row) return;
  await createNotification({
    userId: row.creatorUserId,
    type: "EDIT_REQUEST_DELIVERED",
    title: "Your edited video is ready",
    body: truncate(
      row.title || row.caption || "Your edit request has been delivered.",
      140,
    ),
    linkUrl: "/editing",
    dedupeKey: `edit-request-delivered:${editRequestId}`,
  }).catch(() => undefined);
}

/** Notify the creator that their request was cancelled and credits returned. */
export async function notifyCreatorRequestCancelled(
  editRequestId: string,
  creatorUserId: string,
  refundedCredits: number,
): Promise<void> {
  await createNotification({
    userId: creatorUserId,
    type: "EDIT_REQUEST_CANCELLED",
    title: "Edit request cancelled",
    body:
      refundedCredits > 0
        ? `No editor picked this up in time, so it was cancelled and ${refundedCredits} credits were returned to your balance.`
        : "No editor picked this up in time, so the request was cancelled.",
    linkUrl: "/editing",
    dedupeKey: `edit-request-cancelled:${editRequestId}`,
  }).catch(() => undefined);
}

function truncate(value: string, max: number): string {
  const s = value.trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Re-exported so callers need one import for the scope type. */
export type { EditorScope };
