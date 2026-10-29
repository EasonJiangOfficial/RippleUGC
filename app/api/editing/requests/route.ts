/**
 * The CREATOR-facing editing-marketplace API (owner spec Q12.5).
 *
 *   GET  /api/editing/requests — the gate, the creator's own requests, and the
 *                                postable campaigns, in ONE response.
 *   POST /api/editing/requests — submit one request and create it. Edits inside
 *                                the month's included limit are free; each one
 *                                over it costs 4 purchased credits (2026-10-23).
 *
 * ⚠️ WHO DRIVES THIS CHANGED ON 2026-08-08, AND THE OLD REASONING IS RECORDED
 * RATHER THAN ERASED. It used to be `app/editing/page.tsx` — a SEPARATE page,
 * not the planner, because Q12.5 said the request flow "should not be a part of
 * the post planner", and `components/posts/PlannerSlideout.tsx` was therefore
 * "deliberately untouched". The owner REVERSED that: *"editing shouldnt be it's
 * own page. this should be built into the plan post flow and also the auto
 * poster slideout when I click on a row."* Both callers are now inside Auto
 * Poster (see TWO CALLERS below), /editing is a redirect, and the slideout
 * carries the row's editing section. Superseded deliberately, not lost.
 *
 * ═══ WHY GET RETURNS THE GATE ══════════════════════════════════════════════
 * Owner spec Q6: an insufficient balance must "be visible BEFORE the user
 * composes a post, not only when they press Schedule". So the balance, the
 * price, and the plan verdict arrive with the page's FIRST fetch — before any
 * ingredient is dragged in — and the page renders the buy-top-ups upsell in
 * place of the composer rather than after it.
 *
 * ⚠️ Q8: for a NON-CREDIT-METERED plan (LITE) the gate carries
 * `creditMetered: false` and no balance is ever read. LITE is outside the credit
 * system, not at a zero balance, and must never see a credit check or an upsell.
 *
 * ═══ THE PLAN IS RESOLVED HERE, NOT IN THE DOMAIN LAYER ════════════════════
 * `lib/editor/requests.ts` must stay worker-importable (the Q14 sweep runs on
 * Railway), so it cannot import `lib/plan.ts` — that pulls next-auth. This route
 * resolves `effectivePlan(user)` (via `requireCreatorWithPlan`) and passes it
 * down. It MUST be the EFFECTIVE plan: 135 of 139 production MAX users are
 * trial-created, and a lapsed trial still STORES `MAX` while `effectivePlan`
 * collapses it to `FREE`.
 *
 * ═══ TWO CALLERS, ONE ENDPOINT ═════════════════════════════════════════════
 * The New-video composer's Plan path and the planner row slideout's editing
 * section both POST here. (The Q12.5 board did too, until 2026-08-08.) They
 * differ from a bare submission in exactly two optional fields:
 *
 *   `scheduledPostId` — both callers already HAVE a planner row (the composer's
 *                       is the post being planned; the slideout's is the row
 *                       being looked at), so the request points at it and the
 *                       delivered cut comes back onto that row instead of
 *                       minting a second one. Re-proven against the session
 *                       user below, and DROPPED rather than fatal if it does
 *                       not belong to them. NULL is still a fully supported
 *                       shape: every request raised from the retired /editing
 *                       board has one, and Q12.6 mints their planner row LATER,
 *                       from the DELIVERED video.
 *   `autoEdit`        — both callers surface the toggle. It defaults to FALSE
 *                       here, so an older client that sends no such field keeps
 *                       creating requests with no automated stage, unchanged.
 *
 * A second endpoint was rejected: it would have duplicated the plan gate, the
 * readiness predicate, the HeadObject re-verification and the refuse-and-discard
 * path — four things whose whole value is that there is one of each.
 *
 * ═══ INGREDIENT FIELDS ARE NO LONGER CLIENT CLAIMS ═════════════════════════
 * This route previously accepted `{kind, filename, contentType, sizeBytes}`
 * from the browser and wrote them straight through — the gap
 * `lib/editor/requests.ts` documents ("must not be trusted for billing, quota,
 * or transcoding decisions"). It now accepts ONLY server-minted `storagePath`s
 * and re-derives every other field from `HeadObject`
 * (`verifyIngredientObjects`). The client cannot influence a single stored
 * value.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { headObject } from "@/lib/storage";
import { prisma } from "@/lib/prisma";
import { routeHandler, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { createEditRequest } from "@/lib/editor/requests";
import { acquireTrialSubsidyLock } from "@/lib/editor/trial-subsidy";
import { findExactEditSubmissionReplay } from "@/lib/editor/submission-replay";
import {
  listCreatorEditRequests,
  listPostableCampaigns,
  resolveCreatorEditRequestGate,
} from "@/lib/editor/creator-requests";
import {
  verifyIngredientObjects,
  discardIngredientObjects,
} from "@/lib/editor/ingredient-storage";
import {
  MAX_INGREDIENTS_PER_REQUEST,
  MONTHLY_EDIT_LIMIT_MESSAGE,
  MONTHLY_EDITING_PAUSED_MESSAGE,
  evaluateEditRequestReadiness,
  paidEditUnits,
} from "@/lib/editor/ingredients";
import { TRIAL_FREE_EDITS } from "@/lib/trial-gate";

const bodySchema = z.object({
  /**
   * REQUIRED (Q12.3). Also enforced in the domain layer AND by a NOT NULL
   * column plus a non-blank CHECK, so three layers must all be bypassed to
   * persist a reference-video-less request. `.min(1)` here is only the
   * friendliest of the four.
   */
  referenceVideoId: z.string().trim().min(1).max(255),
  referenceVideoType: z.enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"]).nullish(),
  referenceVideoSnapshot: z.unknown().nullish(),
  campaignId: z.string().max(255).nullish(),
  // ⛳ `[Tutorial] ` IS A SYSTEM-OWNED PREFIX HERE TOO (2026-08-14). Neither
  // field is charged toward a ScheduledPost — this request's own 4-credit
  // EDIT debit is unrelated — but `addDeliveredEditToPlanner`
  // (lib/editor/creator-requests.ts) writes `caption ?? title ?? ""` verbatim
  // as the resulting planner row's `description`, and BOTH the PATCH
  // promotion guard and the tutorial-cleanup janitor treat that prefix as a
  // fact about the row. Same rule, same message, as every other door.
  title: z.string().max(300).nullish().refine(
    (val) => !val || !val.startsWith("[Tutorial] "),
    { message: "Titles cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  caption: z.string().max(5000).nullish().refine(
    (val) => !val || !val.startsWith("[Tutorial] "),
    { message: "Captions cannot start with \"[Tutorial] \" — that prefix is reserved for the onboarding demo." },
  ),
  notes: z.string().trim().max(5000).nullish(),
  videoCount: z.number().int().min(1).max(20).default(1),
  /**
   * SERVER-MINTED KEYS ONLY — the client sends nothing else about a file.
   * Every one must have come from `POST /api/editing/requests/upload-url`,
   * which is the only thing that mints a key under this creator's prefix.
   */
  storagePaths: z
    .array(z.string().trim().min(1).max(1024))
    .max(MAX_INGREDIENTS_PER_REQUEST)
    .optional(),
  /**
   * The planner row this request was raised from — sent ONLY by the New-video
   * composer's Plan path. Its ownership is re-proven below against the session
   * user; it is never trusted as sent.
   */
  scheduledPostId: z.string().trim().min(1).max(255).nullish(),
  plannedPostIds: z.array(z.string().trim().min(1).max(255)).min(1).max(20).optional(),
  ingredientGroups: z.array(z.array(z.string().trim().min(1).max(1024)).min(1)).min(1).max(20).optional(),
  /**
   * ⚠️ THE EDITOR TOGGLE — "auto-editing" in the owner's words, which mean the
   * HUMAN editing service (2026-08-08: *"auto editing is human editing… the
   * editor is doing it for them"*). NOT the machine pre-pass
   * `lib/editor/auto-edit.ts` describes, which shares this column's name and
   * has no engine.
   *
   * `.default(false)` is still the schema-level product decision: a body that
   * omits the field creates a request with the toggle off. Only an explicit
   * `true` opts a creator in.
   *
   * ⚠️ AND IT IS NOW PAIRED WITH `storagePaths`. `evaluateEditRequestReadiness`
   * refuses `true` with an empty list AND a non-empty list with `false` —
   * *"material is exclusive to auto edit input"*.
   */
  autoEdit: z.boolean().default(false),
  /**
   * Browser-minted submit key. Same key must not double-charge 4 credits.
   * Optional so older clients keep working (each POST is then a new charge).
   */
  clientKey: z
    .string()
    .trim()
    .min(8)
    .max(128)
    .regex(/^[A-Za-z0-9._:-]+$/)
    .optional(),
});

