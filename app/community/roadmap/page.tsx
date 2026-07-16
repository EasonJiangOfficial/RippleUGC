"use client";

/**
 * Community leader Roadmap builder. WEEKS are the primary organizer (nameable);
 * each step sits in a week with a day-range WITHIN that week (days 1–7, reset per
 * week — "Week 2 day 1–3" ≠ "Week 1 day 1–3"). Due dates derive per member from
 * their join date + ((week−1)×7 + day). Publish + see member progress. Backed by
 * /api/community/roadmap/*.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Map as MapIcon, Plus, Trash2, Loader2, Eye, EyeOff, Pencil } from "lucide-react";
import { formatDayRange, startOffsetOf } from "@/lib/community/roadmap-dates";

type FieldType = "TEXT" | "NUMBER" | "URL" | "PHONE" | "EMAIL";
type FieldMapping = "NONE" | "PORTFOLIO_URL" | "PHONE";
interface StepField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  mapping: FieldMapping;
}
/** A field being edited: `id` is null for a not-yet-saved new field. */
interface FieldDraft {
  id: string | null;
  label: string;
  type: FieldType;
  required: boolean;
  mapping: FieldMapping;
}
const FIELD_MAX = 10;
const FIELD_TYPE_OPTIONS: { value: FieldType; label: string }[] = [
  { value: "TEXT", label: "Text" },
  { value: "NUMBER", label: "Number" },
  { value: "URL", label: "URL" },
  { value: "PHONE", label: "Phone" },
  { value: "EMAIL", label: "Email" },
];
/** Mapping choices allowed for a field's type — a mapping only ever applies to
 *  the matching type (PORTFOLIO_URL↔URL, PHONE↔PHONE); every type also gets
 *  the always-valid "None" (collect-only, no auto-fill). */
const MAPPING_OPTIONS_BY_TYPE: Record<FieldType, { value: FieldMapping; label: string }[]> = {
  TEXT: [{ value: "NONE", label: "None (collect only)" }],
  NUMBER: [{ value: "NONE", label: "None (collect only)" }],
  URL: [
    { value: "NONE", label: "None (collect only)" },
    { value: "PORTFOLIO_URL", label: "Auto-fill: Portfolio link" },
  ],
  PHONE: [
    { value: "NONE", label: "None (collect only)" },
    { value: "PHONE", label: "Auto-fill: Phone number" },
  ],
  EMAIL: [{ value: "NONE", label: "None (collect only)" }],
};
const newFieldDraft = (): FieldDraft => ({
  id: null,
  label: "",
  type: "TEXT",
  required: false,
  mapping: "NONE",
});

