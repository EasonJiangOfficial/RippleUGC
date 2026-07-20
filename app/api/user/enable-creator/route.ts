/**
 * Creator-account opt-in for brand-side humans (dual-account).
 *
 *   POST   /api/user/enable-creator  — flip the CALLER's `isCreatorEnabled` on,
 *                                      role-gated to MANAGERS / OWNERS, and place
 *                                      qualifying rows on the PERMANENT MAX plan.
 *   DELETE /api/user/enable-creator  — flip it back off (re-locks the creator
 *                                      surfaces; NEVER deletes any creator data,
 *                                      NEVER touches plan/trial fields).
 *
 * Security model — the whole point of this endpoint:
 *   - Auth REQUIRED (`requireSession` → 401 otherwise); prisma is never touched
 *     without a session.
 *   - ROLE-GATED (owner directive): only the org OWNER (User.role "BRAND", both
 *     brand and community orgs) or a MANAGER/OWNER team seat may enable. EDITOR /
 *     HEAD_EDITOR / VA / any unknown role are rejected with 403 — FAIL CLOSED.
 *     This IN-ROUTE gate is the AUTHORITY: middleware.ts deliberately exempts
 *     this endpoint from the editor/VA confinement wall (dual-account bootstrap),
 *     and the membership predicates only test existence, so nothing else stops a
 *     confined seat from reaching here.
 *   - The row written is ALWAYS the caller's own (`where: { id: userId }` from
 *     the SESSION). Any `userId`/`id` in the request body is IGNORED — a caller
 *     can only ever toggle THEIR OWN flag, never someone else's.
 *   - Seeds NOTHING else: `marketplaceSlug` and the rest of the creator profile
 *     stay null until the normal creator flow fills them in.
 *
 * PERMANENT MAX PLACEMENT (owner directive): a staff/owner who creates a creator
 * account should start on the MAX plan FOREVER, not a lapsing 7-day trial. On a
 * qualifying enable with no deliberate billing anchor we write plan="MAX",
 * stripeSubscriptionId=DUAL_ACCOUNT_SUBSCRIPTION_ID (the non-Stripe sentinel,
 * handled everywhere like admin-override) and trialDecisionMade=true, so
 * effectivePlan resolves to MAX and NEVER demotes at trial-end. A REAL Stripe
 * payer keeps their billing untouched; an already operator-provisioned row
 * (a sentinel sub, or ULTRA/ADMIN) is left as-is so a grant is never clobbered
 * or downgraded (see decideCreatorPlacement). The write is a WHERE-guarded
 * optimistic-lock `updateMany` so a concurrent Stripe webhook that installs a
 * real subscription between our read and this write can never be overwritten;
 * a CAS miss re-reads and re-decides so no path ever enables without landing on
 * the correct plan outcome.
 *
 * The client should call `useSession().update()` right after a 200 so the JWT
 * `update` trigger (lib/auth.ts) re-reads the flag immediately, rather than
 * waiting for the ~5-min periodic role re-check.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { DUAL_ACCOUNT_SUBSCRIPTION_ID, EFFECTIVE_PLAN_SELECT } from "@/lib/plan";
import {
  canCreateCreatorAccount,
  CREATOR_ROLE_DENIED_MESSAGE,
  decideCreatorPlacement,
  type CreatorPlacementSnapshot,
} from "@/lib/creator/creator-account-gate";

/** Server-supplied note shown when a real Stripe payer's billing is left alone. */
const BILLING_UNTOUCHED_MESSAGE =
  "Creator account enabled. Your existing paid plan is unchanged.";

/**
 * Ensure only the flag is on (no plan write) and answer with the placement's
 * outcome. Used by the billing-untouched / already-provisioned decisions AND by
 * the CAS-miss fallback once the row is already anchored by a concurrent writer.
 */
async function enableFlagOnly(
  id: string,
  maxGranted: boolean,
  message?: string,
): Promise<NextResponse> {
  await prisma.user.update({
    where: { id },
    data: { isCreatorEnabled: true },
  });
  return NextResponse.json({
    success: true,
    isCreatorEnabled: true,
    maxGranted,
    ...(message ? { message } : {}),
  });
}