async function getHandler(req: NextRequest) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
  if (error) return error;

  const filter = z.enum(["true", "false"]).optional().safeParse(req.nextUrl.searchParams.get("unlinkedOnly") ?? undefined);
  if (!filter.success) return NextResponse.json({ error: "Invalid request filter." }, { status: 400 });

  const [gate, requests, campaigns] = await Promise.all([
    resolveCreatorEditRequestGate(userId!, plan!, creditMetered),
    listCreatorEditRequests(userId!, { unlinkedOnly: filter.data === "true" }),
    listPostableCampaigns(userId!),
  ]);

  return NextResponse.json({ gate, requests, campaigns });
}

async function postHandler(req: NextRequest) {
  const { userId, plan, creditMetered, error } = await requireCreatorWithPlan();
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
          "Attach a reference video before sending this request to the editors.",
        reason: "NO_REFERENCE_VIDEO",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const storagePaths = parsed.data.storagePaths ?? [];
  const plannedPostIds = parsed.data.plannedPostIds;
  if (plannedPostIds && (plannedPostIds.length !== parsed.data.videoCount ||
      new Set(plannedPostIds).size !== plannedPostIds.length ||
      (parsed.data.scheduledPostId && parsed.data.scheduledPostId !== plannedPostIds[0]))) {
    return NextResponse.json({ error: "Choose one distinct planner post for each finished video." }, { status: 400 });
  }
  if (Boolean(plannedPostIds) !== Boolean(parsed.data.ingredientGroups) ||
      (plannedPostIds && (parsed.data.ingredientGroups!.length !== plannedPostIds.length ||
        new Set(parsed.data.ingredientGroups!.flat()).size !== storagePaths.length ||
        JSON.stringify(parsed.data.ingredientGroups!.flat().sort()) !== JSON.stringify([...storagePaths].sort())))) {
    return NextResponse.json({ error: "Assign every source file to exactly one finished video." }, { status: 400 });
  }

  // A receipt for an existing job is history, not a new paid submission.
  const replay = await findExactEditSubmissionReplay(userId!, parsed.data);
  if (replay) return NextResponse.json(replay.body, { status: replay.status });
  if (plannedPostIds) {
    const prior = await prisma.editRequest.findFirst({
      where: { creatorUserId: userId!, scheduledPostId: plannedPostIds[0],
        plannedPostIds: { not: Prisma.DbNull }, status: { not: "CANCELLED" } },
      select: { id: true },
    });
    if (prior) return NextResponse.json({
      error: "These planner videos already belong to a paid editing job. Open the existing job to retry or request changes.",
      reason: "REQUEST_IDENTITY_CONFLICT", editRequestId: prior.id,
    }, { status: 409 });
  }

  // ── (1) THE SHARED READINESS PREDICATE — the SAME function the page uses to
  // decide whether Submit is live. Two implementations of one rule cannot be
  // kept in agreement; one function can.
  //
  // Note what this is NOT: it is not the authority. It refuses obviously-doomed
  // requests BEFORE we spend HEAD calls on S3 and before `createEditRequest`
  // opens a transaction. `createEditRequest` re-checks the plan gate, re-checks
  // the reference video, and owns the atomic debit — and it is what actually
  // decides. A balance can change between this check and that one; when it
  // does, the debit refuses and NOTHING is written, because the charge and the
  // insert commit as one transaction.
  const gate = await resolveCreatorEditRequestGate(userId!, plan!, creditMetered);
  const readiness = evaluateEditRequestReadiness({
    planEligible: gate.planEligible,
    creditMetered: gate.creditMetered,
    balanceCredits: gate.balanceCredits,
    // Per video. Only the videos over the month's included edits are paid.
    requiredCredits: gate.requiredCredits,
    videoCount: parsed.data.videoCount,
    monthlyEditsRemaining: gate.monthlyEditsRemaining,
    editingPaused: gate.editingPaused,
    hasReferenceVideo: parsed.data.referenceVideoId.trim().length > 0,
    // The free trial's subsidised-edit budget, so a creator who has spent it is
    // refused HERE — before the HEAD calls, before the transaction — with the
    // right sentence, rather than being told to buy credits they already have.
    trialEditsRemaining: gate.trialEditsRemaining === null ? null : gate.trialEditsRemaining - parsed.data.videoCount + 1,
    ingredientCount: storagePaths.length,
    // The material/editor pairing (owner, 2026-08-08). This is the ONLY place
    // the browser-reachable half of it is enforced — see the ⚠️ in
    // `createEditRequest` step (2c) for why the domain layer holds only one
    // direction of it.
    autoEdit: parsed.data.autoEdit,
    // Byte totals are re-derived from S3 below; at this point we only know the
    // count, so pass 0 and let `verifyIngredientObjects` own the size verdict.
    ingredientBytes: 0,
  });

  if (!readiness.canSubmit) {
    const blocker = readiness.blockers[0]!;
    // ═══ THE SAME CLEANUP ON BOTH REFUSAL PATHS — editing-intake-06 ═══════
    //
    // The refusal raised INSIDE `createEditRequest` (the balance moved between
    // this pre-check and the transaction) discards the staged objects at the
    // bottom of this handler. This one — the SAME refusal, caught a few
    // milliseconds earlier — used to return without touching them, so whether
    // a creator's clips survived a "not enough credits" depended on which side
    // of a race they landed. That is the one thing a cleanup rule must not do:
    // differ by timing.
    //
    // Deleting is the direction the other path already takes and the direction
    // the contract states (refused ⇒ nothing written ⇒ staged bytes gone).
    // Ownership is proven the same way it is below: every path here is inside
    // this creator's own prefix or `discardIngredientObjects` drops it.
    //
    // ⚠️ Deliberately BEFORE the response is built, and awaited: a fire-and-
    // forget delete in a serverless handler is a delete that may never run.
    const recovered = await recoverOrDiscardSubmission(userId!, parsed.data, `submit refused at readiness (${blocker})`);
    if (recovered) return NextResponse.json(recovered.body, { status: recovered.status });
    const status =
      // TRIAL_EDIT_LIMIT is an ENTITLEMENT refusal, not a payment one, so it
      // shares PLAN_NOT_ELIGIBLE's 403 and NOT the 402 that drives the
      // buy-top-ups upsell — a trialing creator who has spent their 5
      // subsidised edits usually still has credits, and selling them more would
      // not unblock anything. Same status `createEditRequest` returns for it.
      blocker === "PLAN_NOT_ELIGIBLE" || blocker === "TRIAL_EDIT_LIMIT" || blocker === "EDITING_PAUSED"
        ? 403
        : blocker === "MONTHLY_EDIT_LIMIT"
          ? 402
          : 400;
    return NextResponse.json(
      {
        error: blockerMessage(blocker),
        reason: blocker,
        // The upsell half of a LITE refusal. Owner, 2026-09-04: *"Editing is
        // only included in the Pro and Max plans. If that's not reflected in
        // the gating, the interface, and the pricing cards and stuff, make
        // sure it's changed."* `planRefusalAction` (lib/plan/refusal-action.ts)
        // renders the "Choose a plan" button ONLY when the body says a plan
        // change fixes it — without this flag the client showed the sentence
        // and no way out.
        ...(blocker === "PLAN_NOT_ELIGIBLE" ? { upgradeRequired: true } : {}),
        ...(blocker === "MONTHLY_EDIT_LIMIT"
          ? {
              requiredCredits:
                gate.requiredCredits * paidEditUnits(parsed.data.videoCount, gate.monthlyEditsRemaining),
              balanceCredits: gate.balanceCredits,
              shortfallCredits: readiness.shortfallCredits,
            }
          : {}),
      },
      { status },
    );
  }

  // ── (2) RE-VERIFY WHAT S3 ACTUALLY HOLDS. Every recorded field is derived
  // from `HeadObject` and from the server-minted key — never from this payload.
  const verified = await verifyIngredientObjects(userId!, storagePaths);
  if (!verified.ok) {
    return NextResponse.json(
      { error: verified.message, reason: verified.reason },
      { status: verified.status },
    );
  }

  // The creator's org, snapshotted — brand editors read it; a brand-null (own
  // content) request is served by GLOBAL editors.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { brandId: true },
  });

  // ── (3) THE PLANNER LINK IS RE-PROVEN, NEVER TRUSTED. ───────────────────
  // `scheduledPostId` is client-supplied and it is not inert: it becomes an FK
  // that `addDeliveredEditToPlanner` later RETURNS AS THIS CREATOR'S OWN post
  // and that the composer reads back. An unproven id would let one creator
  // point their request at ANOTHER creator's planner row — the same
  // client-names-a-server-object class `isOwnedEditRequestAssetPath` closes on
  // the ingredient side.
  //
  // The `userId` term is the guard; a row belonging to someone else simply
  // does not match and the link is DROPPED rather than 400ing. Dropping is
  // deliberate: the ingredients and the 4-credit charge are the point of the
  // submission, and refusing the whole request over an advisory link would
  // turn a stale post id (deleted in another tab) into a failed paid action.
  // A request with a null link is exactly a /editing-flow request, which is a
  // fully supported shape.
  let linkedScheduledPostId: string | null = null;
  let linkedPlannedPostIds: string[] | null = null;
  if (plannedPostIds) {
    const owned = await prisma.scheduledPost.findMany({
      where: { id: { in: plannedPostIds }, userId: userId! },
      select: { id: true },
    });
    if (owned.length !== plannedPostIds.length) {
      return NextResponse.json({ error: "One or more planner posts are unavailable." }, { status: 400 });
    }
    linkedPlannedPostIds = plannedPostIds;
    linkedScheduledPostId = plannedPostIds[0];
  }
  const requestedPostId = parsed.data.scheduledPostId?.trim();
  if (requestedPostId && !linkedPlannedPostIds) {
    const owned = await prisma.scheduledPost.findFirst({
      where: { id: requestedPostId, userId: userId! },
      select: { id: true },
    });
    linkedScheduledPostId = owned?.id ?? null;
  }

  // At most ten HEADs run in parallel under the creator lock. The deadline
  // starts before waiting for that lock, well inside the transaction budget.
  const recheckSignal = AbortSignal.timeout(4_000);
  const result = await createEditRequest({
    creatorUserId: userId!,
    plan: plan!,
    referenceVideoId: parsed.data.referenceVideoId,
    referenceVideoType: parsed.data.referenceVideoType ?? null,
    referenceVideoSnapshot: (parsed.data.referenceVideoSnapshot as never) ?? null,
    brandId: user?.brandId ?? null,
    campaignId: parsed.data.campaignId ?? null,
    title: parsed.data.title ?? null,
    caption: parsed.data.caption ?? null,
    notes: parsed.data.notes || null,
    videoCount: parsed.data.videoCount,
    assets: verified.assets,
    revalidateAssets: async () => {
      try {
        recheckSignal.throwIfAborted();
        const heads = await Promise.all(verified.assets.map(asset => headObject(asset.storagePath, recheckSignal)));
        recheckSignal.throwIfAborted();
        return heads.every((head, index) => head?.contentLength === verified.assets[index].sizeBytes
          && head?.contentType === verified.assets[index].contentType);
      } catch { throw new Error("Could not confirm uploaded files. Retry the same editing request."); }
    },
    scheduledPostId: linkedScheduledPostId,
    plannedPostIds: linkedPlannedPostIds,
    ingredientGroups: parsed.data.ingredientGroups ?? null,
    autoEdit: parsed.data.autoEdit,
    clientKey: parsed.data.clientKey ?? null,
  });

  if (!result.ok) {
    // The request was refused, so its staged bytes now reference nothing. Drop
    // them here rather than leaving them for the TTL sweep — the creator is
    // going to re-upload, and paying to store both copies for 24h is a cost
    // with no upside. Ownership was already proven by `verifyIngredientObjects`.
    const recovered = await recoverOrDiscardSubmission(userId!, parsed.data, `submit refused (${result.reason})`);
    if (recovered) return NextResponse.json(recovered.body, { status: recovered.status });
    return NextResponse.json(
      {
        error: result.message,
        reason: result.reason,
        // Same upsell flag as the readiness refusal above (owner, 2026-09-04).
        ...(result.reason === "PLAN_NOT_ELIGIBLE" ? { upgradeRequired: true } : {}),
        // The buy-top-ups upsell needs these numbers.
        ...(result.requiredCredits !== undefined
          ? {
              requiredCredits: result.requiredCredits,
              balanceCredits: result.balanceCredits,
              shortfallCredits: result.shortfallCredits,
            }
          : {}),
      },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    editRequestId: result.editRequestId,
    creditsCharged: result.creditsCharged,
    duplicate: result.duplicate,
  });
}

