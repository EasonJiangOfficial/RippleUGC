"use client";

/**
 * Leader-facing weekly goal editor for one creator (community or brand).
 *
 * `readOnly` (read-only "View as") drops EVERY mutation control — the composer
 * and the per-row edit/delete affordances — because the impersonation
 * middleware 403s every non-GET /api/* while that cookie is present. Same rule
 * and prop name as ProgressLogTimeline / CreatorTracker on the same pages.
 */
import { useEffect, useState } from "react";
import { Target, Plus, Trash2, Pencil, CheckCircle2, Circle, AlertCircle, X } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type { MemberOpsApiPrefix } from "@/components/community/member-ops-api";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Goal {
  id: string;
  title: string;
  description: string | null;
  weekStartDate: string;
  dueDate: string;
  completedAt: string | null;
  status: Status;
  /** null = the creator completed it themselves; non-null = a leader did, on their behalf. */
  completedByUserId: string | null;
  completedByName: string | null;
}

function currentWeekStart(): string {
  const d = new Date();
  const day = d.getUTCDay();
  const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday))
    .toISOString()
    .slice(0, 10);
}

const fmtWeek = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The deadline, in UTC: `dueDate` is the deadline DAY at 00:00Z, so a local
 *  zone west of UTC would otherwise print the day before. */
const fmtDue = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/** Sunday 00:00Z of the week starting `weekStart` — the website's default deadline. */
const weekEndIso = (weekStart: string) =>
  new Date(Date.parse(`${weekStart}T00:00:00.000Z`) + 6 * 86_400_000).toISOString();

/**
 * A goal belongs on this week's list while it SPANS the week: started on or
 * before it, due on or after its Monday. A /goal set in Discord can run for
 * several weeks (owner 2026-11-07: "allow me to set when the deadline of the
 * goal is"); a plain weekly goal spans exactly its own week, as before.
 * Same rule as getAssignedWeeklyGoalSummariesForMember on the student side.
 */
const spansWeek = (g: { weekStartDate: string; dueDate: string }, weekStart: string) =>
  g.weekStartDate.slice(0, 10) <= weekStart && g.dueDate.slice(0, 10) >= weekStart;

/**
 * Most urgent first, the order the student sees (compareByUrgency in
 * lib/community/weekly-goals.ts): open goals by deadline, then newer week,
 * then title; done goals last, newest first. A goal carried over from last
 * week and due tomorrow sits above this week's Sunday goals.
 */
function byUrgency(a: Goal, b: Goal): number {
  if (!!a.completedAt !== !!b.completedAt) return a.completedAt ? 1 : -1;
  if (a.completedAt && b.completedAt) return b.completedAt.localeCompare(a.completedAt);
  return (
    a.dueDate.localeCompare(b.dueDate) ||
    b.weekStartDate.localeCompare(a.weekStartDate) ||
    a.title.localeCompare(b.title)
  );
}

const fmtDone = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// The one input treatment: `.glass-input` (app/globals.css) already IS the
// V2.1 field — raised fill, 1px load-bearing `--input-border`, radius 0, and a
// focus state that is an accent border plus a 1px accent ring. This used to be
// a hand-rolled copy of all four, repeated verbatim in three sibling editors.
const inputCls = "glass-input w-full px-3 py-2 text-body-sm";

