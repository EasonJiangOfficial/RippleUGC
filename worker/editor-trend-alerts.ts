import { OUT_AT_EDITOR_WHERE } from "@/lib/posts/editor-hold";
/**
 * Daily editor-trend evaluation (cron 05:45 UTC — after creator-trend-alerts).
 *
 * For every BRAND-role org with editor team members + assignments, computes
 * EditorWorkloadSnapshot per editor and persists via the cooldown-aware planner.
 * MONEY-FREE: EDITING phase counts + DONE edits last 7d + assigned students.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
import { EDITOR_STAFF_ROLES } from "@/lib/editor/session";
import { utcDaysAgo } from "@/lib/alerts/creator-trends/evaluate";
import { evaluateEditorTrends } from "@/lib/alerts/editor-trends/evaluate";
import {
  executeTrendWritePlan,
  planWrites,
  type ExistingEditorTrendAlertRow,
} from "@/lib/alerts/editor-trends/persist";
import {
  notifyEditorQueueReminder,
  notifyEditorThroughputStrong,
} from "@/lib/notification-service";
import type { CandidateEditorAlert } from "@/lib/alerts/editor-trends/types";

export interface EditorTrendRunSummary {
  orgs: number;
  editors: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}

interface OrgRow {
  id: string;
}

async function notifyEditorFiredAlerts(fired: CandidateEditorAlert[]): Promise<void> {
  for (const c of fired) {
    try {
      if (c.alertType === "EDITOR_THROUGHPUT_STRONG") {
        const videosEdited7d =
          typeof c.context.videosEdited7d === "number" ? c.context.videosEdited7d : 0;
        await notifyEditorThroughputStrong({
          editorUserId: c.editorId,
          videosEdited7d,
        });
      } else if (c.alertType === "EDITOR_QUEUE_BACKLOG") {
        const inEditingNow =
          typeof c.context.inEditingNow === "number" ? c.context.inEditingNow : 0;
        await notifyEditorQueueReminder({
          editorUserId: c.editorId,
          inEditingNow,
        });
      }
    } catch (err) {
      console.error(
        `[editor-trend-alerts] editor notify failed for ${c.editorId} ${c.alertType}:`,
        err,
      );
    }
  }
}

async function evaluateOrg(
  org: OrgRow,
  now: Date,
): Promise<{
  editors: number;
  upserted: number;
  autoDismissed: number;
  skippedInCooldown: number;
  errors: number;
}> {
  const editorMemberships = await prisma.brandTeamMember.findMany({
    where: { brandId: org.id, role: { in: [...EDITOR_STAFF_ROLES] } },
    select: { userId: true },
  });
  const editorIds = editorMemberships.map((m) => m.userId);
  if (editorIds.length === 0) {
    return { editors: 0, upserted: 0, autoDismissed: 0, skippedInCooldown: 0, errors: 0 };
  }

  const assignments = await prisma.editorAssignment.findMany({
    where: { brandId: org.id, editorUserId: { in: editorIds } },
    select: { editorUserId: true, creatorUserId: true },
  });

  const studentsByEditor = new Map<string, string[]>();
  for (const row of assignments) {
    const list = studentsByEditor.get(row.editorUserId) ?? [];
    list.push(row.creatorUserId);
    studentsByEditor.set(row.editorUserId, list);
  }

  const allCreatorIds = [...new Set(assignments.map((a) => a.creatorUserId))];
  const inEditingByCreator = new Map<string, number>();
  if (allCreatorIds.length > 0) {
    const groups = await prisma.scheduledPost.groupBy({
      by: ["userId"],
      where: {
        userId: { in: allCreatorIds },
        ...OUT_AT_EDITOR_WHERE,
      },
      _count: { _all: true },
    });
    for (const g of groups) {
      inEditingByCreator.set(g.userId, g._count._all);
    }
  }

  const since7d = utcDaysAgo(6, now);
  const doneByEditor = new Map<string, number>();
  if (editorIds.length > 0) {
    const groups = await prisma.scheduledPost.groupBy({
      by: ["editedByUserId"],
      where: {
        editorState: "DONE",
        editedByUserId: { in: editorIds },
        editDoneAt: { gte: since7d },
        user: { creatorMemberships: { some: { brandId: org.id } } },
      },
      _count: { _all: true },
    });
    for (const g of groups) {
      if (g.editedByUserId) doneByEditor.set(g.editedByUserId, g._count._all);
    }
  }

  const candidates: CandidateEditorAlert[] = [];
  let errors = 0;
  for (const editorId of editorIds) {
    try {
      const studentIds = studentsByEditor.get(editorId) ?? [];
      const inEditingNow = studentIds.reduce(
        (n, id) => n + (inEditingByCreator.get(id) ?? 0),
        0,
      );
      const snapshot = {
        editorId,
        inEditingNow,
        videosEdited7d: doneByEditor.get(editorId) ?? 0,
        assignedStudents: studentIds.length,
      };
      candidates.push(...evaluateEditorTrends(snapshot));
    } catch (err) {
      errors += 1;
      console.error(
        `[editor-trend-alerts] editor ${editorId} (org ${org.id}) evaluation failed:`,
        err,
      );
    }
  }

  const existing: ExistingEditorTrendAlertRow[] =
    await prisma.editorTrendAlert.findMany({
      where: { brandId: org.id },
      select: {
        id: true,
        editorId: true,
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
    await notifyEditorFiredAlerts(fired);
  } catch (err) {
    console.error(`[editor-trend-alerts] notify batch failed for org ${org.id}:`, err);
  }

  return {
    editors: editorIds.length,
    upserted,
    autoDismissed,
    skippedInCooldown: plan.skippedInCooldown,
    errors,
  };
}

export async function evaluateAllEditorTrends(
  now: Date = new Date(),
): Promise<EditorTrendRunSummary> {
  const orgs: OrgRow[] = await prisma.user.findMany({
    // alertsEnabled=false (Settings → Features) is the org's Alerts MASTER
    // toggle — exclude disabled orgs from editor-trend evaluation.
    where: { role: "BRAND", alertsEnabled: true },
    select: { id: true },
  });

  const summary: EditorTrendRunSummary = {
    orgs: orgs.length,
    editors: 0,
    upserted: 0,
    autoDismissed: 0,
    skippedInCooldown: 0,
    errors: 0,
  };

  for (const org of orgs) {
    try {
      const r = await evaluateOrg(org, now);
      summary.editors += r.editors;
      summary.upserted += r.upserted;
      summary.autoDismissed += r.autoDismissed;
      summary.skippedInCooldown += r.skippedInCooldown;
      summary.errors += r.errors;
      console.log(
        `[editor-trend-alerts] org=${org.id} editors=${r.editors} upserted=${r.upserted} autoDismissed=${r.autoDismissed} skipped=${r.skippedInCooldown} errors=${r.errors}`,
      );
    } catch (err) {
      summary.errors += 1;
      console.error(`[editor-trend-alerts] org ${org.id} failed:`, err);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_EDITOR_TREND_ALERTS,
        code: ALERT_CODES.WORKER_UNHANDLED_ERROR,
        message: `Editor trend evaluation failed for org ${org.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        error: err,
      }).catch(() => {});
    }
  }

  return summary;
}
