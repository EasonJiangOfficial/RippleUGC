/**
 * Daily VA-trend evaluation (cron 06:00 UTC — after editor-trend-alerts).
 *
 * For every BRAND-role org with VA team members, computes VaWorkloadSnapshot
 * per VA from leader-overview metrics and persists via the cooldown-aware planner.
 * MONEY-FREE: warmup task counts + assigned creators only.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";
import { evaluateVaTrends } from "@/lib/alerts/va-trends/evaluate";
import {
  executeTrendWritePlan,
  planWrites,
  type ExistingVaTrendAlertRow,
} from "@/lib/alerts/va-trends/persist";
import {
  notifyVaQueueReminder,
  notifyVaThroughputStrong,
} from "@/lib/notification-service";
import type { CandidateVaAlert } from "@/lib/alerts/va-trends/types";
import { getOrgVasOverview } from "@/lib/va/leader-overview";

export interface VaTrendRunSummary {
  orgs: number;
  vas: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}

interface OrgRow {
  id: string;
}

async function notifyVaFiredAlerts(fired: CandidateVaAlert[]): Promise<void> {
  for (const c of fired) {
    try {
      if (c.alertType === "VA_WARMUP_STRONG") {
        const warmupCompleted7d =
          typeof c.context.warmupCompleted7d === "number"
            ? c.context.warmupCompleted7d
            : 0;
        await notifyVaThroughputStrong({
          vaUserId: c.vaId,
          warmupCompleted7d,
        });
      } else if (c.alertType === "VA_WARMUP_BACKLOG") {
        const warmupTodayPending =
          typeof c.context.warmupTodayPending === "number"
            ? c.context.warmupTodayPending
            : 0;
        await notifyVaQueueReminder({
          vaUserId: c.vaId,
          warmupTodayPending,
        });
      }
    } catch (err) {
      console.error(
        `[va-trend-alerts] VA notify failed for ${c.vaId} ${c.alertType}:`,
        err,
      );
    }
  }
}

async function evaluateOrg(
  org: OrgRow,
  now: Date,
): Promise<{
  vas: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}> {
  const since7d = utcDaysAgo(6, now);
  const overviewRows = await getOrgVasOverview(org.id, { since: since7d });
  if (overviewRows.length === 0) {
    return { vas: 0, upserted: 0, autoDismissed: 0, skippedInCooldown: 0, errors: 0 };
  }

  const candidates: CandidateVaAlert[] = [];
  let errors = 0;
  for (const row of overviewRows) {
    try {
      const warmupTodayPending = Math.max(
        0,
        row.warmupTodayTotal - row.warmupTodayDone,
      );
      const snapshot = {
        vaId: row.userId,
        warmupTodayTotal: row.warmupTodayTotal,
        warmupTodayDone: row.warmupTodayDone,
        warmupTodayPending,
        warmupCompleted7d: row.warmupCompleted,
        assignedCreators: row.assignedCreators,
      };
      candidates.push(...evaluateVaTrends(snapshot));
    } catch (err) {
      errors += 1;
      console.error(
        `[va-trend-alerts] VA ${row.userId} (org ${org.id}) evaluation failed:`,
        err,
      );
    }
  }

  const existing: ExistingVaTrendAlertRow[] = await prisma.vaTrendAlert.findMany({
    where: { brandId: org.id },
    select: {
      id: true,
      vaId: true,
      alertType: true,
      period: true,
      cooldownUntil: true,
      dismissedAt: true,
    },
  });

  const plan = planWrites(existing, candidates, now);
  const { upserted, autoDismissed, fired } = await executeTrendWritePlan(
    org.id,
    plan,
    now,
  );

  try {
    await notifyVaFiredAlerts(fired);
  } catch (err) {
    console.error(`[va-trend-alerts] notify batch failed for org ${org.id}:`, err);
  }

  return {
    vas: overviewRows.length,
    upserted,
    autoDismissed,
    skippedInCooldown: plan.skippedInCooldown,
    errors,
  };
}

export async function evaluateAllVaTrends(
  now: Date = new Date(),
): Promise<VaTrendRunSummary> {
  const orgs: OrgRow[] = await prisma.user.findMany({
    // alertsEnabled=false (Settings → Features) is the org's Alerts MASTER
    // toggle — exclude disabled orgs from VA-trend evaluation.
    where: { role: "BRAND", alertsEnabled: true },
    select: { id: true },
  });

  const summary: VaTrendRunSummary = {
    orgs: orgs.length,
    vas: 0,
    upserted: 0,
    autoDismissed: 0,
    skippedInCooldown: 0,
    errors: 0,
  };

  for (const org of orgs) {
    try {
      const r = await evaluateOrg(org, now);
      summary.vas += r.vas;
      summary.upserted += r.upserted;
      summary.autoDismissed += r.autoDismissed;
      summary.skippedInCooldown += r.skippedInCooldown;
      summary.errors += r.errors;
      console.log(
        `[va-trend-alerts] org=${org.id} vas=${r.vas} upserted=${r.upserted} autoDismissed=${r.autoDismissed} skipped=${r.skippedInCooldown} errors=${r.errors}`,
      );
    } catch (err) {
      summary.errors += 1;
      console.error(`[va-trend-alerts] org ${org.id} failed:`, err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_VA_TREND_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `VA trend evaluation failed for org ${org.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  return summary;
}
