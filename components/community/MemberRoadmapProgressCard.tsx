"use client";

/**
 * Leader-facing per-member roadmap progress, rendered on BOTH leader
 * creator-detail pages (`app/community/creators/[id]`, `app/brand/creators/[id]`).
 * Shows exactly what the member sees (their join-relative dates + status), so
 * the leader can tell who is on track — PLUS, since 2026-08-15 (owner: "on the
 * team side I should be able to check off items on my end for my creators
 * aswell"), a "Mark done" action on steps the leader is allowed to complete.
 * Hides itself entirely when there's no published roadmap or the member has no
 * steps. Backed by `${apiPrefix}/[id]/roadmap` (read) and
 * `${apiPrefix}/[id]/roadmap/steps/[stepId]/check` (leader completion) —
 * Roadmap is a SHARED org surface (both COMMUNITY and BRAND orgs build one at
 * /community/roadmap resp. /brand/roadmap), so each side reads/writes through
 * its own guard.
 *
 * A step is NON-ACTIONABLE (no button, an inline reason instead of a control
 * that would just 409/400) when it mirrors one of the server's own refusals —
 * see lib/community/roadmap-leader-check.ts:
 *  - a LESSON step (completion is DERIVED from the member finishing every
 *    linked lesson — a leader can never override that);
 *  - a TODO/MODULE step with an outstanding linked-lesson PREREQUISITE (#79);
 *  - a step with an unanswered REQUIRED field (there is no leader-side field
 *    input here, so this always refuses rather than submitting blanks).
 * These mirror the gates client-side so a leader never sees a button that's
 * guaranteed to fail — defense in depth, the server enforces the same rules.
 */
