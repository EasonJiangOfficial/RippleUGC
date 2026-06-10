import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createPayCycle } from "@/lib/pay-cycle-service";
import {
  CUSTOM_CYCLE_MAX_DAYS,
  customCycleTooLong,
} from "@/lib/pay-cycle-dates";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";

/**
 * A creator's payout state for a given cycle, derived from the matching
 * Payment row (joined on payCycleId + creatorId). "PAID" means money has
 * actually left (SENT or CONFIRMED) — those entries are NOT counted in the
 * cycle's "total owed". Everything else is still owed.
 */
type PayoutStatus = "PAID" | "PENDING" | "APPROVED" | "FAILED" | "UNPAID";

/** A payout counts as settled (not owed) once it is SENT or CONFIRMED. */
function isSettled(status: string): boolean {
  return status === "SENT" || status === "CONFIRMED";
}

/** Map a raw Payment.status to the creator-facing payout status. */
function toPayoutStatus(paymentStatus: string | undefined): PayoutStatus {
  if (!paymentStatus) return "UNPAID";
  if (isSettled(paymentStatus)) return "PAID";
  if (paymentStatus === "PENDING") return "PENDING";
  if (paymentStatus === "APPROVED") return "APPROVED";
  if (paymentStatus === "FAILED") return "FAILED";
  return "UNPAID";
}

/**
 * Serialize a PayCycle (optionally with entries) — Decimal money columns
 * become plain numbers so the JSON response is client-safe (audit P1-8).
 *
 * `paymentStatusByCreator` maps `${payCycleId}:${creatorId}` → Payment.status
 * so each entry can carry its payout status, and so we can compute `totalOwed`
 * (the sum of entry.totalPay whose creator has NO settled payout yet).
 */
function serializePayCycle<
  T extends {
    id: string;
    totalAmount: unknown;
    entries?: {
      creatorId: string;
      basePay: unknown;
      bonusPay: unknown;
      cpmPay?: unknown;
      totalPay: unknown;
    }[];
  },
>(pc: T, paymentStatusByCreator: Map<string, string>) {
  const entries = pc.entries
    ? pc.entries.map((e) => {
        const rawStatus = paymentStatusByCreator.get(`${pc.id}:${e.creatorId}`);
        const totalPay = toNum(e.totalPay as Parameters<typeof toNum>[0]);
        return {
          ...e,
          basePay: toNum(e.basePay as Parameters<typeof toNum>[0]),
          bonusPay: toNum(e.bonusPay as Parameters<typeof toNum>[0]),
          // CPM earnings line (0 for pre-CPM entries; `?? 0` keeps old
          // fixtures/rows without the column serializing cleanly).
          cpmPay: toNum((e.cpmPay ?? 0) as Parameters<typeof toNum>[0]),
          totalPay,
          payoutStatus: toPayoutStatus(rawStatus),
        };
      })
    : undefined;

  // "Total owed" for this cycle = sum of each creator's totalPay where their
  // payout has NOT settled (no SENT/CONFIRMED Payment). When no entries are
  // computed yet (an OPEN cycle never recalculated), fall back to the cycle's
  // totalAmount so the brand still sees an obligation figure.
  let totalOwed = 0;
  if (entries) {
    totalOwed = entries.reduce(
      (sum, e) => (e.payoutStatus === "PAID" ? sum : sum + e.totalPay),
      0,
    );
  }

  return {
    ...pc,
    totalAmount: toNum(pc.totalAmount as Parameters<typeof toNum>[0]),
    totalOwed,
    ...(entries ? { entries } : {}),
  };
}

// Reject strings that don't parse to a real date — an Invalid Date sneaking
// past zod used to surface as a Prisma 500 instead of a clean 400.
const dateString = z
  .string()
  .transform((s) => new Date(s))
  .refine((d) => !Number.isNaN(d.getTime()), { message: "Invalid date" });

