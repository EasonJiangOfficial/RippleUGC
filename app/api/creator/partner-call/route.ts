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
 *   GET    — "which of my boosted campaigns still need a call, and where do I
 *             book it?"   (STILL THE CREATOR'S. They must see what is owed.)
 *   POST   — mark a call booked.      ⛔ PARTNER_CALLS capability only.
 *   DELETE — the undo.                ⛔ PARTNER_CALLS capability only.
 *
 * ═══ 2026-08-26 — THE WRITE MOVED FROM THE CREATOR TO THE PARTNER ══════════
 * Owner, verbatim: *"on the creator side you cant mark the call as booked from
 * creator side, the admin partner can only do that"*. Both write verbs below
 * now sit behind `requireAdmin("page:partner-calls")`. The creator keeps the READ
 * and keeps the booking link; what they lost is the ability to tick it off.
 *
 * ═══ 2026-08-15 — THE BOOKING IS NOW PER-CAMPAIGN ══════════════════════════
 * Owner, verbatim: *"Also require a booked meeting for each new boosted
 * campaigns set up, book a call each time to connect accounts on boosted
 * campaigns"*.
 *
 * The marker moved from `User.partnerCallBookedAt` (ONE booking per creator,
 * for life) to `Campaign.partnerCallBookedAt`. See
 * lib/creator/partner-call.ts's `resolvePartnerCallState` docblock for why the
 * user-level marker was BUG 3 of the same root cause, and the schema comment
 * on the new column for the tombstone the old one became.
 *
 * ⚠️ `campaignId` IS OPTIONAL ON POST/DELETE, AND THAT IS A DESIGN DECISION,
 * NOT AN OVERSIGHT. Omitting it attests EVERY boosted campaign currently
 * awaiting a call, which is the honest reading of one booking: the call the
 * creator just booked covers the campaigns on their plate at the moment they
 * booked it. It does NOT weaken the per-campaign rule — a campaign boosted
 * AFTER that moment was not on that call, is not covered by it, and re-arms
 * the gate exactly as the owner asked. It also means the existing
 * `PartnerCallCard` (which posts no body) keeps working untouched rather than
 * being broken by this change and re-fixed in a file this unit does not own.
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
 * Every verb acts on the SESSION user. `campaignId` is the one id a caller may
 * name, and EVERY statement that touches it carries `userId` in its WHERE —
 * never a read-then-write ownership check, which is a race. A campaign the
 * session user does not own is indistinguishable from one that does not exist.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { getPartnerCallBookingUrl } from "@/lib/site-settings";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
import {
  PARTNER_CALL_SELF_ATTESTED_NOTE,
  resolvePartnerCallState,
} from "@/lib/creator/partner-call";
import { isTrialFunded } from "@/lib/trial-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One boosted campaign, and where it stands with the partner. */
export interface PartnerCallCampaign {
  readonly id: string;
  readonly name: string;
  /** ISO timestamp of the SELF-ATTESTATION for THIS campaign, or null. */
  readonly bookedAt: string | null;
  /** A live connected account is already bound to this campaign. */
  readonly hasAccount: boolean;
  /** Nothing attached AND nobody said they booked ⇒ this one needs a call. */
  readonly awaitingCall: boolean;
}

