/**
 * Daily campaign under-delivery evaluation (cron 06:31 UTC — after the
 * creator/editor/va trend trio at 05:30/05:45/06:00).
 *
 * For every BRAND-role org (brands AND communities), evaluates every ACTIVE,
 * non-master, non-paused campaign (archivedAt null, isMaster false,
 * dailyVideos > 0 — mirrors the exact eligibility filter
 * lib/posts/ensure-daily-rows.ts uses for "campaigns that should be producing
 * daily videos") against its published-post pace over the trailing 7 days,
 * and persists via the cooldown-aware planner. MONEY-FREE: dailyVideos target
 * + published-post counts only.
 *
 * "Published" is ground-truthed via PostTarget.publishedAt (mirrors
 * lib/pay-cycle-service.ts's window convention) rather than
 * ScheduledPost.scheduledAt — a post can be scheduled for one time and
 * actually go live at another, so scheduledAt would misreport pace.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";
import { DEFAULT_THRESHOLDS } from "@/lib/alerts/campaign-trends/catalog";
import { evaluateCampaignTrends } from "@/lib/alerts/campaign-trends/evaluate";
import {
  executeTrendWritePlan,
  planWrites,
  type ExistingCampaignTrendAlertRow,
} from "@/lib/alerts/campaign-trends/persist";
import type { CandidateCampaignAlert } from "@/lib/alerts/campaign-trends/types";

export interface CampaignTrendRunSummary {
  orgs: number;
  campaigns: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}

interface OrgRow {
  id: string;
}

interface CampaignRow {
  id: string;
  name: string;
  dailyVideos: number;
  createdAt: Date;
  archivedAt: Date | null;
}

async function evaluateOrg(
  org: OrgRow,
  now: Date,
): Promise<{
  campaigns: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}> {
  // isMaster: false mirrors ensure-daily-rows.ts's eligibility filter — master
  // campaigns are admin group TEMPLATES that never receive posts directly
  // (each creator posts against their own REPLICA row), so evaluating a
  // master's dailyVideos against zero direct posts would always misfire.
  const campaigns: CampaignRow[] = await prisma.campaign.findMany({
    where: {
      brandId: org.id,
      isMaster: false,
      archivedAt: null,
      dailyVideos: { gt: 0 },
    },
    select: {
      id: true,
      name: true,
      dailyVideos: true,
      createdAt: true,
      archivedAt: true,
    },
  });

  if (campaigns.length === 0) {
    return { campaigns: 0, upserted: 0, autoDismissed: 0, skippedInCooldown: 0, errors: 0 };
  }

  const campaignIds = campaigns.map((c) => c.id);
  const windowStart = utcDaysAgo(DEFAULT_THRESHOLDS.underDelivery.windowDays - 1, now);

  const groups = await prisma.scheduledPost.groupBy({
    by: ["campaignId"],
    where: {
      campaignId: { in: campaignIds },
      status: { in: ["PUBLISHED", "PARTIALLY_PUBLISHED"] },
      targets: { some: { publishedAt: { gte: windowStart } } },
    },
    _count: { _all: true },
  });
  const publishedByCampaign = new Map<string, number>();
  for (const g of groups) {
    if (g.campaignId) publishedByCampaign.set(g.campaignId, g._count._all);
  }

  const candidates: CandidateCampaignAlert[] = [];
  let errors = 0;
  for (const c of campaigns) {
    try {
      candidates.push(
        ...evaluateCampaignTrends(
          {
            campaignId: c.id,
            campaignName: c.name,
            dailyVideos: c.dailyVideos,
            publishedCount: publishedByCampaign.get(c.id) ?? 0,
            createdAt: c.createdAt,
            archivedAt: c.archivedAt,
          },
          now,
        ),
      );
    } catch (err) {
      errors += 1;
      console.error(
        `[campaign-pace-alerts] campaign ${c.id} (org ${org.id}) evaluation failed:`,
        err,
      );
    }
  }

  const existing: ExistingCampaignTrendAlertRow[] =
    await prisma.campaignTrendAlert.findMany({
      where: { brandId: org.id },
      select: {
        id: true,
        campaignId: true,
        alertType: true,
        period: true,
        cooldownUntil: true,
        dismissedAt: true,
      },
    });

  const plan = planWrites(existing, candidates, now);
  const { upserted, autoDismissed } = await executeTrendWritePlan(org.id, plan, now);

  return {
    campaigns: campaigns.length,
    upserted,
    autoDismissed,
    skippedInCooldown: plan.skippedInCooldown,
    errors,
  };
}

export async function evaluateAllCampaignTrends(
  now: Date = new Date(),
): Promise<CampaignTrendRunSummary> {
  const orgs: OrgRow[] = await prisma.user.findMany({
    // alertsEnabled=false (Settings → Features) is the org's Alerts MASTER
    // toggle — exclude disabled orgs from campaign-pace evaluation.
    where: { role: "BRAND", alertsEnabled: true },
    select: { id: true },
  });

  const summary: CampaignTrendRunSummary = {
    orgs: orgs.length,
    campaigns: 0,
    upserted: 0,
    autoDismissed: 0,
    skippedInCooldown: 0,
    errors: 0,
  };

  for (const org of orgs) {
    try {
      const r = await evaluateOrg(org, now);
      summary.campaigns += r.campaigns;
      summary.upserted += r.upserted;
      summary.autoDismissed += r.autoDismissed;
      summary.skippedInCooldown += r.skippedInCooldown;
      summary.errors += r.errors;
      console.log(
        `[campaign-pace-alerts] org=${org.id} campaigns=${r.campaigns} upserted=${r.upserted} autoDismissed=${r.autoDismissed} skipped=${r.skippedInCooldown} errors=${r.errors}`,
      );
    } catch (err) {
      summary.errors += 1;
      console.error(`[campaign-pace-alerts] org ${org.id} failed:`, err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_CAMPAIGN_PACE_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Campaign pace evaluation failed for org ${org.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  return summary;
}
