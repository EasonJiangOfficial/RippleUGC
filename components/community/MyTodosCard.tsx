"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Creator-dashboard "My to-dos" card — the creator's OWN personal to-do list
 * (distinct from CreatorTodoCard, which shows to-dos a community leader assigned).
 * Add, edit, check off, and delete personal to-dos inline. Backed by
 * /api/community/self-todos (+ /[id] for edit/toggle/delete). Always visible so
 * the creator has an obvious place to add one, even when the list is empty.
 *
 * Add stays a fast title-only quick-add; the inline EDIT row exposes the full
 * field set (description + optional start→due range) the API already supports,
 * mirroring the leader's CreatorTodoEditor.
 */
import { useEffect, useState } from "react";
import {
  Plus,
  Trash2,
  CheckCircle2,
  Circle,
  AlertCircle,

  Pencil,
  X,
} from "lucide-react";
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
// DateField value (YYYY-MM-DD, UTC date part) from a stored ISO timestamp.
const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

const STATUS_COLOR: Record<Status, string> = {
  done: "text-[var(--color-success)]",
  overdue: "text-[var(--color-danger)]",
  due: "text-[var(--color-warning)]",
  upcoming: "text-themed-dim",
};

const editInputCls =
  "w-full rounded-lg border border-themed surface-secondary px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none";

export function MyTodosCard() {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [title, setTitle] = useState("");
  // Default the due date to today so a creator can add a to-do with just a title.
  const [dueDate, setDueDate] = useState(() => todayLocalISODate());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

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

  async function saveEdit(
    id: string,
    patch: { title: string; description: string; startDate: string; dueDate: string },
  ) {
    if (!patch.title.trim() || !patch.dueDate || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`/api/community/self-todos/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: patch.title.trim(),
          description: patch.description.trim() || null,
          startDate: patch.startDate || null,
          dueDate: patch.dueDate,
        }),
      });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: "" }));
        setErr(error || "Couldn't save changes");
        return;
      }
      setEditingId(null);
      await reload();
    } catch {
      setErr("Couldn't save changes");
    } finally {
      setSaving(false);
    }
  }

  if (todos === null) {
    return (
      <div className="flex items-center justify-center rounded-2xl surface-card p-5">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} className="text-themed-dim" />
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
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40"
        >
          <Plus className="h-4 w-4" /> Add
        </button>
      </div>
      {err && <p className="mb-2 text-xs text-[var(--color-danger)]">{err}</p>}

      {todos.length === 0 ? (
        <p className="text-sm text-themed-muted">No personal to-dos yet — add one above.</p>
      ) : (
        <ul className="space-y-1.5">
          {todos.map((t) =>
            editingId === t.id ? (
              <SelfTodoEditRow
                key={t.id}
                todo={t}
                busy={saving}
                onCancel={() => {
                  setEditingId(null);
                  setErr(null);
                }}
                onSave={(patch) => void saveEdit(t.id, patch)}
              />
            ) : (
              <li key={t.id} className="group flex items-start gap-2.5 text-sm">
                <button
                  onClick={() => void toggle(t)}
                  className="mt-0.5 shrink-0"
                  aria-label={t.completedAt ? "Mark incomplete" : "Mark complete"}
                >
                  {t.completedAt ? (
                    <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
                  ) : t.status === "overdue" ? (
                    <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />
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
                      <span className="font-medium text-[var(--color-danger)]">overdue</span>
                    ) : t.startDate ? (
                      `${fmtDate(t.startDate)} – ${fmtDate(t.dueDate)}`
                    ) : (
                      `due ${fmtDate(t.dueDate)}`
                    )}
                  </span>
                  {t.description && (
                    <p className="mt-0.5 text-xs text-themed-muted">{t.description}</p>
                  )}
                </div>
                <div className="flex shrink-0 gap-0.5">
                  <button
                    onClick={() => {
                      setErr(null);
                      setEditingId(t.id);
                    }}
                    className="text-themed-dim opacity-0 transition hover:text-themed group-hover:opacity-100"
                    aria-label="Edit to-do"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => void remove(t)}
                    className="text-themed-dim opacity-0 transition hover:text-[var(--color-danger)] group-hover:opacity-100"
                    aria-label="Delete to-do"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

/** Inline edit form for one self-to-do — full field set (title, description,
 * optional start→due range). Mirrors the leader editor's TodoEditRow. The
 * Save guard refuses an empty title, a missing due date, or start > due (the
 * same rule the API + DB CHECK enforce) so the round-trip can't 400. */
function SelfTodoEditRow({
  todo,
  busy,
  onCancel,
  onSave,
}: {
  todo: Todo;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: { title: string; description: string; startDate: string; dueDate: string }) => void;
}) {
  const [title, setTitle] = useState(todo.title);
  const [description, setDescription] = useState(todo.description ?? "");
  const [startDate, setStartDate] = useState(toDateInput(todo.startDate));
  const [dueDate, setDueDate] = useState(toDateInput(todo.dueDate));

  const startAfterDue = !!startDate && !!dueDate && startDate > dueDate;
  const canSave = !!title.trim() && !!dueDate && !startAfterDue && !busy;

  return (
    <li className="space-y-2 rounded-lg border border-[var(--color-primary)] surface-secondary p-3">
      <input
        className={editInputCls}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={200}
        aria-label="To-do title"
      />
      <input
        className={editInputCls}
        placeholder="Description (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={2000}
        aria-label="To-do description"
      />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1 text-xs text-themed-dim">
          Start (optional)
          <DateField
            value={startDate}
            onChange={setStartDate}
            size="sm"
            placeholder="Start date"
            className="mt-1 w-full"
          />
        </div>
        <div className="flex-1 text-xs text-themed-dim">
          Due
          <DateField
            value={dueDate}
            onChange={setDueDate}
            size="sm"
            placeholder="Due date"
            className="mt-1 w-full"
          />
        </div>
      </div>
      {startAfterDue && (
        <p className="text-xs text-[var(--color-danger)]">Start date must be on or before the due date.</p>
      )}
      <div className="flex gap-2">
        <button
          onClick={() => onSave({ title, description, startDate, dueDate })}
          disabled={!canSave}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40"
        >
          Save
        </button>
        <button
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 rounded-lg surface-card px-3 py-1.5 text-sm text-themed-muted transition hover:text-themed"
        >
          <X className="h-3.5 w-3.5" /> Cancel
        </button>
      </div>
    </li>
  );
}
