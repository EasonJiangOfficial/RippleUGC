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

/** Labels, statuses, dates — the mono data voice (Ripple V2.1). */
const MICRO = "font-mono text-micro uppercase text-themed-muted";
/** The step kind as a typographic label; the emoji tags are retired. */
const KIND_LABEL: Partial<Record<Step["kind"], string>> = {
  LESSON: "Lesson",
  MODULE: "Module",
};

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
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  embedded?: boolean;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [loaded, setLoaded] = useState(false);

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
            {steps.map((s) => (
              <li key={s.id} className="flex items-start gap-3 px-3 py-2.5">
                <span className="mt-0.5 shrink-0">
                  <StatusIcon status={s.status} completed={!!s.completedAt} />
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