/**
 * Resolve an ALLOWED enable to the correct plan outcome from `snapshot`, with a
 * bounded optimistic-lock retry (re-read + re-decide on a CAS miss) so no path
 * enables the facet without landing on the right plan.
 */
async function placeCreatorAccount(
  id: string,
  snapshot: CreatorPlacementSnapshot,
): Promise<NextResponse> {
  // At most two attempts: the initial guarded write, then one re-read after a
  // concurrent writer moved the row. A second miss means another writer already
  // anchored the row — we finish with a plain flag flip (the outcome is correct
  // by then: a real payer, or an already-placed MAX).
  let current = snapshot;
  for (let attempt = 0; attempt < 2; attempt++) {
    const decision = decideCreatorPlacement(current);

    if (decision.kind === "billing-untouched") {
      // Real Stripe payer — enable the facet, never touch plan/billing.
      return enableFlagOnly(id, false, BILLING_UNTOUCHED_MESSAGE);
    }
    if (decision.kind === "already-provisioned") {
      // Operator tier / non-Stripe sentinel already at MAX-or-better — just the
      // flag; report maxGranted=true so callers show "on the Max plan" copy.
      return enableFlagOnly(id, true);
    }

    // place-max: write the PERMANENT MAX grant, guarded on the READ SNAPSHOT's
    // plan + stripeSubscriptionId so a Stripe webhook that upgraded the row (e.g.
    // FREE→PRO with a real sub_) between our read and this write matches 0 rows
    // and we re-decide instead of clobbering fresher paid state. We write the
    // sentinel + trialDecisionMade so effectivePlan is DURABLY MAX (never demotes
    // to FREE at trial-end).
    const { count } = await prisma.user.updateMany({
      where: {
        id,
        plan: current.plan,
        stripeSubscriptionId: current.stripeSubscriptionId,
      },
      data: {
        isCreatorEnabled: true,
        plan: "MAX",
        stripeSubscriptionId: DUAL_ACCOUNT_SUBSCRIPTION_ID,
        trialDecisionMade: true,
      },
    });
    if (count > 0) {
      return NextResponse.json({
        success: true,
        isCreatorEnabled: true,
        maxGranted: true,
      });
    }

    // CAS miss — the row moved under us. Re-read and re-decide on the FRESH
    // state (a concurrent dual-account enable that already placed MAX, or a
    // Stripe webhook that installed a real subscription).
    const fresh = await prisma.user.findUnique({
      where: { id },
      select: EFFECTIVE_PLAN_SELECT,
    });
    if (!fresh) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    current = fresh as CreatorPlacementSnapshot;
  }

  // Two CAS misses: another writer anchored the row. Whatever it is now (a real
  // payer, or an already-placed MAX via the sentinel), the correct action is to
  // ensure our flag is on without rewriting billing. Report the placement from
  // the last-read state so the message matches reality.
  const finalDecision = decideCreatorPlacement(current);
  return finalDecision.kind === "billing-untouched"
    ? enableFlagOnly(id, false, BILLING_UNTOUCHED_MESSAGE)
    : enableFlagOnly(id, true);
}

/** Enable a creator account for the signed-in user (role-gated + MAX placement). */
export async function POST(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;
  const id = userId as string;

  try {
    // Read the caller's own row (effective-plan inputs + role) and their team
    // memberships. Session-derived id ONLY — a body id is never trusted.
    const user = await prisma.user.findUnique({
      where: { id },
      select: { ...EFFECTIVE_PLAN_SELECT, role: true },
    });
    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const memberships = await prisma.brandTeamMember.findMany({
      where: { userId: id },
      select: { role: true },
    });

    // ROLE GATE (authority, fail closed): org owner OR a MANAGER/OWNER seat.
    if (!canCreateCreatorAccount(user.role, memberships)) {
      return NextResponse.json(
        { error: CREATOR_ROLE_DENIED_MESSAGE },
        { status: 403 },
      );
    }

    return await placeCreatorAccount(id, user as CreatorPlacementSnapshot);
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
 * fields, so a permanent-MAX placement (or any billing state) survives a
 * disable and a later re-enable.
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
