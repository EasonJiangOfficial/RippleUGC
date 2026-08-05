"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useEffect, useState } from "react";
import { Plus, Trash2, CheckCircle2, Circle, AlertCircle, Pencil, X } from "lucide-react";

type Status = "done" | "overdue" | "due" | "upcoming";
interface Goal {
  id: string; title: string; description: string | null; weekStartDate: string;
  dueDate: string; completedAt: string | null; status: Status;
}
const STATUS_COLOR: Record<Status, string> = { done: "text-[var(--color-success)]", overdue: "text-[var(--color-danger)]", due: "text-[var(--color-warning)]", upcoming: "text-themed-dim" };
const editInputCls = "w-full rounded-lg border border-themed surface-secondary px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none";
function currentWeekStart(): string {
  const d = new Date(); const day = d.getUTCDay(); const daysFromMonday = day === 0 ? 6 : day - 1;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - daysFromMonday)).toISOString().slice(0, 10);
}
export function MyWeeklyGoalsCard() {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [title, setTitle] = useState(""); const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null); const [editingId, setEditingId] = useState<string | null>(null);
  const weekStart = currentWeekStart();
  async function reload() {
    try {
      const res = await fetch("/api/community/weekly-goals");
      if (res.ok) { const { goals: all } = (await res.json()) as { goals: Goal[] }; setGoals(all.filter((g) => g.weekStartDate.startsWith(weekStart))); }
      else setGoals([]);
    } catch { setGoals([]); }
  }
  useEffect(() => { void reload(); }, [weekStart]);
  async function add() {
    const t = title.trim(); if (!t || saving) return; setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/community/weekly-goals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: t, weekStartDate: weekStart }) });
      if (!res.ok) { const { error } = await res.json().catch(() => ({ error: "" })); setErr(error || "Couldn't add goal"); return; }
      setTitle(""); await reload();
    } catch { setErr("Couldn't add goal"); } finally { setSaving(false); }
  }
  async function toggle(goal: Goal) {
    setGoals((prev) => prev?.map((g) => g.id === goal.id ? { ...g, completedAt: g.completedAt ? null : new Date().toISOString() } : g) ?? prev);
    await fetch(`/api/community/weekly-goals/${goal.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ completed: !goal.completedAt }) }).catch(() => {});
    void reload();
  }
  async function remove(goal: Goal) {
    setGoals((prev) => prev?.filter((g) => g.id !== goal.id) ?? prev);
    await fetch(`/api/community/weekly-goals/${goal.id}`, { method: "DELETE" }).catch(() => {}); void reload();
  }
  async function saveEdit(id: string, patch: { title: string; description: string }) {
    if (!patch.title.trim() || saving) return; setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/community/weekly-goals/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: patch.title.trim(), description: patch.description.trim() || null }) });
      if (!res.ok) { const { error } = await res.json().catch(() => ({ error: "" })); setErr(error || "Couldn't save changes"); return; }
      setEditingId(null); await reload();
    } catch { setErr("Couldn't save changes"); } finally { setSaving(false); }
  }
  if (goals === null) return <div className="flex items-center justify-center rounded-2xl surface-card p-5"><RippleLoader variant="inline" hideLabel color="current" label="Loading" size={20} className="text-themed-dim" /></div>;
  const done = goals.filter((g) => g.completedAt).length; const pct = goals.length > 0 ? Math.round((done / goals.length) * 100) : 0;
  return (
    <div className="rounded-2xl surface-card p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div><h3 className="text-sm font-semibold text-themed">Personal weekly goals</h3><p className="text-xs text-themed-dim">This week</p></div>
        {goals.length > 0 && <span className="shrink-0 text-sm font-bold tabular-nums text-themed">{pct}%</span>}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void add(); }} placeholder="Add a weekly goal…" maxLength={200} className="min-w-0 flex-1 rounded-lg border border-themed bg-transparent px-3 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]" />
        <button onClick={() => void add()} disabled={!title.trim() || saving} className="inline-flex items-center gap-1 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40"><Plus className="h-4 w-4" /> Add</button>
      </div>
      {err && <p className="mb-2 text-xs text-[var(--color-danger)]">{err}</p>}
      {goals.length === 0 ? <p className="text-sm text-themed-muted">No weekly goals yet — add one above.</p> : (
        <ul className="space-y-1.5">{goals.map((g) => editingId === g.id ? (
          <GoalEditRow key={g.id} goal={g} busy={saving} onCancel={() => { setEditingId(null); setErr(null); }} onSave={(patch) => void saveEdit(g.id, patch)} />
        ) : (
          <li key={g.id} className="group flex items-start gap-2.5 text-sm">
            <button onClick={() => void toggle(g)} className="mt-0.5 shrink-0" aria-label={g.completedAt ? "Mark incomplete" : "Mark complete"}>
              {g.completedAt ? <CheckCircle2 className="h-4 w-4 text-[var(--color-success)]" /> : g.status === "overdue" ? <AlertCircle className="h-4 w-4 text-[var(--color-danger)]" /> : <Circle className={`h-4 w-4 ${STATUS_COLOR[g.status]}`} />}
            </button>
            <div className="min-w-0 flex-1"><span className={g.completedAt ? "text-themed-dim line-through" : "text-themed"}>{g.title}</span>{g.status === "overdue" && !g.completedAt && <span className="ml-2 text-xs font-medium text-[var(--color-danger)]">overdue</span>}{g.description && <p className="mt-0.5 text-xs text-themed-muted">{g.description}</p>}</div>
            <div className="flex shrink-0 gap-0.5">
              <button onClick={() => { setErr(null); setEditingId(g.id); }} className="text-themed-dim opacity-0 transition hover:text-themed group-hover:opacity-100" aria-label="Edit goal"><Pencil className="h-4 w-4" /></button>
              <button onClick={() => void remove(g)} className="text-themed-dim opacity-0 transition hover:text-[var(--color-danger)] group-hover:opacity-100" aria-label="Delete goal"><Trash2 className="h-4 w-4" /></button>
            </div>
          </li>
        ))}</ul>
      )}
    </div>
  );
}
function GoalEditRow({ goal, busy, onCancel, onSave }: { goal: Goal; busy: boolean; onCancel: () => void; onSave: (patch: { title: string; description: string }) => void; }) {
  const [title, setTitle] = useState(goal.title); const [description, setDescription] = useState(goal.description ?? "");
  const canSave = !!title.trim() && !busy;
  return (
    <li className="space-y-2 rounded-lg border border-[var(--color-primary)] surface-secondary p-3">
      <input className={editInputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} aria-label="Goal title" />
      <input className={editInputCls} placeholder="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} aria-label="Goal description" />
      <div className="flex gap-2">
        <button onClick={() => onSave({ title, description })} disabled={!canSave} className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 disabled:opacity-40">Save</button>
        <button onClick={onCancel} className="inline-flex items-center gap-1.5 rounded-lg surface-card px-3 py-1.5 text-sm text-themed-muted transition hover:text-themed"><X className="h-3.5 w-3.5" /> Cancel</button>
      </div>
    </li>
  );
}
