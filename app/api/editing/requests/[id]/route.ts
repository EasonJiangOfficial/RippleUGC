/**
 * PATCH  /api/editing/requests/[id] — the creator REJECTS a delivered cut with
 *                                     feedback and asks for a remake.
 * DELETE /api/editing/requests/[id] — the creator withdraws an UNCLAIMED
 *                                     request and is refunded.
 *
 * ═══ WHY PATCH LIVES HERE AND NOT AT /revision ═════════════════════════════
 * `lib/community/impersonation-route-classes.ts` is a strict bijection against
 * the on-disk `app/api/**\/route.ts` files, so a new route file is a new entry
 * plus a guard-test update. This operation mutates THIS request (its status,
 * its delivery fields) and is the only PATCH the resource has, so it belongs on
 * the resource rather than in a sub-route created to avoid sharing a file. No
 * new route file, no bijection change.
 *
 * ═══ THE REMAKE (owner, 2026-08-14) ════════════════════════════════════════
 * *"revisions dont cost money for editors so yes unlimited free revisions"*.
 * All the logic is `requestEditRevision` (lib/editor/requests.ts): one
 * transaction that records the feedback, keeps the rejected cut, and flips
 * DELIVERED → CLAIMED with the SAME editor on a fresh delivery deadline. This
 * route adds session resolution, a rate limit, and the editor notification.
 *
 * ⚠️ NO CAP IS ENFORCED OR IMPLIED ANYWHERE ON THIS PATH. The rate limit below
 * is an ABUSE bound (how fast), never a revision bound (how many) — it is the
 * same 30/60s the withdraw path carries, and a creator who legitimately wants a
 * twentieth round gets it.
 *
 * ⚠️ NO CREDIT CALL, ON PURPOSE. A revision is free, and that is already
 * guaranteed by `editRequestChargeKey` being spent at create time and by
 * `EditorEarning.editRequestId` being @unique — see the domain function's
 * docblock. Adding a "don't charge" branch here would be a third opinion beside
 * two constraints that already decide.
 *
 * All the logic is `cancelEditRequestByCreator` (lib/editor/requests.ts): an
 * atomic CAS on (id, creatorUserId, status=AVAILABLE, editorUserId=null)
 * followed by the SAME idempotent refund path the Q14 sweep uses. This route
 * adds only session resolution and a rate limit.
 *
 * ⚠️ Withdrawal is UNDER-SPECIFIED, and the domain layer says so: Q14 covers
 * TIMEOUTS, not voluntary withdrawal, and nobody has ruled on whether a creator
 * may cancel work an editor has already started. The conservative reading is
 * implemented — AVAILABLE only — so this can never cancel paid-for labour. If
 * the owner wants a claimed request withdrawable, that is a product decision
 * with an editor-compensation question attached, not a widened `where`.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import {
  EDIT_REVISION_NOTE_MAX,
  cancelEditRequestByCreator,
  refundLateEditRequest,
  repoolLateEditRequest,
  requestEditRevision,
} from "@/lib/editor/requests";
import { notifyEditorRevisionRequested } from "@/lib/editor/notifications";
import { EDIT_REQUEST_ISSUE_NOTE_MAX } from "@/lib/editor/issue-reasons";

const revisionSchema = z.object({
  /**
   * REQUIRED and non-blank. A remake with no instruction is an editor being
   * told to guess; the domain layer refuses it too, so this is the friendliest
   * of the two checks rather than the only one.
   */
  note: z.string().trim().min(1).max(EDIT_REVISION_NOTE_MAX),
});

