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
 * READ-ONLY. There is deliberately no admin write verb here. Marking a call
 * "done" from an admin screen would invent a second, staff-owned truth
 * alongside the creator's attestation, and the campaign leaves this queue on
 * its own the moment an account is attached — which is the real completion
 * event, already recorded by `adminConnectAccountToCampaign`.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";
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

const MAX_ROWS = 200;

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { error } = await requireAdmin();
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
        { queue: [], awaitingBooking: 0, booked: 0, truncated: false, available: false },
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
