"use client";

/**
 * Planner-owned undo snackbar (owner, 2026-08-13: delete a row → "a popup
 * should come up with a 5 second loading circle thing that allows me to
 * undo"). Built as its own component rather than extending
 * `lib/toast-context.tsx`: that provider only knows `success/error/warning/
 * info` — a fixed message string, four seconds, no action button, no custom
 * JSX — and it's mounted app-wide, so a regression there is broad. This
 * component owns its own fixed-position stack instead.
 *
 * Multiple deletions STACK (owner preference: most recent on top) — each
 * pending delete gets its own card with its own countdown; `pending[0]` is
 * always the most recently scheduled (see usePlannerDeferredDelete), and is
 * rendered first/top.
 *
 * Positioning + motion (owner, 2026-08-13): bottom-CENTER, eased slide-in on
 * appear, eased slide-out on dismiss. The tricky part is the slide-out: the
 * parent drops an id from `pending` the instant it's undone/expires, so
 * without local state the card would just vanish. This component keeps its
 * own `items` list one beat ahead of `pending` — a dropped id is kept around
 * with `phase: "leaving"` for SLIDE_MS so the exit transition can actually
 * play, then it's spliced out for real. Motion is driven entirely by CSS
 * (Tailwind's `motion-reduce:` variant, a straight `@media
 * (prefers-reduced-motion: reduce)` query resolved by the browser at paint
 * time) — never by branching which elements render, so there is no
 * server/client tree mismatch to hydrate around (the class of bug that once
 * left reduced-motion users with an invisible, stuck snackbar elsewhere in
 * this codebase).
 */
import { Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "@/components/shadcn/ripple-loader";
import { cn } from "@/lib/utils";
import type { DeferredDeleteItem } from "@/lib/planner/deferred-delete";

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** How often the ring recomputes. Full motion: smooth-ish drain. Reduced
 *  motion: once a whole second — a real step countdown, not a fake one — and
 *  the ring's `strokeDashoffset` is set with no CSS transition so nothing
 *  animates between steps, just the numeral and a static wedge. */
const TICK_MS_MOTION = 100;
const TICK_MS_REDUCED = 1000;

/** Slide transition duration in ms — must match the `duration-200` Tailwind
 *  classes below on both the height-collapse wrapper and the card itself.
 *  Also doubles as the exit removal timer (see the effect in
 *  PlannerUndoSnackbar): a fixed timer rather than a `transitionend`
 *  listener, because a 0-duration transition (reduced motion) may never
 *  fire `transitionend` at all, and a dropped event must not strand a card
 *  on screen forever. */
const SLIDE_MS = 200;

/** How long to hold a freshly-mounted card in its pre-transition ("entering")
 *  styles before flipping to "visible", so the browser has a chance to paint
 *  the starting state before the transition target changes — otherwise both
 *  styles land in the same commit and there's nothing to interpolate. */
const ENTER_FLIP_MS = 20;

/** One popup card's countdown ring + remaining-seconds numeral. Ticks off the
 *  real `startedAt`/`durationMs` (not a synthetic step count), so the ring
 *  and the "N" it frames can never drift from when the DELETE actually
 *  fires. */
function CountdownRing({
  startedAt,
  durationMs,
}: {
  readonly startedAt: number;
  readonly durationMs: number;
}) {
  const reduced = usePrefersReducedMotion();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tickMs = reduced ? TICK_MS_REDUCED : TICK_MS_MOTION;
    const id = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(id);
  }, [reduced]);

  const elapsed = Math.max(0, now - startedAt);
  const remainingMs = Math.max(0, durationMs - elapsed);
  const remainingFraction = durationMs > 0 ? remainingMs / durationMs : 0;
  const secondsLeft = Math.max(1, Math.ceil(remainingMs / 1000));
  const dashoffset = RING_CIRCUMFERENCE * (1 - remainingFraction);

  return (
    <span
      className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center"
      role="status"
      aria-label={`Undo available for ${secondsLeft} more second${secondsLeft === 1 ? "" : "s"}`}
    >
      <svg
        viewBox="0 0 24 24"
        className="h-6 w-6 -rotate-90"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="2"
          className="stroke-black/10 dark:stroke-white/15"
        />
        <circle
          cx="12"
          cy="12"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          className="stroke-[var(--color-primary)]"
          style={{
            strokeDasharray: RING_CIRCUMFERENCE,
            strokeDashoffset: dashoffset,
            transition: reduced ? "none" : "stroke-dashoffset 120ms linear",
          }}
        />
      </svg>
      <span
        aria-hidden="true"
        className="absolute rotate-0 text-[9px] font-semibold tabular-nums text-themed"
      >
        {secondsLeft}
      </span>
    </span>
  );
}

export interface PlannerUndoSnackbarProps {
  readonly pending: readonly DeferredDeleteItem[];
  readonly onUndo: (id: string) => void;
  readonly durationMs: number;
}

