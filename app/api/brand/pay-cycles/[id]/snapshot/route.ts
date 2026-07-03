import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { blockIfCommunityOrg } from "@/lib/community";
import {
  calculateLivePayCycleOwedEntries,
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
 */
interface FrozenEntry {
  creatorId: string;
  name: string | null;
  videoCount: number;
  totalViews: number;
  totalPay: number;
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;
  const brandId = brand.brandId;

  // COMMUNITY orgs are metrics-only — no pay cycles, so no snapshots.
  const communityBlocked = await blockIfCommunityOrg(brandId);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  const payCycle = await prisma.payCycle.findUnique({
    where: { id },
    select: {
      id: true,
      brandId: true,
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

  // Compute the live per-creator views/owed for the cycle's exact window — the
  // same helper the payments page uses for the live "owed" figure, so the frozen
  // record matches what the brand sees on screen at capture time.
  const liveEntries = await calculateLivePayCycleOwedEntries({
    brandId,
    periodStart: payCycle.periodStart,
    periodEnd: payCycle.periodEnd,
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

  const snapshot = await prisma.payCycleViewSnapshot.create({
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
  });

  return NextResponse.json({
    ...snapshot,
    totalOwed: toNum(snapshot.totalOwed),
  });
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
