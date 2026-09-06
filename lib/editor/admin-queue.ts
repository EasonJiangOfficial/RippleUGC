/**
 * lib/editor/admin-queue.ts — THE OWNER'S JOB QUEUE AND ESCALATION QUEUE.
 *
 * HANDOFF A6: `app/api/admin` and `app/admin` had zero `EditRequest` callers.
 * Editors can escalate an unreasonable revision (`escalateEditRequestByEditor`),
 * which writes an `EditRequestIssue` and a `SystemAlert`. That alert is how
 * the owner is notified. This module is how he SEES the jobs and DECIDES.
 *
 * Two reads, two writes:
 *   listAdminEditJobs          every marketplace job, newest first
 *   listAdminEditEscalations   every EDITOR_ESCALATION, newest first
 *   keepAdminEditEscalation    dismiss the alert; the job stays where it is
 *   repoolAdminEditEscalation  take the job off the editor, forfeit their pay,
 *                              put it back in the pool
 *
 * ⛔ NO NEW FORFEIT REASON. `EditorEarning_forfeitReason_allowed` is a closed
 * CHECK set (LATE_REPOOL / LATE_REFUND / VOLUNTARY_RELEASE / LATE_AUTO_REFUND).
 * Adding ADMIN_ARBITRATION would be a migration, which this task is not
 * authorised to make. A re-pool therefore stamps VOLUNTARY_RELEASE: same money
 * outcome as the editor handing the job back, with `forfeitedByUserId` set to
 * the admin so the trail still names who acted.
 *
 * ⛔ NO NEW ISSUE KIND. An admin re-pool does NOT write an EDITOR_RELEASE row.
 * That kind feeds the editor's hand-back rate, and counting an owner decision
 * against the editor would fire the wrong alert.
 *
 * lib-only + WORKER-SAFE: Prisma + the same notify / forfeit helpers the
 * editor release path already uses. No next/*, no worker/*.
 */
import { prisma } from "@/lib/prisma";
import {
  ALERT_CODES,
  ALERT_SOURCES,
} from "@/lib/alerts/registry";
import { resolveAlert } from "@/lib/alerts/record";
import {
  EDITOR_FORFEIT_REASON,
  forfeitEditorEarningInTx,
} from "@/lib/editor/earnings";
import { EDIT_REQUEST_ISSUE_KIND } from "@/lib/editor/issue-reasons";
import {
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_STATUS,
} from "@/lib/editor/requests";
import {
  notifyCreatorRequestReturnedToPool,
  notifyEditorClaimReturned,
  notifyEditorsRequestAvailable,
} from "@/lib/editor/notifications";

export const ADMIN_EDIT_JOB_PAGE_SIZE = 200;
export const ADMIN_EDIT_ESCALATION_PAGE_SIZE = 200;

export const ADMIN_EDIT_JOB_STATUSES = [
  EDIT_REQUEST_STATUS.AVAILABLE,
  EDIT_REQUEST_STATUS.CLAIMED,
  EDIT_REQUEST_STATUS.DELIVERED,
  EDIT_REQUEST_STATUS.CANCELLED,
] as const;

export type AdminEditJobStatus =
  (typeof ADMIN_EDIT_JOB_STATUSES)[number];

export const ADMIN_ESCALATION_DECISION = {
  KEEP: "keep",
  REPOOL: "repool",
} as const;

export type AdminEscalationDecision =
  (typeof ADMIN_ESCALATION_DECISION)[keyof typeof ADMIN_ESCALATION_DECISION];

export interface AdminPersonDto {
  id: string;
  name: string | null;
  email: string;
}

export interface AdminEditJobDto {
  id: string;
  status: string;
  title: string | null;
  caption: string | null;
  notes: string | null;
  creditsCharged: number;
  trialSubsidised: boolean;
  reclaimCount: number;
  createdAt: string;
  claimedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  claimDeadlineAt: string;
  deliveryDeadlineAt: string | null;
  creator: AdminPersonDto | null;
  editor: AdminPersonDto | null;
  revisionCount: number;
  escalationCount: number;
}

export interface AdminEditEscalationDto {
  id: string;
  editRequestId: string;
  reasonCode: string;
  reasonNote: string | null;
  createdAt: string;
  open: boolean;
  occurrenceCount: number;
  actor: AdminPersonDto | null;
  job: {
    id: string;
    status: string;
    title: string | null;
    caption: string | null;
    notes: string | null;
    createdAt: string;
    claimedAt: string | null;
    deliveryDeadlineAt: string | null;
    creditsCharged: number;
    creator: AdminPersonDto | null;
    editor: AdminPersonDto | null;
    revisionCount: number;
    latestRevision: { revisionNumber: number; note: string; createdAt: string } | null;
  };
}

