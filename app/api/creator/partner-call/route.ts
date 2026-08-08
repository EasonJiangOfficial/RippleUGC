/**
 * /api/creator/partner-call — the CREATOR-FACING read + self-attestation for
 * the partner onboarding call (owner directive 2026-08-08).
 *
 * ═══ WHY THIS ROUTE EXISTS AT ALL ══════════════════════════════════════════
 * The booking destination is a GOOGLE APPOINTMENT SCHEDULE. Google publishes
 * no webhook for those, so nothing outside the creator's own head knows whether
 * a meeting was booked. The product therefore has exactly two honest choices:
 * ask the creator, or ask a staff member. This route implements the first.
 *
 *   GET    — "do I need this call, where do I book it, and have I said I did?"
 *   POST   — "I've booked my call."   (SELF-ATTESTED. Not a verified booking.)
 *   DELETE — "actually I haven't."    (The undo. See below.)
 *
 * ═══ WHY POST IS AN EXPLICIT BUTTON AND NOT A CLICK-THROUGH ════════════════
 * The tempting implementation is to stamp the marker when the creator opens the
 * booking link. That would be the product lying to ITSELF: opening a calendar
 * is not booking, and the difference is invisible afterwards. An explicit
 * "I've booked my call" is a statement the creator made, which is a weaker
 * claim than a verified booking but an HONEST one — and it is labelled as such
 * everywhere it is rendered (PARTNER_CALL_SELF_ATTESTED_NOTE).
 *
 * ═══ WHY DELETE EXISTS ═════════════════════════════════════════════════════
 * A self-attestation with no undo is a one-way mistake: a mis-tap would leave a
 * creator permanently recorded as having booked a call they never booked, with
 * no way to correct it and staff none the wiser. Cheap to allow, and it costs
 * nothing to abuse — the worst a creator can do to themselves is re-lock a
 * surface they can unlock again in one click. Same method-is-the-CSRF-story +
 * explicit confirm body as `/api/discord/link`.
 *
 * ═══ ALWAYS SELF ═══════════════════════════════════════════════════════════
 * Every verb acts on the SESSION user. No id in the path or the body.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getPlanStatus, type Plan } from "@/lib/plan";
import { planTierFromDb } from "@/lib/plan-tiers";
import { getPartnerCallBookingUrl } from "@/lib/site-settings";
import {
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  resolvePartnerCallState,
} from "@/lib/creator/partner-call";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The shape every verb answers with, so a client has one type to hold. */
export interface PartnerCallStatusPayload {
  /** This creator's plan hands off to a human AND a booking URL is configured. */
  readonly required: boolean;
  /** The gate is satisfied — see `satisfiedBy` for WHY, they are not the same. */
  readonly satisfied: boolean;
  /**
   * `"self-attested"`             — the creator said they booked.
   * `"accounts-already-attached"` — they already have live connected accounts,
   *                                 so the thing the call arranges has happened.
   * `null`                        — not satisfied, or not required.
   */
  readonly satisfiedBy: "self-attested" | "accounts-already-attached" | null;
  /** ISO timestamp of the SELF-ATTESTATION, or null. Never a verified booking. */
  readonly bookedAt: string | null;
  /** Where to book. Null when no usable URL is configured (⇒ `required` false). */
  readonly bookingUrl: string | null;
  /** The caveat that must accompany any "booked" rendering. Server-owned. */
  readonly selfAttestedNote: string;
}

/**
 * Assemble the payload from the DB + settings. Shared by all three verbs so a
 * POST and a following GET can never describe different worlds.
 */
async function loadStatus(userId: string): Promise<PartnerCallStatusPayload> {
  const [status, row, accountCount, bookingUrl] = await Promise.all([
    getPlanStatus(userId),
    prisma.user.findUnique({
      where: { id: userId },
      select: { partnerCallBookedAt: true },
    }),
    // `disconnectedAt: null` — the same "live account" predicate the onboarding
    // roadmap's accounts step uses. A disconnected account must not silently
    // satisfy the gate.
    prisma.connectedAccount.count({ where: { userId, disconnectedAt: null } }),
    getPartnerCallBookingUrl(),
  ]);

  const plan = (status?.plan ?? "FREE") as Plan;
  const state = resolvePartnerCallState({
    plan: planTierFromDb(plan),
    bookingUrlConfigured: bookingUrl !== null,
    selfAttestedBooked: row?.partnerCallBookedAt != null,
    accountCount,
  });

  return {
    required: state.required,
    satisfied: state.satisfied,
    satisfiedBy: state.satisfiedBy,
    bookedAt: row?.partnerCallBookedAt ? row.partnerCallBookedAt.toISOString() : null,
    bookingUrl,
    selfAttestedNote: PARTNER_CALL_SELF_ATTESTED_NOTE,
  };
}

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    return NextResponse.json(await loadStatus(userId as string), {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    // A DB blip must not render "not booked" to somebody who already attested
    // (they would be told to book again). 503 and let the card say it could
    // not check.
    console.error(
      "[creator/partner-call] failed to read the partner-call state:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not read your partner call status" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    // IDEMPOTENT and FIRST-WINS: re-attesting must not move the timestamp,
    // because the date is the only thing staff have to correlate an attestation
    // with a calendar. `updateMany` with the null guard does that in one
    // statement, with no read-then-write race.
    await prisma.user.updateMany({
      where: { id: userId as string, partnerCallBookedAt: null },
      data: { partnerCallBookedAt: new Date() },
    });
    return NextResponse.json(await loadStatus(userId as string), {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error(
      "[creator/partner-call] failed to record the self-attestation:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not save that. Please try again." },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if ((body as { confirm?: unknown } | null)?.confirm !== "NOT_BOOKED") {
    return NextResponse.json(
      { error: 'Confirmation required: send { "confirm": "NOT_BOOKED" }' },
      { status: 400 },
    );
  }

  try {
    await prisma.user.update({
      where: { id: userId as string },
      data: { partnerCallBookedAt: null },
    });
    return NextResponse.json(await loadStatus(userId as string), {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error(
      "[creator/partner-call] failed to clear the self-attestation:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json(
      { error: "Could not update your partner call status" },
      { status: 500 },
    );
  }
}
