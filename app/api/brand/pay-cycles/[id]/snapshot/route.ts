import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community";
import {
  calculateLivePayCycleOwedEntries,
  calculatePayCycleEntries,
  payCycleEarningsCampaignSelect,
} from "@/lib/pay-cycle-service";
import { toNum } from "@/lib/money";

/**
 * "Snapshot views now" — freeze exactly what views/owed were counted for this
 * pay cycle at this instant, stamped with the time the brand pressed the button.
 *
 * Brands count views on pay day; creators often gain more views afterward and
 * dispute the amount. This writes an immutable PayCycleViewSnapshot (per-creator
 * views + owed, plus a capturedAt timestamp) so the brand always has proof of
 * what was true when they paid. Non-destructive: it never closes/pays the cycle
 * and can be pressed repeatedly — each press keeps its own timestamped record.
 *
 * CAPTURE-ANCHORED PAYDAY SNAPSHOT (owner directive — "count through the
 * snapshot click"): a pay cycle's window is fixed at creation on UTC midnights,
 * so a video posted on payday BEFORE the brand snapshots is silently dropped
 * (posted at, say, 09:00 but the cycle ends at 00:00). When the request opts in
 * with `{ includeThroughCapture: true }` AND we are on/after payday (now >=
 * periodEnd), we count views through the capture moment and, in ONE atomic
 * transaction, hand the boundary forward:
 *   (a) target.periodEnd  -> captureTime
 *   (b) same-campaign next cycle (periodStart == the shared boundary)
 *       .periodStart      -> captureTime  (the SAME instant)
 *   (c) create the PayCycleViewSnapshot
 * Both boundaries move to the SAME instant, so the [gte, lt) fence-post contract
 * (lib/pay-cycle-service calculatePayCycleEntries) is preserved: a post at
 * exactly captureTime is EXCLUDED from this cycle (lt) and counted by the next
 * (gte) — never double-counted, never dropped. The next cycle is blocked ONLY by
 * a REAL settled payment (SENT/CONFIRMED); a CLOSED next with none is allowed and
 * its derived PayCycleEntry rows are recomputed IN THE SAME TX (invariant:
 * entries always reflect the row's current window).
 *
 * Absent/false `includeThroughCapture`, or mid-cycle (now < periodEnd), keeps the
 * legacy behavior byte-for-byte (window = the cycle row, no boundary moves) — so
 * old API callers are unaffected.
 */
interface FrozenEntry {
  creatorId: string;
  name: string | null;
  videoCount: number;
  totalViews: number;
  totalPay: number;
}

/** In-tx control-flow error that maps to an HTTP status, rolling the whole
 *  transaction back (no snapshot, no boundary move) when thrown. */
