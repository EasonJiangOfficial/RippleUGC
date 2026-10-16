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
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Clock } from "lucide-react";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/shadcn/avatar";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Countdown } from "@/components/editor/JobCountdown";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import {
  DEFAULT_JOB_SORT,
  JOB_FILTERS,
  JOB_FILTER_KEY,
  JOB_SORTS,
  JOB_SORT_KEY,
  JOB_STEP_NAME_KEYS,
  JOB_STEP_TOTAL,
  PAUSED_BADGE_KEY,
  countNeedsViewer,
  jobBadge,
  jobProgress,
  jobStepMessage,
  jobTint,
  liveStateMessage,
  matchesFilter,
  needsViewer,
  showJobProgress,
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
  /**
   * Where `ReadOnlyPostDetail` fetches the hand-off files from, per post id.
   * The creator passes `/api/posts/{id}/edit-assets`, the editor
   * `/api/editor/posts/{id}/edit-assets`; each endpoint re-checks the caller and
   * is the authority. Omitted, the detail opens without the file trays.
   */
  readonly assetsEndpoint?: (postId: string) => string;
}

/** The tint tokens. Semantic key in, token out, so the pure module stays pure. */
const TINT: Record<JobTint, { row: string; rail: string }> = {
  // ⛔ NO GREEN TINT. The `review` key lived here until 2026-09-01 and put a
  // green rail under the creator's DELIVERED row, which now wears an amber
  // badge. See the JobTint doc comment in lib/editing/jobs-list.ts.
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
 * THE STEPPER. Four segments, one per step of the round trip, filled up to
 * where this job has got to.
 *
 * ⚠️ IT PRINTS NO NUMBER. It used to say "{n}/4 done" beside a rail, and the
 * owner asked what that meant (2026-08-24). It meant the badge, restated as a
 * fraction — and a fraction one line under "0 clips · 0 refs" reads as a count
 * of the videos in the job, which is exactly what this is not. Segments read as
 * steps; the four names ride in the accessible label, not in the row.
 *
 * Not `components/shadcn/progress.tsx`: that one paints its indicator
 * `bg-primary`, and a filled blue rail on every row of a long list is the accent
 * spend spec §6 forbids.
 */
function JobStepper({ state }: { state: EditingJobRow["state"] }) {
  const t = useEditorT("jobs");
  const done = jobProgress(state);
  const step = jobStepMessage(state);
  // "Step 2 of 4: Editing", built from the reader's own words. `{done}` and
  // `{total}` are numbers and need no translation; `{name}` is one of the four
  // segment names, which do.
  const stepLine = t(step.key, {
    done: step.done,
    total: step.total,
    name: t(step.nameKey),
  });
  const stepNames = JOB_STEP_NAME_KEYS.map((k) => t(k)).join(", ");
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={JOB_STEP_TOTAL}
      aria-valuenow={done}
      // `lib/editing/jobs-list.ts` is pure and cannot hold a `t`, so it hands
      // over the KEYS and this call site, which already has one, resolves them.
      aria-label={t("list.stepper.aria", { step: stepLine, steps: stepNames })}
      title={stepLine}
      data-testid="job-progress"
      data-step={done}
      className="flex items-center gap-1"
    >
      {JOB_STEP_NAME_KEYS.map((nameKey, i) => (
        <span
          key={nameKey}
          aria-hidden="true"
          className={[
            "h-1.5 w-5 rounded-full transition-colors duration-state ease-state",
            i < done ? "bg-[var(--text-muted)]" : "bg-[var(--surface-hover)]",
          ].join(" ")}
        />
      ))}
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
        <span className="text-mono-data ms-1.5 text-themed-dim">{count}</span>
      )}
    </button>
  );
}

