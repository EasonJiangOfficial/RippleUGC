/**
 * Editor trend alerts — list query, serializer, read/dismiss mutations.
 * Server-only. Scoped to brandId + current editor team members.
 */
import { prisma } from "@/lib/prisma";
import { resolveDisplayImage } from "@/lib/resolve-image";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { TREND_ALERT_GROUP } from "./catalog";
import type {
  EditorTrendAlertDTO,
  EditorTrendAlertListResponse,
  EditorTrendAlertType,
  TrendAlertSeverity,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export const ALERT_VISIBILITY_DAYS = 14;
export const ALERT_MAX_LIMIT = 50;
export const ALERT_DEFAULT_LIMIT = 20;
export const SNOOZE_DEFAULT_DAYS = 7;
export const SNOOZE_MIN_DAYS = 1;
export const SNOOZE_MAX_DAYS = 30;

export interface ListEditorAlertsParams {
  status: "unread" | "all";
  group: "all" | "wins" | "needs-attention";
  editorId?: string;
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
    editor: {
      teamMemberships: {
        some: { brandId, role: { in: [...EDITOR_STAFF_ROLES] } },
      },
    },
  };
}

export async function listEditorTrendAlerts(
  brandId: string,
  params: ListEditorAlertsParams,
  now: Date = new Date(),
): Promise<EditorTrendAlertListResponse> {
  const limit = Math.min(ALERT_MAX_LIMIT, Math.max(1, params.limit));
  const page = Math.max(1, params.page);
  const visibleSince = new Date(now.getTime() - ALERT_VISIBILITY_DAYS * DAY_MS);
  const scope = memberScope(brandId);

  const where = {
    brandId,
    ...scope,
    lastTriggeredAt: { gte: visibleSince },
    ...(params.editorId ? { editorId: params.editorId } : {}),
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
    prisma.editorTrendAlert.findMany({
      where,
      select: {
        id: true,
        editorId: true,
        alertType: true,
        severity: true,
        title: true,
        message: true,
        context: true,
        readAt: true,
        dismissedAt: true,
        lastTriggeredAt: true,
        createdAt: true,
        editor: { select: { name: true, image: true } },
      },
      orderBy: [{ lastTriggeredAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.editorTrendAlert.count({ where }),
    prisma.editorTrendAlert.count({
      where: {
        brandId,
        ...scope,
        lastTriggeredAt: { gte: visibleSince },
        readAt: null,
        dismissedAt: null,
      },
    }),
  ]);

  const alerts: EditorTrendAlertDTO[] = await Promise.all(
    rows.map(async (r) => ({
      id: r.id,
      editorId: r.editorId,
      editorName: r.editor.name,
      editorImage: await resolveDisplayImage(r.editor.image),
      alertType: r.alertType as EditorTrendAlertType,
      severity: r.severity as TrendAlertSeverity,
      group:
        TREND_ALERT_GROUP[r.alertType as EditorTrendAlertType] ??
        "NEEDS_ATTENTION",
      title: r.title,
      message: r.message,
      context: (r.context ?? null) as EditorTrendAlertDTO["context"],
      readAt: r.readAt ? r.readAt.toISOString() : null,
      dismissedAt: r.dismissedAt ? r.dismissedAt.toISOString() : null,
      lastTriggeredAt: r.lastTriggeredAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
    })),
  );

  return { alerts, unreadCount, total, page, limit };
}

export async function markEditorTrendAlertRead(
  brandId: string,
  alertId: string,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.editorTrendAlert.findFirst({
    where: { id: alertId, brandId, ...memberScope(brandId) },
    select: { id: true, readAt: true },
  });
  if (!row) return "not-found";
  if (row.readAt) return "ok";

  await prisma.editorTrendAlert.update({
    where: { id: row.id },
    data: { readAt: now },
  });
  return "ok";
}

export async function dismissEditorTrendAlert(
  brandId: string,
  alertId: string,
  snoozeDays: number = SNOOZE_DEFAULT_DAYS,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const row = await prisma.editorTrendAlert.findFirst({
    where: { id: alertId, brandId, ...memberScope(brandId) },
    select: { id: true, dismissedAt: true, cooldownUntil: true },
  });
  if (!row) return "not-found";
  if (row.dismissedAt) return "ok";

  const snoozeUntil = new Date(now.getTime() + snoozeDays * DAY_MS);
  await prisma.editorTrendAlert.update({
    where: { id: row.id },
    data: {
      dismissedAt: now,
      cooldownUntil:
        row.cooldownUntil > snoozeUntil ? row.cooldownUntil : snoozeUntil,
    },
  });
  return "ok";
}