/** The shape every verb answers with, so a client has one type to hold. */
export interface PartnerCallStatusPayload {
  /** This creator has a live boosted campaign AND a booking URL is configured. */
  readonly required: boolean;
  /** The gate is satisfied — see `satisfiedBy` for WHY, they are not the same. */
  readonly satisfied: boolean;
  /**
   * `"self-attested"`             — every boosted campaign awaiting a call has
   *                                 been attested (per campaign, since 08-15).
   * `"accounts-already-attached"` — every boosted campaign already has a live
   *                                 account, so the thing the call arranges has
   *                                 happened.
   * `null`                        — not satisfied, or not required.
   */
  readonly satisfiedBy: "self-attested" | "accounts-already-attached" | null;
  /**
   * ⚠️ THE LEGACY USER-LEVEL TIMESTAMP, REPORTED BUT NO LONGER ACTED ON.
   * Kept in the payload so support can still see that a creator attested under
   * the pre-2026-08-15 rule. It is a RECORD, not an INPUT — the verdict above
   * is computed entirely from `campaigns` below. Never a verified booking.
   */
  readonly bookedAt: string | null;
  /** Every live boosted campaign, and which ones still need a call. */
  readonly campaigns: readonly PartnerCallCampaign[];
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
  const [
    row,
    boostedCampaignsMissingAccountCount,
    boostedCampaignsAwaitingCallCount,
    boostedCampaignCount,
    campaignRows,
    bookingUrl,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        partnerCallBookedAt: true,
        stripeSubscriptionId: true,
        trialEndsAt: true,
        plan: true,
      },
    }),
    // ⚠️⚠️⚠️ THE ACCOUNTS ESCAPE HATCH, CORRECTED 2026-08-14 SECOND PASS —
    // counts boosted campaigns MISSING a live account, not accounts present.
    // See lib/creator/partner-call.ts's `resolvePartnerCallState` docblock for
    // the full three-bug history. `.catch(() => 1)` — NOT `0` — because `0` is
    // the value that GRANTS the escape hatch; a failure must default to
    // "assume something is still missing", the opposite fail direction from
    // the `hasBoostedCampaign` query below (see that query's own comment).
    prisma.campaign
      .count({
        where: {
          userId,
          ...BOOSTED_CAMPAIGN_WHERE,
          connectedAccounts: { none: { disconnectedAt: null } },
        },
      })
      .catch(() => 1),
    // ⚠️ THE CALL GATE, ADDED 2026-08-15. Deliberately the query directly
    // above PLUS `partnerCallBookedAt: null`, so it is structurally incapable
    // of counting a campaign that already has an account — the two signals
    // cannot drift into disagreeing about what "set up" means.
    //
    // `.catch(() => 1)` for the SAME reason as its sibling, and the direction
    // is load-bearing here too: `0` is what satisfies the gate, so a database
    // error must never produce it. This is the OPPOSITE direction from
    // `hasBoostedCampaign` below, and both are correct — see the resolver's
    // docblock for the side-by-side argument.
    prisma.campaign
      .count({
        where: {
          userId,
          ...BOOSTED_CAMPAIGN_WHERE,
          connectedAccounts: { none: { disconnectedAt: null } },
          partnerCallBookedAt: null,
        },
      })
      .catch(() => 1),
    // Re-keyed 2026-08-14: the gate no longer reads plan (getPlanStatus is
    // gone from this route entirely — nothing else here needed it). See
    // lib/creator/partner-call.ts's module header. `.catch` fails closed to
    // "no boosted campaign" ⇒ not required — safe because it only ever
    // skips the roadmap NUDGE; the real per-campaign refusal
    // (`isAdminControlledConnect`) re-reads `Campaign.fulfilment`
    // independently at connect time and fails closed the OTHER way
    // (to CREATOR_CONNECTED) on its own error, so this can never let a
    // self-serve bind land on a campaign that is actually boosted.
    prisma.campaign.count({ where: { userId, ...BOOSTED_CAMPAIGN_WHERE } }).catch(() => 0),
    // The LIST behind the counts, so a surface can NAME the campaign that is
    // waiting instead of saying "something needs a call". Bounded by
    // `boostedCampaignEntitlement` (lib/plan/boosted-campaigns.ts) — a MAX
    // creator tops out at 3 plus purchased add-ons — so this is a handful of
    // rows, not a page. `take: 1` on the accounts relation because the only
    // question asked of it is "any?". Same ORDER BY as
    // BOOSTED_CAMPAIGN_ORDER_BY, so the list reads in the same first-come
    // order the billing code uses.
    prisma.campaign
      .findMany({
        where: { userId, ...BOOSTED_CAMPAIGN_WHERE },
        select: {
          id: true,
          name: true,
          partnerCallBookedAt: true,
          connectedAccounts: {
            where: { disconnectedAt: null },
            select: { id: true },
            take: 1,
          },
        },
        orderBy: [{ boostedAt: "asc" }, { id: "asc" }],
      })
      .catch(() => []),
    getPartnerCallBookingUrl(),
  ]);

  const state = resolvePartnerCallState({
    hasBoostedCampaign: boostedCampaignCount > 0,
    bookingUrlConfigured: bookingUrl !== null,
    boostedCampaignsMissingAccountCount,
    // Re-keyed 2026-08-15 from `selfAttestedBooked: row?.partnerCallBookedAt != null`.
    // The user-level marker is still read above, for the payload's `bookedAt`
    // field ONLY — it no longer feeds the verdict.
    boostedCampaignsAwaitingCallCount,
    // Trial signup: offer the Settings booking card even with zero boosted
    // campaigns. The boost debit gate still requires a per-campaign call.
    isTrialing: isTrialFunded({
      stripeSubscriptionId: row?.stripeSubscriptionId ?? null,
      trialEndsAt: row?.trialEndsAt ?? null,
      plan: row?.plan,
    }),
  });

  return {
    required: state.required,
    satisfied: state.satisfied,
    satisfiedBy: state.satisfiedBy,
    bookedAt: row?.partnerCallBookedAt ? row.partnerCallBookedAt.toISOString() : null,
    campaigns: campaignRows.map((c) => {
      const hasAccount = c.connectedAccounts.length > 0;
      return {
        id: c.id,
        name: c.name,
        bookedAt: c.partnerCallBookedAt ? c.partnerCallBookedAt.toISOString() : null,
        hasAccount,
        awaitingCall: !hasAccount && c.partnerCallBookedAt == null,
      };
    }),
    bookingUrl,
    selfAttestedNote: PARTNER_CALL_SELF_ATTESTED_NOTE,
  };
}

