"use client";

/**
 * Member-facing roadmap: the shared checklist with due dates derived from the
 * member's join date, grouped by week, ordered by week → the leader's MANUAL
 * drag order (`sortOrder`, H1 — mirrors the leader builder's own sort key so
 * the two views never disagree). TODO + MODULE steps toggle via the check
 * route.
 *
 * A LESSON step now requires N linked lessons (`lessons: StepLesson[]`) and
 * completes only when the member has pressed Finish (in the Course tab) on
 * EVERY one of them — completion is DERIVED, never a member click here.
 * `lessonsFinished`/`lessonsTotal` drive a "2 of 3 lessons" partial-progress
 * readout. EXCEPTION (D5 no-strand rule): a LESSON step whose linked-lesson
 * set is EMPTY (`lessonsTotal === 0`) has no derivable completion source at
 * all, so it falls back to being a plain manually-checkable step, exactly
 * like a TODO.
 *
 * TODO/MODULE lessons GATE the checkbox, they don't trip it (owner 2026-07-25,
 * #79) — the asymmetry that's the whole feature. A TODO/MODULE step stays
 * MANUALLY checkable (the member ticks it, and submits any input fields); if
 * it links lessons, they're an OPTIONAL PREREQUISITE, so the checkbox is
 * DISABLED with an inline reason (`lessonsGateOutstanding`) until every one is
 * finished — never left clickable-but-guaranteed-to-409. Finishing the last
 * one never auto-completes a TODO/MODULE step; the member still has to come
 * back and tick it themselves.
 *
 * Click semantics with N lessons (stated, not just implemented):
 *  - LESSON, exactly ONE linked lesson → the whole row is a clickable
 *    deep-link into the Course tab with that lesson pre-selected (unchanged
 *    from before). TODO/MODULE never use this shortcut, even with exactly
 *    one linked lesson — see the per-lesson checklist below instead.
 *  - MORE THAN ONE (any kind) → the row itself is not a single deep-link
 *    (there's no one lesson to jump to); instead each lesson in the
 *    per-lesson checklist below is its OWN deep-link, with its own finished
 *    checkmark. TODO/MODULE with exactly one also renders this checklist
 *    (rather than the single-lesson shortcut) so there's always a way to
 *    reach the lesson.
 *  - ZERO (no-strand for LESSON; simply "no prerequisite" for TODO/MODULE) →
 *    no lesson thumbnail/list at all; the row behaves like a plain TODO,
 *    toggled via the checkbox.
 *
 * A MODULE step renders the module's published lesson list (each a
 * deep-link into the Course tab); the member marks the whole module done
 * themselves once they've worked through it. Backed by
 * /api/community/member/roadmap + /api/community/roadmap/steps/[id]/check.
 */
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Circle, CheckCircle2, PlayCircle, Layers, Lock, Map as MapIcon } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { RoadmapJourneyTrack } from "./RoadmapJourneyTrack";
import { Input } from "@/components/ui/Input";
import { EmptyState } from "@/components/ui/EmptyState";
import { OrgResourceAttachmentList } from "@/components/community/OrgResourceAttachmentList";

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
/** One lesson a LESSON step requires. `finished` is THIS member's own
 *  per-lesson state (from the Course tab's Finish button) — independent of
 *  `completedAt` above, which only flips once ALL required lessons are
 *  finished. */
