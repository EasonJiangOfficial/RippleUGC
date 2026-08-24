"use client";

/**
 * THE editing jobs list. ONE component, TWO surfaces:
 *
 *   viewer="CREATOR"  → /editing, the creator looking at jobs they sent out
 *   viewer="EDITOR"   → /editor/jobs, the editor looking at jobs assigned to them
 *
 * There is deliberately no second copy of this file. Every rule about whose
 * turn it is, what the badge says and how the row is ordered lives in the pure
 * `lib/editing/jobs-list.ts`; this file only draws it.
 *
 * ═══ HOUSE STYLE, NOT THE MOCK'S ═══════════════════════════════════════════
 * The owner's reference was a light, rounded, purple-and-pastel mock. What was
 * taken from it is the INFORMATION DESIGN: the chips, the "needs you first"
 * default order, the plain-time overdue line, the progress bar, the state tint.
 * What was NOT taken is its visual language. Every colour here is a theme
 * token, borders are hairlines rather than drop shadows, the blue is spent on
 * nothing (there is no filled blue element on this list at all, so the ONE
 * accent stays with whatever action the host page owns), weights stop at
 * medium, and the radii are the repo's four (badge 4 / control 8 / card 12 /
 * pill 9999) with no arbitrary escape.
 *
 * ⚠️ Tailwind is 3.4 here, where `bg-[var(--x)]/NN` compiles to ZERO CSS in
 * silence. Every translucent fill below is an explicit `color-mix(...)`.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Clock } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/shadcn/avatar";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  DEFAULT_JOB_SORT,
  JOB_FILTERS,
  JOB_FILTER_LABEL,
  JOB_SORTS,
  JOB_SORT_LABEL,
  JOB_STEP_TOTAL,
  PAUSED_BADGE_LABEL,
  countNeedsViewer,
  jobBadge,
  jobProgress,
  jobTint,
  liveStateLine,
  matchesFilter,
  needsViewer,
  sortJobs,
  submittedLabel,
  type EditingJobRow,
  type JobFilter,
  type JobSort,
  type JobTint,
  type JobViewer,
} from "@/lib/editing/jobs-list";

export interface EditingJobsListProps {
  readonly viewer: JobViewer;
  readonly rows: readonly EditingJobRow[];
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly onRetry?: () => void;
  /** Empty-state copy. Each surface knows its own reason for being empty. */
  readonly emptyTitle: string;
  readonly emptyBody: string;
  /**
   * Whatever this surface lets the viewer DO to a row, drawn under it. The
   * creator passes accept / send / pull-back; the editor passes nothing today.
   * A slot, so neither surface grows an action the other one has to ignore.
   */
  readonly renderRowActions?: (row: EditingJobRow) => React.ReactNode;
}

/** The tint tokens. Semantic key in, token out, so the pure module stays pure. */
const TINT: Record<JobTint, { row: string; rail: string }> = {
  review: {
    row: "bg-[color-mix(in_srgb,var(--color-success)_7%,var(--surface))]",
    rail: "bg-[var(--color-success)]",
  },
  active: {
    row: "bg-[color-mix(in_srgb,var(--color-warning)_7%,var(--surface))]",
    rail: "bg-[var(--color-warning)]",
  },
  none: { row: "bg-[var(--surface)]", rail: "" },
};

const CHIP_BASE = [
  "min-h-11 rounded-md px-2.5 text-control font-medium sm:min-h-8",
  "transition-colors duration-state ease-state",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
  "focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
].join(" ");

