/**
 * Campaign pace alerts — persistence planner + thin executor (mirrors
 * editor-trends/va-trends). Two-layer dedupe: composite-unique upsert +
 * cooldownUntil skip-with-zero-writes.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TREND_ALERT_INVERSE } from "./catalog";
import type { CandidateCampaignAlert } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ExistingCampaignTrendAlertRow {
  id: string;
  campaignId: string;
  alertType: string;
  period: string;
  cooldownUntil: Date;
  dismissedAt: Date | null;
}

export interface PlannedCampaignUpsert {
  candidate: CandidateCampaignAlert;
  cooldownUntil: Date;
}

export interface CampaignTrendWritePlan {
  upserts: PlannedCampaignUpsert[];
  autoDismissIds: string[];
  skippedInCooldown: number;
}

function rowKey(campaignId: string, alertType: string, period: string): string {
  return `${campaignId}\0${alertType}\0${period}`;
}

function candidateStrength(c: CandidateCampaignAlert): number {
  for (const key of ["publishedCount", "expectedCount", "dailyVideos"] as const) {
    const v = c.context[key];
    if (typeof v === "number" && Number.isFinite(v)) return Math.abs(v);
  }
  return 0;
}

function dedupeCandidates(
  candidates: readonly CandidateCampaignAlert[],
): CandidateCampaignAlert[] {
  const strongest = new Map<string, CandidateCampaignAlert>();
  for (const c of candidates) {
    const key = rowKey(c.campaignId, c.alertType, c.period);
    const prev = strongest.get(key);
    if (!prev || candidateStrength(c) > candidateStrength(prev)) {
      strongest.set(key, c);
    }
  }
  return [...strongest.values()];
}

export function planWrites(
  existingRows: readonly ExistingCampaignTrendAlertRow[],
  candidates: readonly CandidateCampaignAlert[],
  now: Date,
): CampaignTrendWritePlan {
  const byKey = new Map<string, ExistingCampaignTrendAlertRow>();
  for (const r of existingRows) {
    byKey.set(rowKey(r.campaignId, r.alertType, r.period), r);
  }

  const upserts: PlannedCampaignUpsert[] = [];
  const autoDismissIds: string[] = [];
  let skippedInCooldown = 0;

  for (const c of dedupeCandidates(candidates)) {
    const inverseType = TREND_ALERT_INVERSE[c.alertType];
    if (inverseType) {
      const opposite = byKey.get(rowKey(c.campaignId, inverseType, c.period));
      if (opposite && opposite.dismissedAt === null) {
        autoDismissIds.push(opposite.id);
      }
    }

    const existing = byKey.get(rowKey(c.campaignId, c.alertType, c.period));
    if (existing && now < existing.cooldownUntil) {
      skippedInCooldown += 1;
      continue;
    }

    upserts.push({
      candidate: c,
      cooldownUntil: new Date(now.getTime() + c.cooldownDays * DAY_MS),
    });
  }

  return { upserts, autoDismissIds, skippedInCooldown };
}

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

export async function executeTrendWritePlan(
  brandId: string,
  plan: CampaignTrendWritePlan,
  now: Date,
): Promise<{
  upserted: number;
  autoDismissed: number;
  fired: CandidateCampaignAlert[];
}> {
  let upserted = 0;
  const fired: CandidateCampaignAlert[] = [];

  for (const { candidate, cooldownUntil } of plan.upserts) {
    const snapshot = {
      severity: candidate.severity,
      title: candidate.title,
      message: candidate.message,
      context: candidate.context,
      cooldownUntil,
      lastTriggeredAt: now,
    };

    const updated = await prisma.campaignTrendAlert.updateMany({
      where: {
        brandId,
        campaignId: candidate.campaignId,
        alertType: candidate.alertType,
        period: candidate.period,
        cooldownUntil: { lte: now },
      },
      data: { ...snapshot, readAt: null, dismissedAt: null },
    });
    if (updated.count > 0) {
      upserted += 1;
      fired.push(candidate);
      continue;
    }

    try {
      await prisma.campaignTrendAlert.create({
        data: {
          brandId,
          campaignId: candidate.campaignId,
          alertType: candidate.alertType,
          period: candidate.period,
          ...snapshot,
        },
      });
      upserted += 1;
      fired.push(candidate);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }

  let autoDismissed = 0;
  if (plan.autoDismissIds.length > 0) {
    const res = await prisma.campaignTrendAlert.updateMany({
      where: {
        id: { in: plan.autoDismissIds },
        brandId,
        dismissedAt: null,
      },
      data: { dismissedAt: now },
    });
    autoDismissed = res.count;
  }

  return { upserted, autoDismissed, fired };
}
