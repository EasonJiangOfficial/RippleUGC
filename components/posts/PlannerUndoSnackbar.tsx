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
 */
import { Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { usePrefersReducedMotion } from "@/components/shadcn/ripple-loader";
import type { DeferredDeleteItem } from "@/lib/planner/deferred-delete";

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** How often the ring recomputes. Full motion: smooth-ish drain. Reduced
 *  motion: once a whole second — a real step countdown, not a fake one — and
 *  the ring's `strokeDashoffset` is set with no CSS transition so nothing
 *  animates between steps, just the numeral and a static wedge. */
const TICK_MS_MOTION = 100;
const TICK_MS_REDUCED = 1000;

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

export function PlannerUndoSnackbar({
  pending,
  onUndo,
  durationMs,
}: PlannerUndoSnackbarProps) {
  if (pending.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2"
      data-testid="planner-undo-stack"
    >
      {pending.map((item) => (
        <div
          key={item.id}
          data-testid="planner-undo-card"
          className="flex items-center gap-3 rounded-xl border border-themed bg-white dark:bg-white/[0.08] shadow-2xl px-3 py-2.5 max-w-xs"
        >
          <CountdownRing startedAt={item.startedAt} durationMs={durationMs} />
          <span className="min-w-0 flex-1 truncate text-xs text-themed">
            Deleted <span className="font-medium">{item.title}</span>
          </span>
          <button
            type="button"
            aria-label={`Undo delete of ${item.title}`}
            onClick={() => onUndo(item.id)}
            className="shrink-0 rounded-md p-1.5 text-themed-dim hover:bg-blue-600/10 hover:text-blue-600 dark:hover:text-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 transition-colors"
          >
            <Undo2 className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
