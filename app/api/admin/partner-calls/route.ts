/**
 * /api/admin/partner-calls — WHO IS WAITING FOR A PARTNER CALL, AND SINCE WHEN.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * The partner-call attestation is SELF-ATTESTED by design: Google appointment
 * schedules publish no webhook, so the creator telling us is the only signal
 * that exists (lib/creator/partner-call.ts's module header argues the full
 * case). The honest defence against a self-attestation is not to pretend it is
 * verified — it is to make it VISIBLE, so a booking nobody honours shows up
 * somewhere instead of nowhere. Until this route there were 30 admin tabs and
 * not one of them answered "who is waiting for a call".
 *
 * ⚠️ THE QUEUE IS KEYED ON THE CAMPAIGN, NOT THE CREATOR, because the call is
 * (owner 2026-08-15: *"book a call each time to connect accounts on boosted
 * campaigns"*). One creator with three boosted campaigns is three rows if all
 * three need setting up, and correctly so — each is a separate call with a
 * separate set of accounts to attach.
 *
 * ═══ WHAT IS IN THE QUEUE ══════════════════════════════════════════════════
 * A live BOOSTED campaign with NO live connected account. That is exactly the
 * set of campaigns the owner is paying the partner $25/month for and which
 * cannot post anything yet, split by whether the creator has said they booked:
 *
 *   AWAITING_BOOKING — no attestation. Nobody has claimed a call. Chase them.
 *   BOOKED           — attested. A call is claimed; attach the accounts on it.
 *
 * A campaign WITH a live account is not in the queue at all: the thing the call
 * arranges has happened, whatever route it took there.
 *
 * ═══ 2026-08-26 — NO LONGER READ-ONLY, AND THAT IS THE POINT ═══════════════
 * Owner, verbatim: *"on the creator side you cant mark the call as booked from
 * creator side, the admin partner can only do that"*.
 *
 * This file used to argue that an admin write verb would "invent a second,
 * staff-owned truth alongside the creator's attestation". The creator's
 * attestation is GONE — a creator can no longer mark their own call booked
 * anywhere — so there is exactly ONE truth again, and it lives here. POST is
 * that write, gated on the PARTNER_CALLS capability
 * (lib/admin/capabilities.ts), so a partner account can work this queue
 * without reaching anything else in the admin panel.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  BOOSTED_CAMPAIGN_WHERE,
  PENDING_BOOST_CAMPAIGN_WHERE,
} from "@/lib/plan/boosted-campaigns";
import { isBoostedBillingUnavailable } from "@/lib/plan/boosted-campaign-billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface PartnerCallQueueRow {
  readonly campaignId: string;
  readonly campaignName: string;
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly creatorEmail: string | null;
  /** When they paid for the boost — the clock the wait is measured against. */
  readonly boostedAt: string | null;
  /** SELF-ATTESTED booking for THIS campaign. Never a verified booking. */
  readonly bookedAt: string | null;
  readonly status: "AWAITING_BOOKING" | "BOOKED";
}

/**
 * ⛳ A BOOST REQUEST THAT IS WAITING ON THE OWNER — and a SEPARATE shape from
 * {@link PartnerCallQueueRow} on purpose.
 *
 * ⛔ THIS IS NOT THE BILLED QUEUE AND MUST NEVER BE MERGED INTO IT. Nothing
 * here has been charged: `fulfilment` is still NORMAL, no plan-included slot
 * is spent, the monthly sweep cannot see these rows, and the owner is paying
 * the partner nothing for them (see `Campaign.boostRequestedAt`'s schema doc
 * and `PENDING_BOOST_CAMPAIGN_WHERE`). One list is money already committed;
 * this one is a decision nobody has taken yet. Rendering them as one list is
 * how a pending row silently becomes a billed one.
 *
 * ⚠️ THE CLOCK IS `boostRequestedAt`, NOT `boostedAt`. `boostedAt` is null on
 * every row here by definition — that is what makes them pending — so the only
 * honest "waiting since" is when the creator asked.
 */
export interface PendingBoostRow {
  readonly campaignId: string;
  readonly campaignName: string;
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly creatorEmail: string | null;
  /** When the creator CHOSE boosted. The wait is measured against this. */
  readonly requestedAt: string | null;
  /** A partner marked the call. Still pending until the charge actually lands. */
  readonly bookedAt: string | null;
}

