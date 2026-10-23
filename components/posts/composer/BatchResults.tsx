"use client";

/**
 * BatchResults — what happened to each item, after the batch ran.
 *
 * ⛳ PARTIAL FAILURE IS THE NORMAL CASE, and it is why this screen exists at
 * all. A batch of ten that reports "done" or a single red toast has thrown away
 * the only information the creator needs: WHICH ones landed. The results model,
 * the retryable set and every sentence below come from
 * `lib/planner/batch-handoff.ts`, which is also what the whole-batch gate is
 * evaluated with, so "why it was refused" and "what happened" are one module.
 *
 * ⚠️ A `created` item is NEVER retried, not even one whose hand-off failed.
 * Re-running it would mint a SECOND post for the same clips. `retryableHandoffRefs`
 * owns that rule; this component only renders its answer.
 */
import { AlertTriangle, Check, Clock, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import type { BoostedSaveNotice } from "@/components/posts/SwelloSubmissionStatus";
import {
  batchHandoffSummaryLine,
  retryableHandoffRefs,
  summarizeBatchHandoff,
  type BatchHandoffOutcome,
} from "@/lib/planner/batch-handoff";

export interface BatchResultsProps {
  readonly outcomes: readonly BatchHandoffOutcome[];
  /** `ref` → the name to show. Falls back to the ref, never to a blank row. */
  readonly labels: Readonly<Record<string, string>>;
  /**
   * Did this batch end at an EDITOR?
   *
   * `batchHandoffSummaryLine` says "sent to your editor", which is the truth
   * for a Plan batch that hands off and a plain lie for a Post batch of
   * finished videos or a Plan batch by a creator with nobody assigned. The
   * summary arithmetic is the same either way, so only the sentence forks.
   */
  readonly handsOff: boolean;
  /**
   * WHO it was handed to, when that is not the creator's own editor — today,
   * `RIPPLE_POOL_LABEL`. `batchHandoffSummaryLine` says "your editor", which
   * is a plain lie on the pool rail: those clips went to Ripple's editors and
   * were paid for.
   *
   * ponytail: a substitution on the ONE sentence that names a destination,
   * rather than a second copy of the summary arithmetic. If that sentence is
   * ever reworded, this no-ops and the line degrades to "your editor" — the
   * behaviour before the pool rail existed — instead of breaking. Give
   * `batchHandoffSummaryLine` a name parameter if a third destination appears.
   */
  readonly destinationName?: string | null;
  /** Re-runs ONLY `retryableHandoffRefs(outcomes)`. */
  readonly onRetry: () => void;
  readonly retryCostLabel?: string;
  readonly retryDisabled?: boolean;
  readonly onDone: () => void;
  readonly retrying: boolean;
  /** ref → what the posting partner did with this row (held, refused, ...). */
  readonly notices?: Readonly<Record<string, BoostedSaveNotice>>;
  /** Replaces the computed line, e.g. "3 scheduled, 1 waiting for approval." */
  readonly summaryLine?: string | null;
}

export function BatchResults({
  outcomes,
  labels,
  handsOff,
  destinationName,
  onRetry,
  retryCostLabel,
  retryDisabled = false,
  onDone,
  retrying,
  notices,
  summaryLine,
}: BatchResultsProps) {
  const summary = summarizeBatchHandoff(outcomes);
  const retryable = retryableHandoffRefs(outcomes);
  const named = (text: string) =>
    destinationName?.trim()
      ? text.replace("your editor", destinationName.trim())
      : text;
  const line = summaryLine ? summaryLine : handsOff
    ? named(batchHandoffSummaryLine(summary))
    : summary.total === 0
      ? "Nothing to send."
      : summary.created === summary.total
        ? `All ${summary.total} are in your planner.`
        : summary.created === 0
          ? `None were created: all ${summary.total} failed.`
          : `${summary.created} of ${summary.total} are in your planner, ${summary.total - summary.created} did not make it.`;

  return (
    <div className="space-y-4" data-testid="batch-results">
      <p className="text-sm font-medium text-themed" data-testid="batch-results-line">
        {line}
      </p>

      <ul className="rounded-xl border border-themed">
        {outcomes.map((o) => {
          const name = labels[o.ref] ?? o.ref;
          const failed = o.status === "failed";
          // A post that committed but did not reach the editor is NOT a
          // failure row: the row exists and re-running it would duplicate it.
          // It is reported where it belongs, on its own line, with the
          // server's own sentence.
          // A landed row the posting partner did not (yet) schedule is never a green check.
          const notice = o.status === "created" && notices?.[o.ref]?.kind !== "success" ? notices?.[o.ref] : undefined;
          const note =
            o.status === "created" ? (o.handoffFailure ?? null) : o.message;
          return (
            <li
              key={o.ref}
              data-testid={`batch-result-${o.ref}`}
              className="flex items-start gap-2 border-b border-themed px-3 py-2.5 last:border-b-0"
            >
              {failed ? (
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-danger)]"
                  aria-hidden
                />
              ) : notice ? (
                notice.kind === "held" || notice.kind === "sent"
                  ? <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden />
                  : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-warning)]" aria-hidden />
              ) : (
                <Check
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-success)]"
                  aria-hidden
                />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs text-themed">{name}</span>
                {note && (
                  <span
                    className={`block text-xs ${
                      failed ? "text-[var(--color-danger)]" : "text-themed-dim"
                    }`}
                  >
                    {note}
                  </span>
                )}
                {notice && (
                  <span
                    data-testid={`batch-boosted-${o.ref}`}
                    className={`block text-xs ${notice.tone === "warning" ? "text-[var(--color-warning)]" : "text-themed-dim"}`}
                  >
                    {notice.message}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center justify-end gap-3">
        {retryable.length > 0 && (
          <Button
            type="button"
            variant="secondary"
            onClick={onRetry}
            className="h-auto min-h-9 max-w-full whitespace-normal"
            disabled={retrying || retryDisabled}
            data-testid="batch-results-retry"
          >
            {retrying ? (
              <span className="inline-flex items-center gap-2">
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Retrying"
                  size={14}
                />
                Trying again…
              </span>
            ) : (
              <span className="inline-flex items-center gap-2">
                <RotateCcw className="h-4 w-4" aria-hidden />
                Try the {retryable.length} that failed again{retryCostLabel ? ` · ${retryCostLabel}` : ""}
              </span>
            )}
          </Button>
        )}
        <Button type="button" variant="primary" onClick={onDone} disabled={retrying}>
          Done
        </Button>
      </div>
    </div>
  );
}