/** `{ campaignId }` from a body, when the caller sent one. Never throws. */
function readCampaignId(body: unknown): string | null {
  const id = (body as { campaignId?: unknown } | null)?.campaignId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** Parse a JSON body, or null if there wasn't one. Never throws. */
async function readBody(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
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

/**
 * ⛔ NO LONGER A CREATOR VERB (owner 2026-08-26).
 *
 * Verbatim: *"on the creator side you cant mark the call as booked from
 * creator side, the admin partner can only do that"*. The self-attestation was
 * the product taking the creator's word for a booking nobody could verify; a
 * partner marking it is a statement by the person who was actually on the call.
 *
 * The working surface is now `POST /api/admin/partner-calls`, which names the
 * campaign and the creator. This verb keeps the PARTNER_CALLS capability gate
 * so the path cannot be walked back open by accident, and so a creator hitting
 * it gets a clean 403 rather than a silent success.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const gate = await requireAdmin("page:partner-calls");
  if (gate.error) return gate.error;

  const { userId, error } = await requireSession();
  if (error) return error;

  const campaignId = readCampaignId(await readBody(req));

  try {
    // IDEMPOTENT and FIRST-WINS: re-attesting must not move a timestamp,
    // because the date is the only thing staff have to correlate an
    // attestation with a calendar. The `partnerCallBookedAt: null` guard does
    // that in one statement, with no read-then-write race — and `userId` in
    // the same WHERE makes ownership part of the write rather than a separate
    // check something could be raced past.
    // A NAMED campaign may still be NORMAL — the call sits BEFORE the boost
    // charge, so the creator has to attest the campaign they are about to
    // pay for. Bulk (no campaignId) still only covers live BOOSTED rows
    // already awaiting a call: that is the honest reading of one booking
    // for what is already on their plate.
    const result = await prisma.campaign.updateMany({
      where: {
        ...(campaignId
          ? { id: campaignId, archivedAt: null, masterCampaignId: null }
          : BOOSTED_CAMPAIGN_WHERE),
        userId: userId as string,
        partnerCallBookedAt: null,
      },
      data: { partnerCallBookedAt: new Date() },
    });

    // A NAMED campaign that matched nothing is worth an error; a bulk attest
    // that matched nothing is not (the creator simply had nothing outstanding,
    // which is the idempotent re-tap and must stay a 200).
    if (campaignId && result.count === 0) {
      const exists = await prisma.campaign.count({
        where: {
          id: campaignId,
          userId: userId as string,
          archivedAt: null,
          masterCampaignId: null,
        },
      });
      // Not theirs, not boosted, or gone — ONE answer for all three, so a
      // campaign id cannot be probed through the difference between them.
      if (exists === 0) {
        return NextResponse.json(
          { error: "Boosted campaign not found" },
          { status: 404, headers: { "Cache-Control": "no-store" } },
        );
      }
      // It exists and was already attested — idempotent, fall through to 200.
    }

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

/**
 * The undo. `{ confirm: "NOT_BOOKED" }` is mandatory; `campaignId` is optional
 * and scopes the undo to one campaign instead of all of them.
 */
export async function DELETE(req: NextRequest): Promise<NextResponse> {
  // Same gate as POST: the undo of a partner statement is a partner statement.
  const gate = await requireAdmin("page:partner-calls");
  if (gate.error) return gate.error;

  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await readBody(req);
  if ((body as { confirm?: unknown } | null)?.confirm !== "NOT_BOOKED") {
    return NextResponse.json(
      { error: 'Confirmation required: send { "confirm": "NOT_BOOKED" }' },
      { status: 400 },
    );
  }
  const campaignId = readCampaignId(body);

  try {
    // SAME OWNERSHIP SHAPE AS POST. A named campaign may still be NORMAL —
    // the call sits BEFORE the boost charge, so undo must clear a marker
    // the creator just attested on a campaign they have not paid for yet.
    // Bulk (no campaignId) still only covers live BOOSTED rows.
    const result = await prisma.campaign.updateMany({
      where: {
        ...(campaignId
          ? { id: campaignId, archivedAt: null, masterCampaignId: null }
          : BOOSTED_CAMPAIGN_WHERE),
        userId: userId as string,
      },
      data: { partnerCallBookedAt: null },
    });

    if (campaignId && result.count === 0) {
      const exists = await prisma.campaign.count({
        where: {
          id: campaignId,
          userId: userId as string,
          archivedAt: null,
          masterCampaignId: null,
        },
      });
      if (exists === 0) {
        return NextResponse.json(
          { error: "Boosted campaign not found" },
          { status: 404, headers: { "Cache-Control": "no-store" } },
        );
      }
    }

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
