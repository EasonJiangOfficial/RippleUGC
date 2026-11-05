"use client";

/**
 * Community leader Course builder. Create courses → modules → lessons,
 * publish, and fill each lesson's independent content slots (signed S3 upload
 * for video/PDF, inline textarea for text). Editorial/flat styling.
 * Backed by /api/community/courses/*.
 *
 * Video/PDF uploads go through `lib/upload/lesson-upload`, which picks a single
 * presigned PUT or concurrent S3 multipart by size — so a lesson can carry a
 * file far past the 5 GB ceiling one PUT is capped at, with real progress and a
 * real cancel. (Storage has been S3, not Supabase, for a long time; this
 * docblock said otherwise.)
 *
 * MULTI-FORMAT (owner 2026-07-24): a lesson is no longer ONE of video/PDF/
 * text — it may carry any combination of the three. `contentType` is gone;
 * presence is derived server-side and projected as hasVideo/hasPdf/hasText.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  GraduationCap,
  Video,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Pencil,
  GripVertical,
  X,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  OrgResourcePicker,
  useOrgResourceCatalog,
  type OrgResourceOpt,
} from "@/components/org/OrgResourcePicker";
import {
  LessonAttachmentSlot,
  type UploadProgress,
} from "@/components/community/LessonAttachmentSlot";
import { uploadLessonFile } from "@/lib/upload/lesson-upload";
import { isUploadCancelled } from "@/lib/upload/multipart-upload";
import type { CourseKind } from "@/lib/community/course-kind";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";
import { RESOURCE_ERROR, useResource } from "@/lib/hooks/useResource";

const BUILDER_COPY = {
  COURSE: {
    title: "Course",
    description: "Build the courses, sections, and lessons your members work through.",
    placeholder: "New course title…",
    add: "Add course",
    emptyTitle: "No courses yet",
    emptyDescription:
      "Create your first one above, then fill it with sections and lessons your members can work through.",
  },
  RECORDED_CALLS: {
    title: "Group calls",
    description:
      "Upload videos with titles, text, and PDFs. Creators can open any item. Nothing has to be finished first.",
    placeholder: "New group title…",
    add: "Add group",
    emptyTitle: "No group calls yet",
    emptyDescription:
      "Create a group above, then add videos, titles, text, and PDFs.",
  },
} as const;

interface Resource {
  label: string;
  url: string;
}
interface Lesson {
  id: string;
  title: string;
  description: string | null;
  videoPath: string | null;
  pdfPath: string | null;
  textContent: string | null;
  durationSec: number | null;
  resources: Resource[] | null;
  sortOrder: number;
  hasVideo: boolean;
  hasPdf: boolean;
  hasText: boolean;
  // No member sees this lesson and it can't be linked to a roadmap step until
  // it gains content — a normal to-do state, not an error (24 of 35
  // production lessons are empty today).
  isEmpty: boolean;
  orgResources?: { id: string; kind: string; title: string }[];
}
interface CourseModule {
  id: string;
  title: string;
  summary: string | null;
  sortOrder: number;
  lessons: Lesson[];
}
interface Course {
  id: string;
  title: string;
  summary: string | null;
  published: boolean;
  modules: CourseModule[];
}

/* ── V2.1 recipes (Signal · Grid · Klein) ───────────────────────────────
   36px controls, 1px borders, radius 0 (collapsed globally by
   tailwind.config), depth from hairlines rather than shadow, and every
   label in the Inter eyebrow and every numeral tabular (`nums`); no mono (owner 2026-11-04). Mirrors the roadmap builder's block
   so the two shared org surfaces read as one product. `CARD` is spelled out
   rather than using `.surface-card` because several call sites override the
   border colour on hover, and a utility can't reliably beat that class's
   `border` shorthand. */
const CARD = "border border-[var(--hairline)] bg-[var(--surface)]";
const INPUT = "glass-input h-9 px-3 text-body-sm";
/** Labels, statuses, column headers — never sentences. */
const MICRO = "text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";
const BTN_PRIMARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--accent-fill-border)] bg-[var(--color-primary)] px-4 text-body-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] active:translate-y-px";
const BTN_SECONDARY =
  "inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3 text-body-sm text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px";
const ICON_BTN =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:text-themed";
const ICON_BTN_DANGER =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center text-themed-muted transition-colors duration-state ease-state hover:text-[var(--color-danger)]";

async function api(url: string, method: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...adminPlatformScopeHeader(),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data?.error ?? "Request failed") as Error & { code?: string };
    err.code = data?.code;
    throw err;
  }
  return res.json();
}