function initialsOf(name: string | null): string {
  const base = (name ?? "").trim();
  if (!base) return "?";
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

/**
 * The progress bar. Not `components/shadcn/progress.tsx`: that one paints its
 * indicator `bg-primary`, and a filled blue rail on every row of a long list is
 * exactly the accent spend spec §6 forbids. Same 6px rail, neutral fill, and it
 * carries its own accessible text.
 */
function JobProgress({ done }: { done: number }) {
  const pct = Math.round((done / JOB_STEP_TOTAL) * 100);
  return (
    <div className="flex items-center gap-2" data-testid="job-progress">
      <span className="text-mono-data shrink-0 text-themed-dim">
        {done}/{JOB_STEP_TOTAL} done
      </span>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={JOB_STEP_TOTAL}
        aria-valuenow={done}
        aria-label={`${done} of ${JOB_STEP_TOTAL} steps done`}
        className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--surface-hover)]"
      >
        <div
          className="h-full rounded-full bg-[var(--text-muted)] transition-[width] duration-state ease-state"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function Chip({
  on,
  label,
  count,
  onClick,
  testId,
}: {
  on: boolean;
  label: string;
  count?: number;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      data-testid={testId}
      onClick={onClick}
      className={[
        CHIP_BASE,
        on
          ? "bg-[var(--surface-secondary)] text-themed shadow-[inset_0_0_0_1px_var(--glass-border)]"
          : "text-themed-muted hover:text-themed",
      ].join(" ")}
    >
      {label}
      {count === undefined ? null : (
        <span className="text-mono-data ml-1.5 text-themed-dim">{count}</span>
      )}
    </button>
  );
}

function JobRow({
  row,
  viewer,
  now,
  actions,
}: {
  row: EditingJobRow;
  viewer: JobViewer;
  now: number;
  actions?: React.ReactNode;
}) {
  const badge = jobBadge(row.state, viewer);
  const live = liveStateLine(row, viewer, now);
  const tint = TINT[jobTint(row, viewer, now)];
  const sent = submittedLabel(row.submittedAt);
  const mine = needsViewer(row.state, viewer);

  return (
    <li
      data-testid="editing-job-row"
      data-post-id={row.id}
      data-state={row.state}
      data-needs-viewer={mine ? "true" : "false"}
      className={[
        "relative overflow-hidden rounded-xl",
        "border border-themed",
        tint.row,
      ].join(" ")}
    >
      {/* The rail is the FORM half of the state encoding. The badge is the
          words half. Neither the tint nor the rail ever says it alone. */}
      {tint.rail ? (
        <span
          aria-hidden="true"
          className={`absolute inset-y-0 left-0 w-[2px] ${tint.rail}`}
        />
      ) : null}

      <div className="flex items-start gap-3 p-3 pl-3.5">
        <Avatar className="mt-0.5 h-8 w-8">
          {row.counterpartImage ? (
            <AvatarImage src={row.counterpartImage} alt="" />
          ) : null}
          <AvatarFallback>{initialsOf(row.counterpartName)}</AvatarFallback>
        </Avatar>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-body-sm font-medium text-themed">
              {row.counterpartName ??
                (viewer === "CREATOR" ? "No campaign" : "Unknown client")}
            </span>
            <span
              data-testid="job-badge"
              className={`font-mono text-[11px] uppercase tracking-wide ${badge.tone}`}
            >
              {badge.label}
            </span>
            {row.paused ? (
              <span
                data-testid="job-paused-badge"
                className="inline-flex items-center gap-1 rounded-sm border border-themed px-1.5 py-px font-mono text-[10px] uppercase tracking-wide text-themed-muted"
              >
                <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                {PAUSED_BADGE_LABEL}
              </span>
            ) : null}
          </div>

          <p className="mt-0.5 truncate text-caption text-themed-muted">
            {row.headline}
          </p>

          <div className="text-mono-data mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-themed-dim">
            <span>
              {row.clipCount} clip{row.clipCount === 1 ? "" : "s"} ·{" "}
              {row.refCount} ref{row.refCount === 1 ? "" : "s"}
            </span>
            {sent ? (
              <span className="rounded-sm border border-themed px-1.5 py-px">
                {sent}
              </span>
            ) : null}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <JobProgress done={jobProgress(row.state)} />
            {live ? (
              <span
                data-testid="job-live-state"
                className={[
                  "text-mono-data",
                  live.overdue
                    ? "text-[var(--color-danger)]"
                    : "text-themed-muted",
                ].join(" ")}
              >
                {live.text}
              </span>
            ) : null}
          </div>

          {actions ? <div className="mt-2">{actions}</div> : null}
        </div>

        <Link
          href={row.href}
          data-testid="job-open"
          aria-label={`Open ${row.headline}`}
          className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
    </li>
  );
}

export function EditingJobsList({
  viewer,
  rows,
  loading = false,
  error = null,
  onRetry,
  emptyTitle,
  emptyBody,
  renderRowActions,
}: EditingJobsListProps) {
  const [filter, setFilter] = useState<JobFilter>("ALL");
  const [sort, setSort] = useState<JobSort>(DEFAULT_JOB_SORT);

  // One timestamp per render pass, shared by the sort, the tint and every
  // line. Reading Date.now() per row let a row sort into a band its own
  // sentence disagreed with when the render straddled a deadline.
  const now = Date.now();

  const counts = useMemo(() => {
    const out = {} as Record<JobFilter, number>;
    for (const key of JOB_FILTERS) {
      out[key] = rows.filter((r) => matchesFilter(r, key, viewer)).length;
    }
    return out;
  }, [rows, viewer]);

  const visible = useMemo(
    () =>
      sortJobs(
        rows.filter((r) => matchesFilter(r, filter, viewer)),
        sort,
        viewer,
        now,
      ),
    // `now` is intentionally out of the deps: it changes every render and would
    // make this memo do nothing. The ordering only has to be right at paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, filter, sort, viewer],
  );

  const yours = countNeedsViewer(rows, viewer);

  if (error) {
    return (
      <div
        data-testid="editing-jobs-error"
        className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-danger)_6%,var(--surface))] p-5 text-center"
      >
        <p className="text-body-sm font-medium text-[var(--color-danger)]">
          We could not load your editing jobs.
        </p>
        <p className="mt-1 text-caption text-themed-muted">{error}</p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 min-h-11 rounded-md border border-themed px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-8"
          >
            Try again
          </button>
        ) : null}
      </div>
    );
  }

  if (loading) {
    return (
      <div
        data-testid="editing-jobs-loading"
        className="flex min-h-[30vh] flex-col items-center justify-center gap-3 rounded-xl border border-themed bg-[var(--surface)]"
      >
        <RippleLoader size={28} hideLabel />
        <p className="text-caption text-themed-muted">Loading your jobs</p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div
        data-testid="editing-jobs-empty"
        className="rounded-xl border border-themed bg-[var(--surface)] p-8 text-center"
      >
        <p className="text-body-sm font-medium text-themed">{emptyTitle}</p>
        <p className="mx-auto mt-1.5 max-w-prose text-caption leading-relaxed text-themed-muted">
          {emptyBody}
        </p>
      </div>
    );
  }

  return (
    <div data-testid="editing-jobs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Filter editing jobs"
          data-testid="editing-jobs-filters"
          className="inline-flex flex-wrap rounded-md border border-themed bg-[var(--surface)] p-0.5"
        >
          {JOB_FILTERS.map((key) => (
            <Chip
              key={key}
              on={key === filter}
              label={JOB_FILTER_LABEL[key]}
              count={counts[key]}
              onClick={() => setFilter(key)}
              testId={`editing-jobs-filter-${key}`}
            />
          ))}
        </div>

        <label className="flex items-center gap-2 text-caption text-themed-muted">
          <span>Sort</span>
          <select
            data-testid="editing-jobs-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as JobSort)}
            className="min-h-11 rounded-md border border-themed bg-[var(--surface)] px-2 text-control font-medium text-themed transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-8"
          >
            {JOB_SORTS.map((key) => (
              <option key={key} value={key}>
                {JOB_SORT_LABEL[key]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p
        data-testid="editing-jobs-summary"
        className="mt-2 text-caption text-themed-muted"
      >
        {yours === 0
          ? "Nothing is waiting on you right now."
          : `${yours} of ${rows.length} ${rows.length === 1 ? "job" : "jobs"} ${yours === 1 ? "is" : "are"} waiting on you.`}
      </p>

      {visible.length === 0 ? (
        <p
          data-testid="editing-jobs-filter-empty"
          className="mt-4 rounded-xl border border-themed bg-[var(--surface)] p-6 text-center text-caption text-themed-muted"
        >
          Nothing under {JOB_FILTER_LABEL[filter].toLowerCase()}.
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {visible.map((row) => (
            <JobRow
              key={row.id}
              row={row}
              viewer={viewer}
              now={now}
              actions={renderRowActions?.(row)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
