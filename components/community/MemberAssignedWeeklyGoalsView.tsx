"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { Circle, CheckCircle2, AlertCircle } from "lucide-react";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Goal {
  id: string;
  title: string;
  description: string | null;
  /** The deadline DAY at 00:00Z (WeeklyGoalView.dueDate). Formatted in UTC. */
  dueDate: string;
  completedAt: string | null;
  status: Status;
  /** null = the creator completed it themselves; non-null = a leader did, on their behalf. */
  completedByUserId: string | null;
  completedByName: string | null;
}
interface Summary {
  orgId: string;
  orgName: string;
  total: number;
  done: number;
  goals: Goal[];
}

const fmtDue = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

const STATUS_COLOR: Record<Status, string> = {
  done: "text-[var(--color-success)]",
  overdue: "text-[var(--color-danger)]",
  due: "text-[var(--color-warning)]",
  upcoming: "text-themed-dim",
};

export function MemberAssignedWeeklyGoalsView({ communityId }: { communityId: string }) {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [loading, setLoading] = useState(true);

  async function reload() {
    const res = await fetch("/api/community/member/weekly-goals");
    if (res.ok) {
      const { summaries } = (await res.json()) as { summaries: Summary[] };
      const mine = summaries.find((s) => s.orgId === communityId);
      setGoals(mine?.goals ?? []);
    } else setGoals([]);
    setLoading(false);
  }

  useEffect(() => {
    void reload();
  }, [communityId]);

  async function toggle(goal: Goal) {
    await fetch(`/api/community/weekly-goals/${goal.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !goal.completedAt }),
    });
    void reload();
  }

  if (loading) {
    return (
      <div className="flex min-h-[20vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }
  if (!goals || goals.length === 0) {
    return <p className="text-sm text-themed-muted">No weekly goals assigned by your coach this week.</p>;
  }

  const doneCount = goals.filter((g) => g.completedAt).length;
  return (
    <div>
      <p className="mb-3 text-xs text-themed-dim tabular-nums">{doneCount}/{goals.length} complete</p>
      <ul className="space-y-2">
        {goals.map((g) => (
          <li key={g.id} className="flex items-start gap-2.5 text-sm">
            <button onClick={() => void toggle(g)} className="mt-0.5 shrink-0" aria-label={g.completedAt ? "Mark incomplete" : "Mark complete"}>
              {g.completedAt ? (
                <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
              ) : g.status === "overdue" ? (
                <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />
              ) : (
                <Circle className={`h-4 w-4 ${STATUS_COLOR[g.status]}`} />
              )}
            </button>
            <div className="min-w-0 flex-1">
              <span className={g.completedAt ? "text-themed-dim line-through" : "text-themed"}>{g.title}</span>
              {g.description && <p className="mt-0.5 text-xs text-themed-muted">{g.description}</p>}
              {!g.completedAt && g.dueDate && (
                <p className={`mt-0.5 text-xs tabular-nums ${g.status === "overdue" ? "text-[var(--color-danger)]" : "text-themed-dim"}`}>
                  {g.status === "overdue" ? "Was due" : "Due"} {fmtDue(g.dueDate)}
                </p>
              )}
              {g.completedAt && g.completedByName && (
                <p className="mt-0.5 text-xs text-themed-dim">Marked done by {g.completedByName}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