/** Wait for a simultaneous submit to commit before treating its inputs as orphans. */
async function recoverOrDiscardSubmission(userId: string, input: z.infer<typeof bodySchema>, reason: string) {
  const signal = AbortSignal.timeout(4_000);
  return prisma.$transaction(async tx => {
    await acquireTrialSubsidyLock(tx, userId);
    const replay = await findExactEditSubmissionReplay(userId, input, tx);
    if (replay) return replay;
    if (input.storagePaths?.length) await discardIngredientObjects(input.storagePaths, reason, userId, tx, signal);
    return null;
  }, { timeout: 20_000 });
}

function blockerMessage(blocker: string): string {
  switch (blocker) {
    case "PLAN_NOT_ELIGIBLE":
      return "Editing comes with Pro and Max.";
    case "TRIAL_EDIT_LIMIT":
      return (
        `Your free trial includes ${TRIAL_FREE_EDITS} edited videos and you have used ` +
        `all ${TRIAL_FREE_EDITS}. Choose a plan to keep sending videos to the editors.`
      );
    case "MONTHLY_EDIT_LIMIT":
      return MONTHLY_EDIT_LIMIT_MESSAGE;
    case "EDITING_PAUSED":
      return MONTHLY_EDITING_PAUSED_MESSAGE;
    case "NO_REFERENCE_VIDEO":
      return "Attach a reference video before sending this request to the editors.";
    case "AUTO_EDIT_WITHOUT_MATERIAL":
      return "Add at least one clip, photo or sound effect: an editor needs material to cut from.";
    case "MATERIAL_WITHOUT_AUTO_EDIT":
      return "Turn on editing to send this material, or remove the files first.";
    case "TOO_MANY_INGREDIENTS":
      return `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`;
    default:
      return "This request can't be sent yet.";
  }
}

export const GET = routeHandler("editing/requests GET", getHandler);
export const POST = routeHandler("editing/requests POST", postHandler);
