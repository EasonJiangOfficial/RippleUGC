/**
 * Creator-account opt-in for brand-side humans (dual-account).
 *
 *   POST   /api/user/enable-creator  — flip the CALLER's `isCreatorEnabled` on,
 *                                      AND (first time only) grant a 7-day MAX
 *                                      trial so a brand-first / lapsed-trial user
 *                                      starts their creator account on MAX.
 *   DELETE /api/user/enable-creator  — flip it back off (re-locks the creator
 *                                      surfaces; NEVER deletes any creator data,
 *                                      NEVER touches plan/trial fields).
 *
 * Security model — the whole point of this endpoint:
 *   - Auth REQUIRED (`requireSession` → 401 otherwise); prisma is never touched
 *     without a session.
 *   - The row written is ALWAYS the caller's own (`where: { id: userId }` from
 *     the SESSION). Any `userId`/`id` in the request body is IGNORED — a caller
 *     can only ever toggle THEIR OWN flag, never someone else's.
 *   - Idempotent: writing the same boolean twice is a harmless no-op, and the
 *     trial grant is ONE-SHOT (guarded on `creatorTrialGrantedAt IS NULL`) — a
 *     POST→DELETE→POST toggle cycle can never re-grant the trial.
 *   - Seeds NOTHING else: `marketplaceSlug` and the rest of the creator profile
 *     stay null until the normal creator flow fills them in.
 *
 * MAX-TRIAL GRANT (owner directive #77): the grant decision lives in the pure
 * `decideCreatorTrialGrant` helper (lib/plan/creator-trial-grant.ts) so the
 * not-yet-built #60 creator-signup-with-existing-email bridge can reuse it. On
 * a grant we write ONLY `trialEndsAt` (+ the one-shot marker) — never `plan` or
 * `trialDecisionMade` — so effectivePlan resolves to MAX for the trial window
 * and then cleanly reverts. The write is a WHERE-guarded `updateMany` so two
 * concurrent enables can never double-grant.
 *
 * The client should call `useSession().update()` right after a 200 so the JWT
 * `update` trigger (lib/auth.ts) re-reads the flag immediately, rather than
 * waiting for the ~5-min periodic role re-check.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import { decideCreatorTrialGrant } from "@/lib/plan/creator-trial-grant";

/** Enable a creator account for the signed-in user (+ first-time MAX trial). */
export async function POST(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;
  const id = userId as string;

  try {
    // Read the fields the grant decision needs (effective-plan inputs + the
    // one-shot marker). Session-derived id ONLY — a body id is never trusted.
    const user = await prisma.user.findUnique({
      where: { id },
      select: { ...EFFECTIVE_PLAN_SELECT, creatorTrialGrantedAt: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const now = new Date();
    const decision = decideCreatorTrialGrant(user, now);

    if (decision.grant) {
      // ONE-SHOT + concurrency-safe (optimistic lock, mirroring
      // syncPlanFromStripe — lib/plan.ts:389): the `creatorTrialGrantedAt: null`
      // guard means only the FIRST of two racing enables grants. We ALSO pin the
      // READ SNAPSHOT's `plan` + `stripeSubscriptionId` in the WHERE so that a
      // Stripe webhook which upgraded the row between our read and this write
      // (e.g. FREE→PRO, or a lapsed-MAX row gaining a real sub) makes the grant
      // match 0 rows → the count===0 fallback does a plain enable instead of
      // stamping a now-stale trial over fresher paid state. We guard on the
      // VALUES WE READ (never a hardcoded plan — the gap case reads plan="MAX").
      // Write ONLY trialEndsAt + the marker — NEVER plan / trialDecisionMade.
      const { count } = await prisma.user.updateMany({
        where: {
          id,
          creatorTrialGrantedAt: null,
          plan: user.plan,
          stripeSubscriptionId: user.stripeSubscriptionId,
        },
        data: {
          isCreatorEnabled: true,
          trialEndsAt: decision.trialEndsAt,
          creatorTrialGrantedAt: now,
        },
      });
      if (count > 0) {
        return NextResponse.json({
          success: true,
          isCreatorEnabled: true,
          trialGranted: true,
          trialEndsAt: decision.trialEndsAt.toISOString(),
        });
      }
      // A concurrent enable already granted — just ensure the flag is on.
      await prisma.user.update({
        where: { id },
        data: { isCreatorEnabled: true },
      });
      return NextResponse.json({
        success: true,
        isCreatorEnabled: true,
        trialGranted: false,
      });
    }

    // No grant (already MAX-or-better, paying PRO, or already granted once) —
    // just flip the flag on, exactly like before this directive.
    await prisma.user.update({
      where: { id },
      data: { isCreatorEnabled: true },
    });
    return NextResponse.json({
      success: true,
      isCreatorEnabled: true,
      trialGranted: false,
    });
  } catch (err) {
    console.error("[enable-creator] failed to enable creator account:", err);
    return NextResponse.json(
      { error: "Failed to update creator account status" },
      { status: 500 },
    );
  }
}

/**
 * Disable the creator account for the signed-in user. Re-locks the creator
 * surfaces (the middleware wall + editor/VA confinement re-apply once the JWT
 * refreshes) but leaves every creator-owned row (ConnectedAccount, Video,
 * ScheduledPost, BrandMembership, …) exactly as it was — turning the surface
 * back off must never be data-destructive. It also NEVER touches plan/trial
 * fields (including `creatorTrialGrantedAt`), so the one-shot marker survives a
 * disable and a later re-enable can never re-grant the trial.
 */
export async function DELETE(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    await prisma.user.update({
      // Session-derived id ONLY — a body-supplied id is never trusted here.
      where: { id: userId as string },
      data: { isCreatorEnabled: false },
    });
  } catch (err) {
    console.error("[enable-creator] failed to persist isCreatorEnabled:", err);
    return NextResponse.json(
      { error: "Failed to update creator account status" },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, isCreatorEnabled: false });
}
