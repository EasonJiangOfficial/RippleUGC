"use client";

/**
 * Member-facing roadmap: the shared checklist with due dates derived from the
 * member's join date, grouped by week. TODO + MODULE steps toggle via the check
 * route; LESSON steps complete automatically when watched. A LESSON step linking
 * a live lesson renders a clickable row (video first-frame thumbnail + deep-link
 * into the Course tab with that lesson pre-selected); a deleted lesson falls
 * back to the read-only "Watch in the Course tab" text. A MODULE step renders the
 * module's published lesson list (each a deep-link into the Course tab), and the
 * member marks the whole module done themselves once they've worked through it.
 * Backed by /api/community/member/roadmap + /api/community/roadmap/steps/[id]/check.
 */
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, Circle, CheckCircle2, PlayCircle, Layers } from "lucide-react";
import { startOffsetOf } from "@/lib/community/roadmap-dates";
import { RoadmapJourneyTrack } from "./RoadmapJourneyTrack";
import { Input } from "@/components/ui/Input";

type Status = "done" | "overdue" | "due" | "upcoming";
type FieldType = "TEXT" | "NUMBER" | "URL" | "PHONE" | "EMAIL";
interface StepField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  /** This member's own previously-saved answer, or null if unanswered. */
  value: string | null;
}
const FIELD_INPUT_TYPE: Record<FieldType, string> = {
  TEXT: "text",
  NUMBER: "number",
  URL: "url",
  PHONE: "tel",
  EMAIL: "email",
};
interface StepLesson {
  id: string;
  title: string;
  moduleId: string;
  contentType: "VIDEO" | "PDF" | "TEXT";
  hasVideo: boolean;
  thumbnailUrl: string | null; // signed first-frame preview (video only)
}
interface StepModuleLesson {
  id: string;
  title: string;
  contentType: "VIDEO" | "PDF" | "TEXT";
}
interface StepModule {
  id: string;
  title: string;
  lessons: StepModuleLesson[]; // PUBLISHED lessons only (never raw storage paths)
}
interface Step {
  id: string;
  kind: "LESSON" | "TODO" | "MODULE";
  title: string;
  description: string | null;
  week: number;
  weekTitle: string | null;
  startDayOffset: number | null;
  dueDayOffset: number;
  startDate: string | null; // set only for a multi-day window
  dueDate: string;
  completedAt: string | null;
  status: Status;
  lesson: StepLesson | null; // set for LESSON steps that still link a lesson
  module: StepModule | null; // set for MODULE steps whose module's course is published
  fields: StepField[]; // TODO/MODULE steps only — always [] for LESSON
}

/** Left tile for a linkable LESSON row: the video first-frame with a play
 *  overlay, or a PlayCircle icon tile when there's no video / signing failed. */
