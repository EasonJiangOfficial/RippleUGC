"use client";

/**
 * The per-item outcome list shared by BOTH bulk flows.
 *
 * A verbatim move out of `BatchPlanPanel` (2026-08), for the reason given in
 * `BatchSourceScreen`: the batch POST flow reports the SAME things — one row
 * per staged file, a live percentage while it uploads, the server's own
 * sentence on a failure, and a retry scoped to exactly the retryable ones.
 *
 * ⚠️ PARTIAL FAILURE IS THE NORMAL CASE AT N=20, so this screen is the one a
 * copy would be most dangerous in — it is precisely the screen you cannot
 * verify by looking at the happy path. One implementation, one set of tests.
 *
 * The two flows differ ONLY in their verbs ("planning"/"planned" vs
 * "scheduling"/"scheduled"), which arrive as props.
 */
import { AlertCircle, Check, Clock } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { ReviewLinkShare } from "@/components/posts/ReviewLinkShare";
import type { BoostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { ReviewLinkSurface } from "@/lib/review-link/types";
import type { BatchOutcome } from "@/lib/planner/batch-plan";
import type { BatchRunProgress } from "@/lib/planner/batch-plan-run";
import type { StagedItem } from "@/components/posts/composer/BatchSourceScreen";

export function BatchResultsScreen({
  items,
  outcomes,
  progress,
  running,
  runningTitle,
  doneTitle,
  summaryLine,
  retryable,
  onRetry,
  retryCostLabel,
  retryDisabled = false,
  onStop,
  onDone,
  reviewLinks,
  notices,
}: {
  readonly items: readonly StagedItem[];
  readonly outcomes: readonly BatchOutcome[];
  readonly progress: Record<string, BatchRunProgress>;
  readonly running: boolean;
  /** e.g. "Planning your batch…" / "Scheduling your batch…" */
  readonly runningTitle: string;
  readonly doneTitle: string;
  readonly summaryLine: string;
  readonly retryable: number;
  readonly onRetry: () => void;
  readonly retryCostLabel?: string;
  readonly retryDisabled?: boolean;
  readonly onStop: () => void;
  readonly onDone: () => void;
  /**
   * ⛳ THE PUBLIC REVIEW LINK, ON THE FILE'S OWN ROW (owner, 2026-08-10: *"for
   * the approval thing each public link should display with the files"*).
   *
   * Keyed by the item's `ref`, so the link sits on the row carrying the
   * filename the creator staged — no cross-referencing an id.
   *
   * ⚠️ THREE STATES, AND ONLY THE FIRST SHOWS A URL:
   *   undefined prop  → this flow has no approval hold (the PLAN flow). Nothing
   *                     is rendered and nothing is fetched.
   *   ref present     → the fetched, live link. Its URL is on screen, copyable.
   *   ref ABSENT      → we do not have the URL for this row yet (the fetch was
   *                     refused, rate-limited, or the creator is offline). The
   *                     row still shows the affordance and a copy that mints on
   *                     the click — it must never claim the link does not
   *                     exist, because `POST /api/posts` mints one before it
   *                     answers. That honesty rule is 16a96fa6's.
   */
  readonly reviewLinks?: Readonly<Record<string, ReviewLinkSurface>>;
  /** ref → what the posting partner did with this row (held, refused, ...). */
  readonly notices?: Readonly<Record<string, BoostedSaveNotice>>;
}) {
  const byRef = new Map(outcomes.map((o) => [o.ref, o]));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-themed">
          {running ? runningTitle : doneTitle}
        </h2>
        <p
          data-testid="batch-summary"
          className="mt-1 text-body-sm text-themed-muted"
        >
          {running ? `${outcomes.length} of ${items.length} done.` : summaryLine}
        </p>
      </div>

      <ul className="max-h-80 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
        {items.map((item) => {
          const outcome = byRef.get(item.ref);
          const p = progress[item.ref];
          // A landed row the posting partner did not (yet) schedule is never a green check.
          const notice = outcome?.status === "planned" && notices?.[item.ref]?.kind !== "success" ? notices?.[item.ref] : undefined;
          return (
            <li
              key={item.ref}
              data-testid={`batch-row-${item.ref}`}
              className="flex items-start gap-2 px-3 py-2"
            >
              <span className="mt-0.5 shrink-0">
                {notice ? (
                  notice.kind === "held" || notice.kind === "sent"
                    ? <Clock className="h-3.5 w-3.5 text-[var(--color-warning)]" aria-hidden />
                    : <AlertCircle className="h-3.5 w-3.5 text-[var(--color-warning)]" aria-hidden />
                ) : outcome?.status === "planned" ? (
                  <Check className="h-3.5 w-3.5 text-[var(--color-success)]" aria-hidden />
                ) : outcome?.status === "failed" ? (
                  <AlertCircle className="h-3.5 w-3.5 text-[var(--color-danger)]" aria-hidden />
                ) : (
                  // The ripple mark is the repo's ONLY loading motif
                  // (__tests__/design/no-animate-spin.test.ts); `hideLabel`
                  // because the filename beside it already says what is
                  // loading.
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    size={14}
                    label={`Working on ${item.filename}`}
                  />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-control text-themed">
                  {item.filename}
                </span>
                {outcome?.status === "failed" && (
                  <span className="mt-0.5 block text-control text-[var(--color-danger)]">
                    {outcome.message}
                  </span>
                )}
                {notice && (
                  <span
                    data-testid={`batch-boosted-${item.ref}`}
                    className={`mt-0.5 block text-control ${notice.tone === "warning" ? "text-[var(--color-warning)]" : "text-themed-muted"}`}
                  >
                    {notice.message}
                  </span>
                )}
                {/* The row landed; its editor handoff is its own outcome. Both
                    are shown on the row they belong to — a creator who marked
                    six clips needs to know WHICH one did not reach an editor,
                    and a summary count cannot say that. */}
                {outcome?.status === "planned" && outcome.editRequestId && (
                  <span
                    data-testid={`batch-edit-sent-${item.ref}`}
                    className="mt-0.5 block text-control text-themed-muted"
                  >
                    Sent to the editors.
                  </span>
                )}
                {outcome?.status === "planned" && outcome.editFailure && (
                  <span
                    data-testid={`batch-edit-failed-${item.ref}`}
                    className="mt-0.5 block text-control text-[var(--color-warning)]"
                  >
                    Planned, but not sent to the editors: {outcome.editFailure}
                  </span>
                )}
                {/* The link for THIS file. `card` when we hold a live URL (it
                    renders the URL itself, which is what "display with the
                    files" asks for); `row` when we do not, which is the same
                    label plus a copy that mints on the click. Never a dead
                    field and never a claim of absence. */}
                {reviewLinks && outcome?.status === "planned" && (
                  <span
                    data-testid={`batch-review-link-${item.ref}`}
                    className="mt-1 block"
                  >
                    <ReviewLinkShare
                      postId={outcome.postId}
                      variant={reviewLinks[item.ref] ? "card" : "row"}
                      link={
                        reviewLinks[item.ref] ?? {
                          state: "NONE",
                          url: null,
                          expiresAt: null,
                        }
                      }
                    />
                  </span>
                )}
                {!outcome && p?.phase === "sourcing" && typeof p.pct === "number" && (
                  <span className="mt-0.5 block text-mono-data text-themed-dim">
                    {Math.round(p.pct)}%
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="flex items-center justify-end gap-2">
        {running ? (
          <Button variant="secondary" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <>
            {/* Offered ONLY for failures a retry could actually fix — a day-cap
                deferral re-fails until midnight, and a button guaranteed to do
                nothing is worse than no button (RETRYABLE_FAILURE_CODES). */}
            {retryable > 0 && (
              <Button
                variant="secondary"
                onClick={onRetry}
                className="h-auto min-h-9 max-w-full whitespace-normal"
                disabled={retryDisabled}
                data-testid="batch-retry"
              >
                Retry {retryable} failure{retryable === 1 ? "" : "s"}{retryCostLabel ? ` · ${retryCostLabel}` : ""}
              </Button>
            )}
            <Button onClick={onDone}>Done</Button>
          </>
        )}
      </div>
    </div>
  );
}