/**
 * Pure reorder math, shared by the module and lesson drags — given the
 * CURRENTLY RENDERED order (exactly what the SortableContext's `items` list is
 * built from) and a drag's active/over ids, return the resulting order with
 * dense `sortOrder` (0..n-1, mirroring the server's own numbering so the
 * optimistic state and the server agree without a refetch).
 *
 * Returns null for a no-op drag (dropped on itself, or either id is missing
 * from `current` — e.g. a stale event after a reload). Callers MUST treat null
 * as "do nothing", not as an empty order: sending an empty list would 409.
 *
 * Mirrors `computeStepReorder` in app/community/roadmap/page.tsx, minus the
 * week-adoption rule — there is no cross-container move here (see
 * `ModuleBlock`'s own DndContext), so nothing changes parent.
 */
export function computeReorder<T extends { id: string; sortOrder: number }>(
  current: T[],
  activeId: string,
  overId: string,
): T[] | null {
  const oldIndex = current.findIndex((x) => x.id === activeId);
  const newIndex = current.findIndex((x) => x.id === overId);
  if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return null;
  return arrayMove(current, oldIndex, newIndex).map((x, i) => ({ ...x, sortOrder: i }));
}

/**
 * Order two sibling rows the way the SERVER does — `sortOrder`, then creation
 * order as the tie-break. This is the client mirror of MODULE_ORDER_BY /
 * LESSON_ORDER_BY in lib/community/courses.ts and exists for the same reason:
 * `sortOrder` defaults to 0, so every row created before this feature shipped
 * shares it, and a bare `a.sortOrder - b.sortOrder` sort leaves those rows in
 * whatever order they happened to arrive in. Ties would then render
 * unpredictably, and a drag computed against an unstable rendering persists an
 * order the leader never saw.
 *
 * `id` is a cuid (monotonic in creation time), which is exactly what the server
 * falls back to, so both sides break a tie identically.
 */
export function byDisplayOrder<T extends { id: string; sortOrder: number }>(a: T, b: T): number {
  return a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * dnd-kit's DEFAULT screen-reader announcements read raw ids ("Draggable item
 * cm123 was moved over droppable area cm456.") — meaningless to anyone not
 * staring at the database. Substitute each row's own title. Exported (pure,
 * items-in / Announcements-out) so the substitution is directly testable
 * without a live screen reader. `noun` distinguishes the two lists ("section"
 * vs "lesson") in the fallback text.
 */
export function announcementsFor(
  items: { id: string; title: string }[],
  noun: string,
): Announcements {
  const titleOf = (id: string | number) =>
    items.find((x) => x.id === String(id))?.title ?? noun;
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

/** dnd-kit sensors shared by both lists. The PointerSensor's 6px activation
 *  distance keeps a plain CLICK on the grip from starting a drag, and the
 *  KeyboardSensor wires Tab + Space/Enter (pick up / drop) + arrow keys, so
 *  reordering is never mouse-only. */
function useReorderSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
}

/** The shared grip. `-m-2.5 p-2.5` grows the real tap target to ~44×44 around a
 *  16px icon WITHOUT growing the visible row — the negative margin exactly
 *  cancels the padding's footprint in the flex row (the roadmap builder's
 *  convention). `touch-none` stops the browser scrolling the page instead of
 *  starting the drag on touch. */
function DragHandle({
  label,
  setActivatorNodeRef,
  attributes,
  listeners,
}: {
  label: string;
  setActivatorNodeRef: (el: HTMLElement | null) => void;
  attributes: React.HTMLAttributes<HTMLElement>;
  listeners: Record<string, unknown> | undefined;
}) {
  return (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label={label}
      // `text-themed-muted`, not `-dim`: this is a primary affordance the
      // leader has to NOTICE (the roadmap builder's grip uses the same token).
      // At `-dim` it reads as decoration on both themes.
      className="-m-2.5 shrink-0 touch-none cursor-grab p-2.5 text-themed-muted transition-colors duration-state ease-state hover:text-themed active:cursor-grabbing"
    >
      <GripVertical className="h-4 w-4" />
    </button>
  );
}

/** The dismissible banner shown when a reorder's PUT fails — by the time it
 *  renders the optimistic move has ALREADY been rolled back, so the list the
 *  leader is looking at is the truth again. */
