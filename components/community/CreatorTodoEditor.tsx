"use client";

/**
 * Leader-facing PERSONAL to-do editor for one member, on BOTH leader
 * creator-detail pages (community + brand). The leader assigns to-dos with an
 * optional start→due date range; the member checks them off on their own
 * dashboard. Backed by `${apiPrefix}/[id]/todos(+/[todoId])`. Always rendered
 * (the leader needs an empty state to add the first to-do).
 *
 * `readOnly` (read-only "View as") drops EVERY mutation control — the add
 * composer and the per-row edit/delete affordances — because the impersonation
 * middleware 403s every non-GET /api/* while that cookie is present. Same rule
 * and prop name as ProgressLogTimeline / CreatorTracker on the same pages.
 */
import { useEffect, useState } from "react";
import { ListChecks, Plus, Trash2, Pencil, CheckCircle2, Circle, AlertCircle, X } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { DateField, todayLocalISODate } from "@/components/ui/DateField";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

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

// Date-only values are stored at UTC midnight; format in UTC so the displayed
// day matches the worker/email day-index (else US zones show the prior day).
const fmt = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// DateField value (YYYY-MM-DD, UTC date part) from a stored ISO timestamp.
const toDateInput = (iso: string | null) => (iso ? iso.slice(0, 10) : "");

function StatusIcon({ status, completed }: { status: Status; completed: boolean }) {
  if (completed) return <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />;
  if (status === "overdue") return <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />;
  if (status === "due") return <Circle className="h-4 w-4 text-[var(--color-warning)]" />;
  return <Circle className="h-4 w-4 text-themed-dim" />;
}

// The one input treatment: `.glass-input` (app/globals.css) already IS the
// V2.1 field — raised fill, 1px load-bearing `--input-border`, radius 0, and a
// focus state that is an accent border plus a 1px accent ring. This used to be
// a hand-rolled copy of all four, repeated verbatim in three sibling editors.
const inputCls = "glass-input w-full px-3 py-2 text-body-sm";

