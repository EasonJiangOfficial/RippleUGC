/**
 * Campaign pace alerts — list query, serializer, read/dismiss mutations.
 * Server-only. Scoped to brandId; the campaign must still belong to this
 * brand (defense in depth — mirrors the "current membership" scope creator/
 * editor/va-trends use, applied here to campaign ownership instead).
 */
import { prisma } from "@/lib/prisma";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { TREND_ALERT_GROUP } from "./catalog";
import type {
  CampaignTrendAlertDTO,
  CampaignTrendAlertListResponse,
  CampaignTrendAlertType,
  TrendAlertSeverity,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const ALERT_VISIBILITY_DAYS = 14;
export const ALERT_MAX_LIMIT = 50;
export const ALERT_DEFAULT_LIMIT = 20;
export const SNOOZE_DEFAULT_DAYS = 7;
export const SNOOZE_MIN_DAYS = 1;
export const SNOOZE_MAX_DAYS = 30;

export interface ListCampaignAlertsParams {
  status: "unread" | "all";
  group: "all" | "wins" | "needs-attention";
  campaignId?: string;
  page: number;
  limit: number;
  includeDismissed: boolean;
}

function typesForGroup(group: "wins" | "needs-attention"): string[] {
  const want = group === "wins" ? "WINS" : "NEEDS_ATTENTION";
  return Object.entries(TREND_ALERT_GROUP)
    .filter(([, g]) => g === want)
    .map(([t]) => t);
}

function ownerScope(brandId: string) {
  return { campaign: { brandId } };
}

export async function listCampaignTrendAlerts(
  brandId: string,
  params: ListCampaignAlertsParams,
  now: Date = new Date(),
): Promise<CampaignTrendAlertListResponse> {
  const limit = Math.min(ALERT_MAX_LIMIT, Math.max(1, params.limit));
  const page = Math.max(1, params.page);
  const visibleSince = new Date(now.getTime() - ALERT_VISIBILITY_DAYS * DAY_MS);
  const scope = ownerScope(brandId);

  const where = {
    brandId,
    ...scope,
    lastTriggeredAt: { gte: visibleSince },
    ...(params.campaignId ? { campaignId: params.campaignId } : {}),
    ...(params.group !== "all"
      ? { alertType: { in: typesForGroup(params.group) } }
      : {}),
    ...(params.status === "unread"
      ? { readAt: null, dismissedAt: null }
      : params.includeDismissed
        ? {}
        : { dismissedAt: null }),
  };

  const [rows, total, unreadCount] = await Promise.all([
    prisma.campaignTrendAlert.findMany({
      where,
      select: {
        id: true,
        campaignId: true,
        alertType: true,
        severity: true,
        title: true,
        message: true,
        context: true,
        readAt: true,
        dismissedAt: true,
        lastTriggeredAt: true,
        createdAt: true,
        campaign: { select: { name: true, logo: true, userId: true } },
      },
      orderBy: [{ lastTriggeredAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.campaignTrendAlert.count({ where }),
    prisma.campaignTrendAlert.count({
      where: {
        brandId,
        ...scope,
        lastTriggeredAt: { gte: visibleSince },
        readAt: null,
        dismissedAt: null,
      },
    }),
  ]);

  const alerts: CampaignTrendAlertDTO[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      campaignId: r.campaignId,
      campaignName: r.campaign.name,
      campaignImage: await resolveDisplayImage(r.campaign.logo),
      creatorId: r.campaign.userId,
      alertType: r.alertType as CampaignTrendAlertType,
      severity: r.severity as TrendAlertSeverity,
      group:
        TREND_ALERT_GROUP[r.alertType as CampaignTrendAlertType] ??
        "NEEDS_ATTENTION",
      title: r.title,
      message: r.message,
      context: (r.context ?? null) as CampaignTrendAlertDTO["context"],
      readAt: r.readAt ? r.readAt.toISOString() : null,
      dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
      lastTriggeredAt: r.lastTriggeredAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
  );

  return { alerts, unreadCount, total, page, limit };
}

export async function markCampaignTrendAlertRead(
  brandId: string,
  alertId: string,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.campaignTrendAlert.findFirst({
    where: { id: alertId, brandId, ...ownerScope(brandId) },
    select: { id: true, readAt: true },
  });
  if (!row) return "not-found";
  if (row.readAt) return "ok";

  await prisma.campaignTrendAlert.update({
    where: { id: row.id },
    data: { readAt: now },
  });
  return "ok";
}

export async function dismissCampaignTrendAlert(
  brandId: string,
  alertId: string,
  snoozeDays: number = SNOOZE_DEFAULT_DAYS,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.campaignTrendAlert.findFirst({
    where: { id: alertId, brandId, ...ownerScope(brandId) },
    select: { id: true, dismissedAt: true, cooldownUntil: true },
  });
  if (!row) return "not-found";
  if (row.dismissedAt) return "ok";

  const snoozeUntil = new Date(now.getTime() + snoozeDays * DAY_MS);
  await prisma.campaignTrendAlert.update({
    where: { id: row.id },
    data: {
      dismissedAt: now,
      cooldownUntil:
        row.cooldownUntil > snoozeUntil ? row.cooldownUntil : snoozeUntil,
    },
  });
  return "ok";
}
