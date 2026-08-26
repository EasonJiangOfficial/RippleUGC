"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * Community leader Roadmap builder. WEEKS are the primary organizer (nameable);
 * each step sits in a week with a day-range WITHIN that week (days 1–7, reset per
 * week — "Week 2 day 1–3" ≠ "Week 1 day 1–3"). Due dates derive per member from
 * their join date + ((week−1)×7 + day). Publish + see member progress. Backed by
 * /api/community/roadmap/*.
 *
 * MANUAL ORDERING (owner 2026-07-24, H1)
 * ----------------------------------
 * Display order is `[week ASC, sortOrder ASC]` — mirroring the server and
 * `MemberRoadmapView` exactly. `sortOrder` is the authoritative manual drag
 * order, rewritten wholesale via ONE `PUT .../reorder` on drop (never N
 * per-item writes — see `computeStepReorder` / `reorderPayload` below).
 * `dueDayOffset` is no longer a sort key: it keeps its one real job (the
 * DEADLINE), and sorting by it too would silently undo a drag across a
 * due-day boundary on the very next read.
 *
 * MULTI-LESSON STEPS (owner 2026-07-24)
 * -------------------------------------
 * A LESSON step now requires N lessons (`lessons: StepLesson[]`, full-replace
 * via `lessonIds` on create/update). The picker only ever offers LINKABLE
 * lessons (has content) — an empty lesson 404s identically to a cross-tenant
 * id (D8), so filtering it out client-side means a leader can never trigger
 * that 404 from this builder.
 *
 * TODO/MODULE lessons are a PREREQUISITE, not completion (owner 2026-07-25, #79)
 * ------------------------------------------------------------------------------
 * TODO and MODULE steps can now link lessons too, via the SAME LessonPicker —
 * but completion stays MANUAL for them (the member ticks the step, and submits
 * any input fields). Linked lessons just gate that tick: the member's checkbox
 * is refused until every one is finished. Finishing the last one never
 * auto-completes a TODO/MODULE step — only a LESSON step derives completion
 * this way. Do not conflate the two kinds' `lessons` handling.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Map as MapIcon, Plus, Trash2, Eye, EyeOff, Pencil, GripVertical, X } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatDayRange, startOffsetOf } from "@/lib/community/roadmap-dates";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  OrgResourcePicker,
  useOrgResourceCatalog,
  type OrgResourceOpt,
} from "@/components/org/OrgResourcePicker";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";
import Link from "next/link";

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

/** A lesson linked to a step, as the LEADER builder sees it (the checklist
 *  entry itself — not a member's per-lesson finish state, which is
 *  MemberRoadmapView's concern). */
interface StepLesson {
  id: string;
  title: string;
  sortOrder: number;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
}
interface Step {
  id: string;
  kind: "LESSON" | "TODO" | "MODULE";
  title: string;
  description: string | null;
  week: number;
  /** MANUAL drag order within the week — see the H1 docblock above. */
  sortOrder: number;
  dueDayOffset: number;
  startDayOffset: number | null;
  notifyTeamOnComplete: boolean;
  /** Replaces the deprecated singular `lesson`. Meaning depends on `kind`
   *  (#79): on LESSON, the DERIVED completion source (all must be finished);
   *  on TODO/MODULE, an OPTIONAL manual-completion prerequisite — linked
   *  lessons gate the member's checkbox but never tick it for them. */
  lessons?: StepLesson[];
  module?: { id: string; title: string } | null;
  fields?: StepField[];
  orgResources?: { id: string; kind: string; title: string }[];
}
interface WeekTitle {
  weekNumber: number;
  title: string | null;
}
/** A lesson offered by the multi-lesson picker. `isEmpty` (no video/PDF/text)
 *  lessons are filtered out before they ever reach the picker UI — see D8. */
interface LessonOpt {
  id: string;
  title: string;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
  isEmpty: boolean;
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
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...adminPlatformScopeHeader(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Request failed");
  return res.json();
}

const clampDay = (n: number) => Math.min(7, Math.max(1, n));

/* ── V2.1 recipes (Signal · Grid · Klein) ───────────────────────────────
   36px controls, 1px borders, radius 0 (collapsed globally by
   tailwind.config), depth from hairlines rather than shadow, and every
   label/numeral in the mono data voice. Declared once so the add form and
   the per-step edit form cannot drift apart. `CARD` is spelled out rather
   than using `.surface-card` because several call sites need to override
   the border colour on hover, and a utility can't reliably beat that
   class's `border` shorthand. */
const CARD = "border border-[var(--hairline)] bg-[var(--surface)]";
const INPUT = "glass-input h-9 px-3 text-body-sm";
const NUM_INPUT = "glass-input h-9 w-14 px-2 font-mono text-mono-data tabular-nums";
/** Labels, statuses, column headers — never sentences. */
const MICRO = "font-mono text-micro uppercase text-themed-muted";
const HELP = "text-body-sm text-themed-muted";
const BTN_PRIMARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-4 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] active:translate-y-px";
const BTN_SECONDARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3 text-body-sm text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px";
const ICON_BTN =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:text-themed";
const ICON_BTN_DANGER =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:text-[var(--color-danger)]";

