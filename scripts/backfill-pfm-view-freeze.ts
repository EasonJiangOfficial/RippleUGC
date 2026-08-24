/**
 * Retroactive Post-for-Me view freeze.
 *
 * WHAT THIS IS
 * ────────────
 * Forward-looking freeze shipped in PR #1508 (`lib/providers/post-for-me.ts`).
 * New syncs honour the window. This script stamps `viewsFrozen = true` on
 * posts that were ALREADY view-synced past their EFFECTIVE window, so those
 * rows stop counting without waiting for the next sync.
 *
 * THE WINDOW IS PER POST, NOT FLAT 14
 * ───────────────────────────────────
 *     effectiveWindow = Campaign.viewFreezeDays ?? SiteSettings.viewFreezeDays
 *
 * Owner ruling 2026-08-24: freeze posts already synced past day 14, EXCEPT
 * keep the per-campaign overrides. A post in a 60-day campaign synced on
 * day 30 is INSIDE its window and must NOT be frozen. The 18,550 figure is
 * the FLAT-14 overestimate; this script re-measures against the effective
 * window and prints the corrected count.
 *
 * Resolution is the shared helper (`resolveViewFreezeDays` →
 * `lib/view-freeze-defaults.ts`). This file does not declare its own default.
 *
 * WHAT THE WRITE DOES (AND DOES NOT)
 * ──────────────────────────────────
 * `--apply` sets `viewsFrozen = true` only. It does NOT rewind `viewCount`
 * and does NOT touch `viewsSyncedAt`. That matches the live sync freeze:
 * the stored count is locked; future growth stops counting toward pay.
 *
 * The earnings number printed is the current CPM on the freeze set — the
 * view-dependent pay that STOPS GROWING. It is not money clawed back.
 * Rows with `excludeFromEarnings` or a `manualEarningsOverride` still freeze
 * (so a later un-exclude cannot resume counting) but contribute $0 to that
 * CPM total.
 *
 * ── DRY RUN IS THE DEFAULT AND IS GENUINELY READ-ONLY ─────────────────────
 * Without `--apply` this process issues SELECTs only — no UPDATE. Dump every
 * affected row, then re-run with `--apply`.
 *
 *   Dry run (default, zero writes):
 *     node --env-file=.env.local --import tsx scripts/backfill-pfm-view-freeze.ts
 *
 *   Apply:
 *     node --env-file=.env.local --import tsx scripts/backfill-pfm-view-freeze.ts --apply
 *
 * Production is read-only for agents. The owner runs `--apply`.
 */
import { Prisma, PrismaClient } from "@prisma/client";
import { boundedDatasourcesFromEnv } from "@/lib/prisma-pool-bound";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";
import { computeCpmPay, type CpmTier } from "@/lib/pay-cpm";
import { toNum, toNumOrNull } from "@/lib/money";

const MS_PER_DAY = 86_400_000;
const APPLY_BATCH = 200;

/** One PlatformPost as this script reads it. */
export interface FreezeCandidateRow {
  id: string;
  platformPostId: string;
  platform: string;
  postedAt: Date;
  viewsSyncedAt: Date | null;
  viewCount: number;
  viewsFrozen: boolean;
  excludeFromEarnings: boolean;
  manualEarningsOverride: number | null;
  cpmRateSnapshot: number | null;
  cpmViewUnitSnapshot: number;
  cpmCapViewsSnapshot: number | null;
  cpmTiersSnapshot: CpmTier[] | null;
  cpmMinViewsSnapshot: number | null;
  campaignId: string | null;
  campaignName: string | null;
  campaignViewFreezeDays: number | null;
}

export type FreezeSkipReason =
  | "already-frozen"
  | "never-synced"
  | "inside-window";

export interface FreezeDecision {
  row: FreezeCandidateRow;
  effectiveWindowDays: number;
  freeze: boolean;
  reason: "synced-past-window" | FreezeSkipReason;
  /** Whole days from postedAt to viewsSyncedAt; null when never synced. */
  daysAtSync: number | null;
  /** Current CPM on this row, or 0 when it does not count toward the delta. */
  cpmDollars: number;
}

export interface FreezePlan {
  freeze: FreezeDecision[];
  skip: FreezeDecision[];
  /** Posts that would freeze under a flat 14-day window (the overestimate). */
  flat14Count: number;
  /** freeze.length — the corrected count. */
  freezeCount: number;
  /** Synced past flat 14, but kept live by a longer campaign override. */
  sparedByOverrideCount: number;
  /**
   * Current CPM on the freeze set. Freeze locks this (does not rewind).
   * Future view growth on these posts stops counting toward pay.
   */
  cpmPayLockedDollars: number;
}

/**
 * True when `asOf` is later than `postedAt` plus `effectiveDays` days.
 * Matches the original production measurement (`viewsSyncedAt > postedAt +
 * interval 'N days'`), not calendar-truncation.
 */
