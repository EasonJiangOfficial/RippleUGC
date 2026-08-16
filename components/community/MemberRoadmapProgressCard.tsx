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
 */
import { useEffect, useState } from "react";
import { Map as MapIcon, CheckCircle2, Circle, AlertCircle } from "lucide-react";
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

  const body = (
    <>
      {!embedded && (
        <div className="mb-5 flex items-center justify-between gap-3 border-b border-themed pb-4">
          <div className="flex items-center gap-3">
            <MapIcon className="h-5 w-5 text-[var(--color-primary)]" />
            <h2 className="text-base font-semibold text-themed">Roadmap progress</h2>
          </div>
          <span className="text-xs text-themed-muted tabular-nums">
            {progress.done}/{progress.total} done
            {progress.overdue > 0 && (
              <span className="ml-2 font-medium text-[var(--color-danger)]">
                {progress.overdue} overdue
              </span>
            )}
          </span>
        </div>
      )}

      {embedded && (
        <div className="mb-4 flex items-center justify-end">
          <span className="text-xs text-themed-muted tabular-nums">
            {progress.done}/{progress.total} done
            {progress.overdue > 0 && (
              <span className="ml-2 font-medium text-[var(--color-danger)]">
                {progress.overdue} overdue
              </span>
            )}
          </span>
        </div>
      )}

      <div className="mb-5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-xs text-themed-dim">{progress.title}</span>
          <span className="text-sm font-semibold tabular-nums text-themed">
            {progress.pct}%
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-full surface-secondary">
          <div
            className="h-full rounded-full bg-[var(--color-primary)] transition-all"
            style={{ width: `${progress.pct}%` }}
          />
        </div>
      </div>

      {groupByWeek(progress.steps).map(({ week, weekTitle, steps }) => (
        <div key={week} className="mt-4 first:mt-0">
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-themed-dim">
            Week {week}
            {weekTitle && <span className="text-themed-muted"> · {weekTitle}</span>}
          </p>
          <ul className="space-y-2">
            {steps.map((s) => (
          <li
            key={s.id}
            className="flex items-start gap-3 rounded-lg surface-secondary px-3 py-2.5"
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
                {s.kind === "LESSON" ? "🎬 lesson · " : ""}
                {s.kind === "MODULE" ? "📦 module · " : ""}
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
