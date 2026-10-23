import { COMMUNITY_FUNDED_BRAND_ID } from "@/lib/plan-expiry";
/**
 * GET /api/user/plan — returns current user's plan status and trial usage.
 * Also syncs plan from Stripe if the DB is out of date (e.g. missed webhook).
 *
 * Impersonation ("View as"): when a community/brand leader is doing a read-only
 * "View as" of a creator, this endpoint returns FULL (Max-level) view access so
 * every Pro/Max-gated creator page renders for the leader exactly as it would
 * for the creator. This is the single choke point the client plan gates
 * (Research Desk, Sidebar nav) read from, so unlocking it here unlocks them all.
 * It is a view-only grant — the middleware non-GET block keeps impersonation
 * read-only, and the leader is already a paying owner. We do NOT sync Stripe or
 * read the creator's real plan in this path.
 */
import { NextRequest, NextResponse } from "next/server";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { resolveActingUserId } from "@/lib/community";
import { v2LoyaltyOffer } from "@/lib/billing/v2-loyalty";
import { downgradeExpiredUnpaidMax } from "@/lib/plan/unpaid-trial-downgrade";
import {
  getPlanStatus,
  impersonationViewPlanStatus,
  syncPlanFromStripe,
  type SyncPlanResult,
} from "@/lib/plan";

/**
 * ═══ THE CLOCK ON THE STRIPE SYNC ═════════════════════════════════════════
 *
 * This endpoint is what the creator UI reads to decide what is unlocked, and it
 * awaits a THIRD-PARTY network call before it can answer. `lib/stripe.ts` now
 * bounds that call at ~40 s worst case (20 s × 1 retry), which is right for a
 * webhook or a checkout — and far too long for a read a page is blocked on.
 *
 * So the sync gets its own, much shorter budget. Losing the race is NOT an
 * error: `syncPlanFromStripe` exists to heal a missed webhook, the DB already
 * holds the best-known plan, and the failure path below (alert
 * PLAN_SYNC_FAILED, return the DB plan) is exactly what should happen. The
 * timed-out sync is left running — if it finishes it still writes its heal, and
 * the NEXT read sees it.
 */