export function isSyncedPastEffectiveWindow(
  postedAt: Date,
  asOf: Date | null | undefined,
  effectiveDays: number,
): boolean {
  if (!asOf) return false;
  if (!Number.isFinite(effectiveDays) || effectiveDays < 1) return false;
  return asOf.getTime() - postedAt.getTime() > effectiveDays * MS_PER_DAY;
}

/** Whole days from postedAt to asOf, floored. Null when asOf is missing. */
export function daysAtSync(
  postedAt: Date,
  asOf: Date | null | undefined,
): number | null {
  if (!asOf) return null;
  return Math.floor((asOf.getTime() - postedAt.getTime()) / MS_PER_DAY);
}

/**
 * Current CPM for one row from its snapshot. Zero when the row is excluded
 * from earnings, has a manual override (that override is the truth), or has
 * no CPM component.
 */
export function cpmDollarsForRow(row: FreezeCandidateRow): number {
  if (row.excludeFromEarnings) return 0;
  if (row.manualEarningsOverride !== null) return 0;
  return toNum(
    computeCpmPay(row.viewCount, {
      ratePerUnit: row.cpmRateSnapshot,
      viewUnit: row.cpmViewUnitSnapshot,
      capViews: row.cpmCapViewsSnapshot,
      tiers: row.cpmTiersSnapshot,
      minViews: row.cpmMinViewsSnapshot,
    }),
  );
}

/**
 * Decide which rows freeze. PURE — every risk in the script lives here.
 *
 * A row freezes only when it has already been view-synced past its own
 * effective window. Age-past-window rows that have not been synced past it
 * are left for the live path (PR #1508).
 */
export function planViewFreezeBackfill(
  rows: FreezeCandidateRow[],
  siteViewFreezeDays: number | null | undefined,
): FreezePlan {
  const freeze: FreezeDecision[] = [];
  const skip: FreezeDecision[] = [];
  let flat14Count = 0;
  let sparedByOverrideCount = 0;
  let cpmSum = new Prisma.Decimal(0);

  for (const row of rows) {
    const effectiveWindowDays = resolveViewFreezeDays(
      row.campaignViewFreezeDays,
      siteViewFreezeDays,
    );
    const syncedPastEffective = isSyncedPastEffectiveWindow(
      row.postedAt,
      row.viewsSyncedAt,
      effectiveWindowDays,
    );
    const syncedPastFlat14 = isSyncedPastEffectiveWindow(
      row.postedAt,
      row.viewsSyncedAt,
      DEFAULT_VIEW_FREEZE_DAYS,
    );
    if (syncedPastFlat14) flat14Count += 1;

    let reason: FreezeDecision["reason"];
    let shouldFreeze = false;
    if (row.viewsFrozen) {
      reason = "already-frozen";
    } else if (!row.viewsSyncedAt) {
      reason = "never-synced";
    } else if (!syncedPastEffective) {
      reason = "inside-window";
      if (syncedPastFlat14) sparedByOverrideCount += 1;
    } else {
      reason = "synced-past-window";
      shouldFreeze = true;
    }

    const decision: FreezeDecision = {
      row,
      effectiveWindowDays,
      freeze: shouldFreeze,
      reason,
      daysAtSync: daysAtSync(row.postedAt, row.viewsSyncedAt),
      cpmDollars: shouldFreeze ? cpmDollarsForRow(row) : 0,
    };

    if (shouldFreeze) {
      freeze.push(decision);
      cpmSum = cpmSum.add(new Prisma.Decimal(decision.cpmDollars));
    } else {
      skip.push(decision);
    }
  }

  return {
    freeze,
    skip,
    flat14Count,
    freezeCount: freeze.length,
    sparedByOverrideCount,
    cpmPayLockedDollars: toNum(cpmSum.toDecimalPlaces(2)),
  };
}

function formatMoney(n: number): string {
  return `$${n.toFixed(2)}`;
}

function dumpDecision(d: FreezeDecision): string {
  const tag = d.freeze ? "FREEZE" : `SKIP ${d.reason}`;
  const campaign = d.row.campaignName
    ? `${d.row.campaignName} (${d.row.campaignId ?? "-"})`
    : `no-campaign (${d.row.campaignId ?? "-"})`;
  return (
    `${tag} id=${d.row.id} platform=${d.row.platform} ` +
    `post=${d.row.platformPostId} campaign=${campaign} ` +
    `window=${d.effectiveWindowDays} syncedDay=${d.daysAtSync ?? "-"} ` +
    `views=${d.row.viewCount} cpm=${formatMoney(d.cpmDollars)}`
  );
}

function asCpmTiers(value: Prisma.JsonValue | null): CpmTier[] | null {
  if (!Array.isArray(value)) return null;
  return value as unknown as CpmTier[];
}

