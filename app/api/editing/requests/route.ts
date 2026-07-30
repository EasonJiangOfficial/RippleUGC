/**
 * The CREATOR-facing editing-marketplace API (owner spec Q12.5).
 *
 *   GET  /api/editing/requests — the gate, the creator's own requests, and the
 *                                postable campaigns, in ONE response.
 *   POST /api/editing/requests — submit one request: charge 4 credits + create it.
 *
 * The page that drives this is `app/editing/page.tsx` — a SEPARATE page, not the
 * planner (Q12.5: the request flow "should not be a part of the post planner").
 * `components/posts/PlannerSlideout.tsx` is deliberately untouched.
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
import { prisma } from "@/lib/prisma";
import { withJsonErrorBoundary, parseJsonBody } from "@/lib/api/json-boundary";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";
import { createEditRequest } from "@/lib/editor/requests";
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
  evaluateEditRequestReadiness,
} from "@/lib/editor/ingredients";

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
  title: z.string().max(300).nullish(),
  caption: z.string().max(5000).nullish(),
  notes: z.string().max(5000).nullish(),
  /**
   * SERVER-MINTED KEYS ONLY — the client sends nothing else about a file.
   * Every one must have come from `POST /api/editing/requests/upload-url`,
   * which is the only thing that mints a key under this creator's prefix.
   */
  storagePaths: z
    .array(z.string().trim().min(1).max(1024))
    .max(MAX_INGREDIENTS_PER_REQUEST)
    .optional(),
});

async function getHandler() {
  const { userId, plan, error } = await requireCreatorWithPlan();
  if (error) return error;

  const [gate, requests, campaigns] = await Promise.all([
    resolveCreatorEditRequestGate(userId!, plan!),
    listCreatorEditRequests(userId!),
    listPostableCampaigns(userId!),
  ]);

  return NextResponse.json({ gate, requests, campaigns });
}

async function postHandler(req: NextRequest) {
  const { userId, plan, error } = await requireCreatorWithPlan();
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
  const gate = await resolveCreatorEditRequestGate(userId!, plan!);
  const readiness = evaluateEditRequestReadiness({
    planEligible: gate.planEligible,
    creditMetered: gate.creditMetered,
    balanceCredits: gate.balanceCredits,
    requiredCredits: gate.requiredCredits,
    hasReferenceVideo: parsed.data.referenceVideoId.trim().length > 0,
    ingredientCount: storagePaths.length,
    // Byte totals are re-derived from S3 below; at this point we only know the
    // count, so pass 0 and let `verifyIngredientObjects` own the size verdict.
    ingredientBytes: 0,
  });

  if (!readiness.canSubmit) {
    const blocker = readiness.blockers[0]!;
    const status =
      blocker === "PLAN_NOT_ELIGIBLE"
        ? 403
        : blocker === "INSUFFICIENT_CREDITS"
          ? 402
          : 400;
    return NextResponse.json(
      {
        error: blockerMessage(blocker),
        reason: blocker,
        ...(blocker === "INSUFFICIENT_CREDITS"
          ? {
              requiredCredits: gate.requiredCredits,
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
    notes: parsed.data.notes ?? null,
    assets: verified.assets,
  });

  if (!result.ok) {
    // The request was refused, so its staged bytes now reference nothing. Drop
    // them here rather than leaving them for the TTL sweep — the creator is
    // going to re-upload, and paying to store both copies for 24h is a cost
    // with no upside. Ownership was already proven by `verifyIngredientObjects`.
    if (storagePaths.length > 0) {
      await discardIngredientObjects(
        storagePaths,
        `submit refused (${result.reason})`,
        userId!,
      );
    }
    return NextResponse.json(
      {
        error: result.message,
        reason: result.reason,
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
  });
}

function blockerMessage(blocker: string): string {
  switch (blocker) {
    case "PLAN_NOT_ELIGIBLE":
      return "Editing requests are available on the Pro and Max plans.";
    case "INSUFFICIENT_CREDITS":
      return "You don't have enough credits to send this request.";
    case "NO_REFERENCE_VIDEO":
      return "Attach a reference video before sending this request to the editors.";
    case "TOO_MANY_INGREDIENTS":
      return `A request can hold at most ${MAX_INGREDIENTS_PER_REQUEST} ingredients.`;
    default:
      return "This request can't be sent yet.";
  }
}

export const GET = withJsonErrorBoundary("editing/requests GET", getHandler);
export const POST = withJsonErrorBoundary("editing/requests POST", postHandler);
