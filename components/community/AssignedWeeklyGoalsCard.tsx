"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Target, ArrowRight, CheckCircle2, Circle, AlertCircle } from "lucide-react";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Goal {
  id: string;
  title: string;
  status: Status;
  /** The deadline DAY at 00:00Z (WeeklyGoalView.dueDate). Formatted in UTC. */
  dueDate?: string;
  completedAt: string | null;
}

const fmtDue = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
interface Summary {
  orgId: string;
  orgName: string;
  orgType: "BRAND" | "COMMUNITY";
  total: number;
  done: number;
  upcoming: Goal[];
  goals: Goal[];
}

export function AssignedWeeklyGoalsCard() {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);
  const reload = useCallback(async () => {
    try {
      const r = await fetch("/api/community/member/weekly-goals");
      const d = r.ok ? await r.json() : { summaries: [] };
      setSummaries(d.summaries ?? []);
    } catch {
      setSummaries([]);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function toggle(goalId: string, completed: boolean) {
    await fetch(`/api/community/weekly-goals/${goalId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed }),
    });
    void reload();
  }

  if (!summaries || summaries.length === 0) return null;

  return (
    <div className="space-y-4">
      {summaries.map((s) => (
        <OrgWeeklyGoalsCard key={s.orgId} summary={s} onToggle={toggle} />
      ))}
    </div>
  );
}

function OrgWeeklyGoalsCard({
  summary: s,
  onToggle,
}: {
  summary: Summary;
  onToggle: (id: string, completed: boolean) => void;
}) {
  const complete = s.done >= s.total;
  const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
  const openGoals = s.goals.filter((g) => !g.completedAt).slice(0, 3);
  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Target className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <h3 className="truncate text-sm font-semibold text-themed">
            Weekly goals
            <span className="font-normal text-themed-dim"> · {s.orgName}</span>
          </h3>
        </div>
        <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{pct}%</span>
      </div>

      {complete ? (
        <p className="text-sm font-medium text-[var(--color-success)]">✓ All weekly goals done, nice work!</p>
      ) : (
        <ul className="space-y-1.5">
          {openGoals.map((g) => (
            <li key={g.id} className="flex items-center gap-2 text-sm">
              <button onClick={() => onToggle(g.id, true)} className="shrink-0" aria-label="Mark complete">
                <GoalGlyph status={g.status} completed={!!g.completedAt} />
              </button>
              <span className="truncate text-themed">{g.title}</span>
              {g.status === "overdue" ? (
                <span className="ml-auto shrink-0 text-xs font-medium text-[var(--color-danger)]">overdue</span>
              ) : g.dueDate ? (
                <span className="ml-auto shrink-0 text-xs tabular-nums text-themed-dim">{fmtDue(g.dueDate)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {s.orgType === "COMMUNITY" && (
        <Link
          href={`/community-view/${s.orgId}?tab=weekly-goals`}
          className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] transition hover:opacity-80"
        >
          View all goals <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}

function GoalGlyph({ status, completed }: { status: Status; completed: boolean }) {
  if (completed) return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-success)]" />;
  if (status === "overdue") return <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-danger)]" />;
  return <Circle className={`h-4 w-4 shrink-0 ${status === "due" ? "text-[var(--color-warning)]" : "text-themed-dim"}`} />;
}
