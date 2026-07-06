/**
 * VA trend alerts — list query, serializer, read/dismiss mutations.
 * Server-only. Scoped to brandId + current VA team members.
 */
import { prisma } from "@/lib/prisma";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { VA_ROLE } from "@/lib/va/auth";
import { TREND_ALERT_GROUP } from "./catalog";
import type {
  VaTrendAlertDTO,
  VaTrendAlertListResponse,
  VaTrendAlertType,
  TrendAlertSeverity,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const ALERT_VISIBILITY_DAYS = 14;
export const ALERT_MAX_LIMIT = 50;
export const ALERT_DEFAULT_LIMIT = 20;
export const SNOOZE_DEFAULT_DAYS = 7;
export const SNOOZE_MIN_DAYS = 1;
export const SNOOZE_MAX_DAYS = 30;

export interface ListVaAlertsParams {
  status: "unread" | "all";
  group: "all" | "wins" | "needs-attention";
  vaId?: string;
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

function memberScope(brandId: string) {
  return {
    va: {
      teamMemberships: {
        some: { brandId, role: VA_ROLE },
      },
    },
  };
}

export async function listVaTrendAlerts(
  brandId: string,
  params: ListVaAlertsParams,
  now: Date = new Date(),
): Promise<VaTrendAlertListResponse> {
  const limit = Math.min(ALERT_MAX_LIMIT, Math.max(1, params.limit));
  const page = Math.max(1, params.page);
  const visibleSince = new Date(now.getTime() - ALERT_VISIBILITY_DAYS * DAY_MS);
  const scope = memberScope(brandId);

  const where = {
    brandId,
    ...scope,
    lastTriggeredAt: { gte: visibleSince },
    ...(params.vaId ? { vaId: params.vaId } : {}),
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
    prisma.vaTrendAlert.findMany({
      where,
      select: {
        id: true,
        vaId: true,
        alertType: true,
        severity: true,
        title: true,
        message: true,
        context: true,
        readAt: true,
        dismissedAt: true,
        lastTriggeredAt: true,
        createdAt: true,
        va: { select: { name: true, image: true } },
      },
      orderBy: [{ lastTriggeredAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.vaTrendAlert.count({ where }),
    prisma.vaTrendAlert.count({
      where: {
        brandId,
        ...scope,
        lastTriggeredAt: { gte: visibleSince },
        readAt: null,
        dismissedAt: null,
      },
    }),
  ]);

  const alerts: VaTrendAlertDTO[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      vaId: r.vaId,
      vaName: r.va.name,
      vaImage: await resolveDisplayImage(r.va.image),
      alertType: r.alertType as VaTrendAlertType,
      severity: r.severity as TrendAlertSeverity,
      group:
        TREND_ALERT_GROUP[r.alertType as VaTrendAlertType] ??
        "NEEDS_ATTENTION",
      title: r.title,
      message: r.message,
      context: (r.context ?? null) as VaTrendAlertDTO["context"],
      readAt: r.readAt ? r.readAt.toISOString() : null,
      dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
      lastTriggeredAt: r.lastTriggeredAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
  );

  return { alerts, unreadCount, total, page, limit };
}

export async function markVaTrendAlertRead(
  brandId: string,
  alertId: string,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.vaTrendAlert.findFirst({
    where: { id: alertId, brandId, ...memberScope(brandId) },
    select: { id: true, readAt: true },
  });
  if (!row) return "not-found";
  if (row.readAt) return "ok";

  await prisma.vaTrendAlert.update({
    where: { id: row.id },
    data: { readAt: now },
  });
  return "ok";
}

export async function dismissVaTrendAlert(
  brandId: string,
  alertId: string,
  snoozeDays: number = SNOOZE_DEFAULT_DAYS,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.vaTrendAlert.findFirst({
    where: { id: alertId, brandId, ...memberScope(brandId) },
    select: { id: true, dismissedAt: true, cooldownUntil: true },
  });
  if (!row) return "not-found";
  if (row.dismissedAt) return "ok";

  const snoozeUntil = new Date(now.getTime() + snoozeDays * DAY_MS);
  await prisma.vaTrendAlert.update({
    where: { id: row.id },
    data: {
      dismissedAt: now,
      cooldownUntil:
        row.cooldownUntil > snoozeUntil ? row.cooldownUntil : snoozeUntil,
    },
  });
  return "ok";
}