function ReorderError({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div
      role="alert"
      className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]"
    >
      <span>{message}</span>
      <button
        onClick={onDismiss}
        aria-label="Dismiss reorder error"
        className="shrink-0 transition-opacity duration-state ease-state hover:opacity-70"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default function CourseBuilderPage({
  kind = "COURSE",
}: {
  kind?: CourseKind;
} = {}) {
  const copy = BUILDER_COPY[kind];
  const Icon = kind === "RECORDED_CALLS" ? Video : GraduationCap;
  const listUrl =
    kind === "RECORDED_CALLS"
      ? "/api/community/courses?kind=RECORDED_CALLS"
      : "/api/community/courses";
  const [newCourse, setNewCourse] = useState("");
  // Hoisted ONE level above every lesson row (mirrors the roadmap builder's
  // `resourceCatalog` prop-threading, app/community/roadmap/page.tsx) — each
  // `LessonRow` used to call `useOrgResourceCatalog()` itself, firing one
  // `GET /api/org/resources?all=1` PER LESSON (35+ identical requests on a
  // real course). Fetched once here and threaded down instead.
  const { resources: resourceCatalog } = useOrgResourceCatalog();

  // ⚠️ THIS LOADER MUST THROW. It used to swallow the failure and leave
  // `courses` at `[]`, so a 500 or an expired session rendered an EMPTY
  // library above a live "Add course" box — identical to a leader who has
  // never made one, and an invitation to re-create twelve courses that
  // already exist. `api()` throws on a non-2xx; the three states now come
  // from useResource (lib/hooks/useResource.ts).
  const loadCourses = useCallback(async (): Promise<Course[]> => {
    const data = await api(listUrl, "GET");
    return (data.courses ?? []) as Course[];
  }, [listUrl]);

  const { status, data, error, reload } = useResource(loadCourses);
  const courses = data ?? [];

  async function createCourse() {
    if (!newCourse.trim()) return;
    await api("/api/community/courses", "POST", {
      title: newCourse.trim(),
      ...(kind === "RECORDED_CALLS" ? { kind } : {}),
    });
    setNewCourse("");
    void reload();
  }

  if (status === "loading") {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" />
      </div>
    );
  }

  // The "Add" box is deliberately NOT rendered here. A create control above an
  // empty list is exactly what says "you have nothing" — the one thing we
  // cannot claim when the read failed.
  if (status === "error") {
    return (
      <div className="mx-auto max-w-4xl px-5 py-8">
        <header className="mb-6 flex items-center gap-2">
          <Icon className="h-6 w-6 text-themed-dim" />
          <h1 className="text-heading-3 text-themed">{copy.title}</h1>
        </header>
        <div className="rounded-xl surface-card p-6 text-center">
          <p className="text-sm font-medium text-themed">
            We couldn&apos;t load this list
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-themed-muted">
            {error ?? RESOURCE_ERROR} Nothing has been deleted. This page just
            could not read it.
          </p>
          <button
            onClick={() => void reload()}
            className="mt-4 inline-flex items-center rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <header className="mb-6 flex items-center gap-2">
        <Icon className="h-6 w-6 text-themed-dim" />
        <h1 className="text-heading-3 text-themed">{copy.title}</h1>
      </header>

      <div className={`mb-8 flex gap-2 ${CARD} p-5`}>
        <input
          value={newCourse}
          onChange={(e) => setNewCourse(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void createCourse()}
          placeholder={copy.placeholder}
          className="flex-1 rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
        />
        <button
          onClick={() => void createCourse()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
        >
          <Plus className="h-4 w-4" /> {copy.add}
        </button>
      </div>

      {courses.length === 0 && (
        <p className="text-sm text-themed-muted">
          {copy.emptyTitle}. {copy.emptyDescription}
        </p>
      )}

      <div className="space-y-6">
        {courses.map((course) => (
          <CourseCard
            key={course.id}
            course={course}
            onChange={reload}
            resourceCatalog={resourceCatalog}
          />
        ))}
      </div>
    </div>
  );
}

function CourseCard({
  course,
  onChange,
  resourceCatalog,
}: {
  course: Course;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const [newModule, setNewModule] = useState("");
  // The module order is LOCAL so a drag can repaint instantly and be rolled
  // back if the PUT fails. Re-seeded from props whenever the parent reloads —
  // the server stays the source of truth, this is only ever ahead of it for
  // the duration of one in-flight request.
  const [modules, setModules] = useState(course.modules);
  const [reorderError, setReorderError] = useState<string | null>(null);
  useEffect(() => setModules(course.modules), [course.modules]);

  const sensors = useReorderSensors();
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  // Sorted defensively rather than trusting the API's order — see
  // `byDisplayOrder`. This is what the SortableContext's `items` is built from,
  // so the drag math and the rendering can never disagree.
  const sorted = useMemo(() => [...modules].sort(byDisplayOrder), [modules]);
  // Stable identity across a drag's own re-renders (activeDragId flipping for
  // the DragOverlay). A fresh `announcements` object every render was observed
  // on the roadmap builder to INTERRUPT an in-progress KeyboardSensor drag, so
  // this isn't just tidiness.
  const announcements = useMemo(() => announcementsFor(modules, "section"), [modules]);

  function handleDragEnd(event: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over) return;
    const next = computeReorder(sorted, String(active.id), String(over.id));
    if (!next) return;

    const previous = modules;
    setModules(next); // optimistic
    setReorderError(null);

    // ONE bulk write of the COMPLETE order (never N per-item PATCHes) — that
    // completeness is what makes two leaders dragging at once resolve to one
    // of the two orders in full rather than an interleaved third. The dense
    // 0..n-1 numbering `computeReorder` produced is exactly what the server
    // writes, so there is nothing to reconcile on success.
    api("/api/community/courses/modules/reorder", "PUT", {
      courseId: course.id,
      moduleIds: next.map((m) => m.id),
    }).catch((err: unknown) => {
      setModules(previous); // roll back — never silently keep a lie on screen
      setReorderError(
        err instanceof Error
          ? err.message
          : "Couldn't save the new section order. Reload and try again.",
      );
    });
  }

  return (
    <section className={`${CARD} p-5`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-body-sm text-themed">{course.title}</h2>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => {
              await api(`/api/community/courses/${course.id}`, "PATCH", { published: !course.published });
              onChange();
            }}
            // Status is typographic in V2.1: a bordered Inter micro-caps label
            // in the status colour, never a filled pill.
            className={`inline-flex h-9 items-center gap-2 border px-3 text-control transition-colors duration-state ease-state ${
              course.published
                ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
                : "surface-secondary text-themed-muted"
            }`}
          >
            {course.published ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            {course.published ? "Published" : "Draft"}
          </button>
          <button
            onClick={async () => {
              if (!confirm("Delete this course and all its modules/lessons?")) return;
              await api(`/api/community/courses/${course.id}`, "DELETE");
              onChange();
            }}
            className="rounded-lg p-1.5 text-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
            aria-label="Delete course"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="mt-4">
        {reorderError && (
          <ReorderError message={reorderError} onDismiss={() => setReorderError(null)} />
        )}
        {/* Modules get their OWN DndContext, and each module's lessons get
            another one inside it (see ModuleBlock). Nesting the contexts —
            rather than the roadmap builder's single flat list — is what makes
            a lesson undraggable into a different module: the lesson sortable
            simply isn't registered in any context that contains another
            module's lessons. Cross-module moves are re-parenting, not
            reordering, and were not asked for. */}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={(e: DragStartEvent) => setActiveDragId(String(e.active.id))}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveDragId(null)}
          accessibility={{ announcements }}
        >
          <SortableContext
            items={sorted.map((m) => m.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="space-y-4">
              {sorted.map((m) => (
                <SortableModuleBlock
                  key={m.id}
                  module={m}
                  onChange={onChange}
                  resourceCatalog={resourceCatalog}
                />
              ))}
            </div>
          </SortableContext>
          {/* The lifted preview that follows the pointer/keyboard focus above
              everything else — without it the dragged block is just a faint
              ghost blending into whatever it passes over. */}
          <DragOverlay>
            {activeDragId
              ? (() => {
                  const m = sorted.find((x) => x.id === activeDragId);
                  return m ? (
                    // Elevation is STRUCTURAL in V2.1: the border sharpens to
                    // load-bearing weight and takes the 2px Klein inset edge.
                    // No blur shadow, no accent ring.
                    <div
                      data-dnd-id={m.id}
                      className="flex items-center gap-2 rounded-xl border border-themed surface-card px-4 py-3 shadow-2xl ring-1 ring-[var(--color-primary)]"
                    >
                      <GripVertical className="h-4 w-4 shrink-0 text-themed-muted" />
                      <span className="truncate text-body-sm font-medium text-themed">{m.title}</span>
                      <span className={`shrink-0 ${MICRO}`}>
                        {m.lessons.length} lesson{m.lessons.length === 1 ? "" : "s"}
                      </span>
                    </div>
                  ) : null;
                })()
              : null}
          </DragOverlay>
        </DndContext>
      </div>

      <div className="mt-4 flex gap-2">
        <input
          value={newModule}
          onChange={(e) => setNewModule(e.target.value)}
          placeholder="New module / section title…"
          className={`flex-1 ${INPUT}`}
        />
        <button
          onClick={async () => {
            if (!newModule.trim()) return;
            await api("/api/community/courses/modules", "POST", { courseId: course.id, title: newModule.trim() });
            setNewModule("");
            onChange();
          }}
          className={BTN_SECONDARY}
        >
          <Plus className="h-4 w-4" /> Section
        </button>
      </div>
    </section>
  );
}

/**
 * Wraps `ModuleBlock` with dnd-kit's sortable wiring. `setNodeRef` + the
 * transform/transition go on the whole block (so it slides during a drag);
 * `listeners`/`attributes` go ONLY on the dedicated grip via
 * `setActivatorNodeRef` — dnd-kit's documented drag-handle pattern. That
 * separation is load-bearing here: the block header already holds a rename
 * button and a delete button, and making the whole row draggable would fight
 * both of them.
 */
function SortableModuleBlock({
  module: mod,
  onChange,
  resourceCatalog,
}: {
  module: CourseModule;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: mod.id });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        // The DragOverlay is the "real" visual during a drag; this is just the
        // left-behind placeholder marking where the module WAS, so it stays
        // faint rather than competing with the overlay.
        opacity: isDragging ? 0.4 : 1,
      }}
      data-dnd-id={mod.id}
      // `data-dnd-id` is ALSO on the DragOverlay preview (dnd-kit derives the
      // keyboard sensor's collision rect from the overlay node, so the preview
      // must measure as the row it previews). `data-dnd-row` is therefore what
      // identifies a REAL row — tests read visible order from it without
      // double-counting the in-flight preview.
      data-dnd-row="module"
    >
      <ModuleBlock
        module={mod}
        onChange={onChange}
        resourceCatalog={resourceCatalog}
        dragHandle={
          <DragHandle
            label={`Reorder section "${mod.title}"`}
            setActivatorNodeRef={setActivatorNodeRef}
            attributes={attributes}
            listeners={listeners}
          />
        }
      />
    </div>
  );
}

