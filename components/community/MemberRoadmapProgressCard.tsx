"use client";

/**
 * Leader-facing per-member roadmap progress, rendered on BOTH leader
 * creator-detail pages (`app/community/creators/[id]`, `app/brand/creators/[id]`).
 * Read-only — shows exactly what the member sees (their join-relative dates +
 * status), so the leader can tell who is on track. Hides itself entirely when
 * there's no published roadmap or the member has no steps. Backed by
 * `${apiPrefix}/[id]/roadmap` — Roadmap is a SHARED org surface (both COMMUNITY
 * and BRAND orgs build one at /community/roadmap resp. /brand/roadmap), so each
 * side reads its own org's progress through its own guard.
 *
 * COMPACT (2026-10-23): the step list only. The week holding today is open and
 * every other week is folded into a native `<details>` (a red mark on a folded
 * week that has an overdue step, a green one on a finished week). No "x/y done"
 * or % figure here — the roadmap's progress figure has ONE home, the "now" line
 * in the creator page's identity block (owner: one home per figure).
 */
import { useEffect, useState } from "react";
import {
  Map as MapIcon,
  CheckCircle2,
  ChevronRight,
  Circle,
  AlertCircle,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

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

function StatusIcon({ status, completed }: { status: Status; completed: boolean }) {
  if (completed) return <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />;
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
  /** Read-only "View as": render the list WITHOUT the check-off control. */
  readOnly = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  embedded?: boolean;
  readOnly?: boolean;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  async function reload() {
    const res = await fetch(`${apiPrefix}/${memberId}/roadmap`);
    if (res.ok) {
      const d = (await res.json()) as { progress: Progress | null };
      setProgress(d.progress);
    } else {
      setProgress(null);
    }
  }

  useEffect(() => {
    let active = true;
    fetch(`${apiPrefix}/${memberId}/roadmap`)
      .then((r) => (r.ok ? r.json() : { progress: null }))
      .then((d) => {
        if (active) setProgress(d.progress);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [memberId, apiPrefix]);

  async function toggle(step: Step) {
    if (readOnly || busy) return;
    setBusy(true);
    await fetch(`${apiPrefix}/${memberId}/roadmap/steps/${step.id}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !step.completedAt }),
    });
    await reload();
    setBusy(false);
  }

  // Standalone: hide until loaded / empty. Embedded: quiet empty/loading state.
  if (!loaded) {
    if (!embedded) return null;
    return <p className="text-sm text-themed-dim">Loading…</p>;
  }
  if (!progress || progress.total === 0) {
    if (!embedded) return null;
    return (
      <p className="text-sm text-themed-muted">
        No published roadmap for this member yet.
      </p>
    );
  }

  const currentWeek = weekHoldingToday(progress.steps);

  const body = (
    <>
      {!embedded && (
        <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
          <MapIcon className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-base font-semibold text-themed">Roadmap progress</h2>
        </div>
      )}

      {groupByWeek(progress.steps).map(({ week, weekTitle, steps }) => {
        const overdue = steps.some((s) => s.status === "overdue" && !s.completedAt);
        const finished = steps.every((s) => s.completedAt);
        return (
          <details
            key={week}
            open={week === currentWeek}
            className="group"
            data-testid={`roadmap-week-${week}`}
          >
            {/* An interactive control, so NO caps (typography-hierarchy guard). */}
            <summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 text-xs font-semibold text-themed-muted transition hover:text-themed [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90"
                aria-hidden
              />
              <span className="min-w-0 truncate">
                Week {week}
                {weekTitle && <span className="font-normal text-themed-dim"> · {weekTitle}</span>}
              </span>
              {overdue ? (
                <span className="ml-auto shrink-0">
                  <AlertCircle className="h-3.5 w-3.5 text-[var(--color-danger)]" aria-hidden />
                  <span className="sr-only">Has overdue steps</span>
                </span>
              ) : finished ? (
                <span className="ml-auto shrink-0">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-success)]" aria-hidden />
                  <span className="sr-only">All steps done</span>
                </span>
              ) : null}
            </summary>
            <ul className="mb-2 mt-0.5 space-y-1.5">
              {steps.map((s) => (
                <li
                  key={s.id}
                  className="flex items-start gap-3 surface-secondary px-3 py-2"
                >
                  {readOnly ? (
                    <span className="mt-0.5 shrink-0">
                      <StatusIcon status={s.status} completed={!!s.completedAt} />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void toggle(s)}
                      disabled={busy}
                      className="mt-0.5 shrink-0 disabled:opacity-40"
                      aria-label={s.completedAt ? "Mark incomplete" : "Mark complete"}
                    >
                      <StatusIcon status={s.status} completed={!!s.completedAt} />
                    </button>
                  )}
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm ${s.completedAt ? "text-themed-dim line-through" : "text-themed"}`}
                    >
                      {s.title}
                    </p>
                    <p className="mt-0.5 text-xs text-themed-dim">
                      {s.kind === "LESSON" ? "Lesson · " : ""}
                      {s.kind === "MODULE" ? "Module · " : ""}
                      {s.startDate
                        ? `${fmt(s.startDate)} – ${fmt(s.dueDate)}`
                        : `Due ${fmt(s.dueDate)}`}
                      {s.status === "overdue" && !s.completedAt && (
                        <span className="ml-1 font-medium text-[var(--color-danger)]">· overdue</span>
                      )}
                      {s.completedAt && (
                        <span className="ml-1 text-[var(--color-success)]">
                          · done {fmt(s.completedAt)}
                        </span>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}

/**
 * The week the member is in today: the first week (steps arrive in week order)
 * holding a step whose deadline is today or later, by the same UTC-day math as
 * `stepStatus` (lib/community/roadmap-dates.ts). Every deadline passed → the
 * last week. Date-based on purpose, not "first unfinished week": checking a
 * step off never moves which week is open under the leader's cursor.
 */
function weekHoldingToday(steps: Step[]): number | undefined {
  const today = Math.floor(Date.now() / 86400000);
  const next = steps.find(
    (s) => Math.floor(new Date(s.dueDate).getTime() / 86400000) >= today,
  );
  return (next ?? steps[steps.length - 1])?.week;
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
