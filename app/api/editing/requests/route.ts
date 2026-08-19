/**
 * THE CREATOR-FACING EDITING API.
 *
 *   GET  /api/editing/requests - the access verdict, the creator's own
 *                                requests, and the postable campaigns, in ONE
 *                                response.
 *   POST /api/editing/requests - send one request to the creator's editor.
 *
 * "Auto editing" is the HUMAN editing loop, in the owner's words: the editor
 * gets the video, edits it, and gives it back to the creator.
 *
 * ==== WHY GET RETURNS THE ACCESS VERDICT ===================================
 * A creator with no assigned editor cannot send anything, and that has to be
 * visible BEFORE they assemble a request rather than when they press Send. So
 * the verdict arrives with the page's first fetch and the page renders the
 * refusal in place of the composer.
 *
 * V2 returned a CREDIT gate here (balance, price, plan verdict, trial budget).
 * Every one of those is cut - see lib/editing/session.ts and
 * lib/editing/creator-requests.ts for the full cut list. What is left is
 * `resolveEditingAccess`, which is main's own assigned-editor predicate.
 *
 * ==== INGREDIENT FIELDS ARE NOT CLIENT CLAIMS ==============================
 * This route accepts ONLY server-minted `storagePath`s and re-derives every
 * other field from `HeadObject` (`verifyIngredientObjects`). The client cannot
 * influence a single stored value.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import {
  requireEditingCreator,
  resolveEditingAccess,
  resolveOwnedCampaign,
} from "@/lib/editing/session";
import { createEditRequest } from "@/lib/editing/requests";
import {
  listCreatorEditRequests,
  listPostableCampaigns,
} from "@/lib/editing/creator-requests";
import {
  verifyIngredientObjects,
  discardIngredientObjects,
} from "@/lib/editing/ingredient-storage";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  editRequestBlockerMessage,
  evaluateEditRequestReadiness,
} from "@/lib/editing/ingredients";
import { createInAppNotification } from "@/lib/notification-service";

const bodySchema = z.object({
  /**
   * REQUIRED. Also enforced in the domain layer AND by a NOT NULL column plus
   * a non-blank CHECK, so three layers must all be bypassed to persist a
   * reference-video-less request. `.min(1)` is only the friendliest of them.
   */
  referenceVideoId: z.string().trim().min(1).max(255),
  referenceVideoType: z.enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"]).nullish(),
  referenceVideoSnapshot: z.unknown().nullish(),
  campaignId: z.string().max(255).nullish(),
  title: z.string().max(300).nullish(),
  caption: z.string().max(5000).nullish(),
  notes: z.string().max(5000).nullish(),
  /**
   * SERVER-MINTED KEYS ONLY. Every one must have come from
   * `POST /api/editing/requests/upload-url`, which is the only thing that mints
   * a key under this creator's prefix.
   */
  storagePaths: z
    .array(z.string().trim().min(1).max(1024))
    .max(MAX_INGREDIENTS_PER_REQUEST)
    .optional(),
  /** The planner row this request was raised from. Ownership is re-proven
   *  below against the session user; it is never trusted as sent. */
  scheduledPostId: z.string().trim().min(1).max(255).nullish(),
  /**
   * THE EDITOR TOGGLE. `.default(false)` is the product decision: a body that
   * omits the field creates a request with the toggle off. Only an explicit
   * `true` opts a creator in, and it is paired with `storagePaths` - the
   * readiness predicate refuses `true` with an empty list AND a non-empty list
   * with `false`.
   */
  autoEdit: z.boolean().default(false),
  /** Browser-minted submit key, so a double-click creates one request. */
  clientKey: z
    .string()
    .trim()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional(),
});