async function patchHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await ctx.params;

  // An ABUSE bound, not a revision bound — see the module docblock. Matches the
  // withdraw path's shape below.
  const rl = await checkRateLimit(`edit-request-revision:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = revisionSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Tell the editor what to change before asking for a remake." },
      { status: 400 },
    );
  }

  const result = await requestEditRevision(id, userId!, parsed.data.note);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  // Best-effort and OUTSIDE the transaction, exactly as `deliverEditRequest`
  // treats its creator notification: the revision is committed and must not be
  // rolled back because an inbox write or an outbox insert failed.
  await notifyEditorRevisionRequested(id, result.editorUserId, {
    revisionNumber: result.revisionNumber,
    note: parsed.data.note,
    deliveryDeadlineAt: result.deliveryDeadlineAt,
  }).catch(() => undefined);

  return NextResponse.json({
    ok: true,
    revisionNumber: result.revisionNumber,
  });
}

/**
 * The withdraw reason — OPTIONAL, and the asymmetry with the editor's release
 * (where it is required) is deliberate: see `cancelEditRequestByCreator`.
 *
 * ⚠️ A DELETE WITH A BODY IS UNUSUAL BUT VALID, and it is the smaller change
 * than moving withdrawal to a POST sub-route: this file's own docblock explains
 * that every new route file is an entry in the impersonation bijection plus a
 * guard-test update, and the operation genuinely is a delete of the request. An
 * absent or unparseable body is treated as "no reason given", never as an error,
 * so every existing caller keeps working unchanged.
 */
const withdrawSchema = z.object({
  reasonCode: z.string().trim().max(64).optional(),
  reasonNote: z.string().trim().max(EDIT_REQUEST_ISSUE_NOTE_MAX).optional(),
});

async function deleteHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await ctx.params;

  const rl = await checkRateLimit(`edit-request-withdraw:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = withdrawSchema.safeParse((await parseJsonBody(req)) ?? {});
  const reason = parsed.success ? parsed.data : {};

  const result = await cancelEditRequestByCreator(id, userId!, {
    reasonCode: reason.reasonCode ?? null,
    reasonNote: reason.reasonNote ?? null,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.message },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    refundedCredits: result.refundedCredits,
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// POST — THE CREATOR'S LATE CHOICE (owner, 2026-08-15)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * *"editors should only take 24 hours to get a vid back to you"*, and past that
 * the CREATOR chooses: hand it to another editor, or take the credits back.
 *
 * ═══ ONE POST WITH AN ACTION, NOT TWO SUB-ROUTES ═══════════════════════════
 * The same argument this file's header already makes for PATCH: every new
 * `route.ts` is an entry in `lib/community/impersonation-route-classes.ts` (a
 * STRICT bijection over the on-disk route files) plus a sentinel-test update.
 * Two sub-routes would be two entries for one decision the creator makes in one
 * place with one pair of buttons. This file is already classified
 * "mutation-only (middleware-blocked)" and gains NO GET handler here, so that
 * classification stays exactly as true as it was.
 *
 * ═══ THE TWO ACTIONS ARE NOT SYMMETRIC, AND THE DOMAIN LAYER OWNS WHY ══════
 * `repool` refuses on an already-PAID accrual (a replacement editor would work
 * for nothing); `refund` is deliberately ALLOWED in that state (nobody else
 * will ever touch the job, so Ripple absorbs it rather than trapping the
 * creator's credits). Both refusals arrive here as a typed `reason` plus a
 * sentence, so this route renders them and decides nothing.
 *
 * ⚠️ NO CREDIT CALL AND NO EARNINGS CALL HERE, deliberately. The forfeit and
 * the refund both happen inside the domain functions, in the same transaction
 * as the state change. A second opinion at the route layer is how a job ends up
 * refunded twice, or forfeited without moving.
 */
const lateChoiceSchema = z.object({
  /**
   * A closed set, so an unknown action is a 400 rather than a silent no-op —
   * the client and the server cannot drift about what the two buttons mean.
   */
  action: z.enum(["repool", "refund"]),
});

async function postHandler(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireCreatorWithPlan();
  if (error) return error;

  const { id } = await ctx.params;

  // The same abuse bound as the other two creator mutations on this resource.
  const rl = await checkRateLimit(`edit-request-late-choice:${userId}`, {
    maxRequests: 30,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = lateChoiceSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Choose whether to find another editor or cancel for a refund." },
      { status: 400 },
    );
  }

  if (parsed.data.action === "repool") {
    const repooled = await repoolLateEditRequest(id, userId!);
    if (!repooled.ok) {
      return NextResponse.json(
        { error: repooled.message, reason: repooled.reason },
        { status: repooled.status },
      );
    }
    return NextResponse.json({ ok: true, action: "repool" });
  }

  const refunded = await refundLateEditRequest(id, userId!);
  if (!refunded.ok) {
    return NextResponse.json(
      { error: refunded.message, reason: refunded.reason },
      { status: refunded.status },
    );
  }
  return NextResponse.json({
    ok: true,
    action: "refund",
    refundedCredits: refunded.refundedCredits,
  });
}

export const POST = routeHandler("editing/requests/[id] POST", postHandler);

export const PATCH = routeHandler(
  "editing/requests/[id] PATCH",
  patchHandler,
);

export const DELETE = routeHandler(
  "editing/requests/[id] DELETE",
  deleteHandler,
);