import { useEffect, useState } from "react";
import { Map as MapIcon, CheckCircle2, Circle, AlertCircle, Lock } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";
import { useToast } from "@/lib/toast-context";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Step {
  id: string;
  kind: "LESSON" | "TODO" | "MODULE";
  title: string;
  week: number;
  weekTitle: string | null;
  status: Status;
  startDate: string | null;
  dueDate: string;
  completedAt: string | null;
  /** null = the member completed it themselves. */
  completedByUserId: string | null;
  completedByName: string | null;
  lessonsTotal: number;
  lessonsFinished: number;
  fields: { id: string; label: string; required: boolean; value: string | null }[];
}
interface Progress {
  memberName: string | null;
  title: string;
  steps: Step[];
  total: number;
  done: number;
  overdue: number;
  pct: number;
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Labels, statuses, dates — the mono data voice (Ripple V2.1). */
const MICRO = "font-mono text-micro uppercase text-themed-muted";
/** The step kind as a typographic label; the emoji tags are retired. */
const KIND_LABEL: Partial<Record<Step["kind"], string>> = {
  LESSON: "Lesson",
  MODULE: "Module",
};

/**
 * Why a leader can't complete this step directly, or null when they can.
 * Mirrors handleLeaderCompleteRoadmapStep's refusal order exactly.
 */
function leaderBlockReason(step: Step): string | null {
  if (step.kind === "LESSON" && step.lessonsTotal > 0) {
    return "Completes automatically once the member finishes every linked lesson";
  }
  if (step.kind !== "LESSON" && step.lessonsTotal > 0 && step.lessonsFinished < step.lessonsTotal) {
    return "Waiting on the member to finish every linked lesson";
  }
  if (step.fields.some((f) => f.required && !f.value)) {
    return "Needs info only the member can provide";
  }
  return null;
}

function StatusIcon({
  status,
  completed,
  blocked,
}: {
  status: Status;
  completed: boolean;
  blocked: boolean;
}) {
  if (completed) return <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />;
  if (blocked) return <Lock className="h-4 w-4 text-themed-dim" />;
  if (status === "overdue") return <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />;
  if (status === "due") return <Circle className="h-4 w-4 text-[var(--color-warning)]" />;
  return <Circle className="h-4 w-4 text-themed-dim" />;
}

export function MemberRoadmapProgressCard({
  memberId,
  apiPrefix,
  /** When true (tab pane): skip GlassCard/header and show an empty state
   *  instead of self-hiding, so the parent tab layout stays stable. */
  embedded = false,
  /** Read-only "View as": render every row WITHOUT the leader "Mark done"
   *  control. Same prop/shape as every other CreatorMemberOpsCard pane. */
  readOnly = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  embedded?: boolean;
  readOnly?: boolean;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [checkingStep, setCheckingStep] = useState<string | null>(null);
  const toast = useToast();

  async function load() {
    try {
      const r = await fetch(`${apiPrefix}/${memberId}/roadmap`);
      const d = r.ok ? await r.json() : { progress: null };
      setProgress(d.progress);
    } catch {
      /* leave prior state on a transient failure */
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
  }, [memberId, apiPrefix]); // eslint-disable-line react-hooks/exhaustive-deps

  async function markDone(step: Step) {
    setCheckingStep(step.id);
    try {
      const res = await fetch(`${apiPrefix}/${memberId}/roadmap/steps/${step.id}/check`, {
        method: "POST",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(
          typeof body?.error === "string" ? body.error : "Couldn't check that off. Please try again.",
        );
        return;
      }
      await load();
    } catch {
      toast.error("Couldn't check that off. Please try again.");
    } finally {
      setCheckingStep(null);
    }
  }

  // Standalone: hide until loaded / empty. Embedded: quiet empty/loading state.
  if (!loaded) {
    if (!embedded) return null;
    return <p className="text-body-sm text-themed-dim">Loading…</p>;
  }
  if (!progress || progress.total === 0) {
    if (!embedded) return null;
    return (
      <p className="text-body-sm text-themed-muted">
        No published roadmap for this member yet.
      </p>
    );
  }

  /** done/total + overdue, in the mono data voice. Shared by both headers. */
  const counts = (
    <span className={MICRO}>
      {progress.done}/{progress.total} done
      {progress.overdue > 0 && (
        <span className="ml-2 text-[var(--color-danger)]">{progress.overdue} overdue</span>
      )}
    </span>
  );

  const body = (
    <>
      {!embedded && (
        <div className="mb-5 flex items-center justify-between gap-3 border-b border-[var(--hairline)] pb-4">
          <div className="flex items-center gap-3">
            <MapIcon className="h-5 w-5 text-[var(--color-primary)]" />
            <h2 className="text-heading-3 text-themed">Roadmap progress</h2>
          </div>
          {counts}
        </div>
      )}

      {embedded && <div className="mb-4 flex items-center justify-end">{counts}</div>}

      <div className="mb-6">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className={MICRO}>{progress.title}</span>
          <span className="font-mono text-mono-data tabular-nums text-themed">
            {progress.pct}%
          </span>
        </div>
        {/* Radius 0, no pill: a plotted bar, not a lozenge. */}
        <div className="h-1.5 bg-[var(--surface-secondary)]">
          <div
            className="h-full bg-[var(--color-primary)] transition-[width] duration-state ease-state"
            style={{ width: `${progress.pct}%` }}
          />
        </div>
      </div>

      {groupByWeek(progress.steps).map(({ week, weekTitle, steps }) => (
        <div key={week} className="mt-6 first:mt-0">
          <p className={`mb-2 ${MICRO}`}>
            Week {week}
            {weekTitle && <span className="text-themed-dim"> · {weekTitle}</span>}
          </p>
          <ul className="border border-[var(--hairline)] divide-y divide-[var(--hairline)]">
            {steps.map((s) => {
              const blockReason = leaderBlockReason(s);
              const canMarkDone = !readOnly && !s.completedAt && !blockReason;
              return (
                <li key={s.id} className="flex items-start gap-3 px-3 py-2.5">
                  <span className="mt-0.5 shrink-0">
                    <StatusIcon
                      status={s.status}
                      completed={!!s.completedAt}
                      blocked={!s.completedAt && !!blockReason}
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-body-sm ${s.completedAt ? "text-themed-dim line-through" : "text-themed"}`}
                    >
                      {s.title}
                    </p>
                    <p className={`mt-1 ${MICRO}`}>
                      {KIND_LABEL[s.kind] ? `${KIND_LABEL[s.kind]} · ` : ""}
                      {s.startDate
                        ? `${fmt(s.startDate)} – ${fmt(s.dueDate)}`
                        : `Due ${fmt(s.dueDate)}`}
                      {s.status === "overdue" && !s.completedAt && (
                        <span className="ml-1 text-[var(--color-danger)]">· overdue</span>
                      )}
                      {s.completedAt && (
                        <span className="ml-1 text-[var(--color-success)]">
                          · done {fmt(s.completedAt)}
                          {s.completedByName && ` by ${s.completedByName}`}
                        </span>
                      )}
                      {!s.completedAt && blockReason && (
                        <span className="ml-1 text-themed-dim">· {blockReason}</span>
                      )}
                    </p>
                  </div>
                  {canMarkDone && (
                    <button
                      type="button"
                      onClick={() => void markDone(s)}
                      disabled={checkingStep === s.id}
                      className="shrink-0 self-center border border-[var(--hairline)] px-2 py-1 text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-50"
                    >
                      {checkingStep === s.id ? "…" : "Mark done"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}

/** Group already-ordered (by week) steps into contiguous week sections. */
function groupByWeek(
  steps: Step[],
): { week: number; weekTitle: string | null; steps: Step[] }[] {
  const groups: { week: number; weekTitle: string | null; steps: Step[] }[] = [];
  for (const s of steps) {
    const last = groups[groups.length - 1];
    if (last && last.week === s.week) last.steps.push(s);
    else groups.push({ week: s.week, weekTitle: s.weekTitle, steps: [s] });
  }
  return groups;
}