async function getHandler() {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const [access, requests, campaigns] = await Promise.all([
    resolveEditingAccess(userId!),
    listCreatorEditRequests(userId!),
    listPostableCampaigns(userId!),
  ]);

  return NextResponse.json({ access, requests, campaigns });
}

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireEditingCreator();
  if (error) return error;

  const rl = await checkRateLimit(`edit-request-submit:${userId}`, {
    maxRequests: 20,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down." },
      { status: 429 },
    );
  }

  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          "Attach a reference video before sending this request to your editor.",
        reason: "NO_REFERENCE_VIDEO",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const storagePaths = parsed.data.storagePaths ?? [];

  // THE CAMPAIGN IS PROVEN BEFORE IT IS USED, AND IT IS USED TO SCOPE ACCESS.
  // A campaign id that is not this creator's own matches nothing, and the
  // request is refused rather than silently filed under no org - filing it
  // under null would resolve the editor from ANY org the creator has an
  // assignment in, which is the cross-org leak `resolveSendClipsAccess`
  // documents.
  const requestedCampaignId = parsed.data.campaignId?.trim() || null;
  const campaign = await resolveOwnedCampaign(userId!, requestedCampaignId);
  if (requestedCampaignId && !campaign) {
    return NextResponse.json(
      {
        error: "Campaign not found or is archived.",
        reason: "CAMPAIGN_NOT_FOUND",
      },
      { status: 404 },
    );
  }

  const access = await resolveEditingAccess(userId!, campaign?.brandId ?? null);

  // THE SHARED READINESS PREDICATE, the SAME function the page uses to decide
  // whether Send is live. It is not the authority: it refuses obviously doomed
  // requests BEFORE we spend HEAD calls on S3. `createEditRequest` re-checks
  // everything and is what actually decides.
  const readiness = evaluateEditRequestReadiness({
    hasAssignedEditor: access.allowed,
    hasReferenceVideo: parsed.data.referenceVideoId.trim().length > 0,
    ingredientCount: storagePaths.length,
    autoEdit: parsed.data.autoEdit,
    // Byte totals are re-derived from S3 below; at this point only the count is
    // known, so pass 0 and let `verifyIngredientObjects` own the size verdict.
    ingredientBytes: 0,
  });

  if (!readiness.canSubmit) {
    const blocker = readiness.blockers[0]!;
    return NextResponse.json(
      { error: editRequestBlockerMessage(blocker), reason: blocker },
      { status: blocker === "NO_ASSIGNED_EDITOR" ? 403 : 400 },
    );
  }

  // RE-VERIFY WHAT S3 ACTUALLY HOLDS. Every recorded field is derived from
  // `HeadObject` and from the server-minted key, never from this payload.
  const verified = await verifyIngredientObjects(userId!, storagePaths);
  if (!verified.ok) {
    return NextResponse.json(
      { error: verified.message, reason: verified.reason },
      { status: verified.status },
    );
  }

  // THE PLANNER LINK IS RE-PROVEN, NEVER TRUSTED. `scheduledPostId` is
  // client-supplied and it is not inert: it becomes an FK that
  // `addDeliveredEditToPlanner` later returns as THIS creator's own post. An
  // unproven id would let one creator point their request at another creator's
  // planner row.
  //
  // The `userId` term is the guard. A row belonging to someone else does not
  // match and the link is DROPPED rather than 400ing: the ingredients and the
  // brief are the point of the submission, and refusing the whole request over
  // an advisory link would turn a stale post id (deleted in another tab) into a
  // failed send. A request with a null link is a fully supported shape.
  let linkedScheduledPostId: string | null = null;
  const requestedPostId = parsed.data.scheduledPostId?.trim();
  if (requestedPostId) {
    const owned = await prisma.scheduledPost.findFirst({
      where: { id: requestedPostId, userId: userId! },
      select: { id: true },
    });
    linkedScheduledPostId = owned?.id ?? null;
  }

  const result = await createEditRequest({
    creatorUserId: userId!,
    hasAssignedEditor: access.allowed,
    referenceVideoId: parsed.data.referenceVideoId,
    referenceVideoType: parsed.data.referenceVideoType ?? null,
    referenceVideoSnapshot:
      (parsed.data.referenceVideoSnapshot as never) ?? null,
    brandId: campaign?.brandId ?? null,
    campaignId: campaign?.id ?? null,
    title: parsed.data.title ?? null,
    caption: parsed.data.caption ?? null,
    notes: parsed.data.notes ?? null,
    assets: verified.assets,
    scheduledPostId: linkedScheduledPostId,
    autoEdit: parsed.data.autoEdit,
    clientKey: parsed.data.clientKey ?? null,
  });

  if (!result.ok) {
    // The request was refused, so its staged bytes now reference nothing. Drop
    // them here rather than leaving them: the creator is going to re-upload,
    // and paying to store both copies is a cost with no upside. Ownership was
    // already proven by `verifyIngredientObjects`.
    if (storagePaths.length > 0) {
      await discardIngredientObjects(
        storagePaths,
        `submit refused (${result.reason})`,
        userId!,
      );
    }
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status },
    );
  }

  // Tell the assigned editor. OUTSIDE any transaction and best-effort: the
  // request is committed and must not be rolled back because an inbox write
  // failed. Deduped on the request id so a replayed submit does not ping twice.
  if (!result.duplicate && access.editorUserId) {
    await createInAppNotification({
      userId: access.editorUserId,
      type: "EDIT_REQUEST_RECEIVED",
      title: "New video to edit",
      body: parsed.data.title ?? parsed.data.caption ?? "A creator sent you a video to edit.",
      linkUrl: "/editor/queue",
      dedupeKey: `edit-request-received:${result.editRequestId}`,
    }).catch(() => undefined);
  }

  return NextResponse.json({
    ok: true,
    editRequestId: result.editRequestId,
    duplicate: result.duplicate,
  });
}

export const GET = withJsonErrorBoundary("editing/requests GET", getHandler);
export const POST = withJsonErrorBoundary("editing/requests POST", postHandler);