class CaptureError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "CaptureError";
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // COMMUNITY orgs are metrics-only — no pay cycles, so no snapshots.
  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  // Opt-in flag. A missing/empty/invalid body is the LEGACY behavior (API
  // compat): only an explicit `includeThroughCapture: true` arms the capture
  // path. `req.json()` throws on an empty body — that's a legacy call.
  let includeThroughCapture = false;
  try {
    const body = (await req.json()) as { includeThroughCapture?: unknown };
    includeThroughCapture = body?.includeThroughCapture === true;
  } catch {
    includeThroughCapture = false;
  }

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: {
      id: true,
      brandId: true,
      campaignId: true,
      status: true,
      periodStart: true,
      periodEnd: true,
      campaign: { select: payCycleEarningsCampaignSelect },
    },
  });

  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }
  if (payCycle.brandId !== brandId) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  // The capture instant is chosen ONCE and used as both the snapshot's upper
  // bound and the new boundary, so the frozen totals and the moved window agree.
  const captureTime = new Date();
  // Capture-anchored only when the client opts in, we are on/after payday (now
  // >= periodEnd), AND the target is still OPEN. Mid-cycle snapshots stay legacy
  // (extending would count views a period early); a CLOSED/PAID cycle is already
  // frozen and paid — never re-slice its window.
  const capture =
    includeThroughCapture &&
    captureTime >= payCycle.periodEnd &&
    payCycle.status === "OPEN";
  const upperBound = capture ? captureTime : payCycle.periodEnd;

  // Compute the live per-creator views/owed for the chosen window — the same
  // helper the payments page uses for the live "owed" figure, so the frozen
  // record matches what the brand sees on screen. (READ only; the writes below
  // happen in the atomic transaction for the capture path.)
  const liveEntries = await calculateLivePayCycleOwedEntries({
    brandId,
    periodStart: payCycle.periodStart,
    periodEnd: upperBound,
    campaign: payCycle.campaign,
  });

  const creatorIds = Array.from(liveEntries.keys());
  const creators = creatorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: creatorIds } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = new Map(creators.map((c) => [c.id, c.name]));

  const entries: FrozenEntry[] = Array.from(liveEntries.values()).map((e) => ({
    creatorId: e.creatorId,
    name: nameById.get(e.creatorId) ?? null,
    videoCount: e.videoCount,
    totalViews: e.totalViews,
    totalPay: e.totalPay,
  }));

  const totalViews = entries.reduce((sum, e) => sum + e.totalViews, 0);
  const totalOwed = entries.reduce((sum, e) => sum + e.totalPay, 0);

  const snapshotCreateArgs = {
    data: {
      payCycleId: payCycle.id,
      capturedById: brandId,
      totalViews,
      totalOwed,
      // FrozenEntry[] is valid JSON, but Prisma's InputJsonValue rejects the
      // `name: string | null` member (null isn't an InputJsonValue). Cast — the
      // data is DB-bound JSON, read back verbatim, never re-typed.
      entries: entries as unknown as Prisma.InputJsonValue,
    },
    select: {
      id: true,
      capturedAt: true,
      totalViews: true,
      totalOwed: true,
      entries: true,
    },
  } as const;

  // LEGACY / mid-cycle path — unchanged: just write the immutable snapshot.
  if (!capture) {
    const snapshot = await prisma.payCycleViewSnapshot.create(snapshotCreateArgs);
    return NextResponse.json({ ...snapshot, totalOwed: toNum(snapshot.totalOwed) });
  }

  // CAPTURE-ANCHORED path — atomic boundary hand-off + snapshot. Any throw
  // (blocked next cycle, entry-recompute failure, snapshot-write failure) rolls
  // the WHOLE thing back: no boundary move, no snapshot row.
  try {
    const snapshot = await prisma.$transaction(async (tx) => {
      // (i) Re-read the target WITH ITS CURRENT boundaries inside the tx. This
      // is the double-click race guard: if a prior capture already extended
      // periodEnd, we recompute against the current row and never move a
      // boundary BACKWARD (newEnd = max(captureTime, current end)).
      const current = await tx.payCycle.findUnique({
        where: { id: payCycle.id },
        select: {
          id: true,
          brandId: true,
          campaignId: true,
          status: true,
          periodStart: true,
          periodEnd: true,
        },
      });
      if (!current || current.brandId !== brandId) {
        throw new CaptureError(404, "Pay cycle not found");
      }

      const newEnd =
        captureTime > current.periodEnd ? captureTime : current.periodEnd;

      // Only touch boundaries when the capture actually extends the window AND
      // the target is STILL OPEN in-tx (guards a concurrent close between the
      // pre-tx read and here — never re-slice a cycle that just closed/paid).
      if (
        current.status === "OPEN" &&
        newEnd.getTime() > current.periodEnd.getTime()
      ) {
        // (ii) The same-campaign NEXT cycle shares this boundary exactly:
        // periodStart == the target's CURRENT periodEnd (the (campaignId,
        // periodStart) unique index means there is at most one). Robust across
        // repeated captures because we key on the CURRENT shared boundary.
        const next = await tx.payCycle.findFirst({
          where: {
            campaignId: current.campaignId,
            periodStart: current.periodEnd,
            id: { not: current.id },
          },
          select: { id: true, status: true },
        });

        if (next) {
          // Blocked ONLY by a REAL settled payment (money already left). A
          // CLOSED next with a $0 entry and no settled payment is fine — nobody
          // was paid, so re-slicing its window pays no one differently.
          const settled = await tx.payment.count({
            where: {
              payCycleId: next.id,
              status: { in: ["SENT", "CONFIRMED"] },
            },
          });
          if (settled > 0) {
            throw new CaptureError(
              409,
              "The next pay cycle already has a creator who has been paid, so this cycle's end date can't be moved. Close and pay this cycle as-is, or snapshot without extending.",
            );
          }

          // Move the next cycle's start forward to the SAME instant so the two
          // windows meet at exactly `newEnd` — [gte, lt) keeps the hand-off
          // gap-free and overlap-free. Then re-derive its materialized entries
          // (CLOSED/PAID rows carry them) so they always reflect the row's
          // current window (invariant). OPEN next cycles have no materialized
          // entries — the roster recomputes them live — so we only move.
          await tx.payCycle.update({
            where: { id: next.id },
            data: { periodStart: newEnd },
          });
          if (next.status !== "OPEN") {
            await calculatePayCycleEntries(next.id, tx);
          }
        }

        // Extend the target LAST among the mutations so a next-cycle failure
        // above rolls back cleanly. Auto-create can never mint an overlapping
        // cycle afterward: nextAutoCycleWindow sets periodStart = max(lastEnd,
        // boundaryAtOrBefore(now)) and never backfills, so the next auto window
        // starts at or after this new `newEnd` (see lib/pay-cycle-dates.ts).
        await tx.payCycle.update({
          where: { id: current.id },
          data: { periodEnd: newEnd },
        });
      }

      // Create the immutable snapshot LAST so any failure above discards it too.
      return tx.payCycleViewSnapshot.create(snapshotCreateArgs);
    });

    return NextResponse.json({
      ...snapshot,
      totalOwed: toNum(snapshot.totalOwed),
      // Additive: tell the UI the instant the window now runs through so it can
      // confirm "counted through <time>". Legacy callers never see this.
      capturedThrough: captureTime.toISOString(),
    });
  } catch (err) {
    if (err instanceof CaptureError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}

/**
 * List this cycle's view snapshots (newest first) — the timestamped audit trail
 * of every time the brand froze the counted views for dispute proof.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: { brandId: true },
  });
  if (!payCycle) {
    return NextResponse.json({ error: "Pay cycle not found" }, { status: 404 });
  }
  if (payCycle.brandId !== brandId) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const snapshots = await prisma.payCycleViewSnapshot.findMany({
    where: { payCycleId: id },
    orderBy: { capturedAt: "desc" },
    select: {
      id: true,
      capturedAt: true,
      totalViews: true,
      totalOwed: true,
      entries: true,
    },
  });

  return NextResponse.json(
    snapshots.map((s) => ({ ...s, totalOwed: toNum(s.totalOwed) })),
  );
}