const PERSON_SELECT = { id: true, name: true, email: true } as const;

function personDto(row: {
  id: string;
  name: string | null;
  email: string;
} | null): AdminPersonDto | null {
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email };
}

function isJobStatus(value: string): value is AdminEditJobStatus {
  return (ADMIN_EDIT_JOB_STATUSES as readonly string[]).includes(value);
}

export function parseAdminEditJobStatus(
  raw: string | null | undefined,
): AdminEditJobStatus | null {
  if (!raw) return null;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === "ALL") return null;
  return isJobStatus(trimmed) ? trimmed : null;
}

export async function listAdminEditJobs(opts: {
  status?: string | null;
  take?: number;
} = {}): Promise<{ jobs: AdminEditJobDto[]; total: number }> {
  const status = parseAdminEditJobStatus(opts.status);
  const take = Math.min(
    Math.max(opts.take ?? ADMIN_EDIT_JOB_PAGE_SIZE, 1),
    ADMIN_EDIT_JOB_PAGE_SIZE,
  );
  const where = status ? { status } : {};

  const [rows, total] = await Promise.all([
    prisma.editRequest.findMany({
      where,
      select: {
        id: true,
        status: true,
        title: true,
        caption: true,
        notes: true,
        creditsCharged: true,
        trialSubsidised: true,
        reclaimCount: true,
        createdAt: true,
        claimedAt: true,
        deliveredAt: true,
        cancelledAt: true,
        cancelReason: true,
        claimDeadlineAt: true,
        deliveryDeadlineAt: true,
        creator: { select: PERSON_SELECT },
        editor: { select: PERSON_SELECT },
        _count: {
          select: {
            revisions: true,
            issues: {
              where: { kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION },
            },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take,
    }),
    prisma.editRequest.count({ where }),
  ]);

  return {
    total,
    jobs: rows.map((row) => ({
      id: row.id,
      status: row.status,
      title: row.title,
      caption: row.caption,
      notes: row.notes,
      creditsCharged: row.creditsCharged,
      trialSubsidised: row.trialSubsidised,
      reclaimCount: row.reclaimCount,
      createdAt: row.createdAt.toISOString(),
      claimedAt: row.claimedAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      cancelledAt: row.cancelledAt?.toISOString() ?? null,
      cancelReason: row.cancelReason,
      claimDeadlineAt: row.claimDeadlineAt.toISOString(),
      deliveryDeadlineAt: row.deliveryDeadlineAt?.toISOString() ?? null,
      creator: personDto(row.creator),
      editor: personDto(row.editor),
      revisionCount: row._count.revisions,
      escalationCount: row._count.issues,
    })),
  };
}

export async function listAdminEditEscalations(opts: {
  openOnly?: boolean;
  take?: number;
} = {}): Promise<{ escalations: AdminEditEscalationDto[]; openCount: number }> {
  const take = Math.min(
    Math.max(opts.take ?? ADMIN_EDIT_ESCALATION_PAGE_SIZE, 1),
    ADMIN_EDIT_ESCALATION_PAGE_SIZE,
  );

  const [issues, openAlerts] = await Promise.all([
    prisma.editRequestIssue.findMany({
      where: { kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION },
      select: {
        id: true,
        editRequestId: true,
        actorUserId: true,
        reasonCode: true,
        reasonNote: true,
        createdAt: true,
        request: {
          select: {
            id: true,
            status: true,
            title: true,
            caption: true,
            notes: true,
            createdAt: true,
            claimedAt: true,
            deliveryDeadlineAt: true,
            creditsCharged: true,
            creator: { select: PERSON_SELECT },
            editor: { select: PERSON_SELECT },
            revisions: {
              select: { revisionNumber: true, note: true, createdAt: true },
              orderBy: { revisionNumber: "desc" },
              take: 1,
            },
            _count: { select: { revisions: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take,
    }),
    prisma.systemAlert.findMany({
      where: {
        source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
        code: ALERT_CODES.EDITOR_REVISION_ESCALATED,
        entityType: "editRequest",
        resolvedAt: null,
      },
      select: { entityId: true, occurrenceCount: true },
    }),
  ]);

  const openByRequest = new Map(
    openAlerts
      .filter((a): a is { entityId: string; occurrenceCount: number } =>
        Boolean(a.entityId),
      )
      .map((a) => [a.entityId, a.occurrenceCount]),
  );

  const actorIds = [...new Set(issues.map((i) => i.actorUserId))];
  const actors = actorIds.length
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: PERSON_SELECT,
      })
    : [];
  const actorById = new Map(actors.map((a) => [a.id, a]));

  const escalations = issues.map((issue) => {
    const latest = issue.request.revisions[0] ?? null;
    return {
      id: issue.id,
      editRequestId: issue.editRequestId,
      reasonCode: issue.reasonCode,
      reasonNote: issue.reasonNote,
      createdAt: issue.createdAt.toISOString(),
      open: openByRequest.has(issue.editRequestId),
      occurrenceCount: openByRequest.get(issue.editRequestId) ?? 0,
      actor: personDto(actorById.get(issue.actorUserId) ?? null),
      job: {
        id: issue.request.id,
        status: issue.request.status,
        title: issue.request.title,
        caption: issue.request.caption,
        notes: issue.request.notes,
        createdAt: issue.request.createdAt.toISOString(),
        claimedAt: issue.request.claimedAt?.toISOString() ?? null,
        deliveryDeadlineAt: issue.request.deliveryDeadlineAt?.toISOString() ?? null,
        creditsCharged: issue.request.creditsCharged,
        creator: personDto(issue.request.creator),
        editor: personDto(issue.request.editor),
        revisionCount: issue.request._count.revisions,
        latestRevision: latest
          ? {
              revisionNumber: latest.revisionNumber,
              note: latest.note,
              createdAt: latest.createdAt.toISOString(),
            }
          : null,
      },
    };
  });

  const filtered = opts.openOnly
    ? escalations.filter((e) => e.open)
    : escalations;

  return {
    escalations: filtered,
    openCount: openByRequest.size,
  };
}

export type DecideAdminEditEscalationResult =
  | { ok: true; decision: AdminEscalationDecision; editRequestId: string }
  | { ok: false; status: 400 | 404 | 409; message: string };

async function loadEscalationIssue(issueId: string): Promise<{
  id: string;
  editRequestId: string;
  actorUserId: string;
} | null> {
  const rows = await prisma.editRequestIssue.findMany({
    where: {
      id: issueId,
      kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION,
    },
    select: { id: true, editRequestId: true, actorUserId: true },
    take: 1,
  });
  return rows[0] ?? null;
}

const STALE_ESCALATION_MESSAGE =
  "This job has a different editor now, so this flag no longer applies.";

function refuseIfEscalationReassigned(
  actorUserId: string | null | undefined,
  editorUserId: string | null | undefined,
): DecideAdminEditEscalationResult | null {
  if (actorUserId && editorUserId && actorUserId === editorUserId) {
    return null;
  }
  return {
    ok: false,
    status: 409,
    message: STALE_ESCALATION_MESSAGE,
  };
}

async function closeEscalationAlert(
  editRequestId: string,
  adminUserId: string,
): Promise<void> {
  await resolveAlert({
    source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
    code: ALERT_CODES.EDITOR_REVISION_ESCALATED,
    entityType: "editRequest",
    entityId: editRequestId,
    resolvedBy: `admin/${adminUserId}`,
  });
}

/**
 * KEEP: the creator's revision stands. The editor stays on the job. The
 * alert is closed so it leaves the queue.
 */
export async function keepAdminEditEscalation(
  issueId: string,
  adminUserId: string,
): Promise<DecideAdminEditEscalationResult> {
  const issue = await loadEscalationIssue(issueId);
  if (!issue) {
    return { ok: false, status: 404, message: "Escalation not found." };
  }
  const row = await prisma.editRequest.findFirst({
    where: { id: issue.editRequestId },
    select: { editorUserId: true },
  });
  if (!row) {
    return { ok: false, status: 404, message: "Request not found." };
  }
  const stale = refuseIfEscalationReassigned(issue.actorUserId, row.editorUserId);
  if (stale) return stale;
  await closeEscalationAlert(issue.editRequestId, adminUserId);
  return {
    ok: true,
    decision: ADMIN_ESCALATION_DECISION.KEEP,
    editRequestId: issue.editRequestId,
  };
}

/**
 * REPOOL: the revision ask was unreasonable enough that this editor should
 * not have to finish it. Same transition as a voluntary release (job back
 * to AVAILABLE, live accrual forfeited, fresh claim window). Creator credits
 * stay spent against the same charge key.
 */
export async function repoolAdminEditEscalation(
  issueId: string,
  adminUserId: string,
  now: Date = new Date(),
): Promise<DecideAdminEditEscalationResult> {
  const issue = await loadEscalationIssue(issueId);
  if (!issue) {
    return { ok: false, status: 404, message: "Escalation not found." };
  }

  const result = await prisma.$transaction<
    DecideAdminEditEscalationResult & {
      brandId?: string | null;
      label?: string;
      loserUserId?: string | null;
      creatorUserId?: string | null;
    }
  >(async (tx) => {
    const row = await tx.editRequest.findFirst({
      where: { id: issue.editRequestId },
      select: {
        status: true,
        editorUserId: true,
        creatorUserId: true,
        brandId: true,
        title: true,
        caption: true,
      },
    });
    if (!row) {
      return { ok: false, status: 404, message: "Request not found." };
    }
    if (row.status !== EDIT_REQUEST_STATUS.CLAIMED || !row.editorUserId) {
      return {
        ok: false,
        status: 409,
        message:
          "This job is no longer claimed, so there is nothing to take back.",
      };
    }
    const stale = refuseIfEscalationReassigned(
      issue.actorUserId,
      row.editorUserId,
    );
    if (stale) return stale;

    const paidOut = await tx.editorEarning.findFirst({
      where: { editRequestId: issue.editRequestId, status: "PAID" },
      select: { id: true },
    });
    if (paidOut) {
      return {
        ok: false,
        status: 409,
        message:
          "This job has already been paid out, so it cannot go back to the pool.",
      };
    }

    const released = await tx.editRequest.updateMany({
      where: {
        id: issue.editRequestId,
        status: EDIT_REQUEST_STATUS.CLAIMED,
        editorUserId: issue.actorUserId,
      },
      data: {
        status: EDIT_REQUEST_STATUS.AVAILABLE,
        editorUserId: null,
        claimedAt: null,
        deliveryDeadlineAt: null,
        claimDeadlineAt: new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS),
      },
    });
    if (released.count === 0) {
      return {
        ok: false,
        status: 409,
        message: "This job has already moved on. Reload and try again.",
      };
    }

    const lost = await forfeitEditorEarningInTx(tx, {
      editRequestId: issue.editRequestId,
      reason: EDITOR_FORFEIT_REASON.VOLUNTARY_RELEASE,
      actorUserId: adminUserId,
      now,
    });

    return {
      ok: true,
      decision: ADMIN_ESCALATION_DECISION.REPOOL,
      editRequestId: issue.editRequestId,
      brandId: row.brandId,
      label: row.title || row.caption || "Edit request re-opened",
      loserUserId: lost.editorUserId ?? row.editorUserId,
      creatorUserId: row.creatorUserId,
    };
  });

  if (result.ok) {
    await closeEscalationAlert(result.editRequestId, adminUserId);
    await notifyEditorsRequestAvailable(
      result.editRequestId,
      result.brandId ?? null,
      result.label ?? "Edit request re-opened",
    ).catch(() => undefined);
    if (result.creatorUserId) {
      // editing-assignment-02/03 — an admin repool is not a missed deadline,
      // and it is one of the two events that leave `reclaimCount` alone, so it
      // needs its own discriminator or the NEXT return on this request is
      // deduped into silence.
      await notifyCreatorRequestReturnedToPool(
        result.editRequestId,
        result.creatorUserId,
        {
          cause: "ADMIN_REPOOL",
          actorUserId: adminUserId,
          eventStamp: now.getTime(),
        },
      ).catch(() => undefined);
    }
    if (result.loserUserId) {
      await notifyEditorClaimReturned(
        result.editRequestId,
        result.loserUserId,
        result.label ?? "an edit request",
        {
          cancelled: false,
          reclaimStamp: now.getTime(),
          cause: "ADMIN",
        },
      ).catch(() => undefined);
    }
  }

  if (result.ok) {
    return {
      ok: true,
      decision: result.decision,
      editRequestId: result.editRequestId,
    };
  }
  return { ok: false, status: result.status, message: result.message };
}

export async function decideAdminEditEscalation(input: {
  issueId: string;
  decision: string;
  adminUserId: string;
}): Promise<DecideAdminEditEscalationResult> {
  if (input.decision === ADMIN_ESCALATION_DECISION.KEEP) {
    return keepAdminEditEscalation(input.issueId, input.adminUserId);
  }
  if (input.decision === ADMIN_ESCALATION_DECISION.REPOOL) {
    return repoolAdminEditEscalation(input.issueId, input.adminUserId);
  }
  return {
    ok: false,
    status: 400,
    message: "Decision must be keep or repool.",
  };
}