/**
 * ═══ THE DEADLINE THIS ROW IS ACTUALLY RUNNING AGAINST ═════════════════════
 * Owner, 2026-08-27: an editor with a long queue *"needs to sort by urgency,
 * see each deadline"*. The list already SORTED by urgency (`NEEDS_YOU` bands
 * blown deadlines to the top) and already printed how long a job had been
 * WAITING — but never how long was LEFT, so two rows 40m and 23h from the wire
 * looked identical.
 *
 * ⚠️ THE COUNTDOWN IS `components/editor/JobCountdown`, THE MARKETPLACE'S OWN.
 * Not a copy: one component means the pool board and this queue can never paint
 * the same number a different colour, and the green/amber/red thresholds live in
 * exactly one place.
 *
 * ⚠️ DELIVERY BEFORE CLAIM. Once `editDeliveryDueAt` exists the job has been
 * started and the claim window is history; showing the dead clock would count
 * down to a moment that no longer decides anything.
 *
 * ⚠️ SILENT WHILE PAUSED. An open `EditBreak` stops the clock (that is what
 * PAUSED means), so a ticking countdown over a paused job is a number we know
 * to be wrong. `liveStateLine` already says "(paused)" on the row.
 *
 * ⚠️ SILENT ON A FINISHED ROW (`showJobProgress` false) and on a row with no
 * deadline column at all — every job that predates lib/editor/deadlines.ts
 * carries NULL, and an invented clock is worse than no clock.
 */
function rowDeadline(
  row: EditingJobRow,
  now: number,
): { remainingMs: number; kind: "claim" | "deliver" } | null {
  if (row.paused || !showJobProgress(row.state)) return null;
  const due = row.editDeliveryDueAt ?? row.editClaimDueAt;
  if (!due) return null;
  const at = Date.parse(due);
  if (Number.isNaN(at)) return null;
  return { remainingMs: at - now, kind: row.editDeliveryDueAt ? "deliver" : "claim" };
}

