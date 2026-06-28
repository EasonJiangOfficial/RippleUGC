"use client";

/**
 * Creator-dashboard "My to-dos" card — the creator's OWN personal to-do list
 * (distinct from CreatorTodoCard, which shows to-dos a community leader assigned).
 * Add, check off, and delete personal to-dos inline. Backed by
 * /api/community/self-todos (+ /[id] for toggle/delete). Always visible so the
 * creator has an obvious place to add one, even when the list is empty.
 */
import { useEffect, useState } from "react";
import { Plus, Trash2, CheckCircle2, Circle, AlertCircle, Loader2 } from "lucide-react";
import { DateField, todayLocalISODate } from "@/components/ui/DateField";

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

// UTC: date-only values are stored at UTC midnight; format in UTC so the day
// shown matches what was entered (US zones would otherwise show -1 day).
const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const STATUS_COLOR: Record<Status, string> = {
  done: "text-emerald-500",
  overdue: "text-red-500",
  due: "text-amber-500",
  upcoming: "text-themed-dim",
};

export function MyTodosCard() {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [title, setTitle] = useState("");
  // Default the due date to today so a creator can add a to-do with just a title.
  const [dueDate, setDueDate] = useState(() => todayLocalISODate());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function reload() {
    try {
      const res = await fetch("/api/community/self-todos");
      if (res.ok) {
        const { todos } = (await res.json()) as { todos: Todo[] };
        setTodos(todos);
      } else {
        setTodos([]);
      }
    } catch {
      setTodos([]);
    }
  }
  useEffect(() => {
    void reload();
  }, []);

  async function add() {
    const t = title.trim();
    if (!t || !dueDate || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch("/api/community/self-todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: t, dueDate }),
      });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: "" }));
        setErr(error || "Couldn't add to-do");
        return;
      }
      setTitle("");
      setDueDate(todayLocalISODate());
      await reload();
    } catch {
      setErr("Couldn't add to-do");
    } finally {
      setSaving(false);
    }
  }

  async function toggle(todo: Todo) {
    // Optimistic: flip locally, then persist.
    setTodos((prev) =>
      prev?.map((t) =>
        t.id === todo.id ? { ...t, completedAt: t.completedAt ? null : new Date().toISOString() } : t,
      ) ?? prev,
    );
    await fetch(`/api/community/self-todos/${todo.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !todo.completedAt }),
    }).catch(() => {});
    void reload();
  }

  async function remove(todo: Todo) {
    setTodos((prev) => prev?.filter((t) => t.id !== todo.id) ?? prev);
    await fetch(`/api/community/self-todos/${todo.id}`, { method: "DELETE" }).catch(() => {});
    void reload();
  }

  if (todos === null) {
    return (
      <div className="flex items-center justify-center rounded-2xl surface-card p-5">
        <Loader2 className="h-5 w-5 animate-spin text-themed-dim" />
      </div>
    );
  }

  const done = todos.filter((t) => t.completedAt).length;
  const pct = todos.length > 0 ? Math.round((done / todos.length) * 100) : 0;

  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-themed">My to-dos</h3>
        {todos.length > 0 && (
          <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{pct}%</span>
        )}
      </div>

      {/* Add form */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void add();
          }}
          placeholder="Add a to-do…"
          maxLength={200}
          className="min-w-0 flex-1 rounded-lg border border-themed bg-transparent px-3 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
        />
        <DateField
          value={dueDate}
          onChange={setDueDate}
          size="sm"
          placeholder="Due date"
        />
        <button
          onClick={() => void add()}
          disabled={!title.trim() || !dueDate || saving}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-40"
        >
          <Plus className="h-4 w-4" /> Add
        </button>
      </div>
      {err && <p className="mb-2 text-xs text-red-500">{err}</p>}

      {todos.length === 0 ? (
        <p className="text-sm text-themed-muted">No personal to-dos yet — add one above.</p>
      ) : (
        <ul className="space-y-1.5">
          {todos.map((t) => (
            <li key={t.id} className="group flex items-start gap-2.5 text-sm">
              <button
                onClick={() => void toggle(t)}
                className="mt-0.5 shrink-0"
                aria-label={t.completedAt ? "Mark incomplete" : "Mark complete"}
              >
                {t.completedAt ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                ) : t.status === "overdue" ? (
                  <AlertCircle className="h-4 w-4 text-red-500" />
                ) : (
                  <Circle className={`h-4 w-4 ${STATUS_COLOR[t.status]}`} />
                )}
              </button>
              <div className="min-w-0 flex-1">
                <span
                  className={t.completedAt ? "text-themed-dim line-through" : "text-themed"}
                >
                  {t.title}
                </span>
                <span className="ml-2 text-xs text-themed-dim">
                  {t.status === "overdue" && !t.completedAt ? (
                    <span className="font-medium text-red-500">overdue</span>
                  ) : (
                    `due ${fmtDate(t.dueDate)}`
                  )}
                </span>
              </div>
              <button
                onClick={() => void remove(t)}
                className="shrink-0 text-themed-dim opacity-0 transition hover:text-red-500 group-hover:opacity-100"
                aria-label="Delete to-do"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