const MAX_ROWS = 200;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin("page:partner-calls");
  if (error) return error;

  const status = req.nextUrl.searchParams.get("status");

  try {
    const rows = await prisma.campaign.findMany({
      where: {
        ...BOOSTED_CAMPAIGN_WHERE,
        // The whole queue: boosted and paid for, but nothing attached yet.
        connectedAccounts: { none: { disconnectedAt: null } },
        ...(status === "AWAITING_BOOKING"
          ? { partnerCallBookedAt: null }
          : status === "BOOKED"
            ? { partnerCallBookedAt: { not: null } }
            : {}),
      },
      select: {
        id: true,
        name: true,
        boostedAt: true,
        partnerCallBookedAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
      // OLDEST BOOST FIRST — the queue is sorted by how long somebody has been
      // paying for a rail they cannot use yet, which is the only ordering that
      // makes "since when" actionable. Nulls last so a row with no boostedAt
      // (should not happen; belt-and-braces) cannot squat at the top.
      orderBy: [{ boostedAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      take: MAX_ROWS,
    });

    // ⛳ THE SECOND, SEPARATE READ — boost requests nobody has acted on.
    //
    // ⛔ A DISTINCT QUERY WITH A DISJOINT `where`, NOT a widened version of the
    // one above. `PENDING_BOOST_CAMPAIGN_WHERE` is the complement of
    // `BOOSTED_CAMPAIGN_WHERE` on `fulfilment`, so no campaign can appear in
    // both arrays and nothing here can leak into a billed count. It is also
    // NOT filtered by `?status=` — that parameter splits the BILLED queue by
    // booking state and means nothing on a rail nobody is paying for yet.
    //
    // ⚠️ NO `connectedAccounts: { none: ... }` FILTER EITHER. The billed queue
    // uses that as its completion signal ("the accounts are attached, the call
    // did its job"), but a pending deal is not waiting on accounts — it is
    // waiting on a decision. It leaves this list only when `fulfilment` flips.
    const pendingRows = await prisma.campaign.findMany({
      where: PENDING_BOOST_CAMPAIGN_WHERE,
      select: {
        id: true,
        name: true,
        boostRequestedAt: true,
        partnerCallBookedAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
      // OLDEST REQUEST FIRST — the point of the list is "who has been waiting
      // longest on me", so the top row is the most overdue decision.
      orderBy: [{ boostRequestedAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      take: MAX_ROWS,
    });

    const pending: PendingBoostRow[] = pendingRows.map((c) => ({
      campaignId: c.id,
      campaignName: c.name,
      creatorId: c.user.id,
      creatorName: c.user.name,
      creatorEmail: c.user.email,
      requestedAt: c.boostRequestedAt ? c.boostRequestedAt.toISOString() : null,
      bookedAt: c.partnerCallBookedAt ? c.partnerCallBookedAt.toISOString() : null,
    }));

    const queue: PartnerCallQueueRow[] = rows.map((c) => ({
      campaignId: c.id,
      campaignName: c.name,
      creatorId: c.user.id,
      creatorName: c.user.name,
      creatorEmail: c.user.email,
      boostedAt: c.boostedAt ? c.boostedAt.toISOString() : null,
      bookedAt: c.partnerCallBookedAt ? c.partnerCallBookedAt.toISOString() : null,
      status: c.partnerCallBookedAt ? "BOOKED" : "AWAITING_BOOKING",
    }));

    return NextResponse.json(
      {
        queue,
        // Counted from the returned page deliberately — `take` caps at 200 and
        // a queue that deep is an operational emergency long before it is a
        // pagination problem.
        awaitingBooking: queue.filter((r) => r.status === "AWAITING_BOOKING").length,
        booked: queue.filter((r) => r.status === "BOOKED").length,
        truncated: rows.length === MAX_ROWS,
        // ⛔ ITS OWN KEY AND ITS OWN COUNT. `awaitingBooking` and `booked`
        // above describe the BILLED queue only; a pending request is neither.
        pending,
        pendingCount: pending.length,
        pendingTruncated: pendingRows.length === MAX_ROWS,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    // ⚠️ THE UNAPPLIED-MIGRATION CASE IS NOT AN ERROR, IT IS AN EMPTY QUEUE.
    // `Campaign.fulfilment` and `Campaign.partnerCallBookedAt` are both
    // written-but-unapplied migrations in every environment today, so
    // SELECTing them throws P2022 until deploy day. An admin tab that 500s
    // until then is a tab nobody trusts afterwards; an empty queue is also
    // literally true, because no row can be BOOSTED in a database with no
    // `fulfilment` column. Same `isBoostedBillingUnavailable` predicate the
    // billing module uses, so there is one definition of "not switched on yet".
    if (isBoostedBillingUnavailable(err)) {
      return NextResponse.json(
        {
          queue: [],
          awaitingBooking: 0,
          booked: 0,
          truncated: false,
          pending: [],
          pendingCount: 0,
          pendingTruncated: false,
          available: false,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    console.error(
      "[admin/partner-calls] failed to read the queue:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json({ error: "Could not read the partner call queue" }, { status: 500 });
  }
}

/**
 * The partner marks a call. `{ campaignId, booked }` — `booked: false` is the
 * undo, for the mis-tap, and is the same statement in reverse.
 *
 * FIRST-WINS on the way in: re-marking must not move the timestamp, because
 * the date is the only thing correlating this row with a real calendar. The
 * `partnerCallBookedAt: null` guard does that in one statement, with no
 * read-then-write race.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin("page:partner-calls");
  if (error) return error;

  const body = (await req.json().catch(() => null)) as {
    campaignId?: unknown;
    booked?: unknown;
  } | null;
  const campaignId =
    typeof body?.campaignId === "string" && body.campaignId.length > 0
      ? body.campaignId
      : null;
  if (!campaignId) {
    return NextResponse.json({ error: "campaignId is required." }, { status: 400 });
  }
  // Absent ⇒ mark booked. Only an explicit `false` un-marks.
  const booked = body?.booked !== false;

  try {
    // ⛳ NO `masterCampaignId: null` FILTER. A JOINED UGC Deal reaches here too.
    //
    // Joined brand/community replicas became boostable on 2026-08-26 (owner:
    // *"you should be able to choose normal vs boosted how else would it become
    // boosted"*), and since 2026-08-27 marking the call is what ACTIVATES a
    // pending boost. Excluding replicas here therefore stranded them: the
    // creator could pick Boosted, the deal would sit pending forever, and the
    // partner had no way to mark the call that would release it.
    //
    // The GET queue above never filtered on it either, so the two verbs
    // disagreed — the tab LISTED a joined deal and then refused to mark it.
    const result = await prisma.campaign.updateMany({
      where: {
        id: campaignId,
        archivedAt: null,
        ...(booked ? { partnerCallBookedAt: null } : {}),
      },
      data: { partnerCallBookedAt: booked ? new Date() : null },
    });

    if (result.count === 0) {
      // Either it is gone, or it was already in the state asked for. Tell the
      // two apart so an operator is not left guessing.
      const exists = await prisma.campaign.count({
        where: { id: campaignId, archivedAt: null },
      });
      if (exists === 0) {
        return NextResponse.json({ error: "UGC Deal not found." }, { status: 404 });
      }
    }

    // ⛔⛔ MARKING THE CALL NO LONGER CHARGES ANYBODY (2026-08-31). This used
    // to call `activatePendingBoost`, which debited the pending boost
    // `boostCampaign` had refused. Both are gone: boosting charges the moment
    // the creator presses Boost, so a call being marked has nothing left to
    // activate.
    //
    // ⛔ DO NOT RE-ADD IT FOR THE LEFTOVER `boostRequestedAt` ROWS. Those
    // creators never completed a purchase; charging them from an admin tick
    // would take real money for something they never confirmed. The queue
    // above REPORTS them so staff can reach out — that is the whole remedy.
    //
    // `boostActivation` is still in the response, permanently `NOT_PENDING`,
    // so an older admin client cannot crash on a missing field.
    const boostActivation = { status: "NOT_PENDING" as const };

    return NextResponse.json(
      { ok: true, campaignId, booked, boostActivation },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (isBoostedBillingUnavailable(err)) {
      return NextResponse.json(
        { error: "Boosted UGC Deals are not switched on in this environment yet." },
        { status: 409 },
      );
    }
    console.error(
      "[admin/partner-calls] failed to record the partner call:",
      err instanceof Error ? err.message : "unknown error",
    );
    return NextResponse.json({ error: "Could not save that. Please try again." }, { status: 500 });
  }
}