function ModuleBlock({
  module: mod,
  onChange,
  resourceCatalog,
  dragHandle,
}: {
  module: CourseModule;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
  dragHandle?: React.ReactNode;
}) {
  const [newLesson, setNewLesson] = useState("");
  // Inline rename — mirrors LessonRow's edit pattern (PATCH the title, falling
  // back to the current title on an emptied/whitespace-only input so a stray
  // clear-and-blur can never send an empty PATCH; the server also rejects an
  // empty title with 400 as a second line of defense).
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(mod.title);

  // Lesson order is local + optimistic for exactly the same reason the module
  // order is, one level up.
  const [lessons, setLessons] = useState(mod.lessons);
  const [reorderError, setReorderError] = useState<string | null>(null);
  useEffect(() => setLessons(mod.lessons), [mod.lessons]);

  const sensors = useReorderSensors();
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const sorted = useMemo(() => [...lessons].sort(byDisplayOrder), [lessons]);
  const announcements = useMemo(() => announcementsFor(lessons, "lesson"), [lessons]);

  function handleLessonDragEnd(event: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = event;
    if (!over) return;
    const next = computeReorder(sorted, String(active.id), String(over.id));
    if (!next) return;

    const previous = lessons;
    setLessons(next); // optimistic
    setReorderError(null);

    api("/api/community/courses/lessons/reorder", "PUT", {
      moduleId: mod.id,
      lessonIds: next.map((l) => l.id),
    }).catch((err: unknown) => {
      setLessons(previous); // roll back
      setReorderError(
        err instanceof Error
          ? err.message
          : "Couldn't save the new lesson order. Reload and try again.",
      );
    });
  }

  async function saveTitle() {
    await api(`/api/community/courses/modules/${mod.id}`, "PATCH", {
      title: title.trim() || mod.title,
    });
    setEditing(false);
    onChange();
  }

  return (
    <div className="border border-[var(--hairline)] p-4">
      <div className="flex items-center justify-between gap-2">
        {dragHandle}
        {editing ? (
          <div className="flex flex-1 items-center gap-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveTitle();
                if (e.key === "Escape") {
                  setEditing(false);
                  setTitle(mod.title);
                }
              }}
              autoFocus
              placeholder="Section title"
              className={`flex-1 ${INPUT}`}
            />
            <button
              onClick={() => void saveTitle()}
              className="rounded-md bg-[var(--color-primary)] px-2.5 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
            >
              Save
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setTitle(mod.title);
              }}
              className={BTN_SECONDARY}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setEditing(true)}
            className="group flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title="Edit section"
          >
            <h3 className="truncate text-caption text-themed group-hover:underline">
              {mod.title}
            </h3>
            <Pencil className="h-3 w-3 shrink-0 text-themed-muted opacity-0 transition-opacity duration-state ease-state group-hover:opacity-100" />
          </button>
        )}
        <button
          onClick={async () => {
            if (!confirm("Delete this section + its lessons?")) return;
            await api(`/api/community/courses/modules/${mod.id}`, "DELETE");
            onChange();
          }}
          className="inline-flex shrink-0 min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
          aria-label="Delete section"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {reorderError && (
        <div className="mt-3">
          <ReorderError message={reorderError} onDismiss={() => setReorderError(null)} />
        </div>
      )}
      {/* This module's OWN DndContext — nested inside the course's module
          context. Each one only ever contains its own lessons, which is what
          structurally prevents a lesson being dropped into another module. */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={(e: DragStartEvent) => setActiveDragId(String(e.active.id))}
        onDragEnd={handleLessonDragEnd}
        onDragCancel={() => setActiveDragId(null)}
        accessibility={{ announcements }}
      >
        <SortableContext items={sorted.map((l) => l.id)} strategy={verticalListSortingStrategy}>
          <ul className="mt-3 space-y-2">
            {sorted.map((l) => (
              <SortableLessonRow
                key={l.id}
                lesson={l}
                onChange={onChange}
                resourceCatalog={resourceCatalog}
              />
            ))}
          </ul>
        </SortableContext>
        <DragOverlay>
          {activeDragId
            ? (() => {
                const l = sorted.find((x) => x.id === activeDragId);
                return l ? (
                  <div
                    data-dnd-id={l.id}
                    className="flex items-center gap-2 rounded-lg surface-secondary px-3 py-3 shadow-2xl ring-1 ring-[var(--color-primary)]"
                  >
                    <GripVertical className="h-4 w-4 shrink-0 text-themed-muted" />
                    <span className="truncate text-body-sm text-themed">{l.title}</span>
                  </div>
                ) : null;
              })()
            : null}
        </DragOverlay>
      </DndContext>

      <div className="mt-3 flex gap-2">
        <input
          value={newLesson}
          onChange={(e) => setNewLesson(e.target.value)}
          placeholder="New lesson title…"
          className={`flex-1 ${INPUT}`}
        />
        <button
          onClick={async () => {
            if (!newLesson.trim()) return;
            await api("/api/community/courses/lessons", "POST", { moduleId: mod.id, title: newLesson.trim() });
            setNewLesson("");
            onChange();
          }}
          className={BTN_SECONDARY}
        >
          <Plus className="h-3.5 w-3.5" /> Lesson
        </button>
      </div>
    </div>
  );
}