interface Step {
  id: string;
  kind: "LESSON" | "TODO" | "MODULE";
  title: string;
  description: string | null;
  week: number;
  dueDayOffset: number;
  startDayOffset: number | null;
  notifyTeamOnComplete: boolean;
  lesson?: { id: string; title: string } | null;
  module?: { id: string; title: string } | null;
  fields?: StepField[];
}
interface WeekTitle {
  weekNumber: number;
  title: string | null;
}
interface LessonOpt {
  id: string;
  title: string;
}
interface ModuleOpt {
  id: string;
  title: string;
  courseTitle: string;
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

const clampDay = (n: number) => Math.min(7, Math.max(1, n));

export default function RoadmapBuilderPage() {
  const [roadmap, setRoadmap] = useState<{ title: string; published: boolean } | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [weekTitles, setWeekTitles] = useState<WeekTitle[]>([]);
  const [lessons, setLessons] = useState<LessonOpt[]>([]);
  const [modules, setModules] = useState<ModuleOpt[]>([]);
  const [progress, setProgress] = useState<ProgressMember[]>([]);
  const [loading, setLoading] = useState(true);
  // Roadmap MASTER toggle (Settings → Features) is off — the leader endpoints
  // 403/404 with { error: "roadmap_disabled" }; render a distinct state
  // instead of the misleading "no steps yet" empty view.
  const [disabled, setDisabled] = useState(false);

  // New-step form: a week + a day-range (1–7) WITHIN that week.
  const [kind, setKind] = useState<"LESSON" | "TODO" | "MODULE">("TODO");
  const [title, setTitle] = useState("");
  const [week, setWeek] = useState(1);
  const [dayStart, setDayStart] = useState(1);
  const [dayEnd, setDayEnd] = useState(1);
  const [lessonId, setLessonId] = useState("");
  const [moduleId, setModuleId] = useState("");
  const [notifyTeam, setNotifyTeam] = useState(false);

  const reload = useCallback(async () => {
    try {
      // Fetch the roadmap FIRST, standalone (not in the Promise.all below) so
      // a "disabled in settings" 404 can be distinguished from a genuine
      // error and short-circuit before the courses/progress calls.
      const rmRes = await fetch("/api/community/roadmap");
      if (!rmRes.ok) {
        const body = await rmRes.json().catch(() => ({}));
        if (rmRes.status === 404 && body?.error === "roadmap_disabled") {
          setDisabled(true);
          return;
        }
        throw new Error(body?.error ?? "Request failed");
      }
      setDisabled(false);
      const rm = await rmRes.json();

      const [courseData, prog] = await Promise.all([
        api("/api/community/courses", "GET").catch(() => ({ courses: [] })),
        api("/api/community/roadmap/progress", "GET").catch(() => ({ progress: null })),
      ]);
      setRoadmap(rm.roadmap);
      setSteps(rm.steps ?? []);
      setWeekTitles(rm.weeks ?? []);
      const courses = (courseData.courses ?? []) as {
        title: string;
        modules: { id: string; title: string; lessons: LessonOpt[] }[];
      }[];
      setLessons(courses.flatMap((c) => c.modules.flatMap((m) => m.lessons)));
      setModules(
        courses.flatMap((c) =>
          c.modules.map((m) => ({ id: m.id, title: m.title, courseTitle: c.title })),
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
    if (kind === "MODULE" && !moduleId) {
      alert("Pick a module for a module step.");
      return;
    }
    const w = Math.max(1, week);
    const end = clampDay(dayEnd);
    const start = Math.min(clampDay(dayStart), end);
    await api("/api/community/roadmap/steps", "POST", {
      kind,
      title: title.trim(),
      week: w,
      dueDayOffset: end - 1, // day 1 of the week = offset 0; end = the deadline
      ...(start < end ? { startDayOffset: start - 1 } : {}), // omit for a single day
      ...(kind === "LESSON" ? { lessonId } : {}),
      ...(kind === "MODULE" ? { moduleId } : {}),
      notifyTeamOnComplete: notifyTeam,
    });
    setTitle("");
    setLessonId("");
    setModuleId("");
    setNotifyTeam(false);
    void reload();
  }

  const renameWeek = useCallback(async (weekNumber: number, t: string) => {
    await api("/api/community/roadmap/weeks", "PUT", {
      weekNumber,
      title: t.trim() || null,
    });
    void reload();
  }, [reload]);

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-16 text-center">
        <MapIcon className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
        <h1 className="text-lg font-semibold text-themed">
          Roadmap is turned off
        </h1>
        <p className="mx-auto mt-1 max-w-md text-sm text-themed-muted">
          Roadmap is disabled in your settings — it&apos;s hidden from the
          nav and your members can&apos;t see it. Turn it back on to keep
          building.
        </p>
        <Link
          href="/settings"
          className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 transition-colors hover:text-blue-500 dark:text-blue-400"
        >
          Go to Settings
        </Link>
      </div>
    );
  }

  // Group by the step's WEEK (explicit), ordered by week → within-week deadline →
  // start. The displayed weeks are the union of weeks-with-steps and titled weeks.
  const titleMap = new Map(weekTitles.map((w) => [w.weekNumber, w.title]));
  const byWeek = new Map<number, Step[]>();
  const sorted = [...steps].sort(
    (a, b) =>
      a.week - b.week ||
      a.dueDayOffset - b.dueDayOffset ||
      startOffsetOf(a) - startOffsetOf(b),
  );
  for (const s of sorted) {
    (byWeek.get(s.week) ?? byWeek.set(s.week, []).get(s.week)!).push(s);
  }
  const weekNumbers = [...new Set([...byWeek.keys(), ...titleMap.keys()])].sort(
    (a, b) => a - b,
  );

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
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as "LESSON" | "TODO" | "MODULE")}
            className="rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed focus:outline-none"
          >
            <option value="TODO">To-do</option>
            <option value="LESSON">Watch a lesson</option>
            <option value="MODULE">Complete a module</option>
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              kind === "LESSON"
                ? "Step title (e.g. Watch: Intro)"
                : kind === "MODULE"
                  ? "Step title (e.g. Complete: Week 1 module)"
                  : "To-do (e.g. Post your first video)"
            }
            className="min-w-[12rem] flex-1 rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none"
          />
          <label className="inline-flex items-center gap-1.5 text-sm text-themed-muted">
            Week
            <input
              type="number"
              min={1}
              value={week}
              onChange={(e) => setWeek(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Week"
              className="w-14 rounded-lg border border-themed bg-transparent px-2 py-2 text-sm text-themed focus:outline-none"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-sm text-themed-muted">
            Day
            <input
              type="number"
              min={1}
              max={7}
              value={dayStart}
              onChange={(e) => {
                const v = clampDay(Number(e.target.value) || 1);
                setDayStart(v);
                if (v > dayEnd) setDayEnd(v);
              }}
              aria-label="Start day in week"
              className="w-14 rounded-lg border border-themed bg-transparent px-2 py-2 text-sm text-themed focus:outline-none"
            />
            <span className="text-xs text-themed-dim">–</span>
            <input
              type="number"
              min={1}
              max={7}
              value={dayEnd}
              onChange={(e) => setDayEnd(Math.max(dayStart, clampDay(Number(e.target.value) || dayStart)))}
              aria-label="End day in week (deadline)"
              className="w-14 rounded-lg border border-themed bg-transparent px-2 py-2 text-sm text-themed focus:outline-none"
            />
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
        {kind === "MODULE" && (
          <select
            value={moduleId}
            onChange={(e) => setModuleId(e.target.value)}
            className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed focus:outline-none"
          >
            <option value="">Pick a module…</option>
            {modules.map((m) => (
              <option key={m.id} value={m.id}>
                {m.courseTitle} · {m.title}
              </option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-2 text-sm text-themed-muted">
          <input
            type="checkbox"
            checked={notifyTeam}
            onChange={(e) => setNotifyTeam(e.target.checked)}
            className="h-4 w-4 rounded border-themed accent-[var(--color-primary)]"
          />
          Email the whole team when a member completes this step
        </label>
        <button
          onClick={() => void addStep()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:opacity-90"
        >
          <Plus className="h-4 w-4" /> Add step
        </button>
      </div>

      {/* Weeks */}
      {weekNumbers.length === 0 && (
        <p className="text-sm text-themed-muted">No steps yet — add the first one above.</p>
      )}
      <div className="space-y-6">
        {weekNumbers.map((wn) => (
          <WeekSection
            key={wn}
            weekNumber={wn}
            title={titleMap.get(wn) ?? null}
            steps={byWeek.get(wn) ?? []}
            onRename={renameWeek}
            onChange={reload}
          />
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

/** A named week section with its steps. The title is inline-editable. */
function WeekSection({
  weekNumber,
  title,
  steps,
  onRename,
  onChange,
}: {
  weekNumber: number;
  title: string | null;
  steps: Step[];
  onRename: (weekNumber: number, title: string) => void;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title ?? "");

  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-themed-dim">
          Week {weekNumber}
        </h2>
        {editing ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              setEditing(false);
              if ((draft.trim() || null) !== (title ?? null)) onRename(weekNumber, draft);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                setDraft(title ?? "");
                setEditing(false);
              }
            }}
            placeholder="Name this week…"
            maxLength={120}
            aria-label={`Name week ${weekNumber}`}
            className="rounded border border-themed bg-transparent px-2 py-0.5 text-xs text-themed focus:outline-none"
          />
        ) : (
          <button
            onClick={() => {
              setDraft(title ?? "");
              setEditing(true);
            }}
            className="text-xs text-themed-dim hover:text-themed"
            title="Name this week"
          >
            {title ? `· ${title}` : "· name week"}
          </button>
        )}
      </div>
      {steps.length > 0 ? (
        <ul className="space-y-2">
          {steps.map((s) => (
            <StepRow key={s.id} step={s} onChange={onChange} />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-themed-dim">No steps in this week yet.</p>
      )}
    </section>
  );
}

function StepRow({ step, onChange }: { step: Step; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(step.title);
  const [week, setWeek] = useState(step.week);
  const [dayStart, setDayStart] = useState(startOffsetOf(step) + 1);
  const [dayEnd, setDayEnd] = useState(step.dueDayOffset + 1);
  const [notifyTeam, setNotifyTeam] = useState(step.notifyTeamOnComplete);
  const [fieldDrafts, setFieldDrafts] = useState<FieldDraft[]>(
    (step.fields ?? []).map((f) => ({ ...f })),
  );
  // Fields only make sense on a manually-checkable step — LESSON steps
  // auto-complete via watch progress with zero input, so a required field
  // would be unsatisfiable (server 400s this too; the UI just never offers it).
  const supportsFields = step.kind === "TODO" || step.kind === "MODULE";

  function addField() {
    setFieldDrafts((prev) => (prev.length >= FIELD_MAX ? prev : [...prev, newFieldDraft()]));
  }
  function removeField(i: number) {
    setFieldDrafts((prev) => prev.filter((_, idx) => idx !== i));
  }
  function updateField(i: number, patch: Partial<FieldDraft>) {
    setFieldDrafts((prev) =>
      prev.map((f, idx) => {
        if (idx !== i) return f;
        const next = { ...f, ...patch };
        // A type change can invalidate the current mapping (e.g. URL→TEXT
        // while mapping=PORTFOLIO_URL) — reset to None so the payload never
        // sends an incompatible pair.
        if (patch.type && !MAPPING_OPTIONS_BY_TYPE[next.type].some((o) => o.value === next.mapping)) {
          next.mapping = "NONE";
        }
        return next;
      }),
    );
  }

  async function save() {
    const w = Math.max(1, week);
    const end = clampDay(dayEnd);
    const start = Math.min(clampDay(dayStart), end);
    await api(`/api/community/roadmap/steps/${step.id}`, "PATCH", {
      title: title.trim() || step.title,
      week: w,
      dueDayOffset: end - 1,
      startDayOffset: start < end ? start - 1 : null, // null collapses to a single day
      notifyTeamOnComplete: notifyTeam,
      ...(supportsFields
        ? {
            fields: fieldDrafts
              .filter((f) => f.label.trim())
              .map((f) => ({
                ...(f.id ? { id: f.id } : {}),
                label: f.label.trim(),
                type: f.type,
                required: f.required,
                mapping: f.mapping,
              })),
          }
        : {}),
    });
    setEditing(false);
    onChange();
  }

  function resetForm() {
    setTitle(step.title);
    setWeek(step.week);
    setDayStart(startOffsetOf(step) + 1);
    setDayEnd(step.dueDayOffset + 1);
    setNotifyTeam(step.notifyTeamOnComplete);
    setFieldDrafts((step.fields ?? []).map((f) => ({ ...f })));
  }

  if (editing) {
    return (
      <li className="space-y-2 rounded-lg surface-card px-4 py-3">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full rounded-md border border-themed bg-transparent px-2.5 py-1.5 text-sm text-themed focus:outline-none"
        />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-themed-muted">
            Week
            <input
              type="number"
              min={1}
              value={week}
              onChange={(e) => setWeek(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Week"
              className="w-14 rounded-md border border-themed bg-transparent px-2 py-1 text-sm text-themed focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-themed-muted">
            Day
            <input
              type="number"
              min={1}
              max={7}
              value={dayStart}
              onChange={(e) => {
                const v = clampDay(Number(e.target.value) || 1);
                setDayStart(v);
                if (v > dayEnd) setDayEnd(v);
              }}
              aria-label="Start day in week"
              className="w-14 rounded-md border border-themed bg-transparent px-2 py-1 text-sm text-themed focus:outline-none"
            />
            <span className="text-themed-dim">–</span>
            <input
              type="number"
              min={1}
              max={7}
              value={dayEnd}
              onChange={(e) => setDayEnd(Math.max(dayStart, clampDay(Number(e.target.value) || dayStart)))}
              aria-label="End day in week (deadline)"
              className="w-14 rounded-md border border-themed bg-transparent px-2 py-1 text-sm text-themed focus:outline-none"
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-xs text-themed-muted">
          <input
            type="checkbox"
            checked={notifyTeam}
            onChange={(e) => setNotifyTeam(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-themed accent-[var(--color-primary)]"
          />
          Email the whole team when a member completes this step
        </label>
        {supportsFields && (
          <div className="space-y-2 rounded-md border border-themed p-2">
            <p className="text-xs font-medium text-themed-muted">
              Input fields ({fieldDrafts.length}/{FIELD_MAX})
            </p>
            {fieldDrafts.map((f, i) => (
              <div key={f.id ?? `new-${i}`} className="flex flex-wrap items-center gap-1.5">
                <input
                  value={f.label}
                  onChange={(e) => updateField(i, { label: e.target.value })}
                  placeholder="Label (e.g. Portfolio URL)"
                  maxLength={200}
                  aria-label="Field label"
                  className="min-w-[9rem] flex-1 rounded-md border border-themed bg-transparent px-2 py-1 text-xs text-themed placeholder:text-themed-dim focus:outline-none"
                />
                <select
                  value={f.type}
                  onChange={(e) => updateField(i, { type: e.target.value as FieldType })}
                  aria-label="Field type"
                  className="rounded-md border border-themed bg-transparent px-1.5 py-1 text-xs text-themed focus:outline-none"
                >
                  {FIELD_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <select
                  value={f.mapping}
                  onChange={(e) => updateField(i, { mapping: e.target.value as FieldMapping })}
                  aria-label="Auto-fill mapping"
                  className="rounded-md border border-themed bg-transparent px-1.5 py-1 text-xs text-themed focus:outline-none"
                >
                  {MAPPING_OPTIONS_BY_TYPE[f.type].map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-xs text-themed-muted">
                  <input
                    type="checkbox"
                    checked={f.required}
                    onChange={(e) => updateField(i, { required: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-themed accent-[var(--color-primary)]"
                  />
                  Required
                </label>
                <button
                  onClick={() => removeField(i)}
                  aria-label="Remove field"
                  className="rounded p-1 text-red-400/60 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {fieldDrafts.length < FIELD_MAX && (
              <button
                onClick={addField}
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-primary)] hover:opacity-80"
              >
                <Plus className="h-3 w-3" /> Add field
              </button>
            )}
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:opacity-90">
            Save
          </button>
          <button
            onClick={() => {
              setEditing(false);
              resetForm();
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
          {step.kind === "LESSON"
            ? "🎬 lesson"
            : step.kind === "MODULE"
              ? "📦 module"
              : "✓ to-do"}{" "}
          ·{" "}
          {formatDayRange(step.startDayOffset, step.dueDayOffset).toLowerCase()}
        </span>
        {step.fields && step.fields.length > 0 && (
          <span className="ml-2 text-xs text-themed-dim">
            · {step.fields.length} field{step.fields.length === 1 ? "" : "s"}
          </span>
        )}
        {step.notifyTeamOnComplete && (
          <span
            className="ml-2 text-xs text-[var(--color-primary)]"
            title="The whole team is emailed when a member completes this step"
          >
            🔔 team
          </span>
        )}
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
