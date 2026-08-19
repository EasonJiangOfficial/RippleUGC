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
 * ==== ONE SUBMIT CONTRACT, DECLARED ONCE ===================================
 * The body schema is `lib/editing/submit-contract.ts`, which the CLIENT also
 * imports (components/editing/editing-api.ts). It used to be declared twice,
 * differently, and every send 400'd. Never restate it here.
 *
 * ==== INGREDIENT FIELDS ARE NOT CLIENT CLAIMS ==============================
 * The payload names `Video` row ids, and `resolveOwnedVideoAssets` re-reads
 * them with `userId` in the `where`. Filename, MIME and byte count come from
 * those rows, never from the payload.
 */
import { NextRequest, NextResponse } from "next/server";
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
  editRequestBlockerMessage,
  evaluateEditRequestReadiness,
} from "@/lib/editing/ingredients";
import { editRequestSubmitSchema } from "@/lib/editing/submit-contract";
import { resolveEditReference } from "@/lib/editing/reference";
import { createInAppNotification } from "@/lib/notification-service";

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

  const parsed = editRequestSubmitSchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    const fields = parsed.error.flatten().fieldErrors;
    // NAME THE FIELD THAT FAILED. This used to answer NO_REFERENCE_VIDEO for
    // every malformed body, so a client sending the wrong shape was told to
    // attach a reference video it had already attached.
    return NextResponse.json(
      {
        error: fields.videoIds
          ? "Add at least one clip for your editor to work from."
          : fields.referenceUrl
            ? "Paste a link to the video you want your editor to aim for."
            : "That request could not be sent. Reload the page and try again.",
        reason: fields.videoIds
          ? "AUTO_EDIT_WITHOUT_MATERIAL"
          : fields.referenceUrl
            ? "NO_REFERENCE_VIDEO"
            : "INVALID_BODY",
        details: fields,
      },
      { status: 400 },
    );
  }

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
  // whether Send is live. It is not the authority: `createEditRequest`
  // re-checks everything and is what actually decides.
  const readiness = evaluateEditRequestReadiness({
    hasAssignedEditor: access.allowed,
    hasReferenceVideo: parsed.data.referenceUrl.trim().length > 0,
    ingredientCount: parsed.data.videoIds.length,
    autoEdit: true,
    // Byte totals live on the `Video` rows and are re-read inside
    // `createEditRequest`; only the count is known here.
    ingredientBytes: 0,
  });

  if (!readiness.canSubmit) {
    const blocker = readiness.blockers[0]!;
    return NextResponse.json(
      { error: editRequestBlockerMessage(blocker), reason: blocker },
      { status: blocker === "NO_ASSIGNED_EDITOR" ? 403 : 400 },
    );
  }

  // THE PLANNER LINK IS RE-PROVEN, NEVER TRUSTED. `scheduledPostId` is
  // client-supplied and it is not inert: it becomes an FK that
  // `addDeliveredEditToPlanner` later returns as THIS creator's own post. An
  // unproven id would let one creator point their request at another creator's
  // planner row. A row belonging to someone else does not match and the link is
  // DROPPED rather than 400ing - a request with a null link is a fully
  // supported shape.
  let linkedScheduledPostId: string | null = null;
  const requestedPostId = parsed.data.scheduledPostId?.trim();
  if (requestedPostId) {
    const owned = await prisma.scheduledPost.findFirst({
      where: { id: requestedPostId, userId: userId! },
      select: { id: true },
    });
    linkedScheduledPostId = owned?.id ?? null;
  }

  const reference = await resolveEditReference(parsed.data.referenceUrl);

  const result = await createEditRequest({
    creatorUserId: userId!,
    hasAssignedEditor: access.allowed,
    referenceVideoId: reference.referenceVideoId,
    referenceVideoType: reference.referenceVideoType,
    referenceVideoSnapshot: reference.referenceVideoSnapshot,
    brandId: campaign?.brandId ?? null,
    campaignId: campaign?.id ?? null,
    title: parsed.data.title ?? null,
    caption: parsed.data.caption ?? null,
    notes: parsed.data.notes ?? null,
    videoIds: parsed.data.videoIds,
    scheduledPostId: linkedScheduledPostId,
    autoEdit: true,
    clientKey: parsed.data.clientKey ?? null,
  });

  if (!result.ok) {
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
      body:
        parsed.data.title ??
        parsed.data.caption ??
        "A creator sent you a video to edit.",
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