/**
 * Wraps `LessonRow` with dnd-kit's sortable wiring — same handle-only pattern
 * as `SortableModuleBlock`. The row already carries a pencil and a trash
 * button; attaching the drag listeners to the row itself would intercept both,
 * which is exactly why the listeners live on a dedicated grip instead.
 *
 * The `<li>` moves here from `LessonRow` so the sortable node IS the list item
 * (dnd-kit measures the node it refs, and a wrapper around the li would
 * measure the wrong box).
 */
function SortableLessonRow({
  lesson,
  onChange,
  resourceCatalog,
}: {
  lesson: Lesson;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: lesson.id });

  return (
    <li
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      data-dnd-id={lesson.id}
      data-dnd-row="lesson"
      className="space-y-2 bg-[var(--surface-secondary)] p-3"
    >
      <LessonRow
        lesson={lesson}
        onChange={onChange}
        resourceCatalog={resourceCatalog}
        dragHandle={
          <DragHandle
            label={`Reorder lesson "${lesson.title}"`}
            setActivatorNodeRef={setActivatorNodeRef}
            attributes={attributes}
            listeners={listeners}
          />
        }
      />
    </li>
  );
}

function LessonRow({
  lesson,
  onChange,
  resourceCatalog: catalog,
  dragHandle,
}: {
  lesson: Lesson;
  onChange: () => void;
  resourceCatalog: OrgResourceOpt[];
  dragHandle?: React.ReactNode;
}) {
  // An in-flight upload, or null. Carries the live percentage AND the
  // controller that cancels it — a multi-GB upload with no feedback and no way
  // out is unusable, and both facts belong to the same moment.
  const [videoUpload, setVideoUpload] = useState<UploadProgress>(null);
  const [pdfUpload, setPdfUpload] = useState<UploadProgress>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [desc, setDesc] = useState(lesson.description ?? "");
  const [text, setText] = useState(lesson.textContent ?? "");
  const [error, setError] = useState<string | null>(null);
  const [orgResourceIds, setOrgResourceIds] = useState<string[]>(
    (lesson.orgResources ?? []).map((r) => r.id),
  );
  const [savingResources, setSavingResources] = useState(false);

  // Keep local selection in sync when the parent reloads the lesson tree.
  useEffect(() => {
    setOrgResourceIds((lesson.orgResources ?? []).map((r) => r.id));
  }, [lesson.orgResources]);

  async function saveOrgResources(ids: string[]) {
    setOrgResourceIds(ids);
    setSavingResources(true);
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        orgResourceIds: ids,
      });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update resources");
      setOrgResourceIds((lesson.orgResources ?? []).map((r) => r.id));
    } finally {
      setSavingResources(false);
    }
  }

  async function save() {
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        title: title.trim() || lesson.title,
        description: desc.trim() || null,
        textContent: text.trim() || null,
      });
      setEditing(false);
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    }
  }

  function cancelEdit() {
    setEditing(false);
    setTitle(lesson.title);
    setDesc(lesson.description ?? "");
    setText(lesson.textContent ?? "");
    setError(null);
  }

  // Upload a video or PDF to S3, then PATCH the matching path onto the lesson.
  // The two slots are fully independent — uploading one never touches the
  // other, and neither sends the retired `contentType` discriminator.
  //
  // `uploadLessonFile` picks the transport by size: a small file takes the
  // single presigned PUT this always used, while anything larger goes through
  // concurrent S3 multipart. That is what lets a lesson carry a file far past
  // the 5 GB ceiling a single PUT is capped at, and it is also where the
  // progress and cancel below come from — the old plain `fetch` PUT could
  // report neither.
  async function uploadFile(file: File, kind: "video" | "pdf") {
    const setUpload = kind === "video" ? setVideoUpload : setPdfUpload;
    const controller = new AbortController();
    setUpload({ pct: 0, controller });
    setError(null);
    // Set once `uploadLessonFile` resolves — the bytes are durably in storage
    // at that point (see its docblock). Tracked so a failure in the PATCH
    // below is reported as ITS OWN thing, not folded into "the upload
    // failed": storage is already billed for this path and there is no
    // automatic cleanup for this step (unlike the multipart /complete
    // failure, which the engine aborts) — the worst case the report asked
    // for, and the actual place it can still happen after this round's fix.
    let uploadedPath: string | null = null;
    try {
      const { path } = await uploadLessonFile(lesson.id, file, kind, {
        signal: controller.signal,
        onProgress: (pct) => setUpload((s) => (s ? { ...s, pct } : s)),
        // Last byte sent; the server is now assembling the parts. Flips the
        // pill from a stalled "100%" to "Finishing up…" so a slow finalize
        // reads as progress rather than a hang.
        onFinalizing: () => setUpload((s) => (s ? { ...s, pct: 100, finalizing: true } : s)),
      });
      uploadedPath = path;
      if (kind === "video") {
        const durationSec = await readDuration(file).catch(() => null);
        await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
          videoPath: path,
          durationSec,
        });
      } else {
        await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { pdfPath: path });
      }
      onChange();
    } catch (e) {
      // A cancel is the user getting what they asked for, not a failure. The
      // uploader has already aborted the multipart upload server-side by the
      // time this lands, so there is nothing to report and nothing to clean up.
      if (isUploadCancelled(e)) {
        // no-op
      } else if (uploadedPath) {
        console.error(
          `[course/lesson ${lesson.id}] uploaded to ${uploadedPath} but could not attach it to the lesson:`,
          e,
        );
        setError(
          `The file finished uploading, but could not be attached to the lesson: ${
            e instanceof Error ? e.message : "unknown reason"
          }. Do not re-upload yet - the file already exists in storage.`,
        );
      } else {
        setError(e instanceof Error ? e.message : "Upload failed (no error details available)");
      }
    } finally {
      setUpload(null);
    }
  }

  // Removing one slot's content is independent of the other two — and is
  // exactly what can hit the server's "lesson_would_be_empty" guard when it's
  // the last format standing. Surfaced inline; never alert()'d, never swallowed.
  async function removeVideo() {
    if (!confirm("Remove this lesson's video?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", {
        videoPath: null,
        durationSec: null,
      });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the video");
    }
  }

  async function removePdf() {
    if (!confirm("Remove this lesson's PDF?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { pdfPath: null });
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the PDF");
    }
  }

  async function clearText() {
    if (!confirm("Clear this lesson's written text?")) return;
    setError(null);
    try {
      await api(`/api/community/courses/lessons/${lesson.id}`, "PATCH", { textContent: null });
      setText("");
      onChange();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't clear the text");
    }
  }

  // NOTE: editing and non-editing share ONE return below. Previously, opening
  // the pencil replaced this whole row with a title/description/text form
  // ONLY — the video/PDF/text slot pills disappeared entirely, so a leader
  // editing a lesson couldn't see (or touch) its video/PDF, and an empty
  // lesson lost its "Needs content" cue until they hit Cancel. The slot pill
  // row is now ALWAYS rendered; `editing` only toggles the title input and
  // the description/text fields + Save/Cancel underneath it.
  return (
    <>
      {/* flex-wrap (not a single fixed row): at narrow widths the title,
          badge, and action icons can each take their own line instead of
          crushing the title down to a handful of characters via `truncate`. */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {dragHandle}
          {editing ? (
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Lesson title"
              className={`min-w-0 flex-1 ${INPUT}`}
            />
          ) : (
            <button
              onClick={() => setEditing(true)}
              className="min-w-0 break-words text-left text-body-sm text-themed hover:underline"
              title="Edit lesson"
            >
              {lesson.title}
            </button>
          )}
          {lesson.isEmpty && (
            // The spec's tag: 1px current-colour border, 2px radius,
            // transparent fill, Inter micro-caps. Never a filled pill.
            <span className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-warning)]">
              Needs content
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!editing && (
            <button
              onClick={() => setEditing(true)}
              className={`-my-2 ${ICON_BTN}`}
              aria-label="Edit lesson"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            onClick={async () => {
              if (!confirm("Delete this lesson?")) return;
              await api(`/api/community/courses/lessons/${lesson.id}`, "DELETE");
              onChange();
            }}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))]"
            aria-label="Delete lesson"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-md bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-1.5 text-xs text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {editing && (
        <>
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Description (shown to members with the lesson)"
            rows={2}
            className="glass-input w-full px-3 py-2 text-body-sm"
          />
          {/* Text is always editable now — it is one of three independent
              slots, not exclusive with video/PDF. */}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Written lesson content (shown to members alongside any video/PDF)…"
            rows={8}
            className="glass-input w-full px-3 py-2 text-body-sm"
          />
        </>
      )}

      {/* Three independent content slots — a lesson may carry any combination
          of video, PDF, and text; each is filled, replaced, and removed on
          its own (never a mutually-exclusive switch). ALWAYS visible, even
          while editing title/description/text (see note above). */}
      <div className="flex flex-wrap items-center gap-2">
        <LessonAttachmentSlot
          kind="video"
          label="Video"
          noun="video"
          accept="video/*"
          filled={lesson.hasVideo}
          upload={videoUpload}
          onPick={(f) => void uploadFile(f, "video")}
          onRemove={() => void removeVideo()}
        />

        <LessonAttachmentSlot
          kind="pdf"
          label="PDF"
          noun="PDF"
          accept="application/pdf"
          filled={lesson.hasPdf}
          upload={pdfUpload}
          onPick={(f) => void uploadFile(f, "pdf")}
          onRemove={() => void removePdf()}
        />

        {/* Shape deliberately mirrors LessonAttachmentSlot (video/PDF) so the
            three slots read as one row — that component is outside this unit,
            so its 11px sentence-case pill is matched here rather than diverged
            from. See the report's token/primitive gaps. */}
        <div className={`inline-flex items-center gap-1.5 ${CARD} px-2 py-1 text-[11px]`}>
          <span className="font-medium text-themed-muted">{lesson.hasText ? "Text ✓" : "No text"}</span>
          <button
            onClick={() => setEditing(true)}
            className="inline-flex items-center gap-1 text-themed-muted transition-colors duration-state ease-state hover:text-themed"
          >
            <Pencil className="h-3 w-3" /> {lesson.hasText ? "Edit" : "Write"}
          </button>
          {lesson.hasText && (
            <button
              onClick={() => void clearText()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center -my-2 rounded text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              aria-label="Clear text"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="flex gap-2">
          <button onClick={() => void save()} className="rounded-md bg-[var(--color-primary)] px-3 py-1 text-xs font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]">
            Save
          </button>
          <button onClick={cancelEdit} className={BTN_SECONDARY}>
            Cancel
          </button>
        </div>
      )}

      <div className="border-t border-[var(--hairline)] pt-3">
        <p className={`mb-2 ${MICRO}`}>Library resources</p>
        <OrgResourcePicker
          resources={catalog}
          selectedIds={orgResourceIds}
          onChange={(ids) => void saveOrgResources(ids)}
          disabled={savingResources}
        />
      </div>
    </>
  );
}

/** Read a video file's duration in the browser (best-effort). */
function readDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("video");
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(el.src);
      resolve(Math.round(el.duration));
    };
    el.onerror = () => reject(new Error("metadata"));
    el.src = URL.createObjectURL(file);
  });
}