const PLAN_SYNC_BUDGET_MS = 6_000;

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Read-only "View as": grant full view access so every gated creator page
  // renders. Resolved BEFORE the Stripe sync so an impersonation view never
  // touches the leader's billing. `resolveActingUserId` validates the signed
  // httpOnly cookie + live audit row, so this only fires for a genuine session.
  const acting = await resolveActingUserId(userId!);
  if (acting.error) return acting.error;
  if (acting.impersonating) {
    return NextResponse.json(impersonationViewPlanStatus());
  }

  // Attempt to sync from Stripe if DB plan looks stale. A sync failure (e.g.
  // Stripe API outage) must NOT hard-fail the request — we still return the
  // best-known DB plan below — but we DO record an alert so the desync is
  // visible to operators instead of being silently swallowed.
  //
  // ⛳ TIMEBOXED. `Promise.race` against {@link PLAN_SYNC_BUDGET_MS}, and the
  // sync's own rejection is caught on the promise ITSELF (not on the race) so a
  // sync that loses the race and fails afterwards can never surface as an
  // unhandled rejection — the teardown-error class that exits a green suite 1.
  let syncBudgetTimer: ReturnType<typeof setTimeout> | undefined;
  const sync = await Promise.race<SyncPlanResult>([
    syncPlanFromStripe(userId!).catch((err: unknown) => ({
      success: false as const,
      error: err instanceof Error ? err.message : String(err),
    })),
    new Promise<SyncPlanResult>((resolve) => {
      syncBudgetTimer = setTimeout(
        () =>
          resolve({
            success: false,
            error: `syncPlanFromStripe exceeded its ${PLAN_SYNC_BUDGET_MS}ms budget`,
          }),
        PLAN_SYNC_BUDGET_MS,
      );
    }),
  ]);
  clearTimeout(syncBudgetTimer);
  if (!sync.success) {
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.INTERNAL_PLAN_SYNC,
      code: ALERT_CODES.PLAN_SYNC_FAILED,
      message: `syncPlanFromStripe failed for user ${userId}: ${sync.error}`,
      context: { userId },
    });
  }

  // The entitlement gate already treats an expired unpaid MAX trial as FREE.
  // Save that state at the same boundary, after Stripe had a chance to heal a
  // missed paid webhook. The conditional write rechecks the subscription and
  // trial clock, so a concurrent payment or retry cannot be overwritten.
  await downgradeExpiredUnpaidMax(
    userId!,
    new Date(),
    sync.success ? (sync.verifiedUnpaidCustomerId ?? null) : null,
  );

  const status = await getPlanStatus(userId!);
  if (!status) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // ═══ PRE-V2 LOYALTY — 30% OFF THE FIRST MONTH, DECIDED HERE ═══════════════
  // ⛔ THE SERVER DECIDES; /pricing/decide ONLY DISPLAYS. There is no request
  // field a client can set to become eligible — this reads three User columns
  // and the coupon env var, and the two purchase routes re-run the SAME
  // `v2LoyaltyOffer` before attaching anything to Stripe. A forged flag buys
  // nothing.
  //
  // ⚠️ NULL WHENEVER THE OFFER CANNOT BE HONOURED — not eligible, already
  // claimed, or `STRIPE_V2_LOYALTY_COUPON_ID` unset. The screen must never
  // advertise a discount that would not be applied at checkout, so display and
  // purchase read one function.
  //
  // Resolved on the MONTHLY interval because that is the only one that carries
  // it (a `duration: "once"` coupon on a yearly item discounts a whole year).
  // The client hides the block while the toggle is on Yearly.
  const loyaltyUser = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      creatorMemberships: { where: { brandId: COMMUNITY_FUNDED_BRAND_ID }, select: { brandId: true } },
      migratedFromV1At: true,
      createdAt: true,
      v2LoyaltyClaimedAt: true,
      // ═══ THE EARNINGS TYPEFORM'S TWO FACTS ═══════════════════════════════
      // Selected HERE, on the read `/pricing/decide` already blocks its whole
      // render on, so the gate costs no second round trip and cannot flash the
      // form at somebody who has already answered.
      earningsAnsweredAt: true,
    },
  });
  const v2LoyaltyPercentOff = loyaltyUser
    ? (v2LoyaltyOffer(loyaltyUser, "monthly")?.percentOff ?? null)
    : null;

  /**
   * ═══ WHO IS ASKING, AND HAVE THEY EVER FINISHED THE TYPEFORM ════════════
   *
   * `userScope` is the caller's OWN id, returned to the caller's own session.
   * `/pricing/decide` uses it to scope the answers localStorage key
   * (`ripple.earnings.answers:<id>`), which is what stops creator B on a
   * shared browser from being shown creator A's earnings projection.
   *
   * ⚠️ IT IS DELIBERATELY THE REAL USER ID AND NOT THE IMPERSONATED ONE. This
   * line is unreachable during a "View as" — impersonation returns above, at
   * `impersonationViewPlanStatus()` — so a leader viewing a creator gets no
   * scope token and `readAnswers(undefined)` falls back to the anonymous key,
   * i.e. a View-as session can neither read nor write the creator's answers.
   *
   * `earningsAnsweredAt` is the DURABLE fact that a person completed the form.
   * ⛔ IT DOES NOT GRANT A SKIP — see the gate in app/pricing/decide/page.tsx.
   * A date without the answers beside it would put GENERIC ceilings under a
   * line reading "the numbers you gave us", which is the lie the whole feature
   * exists to prevent.
   */
  const earningsAnsweredAt =
    loyaltyUser?.earningsAnsweredAt?.toISOString() ?? null;

  // Drive STATUS — OPT-IN via ?drive=1. driveLinked = ANY watch folder with
  // live tokens. Impersonation views return the plain status above.
  //
  // ⚠️ CORRECTED 2026-08-08. This said "Drive-GATE signals for the planner …
  // (only app/posts/create asks)". Both halves were wrong and the first was
  // misleading enough to matter: there is NO planner Drive gate anywhere in
  // this codebase — nothing waits on `driveLinked` to unlock anything. And the
  // sole caller is the signup wizard's tour panel
  // (components/onboarding/StepTour.tsx), not app/posts/create, which reads
  // Drive state from DriveAutoPostSettings' own fetches instead.
  //
  // The payload is unchanged; only the description of it is.
  if (req.nextUrl.searchParams.get("drive") === "1") {
    const [me, linkedCount] = await Promise.all([
      prisma.user.findUnique({
        where: { id: userId! },
        select: { createdAt: true },
      }),
      prisma.driveWatchFolder.count({
        where: { userId: userId!, driveTokenExpiry: { not: null } },
      }),
    ]);
    return NextResponse.json({
      ...status,
      v2LoyaltyPercentOff,
      userScope: userId!,
      earningsAnsweredAt,
      createdAt: me?.createdAt?.toISOString() ?? null,
      driveLinked: linkedCount > 0,
    });
  }

  // ⚠️ BOTH EXITS CARRY THE SAME FIELDS. `?drive=1` is the signup wizard's
  // variant of this payload, not a different payload; a field added to one and
  // not the other is how two callers start disagreeing about the same user.
  return NextResponse.json({
    ...status,
    v2LoyaltyPercentOff,
    userScope: userId!,
    earningsAnsweredAt,
  });
}

