/**
 * Unified org trend feed — merges creator + editor + VA + campaign alerts for
 * brand/community surfaces.
 */
import {
  listCreatorTrendAlerts,
  markCreatorTrendAlertRead,
  dismissCreatorTrendAlert,
  ALERT_VISIBILITY_DAYS,
  ALERT_MAX_LIMIT,
  ALERT_DEFAULT_LIMIT,
  SNOOZE_DEFAULT_DAYS,
  SNOOZE_MIN_DAYS,
  SNOOZE_MAX_DAYS,
  type ListAlertsParams,
} from "@/lib/alerts/creator-trends/queries";
import {
  listEditorTrendAlerts,
  markEditorTrendAlertRead,
  dismissEditorTrendAlert,
} from "@/lib/alerts/editor-trends/queries";
import {
  listVaTrendAlerts,
  markVaTrendAlertRead,
  dismissVaTrendAlert,
} from "@/lib/alerts/va-trends/queries";
import {
  listCampaignTrendAlerts,
  markCampaignTrendAlertRead,
  dismissCampaignTrendAlert,
} from "@/lib/alerts/campaign-trends/queries";
import type { CreatorTrendAlertDTO } from "@/lib/alerts/creator-trends/types";
import type { EditorTrendAlertDTO } from "@/lib/alerts/editor-trends/types";
import type { VaTrendAlertDTO } from "@/lib/alerts/va-trends/types";
import type { CampaignTrendAlertDTO } from "@/lib/alerts/campaign-trends/types";

export {
  ALERT_VISIBILITY_DAYS,
  ALERT_MAX_LIMIT,
  ALERT_DEFAULT_LIMIT,
  SNOOZE_DEFAULT_DAYS,
  SNOOZE_MIN_DAYS,
  SNOOZE_MAX_DAYS,
};

export type OrgTrendSubjectKind = "creator" | "editor" | "va" | "campaign";

export type OrgTrendAlertDTO =
  | (CreatorTrendAlertDTO & { subjectKind: "creator" })
  | (EditorTrendAlertDTO & { subjectKind: "editor" })
  | (VaTrendAlertDTO & { subjectKind: "va" })
  | (CampaignTrendAlertDTO & { subjectKind: "campaign" });

export interface OrgTrendAlertListResponse {
  alerts: OrgTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
}

export interface ListOrgTrendAlertsParams extends ListAlertsParams {
  editorId?: string;
  vaId?: string;
  campaignId?: string;
}

export async function listOrgTrendAlerts(
  brandId: string,
  params: ListOrgTrendAlertsParams,
  now: Date = new Date(),
): Promise<OrgTrendAlertListResponse> {
  const limit = Math.min(ALERT_MAX_LIMIT, Math.max(1, params.limit));
  const page = Math.max(1, params.page);
  const fetchLimit = page * limit;

  const [creatorRes, editorRes, vaRes, campaignRes] = await Promise.all([
    listCreatorTrendAlerts(
      brandId,
      {
        status: params.status,
        group: params.group,
        creatorId: params.creatorId,
        page: 1,
        limit: fetchLimit,
        includeDismissed: params.includeDismissed,
      },
      now,
    ),
    listEditorTrendAlerts(
      brandId,
      {
        status: params.status,
        group: params.group,
        editorId: params.editorId,
        page: 1,
        limit: fetchLimit,
        includeDismissed: params.includeDismissed,
      },
      now,
    ),
    listVaTrendAlerts(
      brandId,
      {
        status: params.status,
        group: params.group,
        vaId: params.vaId,
        page: 1,
        limit: fetchLimit,
        includeDismissed: params.includeDismissed,
      },
      now,
    ),
    listCampaignTrendAlerts(
      brandId,
      {
        status: params.status,
        group: params.group,
        campaignId: params.campaignId,
        page: 1,
        limit: fetchLimit,
        includeDismissed: params.includeDismissed,
      },
      now,
    ),
  ]);

  const merged: OrgTrendAlertDTO[] = [
    ...creatorRes.alerts.map(
      (a): OrgTrendAlertDTO => ({ ...a, subjectKind: "creator" }),
    ),
    ...editorRes.alerts.map(
      (a): OrgTrendAlertDTO => ({ ...a, subjectKind: "editor" }),
    ),
    ...vaRes.alerts.map((a): OrgTrendAlertDTO => ({ ...a, subjectKind: "va" })),
    ...campaignRes.alerts.map(
      (a): OrgTrendAlertDTO => ({ ...a, subjectKind: "campaign" }),
    ),
  ].sort((a, b) => b.lastTriggeredAt.localeCompare(a.lastTriggeredAt));

  const start = (page - 1) * limit;
  const alerts = merged.slice(start, start + limit);

  return {
    alerts,
    unreadCount:
      creatorRes.unreadCount +
      editorRes.unreadCount +
      vaRes.unreadCount +
      campaignRes.unreadCount,
    total: creatorRes.total + editorRes.total + vaRes.total + campaignRes.total,
    page,
    limit,
  };
}

export async function markOrgTrendAlertRead(
  brandId: string,
  alertId: string,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const creator = await markCreatorTrendAlertRead(brandId, alertId, now);
  if (creator === "ok") return "ok";
  const editor = await markEditorTrendAlertRead(brandId, alertId, now);
  if (editor === "ok") return "ok";
  const va = await markVaTrendAlertRead(brandId, alertId, now);
  if (va === "ok") return "ok";
  return markCampaignTrendAlertRead(brandId, alertId, now);
}

export async function dismissOrgTrendAlert(
  brandId: string,
  alertId: string,
  snoozeDays: number = SNOOZE_DEFAULT_DAYS,
  now: Date = new Date(),
): Promise<"ok" | "not-found"> {
  const creator = await dismissCreatorTrendAlert(brandId, alertId, snoozeDays, now);
  if (creator === "ok") return "ok";
  const editor = await dismissEditorTrendAlert(brandId, alertId, snoozeDays, now);
  if (editor === "ok") return "ok";
  const va = await dismissVaTrendAlert(brandId, alertId, snoozeDays, now);
  if (va === "ok") return "ok";
  return dismissCampaignTrendAlert(brandId, alertId, snoozeDays, now);
}