/** The step kind as a typographic data label. V2.1 status is mono micro-caps,
 *  never an emoji tag — the U+2011 non-breaking hyphen is kept from the old
 *  copy so "to‑do" can still never break across two lines on mobile. */
const KIND_LABEL: Record<Step["kind"], string> = {
  LESSON: "Lesson",
  MODULE: "Module",
  TODO: "To‑do",
};

/**
 * Pure reorder math — given the CURRENTLY RENDERED order (already sorted by
 * week→sortOrder, exactly what the SortableContext's `items` list is built
 * from) and a drag's active/over ids, compute the resulting full order with
 * dense `sortOrder` (0..n-1, mirroring the server's own numbering) and — for
 * the ONE moved step only — a possibly-changed `week`.
 *
 * Week-adoption rule (this is the cross-week-drag decision): the moved step
 * takes the week of whichever neighbor it ends up next to after the drop —
 * preferring the item now BEFORE it, falling back to the item now AFTER it
 * (a drop at the very top of the whole list). A pure within-week reorder
 * therefore never touches `week` (both neighbors already share the dragged
 * step's own week); dropping a step in among another week's group re-parents
 * it to that week. This is what makes cross-week drag "just work" from the
 * same single flat sortable list, with no separate per-week drop targets.
 *
 * Returns null for a no-op drag (dropped on itself, or either id is missing
 * from `current` — e.g. a stale event after a reload).
 */
export function computeStepReorder(
  current: Step[],
  activeId: string,
  overId: string,
): { ordered: Step[]; changedWeek: { id: string; week: number } | null } | null {
  const oldIndex = current.findIndex((s) => s.id === activeId);
  const newIndex = current.findIndex((s) => s.id === overId);
  if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return null;

  const originalWeek = current[oldIndex].week;
  const reordered = arrayMove(current, oldIndex, newIndex);
  const pos = reordered.findIndex((s) => s.id === activeId);
  const neighborWeek = reordered[pos - 1]?.week ?? reordered[pos + 1]?.week ?? originalWeek;

  const ordered = reordered.map((s, i) =>
    s.id === activeId ? { ...s, week: neighborWeek, sortOrder: i } : { ...s, sortOrder: i },
  );
  const changedWeek = neighborWeek !== originalWeek ? { id: activeId, week: neighborWeek } : null;
  return { ordered, changedWeek };
}

/**
 * Build the `PUT .../reorder` payload from a computed order: every step
 * exactly once (the endpoint REJECTS a partial list with 409
 * incomplete_order — never N per-item writes), `week` included ONLY for the
 * step that actually changed week. Omitting it for everyone else means an
 * unrelated concurrent per-step week edit (the single-step PATCH form) is
 * never clobbered by this write — `week` undefined ⇒ the server leaves that
 * step's stored week untouched.
 */
export function reorderPayload(
  ordered: Step[],
  changedWeek: { id: string; week: number } | null,
): { id: string; week?: number }[] {
  return ordered.map((s) => ({
    id: s.id,
    ...(changedWeek && changedWeek.id === s.id ? { week: changedWeek.week } : {}),
  }));
}

/**
 * dnd-kit's DEFAULT screen-reader announcements read raw ids ("Draggable item
 * s3 was moved over droppable area s7.") — meaningless to anyone not staring
 * at the database. Substitute the step's own title everywhere an id would
 * otherwise be spoken. Exported (pure, steps-in / Announcements-out) so the
 * substitution itself is directly testable without a live screen reader.
 */