/**
 * POST /api/user/plan — stamp `User.earningsAnsweredAt`, and nothing else.
 *
 * ═══ WHAT THIS IS FOR ═════════════════════════════════════════════════════
 * "Has this creator ever filled out the earnings typeform?" used to be decided
 * entirely by one unscoped `localStorage` key — a fact about a BROWSER. This
 * makes it a fact about a PERSON, so it survives cleared site data and a new
 * device, and so a browser can never assert it on somebody else's behalf.
 *
 * ⛔ IT CARRIES NO BODY AND ACCEPTS NO VALUE. The server stamps `now()`. There
 * is no field a client could send to backdate the completion, and no field to
 * stamp another user — the id comes from the session.
 *
 * ⛔ IT STORES NO ANSWERS. `videosPerDay`, `basePayPerVideo`, `minutesPerLeg`
 * and `needs` stay in `localStorage` (owner ruling, 2026-09-03). Only the
 * timestamp crosses the wire.
 *
 * ⛳ SET-ONCE, VIA THE WHERE CLAUSE, AND THAT IS THE CONCURRENCY ANSWER. The
 * `earningsAnsweredAt: null` predicate makes this a compare-and-set: two tabs
 * finishing the form at the same moment produce ONE write and one no-op
 * (`count: 0`), not two timestamps racing to be last. It also means a re-run of
 * the form — the 90-day re-consent — never moves the original date, which is
 * the fact being recorded: when they FIRST finished it.
 *
 * ⛳ NEVER ON SKIP. The X on the flow is an exit, and a creator who exited has
 * answered nothing. `/pricing/decide` calls this from `onComplete` only.
 *
 * Idempotent, so the client fires it and forgets it: a failed stamp costs one
 * re-ask later, never a wrong screen now.
 */
export async function POST() {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Belt as well as braces. `middleware.ts` already rejects every non-GET
  // /api/ request while an `rc_impersonate` cookie is live, but a WRITE route
  // must not be the one that finds out middleware changed: a leader "viewing
  // as" a creator may not stamp that creator's record.
  const acting = await resolveActingUserId(userId!);
  if (acting.error) return acting.error;
  if (acting.impersonating) {
    return NextResponse.json(
      { error: "Read-only while viewing as another account" },
      { status: 403 },
    );
  }

  const { count } = await prisma.user.updateMany({
    where: { id: userId!, earningsAnsweredAt: null },
    data: { earningsAnsweredAt: new Date() },
  });
  // `stamped: false` means "already had one", which is a success, not a
  // conflict — the caller only ever needs to know the fact is now recorded.
  return NextResponse.json({ ok: true, stamped: count > 0 });
}
