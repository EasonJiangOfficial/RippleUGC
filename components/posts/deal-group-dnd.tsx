"use client";

/**
 * Drag-to-reorder for the planner's UGC DEAL GROUPS — the shared half used by
 * both `PostPlannerTable` (creator) and `PlannerViewerBoard` (VA / editor).
 *
 * ⛔ A GROUP DRAG IS A VIEW CHANGE ONLY. It never moves a post, never changes a
 * phase, never sends a request: the order lives in localStorage
 * (`lib/planner/deal-order.ts`). It shares the creator planner's DndContext
 * with ROW drag, so the two are kept apart by id prefix:
 *   - row draggables / droppables: the post id, `phase-drop:<PHASE>`
 *   - deal draggables / droppables: `deal:<section>:<brandKey>`
 * `dealAwareCollision` and `rowKeyboardCoordinates` make each kind see only
 * its own targets, and the table's drag handlers branch on the prefix first.
 *
 * Keyboard: the grip is a real button; ArrowUp / ArrowDown on it moves the
 * deal one place. That is deliberately NOT dnd-kit's KeyboardSensor (which the
 * rows use), so a keyboard row sort can never pick up a deal header.
 */

import { useRef } from "react";
import {
  closestCenter,
  pointerWithin,
  useDraggable,
  useDroppable,
  type CollisionDetection,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { GripVertical } from "lucide-react";

const DEAL_DND_PREFIX = "deal:";

export function dealDndId(section: string, brandKey: string): string {
  return `${DEAL_DND_PREFIX}${section}:${brandKey}`;
}

/** `{ section, key }` for a deal id, null for anything else (rows, phases). */
export function parseDealDndId(
  id: UniqueIdentifier | null | undefined,
): { section: string; key: string } | null {
  const s = String(id ?? "");
  if (!s.startsWith(DEAL_DND_PREFIX)) return null;
  const rest = s.slice(DEAL_DND_PREFIX.length);
  const at = rest.indexOf(":");
  if (at < 0) return null;
  return { section: rest.slice(0, at), key: rest.slice(at + 1) };
}

/**
 * A deal drag sees only the deals of ITS OWN section (pointer inside a group,
 * else the nearest). A row drag sees everything except deals — exactly the
 * targets it had before deal groups were draggable.
 */
export const dealAwareCollision: CollisionDetection = (args) => {
  const active = parseDealDndId(args.active.id);
  if (!active) {
    const targets = args.droppableContainers.filter((c) => !parseDealDndId(c.id));
    const hits = closestCenter({ ...args, droppableContainers: targets });
    // A phase section is one big droppable whose centre sits among its own
    // rows, so a drop near the middle of a section hit the SECTION and was a
    // no-op (same phase). Where a section shows rows, the row drop wins: the
    // nearest row inside it. An empty or collapsed section stays a target.
    const section = targets.find((c) => c.id === hits[0]?.id);
    const sectionNode = String(section?.id ?? "").startsWith("phase-drop:")
      ? section?.node.current
      : null;
    if (!sectionNode) return hits;
    const rowsInside = targets.filter(
      (c) =>
        c !== section &&
        !String(c.id).startsWith("phase-drop:") &&
        !!c.node.current &&
        sectionNode.contains(c.node.current),
    );
    return rowsInside.length > 0
      ? closestCenter({ ...args, droppableContainers: rowsInside })
      : hits;
  }
  const own = args.droppableContainers.filter(
    (c) => parseDealDndId(c.id)?.section === active.section,
  );
  const within = pointerWithin({ ...args, droppableContainers: own });
  return within.length > 0
    ? within
    : closestCenter({ ...args, droppableContainers: own });
};

/** The rows' keyboard sort, blind to deal headers. */
export const rowKeyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const all = args.context.droppableContainers;
  const Ctor = all.constructor as new (
    entries: Iterable<[UniqueIdentifier, unknown]>,
  ) => typeof all;
  const rowsOnly = new Ctor(
    [...all.entries()].filter(([id]) => !parseDealDndId(id)),
  );
  return sortableKeyboardCoordinates(event, {
    ...args,
    context: { ...args.context, droppableContainers: rowsOnly },
  });
};

/**
 * Header = drag source (so the ghost and the pointer stay together); the whole
 * group = drop target (so dropping over another deal's rows works too).
 */
export function useDealGroupDrag(id: string) {
  const drag = useDraggable({ id });
  const drop = useDroppable({ id });
  return {
    headerRef: drag.setNodeRef,
    groupRef: drop.setNodeRef,
    /** Pointer only — see the file note on keyboard. */
    onPointerDown: drag.listeners?.onPointerDown as
      | React.PointerEventHandler<HTMLElement>
      | undefined,
    isDragging: drag.isDragging,
  };
}

/**
 * The row grip's look (`PostPlannerTable` Row: `absolute -left-5`, dim,
 * revealed on hover), made a focusable button so keyboard users can reorder.
 * Parent must be `relative group`.
 */
export function DealGroupGrip({
  label,
  onMoveStep,
}: {
  readonly label: string;
  readonly onMoveStep: (step: -1 | 1) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={ref}
      type="button"
      data-testid="deal-group-grip"
      aria-label={`Reorder ${label}. Press the up or down arrow key to move it.`}
      title="Drag to reorder"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        e.stopPropagation();
        onMoveStep(e.key === "ArrowUp" ? -1 : 1);
        // React moves the keyed node; moving a focused node drops focus.
        requestAnimationFrame(() => ref.current?.focus());
      }}
      className="absolute -left-[21px] top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-themed-dim opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)] cursor-grab active:cursor-grabbing"
    >
      <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
}

/** The insertion line a deal drag shows on its target. */
export function DealDropLine({ edge }: { readonly edge: "before" | "after" }) {
  return (
    <div
      aria-hidden="true"
      data-testid="deal-drop-line"
      className={`pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-[var(--color-primary)] ${
        edge === "before" ? "-top-1" : "-bottom-1"
      }`}
    />
  );
}

/** Which edge of `targetKey` a drag of `activeKey` lands on, within one section. */
export function dropEdgeFor(
  sectionKeys: ReadonlyArray<string>,
  activeKey: string,
  targetKey: string,
): "before" | "after" | null {
  if (activeKey === targetKey) return null;
  const from = sectionKeys.indexOf(activeKey);
  const to = sectionKeys.indexOf(targetKey);
  if (from < 0 || to < 0) return null;
  return from < to ? "after" : "before";
}

/** What follows the pointer during a deal drag — the row ghost's look. */
export function DealDragGhost({ label }: { readonly label: string }) {
  return (
    <div className="px-2.5 py-2 rounded-md bg-[var(--surface-secondary)] border border-themed overlay-shadow opacity-95 max-w-md">
      <div className="flex items-center gap-2 text-themed text-[11px] font-semibold uppercase tracking-[0.14em] truncate">
        <GripVertical className="w-3.5 h-3.5 text-themed-dim shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </div>
    </div>
  );
}