interface StepLesson {
  id: string;
  title: string;
  moduleId: string;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
  thumbnailUrl: string | null; // signed first-frame preview (video only)
  finished: boolean;
}
interface StepModuleLesson {
  id: string;
  title: string;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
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
  /** MANUAL drag order within the week, set by the leader builder (H1). */
  sortOrder: number;
  weekTitle: string | null;
  startDayOffset: number | null;
  dueDayOffset: number;
  startDate: string | null; // set only for a multi-day window
  dueDate: string;
  completedAt: string | null;
  status: Status;
  // Every lesson this step links. LESSON: the DERIVED completion source (all
  // must be finished). TODO/MODULE (#79): an OPTIONAL manual-completion
  // prerequisite — no longer always [] there.
  lessons: StepLesson[];
  lessonsTotal: number; // for "2 of 3 lessons" — no longer always 0 for TODO/MODULE
  lessonsFinished: number;
  module: StepModule | null; // set for MODULE steps whose module's course is published
  fields: StepField[]; // TODO/MODULE steps only — always [] for LESSON
  orgResources?: {
    id: string;
    kind: "IMAGE" | "PDF" | "VIDEO" | "LINK";
    title: string;
    url: string | null;
    downloadUrl: string | null;
  }[];
}

/** Left tile for a linkable LESSON row: the video first-frame with a play
 *  overlay, or a PlayCircle icon tile when there's no video / signing failed. */