const createSchema = z.object({
  campaignId: z.string().min(1),
  // CUSTOM = a one-off cycle with an explicit brand-picked window. It never
  // auto-rolls over (Campaign.payCycleFrequency stays preset-only); when it
  // closes, the brand creates the next cycle by hand.
  frequency: z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY", "CUSTOM"]),
  periodStart: dateString,
  periodEnd: dateString,
});

async function requireBrandAccess(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") return false;
  return true;
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const isBrand = await requireBrandAccess(userId!);
  if (!isBrand) {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

  const campaignId = req.nextUrl.searchParams.get("campaignId");

  const payCycles = await prisma.payCycle.findMany({
    where: {
      brandId: userId!,
      ...(campaignId ? { campaignId } : {}),
    },
    include: {
      campaign: { select: { name: true, color: true } },
      entries: {
        include: { creator: { select: { name: true, image: true } } },
      },
    },
    orderBy: { periodEnd: "desc" },
  });

  // Pull the Payment rows for these cycles in ONE query so each entry can carry
  // its payout status (and so the per-cycle "total owed" excludes already-paid
  // creators). closePayCycle creates a Payment keyed on (payCycleId, creatorId);
  // we join on that pair. Only cycles with an id are queryable.
  const cycleIds = payCycles.map((c) => c.id);
  const payments = cycleIds.length === 0
    ? []
    : await prisma.payment.findMany({
        where: { brandId: userId!, payCycleId: { in: cycleIds } },
        select: { payCycleId: true, creatorId: true, status: true },
      });

  // Map `${payCycleId}:${creatorId}` → status. A (payCycleId, creatorId) pair
  // is unique among non-null-payCycle rows (partial unique index), so the last
  // write here is deterministic.
  const paymentStatusByCreator = new Map<string, string>();
  for (const p of payments) {
    if (p.payCycleId) {
      paymentStatusByCreator.set(`${p.payCycleId}:${p.creatorId}`, p.status);
    }
  }

  return NextResponse.json(
    payCycles.map((c) => serializePayCycle(c, paymentStatusByCreator)),
  );
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const isBrand = await requireBrandAccess(userId!);
  if (!isBrand) {
    return NextResponse.json({ error: "Brand access required" }, { status: 403 });
  }

  // COMMUNITY orgs are metrics-only — no pay-cycle creation.
  const communityBlocked = await blockIfCommunityOrg(userId!);
  if (communityBlocked) return communityBlocked;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { campaignId, frequency, periodStart, periodEnd } = parsed.data;

  if (periodEnd <= periodStart) {
    return NextResponse.json({ error: "Period end must be after period start" }, { status: 400 });
  }

  // Length cap applies to CUSTOM only — preset creation behavior is unchanged
  // (a preset cycle could always be created with any explicit window).
  if (frequency === "CUSTOM" && customCycleTooLong(periodStart, periodEnd)) {
    return NextResponse.json(
      {
        error: `Custom cycles can span at most ${CUSTOM_CYCLE_MAX_DAYS} days`,
      },
      { status: 400 },
    );
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { brandId: true },
  });

  if (!campaign || campaign.brandId !== userId!) {
    return NextResponse.json({ error: "Campaign not found or access denied" }, { status: 404 });
  }

  // Existing invariant, applied to every frequency including CUSTOM: a new
  // cycle must not overlap an OPEN cycle of the same campaign. Overlap with
  // CLOSED/PAID cycles is (and stays) allowed.
  const overlapping = await prisma.payCycle.findFirst({
    where: {
      campaignId,
      status: "OPEN",
      periodStart: { lte: periodEnd },
      periodEnd: { gte: periodStart },
    },
  });

  if (overlapping) {
    return NextResponse.json({ error: "An overlapping open pay cycle exists" }, { status: 409 });
  }

  const payCycle = await createPayCycle({
    campaignId,
    brandId: userId!,
    frequency,
    periodStart,
    periodEnd,
  });

  // A freshly created cycle has no entries and no payments yet — pass an empty
  // status map so totalOwed serializes to 0.
  return NextResponse.json(serializePayCycle(payCycle, new Map()), {
    status: 201,
  });
}
