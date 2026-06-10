/**
 * Creator trend alerts — shared list query, serializer, and read/dismiss
 * mutations for BOTH org surfaces (`/api/brand/alerts`, `/api/community/alerts`).
 *
 * Server-only (imports prisma). Every function is keyed on the
 * session-resolved `brandId` (a community's org id IS its brandId — R6), so a
 * row can never be read or mutated across orgs (no IDOR); a foreign id looks
 * exactly like a missing one (404, no existence leak). List queries are
 * additionally scoped to CURRENT BrandMembership members — a removed
 * creator's alerts disappear from view (and from the unread badge) at once.
 *
 * Money-free: rows were computed money-free at write time and this module
 * selects no pay columns.
 */
import { prisma } from "@/lib/prisma";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { TREND_ALERT_GROUP } from "./catalog";
import type {
  CreatorTrendAlertDTO,
  CreatorTrendAlertListResponse,
  CreatorTrendAlertType,
  TrendAlertSeverity,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Stale alerts age out of view after 14 days (R10) — no cleanup cron needed. */
export const ALERT_VISIBILITY_DAYS = 14;
/** Page-size clamp. */
export const ALERT_MAX_LIMIT = 50;
export const ALERT_DEFAULT_LIMIT = 20;
/** Dismiss snooze bounds (days). */
export const SNOOZE_DEFAULT_DAYS = 7;
export const SNOOZE_MIN_DAYS = 1;
export const SNOOZE_MAX_DAYS = 30;

export interface ListAlertsParams {
  status: "unread" | "all";
  group: "all" | "wins" | "needs-attention";
  creatorId?: string;
  page: number;
  limit: number;
  includeDismissed: boolean;
}

/** Alert types belonging to a UI group filter. */
function typesForGroup(group: "wins" | "needs-attention"): string[] {
  const want = group === "wins" ? "WINS" : "NEEDS_ATTENTION";
  return Object.entries(TREND_ALERT_GROUP)
    .filter(([, g]) => g === want)
    .map(([t]) => t);
}

/**
 * List an org's alerts, newest-first, with the 14-day visibility window and
 * the org-wide unread badge count (the badge ignores the group/creator/status
 * filters — it is the SAME number everywhere in the UI).
 */
export async function listCreatorTrendAlerts(
  brandId: string,
  params: ListAlertsParams,
  now: Date = new Date(),
): Promise<CreatorTrendAlertListResponse> {
  const limit = Math.min(ALERT_MAX_LIMIT, Math.max(1, params.limit));
  const page = Math.max(1, params.page);
  const visibleSince = new Date(now.getTime() - ALERT_VISIBILITY_DAYS * DAY_MS);

  // Membership scope: only CURRENT BrandMembership members' alerts are
  // visible — removing a creator from the org makes their alerts vanish from
  // every list (and from the unread badge) immediately, even though the rows
  // persist until ageout.
  const memberScope = {
    creator: { creatorMemberships: { some: { brandId } } },
  };

  const where = {
    brandId,
    ...memberScope,
    lastTriggeredAt: { gte: visibleSince },
    ...(params.creatorId ? { creatorId: params.creatorId } : {}),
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
    prisma.creatorTrendAlert.findMany({
      where,
      select: {
        id: true,
        creatorId: true,
        alertType: true,
        severity: true,
        title: true,
        message: true,
        context: true,
        readAt: true,
        dismissedAt: true,
        lastTriggeredAt: true,
        createdAt: true,
        creator: { select: { name: true, image: true } },
      },
      orderBy: [{ lastTriggeredAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.creatorTrendAlert.count({ where }),
    prisma.creatorTrendAlert.count({
      where: {
        brandId,
        ...memberScope,
        lastTriggeredAt: { gte: visibleSince },
        readAt: null,
        dismissedAt: null,
      },
    }),
  ]);

  const alerts: CreatorTrendAlertDTO[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      creatorId: r.creatorId,
      creatorName: r.creator.name,
      creatorImage: await resolveDisplayImage(r.creator.image),
      alertType: r.alertType as CreatorTrendAlertType,
      severity: r.severity as TrendAlertSeverity,
      group:
        TREND_ALERT_GROUP[r.alertType as CreatorTrendAlertType] ??
        "NEEDS_ATTENTION",
      title: r.title,
      message: r.message,
      context: (r.context ?? null) as CreatorTrendAlertDTO["context"],
      readAt: r.readAt ? r.readAt.toISOString() : null,
      dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
      lastTriggeredAt: r.lastTriggeredAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
  );

  return { alerts, unreadCount, total, page, limit };
}

/**
 * Membership scope shared by the mutations — mirrors the list queries, so an
 * alert that vanished from view (creator removed from the org) also rejects
 * read/dismiss POSTs instead of silently accepting ids the UI no longer shows.
 */
function mutationMemberScope(brandId: string) {
  return { creator: { creatorMemberships: { some: { brandId } } } };
}

/**
 * Mark one alert read (idempotent — a second call leaves the original
 * timestamp untouched). Returns "not-found" when the row doesn't exist,
 * belongs to another org, or its creator is no longer a current member
 * (no existence leak).
 */
export async function markCreatorTrendAlertRead(
  brandId: string,
  alertId: string,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.creatorTrendAlert.findFirst({
    where: { id: alertId, brandId, ...mutationMemberScope(brandId) },
    select: { id: true, readAt: true },
  });
  if (!row) return "not-found";
  if (row.readAt) return "ok"; // already read — keep the first timestamp

  await prisma.creatorTrendAlert.update({
    where: { id: row.id },
    data: { readAt: now },
  });
  return "ok";
}

/**
 * Dismiss one alert and snooze its re-fire: `cooldownUntil` is pushed to at
 * least `now + snoozeDays` (never shortened). Idempotent — re-dismissing an
 * already-dismissed alert changes nothing. Same membership scope as the list
 * queries (removed creators' alerts return "not-found").
 */
export async function dismissCreatorTrendAlert(
  brandId: string,
  alertId: string,
  snoozeDays: number = SNOOZE_DEFAULT_DAYS,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.creatorTrendAlert.findFirst({
    where: { id: alertId, brandId, ...mutationMemberScope(brandId) },
    select: { id: true, dismissedAt: true, cooldownUntil: true },
  });
  if (!row) return "not-found";
  if (row.dismissedAt) return "ok"; // already dismissed — stable timestamps

  const snoozeUntil = new Date(now.getTime() + snoozeDays * DAY_MS);
  await prisma.creatorTrendAlert.update({
    where: { id: row.id },
    data: {
      dismissedAt: now,
      cooldownUntil:
        row.cooldownUntil > snoozeUntil ? row.cooldownUntil : snoozeUntil,
    },
  });
  return "ok";
}
