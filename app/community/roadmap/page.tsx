"use client";

/**
 * Community leader Roadmap builder. Build the shared onboarding checklist: steps
 * (watch-a-lesson or a generic to-do) with a due-day offset (relative to each
 * member's join date), publish, and see member progress. Backed by
 * /api/community/roadmap/* (phases 2–3).
 */
import { useCallback, useEffect, useState } from "react";
import { Map as MapIcon, Plus, Trash2, Loader2, Eye, EyeOff, Pencil } from "lucide-react";
import { formatDayRange, startOffsetOf } from "@/lib/community/roadmap-dates";

interface Step {
  id: string;
  kind: "LESSON" | "TODO";
  title: string;
  description: string | null;
  dueDayOffset: number;
  startDayOffset: number | null;
  lesson?: { id: string; title: string } | null;
}
interface LessonOpt {
  id: string;
  title: string;
}
interface ProgressMember {
  memberId: string;
  name: string | null;
  counts: { done: number; overdue: number; due: number; upcoming: number };
  pct: number;
}

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Request failed");
  return res.json();
}

const weekOf = (offset: number) => Math.floor(Math.max(0, offset) / 7) + 1;

export default function RoadmapBuilderPage() {
  const [roadmap, setRoadmap] = useState<{ title: string; published: boolean } | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [lessons, setLessons] = useState<LessonOpt[]>([]);
  const [progress, setProgress] = useState<ProgressMember[]>([]);
  const [loading, setLoading] = useState(true);

  // New-step form. A step can target a single day or a range (start–end).
  const [kind, setKind] = useState<"LESSON" | "TODO">("TODO");
  const [title, setTitle] = useState("");
  const [dayStart, setDayStart] = useState(1);
  const [dayEnd, setDayEnd] = useState(1);
  const [lessonId, setLessonId] = useState("");

  const reload = useCallback(async () => {
    try {
      const [rm, courseData, prog] = await Promise.all([
        api("/api/community/roadmap", "GET"),
        api("/api/community/courses", "GET").catch(() => ({ courses: [] })),
        api("/api/community/roadmap/progress", "GET").catch(() => ({ progress: null })),
      ]);
      setRoadmap(rm.roadmap);
      setSteps(rm.steps ?? []);
      setLessons(
        (courseData.courses ?? []).flatMap((c: { modules: { lessons: LessonOpt[] }[] }) =>
          c.modules.flatMap((m) => m.lessons),
        ),
      );
      setProgress(prog.progress?.members ?? []);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function addStep() {
    if (!title.trim()) return;
    if (kind === "LESSON" && !lessonId) {
      alert("Pick a lesson for a lesson step.");
      return;
    }
    const end = Math.max(1, dayEnd);
    const start = Math.min(Math.max(1, dayStart), end);
    await api("/api/community/roadmap/steps", "POST", {
      kind,
      title: title.trim(),
      dueDayOffset: end - 1, // day 1 = offset 0; end = the deadline
      ...(start < end ? { startDayOffset: start - 1 } : {}), // omit for a single day
      ...(kind === "LESSON" ? { lessonId } : {}),
    });
    setTitle("");
    setLessonId("");
    void reload();
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }

  // Group steps by the week they BEGIN (a "Days 1–3" step lives in week 1),
  // ordered by start then deadline.
  const byWeek = new Map<number, Step[]>();
  const sortedSteps = [...steps].sort(
    (a, b) => startOffsetOf(a) - startOffsetOf(b) || a.dueDayOffset - b.dueDayOffset,
  );
  for (const s of sortedSteps) {
    const w = weekOf(startOffsetOf(s));
    (byWeek.get(w) ?? byWeek.set(w, []).get(w)!).push(s);
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <header className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MapIcon className="h-6 w-6 text-[var(--color-primary)]" />
          <h1 className="text-2xl font-semibold text-themed">Roadmap</h1>
        </div>
        <button
          onClick={async () => {
            await api("/api/community/roadmap", "PUT", { published: !roadmap?.published });
            void reload();
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
            roadmap?.published ? "bg-emerald-500/15 text-emerald-500" : "surface-secondary text-themed-muted"
          }`}
        >
          {roadmap?.published ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          {roadmap?.published ? "Published" : "Draft"}
        </button>
      </header>

      {/* Add step */}
      <div className="mb-8 space-y-3 rounded-xl surface-card p-4">
        <div className="flex flex-wrap gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as "LESSON" | "TODO")}
            className="rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed focus:outline-none"
          >
            <option value="TODO">To-do</option>
            <option value="LESSON">Watch a lesson</option>
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === "LESSON" ? "Step title (e.g. Watch: Intro)" : "To-do (e.g. Post your first video)"}
            className="min-w-[12rem] flex-1 rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
          />
          <label className="inline-flex items-center gap-1.5 text-sm text-themed-muted">
            Day
            <input
              type="number"
              min={1}
              value={dayStart}
              onChange={(e) => {
                const v = Math.max(1, Number(e.target.value) || 1);
                setDayStart(v);
                if (v > dayEnd) setDayEnd(v);
              }}
              aria-label="Start day"
              className="w-14 rounded-lg border border-themed bg-transparent px-2 py-2 text-sm text-themed focus:outline-none"
            />
            <span className="text-xs text-themed-dim">–</span>
            <input
              type="number"
              min={1}
              value={dayEnd}
              onChange={(e) => setDayEnd(Math.max(dayStart, Number(e.target.value) || dayStart))}
              aria-label="End day (deadline)"
              className="w-14 rounded-lg border border-themed bg-transparent px-2 py-2 text-sm text-themed focus:outline-none"
            />
            <span className="text-xs text-themed-dim">(week {weekOf(Math.max(0, dayStart - 1))})</span>
          </label>
        </div>
        {kind === "LESSON" && (
          <select
            value={lessonId}
            onChange={(e) => setLessonId(e.target.value)}
            className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed focus:outline-none"
          >
            <option value="">Pick a lesson…</option>
            {lessons.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        )}
        <button
          onClick={() => void addStep()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          <Plus className="h-4 w-4" /> Add step
        </button>
      </div>

      {/* Steps by week */}
      {steps.length === 0 && (
        <p className="text-sm text-themed-muted">No steps yet — add the first one above.</p>
      )}
      <div className="space-y-6">
        {[...byWeek.entries()].map(([week, ws]) => (
          <section key={week}>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-themed-dim">Week {week}</h2>
            <ul className="space-y-2">
              {ws.map((s) => (
                <StepRow key={s.id} step={s} onChange={reload} />
              ))}
            </ul>
          </section>
        ))}
      </div>

      {/* Member progress */}
      {progress.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 text-sm font-semibold text-themed">Member progress</h2>
          <ul className="space-y-2">
            {progress.map((m) => (
              <li key={m.memberId} className="flex items-center gap-3 rounded-lg surface-card px-4 py-2.5">
                <span className="w-40 truncate text-sm text-themed">{m.name ?? "Member"}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full surface-secondary">
                  <div className="h-full rounded-full bg-[var(--color-primary)]" style={{ width: `${m.pct}%` }} />
                </div>
                <span className="w-10 text-right font-mono text-xs tabular-nums text-themed-muted">{m.pct}%</span>
                {m.counts.overdue > 0 && (
                  <span className="text-xs font-medium text-red-500">{m.counts.overdue} overdue</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function StepRow({ step, onChange }: { step: Step; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(step.title);
  const [dayStart, setDayStart] = useState(startOffsetOf(step) + 1);
  const [dayEnd, setDayEnd] = useState(step.dueDayOffset + 1);

  async function save() {
    const end = Math.max(1, dayEnd);
    const start = Math.min(Math.max(1, dayStart), end);
    await api(`/api/community/roadmap/steps/${step.id}`, "PATCH", {
      title: title.trim() || step.title,
      dueDayOffset: end - 1,
      startDayOffset: start < end ? start - 1 : null, // null collapses to a single day
    });
    setEditing(false);
    onChange();
  }

  if (editing) {
    return (
      <li className="space-y-2 rounded-lg surface-card px-4 py-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed focus:outline-none"
        />
        <label className="flex items-center gap-2 text-xs text-themed-muted">
          Day
          <input
            type="number"
            min={1}
            value={dayStart}
            onChange={(e) => {
              const v = Math.max(1, Number(e.target.value) || 1);
              setDayStart(v);
              if (v > dayEnd) setDayEnd(v);
            }}
            aria-label="Start day"
            className="w-14 rounded-md border border-themed bg-transparent px-2 py-1 text-sm text-themed focus:outline-none"
          />
          <span className="text-themed-dim">–</span>
          <input
            type="number"
            min={1}
            value={dayEnd}
            onChange={(e) => setDayEnd(Math.max(dayStart, Number(e.target.value) || dayStart))}
            aria-label="End day (deadline)"
            className="w-14 rounded-md border border-themed bg-transparent px-2 py-1 text-sm text-themed focus:outline-none"
          />
          <span className="text-themed-dim">(week {weekOf(Math.max(0, dayStart - 1))})</span>
        </label>
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-white hover:opacity-90">
            Save
          </button>
          <button
            onClick={() => {
              setEditing(false);
              setTitle(step.title);
              setDayStart(startOffsetOf(step) + 1);
              setDayEnd(step.dueDayOffset + 1);
            }}
            className="rounded-md surface-secondary px-3 py-1 text-xs text-themed-muted hover:text-themed"
          >
            Cancel
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="flex items-center justify-between gap-3 rounded-lg surface-card px-4 py-2.5">
      <button onClick={() => setEditing(true)} className="min-w-0 text-left" title="Edit step">
        <span className="text-sm text-themed hover:underline">{step.title}</span>
        <span className="ml-2 text-xs text-themed-dim">
          {step.kind === "LESSON" ? "🎬 lesson" : "✓ to-do"} ·{" "}
          {formatDayRange(step.startDayOffset, step.dueDayOffset).toLowerCase()}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        <button
          onClick={() => setEditing(true)}
          className="rounded p-1 text-themed-dim hover:text-themed"
          aria-label="Edit step"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={async () => {
            await api(`/api/community/roadmap/steps/${step.id}`, "DELETE");
            onChange();
          }}
          className="rounded p-1 text-red-400/60 hover:text-red-400"
          aria-label="Delete step"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </li>
  );
}