export function announcementsFor(steps: Step[]): Announcements {
  const titleOf = (id: string | number) =>
    steps.find((s) => s.id === String(id))?.title ?? "step";
  return {
    onDragStart({ active }) {
      return `Picked up "${titleOf(active.id)}". Use arrow keys to move, space to drop, escape to cancel.`;
    },
    onDragOver({ active, over }) {
      if (over && over.id !== active.id) {
        return `"${titleOf(active.id)}" is now near "${titleOf(over.id)}".`;
      }
      return `"${titleOf(active.id)}" is back in its original position.`;
    },
    onDragEnd({ active, over }) {
      if (over) return `"${titleOf(active.id)}" was dropped near "${titleOf(over.id)}".`;
      return `"${titleOf(active.id)}" was dropped.`;
    },
    onDragCancel({ active }) {
      return `Reordering "${titleOf(active.id)}" was cancelled.`;
    },
  };
}

/** Read-only visual copy of a step row, rendered inside `DragOverlay` — the
 *  "lifted" card that follows the pointer/keyboard focus above everything
 *  else, while the row left behind in the list stays as a dimmed placeholder
 *  (see `SortableStepRow`'s `isDragging` opacity). V2.1 elevation is
 *  STRUCTURAL: the border sharpens to load-bearing weight and takes the 2px
 *  Klein inset edge — the blur shadow and accent ring are gone. */