export function CreatorTodoEditor({
  memberId,
  apiPrefix,
  /** Read-only "View as": render the list WITHOUT any mutation control. */
  readOnly = false,
  /** When true (tab pane): skip GlassCard shell + title header. */
  embedded = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  readOnly?: boolean;
  embedded?: boolean;
}) {
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // Add form
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startDate, setStartDate] = useState("");
  // Default the due date to today; start stays optional/empty.
  const [dueDate, setDueDate] = useState(() => todayLocalISODate());

  async function reload() {
    const res = await fetch(`${apiPrefix}/${memberId}/todos`);
    if (res.ok) setTodos((await res.json()).todos ?? []);
    else setTodos([]);
  }
  useEffect(() => {
    void reload();
  }, [memberId, apiPrefix]); // eslint-disable-line react-hooks/exhaustive-deps

  async function add() {
    if (!title.trim() || !dueDate || busy) return;
    setBusy(true);
    const res = await fetch(`${apiPrefix}/${memberId}/todos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title.trim(),
        description: description.trim() || null,
        startDate: startDate || null,
        dueDate,
      }),
    });
    setBusy(false);
    if (res.ok) {
      setTitle("");
      setDescription("");
      setStartDate("");
      setDueDate(todayLocalISODate());
      await reload();
    }
  }

  async function remove(id: string) {
    if (busy) return;
    setBusy(true);
    await fetch(`${apiPrefix}/${memberId}/todos/${id}`, { method: "DELETE" });
    setBusy(false);
    await reload();
  }

  async function toggle(t: Todo) {
    if (busy) return;
    setBusy(true);
    await fetch(`${apiPrefix}/${memberId}/todos/${t.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !t.completedAt }),
    });
    setBusy(false);
    await reload();
  }

  async function saveEdit(id: string, patch: { title: string; description: string; startDate: string; dueDate: string }) {
    if (!patch.title.trim() || !patch.dueDate || busy) return;
    setBusy(true);
    const res = await fetch(`${apiPrefix}/${memberId}/todos/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: patch.title.trim(),
        description: patch.description.trim() || null,
        startDate: patch.startDate || null,
        dueDate: patch.dueDate,
      }),
    });
    setBusy(false);
    if (res.ok) {
      setEditingId(null);
      await reload();
    }
  }

  const body = (
    <>
      {!embedded && (
        <div className="mb-5 flex items-center gap-3 border-b border-[var(--border-strong)] pb-4">
          <ListChecks className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-heading-3 text-themed">Personal to-dos</h2>
          {todos && todos.length > 0 && (
            <span className="ml-auto text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted">
              {todos.filter((t) => t.completedAt).length}/{todos.length} done
            </span>
          )}
        </div>
      )}
      {embedded && todos && todos.length > 0 && (
        <div className="mb-4 flex justify-end">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted">
            {todos.filter((t) => t.completedAt).length}/{todos.length} done
          </span>
        </div>
      )}

      {todos && todos.length > 0 ? (
        <ul className="mb-5 space-y-2">
          {todos.map((t) =>
            editingId === t.id && !readOnly ? (
              <TodoEditRow
                key={t.id}
                todo={t}
                busy={busy}
                onCancel={() => setEditingId(null)}
                onSave={(patch) => void saveEdit(t.id, patch)}
              />
            ) : (
              <li
                key={t.id}
                className="flex items-start gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5"
              >
                {readOnly ? (
                  <span className="mt-0.5 shrink-0">
                    <StatusIcon status={t.status} completed={!!t.completedAt} />
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void toggle(t)}
                    disabled={busy}
                    className="mt-0.5 shrink-0 disabled:opacity-40"
                    aria-label={t.completedAt ? "Mark incomplete" : "Mark complete"}
                  >
                    <StatusIcon status={t.status} completed={!!t.completedAt} />
                  </button>
                )}
                <div className="min-w-0 flex-1">
                  <p className={`text-body-sm ${t.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>
                    {t.title}
                  </p>
                  {t.description && (
                    <p className="mt-0.5 text-xs text-themed-muted">{t.description}</p>
                  )}
                  <p className="mt-0.5 text-mono-data tabular-nums text-themed-dim">
                    {t.startDate ? `${fmt(t.startDate)} – ${fmt(t.dueDate)}` : `Due ${fmt(t.dueDate)}`}
                    {t.status === "overdue" && !t.completedAt && (
                      <span className="ml-1 uppercase text-[var(--color-danger)]">· overdue</span>
                    )}
                    {t.completedAt && (
                      <span className="ml-1 text-[var(--color-success)]">· done {fmt(t.completedAt)}</span>
                    )}
                  </p>
                </div>
                {!readOnly && (
                  <div className="flex shrink-0 gap-1">
                    <button
                      onClick={() => setEditingId(t.id)}
                      className="p-1.5 text-themed-dim transition-colors duration-state ease-state hover:text-themed"
                      aria-label="Edit to-do"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => void remove(t.id)}
                      className="p-1.5 text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)]"
                      aria-label="Delete to-do"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="mb-5 text-body-sm text-themed-muted">
          {readOnly
            ? "No personal to-dos yet."
            : "No personal to-dos yet. Add one below: it shows up on this creator’s dashboard."}
        </p>
      )}

      {/* Add form — the leader's only write path here, so it goes entirely
          under "View as" (the middleware would 403 the POST anyway). */}
      {!readOnly && (
        <div className="space-y-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
          <input
            className={inputCls}
            placeholder="To-do title (e.g. Post 3 reels this week)"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
          />
          <input
            className={inputCls}
            placeholder="Description (optional)"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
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
          <button
            onClick={() => void add()}
            disabled={!title.trim() || !dueDate || busy}
            className="inline-flex items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-3 py-2 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
          >
            <Plus className="h-4 w-4" /> Add to-do
          </button>
        </div>
      )}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}

function TodoEditRow({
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

  return (
    <li className="space-y-2 border border-[var(--color-primary)] bg-[var(--surface-secondary)] p-3">
      <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <input
        className={inputCls}
        placeholder="Description (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={2000}
      />
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1 text-xs text-themed-dim">
          Start (optional)
          <DateField value={startDate} onChange={setStartDate} size="sm" placeholder="Start date" className="mt-1 w-full" />
        </div>
        <div className="flex-1 text-xs text-themed-dim">
          Due
          <DateField value={dueDate} onChange={setDueDate} size="sm" placeholder="Due date" className="mt-1 w-full" />
        </div>
      </div>
      <div className="flex gap-2">
        <button
          onClick={() => onSave({ title, description, startDate, dueDate })}
          disabled={!title.trim() || !dueDate || busy}
          className="inline-flex items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-3 py-1.5 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
        >
          Save
        </button>
        <button
          onClick={onCancel}
          className="inline-flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <X className="h-3.5 w-3.5" /> Cancel
        </button>
      </div>
    </li>
  );
}
