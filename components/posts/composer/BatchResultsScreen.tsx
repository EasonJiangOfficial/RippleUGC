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
import { AlertCircle, Check } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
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
  onStop,
  onDone,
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
  readonly onStop: () => void;
  readonly onDone: () => void;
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
          className="mt-1 text-sm text-themed-muted"
        >
          {running ? `${outcomes.length} of ${items.length} done.` : summaryLine}
        </p>
      </div>

      <ul className="max-h-80 divide-y divide-[var(--hairline)] overflow-y-auto rounded-xl border border-themed">
        {items.map((item) => {
          const outcome = byRef.get(item.ref);
          const p = progress[item.ref];
          return (
            <li
              key={item.ref}
              data-testid={`batch-row-${item.ref}`}
              className="flex items-start gap-2 px-3 py-2"
            >
              <span className="mt-0.5 shrink-0">
                {outcome?.status === "planned" ? (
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
                    Planned, but not sent to the editors — {outcome.editFailure}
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
                data-testid="batch-retry"
              >
                Retry {retryable} failure{retryable === 1 ? "" : "s"}
              </Button>
            )}
            <Button onClick={onDone}>Done</Button>
          </>
        )}
      </div>
    </div>
  );
}