function JobRow({
  row,
  viewer,
  now,
  actions,
  onOpen,
}: {
  row: EditingJobRow;
  viewer: JobViewer;
  now: number;
  actions?: React.ReactNode;
  /** Absent when the route could not project a detail for this row. */
  onOpen?: () => void;
}) {
  const t = useEditorT("jobs");
  const badge = jobBadge(row.state, viewer);
  const live = liveStateMessage(row, viewer, now);
  const tint = TINT[jobTint(row, viewer, now)];
  /**
   * ⚠️ `editStartedAt`, NOT `submittedAt`. Owner, 2026-08-28, on a READY TO
   * SEND row: the card printed a "Sent Aug 28" chip beside the words "Not sent
   * yet". Both came from this component; only one could be true.
   *
   * `submittedAt` is `editStartedAt ?? scheduledAt` (built in
   * EditingQueueView and in app/api/editor/jobs), and that fallback is
   * deliberate and correct for the things that consume it as "when did this
   * row appear" — the waiting maths and the sort. It is NOT a hand-off stamp,
   * so labelling it "Sent" invented an event that had not happened.
   *
   * Reading the real stamp means the chip is simply absent until a job is
   * actually handed over, which is what the row's own state already says.
   */
  const sent = submittedLabel(row.editStartedAt);
  /** The one state whose live line replaces the badge, drawn as a pill. */
  const notSent = row.state === "READY_TO_SEND";
  const mine = needsViewer(row.state, viewer);
  const deadline = rowDeadline(row, now);

  return (
    <li
      data-testid="editing-job-row"
      data-post-id={row.id}
      data-state={row.state}
      data-needs-viewer={mine ? "true" : "false"}
      className={[
        "group relative overflow-hidden rounded-lg",
        "border border-themed",
        // SAME wash as PostPlannerTable rows: lighter `--surface-hover`,
        // `transition-colors` only. Do not invent a second hover language.
        tint.row,
        "transition-colors hover:bg-[var(--surface-hover)]",
        onOpen ? "cursor-pointer" : "",
      ].join(" ")}
    >
      {/* The rail is the FORM half of the state encoding. The badge is the
          words half. Neither the tint nor the rail ever says it alone. */}
      {tint.rail ? (
        <span
          aria-hidden="true"
          className={`absolute inset-y-0 start-0 w-[2px] ${tint.rail}`}
        />
      ) : null}

      {/* ═══ TWO LINES, NOT FIVE ══════════════════════════════════════════
          Owner, 2026-08-27: *"im just imaginging more and more jobs it'll just
          be a bigg que stacked on top of eachother"*. The row used to stack
          name, headline, counts, stepper and live-line on five separate lines
          inside `p-3` — about 130px per job, so a 40-job queue was five
          screens of scrolling. Everything below the name is now ONE wrapping
          metadata line, which roughly halves the row without dropping a
          single fact. */}
      <div className="flex items-center gap-2.5 px-3 py-2 ps-3.5">
        <Avatar className="h-7 w-7 shrink-0">
          {row.counterpartImage ? (
            <AvatarImage src={row.counterpartImage} alt="" />
          ) : null}
          <AvatarFallback>{initialsOf(row.counterpartName)}</AvatarFallback>
        </Avatar>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate text-body-sm font-medium text-themed">
              {row.counterpartName ??
                (viewer === "CREATOR"
                  ? t("list.row.noCampaign")
                  : t("list.row.unknownClient"))}
            </span>
            {/* The deal (brand) the job is for, in the planner row's own tag:
                its colour dot and name (PostPlannerTable's campaign tag).
                Editor rows only; on a creator row the deal is the name. */}
            {row.brandName ? (
              <span
                data-testid="job-brand"
                className="flex min-w-0 items-center gap-1 text-caption text-themed-muted"
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: row.brandColor ?? "var(--text-dim)" }}
                />
                <span className="truncate">{row.brandName}</span>
              </span>
            ) : null}
            {/* ⛔ NO BADGE ON A NOT-SENT ROW. Owner, 2026-09-01: *"not sent
                yet and ready to send tell the same message, not sent yet keep
                that delete the other one"*. "READY TO SEND" here and "Not sent
                yet" one line below were two paints of one fact; the pill in
                the metadata line is the one that stays. */}
            {notSent ? null : (
              <span
                data-testid="job-badge"
                className={`font-mono text-[11px] uppercase tracking-wide ${badge.tone}`}
              >
                {/* `labelKey` is null for the creator, whose seven labels are a
                    different table that renders only outside the provider. No
                    `viewer` branch is needed here: the null says it. */}
                {badge.labelKey ? t(badge.labelKey) : badge.label}
              </span>
            )}
            {row.paused ? (
              <span
                data-testid="job-paused-badge"
                className="inline-flex items-center gap-1 rounded-sm border border-themed px-1.5 py-px font-mono text-[10px] uppercase tracking-wide text-themed-muted"
              >
                <Clock className="h-2.5 w-2.5" aria-hidden="true" />
                {t(PAUSED_BADGE_KEY)}
              </span>
            ) : null}
          </div>

          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 max-w-full truncate text-caption text-themed-muted">
              {row.headline}
            </span>
            {/* ⚠️ NOT PRINTED WHEN THERE IS NOTHING TO COUNT. These are
                `PostEditAsset` rows, and the whole legacy hand-off (the flow
                that wrote the finished cut straight to `videoId`, see
                resolveEditingState) never created any — so "0 clips · 0 refs"
                was true and still told the reader only that this row predates
                the multi-file hand-off. Silence says that better. */}
            {row.clipCount + row.refCount > 0 ? (
              <span data-testid="job-asset-counts" className="text-mono-data text-themed-dim">
                {/* ONE key per plural combination, not a suffixed "s": the
                    plural of "clip" is a different word in these languages,
                    not an English letter on the end. */}
                {t(
                  row.clipCount === 1
                    ? row.refCount === 1
                      ? "list.row.assets.oneClipOneRef"
                      : "list.row.assets.oneClipManyRefs"
                    : row.refCount === 1
                      ? "list.row.assets.manyClipsOneRef"
                      : "list.row.assets.manyClipsManyRefs",
                  { clips: row.clipCount, refs: row.refCount },
                )}
              </span>
            ) : null}
            {sent ? (
              <span className="text-mono-data rounded-sm border border-themed px-1.5 py-px text-themed-dim">
                {sent}
              </span>
            ) : null}
            {/* ⚠️ THE ELAPSED LINE YIELDS TO THE COUNTDOWN. `liveStateLine`
                says how long a job has been RUNNING ("Editing for 6h"); the
                countdown says how long is LEFT. Printed together they cost a
                second line on nearly every row for a fact the deadline already
                implies, which is the density the owner asked for spent twice.
                The countdown wins because it is the one an editor acts on —
                and it renders past-due in words of its own, so nothing is lost
                on the row that most needed the warning. */}
            {live && !deadline ? (
              <span
                data-testid="job-live-state"
                className={[
                  "text-mono-data",
                  // Owner, 2026-09-01: *"put not sent yet in a pill or
                  // something"*. The SAME chip the hand-off stamp beside it
                  // uses, so the row grows no second border language — and the
                  // two can never both render (a not-sent row has no
                  // `editStartedAt`).
                  notSent
                    ? "rounded-sm border border-themed px-1.5 py-px text-themed-dim"
                    : live.overdue
                      ? "text-[var(--color-danger)]"
                      : "text-themed-muted",
                ].join(" ")}
              >
                {live.key
                  ? t(live.key, live.duration === null ? undefined : { duration: live.duration })
                  : live.text}
              </span>
            ) : null}
            {/* THE DEADLINE, in the marketplace's own colour-coded pill. It
                rides at the END of the wrapping metadata line rather than in a
                fixed right-hand rail, so at 430px it drops to its own line
                instead of squeezing the headline to nothing. */}
            {deadline ? (
              <Countdown
                testId="job-countdown"
                remainingMs={deadline.remainingMs}
                kind={deadline.kind}
              />
            ) : null}
          </div>

          {actions ? <div className="relative z-10 mt-1.5">{actions}</div> : null}
        </div>

        {/* Steps and the open control, right-aligned and out of the text
            column. The stepper is `sm`-and-up: at 430px the four segments cost
            width the headline needs, and the badge already names the state. */}
        {showJobProgress(row.state) ? (
          <div className="hidden shrink-0 sm:block">
            <JobStepper state={row.state} />
          </div>
        ) : null}

        <Link
          href={row.href}
          data-testid="job-open"
          aria-label={t("list.row.open.aria", { headline: row.headline })}
          className="relative z-10 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-themed-dim transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      {/* THE CARD IS THE CLICK TARGET. Owner, 2026-08-24: *"I should be able to
          click on the cards"*. A stretched button rather than wrapping the row
          in one, because the row already contains a link and (on the editor's
          side) real buttons, and a button may not nest interactive children.
          Those two ride at z-10; this sits under them and over the text, which
          is not interactive, so nothing it covers loses a behaviour. */}
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          data-testid="job-open-detail"
          className="absolute inset-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
        >
          <span className="sr-only">
            {t("list.row.showDetails.aria", { headline: row.headline })}
          </span>
        </button>
      ) : null}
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
  assetsEndpoint,
}: EditingJobsListProps) {
  const t = useEditorT("jobs");
  const [filter, setFilter] = useState<JobFilter>("ALL");
  const [sort, setSort] = useState<JobSort>(DEFAULT_JOB_SORT);
  /**
   * The row whose detail is open. Held as an ID and looked up on render so a
   * reload cannot leave a stale copy of the post on screen.
   */
  const [openId, setOpenId] = useState<string | null>(null);
  const openRow = rows.find((r) => r.id === openId) ?? null;
  const openPost = openRow?.detail ?? null;

  useEffect(() => {
    if (openId !== null && openPost == null) setOpenId(null);
  }, [openId, openPost]);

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
          {t("list.error.title")}
        </p>
        <p className="mt-1 text-caption text-themed-muted">{error}</p>
        {onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 min-h-11 rounded-md border border-themed px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-8"
          >
            {t("list.error.retry")}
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
        <p className="text-caption text-themed-muted">{t("list.loading")}</p>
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
      {/* ═══ STICKY, BECAUSE THE QUEUE IS LONG ════════════════════════════
          Owner, 2026-08-27: *"im just imaginging more and more jobs it'll just
          be a bigg que stacked on top of eachother"*. The filter chips carry
          the only counts on the page and used to scroll away at about row 8,
          so the moment the queue got long enough to need filtering, the filter
          was off-screen. `z-10` clears the cards; the background is the page's
          own so rows do not show through. */}
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-2 bg-[var(--background)] px-1 py-2">
        <div
          role="tablist"
          aria-label={t("list.filters.aria")}
          data-testid="editing-jobs-filters"
          className="inline-flex flex-wrap rounded-md border border-themed bg-[var(--surface)] p-0.5"
        >
          {JOB_FILTERS.map((key) => (
            <Chip
              key={key}
              on={key === filter}
              label={t(JOB_FILTER_KEY[key])}
              count={counts[key]}
              onClick={() => setFilter(key)}
              testId={`editing-jobs-filter-${key}`}
            />
          ))}
        </div>

        <label className="flex items-center gap-2 text-caption text-themed-muted">
          <span>{t("list.sort.label")}</span>
          <select
            data-testid="editing-jobs-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as JobSort)}
            className="min-h-11 rounded-md border border-themed bg-[var(--surface)] px-2 text-control font-medium text-themed transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-8"
          >
            {JOB_SORTS.map((key) => (
              <option key={key} value={key}>
                {t(JOB_SORT_KEY[key])}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p
        data-testid="editing-jobs-summary"
        className="mt-1 text-caption text-themed-muted"
      >
        {/* The noun agrees with the total and the verb with `yours`, and
            `yours` is never zero on this branch and never exceeds the total,
            so three keys cover every sentence this line can produce. */}
        {yours === 0
          ? t("list.summary.none")
          : t(
              rows.length === 1
                ? "list.summary.singleJob"
                : yours === 1
                  ? "list.summary.oneOfMany"
                  : "list.summary.manyOfMany",
              { yours, total: rows.length },
            )}
      </p>

      {visible.length === 0 ? (
        <p
          data-testid="editing-jobs-filter-empty"
          className="mt-4 rounded-xl border border-themed bg-[var(--surface)] p-6 text-center text-caption text-themed-muted"
        >
          {/* ponytail: `toLowerCase()` on translated text, because these four
              chips are the only mid-sentence use and the four target languages
              either have no case at all (Hindi, Urdu) or lowercase the same way
              English does. Give it per-locale lower forms the day a translator
              reports a word that must keep its capital. */}
          {t("list.filterEmpty", {
            filter: t(JOB_FILTER_KEY[filter]).toLowerCase(),
          })}
        </p>
      ) : (
        /* ═══ TWO COLUMNS FROM `xl` ═══════════════════════════════════════
           The editor pages no longer cap themselves at 896px (see
           EditorMarketplaceBoard's root), so a wide screen has the room for
           two columns — which halves the scroll on exactly the "big queue"
           the owner is picturing, and uses the width they said was wasted.
           One column below `xl`, unchanged.

           ⚠️ NO INDEX IN THE `key`, and the container is never remounted
           between polls. `/editor/jobs` silently refetches every 15s; an
           index-based key (or a conditionally-swapped container) makes every
           tick tear down and rebuild the list, which jumps the scroll position
           out from under whoever is reading it.

           ── Deliberately NOT done here, and why ────────────────────────────
           · URGENCY GROUP HEADERS. This list is driven by a user-controlled
             `Sort` (NEEDS_YOU / NEWEST / OLDEST) and none of the three is a
             deadline sort, so bands would repeat down the page under two of
             them — a header a card can contradict is worse than no header.
             The per-card rail below already answers "how urgent is this" at a
             glance, which is the fact that was actually missing.
           · CONVERGING THE RAIL ON `URGENCY_EDGE`. `JobRow`'s rail is the FORM
             half of the STATE encoding (see the comment at its own site), not
             a clock. Repainting it by deadline would delete the state signal
             to add one this list already prints in words. */
        <ul className="mt-3 grid grid-cols-1 gap-1.5 xl:grid-cols-2">
          {visible.map((row) => (
            <JobRow
              key={row.id}
              row={row}
              viewer={viewer}
              now={now}
              actions={renderRowActions?.(row)}
              onOpen={row.detail ? () => setOpenId(row.id) : undefined}
            />
          ))}
        </ul>
      )}

      {/* NOT A NEW VIEWER. `ReadOnlyPostDetail` already renders the caption, the
          script, the creator's video, the REFERENCE VIDEO and the clip and
          delivery trays, money-free and with no write path, which is the whole
          list the owner asked for. It is mounted here rather than per row so
          only one copy of it exists at a time. The shell is the app
          `SlideoutPanel` (right drawer), not a centered modal. */}
      <ReadOnlyPostDetail
        post={openPost}
        open={openPost !== null}
        onClose={() => setOpenId(null)}
        assetsEndpoint={assetsEndpoint}
        /* ⛳ THE SAME ACTIONS THE ROW SHOWS, IN THE DRAWER (owner, 2026-08-27:
           *"also put cancel job options in slidout, editing page job slideout
           and component"*). `renderRowActions` is already the surface's
           statement of what a viewer may do to a job, so the drawer reuses it
           rather than growing a parallel set that could offer a cancel the row
           refuses, or refuse one the row offers. */
        actions={openRow ? renderRowActions?.(openRow) : null}
      />
    </div>
  );
}