async function loadRows(prisma: PrismaClient): Promise<{
  siteViewFreezeDays: number | null;
  rows: FreezeCandidateRow[];
}> {
  const [settings, posts] = await Promise.all([
    prisma.siteSettings.findUnique({
      where: { id: "default" },
      select: { viewFreezeDays: true },
    }),
    prisma.platformPost.findMany({
      where: {
        viewsFrozen: false,
        viewsSyncedAt: { not: null },
        connectedAccount: { provider: "POST_FOR_ME" },
      },
      select: {
        id: true,
        platformPostId: true,
        platform: true,
        postedAt: true,
        viewsSyncedAt: true,
        viewCount: true,
        viewsFrozen: true,
        excludeFromEarnings: true,
        manualEarningsOverride: true,
        cpmRateSnapshot: true,
        cpmViewUnitSnapshot: true,
        cpmCapViewsSnapshot: true,
        cpmTiersSnapshot: true,
        cpmMinViewsSnapshot: true,
        connectedAccount: {
          select: {
            campaign: {
              select: {
                id: true,
                name: true,
                viewFreezeDays: true,
              },
            },
          },
        },
      },
    }),
  ]);

  const rows: FreezeCandidateRow[] = posts.map((p) => ({
    id: p.id,
    platformPostId: p.platformPostId,
    platform: p.platform,
    postedAt: p.postedAt,
    viewsSyncedAt: p.viewsSyncedAt,
    viewCount: p.viewCount,
    viewsFrozen: p.viewsFrozen,
    excludeFromEarnings: p.excludeFromEarnings,
    manualEarningsOverride: toNumOrNull(p.manualEarningsOverride),
    cpmRateSnapshot: toNumOrNull(p.cpmRateSnapshot),
    cpmViewUnitSnapshot: p.cpmViewUnitSnapshot,
    cpmCapViewsSnapshot: p.cpmCapViewsSnapshot,
    cpmTiersSnapshot: asCpmTiers(p.cpmTiersSnapshot),
    cpmMinViewsSnapshot: p.cpmMinViewsSnapshot,
    campaignId: p.connectedAccount.campaign?.id ?? null,
    campaignName: p.connectedAccount.campaign?.name ?? null,
    campaignViewFreezeDays: p.connectedAccount.campaign?.viewFreezeDays ?? null,
  }));

  return {
    siteViewFreezeDays: settings?.viewFreezeDays ?? null,
    rows,
  };
}

async function applyFreeze(
  prisma: PrismaClient,
  ids: string[],
): Promise<number> {
  let done = 0;
  for (let i = 0; i < ids.length; i += APPLY_BATCH) {
    const batch = ids.slice(i, i + APPLY_BATCH);
    const result = await prisma.platformPost.updateMany({
      where: { id: { in: batch }, viewsFrozen: false },
      data: { viewsFrozen: true },
    });
    done += result.count;
  }
  return done;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const apply = argv.includes("--apply");
  const prisma = new PrismaClient(boundedDatasourcesFromEnv());

  try {
    console.log(
      apply
        ? "MODE: APPLY — this will write viewsFrozen = true."
        : "MODE: DRY RUN — SELECTs only, nothing is written. Re-run with --apply.",
    );

    const { siteViewFreezeDays, rows } = await loadRows(prisma);
    const plan = planViewFreezeBackfill(rows, siteViewFreezeDays);

    // DUMP EVERYTHING BEFORE TOUCHING ANYTHING.
    for (const d of plan.freeze) {
      console.log(dumpDecision(d));
    }
    const spared = plan.skip.filter((d) => d.reason === "inside-window");
    for (const d of spared) {
      if (
        isSyncedPastEffectiveWindow(
          d.row.postedAt,
          d.row.viewsSyncedAt,
          DEFAULT_VIEW_FREEZE_DAYS,
        )
      ) {
        console.log(dumpDecision(d));
      }
    }

    const byWindow = new Map<number, number>();
    for (const d of plan.freeze) {
      byWindow.set(
        d.effectiveWindowDays,
        (byWindow.get(d.effectiveWindowDays) ?? 0) + 1,
      );
    }

    console.log("");
    console.log(`siteViewFreezeDays        : ${siteViewFreezeDays ?? "(unset → shared default)"}`);
    console.log(`candidates read           : ${rows.length}`);
    console.log(`flat-14 (overestimate)    : ${plan.flat14Count}`);
    console.log(`spared by override        : ${plan.sparedByOverrideCount}`);
    console.log(
      `corrected freeze count    : ${plan.freezeCount}` +
        ` (${[...byWindow].map(([k, v]) => `window ${k} → ${v}`).join(", ") || "none"})`,
    );
    console.log(
      `CPM locked (stops growing): ${formatMoney(plan.cpmPayLockedDollars)}`,
    );
    console.log(
      "Freeze does not rewind viewCount. Current pay stays; future views stop counting.",
    );

    if (!apply) {
      console.log("\nDRY RUN — nothing was written. Re-run with --apply.");
      return;
    }

    const written = await applyFreeze(
      prisma,
      plan.freeze.map((d) => d.row.id),
    );
    console.log(`applied: viewsFrozen = true on ${written} row(s)`);
  } finally {
    await prisma.$disconnect();
  }
}

// Ends-with, not includes: the test file is named
// `backfill-pfm-view-freeze.test.ts` and must never start a live run.
if (process.argv[1]?.endsWith("backfill-pfm-view-freeze.ts")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