export function CreatorWeeklyGoalEditor({
  memberId,
  apiPrefix,
  orgLabel = "team",
  /** Read-only "View as": render the list WITHOUT any mutation control. */
  readOnly = false,
  /** When true (tab pane): skip GlassCard shell + title header. */
  embedded = false,
}: {
  memberId: string;
  apiPrefix: MemberOpsApiPrefix;
  orgLabel?: string;
  readOnly?: boolean;
  embedded?: boolean;
}) {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const weekStart = currentWeekStart();

  async function reload() {
    const res = await fetch(`${apiPrefix}/${memberId}/weekly-goals`);
    if (res.ok) {
      const data = (await res.json()) as { goals: Goal[] };
      setGoals((data.goals ?? []).filter((g) => spansWeek(g, weekStart)).sort(byUrgency));
    } else setGoals([]);
  }

  useEffect(() => {
    void reload();
  }, [memberId, apiPrefix, weekStart]);

  async function add() {
    if (!title.trim() || busy) return;
    setBusy(true);
    const res = await fetch(`${apiPrefix}/${memberId}/weekly-goals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: title.trim(),
        description: description.trim() || null,
        weekStartDate: weekStart,
      }),
    });
    setBusy(false);
    if (res.ok) {
      setTitle("");
      setDescription("");
      await reload();
    }
  }

  async function remove(id: string) {
    if (busy) return;
    setBusy(true);
    await fetch(`${apiPrefix}/${memberId}/weekly-goals/${id}`, { method: "DELETE" });
    setBusy(false);
    await reload();
  }

  /** Owner: "I should be able to change the completion status ... on the team
   *  side, not only creator side" — the leader twin of the creator's own
   *  toggle in MemberAssignedWeeklyGoalsView. */
  async function toggle(g: Goal) {
    if (busy) return;
    setBusy(true);
    await fetch(`${apiPrefix}/${memberId}/weekly-goals/${g.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !g.completedAt }),
    });
    setBusy(false);
    await reload();
  }

  async function saveEdit(id: string, patch: { title: string; description: string }) {
    if (!patch.title.trim() || busy) return;
    setBusy(true);
    const res = await fetch(`${apiPrefix}/${memberId}/weekly-goals/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: patch.title.trim(),
        description: patch.description.trim() || null,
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
          <Target className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-heading-3 text-themed">Weekly goals</h2>
          {goals && goals.length > 0 && (
            <span className="ml-auto text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted">
              {goals.filter((g) => g.completedAt).length}/{goals.length} done this week
            </span>
          )}
        </div>
      )}
      {embedded && goals && goals.length > 0 && (
        <div className="mb-4 flex justify-end">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] tabular-nums text-themed-muted">
            {goals.filter((g) => g.completedAt).length}/{goals.length} done this week
          </span>
        </div>
      )}

      {goals && goals.length > 0 ? (
        <ul className="mb-5 space-y-2">
          {goals.map((g) =>
            editingId === g.id && !readOnly ? (
              <GoalEditRow
                key={g.id}
                goal={g}
                busy={busy}
                onCancel={() => setEditingId(null)}
                onSave={(patch) => void saveEdit(g.id, patch)}
              />
            ) : (
              <li key={g.id} className="flex items-start gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
                {readOnly ? (
                  <span className="mt-0.5 shrink-0">
                    {g.completedAt ? (
                      <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
                    ) : g.status === "overdue" ? (
                      <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />
                    ) : (
                      <Circle className={`h-4 w-4 ${g.status === "due" ? "text-[var(--color-warning)]" : "text-themed-dim"}`} />
                    )}
                  </span>
                ) : (
                  <button
                    onClick={() => void toggle(g)}
                    disabled={busy}
                    className="mt-0.5 shrink-0 disabled:opacity-40"
                    aria-label={g.completedAt ? "Mark incomplete" : "Mark complete"}
                  >
                    {g.completedAt ? (
                      <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" />
                    ) : g.status === "overdue" ? (
                      <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" />
                    ) : (
                      <Circle className={`h-4 w-4 ${g.status === "due" ? "text-[var(--color-warning)]" : "text-themed-dim"}`} />
                    )}
                  </button>
                )}
                <div className="min-w-0 flex-1">
                  <p className={`text-body-sm ${g.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>{g.title}</p>
                  {g.description && <p className="mt-0.5 text-xs text-themed-muted">{g.description}</p>}
                  <p className="mt-0.5 text-mono-data tabular-nums text-themed-dim">
                    {g.completedAt ? (
                      <>
                        Done {fmtDone(g.completedAt)}
                        {g.completedByName && <> · by {g.completedByName}</>}
                      </>
                    ) : (
                      <>
                        Due {fmtDue(g.dueDate)}
                        {g.status === "overdue" && (
                          <span className="ml-1 uppercase text-[var(--color-danger)]">· overdue</span>
                        )}
                      </>
                    )}
                  </p>
                </div>
                {!readOnly && (
                  <div className="flex shrink-0 gap-1">
                    <button onClick={() => setEditingId(g.id)} className="p-1.5 text-themed-dim transition-colors duration-state ease-state hover:text-themed" aria-label="Edit goal">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button onClick={() => void remove(g.id)} className="p-1.5 text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)]" aria-label="Delete goal">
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
            ? "No weekly goals assigned for this week."
            : "No weekly goals assigned for this week. Add one below: it shows on this creator’s dashboard."}
        </p>
      )}

      {/* Composer — the leader's only write path here, so it goes entirely
          under "View as" (the middleware would 403 the POST anyway). */}
      {!readOnly && (
        <div className="space-y-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3">
          <input className={inputCls} placeholder="Goal title (e.g. Post 5 reels)" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          <input className={inputCls} placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
          <p className="text-xs text-themed-dim">
            Assigns to the week of {fmtWeek(`${weekStart}T00:00:00.000Z`)}, due {fmtDue(weekEndIso(weekStart))} ({orgLabel}).
          </p>
          <button
            onClick={() => void add()}
            disabled={!title.trim() || busy}
            className="inline-flex items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-3 py-2 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
          >
            <Plus className="h-4 w-4" /> Add weekly goal
          </button>
        </div>
      )}
    </>
  );

  return embedded ? <div>{body}</div> : <GlassCard>{body}</GlassCard>;
}

function GoalEditRow({
  goal,
  busy,
  onCancel,
  onSave,
}: {
  goal: Goal;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: { title: string; description: string }) => void;
}) {
  const [title, setTitle] = useState(goal.title);
  const [description, setDescription] = useState(goal.description ?? "");
  return (
    <li className="space-y-2 border border-[var(--color-primary)] bg-[var(--surface-secondary)] p-3">
      <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      <input className={inputCls} placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
      <div className="flex gap-2">
        <button onClick={() => onSave({ title, description })} disabled={!title.trim() || busy} className="inline-flex items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-3 py-1.5 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-40">Save</button>
        <button onClick={onCancel} className="inline-flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"><X className="h-3.5 w-3.5" /> Cancel</button>
      </div>
    </li>
  );
}
