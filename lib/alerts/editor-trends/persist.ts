/**
 * Editor trend alerts — persistence planner + thin executor (mirrors creator-trends).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TREND_ALERT_INVERSE } from "./catalog";
import type { CandidateEditorAlert } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ExistingEditorTrendAlertRow {
  id: string;
  editorId: string;
  alertType: string;
  period: string;
  cooldownUntil: Date;
  dismissedAt: Date | null;
}

export interface PlannedEditorUpsert {
  candidate: CandidateEditorAlert;
  cooldownUntil: Date;
}

export interface EditorTrendWritePlan {
  upserts: PlannedEditorUpsert[];
  autoDismissIds: string[];
  skippedInCooldown: number;
}

function rowKey(editorId: string, alertType: string, period: string): string {
  return `${editorId}\0${alertType}\0${period}`;
}

function candidateStrength(c: CandidateEditorAlert): number {
  for (const key of ["inEditingNow", "videosEdited7d", "assignedStudents"] as const) {
    const v = c.context[key];
    if (typeof v === "number" && Number.isFinite(v)) return Math.abs(v);
  }
  return 0;
}

function dedupeCandidates(
  candidates: readonly CandidateEditorAlert[],
): CandidateEditorAlert[] {
  const strongest = new Map<string, CandidateEditorAlert>();
  for (const c of candidates) {
    const key = rowKey(c.editorId, c.alertType, c.period);
    const prev = strongest.get(key);
    if (!prev || candidateStrength(c) > candidateStrength(prev)) {
      strongest.set(key, c);
    }
  }
  return [...strongest.values()];
}

export function planWrites(
  existingRows: readonly ExistingEditorTrendAlertRow[],
  candidates: readonly CandidateEditorAlert[],
  now: Date,
): EditorTrendWritePlan {
  const byKey = new Map<string, ExistingEditorTrendAlertRow>();
  for (const r of existingRows) {
    byKey.set(rowKey(r.editorId, r.alertType, r.period), r);
  }

  const upserts: PlannedEditorUpsert[] = [];
  const autoDismissIds: string[] = [];
  let skippedInCooldown = 0;

  for (const c of dedupeCandidates(candidates)) {
    const inverseType = TREND_ALERT_INVERSE[c.alertType];
    if (inverseType) {
      const opposite = byKey.get(rowKey(c.editorId, inverseType, c.period));
      if (opposite && opposite.dismissedAt === null) {
        autoDismissIds.push(opposite.id);
      }
    }

    const existing = byKey.get(rowKey(c.editorId, c.alertType, c.period));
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
  plan: EditorTrendWritePlan,
  now: Date,
): Promise<{
  upserted: number;
  autoDismissed: number;
  fired: CandidateEditorAlert[];
}> {
  let upserted = 0;
  const fired: CandidateEditorAlert[] = [];

  for (const { candidate, cooldownUntil } of plan.upserts) {
    const snapshot = {
      severity: candidate.severity,
      title: candidate.title,
      message: candidate.message,
      context: candidate.context,
      cooldownUntil,
      lastTriggeredAt: now,
    };

    const updated = await prisma.editorTrendAlert.updateMany({
      where: {
        brandId,
        editorId: candidate.editorId,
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
      await prisma.editorTrendAlert.create({
        data: {
          brandId,
          editorId: candidate.editorId,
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
    const res = await prisma.editorTrendAlert.updateMany({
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
