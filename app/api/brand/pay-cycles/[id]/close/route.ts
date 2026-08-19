import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import {
  closePayCycle,
  PayCycleCloseError,
  PayCycleCutoverError,
  type CloseExpectation,
  type PayoutRoute,
} from "@/lib/pay-cycle-service";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

const PAYOUT_ROUTES: readonly PayoutRoute[] = [
  "CONNECT",
  "WISE_BATCH",
  "LEGACY_MANUAL",
  // Per-creator rails: both lanes active in one close (split-lane cycle).
  "MIXED",
];

/**
 * Codex G14: parse the close-confirm modal's echo — the route + total debit it last
 * previewed. Missing/garbage fields resolve to `undefined`; the service then enforces
 * PREVIEW_REQUIRED on an auto-debit route rather than trusting a bare close.
 */
function parseExpectation(body: unknown): CloseExpectation {
  if (!body || typeof body !== "object") return {};
  const b = body as Record<string, unknown>;
  const expectedRoute =
    typeof b.expectedRoute === "string" &&
    (PAYOUT_ROUTES as readonly string[]).includes(b.expectedRoute)
      ? (b.expectedRoute as PayoutRoute)
      : undefined;
  const expectedTotalDebitCents =
    typeof b.expectedTotalDebitCents === "number" &&
    Number.isFinite(b.expectedTotalDebitCents)
      ? b.expectedTotalDebitCents
      : undefined;
  // K-3 (F-I2): the WISE-eligible SET digest the modal previewed. A non-string/missing value
  // resolves to undefined → the service enforces PREVIEW_REQUIRED on a money-moving Wise close.
  const expectedWiseSetDigest =
    typeof b.expectedWiseSetDigest === "string" && b.expectedWiseSetDigest.length > 0
      ? b.expectedWiseSetDigest
      : undefined;
  // Phase D (G11): the CONNECT immutable-PLAN digest the modal previewed. Same fail-closed
  // parse — a non-string/missing value resolves to undefined → the service enforces
  // PREVIEW_REQUIRED on a money-moving CONNECT close (never silently downgrade a pay action).
  const expectedConnectPlanDigest =
    typeof b.expectedConnectPlanDigest === "string" &&
    b.expectedConnectPlanDigest.length > 0
      ? b.expectedConnectPlanDigest
      : undefined;
  // Per-creator rails (MIXED): the Wise-lane total the modal previewed. Same
  // fail-closed parse — missing/garbage resolves undefined → PREVIEW_REQUIRED on
  // a money-moving Wise lane of a mixed close.
  const expectedWiseTotalCents =
    typeof b.expectedWiseTotalCents === "number" &&
    Number.isFinite(b.expectedWiseTotalCents)
      ? b.expectedWiseTotalCents
      : undefined;
  return {
    expectedRoute,
    expectedTotalDebitCents,
    expectedWiseSetDigest,
    expectedConnectPlanDigest,
    expectedWiseTotalCents,
  };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Codex D5: closing a cycle with Connect ON prepares + enqueues a REAL brand ACH
  // debit (pay-cycle-service). An admin acting-as a brand must never initiate that —
  // block act-as, same as creator onboarding / billing / referral-withdraw.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no pay-cycle closing.
  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  // Codex G14: the confirm modal echoes back the route + debit it previewed. A missing
  // body (LEGACY_MANUAL close with no debit) is fine; the service enforces the echo on
  // auto-debit routes.
  let rawBody: unknown = null;
  try {
    rawBody = await req.json();
  } catch {
    rawBody = null;
  }
  const expectation = parseExpectation(rawBody);

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: { brandId: true, status: true },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }

  if (payCycle.brandId !== userId!) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  // Escrow epic (U3 round 2, M13/M20/L3): HELD is a valid close target on
  // equal footing with OPEN — closePayCycle itself already accepts both (a
  // brand's deposit top-up followed by a retried close is what un-holds a
  // HELD cycle). This 400 previously blocked that retry before closePayCycle
  // ever ran; widened here to complete the HELD retry path end-to-end.
  if (payCycle.status !== "OPEN" && payCycle.status !== "HELD") {
    return NextResponse.json({ error: "Pay cycle is not open" }, { status: 400 });
  }

  try {
    // Codex G14 + fix-round H (F1/F2): hard-bind the close to the confirm modal's
    // echoed route + debit. The bind now happens INSIDE closePayCycle's boundary-locked
    // tx, AFTER the entries are recomputed — so the debit that actually fires is the one
    // asserted (an OPEN cycle's phantom-$0 preview can no longer let a real debit slip
    // through). On drift closePayCycle throws PayCycleCloseError from inside the tx,
    // which rolls back — a ROUTE_DRIFT / DEBIT_DRIFT / PREVIEW_REQUIRED leaves ZERO side
    // effects (no Payment rows, no PaymentIntent, no queue job, cycle stays OPEN).
    const closed = await closePayCycle(id, { expectation });
    // Phase D (spec 3.2 / §5 row 1 / G6): the close COMMITTED. Answer the truthful
    // transactional-outbox contract — { closed: true, dispatchPending } — never a generic
    // 500 after commit. `dispatchPending` is true when the post-commit rail dispatch did
    // not (yet) succeed; the durable PayoutDispatch outbox row + worker sweeper recover it.
    // Serialize Decimal money columns to plain numbers (audit P1-8).
    return NextResponse.json({
      ...closed,
      closed: true,
      dispatchPending: closed.dispatchPending,
      totalAmount: toNum(closed.totalAmount),
      entries: closed.entries.map((e) => ({
        ...e,
        basePay: toNum(e.basePay),
        bonusPay: toNum(e.bonusPay),
        totalPay: toNum(e.totalPay),
      })),
    });
  } catch (err) {
    // Codex G14: a drift/echo mismatch is a 409 with a machine-readable code + the
    // CURRENT route/debit, so the client re-previews and requires a fresh confirm.
    if (err instanceof PayCycleCloseError) {
      return NextResponse.json(
        {
          code: err.code,
          error: err.message,
          currentRoute: err.currentRoute,
          currentTotalDebitCents: err.currentTotalDebitCents,
        },
        { status: 409 },
      );
    }
    // Fix round 2 (MED-6): the cutover guard fails a close CLOSED when a video it
    // would pay may already have been paid in a prior closed cycle. Surface the
    // structured collision list so the owner can reconcile before re-closing.
    if (err instanceof PayCycleCutoverError) {
      return NextResponse.json(
        {
          code: err.code,
          error: err.message,
          collisions: err.collisions,
        },
        { status: 409 },
      );
    }
    const message = err instanceof Error ? err.message : "Failed to close pay cycle";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