type Phase = "entering" | "visible" | "leaving";

interface StackItem extends DeferredDeleteItem {
  readonly phase: Phase;
}

/** Reconciles the parent's `pending` list against our locally-held `items`:
 *  ids dropped from `pending` are kept (marked "leaving") instead of
 *  disappearing outright, and new ids are added as "entering". Order
 *  mirrors `pending` (newest first) for everything still live; leaving
 *  items stay wherever they already were so the rest of the stack doesn't
 *  reshuffle out from under them. */
function mergeStack(
  prev: readonly StackItem[],
  pending: readonly DeferredDeleteItem[],
): StackItem[] {
  const prevIds = new Set(prev.map((item) => item.id));
  const kept = prev.map((item): StackItem => {
    const next = pending.find((p) => p.id === item.id);
    if (!next) return { ...item, phase: "leaving" };
    return { ...next, phase: item.phase === "leaving" ? "visible" : item.phase };
  });
  const additions = pending
    .filter((p) => !prevIds.has(p.id))
    .map((p): StackItem => ({ ...p, phase: "entering" }));
  return [...additions, ...kept];
}

export function PlannerUndoSnackbar({
  pending,
  onUndo,
  durationMs,
}: PlannerUndoSnackbarProps) {
  const [items, setItems] = useState<StackItem[]>([]);
  const entering = useRef<Set<string>>(new Set());
  const leaving = useRef<Set<string>>(new Set());

  // Reconcile whenever the parent's list changes (new delete, undo, or a
  // timer expiry that fired the real DELETE).
  useEffect(() => {
    setItems((prev) => mergeStack(prev, pending));
  }, [pending]);

  // Drive the two one-shot transitions: "entering" -> "visible" shortly
  // after mount (so the enter transition has something to animate from),
  // and "leaving" -> actually removed once the exit transition has had time
  // to play. Guarded by ref Sets so re-running this effect (StrictMode,
  // unrelated `items` changes) never double-schedules the same id; cleanup
  // un-marks anything it cancels so a cancelled schedule can be retried.
  useEffect(() => {
    const cancels: Array<() => void> = [];
    for (const item of items) {
      if (item.phase === "entering" && !entering.current.has(item.id)) {
        entering.current.add(item.id);
        const id = item.id;
        const timer = window.setTimeout(() => {
          entering.current.delete(id);
          setItems((prev) =>
            prev.map((i) => (i.id === id && i.phase === "entering" ? { ...i, phase: "visible" } : i)),
          );
        }, ENTER_FLIP_MS);
        cancels.push(() => {
          window.clearTimeout(timer);
          entering.current.delete(id);
        });
      }
      if (item.phase === "leaving" && !leaving.current.has(item.id)) {
        leaving.current.add(item.id);
        const id = item.id;
        const timer = window.setTimeout(() => {
          leaving.current.delete(id);
          setItems((prev) => prev.filter((i) => i.id !== id));
        }, SLIDE_MS);
        cancels.push(() => {
          window.clearTimeout(timer);
          leaving.current.delete(id);
        });
      }
    }
    return () => cancels.forEach((cancel) => cancel());
  }, [items]);

  if (items.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4"
      data-testid="planner-undo-stack"
    >
      {items.map((item) => (
        <div
          key={item.id}
          className="grid w-full max-w-xs transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
          style={{ gridTemplateRows: item.phase === "leaving" ? "0fr" : "1fr" }}
        >
          <div className="overflow-hidden">
            <div
              data-testid="planner-undo-card"
              data-state={item.phase}
              aria-hidden={item.phase === "leaving" ? true : undefined}
              className={cn(
                "flex items-center gap-3 rounded-xl border border-themed bg-white dark:bg-white/[0.08] shadow-2xl px-3 py-2.5",
                "transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none",
                item.phase === "leaving" && "pointer-events-none",
                item.phase === "visible" ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0",
              )}
            >
              <CountdownRing startedAt={item.startedAt} durationMs={durationMs} />
              <span className="min-w-0 flex-1 truncate text-xs text-themed">
                Deleted <span className="font-medium">{item.title}</span>
              </span>
              <button
                type="button"
                aria-label={`Undo delete of ${item.title}`}
                onClick={() => onUndo(item.id)}
                /* Tokens, not raw Tailwind blues. This component was authored
                   on production, which has no palette guard; V2 does, and it
                   caught these on the forward-merge. The `dark:` variant is
                   gone on purpose — one token answers both themes, which is
                   the reason tokens exist. Ring mix matches the 60% form used
                   in 48 other places here, so it is the convention, not a
                   number picked to satisfy the guard. */
                className="shrink-0 rounded-md p-1.5 text-themed-dim hover:bg-[var(--surface-hover)] hover:text-[var(--color-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] transition-colors"
              >
                <Undo2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