function LessonThumb({ lesson }: { lesson: StepLesson }) {
  if (lesson.hasVideo && lesson.thumbnailUrl) {
    return (
      <div className="relative mt-0.5 h-12 w-16 shrink-0 overflow-hidden rounded-lg bg-black/10">
        <video
          src={`${lesson.thumbnailUrl}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          className="h-full w-full object-cover"
        />
        <span className="absolute inset-0 flex items-center justify-center">
          <PlayCircle className="h-5 w-5 text-white drop-shadow" />
        </span>
      </div>
    );
  }
  return (
    <div className="mt-0.5 flex h-12 w-16 shrink-0 items-center justify-center rounded-lg border border-themed surface-card">
      <PlayCircle className="h-5 w-5 text-themed-dim" />
    </div>
  );
}

const STATUS_COLOR: Record<Status, string> = {
  done: "text-emerald-500",
  overdue: "text-red-500",
  due: "text-amber-500",
  upcoming: "text-themed-dim",
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function MemberRoadmapView({ communityId }: { communityId: string }) {
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [title, setTitle] = useState("Roadmap");
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();
  // stepId -> fieldId -> in-progress draft value (falls back to the field's
  // saved `value` when no draft exists yet — see the input's `value` below).
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, Record<string, string>>>({});
  // stepId -> fieldId -> the LAST server-returned per-field error message.
  const [fieldErrors, setFieldErrors] = useState<Record<string, Record<string, string>>>({});
  const [submittingStep, setSubmittingStep] = useState<string | null>(null);

  // Deep-link a LESSON step into the Course tab with that lesson pre-selected.
  // CommunityMemberTabs syncs its tab from `?tab`; MemberCourseView selects the
  // lesson from `?lesson`.
  function openLesson(lessonId: string) {
    router.push(`${pathname}?tab=course&lesson=${lessonId}`);
  }

  async function reload() {
    const res = await fetch(`/api/community/member/roadmap?communityId=${communityId}`);
    if (res.ok) {
      const { roadmap } = await res.json();
      setSteps(roadmap?.steps ?? null);
      if (roadmap?.title) setTitle(roadmap.title);
    }
    setLoading(false);
  }
  useEffect(() => {
    void reload();
  }, [communityId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Plain toggle for a step with NO fields — used for uncheck too (uncheck
   *  never needs field values). */
  async function toggle(step: Step) {
    if (step.kind === "LESSON") return; // auto-completed via watching
    await fetch(`/api/community/roadmap/steps/${step.id}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ completed: !step.completedAt }),
    });
    void reload();
  }

  /** Completion for a step WITH fields — submits {completed:true, fieldResponses}
   *  together (the locked design: answers travel with the completion that
   *  submits them, no separate "save draft" endpoint). Surfaces per-field
   *  errors from a 400 (missing/invalid required fields) inline. */
  async function submitStepWithFields(step: Step) {
    const drafts = fieldDrafts[step.id] ?? {};
    const fieldResponses = step.fields.map((f) => ({
      fieldId: f.id,
      value: drafts[f.id] ?? f.value ?? "",
    }));
    setSubmittingStep(step.id);
    try {
      const res = await fetch(`/api/community/roadmap/steps/${step.id}/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ completed: true, fieldResponses }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setFieldErrors((prev) => ({ ...prev, [step.id]: body?.fieldErrors ?? {} }));
        return;
      }
      setFieldErrors((prev) => ({ ...prev, [step.id]: {} }));
      void reload();
    } finally {
      setSubmittingStep(null);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[30vh] items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-themed-dim" />
      </div>
    );
  }
  if (!steps || steps.length === 0) {
    return <p className="text-sm text-themed-muted">No roadmap published yet.</p>;
  }

  const doneCount = steps.filter((s) => s.completedAt).length;
  // Weeks are the primary organizer (explicit `week`); order by week, then the
  // within-week deadline, then the within-week start. Mirrors the leader builder.
  const ordered = [...steps].sort(
    (a, b) =>
      a.week - b.week ||
      a.dueDayOffset - b.dueDayOffset ||
      startOffsetOf(a) - startOffsetOf(b),
  );
  const byWeek = new Map<number, Step[]>();
  const weekTitle = new Map<number, string | null>();
  for (const s of ordered) {
    (byWeek.get(s.week) ?? byWeek.set(s.week, []).get(s.week)!).push(s);
    if (!weekTitle.has(s.week)) weekTitle.set(s.week, s.weekTitle);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-6">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xl font-semibold text-themed">{title}</h2>
          <span className="text-sm font-semibold tabular-nums text-themed">
            {Math.round((doneCount / steps.length) * 100)}%
          </span>
        </div>
        <p className="mt-1 text-sm text-themed-muted">
          {doneCount}/{steps.length} complete
        </p>
        <div className="mt-3">
          <RoadmapJourneyTrack
            trail={ordered.map((s) => ({
              status: s.status,
              completed: !!s.completedAt,
            }))}
          />
        </div>
      </div>

      <div className="space-y-6">
        {[...byWeek.entries()].map(([week, ws]) => (
          <section key={week}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-themed-dim">
              Week {week}
              {weekTitle.get(week) && (
                <span className="text-themed-muted"> · {weekTitle.get(week)}</span>
              )}
            </h3>
            <ul className="space-y-2">
              {ws.map((s) => {
                // A LESSON step that still links a live lesson is a clickable
                // row that deep-links into the Course tab. A TODO (or a LESSON
                // whose lesson was deleted → lesson null) keeps the old layout.
                const lesson = s.kind === "LESSON" ? s.lesson : null;
                const linkable = !!lesson;
                // A MODULE step renders its published lesson list inline (each a
                // deep-link into the Course tab); the whole row stays checkable.
                const stepModule = s.kind === "MODULE" ? s.module : null;
                return (
                  <li
                    key={s.id}
                    className={`flex items-start gap-3 rounded-xl surface-card px-4 py-3 ${
                      linkable ? "cursor-pointer transition hover:brightness-95" : ""
                    }`}
                    onClick={linkable ? () => openLesson(lesson!.id) : undefined}
                    role={linkable ? "button" : undefined}
                    tabIndex={linkable ? 0 : undefined}
                    onKeyDown={
                      linkable
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openLesson(lesson!.id);
                            }
                          }
                        : undefined
                    }
                  >
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        // A step WITH fields that isn't complete yet must go
                        // through the field form's own submit button (below) —
                        // a naive checkbox click can't carry field values, and
                        // a required-unfilled step must never complete silently.
                        if (s.kind !== "LESSON" && s.fields.length > 0 && !s.completedAt) return;
                        void toggle(s);
                      }}
                      disabled={s.kind === "LESSON" || submittingStep === s.id}
                      className={`mt-0.5 shrink-0 ${
                        s.kind === "LESSON" || (s.fields.length > 0 && !s.completedAt)
                          ? "cursor-default"
                          : ""
                      }`}
                      aria-label={s.completedAt ? "Mark incomplete" : "Mark complete"}
                    >
                      {s.completedAt ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                      ) : (
                        <Circle className={`h-5 w-5 ${STATUS_COLOR[s.status]}`} />
                      )}
                    </button>
                    {linkable && <LessonThumb lesson={lesson!} />}
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm ${s.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>
                        {s.title}
                      </p>
                      {s.description && (
                        <p className="mt-0.5 text-xs text-themed-muted">{s.description}</p>
                      )}
                      {s.fields.length > 0 && (
                        <div
                          className="mt-2 space-y-2 rounded-lg border border-themed p-2.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {s.fields.map((f) => (
                            <div key={f.id}>
                              <label
                                htmlFor={`field-${s.id}-${f.id}`}
                                className="mb-0.5 block text-xs text-themed-muted"
                              >
                                {f.label}
                                {f.required && <span className="text-red-500"> *</span>}
                              </label>
                              <Input
                                id={`field-${s.id}-${f.id}`}
                                type={FIELD_INPUT_TYPE[f.type]}
                                value={fieldDrafts[s.id]?.[f.id] ?? f.value ?? ""}
                                disabled={!!s.completedAt}
                                onChange={(e) =>
                                  setFieldDrafts((prev) => ({
                                    ...prev,
                                    [s.id]: { ...prev[s.id], [f.id]: e.target.value },
                                  }))
                                }
                                className="h-9 text-sm"
                              />
                              {fieldErrors[s.id]?.[f.id] && (
                                <p className="mt-0.5 text-xs text-red-500">{fieldErrors[s.id][f.id]}</p>
                              )}
                            </div>
                          ))}
                          {!s.completedAt && (
                            <button
                              onClick={() => void submitStepWithFields(s)}
                              disabled={submittingStep === s.id}
                              className="rounded-md bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] hover:opacity-90 disabled:opacity-50"
                            >
                              {submittingStep === s.id ? "Saving…" : "Mark complete"}
                            </button>
                          )}
                        </div>
                      )}
                      {stepModule && (
                        <div className="mt-2">
                          <p className="flex items-center gap-1 text-xs font-medium text-themed-muted">
                            <Layers className="h-3.5 w-3.5" />
                            {stepModule.title}
                            <span className="text-themed-dim">
                              · {stepModule.lessons.length}{" "}
                              {stepModule.lessons.length === 1 ? "lesson" : "lessons"}
                            </span>
                          </p>
                          {stepModule.lessons.length > 0 && (
                            <ul className="mt-1 space-y-0.5">
                              {stepModule.lessons.map((l) => (
                                <li key={l.id}>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openLesson(l.id);
                                    }}
                                    className="text-left text-xs text-themed-dim hover:text-themed hover:underline"
                                  >
                                    {l.title}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                      <p className="mt-1 text-xs text-themed-dim">
                        {s.kind === "LESSON"
                          ? linkable
                            ? "🎬 Watch lesson · "
                            : "🎬 Watch in the Course tab · "
                          : ""}
                        {stepModule ? "📦 Complete module · " : ""}
                        {s.startDate
                          ? `${fmtDate(s.startDate)} – ${fmtDate(s.dueDate)}`
                          : `Due ${fmtDate(s.dueDate)}`}
                        {s.status === "overdue" && !s.completedAt && (
                          <span className="ml-1 font-medium text-red-500">· overdue</span>
                        )}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
