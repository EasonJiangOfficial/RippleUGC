/**
 * The CREATOR-facing editing-marketplace API (owner spec Q12.5).
 *
 *   GET  /api/editing/requests — the creator's own requests.
 *   POST /api/editing/requests — submit one request: charge 4 credits + create it.
 *
 * ⚠️ THIS IS THE API ONLY. The standalone creator PAGE that drives it is owned by
 * a later unit; `components/posts/PlannerSlideout.tsx` is deliberately untouched
 * (Q12.5: the request flow "should not be a part of the post planner").
 *
 * ═══ THE PLAN IS RESOLVED HERE, NOT IN THE DOMAIN LAYER ════════════════════
 * `lib/editor/requests.ts` must stay worker-importable (the Q14 sweep runs on
 * Railway), so it cannot import `lib/plan.ts` — that pulls next-auth. This route
 * therefore resolves `effectivePlan(user)` and passes it down.
 *
 * ⚠️ IT MUST BE THE **EFFECTIVE** PLAN, NEVER `user.plan`. 135 of 139 production
 * MAX users are trial-created, and a lapsed trial still STORES `MAX` while
 * `effectivePlan` collapses it to `FREE`. Passing the raw column would hand the
 * marketplace — and a 4-credit charge — to expired trials.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import {
  EFFECTIVE_PLAN_SELECT,
  effectivePlan,
  type EffectivePlanUser,
} from "@/lib/plan";
import { createEditRequest } from "@/lib/editor/requests";
import { getCreatorRequests } from "@/lib/editor/request-queue";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

/**
 * Ingredient caps. ⚠️ PROPOSED — spec Q11's "size, count, allowed types" question
 * is still open, and no per-user storage quota exists anywhere in the repo. These
 * mirror lib/org/resources.ts's caps (the post-fix, good pattern) and are flagged
 * in the unit report. AUDIO is new: no existing allowlist covers sound effects.
 */
export const MAX_INGREDIENTS_PER_REQUEST = 30;

const assetSchema = z.object({
  kind: z.enum(["IMAGE", "VIDEO", "AUDIO"]),
  /**
   * MUST live under `edit-requests/<this creator's own userId>/...`. Enforced in
   * the domain layer by `isOwnedEditRequestAssetPath`, which is where it belongs:
   * a route-only check would be bypassed by any other caller. Without it a client
   * could name ANOTHER user's storage object and have it handed to an editor.
   *
   * ⚠️ `contentType` and `sizeBytes` are CLIENT CLAIMS and are NOT re-verified
   * against the stored object — the `headObject` re-verify + MIME allowlist + size
   * cap + delete-on-failure pattern needs a presign route that does not exist yet
   * (owned by the ingredient-upload unit). Do not use these values for billing,
   * quota, or transcoding decisions. See the unit report.
   */
  storagePath: z.string().min(1).max(1024),
  filename: z.string().min(1).max(512),
  contentType: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
});

const bodySchema = z.object({
  /** REQUIRED (Q12.3). Also enforced in the domain layer AND by a NOT NULL column
   *  plus a non-blank CHECK, so three layers must all be bypassed to persist a
   *  reference-video-less request. */
  referenceVideoId: z.string().min(1).max(255),
  referenceVideoType: z.enum(["TREND_VIDEO", "PUBLIC_CREATOR_VIDEO"]).nullish(),
  referenceVideoSnapshot: z.unknown().nullish(),
  campaignId: z.string().max(255).nullish(),
  title: z.string().max(300).nullish(),
  caption: z.string().max(5000).nullish(),
  notes: z.string().max(5000).nullish(),
  assets: z.array(assetSchema).max(MAX_INGREDIENTS_PER_REQUEST).optional(),
});

async function getHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;
  const requests = await getCreatorRequests(userId!);
  return NextResponse.json({ requests });
}

async function postHandler(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // A missing reference video lands here first; the message names the real
    // precondition rather than dumping a zod tree.
    return NextResponse.json(
      {
        error:
          "Attach a reference video before sending this request to the editors.",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    // Includes the subscription + trial-decision fields, so a lapsed trial
    // cannot keep MAX. Never select `plan` alone.
    select: { ...EFFECTIVE_PLAN_SELECT, brandId: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const result = await createEditRequest({
    creatorUserId: userId!,
    plan: effectivePlan(user as EffectivePlanUser),
    referenceVideoId: parsed.data.referenceVideoId,
    referenceVideoType: parsed.data.referenceVideoType ?? null,
    referenceVideoSnapshot:
      (parsed.data.referenceVideoSnapshot as never) ?? null,
    // The creator's org, snapshotted — brand editors read it; a brand-null (own
    // content) request is served by GLOBAL editors.
    brandId: (user as { brandId: string | null }).brandId ?? null,
    campaignId: parsed.data.campaignId ?? null,
    title: parsed.data.title ?? null,
    caption: parsed.data.caption ?? null,
    notes: parsed.data.notes ?? null,
    assets: parsed.data.assets,
  });

  if (!result.ok) {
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

export const GET = withJsonErrorBoundary("editing/requests GET", getHandler);
export const POST = withJsonErrorBoundary("editing/requests POST", postHandler);