function StepDragPreview({ step }: { step: Step }) {
  return (
    <div
      data-dnd-id={step.id}
      className="flex items-center gap-3 rounded-lg surface-card px-4 py-2.5 shadow-2xl ring-1 ring-[var(--color-primary)]"
    >
      <GripVertical className="h-4 w-4 shrink-0 text-themed-muted" />
      <div className="min-w-0 flex-1">
        <span className="text-body-sm text-themed">{step.title}</span>
        <span className={`ml-2 ${MICRO}`}>{KIND_LABEL[step.kind]}</span>
      </div>
    </div>
  );
}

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
  // Surfaced when a drag's PUT .../reorder fails (notably 409 incomplete_order)
  // — the optimistic local reorder has already been rolled back by then.
  const [reorderError, setReorderError] = useState<string | null>(null);
  // The step currently being dragged, for `DragOverlay` (the elevated,
  // pointer/focus-following preview) — cleared on drop AND on cancel (Escape),
  // never left dangling.
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  // New-step form: a week + a day-range (1–7) WITHIN that week.
  const [kind, setKind] = useState<"LESSON" | "TODO" | "MODULE">("TODO");
  const [title, setTitle] = useState("");
  const [week, setWeek] = useState(1);
  const [dayStart, setDayStart] = useState(1);
  const [dayEnd, setDayEnd] = useState(1);
  const [lessonIds, setLessonIds] = useState<string[]>([]);
  const [orgResourceIds, setOrgResourceIds] = useState<string[]>([]);
  const [moduleId, setModuleId] = useState("");
  const [notifyTeam, setNotifyTeam] = useState(false);
  const { resources: resourceCatalog } = useOrgResourceCatalog();

  const reload = useCallback(async () => {
    try {
      // Fetch the roadmap FIRST, standalone (not in the Promise.all below) so
      // a "disabled in settings" 404 can be distinguished from a genuine
      // error and short-circuit before the courses/progress calls.
      const rmRes = await fetch("/api/community/roadmap", {
        headers: adminPlatformScopeHeader(),
      });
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
    if (kind === "LESSON" && lessonIds.length === 0) {
      alert("Pick at least one lesson for a lesson step.");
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
      // Lesson links are OPTIONAL on TODO/MODULE (#79) — only send them when
      // the leader actually picked some, so a plain to-do stays lessonIds-free.
      ...(lessonIds.length > 0 ? { lessonIds } : {}),
      ...(orgResourceIds.length > 0 ? { orgResourceIds } : {}),
      ...(kind === "MODULE" ? { moduleId } : {}),
      notifyTeamOnComplete: notifyTeam,
    });
    setTitle("");
    setLessonIds([]);
    setOrgResourceIds([]);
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

  // dnd-kit sensors: PointerSensor with a small activation distance so a
  // plain click on the row still opens the edit form; KeyboardSensor wires
  // Tab + Space/Enter + Arrow-key reordering for a11y (see the grip handle's
  // `aria-label` in SortableStepRow — that's the only element the listeners
  // attach to).
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  // Stable across a drag's own internal re-renders (e.g. `activeDragId`
  // flipping for the DragOverlay) — keyed on `steps`, not the freshly-sorted
  // `sorted` array below, so identity only changes when the DATA actually
  // does. A fresh `announcements` object every render was observed to
  // interrupt an in-progress KeyboardSensor drag (dnd-kit re-runs internal
  // effects on prop-identity change), so this isn't just tidiness.
  const announcements = useMemo(() => announcementsFor(steps), [steps]);

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-16 text-center">
        <MapIcon className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
        <h1 className="text-body-sm text-themed">
          Roadmap is turned off
        </h1>
        <p className="mx-auto mt-1 max-w-md text-sm text-themed-muted">
          Roadmap is disabled in your settings — it&apos;s hidden from the
          nav and your members can&apos;t see it. Turn it back on to keep
          building.
        </p>
        <Link
          href="/settings"
          className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-primary)] transition-colors hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))]"
        >
          Go to Settings
        </Link>
      </div>
    );
  }

  // Group by the step's WEEK (explicit), ordered by week → the MANUAL
  // sortOrder (H1) — mirrors MemberRoadmapView's sort exactly, and is exactly
  // what dragging produces. The displayed weeks are the union of
  // weeks-with-steps and titled weeks.
  const titleMap = new Map(weekTitles.map((w) => [w.weekNumber, w.title]));
  const byWeek = new Map<number, Step[]>();
  const sorted = [...steps].sort((a, b) => a.week - b.week || a.sortOrder - b.sortOrder);
  for (const s of sorted) {
    (byWeek.get(s.week) ?? byWeek.set(s.week, []).get(s.week)!).push(s);
  }
  const weekNumbers = [...new Set([...byWeek.keys(), ...titleMap.keys()])].sort(
    (a, b) => a - b,
  );

  function handleDragStart(event: DragStartEvent) {
    setActiveDragId(String(event.active.id));
  }

  function handleDragCancel() {
    setActiveDragId(null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over) return;
    const result = computeStepReorder(sorted, String(active.id), String(over.id));
    if (!result) return;

    const previousSteps = steps;
    setSteps(result.ordered);
    setReorderError(null);

    const payload = reorderPayload(result.ordered, result.changedWeek);
    api("/api/community/roadmap/steps/reorder", "PUT", { steps: payload })
      .then((res: { steps: { id: string; week: number; sortOrder: number }[] }) => {
        // Reconcile against the server's canonical numbering rather than
        // trusting the optimistic local state indefinitely.
        const byId = new Map(res.steps.map((s) => [s.id, s]));
        setSteps((prev) =>
          prev.map((s) =>
            byId.has(s.id)
              ? { ...s, week: byId.get(s.id)!.week, sortOrder: byId.get(s.id)!.sortOrder }
              : s,
          ),
        );
      })
      .catch((err: unknown) => {
        setSteps(previousSteps); // roll back the optimistic reorder
        setReorderError(
          err instanceof Error ? err.message : "Couldn't save the new order. Reload and try again.",
        );
      });
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <header className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MapIcon className="h-6 w-6 text-themed-dim" />
          <h1 className="text-heading-3 text-themed">Roadmap</h1>
        </div>
        <button
          onClick={async () => {
            await api("/api/community/roadmap", "PUT", { published: !roadmap?.published });
            void reload();
          }}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
            roadmap?.published ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]" : "surface-secondary text-themed-muted"
          }`}
        >
          {roadmap?.published ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          {roadmap?.published ? "Published" : "Draft"}
        </button>
      </header>

      {/* Add step */}
      <div className={`mb-8 space-y-4 ${CARD} p-5`}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as "LESSON" | "TODO" | "MODULE")}
            className={INPUT}
          >
            <option value="TODO">To-do</option>
            <option value="LESSON">Watch lesson(s)</option>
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
            className={`min-w-[12rem] flex-1 ${INPUT}`}
          />
          <label className={`inline-flex items-center gap-2 ${MICRO}`}>
            Week
            <input
              type="number"
              min={1}
              value={week}
              onChange={(e) => setWeek(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Week"
              className={NUM_INPUT}
            />
          </label>
          <label className={`inline-flex items-center gap-2 ${MICRO}`}>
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
              className={NUM_INPUT}
            />
            <span className="text-themed-dim">–</span>
            <input
              type="number"
              min={1}
              max={7}
              value={dayEnd}
              onChange={(e) => setDayEnd(Math.max(dayStart, clampDay(Number(e.target.value) || dayStart)))}
              aria-label="End day in week (deadline)"
              className={NUM_INPUT}
            />
          </label>
        </div>
        {/* Shown for all three kinds (#79) — LESSON requires it (the
            completion source); TODO/MODULE treat it as an OPTIONAL
            prerequisite. The label copy differentiates the two meanings. */}
        <div className="space-y-2">
          <p className={HELP}>
            {kind === "LESSON"
              ? "Lessons: ALL must be finished to complete this step"
              : "Linked lessons (optional): must be finished before this step can be checked off"}
          </p>
          <LessonPicker lessons={lessons} selectedIds={lessonIds} onChange={setLessonIds} />
          <div className="mt-4">
            <p className={`mb-2 ${HELP}`}>Library resources (optional)</p>
            <OrgResourcePicker
              resources={resourceCatalog}
              selectedIds={orgResourceIds}
              onChange={setOrgResourceIds}
            />
          </div>
        </div>
        {kind === "MODULE" && (
          <select
            value={moduleId}
            onChange={(e) => setModuleId(e.target.value)}
            className={`w-full ${INPUT}`}
          >
            <option value="">Pick a module…</option>
            {modules.map((m) => (
              <option key={m.id} value={m.id}>
                {m.courseTitle} · {m.title}
              </option>
            ))}
          </select>
        )}
        <label className={`flex items-center gap-2 ${HELP}`}>
          <input
            type="checkbox"
            checked={notifyTeam}
            onChange={(e) => setNotifyTeam(e.target.checked)}
            className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
          />
          Email the whole team when a member completes this step
        </label>
        <button
          onClick={() => void addStep()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
        >
          <Plus className="h-4 w-4" /> Add step
        </button>
      </div>

      {reorderError && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
          <span>{reorderError}</span>
          <button
            onClick={() => setReorderError(null)}
            aria-label="Dismiss reorder error"
            className="shrink-0 transition-opacity duration-state ease-state hover:opacity-70"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Weeks */}
      {weekNumbers.length === 0 && (
        <EmptyState
          icon={MapIcon}
          title="No steps yet"
          description="Add the first one above. Steps live inside weeks, and each member's dates are derived from their own join date."
        />
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
        accessibility={{ announcements }}
      >
        <SortableContext items={sorted.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-6">
            {weekNumbers.map((wn) => (
              <WeekSection
                key={wn}
                weekNumber={wn}
                title={titleMap.get(wn) ?? null}
                steps={byWeek.get(wn) ?? []}
                lessons={lessons}
                resourceCatalog={resourceCatalog}
                onRename={renameWeek}
                onChange={reload}
              />
            ))}
          </div>
        </SortableContext>
        {/* The lifted, elevated preview that follows the pointer/keyboard
            focus above everything else — see NIT 1: without this the
            dragged row was just a 50%-opacity ghost blending into whatever
            it passed over. */}
        <DragOverlay>
          {activeDragId
            ? (() => {
                const activeStep = sorted.find((s) => s.id === activeDragId);
                return activeStep ? <StepDragPreview step={activeStep} /> : null;
              })()
            : null}
        </DragOverlay>
      </DndContext>

      {/* Member progress */}
      {progress.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-3 text-caption text-themed">Member progress</h2>
          <ul className="space-y-2">
            {progress.map((m) => (
              <li key={m.memberId} className="flex items-center gap-3 px-4 py-3">
                <span className="w-40 truncate text-body-sm text-themed">{m.name ?? "Member"}</span>
                <div className="h-1.5 flex-1 bg-[var(--surface-secondary)]">
                  <div className="h-full bg-[var(--color-primary)]" style={{ width: `${m.pct}%` }} />
                </div>
                <span className="w-12 text-right font-mono text-mono-data tabular-nums text-themed-muted">
                  {m.pct}%
                </span>
                {m.counts.overdue > 0 && (
                  <span className="text-xs font-medium text-[var(--color-danger)]">{m.counts.overdue} overdue</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Multi-select lesson picker: an "add" dropdown offering only LINKABLE
 *  lessons (not already selected, and not `isEmpty` — an empty lesson 404s
 *  identically to a cross-tenant id, D8, so excluding it here means this
 *  picker can never trigger that 404) + a removable list of the lessons
 *  currently selected, in add order (which becomes the checklist's
 *  `sortOrder` on save — full-replace `lessonIds`). */
function LessonPicker({
  lessons,
  selectedIds,
  onChange,
}: {
  lessons: LessonOpt[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const byId = new Map(lessons.map((l) => [l.id, l]));
  const selected = selectedIds
    .map((id) => byId.get(id))
    .filter((l): l is LessonOpt => !!l);
  const available = lessons.filter((l) => !l.isEmpty && !selectedIds.includes(l.id));

  return (
    <div className="space-y-2">
      {selected.length > 0 && (
        <ul className="space-y-1">
          {selected.map((l) => (
            <li
              key={l.id}
              className={`flex items-center justify-between gap-2 ${CARD} px-3 py-2 text-body-sm text-themed`}
            >
              <span className="min-w-0 flex-1 truncate">{l.title}</span>
              <button
                type="button"
                onClick={() => onChange(selectedIds.filter((id) => id !== l.id))}
                aria-label={`Remove "${l.title}"`}
                className="shrink-0 rounded p-1 text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <select
        value=""
        onChange={(e) => {
          if (e.target.value) onChange([...selectedIds, e.target.value]);
        }}
        // NIT fix: with nothing left to add, this must be genuinely disabled
        // (not just labeled that way) — otherwise it opens to an empty menu.
        disabled={available.length === 0}
        aria-label={
          available.length === 0
            ? "No more linkable lessons to add"
            : selected.length > 0
              ? "Add another lesson"
              : "Add a lesson"
        }
        className={`w-full ${INPUT} disabled:cursor-not-allowed disabled:opacity-50`}
      >
        <option value="">
          {available.length > 0 ? "Add a lesson…" : "No more linkable lessons"}
        </option>
        {available.map((l) => (
          <option key={l.id} value={l.id}>
            {l.title}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A named week section with its steps. The title is inline-editable. */
function WeekSection({
  weekNumber,
  title,
  steps,
  lessons,
  resourceCatalog,
  onRename,
  onChange,
}: {
  weekNumber: number;
  title: string | null;
  steps: Step[];
  lessons: LessonOpt[];
  resourceCatalog: OrgResourceOpt[];
  onRename: (weekNumber: number, title: string) => void;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title ?? "");

  return (
    <section>
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-xs uppercase tracking-wider text-themed-dim">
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
            className="glass-input h-8 px-2 text-body-sm"
          />
        ) : (
          <button
            onClick={() => {
              setDraft(title ?? "");
              setEditing(true);
            }}
            className="text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
            title="Name this week"
          >
            {title ? `· ${title}` : "· name week"}
          </button>
        )}
      </div>
      {steps.length > 0 ? (
        <ul className="space-y-2">
          {steps.map((s) => (
            <SortableStepRow
              key={s.id}
              step={s}
              lessons={lessons}
              resourceCatalog={resourceCatalog}
              onChange={onChange}
            />
          ))}
        </ul>
      ) : (
        <p className={HELP}>No steps in this week yet.</p>
      )}
    </section>
  );
}

/**
 * Wraps `StepRow` with dnd-kit's sortable wiring. `setNodeRef` + the
 * transform/transition go on the whole row (so the row slides during a
 * drag); `listeners`/`attributes` go ONLY on the dedicated grip handle via
 * `setActivatorNodeRef` — dnd-kit's documented "drag handle" pattern — so the
 * title/edit/delete controls stay plain, unintercepted click targets and
 * only the handle is announced to assistive tech as the drag activator.
 * The page's KeyboardSensor makes this handle reorderable via Tab +
 * Space/Enter (pick up / drop) + Arrow keys (move), no pointer required.
 *
 * The handle is only rendered in `StepRow`'s non-editing view — a row that's
 * expanded into its edit form isn't a drag target (dragging an editing form
 * mid-edit is confusing, not useful); this doesn't disable the sortable
 * registration itself, so the list layout stays stable either way.
 */
function SortableStepRow({
  step,
  lessons,
  resourceCatalog,
  onChange,
}: {
  step: Step;
  lessons: LessonOpt[];
  resourceCatalog: OrgResourceOpt[];
  onChange: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: step.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // The DragOverlay (StepDragPreview) is the "real" visual now — this is
    // just the left-behind placeholder marking where the step WAS, so it
    // stays faint rather than fighting the overlay for attention (mirrors
    // PostPlannerTable's own SortableRowInner convention).
    opacity: isDragging ? 0.4 : 1,
  };

  return (
    <li ref={setNodeRef} style={style} data-dnd-id={step.id}>
      <StepRow
        step={step}
        lessons={lessons}
        resourceCatalog={resourceCatalog}
        onChange={onChange}
        dragHandle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Reorder "${step.title}"`}
            // -m-3.5 + p-3.5 enlarge the real tap target to 44×44 (16px icon
            // + 28px padding) without growing the visible row — the negative
            // margin exactly cancels the padding's footprint in the flex row.
            className="-m-3.5 shrink-0 touch-none cursor-grab p-3.5 text-themed-muted transition-colors duration-state ease-state hover:text-themed active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" />
          </button>
        }
      />
    </li>
  );
}