function LessonThumb({ lesson }: { lesson: StepLesson }) {
  if (lesson.hasVideo && lesson.thumbnailUrl) {
    return (
      <div className="relative mt-0.5 h-12 w-16 shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--surface-secondary)]">
        <video
          src={`${lesson.thumbnailUrl}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          className="h-full w-full object-cover"
        />
        <span className="absolute inset-0 flex items-center justify-center">
          <PlayCircle className="h-5 w-5 text-white" />
        </span>
      </div>
    );
  }
  return (
    <div className="mt-0.5 flex h-12 w-16 shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface-secondary)]">
      <PlayCircle className="h-5 w-5 text-themed-dim" />
    </div>
  );
}

/** Status is spoken in the semantic tokens, never a raw Tailwind hue. */
const STATUS_COLOR: Record<Status, string> = {
  done: "text-[var(--color-success)]",
  overdue: "text-[var(--color-danger)]",
  due: "text-[var(--color-warning)]",
  upcoming: "text-themed-dim",
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/**
 * #79: true for a TODO/MODULE step (never LESSON — that one derives
 * completion differently, see `toggle`) that links at least one lesson this
 * member hasn't finished yet. Both the checkbox and the fields-submit button
 * (for a step that also carries input fields) stay disabled while this is
 * true — a member must never be able to click something the server is
 * guaranteed to 409.
 */
function lessonsGateOutstanding(step: Step): boolean {
  return step.kind !== "LESSON" && step.lessonsTotal > 0 && step.lessonsFinished < step.lessonsTotal;
}

/** Verbatim copy of the server's 409 body for this gate (check route) — kept
 *  in ONE place so the inline reason shown here never drifts from the actual
 *  rejection a stale/racing client would hit. */
const LESSONS_GATE_REASON = "Finish every linked lesson before you can check this off.";

export interface MemberRoadmapViewProps {
  communityId: string;
  /**
   * The PATH that renders lessons, when it is not this same page. A lesson
   * deep-link then navigates to `<lessonPath>?lesson=<id>`.
   *
   * Defaults (omitted) to the COMMUNITY/BRAND context — same page,
   * `?tab=course&lesson=<id>` (`CommunityMemberTabs` syncs its tab from
   * `?tab`; `MemberCourseView` selects the lesson from `?lesson`). The EDITOR
   * context (`app/editor/roadmap/page.tsx`) passes `"/editor/course"`, because
   * there Roadmap and Course are separate routes rather than tabs on one page.
   *
   * ⛔ A STRING, NOT A FUNCTION, AND THAT IS THE WHOLE POINT (QA
   * editing-assignment-06). This is a "use client" component and
   * `app/editor/roadmap/page.tsx` is a SERVER component: it used to pass
   * `lessonHref={(lessonId) => …}`, and React refuses to serialise a function
   * across that boundary — every editor who opened /editor/roadmap got the
   * global error boundary ("Something went wrong") with
   * "Functions cannot be passed directly to Client Components …
   * lessonHref={function lessonHref}" in the log. A prop crossing a
   * server→client boundary has to be data. Keep it one.
   */
  lessonPath?: string;
}

export function MemberRoadmapView({ communityId, lessonPath }: MemberRoadmapViewProps) {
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

  // Deep-link a lesson into the Course surface with that lesson pre-selected.
  // See `lessonPath` on the props above for why this is overridable, and why
  // it is a string.
  function openLesson(lessonId: string) {
    router.push(
      lessonPath
        ? `${lessonPath}?lesson=${encodeURIComponent(lessonId)}`
        : `${pathname}?tab=course&lesson=${encodeURIComponent(lessonId)}`,
    );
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
   *  never needs field values).
   *
   *  A LESSON step with at least one linked lesson completes automatically
   *  (derived from every linked lesson's finish state in the Course tab) —
   *  the member can't tick it here (the server 409s it too). The D5
   *  "no-strand" exception: a LESSON step whose linked-lesson set has become
   *  EMPTY (`lessonsTotal === 0`) has no derivable completion source at all,
   *  so it falls back to being manually checkable exactly like a TODO.
   *
   *  #79: a TODO/MODULE step with an OUTSTANDING lesson prerequisite is
   *  blocked here too — mirrors the server's 409 so this never fires a
   *  request that's guaranteed to fail (the UI also disables the button
   *  itself; this is defense in depth). */
  async function toggle(step: Step) {
    if (step.kind === "LESSON" && step.lessonsTotal > 0) return;
    if (lessonsGateOutstanding(step)) return;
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
        <RippleLoader
          variant="inline"
          hideLabel
          color="current"
          label="Loading roadmap"
          size={24}
          className="text-themed-dim"
        />
      </div>
    );
  }
  if (!steps || steps.length === 0) {
    return (
      <EmptyState
        icon={MapIcon}
        title="No roadmap yet"
        description="Once your community publishes its roadmap, every step lands here with a due date derived from the day you joined."
      />
    );
  }

  const doneCount = steps.filter((s) => s.completedAt).length;
  // Weeks are the primary organizer (explicit `week`); order by week, then the
  // leader's MANUAL drag order (`sortOrder`, H1). Mirrors the leader builder's
  // sort exactly — `dueDayOffset` is the DEADLINE only and is no longer a sort
  // key (sorting by it too would silently undo a drag across a due-day
  // boundary on the very next read).
  const ordered = [...steps].sort((a, b) => a.week - b.week || a.sortOrder - b.sortOrder);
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
          <h2 className="text-heading-2 text-themed">{title}</h2>
          <span className="font-mono text-body-sm font-medium tabular-nums text-themed">
            {Math.round((doneCount / steps.length) * 100)}%
          </span>
        </div>
        <p className="mt-1 text-body-sm text-themed-muted">
          <span className="font-mono tabular-nums">
            {doneCount}/{steps.length}
          </span>{" "}
          complete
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
            <h3 className="mb-2 font-mono text-micro uppercase text-themed-muted">
              Week <span className="tabular-nums">{week}</span>
              {weekTitle.get(week) && (
                <span className="text-themed-dim"> · {weekTitle.get(week)}</span>
              )}
            </h3>
            <ul className="divide-y divide-[var(--hairline)] border border-[var(--hairline)] bg-[var(--surface)]">
              {ws.map((s) => {
                // Every step's linked lessons (#79: no longer LESSON-only).
                const stepLessons = s.lessons;
                // Click semantics (see the module docblock): exactly ONE
                // linked lesson on a LESSON step → the whole row deep-links to
                // it (unchanged shortcut). TODO/MODULE never use this
                // shortcut, even with exactly one — they fall through to the
                // per-lesson checklist below instead, so there's always a way
                // to reach the lesson (the shortcut's single-thumbnail layout
                // has no room for the gate's progress/reason copy).
                const singleLesson =
                  s.kind === "LESSON" && stepLessons.length === 1 ? stepLessons[0] : null;
                const linkable = !!singleLesson;
                // A LESSON step normally auto-completes (409s a manual
                // toggle); the D5 no-strand exception lifts that once its
                // linked-lesson set is empty.
                const lessonAutoCompletes = s.kind === "LESSON" && s.lessonsTotal > 0;
                // #79: a TODO/MODULE step's linked lessons are a PREREQUISITE,
                // not a trigger — the checkbox (and the fields-submit button
                // below, if this step also carries fields) stays disabled
                // with an inline reason until every one is finished. Finishing
                // the last one never auto-completes the step, unlike LESSON.
                const gateOutstanding = lessonsGateOutstanding(s);
                // A MODULE step renders its published lesson list inline (each a
                // deep-link into the Course tab); the whole row stays checkable.
                const stepModule = s.kind === "MODULE" ? s.module : null;
                return (
                  <li
                    key={s.id}
                    className={`flex items-start gap-3 px-4 py-3 ${
                      linkable
                        ? "cursor-pointer transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
                        : ""
                    }`}
                    onClick={linkable ? () => openLesson(singleLesson!.id) : undefined}
                    role={linkable ? "button" : undefined}
                    tabIndex={linkable ? 0 : undefined}
                    onKeyDown={
                      linkable
                        ? (e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openLesson(singleLesson!.id);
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
                        if (lessonAutoCompletes) return;
                        if (gateOutstanding) return;
                        if (s.kind !== "LESSON" && s.fields.length > 0 && !s.completedAt) return;
                        void toggle(s);
                      }}
                      disabled={lessonAutoCompletes || gateOutstanding || submittingStep === s.id}
                      // -m-3 + p-3 enlarge the actual tap target to 44×44
                      // (20px icon + 24px padding) without shifting the icon's
                      // visible position or nudging the title/thumbnail over —
                      // the negative margin exactly cancels the padding's
                      // footprint in the flex row.
                      className={`-m-3 shrink-0 p-3 ${
                        lessonAutoCompletes || gateOutstanding || (s.fields.length > 0 && !s.completedAt)
                          ? "cursor-default"
                          : ""
                      }`}
                      aria-label={
                        gateOutstanding
                          ? LESSONS_GATE_REASON
                          : s.completedAt
                            ? "Mark incomplete"
                            : "Mark complete"
                      }
                      title={gateOutstanding ? LESSONS_GATE_REASON : undefined}
                    >
                      {s.completedAt ? (
                        <CheckCircle2 className="h-5 w-5 text-[var(--color-success)]" />
                      ) : gateOutstanding ? (
                        <Lock className="h-4 w-4 text-themed-dim" />
                      ) : (
                        <Circle className={`h-5 w-5 ${STATUS_COLOR[s.status]}`} />
                      )}
                    </button>
                    {singleLesson && <LessonThumb lesson={singleLesson} />}
                    <div className="min-w-0 flex-1">
                      <p className={`text-sm ${s.completedAt ? "text-themed-dim line-through" : "text-themed"}`}>
                        {s.title}
                      </p>
                      {s.description && (
                        <p className="mt-0.5 text-xs text-themed-muted">{s.description}</p>
                      )}
                      {(s.orgResources ?? []).length > 0 && (
                        <OrgResourceAttachmentList
                          resources={s.orgResources ?? []}
                          size="xs"
                          wrapperClassName="mt-1.5"
                          onContainerClick={(e) => e.stopPropagation()}
                        />
                      )}
                      {/* Not LESSON-gated any more (#79) — TODO/MODULE steps
                          show the same "N of M lessons" progress + checklist
                          for their gating prerequisite. */}
                      {stepLessons.length > 0 && (
                        <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                          <p className="text-xs font-medium text-themed-muted">
                            {s.lessonsFinished} of {s.lessonsTotal}{" "}
                            {s.lessonsTotal === 1 ? "lesson" : "lessons"}
                          </p>
                          {gateOutstanding && (
                            <p className="mt-0.5 flex items-center gap-1 text-xs text-[var(--color-warning)]">
                              <Lock className="h-3 w-3 shrink-0" />
                              {LESSONS_GATE_REASON}
                            </p>
                          )}
                          {/* `singleLesson` (LESSON-only, exactly one linked
                              lesson) already renders as a whole-row deep-link
                              via the thumbnail above — no separate checklist
                              needed there. Every other case (any count on
                              TODO/MODULE, or 2+ on LESSON) renders the
                              checklist so there's always a way to reach each
                              lesson. */}
                          {!singleLesson && (
                            <ul className="mt-1 space-y-0.5">
                              {stepLessons.map((l) => (
                                <li key={l.id}>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openLesson(l.id);
                                    }}
                                    // px-1.5 py-2.5 (+ the -mx-1.5 below) grow the
                                    // real tap target well past the 16px line
                                    // height without the checklist looking
                                    // bloated — width was already full-row.
                                    className="-mx-1.5 flex w-full items-center gap-2 px-1.5 py-2.5 text-left transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
                                  >
                                    {l.finished ? (
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--color-success)]" />
                                    ) : (
                                      <Circle className="h-3.5 w-3.5 shrink-0 text-themed-muted" />
                                    )}
                                    <span
                                      // BLOCKER 2 fix: the still-to-do lesson is
                                      // the member's next action — it must read
                                      // STRONGER than a finished one, not the
                                      // same token (mirrors the outer step
                                      // title's own done/not-done contrast at
                                      // :340 — text-themed vs text-themed-dim).
                                      className={`truncate text-xs ${
                                        l.finished
                                          ? "text-themed-dim line-through"
                                          : "text-themed underline-offset-2 hover:underline"
                                      }`}
                                    >
                                      {l.title}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                      {s.fields.length > 0 && (
                        <div
                          className="mt-2 space-y-2 border border-[var(--hairline)] p-2.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {s.fields.map((f) => (
                            <div key={f.id}>
                              <label
                                htmlFor={`field-${s.id}-${f.id}`}
                                className="mb-0.5 block text-xs text-themed-muted"
                              >
                                {f.label}
                                {f.required && <span className="text-[var(--color-danger)]"> *</span>}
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
                                <p className="mt-0.5 text-xs text-[var(--color-danger)]">{fieldErrors[s.id][f.id]}</p>
                              )}
                            </div>
                          ))}
                          {!s.completedAt && (
                            <button
                              onClick={() => void submitStepWithFields(s)}
                              // #79: fields still can't submit ahead of an
                              // outstanding lesson prerequisite — this button
                              // is the OTHER path to the same 409 the plain
                              // checkbox above is already disabled against.
                              disabled={submittingStep === s.id || gateOutstanding}
                              title={gateOutstanding ? LESSONS_GATE_REASON : undefined}
                              className="border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {submittingStep === s.id
                                ? "Saving…"
                                : gateOutstanding
                                  ? "Finish linked lessons first"
                                  : "Mark complete"}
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
                      <p className="mt-1 font-mono text-mono-data tabular-nums text-themed-dim">
                        {s.kind === "LESSON"
                          ? s.lessonsTotal === 0
                            ? "" // no-strand: nothing linked, this is a plain manual checklist item
                            : s.lessonsTotal === 1
                              ? "🎬 Watch lesson · "
                              : "🎬 Watch every linked lesson · "
                          : ""}
                        {stepModule ? "📦 Complete module · " : ""}
                        {s.startDate
                          ? `${fmtDate(s.startDate)} – ${fmtDate(s.dueDate)}`
                          : `Due ${fmtDate(s.dueDate)}`}
                        {s.status === "overdue" && !s.completedAt && (
                          <span className="ml-1 uppercase text-[var(--color-danger)]">· overdue</span>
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
