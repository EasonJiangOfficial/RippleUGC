"use client";

/**
 * PlannerStatusStrip — one compact row above the planner toolbar: how many
 * videos sit in each status. Owner, 2026-11-14: *"On the planner page itself,
 * there should be stuff about like videos in each status, some graphical
 * representation of that"*.
 *
 * A thin segmented bar, then one small button per status. A button sets the
 * page's `focusPhase` (List jumps to Board on that column; Board focuses the
 * column; Calendar dims the other phases). Clicking the active one clears it.
 *
 * Reads GET /api/dashboard/pipeline `counts` + `total`, the same source as the
 * dashboard's "Videos by status", so the two never disagree. Phase words,
 * order and colours come from `PHASE_ORDER`, `PHASE_PILL_STYLES` and
 * `PHASE_BAR_FILL`.
 *
 * A SUMMARY, NEVER A BLOCKER: on error, or when there are no videos, it
 * renders nothing. While loading it holds its final height.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { PHASE_BAR_FILL, PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { PHASE_ORDER, type CreativePhase } from "@/lib/planner/creative-phase";
import type { CreatorPipelineResponse, PipelineCounts } from "@/lib/dashboard/pipeline-types";
import { PLANNER_PHASE_CHANGED_EVENT } from "@/lib/planner/refresh";

/** Three quick drags make one read, not three. */
export const PHASE_CHANGE_REFETCH_DEBOUNCE_MS = 300;

/** The pill's TEXT colour only (the strip has no pill plate). */
function phaseTextClass(phase: CreativePhase): string {
  return PHASE_PILL_STYLES[phase].className
    .split(/\s+/)
    .filter((c) => /^(dark:)?text-/.test(c))
    .join(" ");
}

// Skeleton widths approximate each loaded button, so a wrapped row at 390
// wraps at the same place and the strip does not jump when data lands.
const SKELETON_WIDTHS = ["w-24", "w-[4.5rem]", "w-[4.5rem]", "w-20", "w-28", "w-[4.5rem]"];

export interface PlannerStatusStripProps {
  /** The page's planner refresh key; bumps on any planner change and on `ripple:planner-refresh`. */
  readonly refreshKey?: number;
  readonly focusPhase: CreativePhase | null;
  /** Called with the clicked phase. The page decides set vs. clear and the view switch. */
  readonly onPhaseClick: (phase: CreativePhase) => void;
}

export function PlannerStatusStrip({ refreshKey = 0, focusPhase, onPhaseClick }: PlannerStatusStripProps) {
  const [data, setData] = useState<{ counts: PipelineCounts; total: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const reqRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++reqRef.current;
    try {
      const res = await fetch("/api/dashboard/pipeline");
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as Partial<CreatorPipelineResponse> | null;
      if (!body?.counts || typeof body.total !== "number") throw new Error("bad payload");
      if (reqId !== reqRef.current) return;
      setData({ counts: body.counts, total: body.total });
      setFailed(false);
    } catch {
      if (reqId === reqRef.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // A phase move on the Board or the List changes these counts without a
  // refreshKey bump, so the strip re-reads on the narrower event too.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onPhaseChanged = () => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void load();
      }, PHASE_CHANGE_REFETCH_DEBOUNCE_MS);
    };
    window.addEventListener(PLANNER_PHASE_CHANGED_EVENT, onPhaseChanged);
    return () => {
      window.removeEventListener(PLANNER_PHASE_CHANGED_EVENT, onPhaseChanged);
      if (timer !== null) clearTimeout(timer);
    };
  }, [load]);

  if (failed) return null;

  if (!data) {
    return (
      <div aria-busy="true" aria-label="Loading videos by status" data-testid="planner-status-strip-loading" className="space-y-2">
        <div className="skeleton-shimmer h-1.5 w-full rounded-full" />
        <div className="flex flex-wrap gap-1">
          {SKELETON_WIDTHS.map((w, i) => (
            <div key={i} className={`skeleton-shimmer h-6 rounded-md ${w}`} />
          ))}
        </div>
      </div>
    );
  }

  if (data.total === 0) return null;

  const { counts } = data;
  return (
    <section aria-label="Videos by status" data-testid="planner-status-strip" className="space-y-2">
      <div className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-[var(--surface-secondary)]">
        {PHASE_ORDER.filter((p) => counts[p] > 0).map((p) => {
          const label = `${PHASE_PILL_STYLES[p].label}: ${counts[p]}`;
          return (
            <span
              key={p}
              role="img"
              aria-label={label}
              title={label}
              data-phase={p}
              className={`h-full min-w-[3px] transition-opacity duration-state ease-state ${
                focusPhase && focusPhase !== p ? "opacity-20" : ""
              }`}
              style={{ flexGrow: counts[p], flexBasis: 0, background: PHASE_BAR_FILL[p] }}
            />
          );
        })}
      </div>
      <div role="group" aria-label="Focus a status" className="flex flex-wrap items-center gap-1">
        {PHASE_ORDER.map((p) => {
          const n = counts[p];
          const active = focusPhase === p;
          return (
            <button
              key={p}
              type="button"
              data-testid={`planner-status-${p}`}
              aria-pressed={active}
              // An active status stays clickable even at 0, so it can always be cleared.
              disabled={n === 0 && !active}
              onClick={() => onPhaseClick(p)}
              title={active ? "Showing this status. Click again to clear." : undefined}
              className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-default disabled:opacity-40 ${phaseTextClass(p)} ${
                active
                  ? "bg-[var(--surface-secondary)] shadow-[inset_0_0_0_1px_var(--glass-border)]"
                  : "enabled:hover:bg-[var(--surface-hover)]"
              }`}
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: PHASE_BAR_FILL[p] }}
              />
              <span className={active ? "font-semibold" : "font-medium"}>{PHASE_PILL_STYLES[p].label}</span>
              <span className="nums font-semibold">{n}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
