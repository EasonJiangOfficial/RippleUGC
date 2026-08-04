"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Member-facing personal to-do list for ONE community (the "To-Dos" tab). The
 * creator's coach assigns these with absolute date ranges; the creator checks
 * them off. Backed by /api/community/member/todos (filtered to this community)
 * + /api/community/todos/[id]/check.
 */
import { useEffect, useState } from "react";
import { Circle, CheckCircle2, ListChecks } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Todo {
  id: string;
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string;
  completedAt: string | null;
  status: Status;
}
interface Summary {
  communityId: string;
  communityName: string;
  total: number;
  done: number;
  todos: Todo[];
}

/** Status is spoken in the semantic tokens, never a raw Tailwind hue — the
 *  same three the roadmap and the leader-side editors use. */
const STATUS_COLOR: Record<Status, string> = {
  done: "text-[var(--color-success)]",
  overdue: "text-[var(--color-danger)]",
  due: "text-[var(--color-warning)]",
  upcoming: "text-themed-dim",
};

// UTC: date-only values are stored at UTC midnight; format in UTC so the day
// shown matches the worker/email day-index (US zones would otherwise show -1 day).
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function MemberTodoView({ communityId }: { communityId: string }) {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [loading, setLoading] = useState(true);

  async function reload() {
    const res = await fetch(`/api/community/member/todos`);
    if (res.ok) {
      const { summaries } = (await res.json()) as { summaries: Summary[] };
      const mine = summaries.find((s) => s.communityId === communityId);
      setTodos(mine?.todos ?? []);
    }
    setLoading(false);
  }
  useEffect(() => {
    void reload();
  }, [communityId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function toggle(todo: Todo) {
    await fetch(`/api/community/todos/${todo.id}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !todo.completedAt }),
    });
    void reload();
  }

  if (loading) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }
  if (!todos || todos.length === 0) {
    return (
      <EmptyState
        icon={ListChecks}
        title="No to-dos yet"
        description="When your coach assigns you something, it lands here with its dates — and you tick it off from this page."
      />
    );
  }

  const doneCount = todos.filter((t) => t.completedAt).length;

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-heading-2 text-themed">Your to-dos</h2>
          <span className="font-mono text-body-sm font-medium tabular-nums text-themed">
            {Math.round((doneCount / todos.length) * 100)}%
          </span>
        </div>
        <p className="mt-1 text-body-sm text-themed-muted">
          <span className="font-mono tabular-nums">
            {doneCount}/{todos.length}
          </span>{" "}
          complete
        </p>
      </div>

      <ul className="border border-[var(--hairline)] bg-[var(--surface)] divide-y divide-[var(--hairline)]">
        {todos.map((t) => (
          <li key={t.id} className="flex items-start gap-3 px-4 py-3">
            <button
              onClick={() => void toggle(t)}
              className="mt-0.5 shrink-0"
              aria-label={t.completedAt ? "Mark incomplete" : "Mark complete"}
            >
              {t.completedAt ? (
                <CheckCircle2 className="h-5 w-5 text-[var(--color-success)]" />
              ) : (
                <Circle className={`h-5 w-5 ${STATUS_COLOR[t.status]}`} />
              )}
            </button>
            <div className="min-w-0 flex-1">
              <p className={`text-body-sm ${t.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>
                {t.title}
              </p>
              {t.description && (
                <p className="mt-0.5 text-xs text-themed-muted">{t.description}</p>
              )}
              <p className="mt-1 font-mono text-mono-data tabular-nums text-themed-dim">
                {t.startDate
                  ? `${fmtDate(t.startDate)} – ${fmtDate(t.dueDate)}`
                  : `Due ${fmtDate(t.dueDate)}`}
                {t.status === "overdue" && !t.completedAt && (
                  <span className="ml-1 uppercase text-[var(--color-danger)]">
                    · overdue
                  </span>
                )}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