function StepRow({
  step,
  lessons,
  resourceCatalog,
  onChange,
  dragHandle,
}: {
  step: Step;
  lessons: LessonOpt[];
  resourceCatalog: OrgResourceOpt[];
  onChange: () => void;
  dragHandle: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(step.title);
  const [week, setWeek] = useState(step.week);
  const [dayStart, setDayStart] = useState(startOffsetOf(step) + 1);
  const [dayEnd, setDayEnd] = useState(step.dueDayOffset + 1);
  const [notifyTeam, setNotifyTeam] = useState(step.notifyTeamOnComplete);
  const [fieldDrafts, setFieldDrafts] = useState<FieldDraft[]>(
    (step.fields ?? []).map((f) => ({ ...f })),
  );
  const [lessonIds, setLessonIds] = useState<string[]>((step.lessons ?? []).map((l) => l.id));
  const [orgResourceIds, setOrgResourceIds] = useState<string[]>(
    (step.orgResources ?? []).map((r) => r.id),
  );
  const isLessonStep = step.kind === "LESSON";
  // H2 (owner 2026-07-24): fields only make sense on a step whose completion
  // is SUBMITTED by the member through a form (TODO/MODULE). A LESSON step's
  // completion is instead DERIVED from its linked lessons' finish state —
  // there is no submission moment that could carry field values, so it never
  // supports fields (server 400s this too; the UI just never offers it).
  // This is the restriction's TRUE rationale — it is NOT because a lesson
  // "auto-completes via watch progress with zero input" (that reasoning is
  // dead: completion is now an explicit member click, gated on every linked
  // lesson being finished). The restriction itself is unchanged.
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
    if (isLessonStep && lessonIds.length === 0) {
      alert("A lesson step needs at least one linked lesson.");
      return;
    }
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
      // Sent unconditionally now (#79) — every kind can carry lesson links, so
      // (unlike the LESSON-only days) this can't be gated on `isLessonStep`
      // any more: a TODO/MODULE leader who removes the LAST linked lesson
      // must still have that reach the server as an explicit `lessonIds: []`
      // full-replace, not a silently-omitted no-op.
      lessonIds,
      orgResourceIds,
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
    setLessonIds((step.lessons ?? []).map((l) => l.id));
    setOrgResourceIds((step.orgResources ?? []).map((r) => r.id));
  }

  if (editing) {
    return (
      <div className={`space-y-3 ${CARD} px-4 py-4`}>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={`w-full ${INPUT}`}
        />
        <div className="flex flex-wrap items-center gap-4">
          <label className={`flex items-center gap-2 ${MICRO}`}>
            Week
            <input
              type="number"
              min={1}
              value={week}
              onChange={(e) => setWeek(Math.max(1, Number(e.target.value) || 1))}
              aria-label="Week"
              className={NUM_INPUT}
            />
          </label>
          <label className={`flex items-center gap-2 ${MICRO}`}>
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
              className={NUM_INPUT}
            />
            <span className="text-themed-dim">–</span>
            <input
              type="number"
              min={1}
              max={7}
              value={dayEnd}
              onChange={(e) => setDayEnd(Math.max(dayStart, clampDay(Number(e.target.value) || dayStart)))}
              aria-label="End day in week (deadline)"
              className={NUM_INPUT}
            />
          </label>
        </div>
        <label className={`flex items-center gap-2 ${HELP}`}>
          <input
            type="checkbox"
            checked={notifyTeam}
            onChange={(e) => setNotifyTeam(e.target.checked)}
            className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
          />
          Email the whole team when a member completes this step
        </label>
        {/* Shown for all three kinds now (#79). Copy differs by kind: LESSON
            keeps its original "this IS how the step completes" wording;
            TODO/MODULE get the prerequisite framing — linked lessons gate the
            checkbox, they don't trip it. */}
        <div className="space-y-2 border border-[var(--hairline)] p-3">
          <p className={HELP}>
            {isLessonStep
              ? `Linked lessons (${lessonIds.length}): ALL must be finished to complete this step`
              : `Linked lessons (${lessonIds.length}, optional): must be finished before this step can be checked off`}
          </p>
          <LessonPicker lessons={lessons} selectedIds={lessonIds} onChange={setLessonIds} />
        </div>
        <div className="space-y-2 border border-[var(--hairline)] p-3">
          <p className={HELP}>
            Library resources ({orgResourceIds.length}, optional)
          </p>
          <OrgResourcePicker
            resources={resourceCatalog}
            selectedIds={orgResourceIds}
            onChange={setOrgResourceIds}
          />
        </div>
        {supportsFields && (
          <div className="space-y-2 border border-[var(--hairline)] p-3">
            <p className={HELP}>
              Input fields ({fieldDrafts.length}/{FIELD_MAX})
            </p>
            {fieldDrafts.map((f, i) => (
              <div key={f.id ?? `new-${i}`} className="flex flex-wrap items-center gap-2">
                <input
                  value={f.label}
                  onChange={(e) => updateField(i, { label: e.target.value })}
                  placeholder="Label (e.g. Portfolio URL)"
                  maxLength={200}
                  aria-label="Field label"
                  className={`min-w-[9rem] flex-1 ${INPUT}`}
                />
                <select
                  value={f.type}
                  onChange={(e) => updateField(i, { type: e.target.value as FieldType })}
                  aria-label="Field type"
                  className={INPUT}
                >
                  {FIELD_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <select
                  value={f.mapping}
                  onChange={(e) => updateField(i, { mapping: e.target.value as FieldMapping })}
                  aria-label="Auto-fill mapping"
                  className={INPUT}
                >
                  {MAPPING_OPTIONS_BY_TYPE[f.type].map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
                <label className={`flex items-center gap-1.5 ${MICRO}`}>
                  <input
                    type="checkbox"
                    checked={f.required}
                    onChange={(e) => updateField(i, { required: e.target.checked })}
                    className="h-4 w-4 rounded-sm accent-[var(--color-primary)]"
                  />
                  Required
                </label>
                <button
                  onClick={() => removeField(i)}
                  aria-label="Remove field"
                  className="rounded p-1 text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {fieldDrafts.length < FIELD_MAX && (
              <button
                onClick={addField}
                className="inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:text-[var(--color-primary-hover)]"
              >
                <Plus className="h-3.5 w-3.5" /> Add field
              </button>
            )}
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]">
            Save
          </button>
          <button
            onClick={() => {
              setEditing(false);
              resetForm();
            }}
            className={BTN_SECONDARY}
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`flex items-center gap-3 ${CARD} px-4 py-3 transition-colors duration-state ease-state hover:border-[var(--border-strong)]`}
    >
      {dragHandle}
      <button onClick={() => setEditing(true)} className="min-w-0 flex-1 text-left" title="Edit step">
        <span className="text-body-sm text-themed hover:underline">{step.title}</span>
        {/* The step's specs read as one mono micro-caps readout — kind, day
            range, counts. The emoji tags are gone; V2.1 status is typographic. */}
        <span className={`ml-2 ${MICRO}`}>
          {KIND_LABEL[step.kind]} · {formatDayRange(step.startDayOffset, step.dueDayOffset)}
        </span>
        {/* Not LESSON-gated any more (#79) — TODO/MODULE steps can carry
            gating lessons too, and the leader needs to see that at a glance. */}
        {(step.lessons?.length ?? 0) > 0 && (
          <span className={`ml-2 ${MICRO}`}>
            · {step.lessons!.length} lesson{step.lessons!.length === 1 ? "" : "s"}
            {!isLessonStep ? " required" : ""}
          </span>
        )}
        {step.fields && step.fields.length > 0 && (
          <span className={`ml-2 ${MICRO}`}>
            · {step.fields.length} field{step.fields.length === 1 ? "" : "s"}
          </span>
        )}
        {step.notifyTeamOnComplete && (
          <span
            // Full-contrast ink, NOT Klein: this is a status, and the accent
            // is reserved for action/selection/focus/links (spec § components).
            className="ml-2 font-mono text-micro uppercase text-themed"
            title="The whole team is emailed when a member completes this step"
          >
            · Notifies team
          </span>
        )}
      </button>
      <div className="-my-2 flex shrink-0 items-center">
        {/* 44x44 tap targets built from min-w/min-h, NOT from symmetric
            negative margins. `-m-4 p-4` on two HORIZONTALLY ADJACENT siblings
            made their boxes overlap by ~28px, and Delete (later in DOM order)
            won the hit test across the entire pencil glyph — so tapping Edit
            silently deleted the step. Vertical -my-2 keeps the row's visual
            height unchanged; horizontal space is real, never borrowed. */}
        <button
          onClick={() => setEditing(true)}
          className={ICON_BTN}
          aria-label="Edit step"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={async () => {
            // Destructive and unrecoverable (the step's linked-lesson rows
            // cascade with it). Every sibling delete in the course/roadmap
            // builders confirms first; this one did not.
            if (!confirm(`Delete the step "${step.title}"?`)) return;
            await api(`/api/community/roadmap/steps/${step.id}`, "DELETE");
            onChange();
          }}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
          aria-label="Delete step"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
