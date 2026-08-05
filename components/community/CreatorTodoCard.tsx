"use client";

/**
 * Creator-dashboard "personal to-dos" card. For each community the creator has
 * assigned to-dos in, shows the next 1–3 open items + a deep link into the
 * community's To-Dos tab. Self-hides when the creator has no to-dos. Backed by
 * /api/community/member/todos.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { ListChecks, ArrowRight, CheckCircle2, Circle, AlertCircle } from "lucide-react";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Todo {
  id: string;
  title: string;
  status: Status;
  startDate: string | null;
  dueDate: string;
  completedAt: string | null;
}
interface Summary {
  communityId: string;
  communityName: string;
  total: number;
  done: number;
  upcoming: Todo[];
}

// UTC: date-only values are stored at UTC midnight; format in UTC so the day
// shown matches the worker/email day-index (US zones would otherwise show -1 day).
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function CreatorTodoCard() {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/community/member/todos")
      .then((r) => (r.ok ? r.json() : { summaries: [] }))
      .then((d) => {
        if (active) setSummaries(d.summaries ?? []);
      })
      .catch(() => {
        if (active) setSummaries([]);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!summaries || summaries.length === 0) return null; // loading or none → hide

  return (
    <div className="space-y-4">
      {summaries.map((s) => (
        <CommunityTodoCard key={s.communityId} summary={s} />
      ))}
    </div>
  );
}

function CommunityTodoCard({ summary: s }: { summary: Summary }) {
  const complete = s.done >= s.total;
  const pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ListChecks className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
          <h3 className="truncate text-sm font-semibold text-themed">
            Your to-dos
            <span className="font-normal text-themed-dim"> · {s.communityName}</span>
          </h3>
        </div>
        <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{pct}%</span>
      </div>

      {complete ? (
        <p className="text-sm font-medium text-[var(--color-success)]">✓ All to-dos done — nice work!</p>
      ) : (
        <ul className="space-y-1.5">
          {s.upcoming.map((t) => (
            <li key={t.id} className="flex items-center gap-2 text-sm">
              <TodoGlyph status={t.status} />
              <span className="truncate text-themed">{t.title}</span>
              <span className="ml-auto shrink-0 text-xs text-themed-dim">
                {t.status === "overdue" ? (
                  <span className="font-medium text-[var(--color-danger)]">overdue</span>
                ) : (
                  `due ${fmtDate(t.dueDate)}`
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      <Link
        href={`/community-view/${s.communityId}?tab=todos`}
        className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[var(--color-primary)] transition hover:opacity-80"
      >
        View all to-dos <ArrowRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  );
}

function TodoGlyph({ status }: { status: Status }) {
  if (status === "overdue") return <AlertCircle className="h-4 w-4 shrink-0 text-[var(--color-danger)]" />;
  if (status === "done") return <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--color-success)]" />;
  return (
    <Circle
      className={`h-4 w-4 shrink-0 ${status === "due" ? "text-[var(--color-warning)]" : "text-themed-dim"}`}
    />
  );
}
